import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import {
  setupTestDb,
  clearTestCollections,
  teardownTestDb,
  seedTestUser,
  seedTestMedicine,
  signRazorpayTestSignature,
} from './testHelper.js';
import { app } from '../server/server.js';
import { createPaymentOrder, verifyPaymentTransaction } from '../server/services/paymentService.js';
import { getDB } from '../server/config/mongodb.js';

describe('Order Management, Inventory Atomicity & Rollback', () => {
  beforeAll(async () => {
    await setupTestDb();
  });

  beforeEach(async () => {
    await clearTestCollections();
  });

  afterAll(async () => {
    await teardownTestDb();
  });

  it('calculates authoritative DB prices (ignores client price) and rejects invalid/negative quantities', async () => {
    const { token } = await seedTestUser({ role: 'patient' });
    const med = await seedTestMedicine({ id: 'med_p_1', name: 'Vitamin C', price: 150, stock: 10 });

    // Negative quantity rejected
    const negRes = await request(app)
      .post('/api/orders/checkout')
      .set('Authorization', `Bearer ${token}`)
      .send({
        items: [{ medicineId: med.id, quantity: -3 }],
        shippingAddress: '10 Downing Street, City - 500001',
        paymentMethod: 'cod',
      });
    expect(negRes.status).toBe(400);

    // Non-existent medicine rejected (no name-regex fallback)
    const missingMed = await request(app)
      .post('/api/orders/checkout')
      .set('Authorization', `Bearer ${token}`)
      .send({
        items: [{ medicineId: 'med_does_not_exist', name: 'Vitamin C', quantity: 1 }],
        shippingAddress: '10 Downing Street, City - 500001',
        paymentMethod: 'cod',
      });
    expect(missingMed.status).toBe(404);

    // Tampered client price ignored; DB price (150 * 2 = 300) used
    const validRes = await request(app)
      .post('/api/orders/checkout')
      .set('Authorization', `Bearer ${token}`)
      .send({
        items: [{ medicineId: med.id, quantity: 2, price: 1 }],
        totalAmount: 2,
        shippingAddress: '10 Downing Street, City - 500001',
        paymentMethod: 'cod',
      });
    expect(validRes.status).toBe(201);
    expect(validRes.body.data.totalAmount).toBe(300);

    const db = getDB();
    const updatedMed = await db.collection('medicines').findOne({ id: med.id });
    expect(updatedMed.stock).toBe(8);
  });

  it('rolls back inventory cleanly when a multi-item checkout fails mid-way or payment fails', async () => {
    const { user, token } = await seedTestUser({ role: 'patient' });
    const med1 = await seedTestMedicine({ id: 'med_rb_1', name: 'Med One', price: 100, stock: 5 });
    const med2 = await seedTestMedicine({ id: 'med_rb_2', name: 'Med Two', price: 200, stock: 1 });

    const db = getDB();

    // Failed payment must not touch inventory
    const failedPayRes = await request(app)
      .post('/api/orders/checkout')
      .set('Authorization', `Bearer ${token}`)
      .send({
        items: [{ medicineId: med1.id, quantity: 2 }],
        shippingAddress: '10 Downing Street, City - 500001',
        paymentMethod: 'razorpay',
        paymentRecordId: 'pay_nonexistent',
      });
    expect(failedPayRes.status).toBe(402);
    expect((await db.collection('medicines').findOne({ id: med1.id })).stock).toBe(5);

    // Concurrent race where med2 stock drops between pre-check and deduction, or insufficient stock
    // Simulate insufficient stock on med2 directly:
    const insufficientRes = await request(app)
      .post('/api/orders/checkout')
      .set('Authorization', `Bearer ${token}`)
      .send({
        items: [
          { medicineId: med1.id, quantity: 3 },
          { medicineId: med2.id, quantity: 5 },
        ],
        shippingAddress: '10 Downing Street, City - 500001',
        paymentMethod: 'cod',
      });
    expect(insufficientRes.status).toBe(409);
    expect((await db.collection('medicines').findOne({ id: med1.id })).stock).toBe(5);
    expect((await db.collection('medicines').findOne({ id: med2.id })).stock).toBe(1);

    // Duplicate checkout with same Idempotency-Key creates only ONE order and deducts stock ONCE
    const idempKey = 'idemp_order_checkout_12345';
    const order = await createPaymentOrder(
      { userId: user.id, purpose: 'order', items: [{ medicineId: med1.id, quantity: 2 }] },
      {
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({ id: 'order_rzp_cart_1', amount: 20000, currency: 'INR' }),
        }),
      }
    );
    const sig = signRazorpayTestSignature(order.razorpayOrderId, 'pay_rzp_cart_1');
    const verifiedPay = await verifyPaymentTransaction({
      userId: user.id,
      paymentRecordId: order.id,
      razorpay_order_id: order.razorpayOrderId,
      razorpay_payment_id: 'pay_rzp_cart_1',
      razorpay_signature: sig,
    });

    const firstTry = await request(app)
      .post('/api/orders/checkout')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', idempKey)
      .send({
        items: [{ medicineId: med1.id, quantity: 2 }],
        shippingAddress: '10 Downing Street, City - 500001',
        paymentMethod: 'razorpay',
        paymentRecordId: verifiedPay.id,
      });
    expect(firstTry.status).toBe(201);

    const retryTry = await request(app)
      .post('/api/orders/checkout')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', idempKey)
      .send({
        items: [{ medicineId: med1.id, quantity: 2 }],
        shippingAddress: '10 Downing Street, City - 500001',
        paymentMethod: 'razorpay',
        paymentRecordId: verifiedPay.id,
      });
    expect(retryTry.status).toBe(200);
    expect(retryTry.body.idempotent).toBe(true);
    expect(retryTry.body.data.id).toBe(firstTry.body.data.id);
    expect((await db.collection('medicines').findOne({ id: med1.id })).stock).toBe(3);

    // Order cancellation restores stock
    const cancelRes = await request(app)
      .put(`/api/orders/${firstTry.body.data.id}/cancel`)
      .set('Authorization', `Bearer ${token}`);
    expect(cancelRes.status).toBe(200);
    expect((await db.collection('medicines').findOne({ id: med1.id })).stock).toBe(5);
  });
});
