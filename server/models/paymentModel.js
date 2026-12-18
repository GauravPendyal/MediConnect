/**
 * Payment Model
 * Stores authoritative payment orders, verified transactions, and refunds.
 */

import crypto from 'crypto';
import { getDB } from '../config/mongodb.js';

export const PAYMENT_STATUSES = {
  CREATED: 'created',
  PENDING: 'pending',
  PAID: 'paid',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  REFUND_PENDING: 'refund_pending',
  REFUNDED: 'refunded',
};

export function getPaymentsCollection() {
  return getDB().collection('payments');
}

export async function createPaymentRecord(paymentData) {
  const collection = getPaymentsCollection();
  const now = new Date().toISOString();

  const payment = {
    id: paymentData.id || `pay_${crypto.randomUUID()}`,
    userId: paymentData.userId,
    patientId: paymentData.patientId || paymentData.userId,
    doctorId: paymentData.doctorId || null,
    purpose: paymentData.purpose || 'appointment', // 'appointment' | 'order'
    appointmentId: paymentData.appointmentId || null,
    orderId: paymentData.orderId || null, // internal business order ID once created
    amount: Number(paymentData.amount),
    amountInPaise: Number(paymentData.amountInPaise ?? Math.round(Number(paymentData.amount) * 100)),
    consultationFee: paymentData.consultationFee ? Number(paymentData.consultationFee) : null,
    currency: paymentData.currency || 'INR',
    paymentType: paymentData.paymentType || 'full', // 'advance' | 'full'
    paymentMethod: paymentData.paymentMethod || 'razorpay',
    provider: paymentData.provider || 'razorpay', // 'razorpay' | 'mock_dev'
    isSimulated: Boolean(paymentData.isSimulated),
    paymentStatus: paymentData.paymentStatus || PAYMENT_STATUSES.CREATED,
    razorpayOrderId: paymentData.razorpayOrderId,
    ...(paymentData.razorpayPaymentId ? { razorpayPaymentId: paymentData.razorpayPaymentId } : {}),
    ...(paymentData.razorpaySignature ? { razorpaySignature: paymentData.razorpaySignature } : {}),
    ...(paymentData.idempotencyKey ? { idempotencyKey: paymentData.idempotencyKey } : {}),
    consumedByType: paymentData.consumedByType || null,
    consumedById: paymentData.consumedById || null,
    consumedAt: paymentData.consumedAt || null,
    refundId: null,
    refundAmount: 0,
    refundReason: null,
    refundedAt: null,
    metadata: paymentData.metadata || {},
    paidAt: null,
    failedReason: null,
    createdAt: now,
    updatedAt: now,
  };

  await collection.insertOne(payment);
  return payment;
}

export async function getPaymentById(paymentId) {
  if (!paymentId) return null;
  return await getPaymentsCollection().findOne({ id: paymentId });
}

export async function getPaymentByGatewayOrderId(razorpayOrderId) {
  if (!razorpayOrderId) return null;
  return await getPaymentsCollection().findOne({ razorpayOrderId });
}

export async function getPaymentByGatewayPaymentId(razorpayPaymentId) {
  if (!razorpayPaymentId) return null;
  return await getPaymentsCollection().findOne({ razorpayPaymentId });
}

export async function getPaymentByIdempotencyKey(userId, idempotencyKey) {
  if (!userId || !idempotencyKey) return null;
  return await getPaymentsCollection().findOne({ userId, idempotencyKey });
}

export async function getPaymentsByAppointmentId(appointmentId) {
  return await getPaymentsCollection().find({ appointmentId }).sort({ createdAt: -1 }).toArray();
}

export async function getPaymentsByPatientId(patientId, { page = 1, limit = 50 } = {}) {
  const skip = (page - 1) * limit;
  return await getPaymentsCollection()
    .find({ $or: [{ userId: patientId }, { patientId }] })
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limit)
    .toArray();
}

/**
 * Atomically transition payment status only if current status is in expectedFromStatuses.
 */
export async function transitionPaymentStatus(paymentId, expectedFromStatuses, nextStatus, updateData = {}) {
  const collection = getPaymentsCollection();
  const allowed = Array.isArray(expectedFromStatuses) ? expectedFromStatuses : [expectedFromStatuses];

  return await collection.findOneAndUpdate(
    {
      id: paymentId,
      paymentStatus: { $in: allowed },
    },
    {
      $set: {
        paymentStatus: nextStatus,
        updatedAt: new Date().toISOString(),
        ...updateData,
      },
    },
    { returnDocument: 'after' }
  );
}

/**
 * Atomically bind a verified paid payment to a business entity (appointment or order) to prevent replay.
 */
export async function consumePaymentForTransaction(paymentId, userId, targetType, targetId) {
  const collection = getPaymentsCollection();
  const now = new Date().toISOString();

  return await collection.findOneAndUpdate(
    {
      id: paymentId,
      userId,
      paymentStatus: PAYMENT_STATUSES.PAID,
      consumedById: null,
    },
    {
      $set: {
        consumedByType: targetType,
        consumedById: targetId,
        consumedAt: now,
        ...(targetType === 'appointment' ? { appointmentId: targetId } : { orderId: targetId }),
        updatedAt: now,
      },
    },
    { returnDocument: 'after' }
  );
}

/**
 * Release a payment reservation if transaction creation fails before completion.
 */
export async function releaseConsumedPayment(paymentId, targetId) {
  const collection = getPaymentsCollection();
  return await collection.findOneAndUpdate(
    {
      id: paymentId,
      consumedById: targetId,
    },
    {
      $set: {
        consumedByType: null,
        consumedById: null,
        consumedAt: null,
        appointmentId: null,
        orderId: null,
        updatedAt: new Date().toISOString(),
      },
    },
    { returnDocument: 'after' }
  );
}

export async function updatePaymentStatus(paymentId, status, updateData = {}) {
  return await getPaymentsCollection().findOneAndUpdate(
    { id: paymentId },
    {
      $set: {
        paymentStatus: status,
        updatedAt: new Date().toISOString(),
        ...updateData,
      },
    },
    { returnDocument: 'after' }
  );
}

export async function getTotalPaidForAppointment(appointmentId) {
  const payments = await getPaymentsCollection()
    .find({
      appointmentId,
      paymentStatus: { $in: [PAYMENT_STATUSES.PAID, 'success'] },
    })
    .toArray();
  return payments.reduce((total, payment) => total + (payment.amount || 0), 0);
}
