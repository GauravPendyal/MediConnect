/**
 * Order Service
 * Atomic checkout with MongoDB transaction support + compensating rollback fallback,
 * strict prescription validation, verified payment binding, idempotency, and legal state transitions.
 */

import crypto from 'crypto';
import { ObjectId } from 'mongodb';
import { getDB, getMongoClient } from '../config/mongodb.js';
import { ENV } from '../config/env.js';
import { getOrCreatePatient } from '../models/patientModel.js';
import { clearCart } from '../models/cartModel.js';
import { createNotification } from '../models/notificationModel.js';
import { getChannel } from '../config/rabbitmq.js';
import {
  PAYMENT_STATUSES,
  getPaymentById,
  getPaymentByGatewayOrderId,
  consumePaymentForTransaction,
  releaseConsumedPayment,
} from '../models/paymentModel.js';
import { verifyPaymentTransaction, initiateRefund } from './paymentService.js';
import { validatePatientPrescriptionsForItems } from './prescriptionService.js';

export const ORDER_TRANSITIONS = {
  pending: ['processing', 'confirmed', 'shipped', 'delivered', 'cancelled'],
  processing: ['shipped', 'delivered', 'cancelled'],
  confirmed: ['processing', 'shipped', 'delivered', 'cancelled'],
  shipped: ['delivered'],
  delivered: [],
  cancelled: [],
};

export function canTransitionOrderStatus(currentStatus, nextStatus) {
  if (!currentStatus || !nextStatus) return false;
  const allowed = ORDER_TRANSITIONS[currentStatus] || [];
  return allowed.includes(nextStatus);
}

async function resolveMedicineByIdStrict(db, medicineId, session = null) {
  const opts = session ? { session } : {};
  let med = await db.collection('medicines').findOne({ id: String(medicineId) }, opts);
  if (!med && ObjectId.isValid(medicineId) && String(medicineId).length === 24) {
    med = await db.collection('medicines').findOne({ _id: new ObjectId(medicineId) }, opts);
  }
  return med;
}

async function deductMedicineStockAtomic(db, medicineDoc, quantity, session = null) {
  const opts = session ? { session } : {};
  const filter = medicineDoc.id
    ? { id: medicineDoc.id, stock: { $gte: quantity } }
    : { _id: medicineDoc._id, stock: { $gte: quantity } };

  const res = await db.collection('medicines').updateOne(
    filter,
    {
      $inc: { stock: -quantity },
      $set: { updatedAt: new Date().toISOString() },
    },
    opts
  );
  return res.modifiedCount === 1;
}

async function restoreMedicineStockAtomic(db, medicineId, quantity, session = null) {
  const opts = session ? { session } : {};
  const filter =
    ObjectId.isValid(medicineId) && String(medicineId).length === 24
      ? { $or: [{ id: medicineId }, { _id: new ObjectId(medicineId) }] }
      : { id: medicineId };

  await db.collection('medicines').updateOne(
    filter,
    {
      $inc: { stock: quantity },
      $set: { updatedAt: new Date().toISOString() },
    },
    opts
  );
}

async function safeCreateNotification(payload) {
  try {
    await createNotification(payload);
  } catch (err) {
    console.warn('⚠️ Non-blocking notification error:', err.message);
  }
}

/**
 * Create a medicine order safely:
 * 1. Validate idempotency key
 * 2. Validate every cart item & authoritative DB price
 * 3. Enforce strict server-side prescription checks
 * 4. Verify online payment (or allow COD) BEFORE modifying stock
 * 5. Atomically deduct inventory (MongoDB transaction with compensating rollback fallback)
 * 6. Persist order + bind payment
 */
export async function placeVerifiedOrder({
  userId,
  items,
  shippingAddress,
  paymentMethod,
  paymentRecordId = null,
  razorpay_order_id = null,
  razorpay_payment_id = null,
  razorpay_signature = null,
  prescriptionId = null,
  idempotencyKey = null,
}) {
  const db = getDB();

  if (idempotencyKey) {
    const existingOrder = await db.collection('orders').findOne({ userId, idempotencyKey });
    if (existingOrder) {
      return { order: existingOrder, idempotent: true };
    }
  }

  if (!Array.isArray(items) || items.length === 0) {
    const err = new Error('Cart is empty');
    err.statusCode = 400;
    throw err;
  }

  if (paymentMethod === 'mock' && !ENV.isMockPaymentEnabled()) {
    const err = new Error('Simulated mock payments are prohibited in this environment');
    err.statusCode = 403;
    throw err;
  }

  // Merge duplicate medicineId entries safely
  const aggregatedQuantities = new Map();
  for (const rawItem of items) {
    const qty = Number(rawItem.quantity);
    if (!rawItem.medicineId || !Number.isInteger(qty) || qty <= 0) {
      const err = new Error('Each item must have a valid medicineId and positive integer quantity');
      err.statusCode = 400;
      throw err;
    }
    const key = String(rawItem.medicineId);
    aggregatedQuantities.set(key, (aggregatedQuantities.get(key) || 0) + qty);
  }

  // 1. Validate all items against authoritative DB catalog
  let calculatedTotal = 0;
  const resolvedItems = [];
  const prescriptionRequiredMedicines = [];

  for (const [medId, qty] of aggregatedQuantities.entries()) {
    const medicine = await resolveMedicineByIdStrict(db, medId);
    if (!medicine) {
      const err = new Error(`Medicine not found: ${medId}`);
      err.statusCode = 404;
      throw err;
    }

    if ((medicine.stock ?? 0) < qty) {
      const err = new Error(
        `Insufficient stock for ${medicine.name}. Only ${medicine.stock ?? 0} units available.`
      );
      err.statusCode = 409;
      err.availableStock = medicine.stock ?? 0;
      throw err;
    }

    const unitPrice = Number(medicine.price);
    if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
      const err = new Error(`Invalid catalog price for ${medicine.name}`);
      err.statusCode = 500;
      throw err;
    }

    calculatedTotal += unitPrice * qty;
    const canonicalMedId = medicine.id || medicine._id?.toString();

    const entry = {
      medicineDoc: medicine,
      medicineId: canonicalMedId,
      name: medicine.name,
      quantity: qty,
      price: unitPrice,
      image: medicine.image || null,
      requiresPrescription: Boolean(medicine.requiresPrescription),
    };
    resolvedItems.push(entry);

    if (entry.requiresPrescription) {
      prescriptionRequiredMedicines.push(entry);
    }
  }

  calculatedTotal = Math.round(calculatedTotal * 100) / 100;

  // 2. Strict Prescription Enforcement (fail-closed)
  const patient = await getOrCreatePatient(userId);
  let verifiedPrescriptionIds = [];
  if (prescriptionRequiredMedicines.length > 0) {
    const rxResult = await validatePatientPrescriptionsForItems({
      userId,
      patientId: patient.id,
      requiredMedicines: prescriptionRequiredMedicines,
      explicitPrescriptionId: prescriptionId,
    });

    if (!rxResult.valid) {
      const err = new Error(rxResult.message);
      err.statusCode = rxResult.statusCode || 403;
      err.requiresPrescription = true;
      err.missingMedicines = rxResult.missingMedicines || [];
      throw err;
    }
    verifiedPrescriptionIds = rxResult.verifiedPrescriptionIds;
  }

  // 3. Payment Verification BEFORE touching inventory
  let paymentStatus = 'pending';
  let transactionId = null;
  let resolvedPaymentRecord = null;
  let isSimulated = false;

  if (paymentMethod === 'cod') {
    paymentStatus = 'pending';
    transactionId = `cod_${crypto.randomUUID().slice(0, 12)}`;
  } else {
    // Online payment methods MUST resolve to a verified PAID payment record
    if (razorpay_order_id && razorpay_payment_id && razorpay_signature) {
      const verified = await verifyPaymentTransaction({
        userId,
        paymentRecordId,
        razorpay_order_id,
        razorpay_payment_id,
        razorpay_signature,
        paymentMethod,
      });
      resolvedPaymentRecord = await getPaymentById(verified.id);
    } else if (paymentRecordId) {
      resolvedPaymentRecord = await getPaymentById(paymentRecordId);
    } else if (razorpay_order_id) {
      resolvedPaymentRecord = await getPaymentByGatewayOrderId(razorpay_order_id);
    }

    if (!resolvedPaymentRecord) {
      const err = new Error('Verified payment is required for online checkout');
      err.statusCode = 402;
      throw err;
    }

    if (resolvedPaymentRecord.userId !== userId) {
      const err = new Error('Payment does not belong to the authenticated user');
      err.statusCode = 403;
      throw err;
    }

    if (resolvedPaymentRecord.purpose !== 'order') {
      const err = new Error('Payment record was not created for a medicine order');
      err.statusCode = 400;
      throw err;
    }

    if (resolvedPaymentRecord.isSimulated && !ENV.isMockPaymentEnabled()) {
      const err = new Error('Simulated payments are disabled in this environment');
      err.statusCode = 403;
      throw err;
    }

    if (resolvedPaymentRecord.paymentStatus !== PAYMENT_STATUSES.PAID) {
      const err = new Error(`Payment has not succeeded (status: ${resolvedPaymentRecord.paymentStatus})`);
      err.statusCode = 402;
      throw err;
    }

    if (resolvedPaymentRecord.consumedById) {
      const err = new Error('Payment has already been used for another order');
      err.statusCode = 409;
      throw err;
    }

    if (Math.round(Number(resolvedPaymentRecord.amount) * 100) !== Math.round(calculatedTotal * 100)) {
      const err = new Error('Payment amount does not match authoritative order total');
      err.statusCode = 400;
      throw err;
    }

    paymentStatus = 'paid';
    transactionId = resolvedPaymentRecord.razorpayPaymentId || resolvedPaymentRecord.id;
    isSimulated = Boolean(resolvedPaymentRecord.isSimulated);
  }

  const orderId = `ord_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const finalItems = resolvedItems.map(({ medicineDoc: _doc, ...rest }) => rest);

  // Reserve online payment atomically before inventory mutation
  if (resolvedPaymentRecord) {
    const consumed = await consumePaymentForTransaction(
      resolvedPaymentRecord.id,
      userId,
      'order',
      orderId
    );
    if (!consumed) {
      const err = new Error('Payment could not be reserved for this order');
      err.statusCode = 409;
      throw err;
    }
  }

  const orderDoc = {
    id: orderId,
    userId,
    items: finalItems,
    totalAmount: calculatedTotal,
    shippingAddress,
    paymentMethod,
    paymentStatus,
    paymentRecordId: resolvedPaymentRecord ? resolvedPaymentRecord.id : null,
    transactionId,
    isSimulated,
    verifiedPrescriptionIds,
    idempotencyKey: idempotencyKey || null,
    status: paymentStatus === 'paid' ? 'processing' : 'pending',
    tracking: {
      status: paymentStatus === 'paid' ? 'processing' : 'pending',
      statusHistory: [
        {
          status: paymentStatus === 'paid' ? 'processing' : 'pending',
          timestamp: now,
          message: 'Order placed',
        },
      ],
      estimatedDelivery: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
    },
    createdAt: now,
    updatedAt: now,
  };

  // 4. Atomic stock deduction + order creation (MongoDB Transaction OR Compensating Rollback)
  const executeWithCompensation = async () => {
    const deducted = [];
    try {
      for (const item of resolvedItems) {
        const ok = await deductMedicineStockAtomic(db, item.medicineDoc, item.quantity);
        if (!ok) {
          const err = new Error(`Insufficient stock for ${item.name}. Please refresh and try again.`);
          err.statusCode = 409;
          err.conflict = true;
          throw err;
        }
        deducted.push({ medicineId: item.medicineId, quantity: item.quantity });
      }

      await db.collection('orders').insertOne(orderDoc);
    } catch (err) {
      // Compensate any deducted stock
      for (const d of deducted) {
        await restoreMedicineStockAtomic(db, d.medicineId, d.quantity).catch((rollbackErr) => {
          console.error('Critical rollback failure for medicine', d.medicineId, rollbackErr.message);
        });
      }
      throw err;
    }
  };

  const client = getMongoClient();
  let usedTransaction = false;
  if (client && typeof client.startSession === 'function') {
    const session = client.startSession();
    try {
      await session.withTransaction(async () => {
        for (const item of resolvedItems) {
          const ok = await deductMedicineStockAtomic(db, item.medicineDoc, item.quantity, session);
          if (!ok) {
            const err = new Error(`Insufficient stock for ${item.name}. Please refresh and try again.`);
            err.statusCode = 409;
            err.conflict = true;
            throw err;
          }
        }
        await db.collection('orders').insertOne(orderDoc, { session });
      });
      usedTransaction = true;
    } catch (txErr) {
      const msg = String(txErr?.message || '');
      const isStandaloneUnsupported =
        txErr?.code === 20 ||
        txErr?.codeName === 'IllegalOperation' ||
        msg.includes('Transaction numbers are only allowed on a replica set') ||
        msg.includes('replica set');

      if (!isStandaloneUnsupported) {
        if (resolvedPaymentRecord) {
          await releaseConsumedPayment(resolvedPaymentRecord.id, orderId).catch(() => {});
        }
        throw txErr;
      }
    } finally {
      await session.endSession().catch(() => {});
    }
  }

  if (!usedTransaction) {
    try {
      await executeWithCompensation();
    } catch (err) {
      if (resolvedPaymentRecord) {
        await releaseConsumedPayment(resolvedPaymentRecord.id, orderId).catch(() => {});
      }
      throw err;
    }
  }

  // 5. Clear cart safely (non-fatal)
  await clearCart(userId).catch(() => {});

  // 6. Publish events & notifications (non-blocking)
  try {
    const channel = getChannel();
    if (channel) {
      channel.publish(
        'user_events',
        'order.created',
        Buffer.from(
          JSON.stringify({
            eventId: `order_created_${orderId}`,
            orderId,
            userId,
            amount: calculatedTotal,
            paymentStatus,
            paymentMethod,
            transactionId,
            timestamp: now,
          })
        ),
        { persistent: true }
      );
    }
  } catch (mqError) {
    console.warn('⚠️ RabbitMQ order event publish failed (non-blocking):', mqError.message);
  }

  await safeCreateNotification({
    userId,
    userRole: 'patient',
    type: 'order',
    title: 'Order Placed Successfully',
    message: `Your order #${orderId} has been placed. Total: ₹${calculatedTotal}`,
    relatedId: orderId,
  });

  return { order: orderDoc, idempotent: false };
}

/**
 * Cancel an order atomically, restore inventory, and refund online payments if paid.
 */
export async function cancelAuthorizedOrder({ orderId, userId, isAdmin = false }) {
  const db = getDB();
  const query = isAdmin ? { id: orderId } : { id: orderId, userId };
  const order = await db.collection('orders').findOne(query);

  if (!order) {
    const err = new Error('Order not found');
    err.statusCode = 404;
    throw err;
  }

  if (!canTransitionOrderStatus(order.status, 'cancelled')) {
    const err = new Error(`Order in '${order.status}' status cannot be cancelled`);
    err.statusCode = 400;
    throw err;
  }

  const now = new Date().toISOString();
  const updated = await db.collection('orders').findOneAndUpdate(
    { id: order.id, status: order.status },
    {
      $set: {
        status: 'cancelled',
        'tracking.status': 'cancelled',
        cancelledAt: now,
        cancelledBy: userId,
        updatedAt: now,
      },
      $push: {
        'tracking.statusHistory': {
          status: 'cancelled',
          timestamp: now,
          message: 'Order cancelled',
        },
      },
    },
    { returnDocument: 'after' }
  );

  if (!updated) {
    const err = new Error('Order state changed concurrently. Please refresh.');
    err.statusCode = 409;
    throw err;
  }

  // Restore inventory for every item in the cancelled order
  for (const item of order.items || []) {
    await restoreMedicineStockAtomic(db, item.medicineId, item.quantity).catch((err) => {
      console.error('Failed to restore stock for cancelled order item', item.medicineId, err.message);
    });
  }

  // Trigger refund if online payment was completed
  let refund = null;
  if (order.paymentRecordId && order.paymentStatus === 'paid') {
    try {
      refund = await initiateRefund({
        paymentId: order.paymentRecordId,
        requestedBy: userId,
        isAdmin,
        reason: `Order ${order.id} cancelled`,
      });
      await db.collection('orders').updateOne(
        { id: order.id },
        {
          $set: {
            paymentStatus: 'refunded',
            refundId: refund.refundId || null,
            updatedAt: new Date().toISOString(),
          },
        }
      );
    } catch (refundErr) {
      console.warn('⚠️ Order cancelled but refund needs reconciliation:', refundErr.message);
    }
  }

  await safeCreateNotification({
    userId: order.userId,
    userRole: 'patient',
    type: 'order',
    title: 'Order Cancelled',
    message: `Your order #${orderId} has been cancelled and inventory has been restored.`,
    relatedId: orderId,
  });

  return { order: updated, refund };
}

/**
 * Mark an order as delivered (restricted to admin or delivery roles, enforcing legal transitions).
 */
export async function markOrderDeliveredAuthorized(orderId, actorUserId) {
  const db = getDB();
  const order = await db.collection('orders').findOne({ id: orderId });

  if (!order) {
    const err = new Error('Order not found');
    err.statusCode = 404;
    throw err;
  }

  if (!canTransitionOrderStatus(order.status, 'delivered')) {
    const err = new Error(`Cannot mark order in '${order.status}' status as delivered`);
    err.statusCode = 400;
    throw err;
  }

  const now = new Date().toISOString();
  const updated = await db.collection('orders').findOneAndUpdate(
    { id: orderId, status: order.status },
    {
      $set: {
        status: 'delivered',
        'tracking.status': 'delivered',
        deliveredAt: now,
        deliveredBy: actorUserId,
        updatedAt: now,
      },
      $push: {
        'tracking.statusHistory': {
          status: 'delivered',
          timestamp: now,
          message: 'Order delivered',
        },
      },
    },
    { returnDocument: 'after' }
  );

  await Promise.all([
    safeCreateNotification({
      userId: order.userId,
      userRole: 'patient',
      type: 'order',
      title: 'Order Delivered',
      message: `Your order #${orderId} has been delivered successfully.`,
      relatedId: orderId,
    }),
    safeCreateNotification({
      userId: 'admin',
      userRole: 'admin',
      type: 'order',
      title: 'Order Delivered',
      message: `Order #${orderId} has been marked as delivered.`,
      relatedId: orderId,
    }),
  ]);

  return updated;
}
