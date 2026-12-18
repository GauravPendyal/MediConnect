# Testing Guide

MediConnect uses **Vitest** and **Supertest** against an isolated MongoDB test database (`mediconnect_test_audit`). External payment gateways and RabbitMQ channels are isolated using test doubles so tests are repeatable and require no live payment credentials.

## Commands

```bash
# Run all automated tests
npm test

# Run tests with V8 code coverage
npm run test:coverage

# Run backend syntax check
npm run lint:syntax

# Build production frontend bundle
npm run build
```

## Test Suites

- `tests/auth.test.js` — Registration, duplicate email, invalid/admin role blocking, password strength, login, expired/revoked JWTs, missing `JWT_SECRET` production fail-fast, hashed single-use password reset tokens.
- `tests/authorization.test.js` — Cross-patient, cross-doctor, notification ownership, delivery role restriction, and pending-doctor access checks.
- `tests/payments.test.js` — Backend order pricing, HMAC-SHA256 signature verification, webhook signature verification & deduplication, amount mismatch, replay prevention, refunds, and production prohibition of mock payments.
- `tests/appointments.test.js` — Verified-payment booking, missing/fake payment rejection, past-date rejection, concurrent slot race conditions (`Promise.all`), rescheduling conflicts, unauthorized cancellations, and status transition state machine.
- `tests/prescriptions.test.js` — Prescription requirement enforcement, expiry/ownership validation, strict medicine matching, OCR numeric/dosage preservation, malicious magic-byte upload rejection, private image access control, and OCR worker idempotency.
- `tests/orders.test.js` — Authoritative DB pricing, negative/invalid quantity rejection, failed-payment inventory protection, multi-item rollback, idempotent checkout retries, and stock restoration on cancellation.
- `tests/workers.test.js` — Event deduplication, bounded worker retries with DLQ routing, and singleton reminder scheduler lifecycle.
