/**
 * Marketplace Controller
 * Delegates order creation to the unified verified orderService to eliminate insecure bypasses.
 */

import {
  getAllMedicines,
  getMedicineById,
  searchMedicinesInDB,
} from '../models/medicineModel.js';
import { getOrdersByUserId } from '../models/orderModel.js';
import { placeVerifiedOrder } from '../services/orderService.js';
import { searchDocuments } from '../services/searchService.js';

export async function getMedicines(req, res) {
  try {
    const { category, search, limit, page } = req.query;

    if (search && typeof search === 'string' && search.trim()) {
      const esResults = await searchDocuments('medicines', search.trim());
      if (esResults) {
        return res.json({
          success: true,
          data: esResults,
          source: 'elasticsearch',
        });
      }

      const dbResults = await searchMedicinesInDB(search.trim());
      return res.json({
        success: true,
        data: dbResults,
        source: 'database',
      });
    }

    const filters = {};
    if (category) filters.category = category;

    const options = {};
    const parsedLimit = limit ? Math.min(100, Math.max(1, parseInt(limit, 10))) : 100;
    options.limit = parsedLimit;
    if (page) options.skip = (Math.max(1, parseInt(page, 10)) - 1) * parsedLimit;

    const medicines = await getAllMedicines(filters, options);
    res.json({ success: true, data: medicines });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch medicines' });
  }
}

export async function getMedicine(req, res) {
  try {
    const medicine = await getMedicineById(req.params.id);
    if (!medicine) {
      return res.status(404).json({ success: false, message: 'Medicine not found' });
    }
    res.json({ success: true, data: medicine });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch medicine' });
  }
}

/**
 * POST /api/marketplace/order
 * Routed through placeVerifiedOrder so stock, prescriptions, and payments are always enforced.
 */
export async function placeOrder(req, res) {
  try {
    const userId = req.user.userId;
    const idempotencyKey = req.headers['idempotency-key'] || req.body.idempotencyKey;

    const { order, idempotent } = await placeVerifiedOrder({
      userId,
      items: req.body.items,
      shippingAddress: req.body.shippingAddress || 'Default Shipping Address',
      paymentMethod: req.body.paymentMethod || 'cod',
      paymentRecordId: req.body.paymentRecordId,
      razorpay_order_id: req.body.razorpay_order_id,
      razorpay_payment_id: req.body.razorpay_payment_id,
      razorpay_signature: req.body.razorpay_signature,
      prescriptionId: req.body.prescriptionId,
      idempotencyKey,
    });

    res.status(idempotent ? 200 : 201).json({
      success: true,
      message: 'Order placed successfully',
      data: order,
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Failed to place order',
    });
  }
}

export async function getUserOrders(req, res) {
  try {
    const orders = await getOrdersByUserId(req.user.userId);
    res.json({ success: true, data: orders });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch orders' });
  }
}
