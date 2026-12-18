# Development & Deployment Setup

## Prerequisites
- **Node.js:** v18+ (tested on v22.21.0)
- **MongoDB:** Local MongoDB 7.x or MongoDB Atlas (replica set recommended for multi-document ACID transactions; standalone MongoDB is supported via automatic compensating inventory rollback)
- **Optional Integrations:**
  - **RabbitMQ** (`amqp://localhost:5672`) — asynchronous email, notification, and OCR retry workers
  - **Redis** (`redis://localhost:6379`) — doctor dashboard caching
  - **Elasticsearch** (`http://localhost:9200`) — fuzzy medicine/doctor search (falls back to MongoDB queries when unavailable)

## Local Installation

```bash
npm install
cp .env.example .env.local
```

Configure `.env.local` (for local development without live Razorpay credentials, you may set `ENABLE_MOCK_PAYMENTS=true` explicitly in development only):

```env
NODE_ENV=development
PORT=3001
JWT_SECRET=your-local-dev-secret-at-least-32-chars
MONGODB_URI=mongodb://localhost:27017/mediconnect
MONGODB_DB_NAME=mediconnect
ALLOWED_ORIGINS=http://localhost:5173
CLIENT_URL=http://localhost:5173
VITE_API_URL=http://localhost:3001/api
ENABLE_MOCK_PAYMENTS=true
```

## Database & Seed Scripts

MongoDB indexes are created automatically on startup via `ensureDatabaseIndexes()` (`server/config/dbIndexes.js`).

```bash
node server/scripts/seedDoctors.js
node server/scripts/seedMedicines.js
node server/scripts/seedPatient.js
```

## Running Locally

```bash
# Backend API server
npm run dev:server

# Frontend Vite dev server
npm run dev:frontend

# Optional background workers
npm run worker
node server/workers/ocrWorker.js
```

## Production Deployment

1. Set `NODE_ENV=production` and provide:
   - `JWT_SECRET` (32+ random chars)
   - `MONGODB_URI` (replica set recommended)
   - `ALLOWED_ORIGINS` (explicit comma-separated HTTPS origins)
   - `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`
   - Ensure `ENABLE_MOCK_PAYMENTS` is **unset** or `false` (startup fails if `true` in production).
2. Build the frontend and start the server:

```bash
npm run build
npm run server
```
