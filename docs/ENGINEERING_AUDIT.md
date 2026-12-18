# MediConnect — Engineering Audit

**Audit Date:** 2026-12-18  
**Scope:** Full-stack codebase (`server/`, `components/`, `src/`, `utils/`, configuration, scripts, and workers)  
**Methodology:** Static source inspection, endpoint-to-database contract tracing, security & concurrency review. No README claims were assumed functional without verifying code paths.

---

## 1. Architecture Overview & Endpoint-to-Database Map

MediConnect is an Express 5 (ESM) + MongoDB 7.x backend paired with a React 18 + TypeScript + Vite frontend, optional RabbitMQ workers (`emailWorker.js`, `notificationWorker.js`, `ocrWorker.js`), optional Redis cache (`doctorController.js`), and optional Elasticsearch (`searchService.js`).

### Backend Route → Controller → Collection Map

| Mount Prefix | Route File | Auth / Role Middleware | Controller / Handler | Primary Collections |
| :--- | :--- | :--- | :--- | :--- |
| `/api/auth` | `server/routes/authRoutes.js` | **NONE** (public on all routes, including `/pending-doctors`, `/approve-doctor`) | Inline + `authService.js` | `users`, `pending_doctors`, `notifications` |
| `/api/admin` | `server/routes/adminRoutes.js` | `authenticateToken`, `requireRole('admin')` | `adminController.js` | `users`, `pending_doctors`, `appointments`, `auditLogs`, `systemConfig`, `notifications`, **in-memory** (`pharmacyInventory`) |
| `/api/doctor` | `server/routes/doctorRoutes.js` | `authenticateToken`, `requireRole('doctor')` | `doctorController.js` + inline handlers | `appointments`, `patients`, `users`, `prescriptions`, `medicalRecords`, `notifications` |
| `/api/patient` | `server/routes/patientRoutes.js` | Public: `/doctors/public`; Auth: rest (`requireRole('patient')` on most) | `patientController.js`, `doctorController.js` (`getAvailableSlots`) | `users`, `patients`, `appointments`, `medicalRecords`, `notifications` |
| `/api/payment` | `server/routes/paymentRoutes.js` | `authenticateToken` (`requireRole('patient')` on `/create-order`, `/verify`; none on `GET /:paymentId`) | Inline (`paymentController.js` is 0 bytes) | `payments` (unused by `/create-order` & `/verify`!) |
| `/api/orders` | `server/routes/orderRoutes.js` | `authenticateToken` (NO role check on `PUT /:id/delivered`) | `orderController.js` + inline | `orders`, `medicines`, `carts`, `medicalRecords`, `patients`, `notifications` |
| `/api/marketplace` | `server/routes/marketplaceRoutes.js` | Public: `/medicines*`; Auth: `/order`, `/orders` | `marketplaceController.js` | `medicines`, `orders`, `notifications` |
| `/api/store` | `server/routes/storeRoutes.js` | `authenticateToken` | `storeController.js` | `carts`, `medicines` |
| `/api/upload` | `server/routes/uploadRoutes.js` | `authenticateToken` | Inline + `sharp` | Filesystem (`uploads/profiles`) |
| `/api/search` | `server/routes/searchRoutes.js` | `authenticateToken` | `searchController.js` | `prescriptions`, `medicines`, `users`, `notifications` |
| `/api/images` | `server/routes/imageRoutes.js` | Public | Inline + `imageGenerationService.js` | `users`, `medicines` |

### Key Structural Findings (Duplication, Dead Code, Contract Mismatches)

1. **Duplicate Order/Checkout Flows:** `POST /api/orders/checkout` (`orderController.js`) and `POST /api/marketplace/order` (`marketplaceController.js`) implement completely separate order creation paths with inconsistent schemas (`items`, `status`, `paymentId`), neither enforcing real payments or prescriptions.
2. **Duplicate Appointment Services:** `server/models/appointmentModel.js` and `server/services/appointmentService.js` + `server/utils/appointmentUtils.js` + `server/utils/appointmentHelpers.js` duplicate slot validation, rescheduling, and cancellation logic with conflicting schemas and MongoDB 7.x `findOneAndUpdate` return-value bugs (`result.value` in `appointmentService.js`).
3. **Empty / Dead Files:** `server/controllers/paymentController.js` (0 bytes), `components/pages/DoctorsList.tsx` / `PharmacyPage.tsx` (unused by `App.tsx`).
4. **Frontend-Backend Contract Mismatches:**
   - `DoctorRecords.tsx` sends `{ medications }` to `POST /api/doctor/create-prescription`, while `doctorController.js` reads `req.body.medicines` and rejects with 400.
   - `PrescriptionUpload.tsx` polls `GET /api/search/prescription/:id`, which does not exist in `searchRoutes.js`.
   - `BrowseDoctors.tsx` and `LoginPage.tsx` append `/api/...` or `/auth/...` inconsistently onto `VITE_API_URL` (`http://localhost:3001/api`), causing `/api/api/...` double prefixes.
   - `AppointmentBook.tsx` uses hardcoded mock doctors (`id: 1..6`) and hardcoded date `2024-11-28` instead of backend doctor data.
   - `server.js` serves `../../dist` and `../../public/assets` from `server/`, resolving one directory above the repo root.

---

## 2. Detailed Audit Findings

### [AUD-001] Unauthenticated Admin Endpoints in `authRoutes.js` (Privilege Escalation)
- **Severity:** CRITICAL
- **Affected File & Function:** `server/routes/authRoutes.js` (`GET /pending-doctors`, `POST /approve-doctor`)
- **Root Cause:** `GET /api/auth/pending-doctors` and `POST /api/auth/approve-doctor` have no `authenticateToken` or `requireRole('admin')` middleware.
- **Impact:** Any unauthenticated internet user can enumerate pending doctor PII and approve arbitrary doctor accounts.
- **Proposed Remediation:** Remove or lock these duplicate endpoints behind `authenticateToken` and `requireRole('admin')` (canonical endpoints live under `/api/admin/doctors/pending` and `/api/admin/doctors/:id/verify`).
- **Verification Strategy:** Automated tests verifying `401` without token and `403` for non-admin roles.

### [AUD-002] Public Admin Account Registration & Fake Client-Side OAuth
- **Severity:** CRITICAL
- **Affected File & Function:** `server/services/authService.js` (`signupUser`), `server/routes/authRoutes.js` (`POST /signup`), `components/pages/LoginPage.tsx` (`roles`, `handleOAuthSubmit`)
- **Root Cause:** `signupUser` accepts any `role` (including `'admin'`) and sets `status = 'active'` immediately, returning a signed JWT. The frontend also exposes `Admin` on signup and has a simulated OAuth modal that calls `/auth/signup` with a predictable password.
- **Impact:** Any attacker can register an `admin` account and gain full administrative control.
- **Proposed Remediation:** Restrict public signup strictly to `patient` and `doctor` via Zod validation and service-level enforcement; remove admin registration and fake OAuth signup from `LoginPage.tsx`.
- **Verification Strategy:** Automated test attempting `POST /api/auth/signup` with `role: 'admin'` returns `400`/`403`.

### [AUD-003] Hardcoded Fallback JWT Secret & Missing Token Status/Revocation Checks
- **Severity:** CRITICAL
- **Affected File & Function:** `server/middleware/authMiddleware.js` (`authenticateToken`), `server/services/authService.js` (`JWT_SECRET`, `generateToken`)
- **Root Cause:** `JWT_SECRET` falls back to `'your-secret-key-change-in-production'`. Tokens do not specify algorithm constraints, `authenticateToken` does not reject `inactive`/`suspended`/`rejected` users (except doctors inside `requireRole`), and there is no `tokenVersion` for logout/password-change/deactivation revocation.
- **Impact:** Token forgery in any deployment without `JWT_SECRET`; deactivated users and password-reset victims retain valid sessions.
- **Proposed Remediation:** Centralize env config (`server/config/env.js`), fail fast in production if `JWT_SECRET` is missing or weak, pin `HS256` + issuer/audience claims, enforce `user.status === 'active'` in `authenticateToken`, and embed `tokenVersion` checked against DB on every request.
- **Verification Strategy:** Unit/integration tests for missing `JWT_SECRET` in production, expired/tampered JWTs, deactivated user rejection, and token invalidation after password reset/logout.

### [AUD-004] Insecure Password Reset Flow (Weak Token, Plaintext Storage, Exposed Token)
- **Severity:** HIGH
- **Affected File & Function:** `server/routes/authRoutes.js` (`POST /forgot-password`, `POST /reset-password`)
- **Root Cause:** Uses `Math.random().toString(36)` (predictable PRNG), stores plaintext `resetPasswordToken` in MongoDB, does not send email (`TODO` comment), and returns `resetToken` in JSON when `NODE_ENV === 'development'`. Password complexity is only `length >= 6`.
- **Impact:** Attackers can guess or dump reset tokens and hijack accounts.
- **Proposed Remediation:** Use `crypto.randomBytes(32).toString('hex')`, store SHA-256 hash (`resetPasswordTokenHash`), enforce single-use atomic invalidation + short TTL (15-30 min), increment `tokenVersion` on reset, send reset instructions via `emailService`, never return tokens in responses, normalize emails, apply strict rate limiting, and enforce strong password validation.
- **Verification Strategy:** Automated tests verifying hashed storage, single-use enforcement, expiry rejection, non-exposure in response, and uniform response for non-existent emails.

### [AUD-005] Mocked Payment Verification & Client-Controlled Payment Status
- **Severity:** CRITICAL (Release Blocker)
- **Affected File & Function:** `server/routes/paymentRoutes.js` (`/create-order`, `/verify`), `server/services/paymentService.js` (`verifyRazorpaySignature`, `createRazorpayOrder`, `initiateRefund`), `server/controllers/patientController.js` (`bookAppointment`), `server/controllers/orderController.js` (`createOrder`), `components/pages/AppointmentBook.tsx`, `components/patient/DoctorCategorySection.tsx`, `components/patient/CheckoutPage.tsx`
- **Root Cause:** `verifyRazorpaySignature` unconditionally returns `true`. `/api/payment/verify` echoes client input as `'paid'` without persistence or signature checks. `bookAppointment` trusts client-supplied `paymentStatus: 'paid'` and `paymentId`. `orderController` marks `'mock'`, `'upi'`, and `'card'` orders as `'paid'` unconditionally.
- **Impact:** Attackers can book appointments and purchase medicines for free or arbitrary amounts without paying.
- **Proposed Remediation:** Implement real Razorpay integration (backend order creation from DB prices, HMAC-SHA256 `crypto.timingSafeEqual` signature verification, webhook signature verification, persisted `payments` collection with unique gateway IDs, idempotency, state machine, and refunds). Gate simulated mock payments behind an explicit dev-only flag (`ENABLE_MOCK_PAYMENTS=true` & `NODE_ENV !== 'production'`), clearly tagged `isSimulated: true`, and never auto-trust client payment status.
- **Verification Strategy:** Tests for valid signature, invalid signature, invalid webhook signature, amount mismatch, wrong user, duplicate webhook, payment replay, failed payment, refund, and production prohibition of mock payments.

### [AUD-006] Broken Role & Ownership Enforcement (IDOR / BOLA)
- **Severity:** CRITICAL
- **Affected File & Function:**
  - `server/routes/orderRoutes.js` (`PUT /:id/delivered` — any authenticated user can mark any order delivered)
  - `server/routes/doctorRoutes.js` (`PUT /prescriptions/:prescriptionId`, `DELETE /prescriptions/:prescriptionId` — no `doctorId` ownership check; `PUT /notifications/:id/read` — no `userId` check)
  - `server/controllers/patientController.js` (`markPatientNotificationAsRead` — no `userId` check)
  - `server/controllers/adminController.js` (`markAdminNotificationAsRead`, `verifyDoctor` reading `req.params.doctorId` when route param is `:id`)
  - `server/routes/paymentRoutes.js` (`GET /:paymentId` — no ownership or admin check)
- **Root Cause:** Queries filter only by entity ID without scoping to `req.user.userId` or checking role permissions.
- **Impact:** Any authenticated patient can mark orders delivered, read other users' payment records, or mark other users' notifications read; any doctor can modify/delete another doctor's prescriptions.
- **Proposed Remediation:** Enforce `requireRole('admin', 'delivery')` on delivery updates, enforce DB-level `{ id, userId }` / `{ id, doctorId }` / `{ id, patientId }` ownership filters on every user-scoped read/update/delete, and fix `verifyDoctor` param extraction.
- **Verification Strategy:** Cross-user authorization tests for every affected endpoint.

### [AUD-007] Appointment Double-Booking Race Condition & Past/Invalid Transitions
- **Severity:** HIGH
- **Affected File & Function:** `server/models/appointmentModel.js` (`createAppointment`, `rescheduleAppointment`, `updateAppointmentStatus`), `server/config/dbIndexes.js` (`createAppointmentIndexes`), `server/controllers/patientController.js` (`bookAppointment`, `reschedulePatientAppointment`, `cancelPatientAppointment`), `server/controllers/doctorController.js` (`getAvailableSlots`)
- **Root Cause:**
  1. `createAppointment` performs check-then-insert without an atomic unique index (`dbIndexes.js` isn't even called on startup and lacks `unique: true`).
  2. `rescheduleAppointment` sets `query._id = { $ne: excludeAppointmentId }` instead of checking both `id` and `_id`, and lacks a unique constraint guard.
  3. Past dates/times are not rejected in `patientController.bookAppointment` or `reschedulePatientAppointment`.
  4. Time format mismatch (`"09:00 AM"` in `AppointmentBook.tsx` vs `"09:00"` in `getAvailableSlots` and `appointmentModel.js`).
  5. Any status can transition to any status (e.g., `cancelled` -> `completed`).
  6. Cancellation does not trigger payment refund logic.
- **Impact:** Concurrent requests double-book the same doctor slot; past slots can be booked; cancelled appointments can be resurrected; paid cancellations lose funds.
- **Proposed Remediation:** Enforce unique partial index on `(doctorId, date, time)` for active statuses, normalize time to canonical 24h `HH:MM` + timezone-aware validation against past times, validate doctor existence & `active` status, bind verified payment record to appointment, enforce explicit status state machine, and trigger refund on eligible cancellations.
- **Verification Strategy:** Concurrent booking tests (`Promise.all`), past-date rejection, reschedule conflict, unauthorized cancel, invalid state transition, and refund tests.

### [AUD-008] Prescription Bypass, Weak OCR & Insecure Upload Handling
- **Severity:** CRITICAL
- **Affected File & Function:** `server/controllers/orderController.js` (lines 115-155), `server/controllers/marketplaceController.js`, `server/services/ocrService.js`, `server/controllers/searchController.js` (`uploadPrescription`), `server/workers/ocrWorker.js`, `server/server.js` (`/uploads` static), `server/routes/uploadRoutes.js`
- **Root Cause:**
  1. `orderController.js` explicitly logs a warning and **allows checkout** when a prescription-required medicine has no prescription, and catches all errors as non-blocking.
  2. `ocrService.js` corrupts numbers/dosages via `.replace(/[0O]/g, ...)` and `.replace(/[0]/g, 'o')` and collapses newlines before `parseMedicinesFromText` splits on `\n`.
  3. Prescription matching uses loose `.includes()` substring matching and never enforces `status`, `expiry`, or human verification.
  4. `searchController.js` stores only a 200-char preview, exposes `ocr_queue` without deduplication, and `uploadRoutes.js` saves files into publicly served `/uploads` without magic-byte verification.
- **Impact:** Controlled/prescription medicines can be ordered freely without prescriptions; OCR corrupts dosage numbers (`500mg` -> `5oomg`); uploaded files in `/uploads` are publicly accessible without auth.
- **Proposed Remediation:** Enforce strict server-side prescription checks (blocking checkout with `403` when missing/expired/unverified/other-patient), preserve raw OCR text + line structure without `0->o` replacement, require explicit verification status (`verified` / doctor-issued non-expired prescription) for controlled checkout, validate magic bytes + MIME + size on uploads, store sensitive uploads outside public static routes with authenticated owner-only download routes, and make OCR worker idempotent.
- **Verification Strategy:** Tests for missing/expired/other-patient/unverified prescription checkout rejection, medicine matching accuracy, OCR preservation, worker idempotency, and malicious upload rejection.

### [AUD-009] Non-Atomic Inventory Deduction & Checkout Data Integrity Bugs
- **Severity:** HIGH
- **Affected File & Function:** `server/controllers/orderController.js` (`createOrder`, `cancelOrder`), `server/controllers/marketplaceController.js` (`placeOrder`), `server/models/medicineModel.js` (`updateMedicineStock`)
- **Root Cause:**
  1. Stock is deducted in a loop item-by-item without MongoDB transactions or compensating rollback if a subsequent item fails.
  2. Negative or fractional quantities are not rejected in `orderController` / `marketplaceController` (negative quantity passes `stock < qty` and *increments* stock while reducing total).
  3. `orderController` falls back to regex matching `medicine.name` when ID lookup fails (ReDoS + wrong-item risk).
  4. `cancelOrder` does not restore medicine stock.
  5. No idempotency key to prevent duplicate orders on retried requests.
  6. Logs print full item/user/order objects (`console.log`).
- **Impact:** Partial stock loss on checkout failure, negative inventory/free money via negative quantities, duplicate orders on retry, leaked PII in logs.
- **Proposed Remediation:** Validate positive integer quantities via Zod, require valid medicine IDs (no name regex fallback), use MongoDB transactions when replica set is available with automatic compensating rollback fallback on standalone MongoDB, bind payment verification before finalizing paid orders, restore stock atomically on eligible cancellations, support idempotency keys, and scrub sensitive logs.
- **Verification Strategy:** Tests for negative/zero/fractional quantity rejection, partial stock rollback, idempotent checkout retry, failed payment not deducting stock, and cancellation stock restoration.

### [AUD-010] Missing Validation, Unsafe Regex Queries, & Admin In-Memory State
- **Severity:** HIGH
- **Affected File & Function:** All routes/controllers; `adminController.js` (`inMemoryData.pharmacyInventory`, `getAllPayments`, `getAllUsers` regex); `searchController.js` (`RegExp(q)`).
- **Root Cause:** No centralized schema validation (Zod/Joi); unescaped user strings passed into `new RegExp(...)` (ReDoS); `adminController.js` manages hardcoded in-memory `pharmacyInventory` instead of MongoDB `medicines`; `getAllPayments` queries `appointments` instead of `payments`.
- **Impact:** ReDoS vulnerabilities, type confusion, admin inventory changes lost on restart and out of sync with marketplace.
- **Proposed Remediation:** Add centralized Zod validation middleware (`server/middleware/validate.js`), escape regex inputs safely, back admin inventory endpoints with MongoDB `medicines` collection, and read payments from the `payments` collection.

### [AUD-011] Notification, Worker & Scheduler Reliability Gaps
- **Severity:** MEDIUM-HIGH
- **Affected File & Function:** `server/workers/emailWorker.js`, `server/workers/notificationWorker.js`, `server/workers/ocrWorker.js`, `server/services/appointmentReminderService.js`, `server/services/notificationService.js`
- **Root Cause:**
  1. `emailWorker.js` uses `channel.nack(msg, false, true)` on errors, causing infinite poison-message requeue loops.
  2. `notificationWorker.js` blindly `ack`s failed messages, silently dropping events, and opens a second RabbitMQ connection instead of reusing `config/rabbitmq.js`.
  3. No dead-letter exchanges/queues (`DLQ`) or idempotent consumer deduplication (`processedEvents`).
  4. `startReminderScheduler` does not guard against duplicate intervals, and parses `Date` / `12h` times inconsistently.
- **Impact:** Poison-pill infinite loops or silent notification loss; duplicate reminders.
- **Proposed Remediation:** Add retry headers + DLQ routing, idempotent event consumer tracking, singleton scheduler guard with clean `stop()` for graceful shutdown, and non-blocking notification dispatch (with outbox/safe fallback).

### [AUD-012] Production Configuration, Static Paths, CORS & Env Loading Bugs
- **Severity:** HIGH
- **Affected File & Function:** `server/server.js`, `server/config/*.js`, `.env.local`
- **Root Cause:**
  1. `dotenv.config()` only reads `.env`, ignoring `.env.local` if used alone.
  2. CORS defaults to `origin: '*'` with `credentials: true`.
  3. Production static serving uses `path.join(__dirname, '../../dist')` and `../../public/assets`, which resolves outside the project directory (`server/` -> `Mediconnect/` requires `..`, not `../..`).
  4. `/uploads` is mounted as public `express.static`.
  5. No graceful closing of MongoDB, Redis, RabbitMQ, or reminder interval on `SIGTERM`/`SIGINT`.
  6. Rate limits are uniform (`2000/15min`) with no strict limiter on auth/login/reset/payment.
- **Impact:** Production static frontend fails with `ENOENT`; wildcard CORS with credentials violates browser/security rules; uploaded medical/profile files exposed; brute-force attacks possible on auth endpoints.
- **Proposed Remediation:** Create centralized `server/config/env.js` loading `.env` + `.env.local` and validating required production secrets; enforce explicit `ALLOWED_ORIGINS` CORS; fix paths to `path.resolve(__dirname, '../dist')` and `../public/assets`; remove public `/uploads` static exposure for sensitive files; add category-specific rate limiters; implement full graceful shutdown.

### [AUD-013] Frontend Session, Hardcoded URLs & UX Integration Bugs
- **Severity:** HIGH
- **Affected File & Function:** `App.tsx`, `utils/api.ts`, `components/pages/LoginPage.tsx`, `components/pages/BrowseDoctors.tsx`, `components/pages/AppointmentBook.tsx`, `components/patient/DoctorCategorySection.tsx`, `components/patient/CheckoutPage.tsx`, `components/patient/PrescriptionUpload.tsx`, `components/patient/OrdersPage.tsx`, `components/patient/MedicineMarketplace.tsx`, `components/pages/doctor/DoctorRecords.tsx`
- **Root Cause:**
  1. `App.tsx` ignores stored `token` on reload (`isAuthenticated` starts `false`) and never validates session via `/api/auth/me`.
  2. 10+ components bypass `utils/api.ts` and call `fetch('http://localhost:3001/...')` directly or construct broken `${VITE_API_URL}/api/...` URLs.
  3. `AppointmentBook.tsx` uses static mock doctors and fake `setTimeout` payment.
  4. `CheckoutPage.tsx` defaults to `'mock'` wallet and exposes raw card/CVV inputs in frontend state without a real gateway flow.
  5. `PrescriptionUpload.tsx` never renders OCR raw text for verification and polls a non-existent endpoint.
  6. `DoctorRecords.tsx` sends `medications` instead of `medicines`.
- **Proposed Remediation:** Centralize all HTTP calls through `utils/api.ts` (`VITE_API_URL` normalized), add `/api/auth/me` session hydration + 401 auto-logout event, integrate real Razorpay / dev-only simulated payment flow cleanly in appointment & order UI, display OCR text + verification status in `PrescriptionUpload.tsx`, sync `DoctorRecords.tsx` & `PrescriptionModal.tsx` contracts, and wire `AppointmentBook.tsx` to live backend doctors/slots.
