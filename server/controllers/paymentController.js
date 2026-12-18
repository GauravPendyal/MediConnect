import {
  createPaymentOrder,
  verifyPaymentTransaction,
  completeSimulatedOrderForDev,
  processRazorpayWebhook,
  initiateRefund,
  sanitizePaymentForClient,
} from '../services/paymentService.js';
import {
  getPaymentById,
  getPaymentsByPatientId,
  getPaymentsCollection,
} from '../models/paymentModel.js';
import { ENV } from '../config/env.js';

/**
 * POST /api/payment/create-order
 */
export async function createOrderHandler(req, res) {
  try {
    const userId = req.user.userId;
    const idempotencyKey = req.headers['idempotency-key'] || req.body.idempotencyKey;

    const paymentOrder = await createPaymentOrder({
      ...req.body,
      userId,
      idempotencyKey,
    });

    res.status(201).json({
      success: true,
      message: paymentOrder.isSimulated
        ? 'Simulated development payment order created (not a real charge)'
        : 'Payment order created successfully',
      data: {
        ...paymentOrder,
        orderId: paymentOrder.razorpayOrderId,
        paymentRecordId: paymentOrder.id,
      },
    });
  } catch (error) {
    console.error('Create payment order error:', error.message);
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Failed to create payment order',
    });
  }
}

/**
 * POST /api/payment/verify
 */
export async function verifyPaymentHandler(req, res) {
  try {
    const result = await verifyPaymentTransaction({
      userId: req.user.userId,
      ...req.body,
    });

    res.json({
      success: true,
      message: result.isSimulated
        ? 'Simulated development payment verified (non-production mode)'
        : 'Payment verified successfully',
      data: {
        ...result,
        orderId: result.razorpayOrderId,
        paymentId: result.razorpayPaymentId,
      },
    });
  } catch (error) {
    console.error('Verify payment error:', error.message);
    res.status(error.statusCode || 400).json({
      success: false,
      message: error.message || 'Payment verification failed',
    });
  }
}

/**
 * POST /api/payment/simulate-complete (Dev-only explicit endpoint when ENABLE_MOCK_PAYMENTS=true)
 */
export async function simulateCompleteHandler(req, res) {
  if (!ENV.isMockPaymentEnabled()) {
    return res.status(403).json({
      success: false,
      message: 'Simulated payments are disabled in this environment',
    });
  }
  try {
    const { paymentRecordId } = req.body;
    if (!paymentRecordId) {
      return res.status(400).json({ success: false, message: 'paymentRecordId is required' });
    }
    const result = await completeSimulatedOrderForDev(req.user.userId, paymentRecordId);
    res.json({
      success: true,
      message: 'Simulated development payment completed (not a real financial transaction)',
      data: {
        ...result,
        orderId: result.razorpayOrderId,
        paymentId: result.razorpayPaymentId,
      },
    });
  } catch (error) {
    res.status(error.statusCode || 400).json({
      success: false,
      message: error.message || 'Failed to simulate payment',
    });
  }
}

/**
 * POST /api/payment/webhook
 */
export async function webhookHandler(req, res) {
  try {
    const signature = req.headers['x-razorpay-signature'];
    const deliveryId = req.headers['x-razorpay-event-id'] || null;
    const rawBody = req.rawBody || (Buffer.isBuffer(req.body) ? req.body : JSON.stringify(req.body));

    const result = await processRazorpayWebhook(rawBody, signature, deliveryId);
    res.status(200).json({ success: true, data: result });
  } catch (error) {
    console.error('Webhook processing error:', error.message);
    res.status(error.statusCode || 400).json({
      success: false,
      message: error.message || 'Webhook verification failed',
    });
  }
}

/**
 * GET /api/payment/config
 * Publicly exposes non-secret client config (whether Razorpay or dev-mock is active).
 */
export function getPaymentConfigHandler(_req, res) {
  const { keyId } = ENV.getRazorpayConfig();
  res.json({
    success: true,
    data: {
      razorpayConfigured: ENV.isRazorpayConfigured(),
      keyId: ENV.isRazorpayConfigured() ? keyId : null,
      mockPaymentsEnabled: ENV.isMockPaymentEnabled(),
      currency: 'INR',
    },
  });
}

/**
 * GET /api/payment
 * List authenticated user's payments (or all for admin).
 */
export async function listPaymentsHandler(req, res) {
  try {
    const page = Math.max(1, parseInt(req.query.page || '1', 10));
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '25', 10)));

    let payments;
    if (req.user.role === 'admin') {
      const skip = (page - 1) * limit;
      payments = await getPaymentsCollection()
        .find({})
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .toArray();
    } else {
      payments = await getPaymentsByPatientId(req.user.userId, { page, limit });
    }

    res.json({
      success: true,
      data: payments.map(sanitizePaymentForClient),
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch payments',
    });
  }
}

/**
 * GET /api/payment/:paymentId
 */
export async function getPaymentHandler(req, res) {
  try {
    const { paymentId } = req.params;
    const payment = await getPaymentById(paymentId);

    if (!payment) {
      return res.status(404).json({
        success: false,
        message: 'Payment not found',
      });
    }

    if (req.user.role !== 'admin' && payment.userId !== req.user.userId) {
      return res.status(403).json({
        success: false,
        message: 'Access denied',
      });
    }

    res.json({
      success: true,
      data: sanitizePaymentForClient(payment),
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch payment details',
    });
  }
}

/**
 * POST /api/payment/:paymentId/refund
 */
export async function refundPaymentHandler(req, res) {
  try {
    const { paymentId } = req.params;
    const { reason, amount } = req.body || {};

    const refunded = await initiateRefund({
      paymentId,
      requestedBy: req.user.userId,
      isAdmin: req.user.role === 'admin',
      reason,
      amount,
    });

    res.json({
      success: true,
      message: 'Refund processed successfully',
      data: refunded,
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Refund failed',
    });
  }
}
