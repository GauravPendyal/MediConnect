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

## Production Deployment (Split Frontend + Backend)

### 1. Backend API (Render Free Web Service via `render.yaml` + MongoDB Atlas M0)
1. Provision a free **M0 Cluster** in [MongoDB Atlas](https://www.mongodb.com/atlas), create a database user, allow network access (`0.0.0.0/0` for dynamic Render egress), and copy the `mongodb+srv://...` URI.
2. In [Render](https://dashboard.render.com), choose **New → Blueprint**, select `GauravPendyal/MediConnect` (`render.yaml` is already preconfigured with `NODE_ENV=production`, auto-generated `JWT_SECRET`, `/health` check, and your Vercel origins).
3. Paste your MongoDB Atlas URI for `MONGODB_URI` and deploy.
4. Optionally add `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, and SMTP credentials later in Render → **Environment**. Ensure `ENABLE_MOCK_PAYMENTS` remains `false`.

### 2. Frontend UI (Vercel)
`vercel.json` is configured for the Vite static SPA build (`npm run build` → `dist`).
1. Import the GitHub repository into Vercel (Root Directory `.`, Framework Preset `Vite`).
2. Set the Vercel Environment Variable:
   - `VITE_API_URL=https://<your-backend-domain>/api`
3. Deploy — then add the resulting `https://<your-app>.vercel.app` URL to `ALLOWED_ORIGINS` and `CLIENT_URL` on the backend host.
