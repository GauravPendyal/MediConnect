# MediConnect — Telemedicine, Pharmacy & Clinic Management Platform

MediConnect is a full-stack healthcare platform built with React, TypeScript, Tailwind CSS, Express 5 (Node.js ESM), and MongoDB 7.x, with optional integrations for Razorpay payments, Tesseract OCR, RabbitMQ background workers, Redis caching, and Elasticsearch search.

---

## Live Deployment

- **Frontend App (Vercel):** https://mediconnect-amber-gamma.vercel.app
- **Backend API (Render):** https://mediconnect-api-48ry.onrender.com
- **Health Check:** https://mediconnect-api-48ry.onrender.com/health
- **Database:** MongoDB Atlas (M0)
- **Repository:** https://github.com/GauravPendyal/MediConnect

> **Note:** The backend runs on Render's free tier and spins down after 15 minutes of inactivity — the first API request after idle may take ~30–50 seconds to wake up.

---

## Key Capabilities

- **Role-Based Portals (`patient`, `doctor`, `admin`, `delivery`):**
  - **Patients:** Register, manage profiles, upload/review OCR-parsed prescriptions, browse verified doctors and real-time available slots, book/reschedule/cancel appointments, order OTC and prescription medicines, track orders, and view medical records & notifications.
  - **Doctors:** Register (pending admin approval), manage appointments & schedules, confirm/complete appointments, review patient records (scoped to authorized consultations), issue prescriptions, and manage notifications.
  - **Admins:** Review/approve/reject doctor applications, manage user statuses (with JWT `tokenVersion` revocation), inspect pharmacy inventory & orders, and configure appointment fee / system settings.
  - **Delivery / Admin:** Mark shipped orders as delivered (`PUT /api/orders/:id/delivered`).
- **Security & Data Integrity Controls:**
  - HS256 JWT authentication with mandatory strong `JWT_SECRET` in production, `issuer`/`audience` checks, account status enforcement, and `tokenVersion` invalidation on logout, password reset, password change, and deactivation.
  - Admin accounts cannot be registered via public signup; public signup only accepts `patient` and `doctor` roles.
  - Password reset uses CSPRNG (`crypto.randomBytes(32)`), stores only SHA-256 hashes, enforces 15-minute expiry and single-use consumption, and delivers reset emails via `nodemailer`.
  - Zod request validation across auth, appointments, payments, prescriptions, and orders, plus category-specific rate limits and CORS allowlists.
- **Payment & Transaction Integrity:**
  - Authoritative server-side order pricing from MongoDB records (`doctors` fees and `medicines` prices).
  - Razorpay order creation, HMAC-SHA256 `crypto.timingSafeEqual` signature verification, webhook signature verification with event deduplication, and refund initiation.
  - Explicit development-only simulated payment adapter (`ENABLE_MOCK_PAYMENTS=true` & `NODE_ENV !== 'production'`), disabled and rejected with HTTP `403` in production.
- **Appointment, Prescription & Inventory Safety:**
  - Canonical 24-hour slot normalization, timezone-safe past-slot rejection, and a partial unique MongoDB index (`doctor_appointment_slot_unique`) preventing concurrent double booking.
  - Server-side prescription enforcement blocking controlled medicine checkout when prescriptions are missing, expired, unverified, owned by another patient, or missing matching medications/strengths.
  - Magic-byte file validation and private storage (`storage/uploads/prescriptions`) for uploaded prescriptions (not exposed via public static directories).
  - Atomic stock updates using MongoDB transactions on replica sets with compensating rollback fallback on standalone MongoDB, plus `Idempotency-Key` checkout deduplication and stock restoration on order cancellation.

---

## Tech Stack

- **Frontend:** React 18, TypeScript, Vite 7, Tailwind CSS, Lucide Icons, Recharts
- **Backend:** Node.js (ESM), Express 5, MongoDB Node Driver 7.x, Zod, Helmet, Express Rate Limit, BcryptJS, JSONWebToken
- **Optional Infrastructure:** Razorpay REST API, Tesseract.js (OCR), Nodemailer (SMTP), RabbitMQ (`amqplib`), Redis (`redis`), Elasticsearch (`@elastic/elasticsearch`)
- **Testing:** Vitest 5, Supertest, `@vitest/coverage-v8`

---

## Quick Start

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Configure environment:**
   Copy `.env.example` to `.env.local` (or `.env`) and fill in your values.
   Required in development:
   - `MONGODB_URI`, `MONGODB_DB_NAME`
   - `VITE_API_URL=http://localhost:3001/api`
   Additional mandatory variables in `NODE_ENV=production`:
   - `JWT_SECRET` (minimum 32 random characters; startup fails fast otherwise)
   - `ALLOWED_ORIGINS` (explicit comma-separated origins; wildcards rejected)
   - `ENABLE_MOCK_PAYMENTS=false` (must not be `true` in production)

3. **Run services locally:**
   - Start backend API (`http://localhost:3001`): `npm run dev:server`
   - Start frontend (`http://localhost:5173`): `npm run dev:frontend`
   - Start email/background worker: `npm run worker`
   - Start all concurrently: `npm run dev:all`

4. **Verify health & tests:**
   - Health endpoint: `GET http://localhost:3001/health`
   - Syntax check: `npm run lint:syntax`
   - Automated test suite: `npm test`
   - Coverage report: `npm run test:coverage`
   - Production build: `npm run build`

---

## Known Limitations & External Requirements

- **Razorpay Credentials:** Live online payments and gateway refunds require `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET`. Simulated mock payments (`ENABLE_MOCK_PAYMENTS=true`) are strictly restricted to non-production development/testing and are marked `isSimulated: true`.
- **MongoDB Replica Set:** Full multi-document ACID snapshot transactions require a MongoDB replica set; standalone local instances automatically fall back to compensating stock rollback.
- **Optional Services:** RabbitMQ (`RABBITMQ_URL`), Redis (`REDIS_URL`), Elasticsearch (`ELASTICSEARCH_NODE`), and SMTP (`EMAIL_USER`, `EMAIL_PASS`) enhance async delivery, caching, search, and email notifications. When absent locally, core HTTP flows degrade gracefully without crashing, while async queue/email processing stays limited to local fallbacks.
- **OCR Human Verification:** Tesseract OCR extractions stay in `pending_verification` status and require explicit verification (`doctor` or `admin`) before unlocking prescription-required marketplace purchases.

---

## Documentation

- [Engineering Audit](docs/ENGINEERING_AUDIT.md) — Root-cause findings (`AUD-001` to `AUD-013`) and endpoint-to-DB map
- [Remediation Report](docs/REMEDIATION_REPORT.md) — Fix status, modified files, test results, build & health verification
- [Security Architecture](docs/SECURITY.md) — Auth, JWT, password reset, RBAC, uploads, CORS & rate limiting
- [Payment Integration](docs/PAYMENT_INTEGRATION.md) — Razorpay flows, webhook verification, refunds, dev-only mock adapter
- [API Reference](docs/API_REFERENCE.md) — Endpoints, roles, request/response contracts
- [Development Setup](docs/DEVELOPMENT_SETUP.md) — Local environment, database indexes, replica set & optional services
- [Testing Guide](docs/TESTING.md) — Automated suites, isolation, coverage commands
