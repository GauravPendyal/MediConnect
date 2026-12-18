import express from 'express';
import rateLimit from 'express-rate-limit';
import { authenticateToken, requireRole } from '../middleware/authMiddleware.js';
import { validateBody, validateParamId } from '../middleware/validate.js';
import {
  createPaymentOrderSchema,
  verifyPaymentSchema,
  refundPaymentSchema,
} from '../validation/schemas.js';
import {
  createOrderHandler,
  verifyPaymentHandler,
  simulateCompleteHandler,
  webhookHandler,
  getPaymentConfigHandler,
  listPaymentsHandler,
  getPaymentHandler,
  refundPaymentHandler,
} from '../controllers/paymentController.js';

const router = express.Router();

const isTestEnv = process.env.NODE_ENV === 'test';
const paymentLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTestEnv ? 1000 : 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many payment requests. Please try again later.' },
});

// Razorpay Webhook (unauthenticated, verified via HMAC-SHA256 signature)
router.post('/webhook', webhookHandler);

// Public non-secret payment gateway capability flags
router.get('/config', getPaymentConfigHandler);

// Authenticated payment endpoints
router.use(authenticateToken);
router.use(paymentLimiter);

router.post('/create-order', requireRole('patient'), validateBody(createPaymentOrderSchema), createOrderHandler);
router.post('/verify', requireRole('patient'), validateBody(verifyPaymentSchema), verifyPaymentHandler);
router.post('/simulate-complete', requireRole('patient'), simulateCompleteHandler);

router.get('/', listPaymentsHandler);
router.get('/:paymentId', validateParamId('paymentId'), getPaymentHandler);
router.post(
  '/:paymentId/refund',
  validateParamId('paymentId'),
  validateBody(refundPaymentSchema),
  refundPaymentHandler
);

export default router;
