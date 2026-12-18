/**
 * Order Controller
 * Handles Checkout, Order History, Tracking, Cancellation, and Delivery Status.
 */

import { getDB } from '../config/mongodb.js';
import {
  placeVerifiedOrder,
  cancelAuthorizedOrder,
  markOrderDeliveredAuthorized,
} from '../services/orderService.js';

/**
 * POST /api/orders/checkout
 */
export async function createOrder(req, res) {
  try {
    const userId = req.user?.userId;
    const idempotencyKey = req.headers['idempotency-key'] || req.body.idempotencyKey;

    const { order, idempotent } = await placeVerifiedOrder({
      userId,
      items: req.body.items,
      shippingAddress: req.body.shippingAddress,
      paymentMethod: req.body.paymentMethod,
      paymentRecordId: req.body.paymentRecordId,
      razorpay_order_id: req.body.razorpay_order_id,
      razorpay_payment_id: req.body.razorpay_payment_id,
      razorpay_signature: req.body.razorpay_signature,
      prescriptionId: req.body.prescriptionId,
      idempotencyKey,
    });

    res.status(idempotent ? 200 : 201).json({
      success: true,
      message: idempotent ? 'Order already placed (idempotent replay)' : 'Order placed successfully',
      idempotent,
      data: order,
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Checkout failed',
      ...(error.requiresPrescription ? { requiresPrescription: true, missingMedicines: error.missingMedicines } : {}),
      ...(error.conflict ? { conflict: true } : {}),
    });
  }
}

/**
 * GET /api/orders
 */
export async function getUserOrders(req, res) {
  try {
    const userId = req.user.userId;
    const page = Math.max(1, parseInt(req.query.page || '1', 10));
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '50', 10)));
    const skip = (page - 1) * limit;

    const db = getDB();
    const orders = await db
      .collection('orders')
      .find({ userId: String(userId) })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .toArray();

    res.json({ success: true, data: orders });
  } catch (error) {
    console.error('Get orders error:', error.message);
    res.status(500).json({ success: false, message: 'Failed to fetch orders' });
  }
}

/**
 * GET /api/orders/:id/track
 */
export async function trackOrder(req, res) {
  try {
    const userId = req.user.userId;
    const { id: orderId } = req.params;
    const db = getDB();

    const query = req.user.role === 'admin' ? { id: orderId } : { id: orderId, userId };
    const order = await db.collection('orders').findOne(query);

    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    const trackingInfo = order.tracking || {
      status: order.status,
      statusHistory: [{ status: order.status, timestamp: order.createdAt, message: 'Order placed' }],
      estimatedDelivery: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
      carrier: 'MediConnect Logistics',
      trackingNumber: `TRK${orderId.slice(0, 8).toUpperCase()}`,
    };

    res.json({
      success: true,
      data: {
        ...order,
        trackingInfo,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to track order' });
  }
}

/**
 * PUT /api/orders/:id/cancel
 */
export async function cancelOrder(req, res) {
  try {
    const { order, refund } = await cancelAuthorizedOrder({
      orderId: req.params.id,
      userId: req.user.userId,
      isAdmin: req.user.role === 'admin',
    });

    res.json({
      success: true,
      message: 'Order cancelled successfully',
      data: order,
      refund,
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Failed to cancel order',
    });
  }
}

/**
 * DELETE /api/orders/:id
 */
export async function deleteOrder(req, res) {
  try {
    const userId = req.user.userId;
    const { id: orderId } = req.params;
    const db = getDB();

    const order = await db.collection('orders').findOne({ id: orderId, userId });
    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found or you do not have permission to delete it',
      });
    }

    if (order.status !== 'cancelled') {
      return res.status(400).json({
        success: false,
        message: 'Only cancelled orders can be deleted',
      });
    }

    const result = await db.collection('orders').deleteOne({ id: order.id, userId });
    if (result.deletedCount === 0) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    res.json({ success: true, message: 'Order deleted successfully' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to delete order' });
  }
}

/**
 * PUT /api/orders/:id/delivered
 */
export async function markOrderDelivered(req, res) {
  try {
    const updated = await markOrderDeliveredAuthorized(req.params.id, req.user.userId);
    res.json({
      success: true,
      message: 'Order marked as delivered',
      data: updated,
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Failed to mark order as delivered',
    });
  }
}
