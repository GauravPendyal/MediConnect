# MediConnect API Reference

Base URL: `http://localhost:3001/api` (or configured `VITE_API_URL`)

## Health
- `GET /health` — Server and service readiness (`mongodb`, `rabbitmq`, `redis`). Never exposes credentials.

## Authentication (`/api/auth`)
- `POST /api/auth/signup` — Register `patient` or `doctor` (`name`, `email`, `password`, `role`, optional `mobile`, `gender`).
- `POST /api/auth/login` — Authenticate (`email`, `password`, `role`).
- `GET /api/auth/me` — *(Auth)* Current authenticated user profile.
- `POST /api/auth/logout` — *(Auth)* Revokes active JWTs by incrementing `tokenVersion`.
- `PUT /api/auth/change-password` — *(Auth)* Change password and rotate JWT.
- `POST /api/auth/forgot-password` — Request one-time password reset email (uniform response).
- `POST /api/auth/reset-password` — Consume one-time token and reset password.

## Payments (`/api/payment`)
- `GET /api/payment/config` — Non-secret payment gateway capabilities.
- `POST /api/payment/webhook` — Razorpay webhook receiver (`X-Razorpay-Signature`).
- `POST /api/payment/create-order` — *(Patient)* Create backend-authoritative payment order.
- `POST /api/payment/verify` — *(Patient)* Verify Razorpay HMAC signature.
- `POST /api/payment/simulate-complete` — *(Patient, Dev-Only)* Complete simulated order when `ENABLE_MOCK_PAYMENTS=true`.
- `GET /api/payment` — *(Auth)* List own payments (or all for admin).
- `GET /api/payment/:paymentId` — *(Auth, Owner/Admin)* Get payment details.
- `POST /api/payment/:paymentId/refund` — *(Auth, Owner/Admin)* Initiate refund.

## Patient (`/api/patient`)
- `GET /api/patient/doctors/public` — Public list of active approved doctors.
- `GET /api/patient/doctors` — *(Auth)* List active approved doctors.
- `GET /api/patient/doctors/:id/slots?date=YYYY-MM-DD` — *(Auth)* Available 30-min slots (`09:00`–`17:00`).
- `GET /api/patient/appointments` — *(Patient)* List own appointments.
- `POST /api/patient/appointments` — *(Patient)* Book appointment (`doctorId`, `date`, `time`, `paymentRecordId`).
- `PUT /api/patient/appointments/:id/cancel` — *(Patient)* Cancel own appointment and trigger refund.
- `PUT /api/patient/appointments/:id/reschedule` — *(Patient)* Reschedule own appointment atomically.
- `GET /api/patient/medical-records` — *(Patient)* Own medical records and treatment summary.
- `GET /api/patient/medical-records/export` — *(Patient)* Export own medical records.
- `GET /api/patient/notifications` — *(Patient)* Own notifications.
- `PUT /api/patient/notifications/read-all` — *(Patient)* Mark all own notifications read.
- `PUT /api/patient/notifications/:id/read` — *(Patient)* Mark specific own notification read.
- `GET /api/patient/profile` / `PUT /api/patient/profile` — *(Patient)* Profile read/update.
- `PUT /api/patient/password` — *(Patient)* Change password.

## Doctor (`/api/doctor`) *(Active Approved Doctor Required)*
- `GET /api/doctor/dashboard-stats` — Today/weekly counts, satisfaction, monthly earnings.
- `GET /api/doctor/today-appointments` — Today's appointments.
- `GET /api/doctor/schedule?startDate=...&endDate=...` — Schedule range.
- `GET /api/doctor/patients` / `POST /api/doctor/add-patient` — Manage doctor's patients.
- `GET /api/doctor/prescriptions` — Doctor's issued prescriptions.
- `POST /api/doctor/create-prescription` — Issue verified prescription & medical record (authorized patients only).
- `PUT /api/doctor/prescriptions/:prescriptionId` / `DELETE /api/doctor/prescriptions/:prescriptionId` — Owner-only update/delete.
- `PUT /api/doctor/appointments/:id/prescribe` — Prescribe for appointment.
- `PUT /api/doctor/appointments/:id/status` — Update appointment status (enforces state machine + refund on cancel).
- `GET /api/doctor/analytics` / `GET /api/doctor/report` — Analytics and CSV/PDF data export.
- `GET /api/doctor/notifications`, `PUT /api/doctor/notifications/read-all`, `PUT /api/doctor/notifications/:id/read`.

## Marketplace, Store & Orders
- `GET /api/marketplace/medicines` / `GET /api/marketplace/medicines/:id` — Public catalog.
- `GET /api/store/cart`, `POST /api/store/cart`, `DELETE /api/store/cart/:itemId` — *(Patient)* Cart operations.
- `POST /api/orders/checkout` — *(Patient)* Atomic checkout with DB pricing, strict prescription validation, and verified payment.
- `GET /api/orders` — *(Auth)* Own order history.
- `GET /api/orders/:id/track` — *(Auth, Owner/Admin)* Track order.
- `PUT /api/orders/:id/cancel` — *(Auth, Owner/Admin)* Cancel order, restore stock, refund if paid.
- `DELETE /api/orders/:id` — *(Auth, Owner)* Delete cancelled order.
- `PUT /api/orders/:id/delivered` — *(Admin or Delivery)* Mark order delivered.

## Search, OCR & Uploads (`/api/search`, `/api/upload`)
- `POST /api/search/upload-prescription` — *(Patient)* Validate image magic bytes, store privately, run OCR (`pending_verification`).
- `GET /api/search/prescription/:id` — *(Owner/Doctor/Admin)* Check OCR status & extracted text.
- `GET /api/search/prescription/:id/image` — *(Owner/Doctor/Admin)* Stream private prescription image.
- `POST /api/search/prescription/:id/verify` — *(Doctor/Admin)* Verify or reject OCR prescription.
- `GET /api/search/global?q=...` — *(Auth)* Global medicine & doctor search.
- `POST /api/upload/profile` / `GET /api/upload/profile/:filename` — *(Auth)* Validated profile photo upload & retrieval.

## Admin (`/api/admin`) *(Admin Role Required)*
- `GET /api/admin/users`, `GET/PUT/DELETE /api/admin/users/:userId`, `POST /api/admin/users/bulk`
- `GET /api/admin/doctors/pending`, `PUT /api/admin/doctors/:id/verify`, `POST /api/admin/doctors/:doctorId/approve`
- `GET /api/admin/appointments`, `GET /api/admin/appointments/:appointmentId`, `PUT /api/admin/appointments/:appointmentId/status`
- `GET /api/admin/payments`
- `GET /api/admin/pharmacy/inventory`, `PUT /api/admin/pharmacy/inventory/:itemId`
- `GET /api/admin/analytics`, `GET /api/admin/activity-logs`, `GET /api/admin/export`, `PUT /api/admin/system/config`
- `GET /api/admin/notifications`, `PUT /api/admin/notifications/read-all`, `PUT /api/admin/notifications/:id/read`
