/**
 * Order Routes
 */

import express from 'express';
import {
  createOrder,
  getUserOrders,
  trackOrder,
  cancelOrder,
  deleteOrder,
  markOrderDelivered,
} from '../controllers/orderController.js';
import { authenticateToken, requireRole } from '../middleware/authMiddleware.js';
import { validateBody, validateParamId } from '../middleware/validate.js';
import { checkoutSchema } from '../validation/schemas.js';

const router = express.Router();

router.use(authenticateToken);

router.post('/checkout', requireRole('patient'), validateBody(checkoutSchema), createOrder);
router.get('/', getUserOrders);
router.get('/:id/track', validateParamId('id'), trackOrder);
router.put('/:id/cancel', validateParamId('id'), cancelOrder);
router.delete('/:id', validateParamId('id'), deleteOrder);
router.put('/:id/delivered', requireRole('admin', 'delivery'), validateParamId('id'), markOrderDelivered);

export default router;
