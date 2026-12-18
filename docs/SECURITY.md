# MediConnect Security Architecture & Controls

## 1. Authentication & JWT Security
- **Centralized Configuration (`server/config/env.js`):** Environment variables are loaded from `.env.local` and `.env` without overriding OS-level environment variables. In `production`, `ENV.validateEnv()` fails fast if `JWT_SECRET` is missing, shorter than 32 characters, or matches known insecure defaults.
- **Token Signing & Verification (`server/services/authService.js`, `server/middleware/authMiddleware.js`):**
  - Algorithm pinned to `HS256` with explicit `issuer` (`mediconnect-api`) and `audience` (`mediconnect-client`).
  - Tokens carry minimal claims (`userId`, `role`, `tokenVersion`, `sub`) and expire in `12h` (`JWT_EXPIRES_IN`).
  - Every authenticated request checks the user's current `status` and `tokenVersion` against MongoDB. Logout, password reset, password change, and admin deactivation/role changes increment `tokenVersion`, immediately revoking previously issued tokens.
- **Public Registration Controls:** Public signup (`POST /api/auth/signup`) is strictly restricted to `patient` and `doctor` roles. `admin` and `delivery` accounts cannot be self-registered. Doctors register in `pending_approval` status and cannot access doctor routes or log in until approved by an admin.

## 2. Password Management & Brute-Force Protection
- Passwords require at least 8 characters including uppercase, lowercase, and numeric characters (`strongPasswordSchema` in `server/validation/schemas.js`), hashed with `bcryptjs` (cost factor 12).
- Emails are normalized (`trim().toLowerCase()`) consistently across registration, login, and password resets.
- **Password Reset:**
  - Uses 32-byte `crypto.randomBytes` CSPRNG tokens.
  - Stores only the SHA-256 hash (`resetPasswordTokenHash`) in MongoDB with a 15-minute expiry.
  - Consumes reset tokens atomically via `findOneAndUpdate` (single-use) and increments `tokenVersion`.
  - Never returns reset tokens in API responses and returns uniform responses for unknown emails.
- **Rate Limiting:** Category-specific rate limiters protect `/api/auth/login`, `/api/auth/signup`, `/api/auth/forgot-password`, `/api/auth/reset-password`, `/api/payment/*`, `/api/admin/analytics`, and `/api/admin/export`.

## 3. Authorization & Ownership Enforcement (RBAC / BOLA)
- Every protected endpoint enforces `authenticateToken` and explicit `requireRole(...)`.
- Resource lookups and mutations enforce ownership at the MongoDB query level (`{ id, userId }`, `{ id, doctorId }`, `{ id, patientId }`).
- Order delivery completion (`PUT /api/orders/:id/delivered`) is restricted to `admin` and `delivery` roles.
- Notification read endpoints enforce owner scoping (`userId` or `userRole === 'admin'`).

## 4. Prescription, OCR & Upload Security
- **Prescription Enforcement:** `requiresPrescription: true` medicines are strictly blocked at checkout (`403`) unless the authenticated patient holds a matching, non-expired, `verified` / `active` prescription (`server/services/prescriptionService.js`).
- **OCR Human Verification:** OCR uploads (`POST /api/search/upload-prescription`) preserve raw OCR text and numeric digits, set status to `pending_verification`, and never auto-verify uncertain OCR output for controlled medicine checkout until verified by a doctor or admin (`POST /api/search/prescription/:id/verify`).
- **Upload Security:** Uploaded images are validated against both declared MIME types and actual binary magic bytes (`JPEG`, `PNG`, `GIF`, `WEBP`), bounded to 5 MB, saved with UUID filenames outside public static directories (`storage/uploads/`), and served only through authenticated ownership-checked endpoints (`GET /api/search/prescription/:id/image`, `GET /api/upload/profile/:filename`).

## 5. HTTP, CORS & Data Minimization
- `helmet` configures security headers (`X-Content-Type-Options: nosniff`, etc.).
- CORS uses an explicit `ALLOWED_ORIGINS` allowlist and never uses `*` with `credentials: true`.
- User projections strip `password`, `resetPasswordTokenHash`, and `tokenVersion`. Payment responses strip `razorpaySignature`.
