# Payment Integration Guide

MediConnect integrates with **Razorpay** using server-authoritative order creation, HMAC-SHA256 signature verification, webhook verification, idempotency, and refund handling (`server/services/paymentService.js`, `server/models/paymentModel.js`).

## 1. Real Razorpay Flow

1. **Order Creation (`POST /api/payment/create-order`):**
   - Frontend sends `{ purpose: 'appointment', doctorId }` or `{ purpose: 'order', items: [{ medicineId, quantity }] }` plus an `Idempotency-Key` header.
   - Backend calculates the authoritative INR amount from MongoDB (`users.consultationPrice` or `medicines.price`), creates a Razorpay order via `https://api.razorpay.com/v1/orders`, and persists a `payments` document in `created` state.
   - Client-supplied amounts are never accepted.
2. **Checkout & Signature Verification (`POST /api/payment/verify`):**
   - Frontend opens Razorpay Checkout using the server-returned `gatewayKeyId` and `razorpayOrderId`.
   - Upon completion, backend verifies `razorpay_signature` against `HMAC_SHA256(razorpay_order_id + "|" + razorpay_payment_id, RAZORPAY_KEY_SECRET)` using `crypto.timingSafeEqual`.
   - Ownership (`payment.userId === req.user.userId`) and replay checks (unique `razorpayPaymentId`) are enforced before transitioning status to `paid`.
3. **Business Transaction Binding:**
   - Booking an appointment (`POST /api/patient/appointments`) or placing an online order (`POST /api/orders/checkout`) atomically binds (`consumedById`) the verified `paid` payment record so it cannot be replayed across transactions.
   - If appointment slot reservation fails (`409`), the payment reservation is released cleanly.
4. **Webhooks (`POST /api/payment/webhook`):**
   - Verifies `X-Razorpay-Signature` against the raw HTTP request body (`req.rawBody`) using `RAZORPAY_WEBHOOK_SECRET` and `crypto.timingSafeEqual`.
   - Deduplicates webhook deliveries in `webhookEvents` (`eventId` unique index).
   - Handles `payment.captured` (validating amount/currency), `payment.failed`, and `refund.processed`.
5. **Refunds (`POST /api/payment/:paymentId/refund` & Cancellation Flows):**
   - Eligible appointment and paid order cancellations automatically invoke `initiateRefund`, calling Razorpay's refund API and transitioning the payment to `refunded`.

## 2. Development Mock Payment Adapter (Non-Production Only)

When `NODE_ENV !== 'production'` and `ENABLE_MOCK_PAYMENTS=true`:
- `createOrder` issues a clearly flagged simulated order (`isSimulated: true`, `provider: 'mock_dev'`, prefix `sim_order_`).
- Verification uses a separate dev-only simulation HMAC secret (never `RAZORPAY_KEY_SECRET`).
- In `production`, `ENV.isMockPaymentEnabled()` is unconditionally `false`, `ENV.validateEnv()` refuses startup if `ENABLE_MOCK_PAYMENTS=true`, and `/api/payment/simulate-complete` and `paymentMethod: 'mock'` return `403 Forbidden`.
- **Important:** Simulated payments are for local testing only and never represent real financial charges.

## 3. Required Environment Variables

```env
RAZORPAY_KEY_ID=rzp_test_...
RAZORPAY_KEY_SECRET=...
RAZORPAY_WEBHOOK_SECRET=...
```
