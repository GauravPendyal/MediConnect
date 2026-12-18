/**
 * Store Routes
 */

import express from 'express';
import { getUserCart, addToCart, removeFromCart } from '../controllers/storeController.js';
import { authenticateToken, requireRole } from '../middleware/authMiddleware.js';
import { validateBody, validateParamId } from '../middleware/validate.js';
import { cartItemSchema } from '../validation/schemas.js';

const router = express.Router();

router.use(authenticateToken);
router.use(requireRole('patient'));

router.get('/cart', getUserCart);
router.post('/cart', validateBody(cartItemSchema), addToCart);
router.delete('/cart/:itemId', validateParamId('itemId'), removeFromCart);

export default router;
