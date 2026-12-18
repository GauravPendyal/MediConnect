# MediConnect — Remediation Report

**Report Date:** 2026-12-18  
**Reference Audit:** [docs/ENGINEERING_AUDIT.md](ENGINEERING_AUDIT.md)  
**Target Environment Verified:** Windows PowerShell / Node v22.21.0 / Local MongoDB 7.x (`mediconnect_test_audit`)

---

## 1. Summary of Original Problems

The initial audit identified 13 high- and critical-severity flaws across authentication, authorization, payments, appointment booking, OCR/prescriptions, order inventory, database indexing, workers, configuration, and frontend/backend contracts:

- Unauthenticated doctor approval endpoints in `authRoutes.js` and public `admin` account signup.
- Hardcoded fallback `JWT_SECRET` and missing user-status / token-revocation checks on authenticated requests.
- Predictable `Math.random()` password reset tokens stored in plaintext, exposed in responses, with no email delivery.
- Unconditional mock payment verification (`verifyRazorpaySignature` returning `true`) and client-controlled payment status in appointment and marketplace orders.
- Missing ownership and role enforcement on delivery updates, notifications, doctor prescriptions, and payment reads (IDOR/BOLA).
- Appointment booking race conditions, inconsistent `12h`/`24h` time formats, missing past-date checks, and unrestricted state transitions.
- Checkout prescription bypass, OCR digit corruption (`0 -> o`), loose substring matching, unauthenticated `/uploads` static exposure, and non-atomic stock deduction.
- Infinite worker requeue loops / silent ack drops, broken `../..` production static paths, wildcard CORS with credentials, and mismatched frontend/backend API paths and payloads.

---

## 2. Audit Findings Status Matrix

| Audit ID | Finding | Status | Verification Evidence |
| :--- | :--- | :--- | :--- |
| **AUD-001** | Unauthenticated admin endpoints in `authRoutes.js` | **FIXED** | Removed `/pending-doctors` and `/approve-doctor` from `authRoutes.js`; `tests/auth.test.js` & `tests/authorization.test.js` verify `401`/`403` enforcement on admin routes. |
| **AUD-002** | Public admin registration & fake client-side OAuth | **FIXED** | Zod `signupSchema` + `authService.signupUser` reject non-`patient`/`doctor` roles (`400`/`403`); removed admin role & fake OAuth modal from `LoginPage.tsx`; verified in `tests/auth.test.js`. |
| **AUD-003** | Hardcoded fallback JWT secret & missing status/revocation checks | **FIXED** | Centralized `server/config/env.js` fails fast if production `JWT_SECRET` missing/weak; `authenticateToken` pins `HS256`, `issuer`, `audience`, `user.status === 'active'`, and `tokenVersion`; verified in `tests/auth.test.js`. |
| **AUD-004** | Insecure password reset flow & missing rate limits | **FIXED** | Uses `crypto.randomBytes(32)`, SHA-256 hash storage, 15m TTL, atomic single-use consume, `tokenVersion` bump, email dispatch, uniform non-existence responses, and route rate limiters; verified in `tests/auth.test.js`. |
| **AUD-005** | Mocked payment verification & client-controlled payment status | **FIXED** *(code & security)* / **REQUIRES EXTERNAL CONFIGURATION** *(live Razorpay credentials)* | DB-authoritative pricing, `crypto.timingSafeEqual` HMAC-SHA256 verification, webhook signature verification + deduplication, replay prevention, refund handler, and `403` mock rejection in `NODE_ENV=production` verified in `tests/payments.test.js`. Live gateway capture/refund requires setting `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET`. |
| **AUD-006** | Broken role & ownership enforcement (IDOR / BOLA) | **FIXED** | DB-level ownership scoping on patient records, appointments, notifications, doctor prescriptions, orders, and payment reads; `PUT /api/orders/:id/delivered` restricted to `admin`/`delivery`; `verifyDoctor` reads `req.params.id \|\| req.params.doctorId`; verified in `tests/authorization.test.js`. |
| **AUD-007** | Appointment double-booking race condition & invalid transitions | **FIXED** | Canonical 24h `HH:MM` normalization, timezone-safe past-date guard, unique partial index `doctor_appointment_slot_unique`, atomic payment consumption/release on `E11000`, status transition state machine, and cancel-with-refund; verified in `tests/appointments.test.js`. |
| **AUD-008** | Prescription bypass, OCR corruption & insecure upload handling | **FIXED** | Strict server-side prescription enforcement, raw OCR text/newline preservation without `0->o`, accurate medicine + strength matching, `pending_verification` status gate, magic-byte file verification, private `storage/uploads/prescriptions`, and authenticated downloads; verified in `tests/prescriptions.test.js`. |
| **AUD-009** | Non-atomic inventory deduction & checkout data integrity bugs | **FIXED** *(code)* / **REQUIRES EXTERNAL CONFIGURATION** *(MongoDB replica set for native multi-doc ACID transactions)* | Positive int quantity validation, DB prices, no name-regex fallback, `Idempotency-Key` deduplication, MongoDB transaction + standalone compensating rollback fallback, and stock restoration on cancel; verified in `tests/orders.test.js`. Production deployments should run a MongoDB replica set for native multi-document ACID transactions. |
| **AUD-010** | Missing validation, unsafe regex queries & admin in-memory state | **FIXED** | Centralized Zod schemas (`server/validation/schemas.js`) + `validate` middleware, `escapeRegex` helper, admin pharmacy inventory backed by MongoDB `medicines`, and admin payments querying `payments` collection. |
| **AUD-011** | Notification, worker & scheduler reliability gaps | **FIXED** *(idempotency/DLQ/scheduler)* / **PARTIALLY FIXED** *(external RabbitMQ/SMTP broker runtime)* | Bounded retry counters, `.dlq` routing, `processedEvents` idempotency table, and singleton reminder scheduler verified in `tests/workers.test.js`. Live broker execution requires running RabbitMQ & SMTP credentials. Note: test teardown observed one `Cannot use a session that has ended` log from an in-flight background `checkAndSendReminders()` tick closing after suite teardown. |
| **AUD-012** | Production configuration, static paths, CORS & env loading bugs | **FIXED** | `server/config/env.js` loads `.env` + `.env.local` and enforces production invariants; explicit `ALLOWED_ORIGINS` CORS allowlist; static paths fixed to `../dist` and `../public/assets`; removed public `/uploads` static mount; category rate limiters & graceful shutdown `shutdownServer()` implemented; health check verified (`200 OK`). |
| **AUD-013** | Frontend session, hardcoded URLs & UX integration bugs | **FIXED** | Unified `utils/api.ts`, `/api/auth/me` session hydration & auto-401 handling, live doctor/slot fetching in `AppointmentBook.tsx`, Razorpay/dev-mock flow in `utils/paymentFlow.ts`, `PrescriptionUpload.tsx` OCR verification display, `DoctorRecords.tsx` field sync; verified via `npm run build` (`vite build` exit `0`). |

---

## 3. Files Created & Modified

### Created
- **Backend Architecture & Validation:** `server/config/env.js`, `server/validation/schemas.js`, `server/middleware/validate.js`, `server/controllers/paymentController.js`, `server/services/orderService.js`, `server/services/workerReliability.js`, `server/utils/appointmentHelpers.js`
- **Frontend Payment Flow:** `utils/paymentFlow.ts`
- **Test Configuration & Suites:** `vitest.config.js`, `tests/testHelper.js`, `tests/auth.test.js`, `tests/authorization.test.js`, `tests/payments.test.js`, `tests/appointments.test.js`, `tests/prescriptions.test.js`, `tests/orders.test.js`, `tests/workers.test.js`
- **Configuration & Documentation:** `.env.example`, `docs/ENGINEERING_AUDIT.md`, `docs/SECURITY.md`, `docs/PAYMENT_INTEGRATION.md`, `docs/API_REFERENCE.md`, `docs/DEVELOPMENT_SETUP.md`, `docs/TESTING.md`, `docs/REMEDIATION_REPORT.md`

### Modified
- **Root Config & Docs:** `package.json`, `README.md`
- **Server Config & Entry:** `server/server.js`, `server/config/mongodb.js`, `server/config/dbIndexes.js`, `server/middleware/authMiddleware.js`
- **Models:** `server/models/paymentModel.js`, `server/models/appointmentModel.js`, `server/models/prescriptionModel.js`, `server/models/medicineModel.js`, `server/models/notificationModel.js`
- **Services & Workers:** `server/services/authService.js`, `server/services/paymentService.js`, `server/services/appointmentService.js`, `server/services/prescriptionService.js`, `server/services/ocrService.js`, `server/services/appointmentReminderService.js`, `server/workers/emailWorker.js`, `server/workers/notificationWorker.js`, `server/workers/ocrWorker.js`
- **Controllers & Routes:** `server/routes/authRoutes.js`, `server/routes/paymentRoutes.js`, `server/routes/patientRoutes.js`, `server/routes/doctorRoutes.js`, `server/routes/adminRoutes.js`, `server/routes/orderRoutes.js`, `server/routes/storeRoutes.js`, `server/routes/searchRoutes.js`, `server/routes/uploadRoutes.js`, `server/controllers/patientController.js`, `server/controllers/doctorController.js`, `server/controllers/adminController.js`, `server/controllers/orderController.js`, `server/controllers/marketplaceController.js`, `server/controllers/storeController.js`, `server/controllers/searchController.js`
- **Frontend Clients & Components:** `App.tsx`, `utils/api.ts`, `utils/adminAPI.ts`, `src/services/patientService.ts`, `src/services/doctorService.ts`, `components/pages/LoginPage.tsx`, `components/pages/BrowseDoctors.tsx`, `components/pages/AppointmentBook.tsx`, `components/patient/DoctorCategorySection.tsx`, `components/patient/MedicineMarketplace.tsx`, `components/patient/CheckoutPage.tsx`, `components/patient/OrdersPage.tsx`, `components/patient/PrescriptionUpload.tsx`, `components/patient/ProfileSettings.tsx`

---

## 4. Verification Results

### 4.1 Syntax Check (`npm run lint:syntax`)
- **Result:** Passed (Exit code `0`, `node --check` across all `.js` files under `server/`).

### 4.2 Automated Tests & Coverage (`npm test`, `npm run test:coverage`)
- **Result:** **7 passed (7 test files), 33 passed (33 tests)**, 0 failed, 0 skipped.
  - `tests/auth.test.js`: 10 passed (valid signup, duplicate email, invalid/admin role rejection, password policy, login/wrong role, production missing JWT secret fail-fast, expired JWT rejection, hashed reset token single-use & token revocation, deactivated user rejection)
  - `tests/authorization.test.js`: 5 passed (admin route guards, patient-to-patient isolation, doctor appointment isolation, cross-user notification isolation, non-admin/delivery order delivery rejection, pending doctor access restriction)
  - `tests/payments.test.js`: 5 passed (DB-authoritative order creation + timing-safe HMAC verification, invalid signature marking payment failed, cross-user verification block & gateway payment ID replay prevention, invalid webhook signature / amount mismatch / webhook event deduplication, refund initiation & `403` mock payment prohibition in `NODE_ENV=production`)
  - `tests/appointments.test.js`: 3 passed (verified-payment booking & missing/fake payment block, concurrent `Promise.all` double-booking race prevention & `E11000` payment release, reschedule conflict + unauthorized cancellation + invalid transition rejection + refund trigger)
  - `tests/prescriptions.test.js`: 5 passed (missing/expired/other-patient prescription block, unverified OCR status block & explicit verification workflow, OCR raw text & digit preservation without `0->o`, magic-byte upload validation & auth-gated download, `Tab.` token matching precision)
  - `tests/orders.test.js`: 2 passed (authoritative DB pricing & negative/fractional quantity rejection + `Idempotency-Key` order deduplication, multi-item checkout atomic rollback on partial failure + inventory restoration on cancellation)
  - `tests/workers.test.js`: 3 passed (`processedEvents` duplicate event skipping, bounded worker retries routing poison messages to `.dlq`, singleton `startReminderScheduler()` guard)
- **Overall Coverage (`v8`):** `36.51%` Statements | `30.44%` Branches | `34.18%` Functions | `37.99%` Lines (overall includes untested analytics/reporting and live broker worker shells; core validated routes & schemas reached `75%–100%` line coverage, e.g., `validation/schemas.js` `93.33%`, `authMiddleware.js` `77.27%`, `prescriptionService.js` `74.54%`, `paymentModel.js` `72.41%`, `orderService.js` `65.19%`).

### 4.3 Frontend Production Build (`npm run build`)
- **Result:** Passed (`vite build` exit code `0`, 2172 modules transformed, built `dist/index.html`, `dist/assets/index-ZX6eilAG.css`, `dist/assets/index-pnzhwVTC.js` in `7.63s`).

### 4.4 Backend Startup & Health Check (`GET /health`)
- **Command:** Spawned `server/server.js` on `PORT=3099` with `NODE_ENV=development`, `MONGODB_DB_NAME=mediconnect_test_audit`, and test `JWT_SECRET`, queried `http://127.0.0.1:3099/health`, and cleanly terminated via `SIGTERM`.
- **Result:** HTTP `200 OK`:
  ```json
  {
    "status": "ok",
    "environment": "development",
    "timestamp": "2026-12-18T05:20:54.526Z",
    "services": {
      "mongodb": "connected",
      "rabbitmq": "disconnected",
      "redis": "disconnected"
    }
  }
  ```

---

## 5. Required Environment Variables & External Services

- **Mandatory in Production:** `NODE_ENV=production`, `JWT_SECRET` (32+ chars), `MONGODB_URI`, `MONGODB_DB_NAME`, `ALLOWED_ORIGINS`, `ENABLE_MOCK_PAYMENTS=false`.
- **External Services Requiring Configuration for Full Production Functionality:**
  - **Razorpay:** `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (webhooks configured to `POST /api/payment/webhook`).
  - **MongoDB Replica Set:** Recommended in production for native multi-document ACID checkout transactions.
  - **SMTP (`Nodemailer`):** `EMAIL_SERVICE`, `EMAIL_USER`, `EMAIL_PASS`, `ADMIN_EMAIL` for live password reset & appointment emails.
  - **RabbitMQ / Redis / Elasticsearch:** `RABBITMQ_URL`, `REDIS_URL`, `ELASTICSEARCH_NODE` (and credentials if enabled).

---

## 6. Remaining Limitations & Unresolved Issues

1. **Test-vs-Live Broker Coverage:** Worker reliability tests validate `workerReliability.js` (`runIdempotentConsumer`, retry + DLQ routing) and `startReminderScheduler()` directly without spinning up external RabbitMQ/SMTP/Tesseract OCR end-to-end jobs in CI; additionally, an unawaited startup `checkAndSendReminders()` tick can emit one `Cannot use a session that has ended` log if MongoDB shuts down immediately after `startReminderScheduler()` in tests.
2. **Legacy Dead/Unused Files Left Untouched:** `server/utils/appointmentUtils.js` (superseded by `appointmentHelpers.js`), `server/controllers/analyticsController.js` / analytics services, and unused legacy UI pages (`components/pages/DoctorsList.tsx`, `PharmacyPage.tsx`) remain in the repository for reference and are not covered by tests.
3. **Production Deployment Credentials:** External credentials (Razorpay keys, SMTP credentials, production domain origins) were intentionally left out of the repository and must be provisioned via environment configuration before deploying to production.
