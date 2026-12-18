import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import morgan from 'morgan';
import fs from 'fs';
import path from 'path';

// Centralized Environment Configuration (loads .env.local + .env)
import { ENV } from './config/env.js';

// Routes
import authRoutes from './routes/authRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import doctorRoutes from './routes/doctorRoutes.js';
import patientRoutes from './routes/patientRoutes.js';
import marketplaceRoutes from './routes/marketplaceRoutes.js';
import searchRoutes from './routes/searchRoutes.js';
import imageRoutes from './routes/imageRoutes.js';
import storeRoutes from './routes/storeRoutes.js';
import orderRoutes from './routes/orderRoutes.js';
import uploadRoutes from './routes/uploadRoutes.js';
import paymentRoutes from './routes/paymentRoutes.js';

// Config & Services
import { connectRabbitMQ, getChannel, closeRabbitMQ } from './config/rabbitmq.js';
import { connectMongoDB, closeMongoDB, getDB, isMongoConnected } from './config/mongodb.js';
import redisClient, { connectRedis } from './config/redis.js';
import { connectElasticSearch } from './services/searchService.js';
import { startNotificationWorker, stopNotificationWorker } from './workers/notificationWorker.js';
import { startReminderScheduler, stopReminderScheduler } from './services/appointmentReminderService.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';

const config = ENV.getConfig();
const NODE_ENV = config.nodeEnv;

// Validate mandatory secrets and production configuration at startup
if (NODE_ENV !== 'test') {
  ENV.validateEnv();
}

const app = express();

if (NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

// Security Headers
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

// Explicit CORS origin enforcement (never wildcard '*' with credentials)
const allowedOrigins = ENV.getAllowedOrigins();
app.use(
  cors({
    origin(origin, callback) {
      // Allow same-origin / server-to-server requests with no Origin header
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error(`Origin ${origin} not allowed by CORS`));
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key'],
    credentials: true,
  })
);

// HTTP Request Logging (skip verbose request bodies)
if (NODE_ENV === 'development') {
  app.use(morgan('dev'));
} else if (NODE_ENV !== 'test') {
  app.use(
    morgan('combined', {
      skip: (_req, res) => res.statusCode < 400,
    })
  );
}

// General API Rate Limiting
app.use(
  '/api/',
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max: NODE_ENV === 'test' ? 5000 : 1000,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: 'Too many requests. Please try again later.' },
  })
);

// Body parsing with rawBody capture for Razorpay webhook HMAC verification
app.use(
  express.json({
    limit: '10mb',
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  })
);
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Health & Readiness Endpoint (never exposes secrets or internal infrastructure URIs)
app.get('/health', async (_req, res) => {
  try {
    let mongoStatus = 'disconnected';
    if (isMongoConnected()) {
      await getDB().command({ ping: 1 });
      mongoStatus = 'connected';
    }

    const rabbitmqStatus = getChannel() ? 'connected' : 'disconnected';
    const redisStatus = redisClient?.isOpen ? 'connected' : 'disconnected';

    const statusCode = mongoStatus === 'connected' ? 200 : 503;
    res.status(statusCode).json({
      status: mongoStatus === 'connected' ? 'ok' : 'degraded',
      environment: NODE_ENV,
      timestamp: new Date().toISOString(),
      services: {
        mongodb: mongoStatus,
        rabbitmq: rabbitmqStatus,
        redis: redisStatus,
      },
    });
  } catch {
    res.status(503).json({
      status: 'error',
      environment: NODE_ENV,
      timestamp: new Date().toISOString(),
    });
  }
});

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/doctor', doctorRoutes);
app.use('/api/patient', patientRoutes);
app.use('/api/marketplace', marketplaceRoutes);
app.use('/api/search', searchRoutes);
app.use('/api/images', imageRoutes);
app.use('/api/store', storeRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/payment', paymentRoutes);

// Note: Sensitive uploads (prescriptions, profiles) are stored outside public static directories
// and served only through authenticated ownership-checked endpoints.

// Serve public static assets (doctor/medicine catalog images)
if (fs.existsSync(config.publicAssetsDir)) {
  app.use('/assets', express.static(config.publicAssetsDir));
}

// Production Frontend Static Serving
if (NODE_ENV === 'production' && fs.existsSync(config.distDir)) {
  app.use(express.static(config.distDir));

  app.get(/^(?!\/api\/|\/health$).*/, (_req, res) => {
    res.sendFile(path.join(config.distDir, 'index.html'));
  });
}

// 404 & Error Handlers
app.use(notFoundHandler);
app.use(errorHandler);

let serverInstance = null;

export async function shutdownServer(signal = 'SIGTERM') {
  console.log(`${signal} received. Closing server gracefully...`);
  stopReminderScheduler();
  await stopNotificationWorker().catch(() => {});

  if (serverInstance) {
    await new Promise((resolve) => serverInstance.close(resolve));
    serverInstance = null;
  }

  await closeRabbitMQ().catch(() => {});
  if (redisClient?.isOpen) {
    await redisClient.quit().catch(() => {});
  }
  await closeMongoDB().catch(() => {});
}

export async function startServer() {
  try {
    ENV.validateEnv();

    // 1. Required: MongoDB
    const mongoResult = await connectMongoDB();
    if (!mongoResult.success) {
      throw new Error('MongoDB connection failed');
    }

    // 2. Optional: RabbitMQ
    try {
      const rabbitmq = await connectRabbitMQ();
      if (rabbitmq.success && rabbitmq.connection) {
        console.log('✅ RabbitMQ connected');
        startNotificationWorker();
      } else {
        console.warn('⚠️ RabbitMQ not available. Background notifications will use direct fallback.');
      }
    } catch (err) {
      console.warn('⚠️ RabbitMQ connection failed:', err.message);
    }

    // 3. Optional: Redis
    try {
      const redisRes = await connectRedis();
      if (redisRes.success) {
        console.log('✅ Redis connected');
      }
    } catch {
      console.warn('⚠️ Redis not available. Caching disabled.');
    }

    // 4. Optional: ElasticSearch
    try {
      await connectElasticSearch();
    } catch (err) {
      console.warn('⚠️ ElasticSearch not available. Search will fallback to DB.');
    }

    // 5. Singleton Appointment Reminder Scheduler
    startReminderScheduler();

    serverInstance = app.listen(config.port, () => {
      console.log(`🚀 Server running on port ${config.port} (${NODE_ENV})`);
    });

    process.on('SIGTERM', () => shutdownServer('SIGTERM').then(() => process.exit(0)));
    process.on('SIGINT', () => shutdownServer('SIGINT').then(() => process.exit(0)));

    return { server: serverInstance };
  } catch (error) {
    console.error('❌ Server startup failed:', error.message);
    process.exit(1);
  }
}

if (process.env.NODE_ENV !== 'test') {
  startServer();
}

export { app };
