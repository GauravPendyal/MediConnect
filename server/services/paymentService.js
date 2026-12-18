import crypto from 'crypto';
import { getDB } from '../config/mongodb.js';
import { ENV } from '../config/env.js';
import {
  PAYMENT_STATUSES,
  createPaymentRecord,
  getPaymentById,
  getPaymentByGatewayOrderId,
  getPaymentByGatewayPaymentId,
  getPaymentByIdempotencyKey,
  transitionPaymentStatus,
} from '../models/paymentModel.js';
import { getMedicineById } from '../models/medicineModel.js';

// Runtime-only CSPRNG secret for simulated dev-mode signatures if not explicitly set
let devSimSecret = null;
function getSimulatedPaymentSecret() {
  if (ENV.isProduction()) {
    throw new Error('Simulated payments are strictly disabled in production');
  }
  if (process.env.DEV_MOCK_PAYMENT_SECRET?.trim()) {
    return process.env.DEV_MOCK_PAYMENT_SECRET.trim();
  }
  if (!devSimSecret) {
    devSimSecret = crypto.randomBytes(32).toString('hex');
  }
  return devSimSecret;
}

/**
 * Constant-time HMAC-SHA256 verification.
 */
export function verifyHmacSha256(payload, providedSignature, secret) {
  if (!payload || !providedSignature || !secret) return false;
  if (typeof providedSignature !== 'string') return false;

  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex');

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const providedBuf = Buffer.from(providedSignature.trim(), 'hex');

  if (expectedBuf.length === 0 || expectedBuf.length !== providedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Sign a simulated payment payload (ONLY usable when ENABLE_MOCK_PAYMENTS=true in non-production).
 */
export function createSimulatedSignature(orderId, paymentId) {
  if (!ENV.isMockPaymentEnabled()) {
    throw new Error('Simulated payments are disabled');
  }
  const secret = getSimulatedPaymentSecret();
  return crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
}

export function calculateAdvancePayment(consultationFee) {
  return Math.round(Number(consultationFee) * 0.5);
}

export function calculateRemainingPayment(consultationFee, amountPaid) {
  const remaining = Number(consultationFee) - Number(amountPaid);
  return remaining > 0 ? remaining : 0;
}

/**
 * Verify Razorpay checkout signature (or dev-only simulated signature when explicitly allowed).
 */
export function verifyRazorpaySignature({
  razorpay_order_id,
  razorpay_payment_id,
  razorpay_signature,
  isSimulated = false,
}) {
  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return false;
  }

  const payload = `${razorpay_order_id}|${razorpay_payment_id}`;

  if (isSimulated) {
    if (!ENV.isMockPaymentEnabled()) {
      return false;
    }
    return verifyHmacSha256(payload, razorpay_signature, getSimulatedPaymentSecret());
  }

  const { keySecret } = ENV.getRazorpayConfig();
  if (!keySecret) {
    return false;
  }

  return verifyHmacSha256(payload, razorpay_signature, keySecret);
}

/**
 * Verify Razorpay webhook signature independently using RAZORPAY_WEBHOOK_SECRET.
 */
export function verifyWebhookSignature(rawBody, signatureHeader) {
  const { webhookSecret } = ENV.getRazorpayConfig();
  if (!webhookSecret || !rawBody || !signatureHeader) {
    return false;
  }
  const bodyBuffer = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
  return verifyHmacSha256(bodyBuffer, signatureHeader, webhookSecret);
}

/**
 * Call Razorpay REST API v1 to create an order.
 */
async function callRazorpayCreateOrder({ amountInPaise, currency, receipt, notes }, fetchImpl = fetch) {
  const { keyId, keySecret } = ENV.getRazorpayConfig();
  if (!keyId || !keySecret) {
    const err = new Error('Razorpay payment gateway is not configured');
    err.statusCode = 503;
    throw err;
  }

  const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
  const response = await fetchImpl('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${authHeader}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      amount: amountInPaise,
      currency,
      receipt,
      notes,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    console.error('Razorpay order creation failed:', response.status, errorText.slice(0, 200));
    const err = new Error('Payment gateway order creation failed');
    err.statusCode = 502;
    throw err;
  }

  return await response.json();
}

/**
 * Call Razorpay REST API v1 to issue a refund.
 */
async function callRazorpayRefund(razorpayPaymentId, amountInPaise, notes = {}, fetchImpl = fetch) {
  const { keyId, keySecret } = ENV.getRazorpayConfig();
  if (!keyId || !keySecret) {
    const err = new Error('Razorpay payment gateway is not configured for refunds');
    err.statusCode = 503;
    throw err;
  }

  const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
  const response = await fetchImpl(`https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpayPaymentId)}/refund`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${authHeader}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      amount: amountInPaise,
      notes,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    console.error('Razorpay refund failed:', response.status, errorText.slice(0, 200));
    const err = new Error('Payment gateway refund failed');
    err.statusCode = 502;
    throw err;
  }

  return await response.json();
}

/**
 * Compute authoritative payment amount solely from MongoDB records.
 */
async function computeAuthoritativeAmount({ purpose, doctorId, paymentType, items }) {
  const db = getDB();

  if (purpose === 'appointment') {
    if (!doctorId) {
      const err = new Error('doctorId is required for appointment payment');
      err.statusCode = 400;
      throw err;
    }

    const doctor = await db.collection('users').findOne({
      id: doctorId,
      role: 'doctor',
      status: 'active',
    });

    if (!doctor) {
      const err = new Error('Active doctor not found');
      err.statusCode = 404;
      throw err;
    }

    const consultationFee = Number(doctor.consultationPrice) > 0 ? Number(doctor.consultationPrice) : 500;
    const amount =
      paymentType === 'advance' ? calculateAdvancePayment(consultationFee) : consultationFee;

    return {
      amount,
      amountInPaise: Math.round(amount * 100),
      consultationFee,
      currency: 'INR',
      metadata: {
        doctorId: doctor.id,
        doctorName: doctor.name,
        paymentType: paymentType || 'full',
      },
    };
  }

  if (purpose === 'order') {
    if (!Array.isArray(items) || items.length === 0) {
      const err = new Error('Order items are required to create a payment order');
      err.statusCode = 400;
      throw err;
    }

    let total = 0;
    const itemSummaries = [];

    for (const item of items) {
      const qty = Number(item.quantity);
      if (!Number.isInteger(qty) || qty <= 0) {
        const err = new Error('Item quantities must be positive integers');
        err.statusCode = 400;
        throw err;
      }

      const medicine = await getMedicineById(item.medicineId);
      if (!medicine) {
        const err = new Error(`Medicine not found: ${item.medicineId}`);
        err.statusCode = 404;
        throw err;
      }
      if ((medicine.stock ?? 0) < qty) {
        const err = new Error(`Insufficient stock for ${medicine.name}`);
        err.statusCode = 409;
        throw err;
      }

      const unitPrice = Number(medicine.price);
      if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
        const err = new Error(`Invalid medicine price configuration for ${medicine.name}`);
        err.statusCode = 500;
        throw err;
      }

      total += unitPrice * qty;
      itemSummaries.push({
        medicineId: medicine.id,
        name: medicine.name,
        quantity: qty,
        unitPrice,
      });
    }

    const roundedTotal = Math.round(total * 100) / 100;
    return {
      amount: roundedTotal,
      amountInPaise: Math.round(roundedTotal * 100),
      consultationFee: null,
      currency: 'INR',
      metadata: {
        items: itemSummaries,
      },
    };
  }

  const err = new Error('Unsupported payment purpose');
  err.statusCode = 400;
  throw err;
}

/**
 * Create a backend-authoritative payment order (Razorpay or explicit dev-only simulator).
 */
export async function createPaymentOrder(
  { userId, purpose = 'appointment', doctorId, appointmentDate, appointmentTime, paymentType = 'full', paymentMethod = 'razorpay', items, idempotencyKey },
  deps = {}
) {
  if (idempotencyKey) {
    const existing = await getPaymentByIdempotencyKey(userId, idempotencyKey);
    if (existing) {
      return sanitizePaymentForClient(existing);
    }
  }

  const authoritative = await computeAuthoritativeAmount({ purpose, doctorId, paymentType, items });
  if (authoritative.amountInPaise <= 0) {
    const err = new Error('Calculated payment amount must be positive');
    err.statusCode = 400;
    throw err;
  }

  const paymentRecordId = `pay_${crypto.randomUUID()}`;
  const receipt = `${purpose === 'appointment' ? 'apt' : 'ord'}_${paymentRecordId.slice(4, 20)}`;

  if (paymentMethod === 'mock' && !ENV.isMockPaymentEnabled()) {
    const err = new Error('Simulated mock payments are prohibited in this environment');
    err.statusCode = 403;
    throw err;
  }

  const useRazorpay = ENV.isRazorpayConfigured() && paymentMethod !== 'mock';
  const useMock = !useRazorpay && ENV.isMockPaymentEnabled();

  if (!useRazorpay && !useMock) {
    const err = new Error(
      ENV.isProduction()
        ? 'Payment gateway is not configured on the server'
        : 'Payment gateway not configured. Configure RAZORPAY_KEY_ID/RAZORPAY_KEY_SECRET or set ENABLE_MOCK_PAYMENTS=true for local development.'
    );
    err.statusCode = 503;
    throw err;
  }

  let gatewayOrder;
  let isSimulated = false;
  let provider = 'razorpay';

  if (useRazorpay && !deps.forceMock) {
    gatewayOrder = await callRazorpayCreateOrder(
      {
        amountInPaise: authoritative.amountInPaise,
        currency: authoritative.currency,
        receipt,
        notes: {
          paymentRecordId,
          userId,
          purpose,
          ...(doctorId ? { doctorId } : {}),
        },
      },
      deps.fetchImpl
    );
  } else {
    isSimulated = true;
    provider = 'mock_dev';
    gatewayOrder = {
      id: `sim_order_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
      entity: 'order',
      amount: authoritative.amountInPaise,
      currency: authoritative.currency,
      receipt,
      status: 'created',
      isSimulated: true,
    };
  }

  const record = await createPaymentRecord({
    id: paymentRecordId,
    userId,
    patientId: userId,
    doctorId: doctorId || null,
    purpose,
    amount: authoritative.amount,
    amountInPaise: authoritative.amountInPaise,
    consultationFee: authoritative.consultationFee,
    currency: authoritative.currency,
    paymentType,
    paymentMethod,
    provider,
    isSimulated,
    paymentStatus: PAYMENT_STATUSES.CREATED,
    razorpayOrderId: gatewayOrder.id,
    idempotencyKey: idempotencyKey || null,
    metadata: {
      ...authoritative.metadata,
      appointmentDate: appointmentDate || null,
      appointmentTime: appointmentTime || null,
    },
  });

  return sanitizePaymentForClient(record);
}

/**
 * Verify payment signature, enforce ownership, prevent replay, and mark payment PAID.
 */
export async function verifyPaymentTransaction({
  userId,
  paymentRecordId,
  razorpay_order_id,
  razorpay_payment_id,
  razorpay_signature,
  paymentMethod,
}) {
  const payment = paymentRecordId
    ? await getPaymentById(paymentRecordId)
    : await getPaymentByGatewayOrderId(razorpay_order_id);

  if (!payment) {
    const err = new Error('Payment order not found');
    err.statusCode = 404;
    throw err;
  }

  if (payment.userId !== userId) {
    const err = new Error('You are not authorized to verify this payment');
    err.statusCode = 403;
    throw err;
  }

  if (payment.razorpayOrderId !== razorpay_order_id) {
    const err = new Error('Order ID mismatch');
    err.statusCode = 400;
    throw err;
  }

  if (payment.isSimulated && !ENV.isMockPaymentEnabled()) {
    const err = new Error('Simulated payments are prohibited in this environment');
    err.statusCode = 403;
    throw err;
  }

  if ([PAYMENT_STATUSES.FAILED, PAYMENT_STATUSES.CANCELLED, PAYMENT_STATUSES.REFUNDED].includes(payment.paymentStatus)) {
    const err = new Error(`Cannot verify payment in ${payment.paymentStatus} state`);
    err.statusCode = 409;
    throw err;
  }

  // Prevent replay of a gateway payment ID across orders
  const existingWithGatewayPaymentId = await getPaymentByGatewayPaymentId(razorpay_payment_id);
  if (existingWithGatewayPaymentId && existingWithGatewayPaymentId.id !== payment.id) {
    const err = new Error('Payment ID has already been used for another transaction');
    err.statusCode = 409;
    throw err;
  }

  // Idempotent return if already verified with exact same gateway payment ID
  if (payment.paymentStatus === PAYMENT_STATUSES.PAID) {
    if (payment.razorpayPaymentId === razorpay_payment_id) {
      return {
        ...sanitizePaymentForClient(payment),
        verified: true,
        alreadyVerified: true,
      };
    }
    const err = new Error('Payment order has already been paid with a different payment ID');
    err.statusCode = 409;
    throw err;
  }

  const signatureValid = verifyRazorpaySignature({
    razorpay_order_id,
    razorpay_payment_id,
    razorpay_signature,
    isSimulated: payment.isSimulated,
  });

  if (!signatureValid) {
    await transitionPaymentStatus(
      payment.id,
      [PAYMENT_STATUSES.CREATED, PAYMENT_STATUSES.PENDING],
      PAYMENT_STATUSES.FAILED,
      {
        failedReason: 'Invalid payment signature',
      }
    );
    const err = new Error('Invalid payment signature');
    err.statusCode = 400;
    throw err;
  }

  const now = new Date().toISOString();
  const updated = await transitionPaymentStatus(
    payment.id,
    [PAYMENT_STATUSES.CREATED, PAYMENT_STATUSES.PENDING],
    PAYMENT_STATUSES.PAID,
    {
      razorpayPaymentId: razorpay_payment_id,
      razorpaySignature: razorpay_signature,
      paymentMethod: paymentMethod || payment.paymentMethod,
      paidAt: now,
    }
  );

  if (!updated) {
    const err = new Error('Payment state conflict while verifying payment');
    err.statusCode = 409;
    throw err;
  }

  return {
    ...sanitizePaymentForClient(updated),
    verified: true,
  };
}

/**
 * Generate a simulated test signature for a dev-only simulated order (explicit opt-in).
 */
export async function completeSimulatedOrderForDev(userId, paymentRecordId) {
  if (!ENV.isMockPaymentEnabled()) {
    const err = new Error('Simulated payment completion is disabled');
    err.statusCode = 403;
    throw err;
  }
  const payment = await getPaymentById(paymentRecordId);
  if (!payment || payment.userId !== userId) {
    const err = new Error('Payment order not found');
    err.statusCode = 404;
    throw err;
  }
  if (!payment.isSimulated) {
    const err = new Error('Cannot simulate completion for a non-simulated payment order');
    err.statusCode = 400;
    throw err;
  }

  const simPaymentId = `sim_pay_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const simSignature = createSimulatedSignature(payment.razorpayOrderId, simPaymentId);

  return await verifyPaymentTransaction({
    userId,
    paymentRecordId: payment.id,
    razorpay_order_id: payment.razorpayOrderId,
    razorpay_payment_id: simPaymentId,
    razorpay_signature: simSignature,
    paymentMethod: 'mock',
  });
}

/**
 * Process Razorpay webhooks idempotently.
 */
export async function processRazorpayWebhook(rawBody, signatureHeader, deliveryEventId = null) {
  if (!verifyWebhookSignature(rawBody, signatureHeader)) {
    const err = new Error('Invalid webhook signature');
    err.statusCode = 401;
    throw err;
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody));
  } catch {
    const err = new Error('Invalid webhook JSON payload');
    err.statusCode = 400;
    throw err;
  }

  const eventName = payload?.event;
  const entity = payload?.payload?.payment?.entity || payload?.payload?.refund?.entity || {};
  const eventKey = deliveryEventId || payload?.id || `${eventName}_${entity.id || ''}_${payload?.created_at || ''}`;

  const db = getDB();
  const webhookEvents = db.collection('webhookEvents');

  // Deduplicate webhook delivery atomically
  try {
    await webhookEvents.insertOne({
      eventId: eventKey,
      event: eventName,
      receivedAt: new Date().toISOString(),
    });
  } catch (err) {
    if (err?.code === 11000) {
      return { processed: true, duplicate: true, event: eventName };
    }
    throw err;
  }

  if (eventName === 'payment.captured') {
    const orderId = entity.order_id;
    const paymentId = entity.id;
    const payment = await getPaymentByGatewayOrderId(orderId);
    if (!payment) {
      return { processed: false, reason: 'Payment order not found', event: eventName };
    }
    if (payment.isSimulated) {
      return { processed: false, reason: 'Ignored webhook for simulated order', event: eventName };
    }
    if (Number(entity.amount) !== payment.amountInPaise || entity.currency !== payment.currency) {
      await transitionPaymentStatus(
        payment.id,
        [PAYMENT_STATUSES.CREATED, PAYMENT_STATUSES.PENDING],
        PAYMENT_STATUSES.FAILED,
        { failedReason: 'Webhook amount or currency mismatch' }
      );
      return { processed: false, reason: 'Amount or currency mismatch', event: eventName };
    }

    if (payment.paymentStatus !== PAYMENT_STATUSES.PAID) {
      await transitionPaymentStatus(
        payment.id,
        [PAYMENT_STATUSES.CREATED, PAYMENT_STATUSES.PENDING],
        PAYMENT_STATUSES.PAID,
        {
          razorpayPaymentId: paymentId,
          paidAt: new Date().toISOString(),
          paymentMethod: entity.method || payment.paymentMethod,
        }
      );
    }
    return { processed: true, event: eventName, paymentId: payment.id };
  }

  if (eventName === 'payment.failed') {
    const orderId = entity.order_id;
    const payment = await getPaymentByGatewayOrderId(orderId);
    if (payment && [PAYMENT_STATUSES.CREATED, PAYMENT_STATUSES.PENDING].includes(payment.paymentStatus)) {
      await transitionPaymentStatus(
        payment.id,
        [PAYMENT_STATUSES.CREATED, PAYMENT_STATUSES.PENDING],
        PAYMENT_STATUSES.FAILED,
        { failedReason: entity.error_description || 'Payment failed at gateway' }
      );
    }
    return { processed: true, event: eventName };
  }

  if (eventName === 'refund.processed') {
    const razorpayPaymentId = entity.payment_id;
    const payment = await getPaymentByGatewayPaymentId(razorpayPaymentId);
    if (payment && payment.paymentStatus !== PAYMENT_STATUSES.REFUNDED) {
      await transitionPaymentStatus(
        payment.id,
        [PAYMENT_STATUSES.PAID, PAYMENT_STATUSES.REFUND_PENDING],
        PAYMENT_STATUSES.REFUNDED,
        {
          refundId: entity.id,
          refundAmount: entity.amount ? Number(entity.amount) / 100 : payment.amount,
          refundedAt: new Date().toISOString(),
        }
      );
    }
    return { processed: true, event: eventName };
  }

  return { processed: true, ignored: true, event: eventName };
}

/**
 * Refund a verified payment (via Razorpay API or dev-only simulator for simulated payments).
 */
export async function initiateRefund(
  { paymentId, requestedBy, isAdmin = false, reason = 'Cancellation refund', amount = null },
  deps = {}
) {
  const payment = await getPaymentById(paymentId);
  if (!payment) {
    const err = new Error('Payment not found');
    err.statusCode = 404;
    throw err;
  }

  if (!isAdmin && payment.userId !== requestedBy) {
    const err = new Error('Not authorized to refund this payment');
    err.statusCode = 403;
    throw err;
  }

  if (payment.paymentStatus === PAYMENT_STATUSES.REFUNDED) {
    return {
      ...sanitizePaymentForClient(payment),
      alreadyRefunded: true,
    };
  }

  if (payment.paymentStatus !== PAYMENT_STATUSES.PAID) {
    const err = new Error(`Cannot refund payment in ${payment.paymentStatus} status`);
    err.statusCode = 409;
    throw err;
  }

  const refundAmount = amount !== null ? Number(amount) : payment.amount;
  if (!Number.isFinite(refundAmount) || refundAmount <= 0 || refundAmount > payment.amount) {
    const err = new Error('Invalid refund amount');
    err.statusCode = 400;
    throw err;
  }

  const refundPaise = Math.round(refundAmount * 100);
  let gatewayRefund;

  if (payment.isSimulated) {
    if (!ENV.isMockPaymentEnabled()) {
      const err = new Error('Simulated payment refunds cannot be processed in this environment');
      err.statusCode = 403;
      throw err;
    }
    gatewayRefund = {
      id: `sim_rfnd_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
      status: 'processed',
      amount: refundPaise,
      isSimulated: true,
    };
  } else {
    gatewayRefund = await callRazorpayRefund(
      payment.razorpayPaymentId,
      refundPaise,
      { reason, requestedBy },
      deps.fetchImpl
    );
  }

  const updated = await transitionPaymentStatus(
    payment.id,
    [PAYMENT_STATUSES.PAID, PAYMENT_STATUSES.REFUND_PENDING],
    PAYMENT_STATUSES.REFUNDED,
    {
      refundId: gatewayRefund.id,
      refundAmount,
      refundReason: reason,
      refundedAt: new Date().toISOString(),
    }
  );

  return sanitizePaymentForClient(updated);
}

/**
 * Strip sensitive internal fields before returning payment objects to clients.
 */
export function sanitizePaymentForClient(payment) {
  if (!payment) return null;
  const { razorpaySignature, ...safe } = payment;
  const { keyId } = ENV.getRazorpayConfig();
  return {
    ...safe,
    gatewayKeyId: payment.isSimulated ? null : keyId || null,
  };
}

export default {
  verifyHmacSha256,
  verifyRazorpaySignature,
  verifyWebhookSignature,
  createSimulatedSignature,
  calculateAdvancePayment,
  calculateRemainingPayment,
  createPaymentOrder,
  verifyPaymentTransaction,
  completeSimulatedOrderForDev,
  processRazorpayWebhook,
  initiateRefund,
  sanitizePaymentForClient,
};
