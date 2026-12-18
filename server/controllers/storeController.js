/**
 * Store Controller
 * Handles Shopping Cart operations with strict integer quantity & stock validation.
 */

import { getCart, updateCart } from '../models/cartModel.js';
import { getMedicineById } from '../models/medicineModel.js';

export async function getUserCart(req, res) {
  try {
    const cart = await getCart(req.user.userId);
    res.json({ success: true, data: cart });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to get cart' });
  }
}

export async function addToCart(req, res) {
  try {
    const userId = req.user.userId;
    const { medicineId, quantity } = req.body;

    if (!Number.isInteger(quantity) || quantity < 0) {
      return res.status(400).json({
        success: false,
        message: 'Quantity must be a non-negative integer',
      });
    }

    const medicine = await getMedicineById(medicineId);
    if (!medicine) {
      return res.status(404).json({ success: false, message: 'Medicine not found' });
    }

    const medicineIdKey = medicine.id;
    if (quantity > 0 && (medicine.stock ?? 0) < quantity) {
      return res.status(400).json({
        success: false,
        message: `Only ${medicine.stock ?? 0} units available in stock`,
        availableStock: medicine.stock ?? 0,
      });
    }

    const cart = await getCart(userId);
    const items = [...(cart.items || [])];
    const existingIndex = items.findIndex(
      (i) => i.medicineId === medicineId || i.medicineId === medicineIdKey
    );

    if (existingIndex > -1) {
      if (quantity === 0) {
        items.splice(existingIndex, 1);
      } else {
        items[existingIndex] = {
          ...items[existingIndex],
          medicineId: medicineIdKey,
          name: medicine.name,
          quantity,
          price: medicine.price,
          stock: medicine.stock,
          requiresPrescription: Boolean(medicine.requiresPrescription),
        };
      }
    } else if (quantity > 0) {
      items.push({
        medicineId: medicineIdKey,
        name: medicine.name,
        price: medicine.price,
        image: medicine.image,
        category: medicine.category,
        quantity,
        stock: medicine.stock,
        requiresPrescription: Boolean(medicine.requiresPrescription),
      });
    }

    const updatedCart = await updateCart(userId, items);
    res.json({ success: true, data: updatedCart });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to update cart' });
  }
}

export async function removeFromCart(req, res) {
  try {
    const userId = req.user.userId;
    const { itemId } = req.params;

    const cart = await getCart(userId);
    const items = (cart.items || []).filter((i) => i.medicineId !== itemId);

    const updatedCart = await updateCart(userId, items);
    res.json({ success: true, data: updatedCart });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to remove item' });
  }
}
