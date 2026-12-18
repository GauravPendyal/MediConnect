import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '../..');

let envLoaded = false;
let devEphemeralJwtSecret = null;

const FORBIDDEN_DEFAULT_SECRETS = new Set([
  'your-secret-key-change-in-production',
  'secret',
  'changeme',
  'jwt_secret',
  'default',
]);

/**
 * Load environment variables from .env.local and .env (without overriding OS/process env).
 */
export function loadEnvFiles() {
  if (envLoaded) return;
  const envLocalPath = path.join(ROOT_DIR, '.env.local');
  const envPath = path.join(ROOT_DIR, '.env');

  if (fs.existsSync(envLocalPath)) {
    dotenv.config({ path: envLocalPath, quiet: true });
  }
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, quiet: true });
  }
  envLoaded = true;
}

loadEnvFiles();

export function getNodeEnv() {
  return process.env.NODE_ENV || 'development';
}

export function isProduction() {
  return getNodeEnv() === 'production';
}

export function isTest() {
  return getNodeEnv() === 'test';
}

/**
 * Resolve JWT signing secret.
 * - Production: strictly requires a strong JWT_SECRET (>= 32 chars, not a known placeholder).
 * - Test: requires JWT_SECRET unless explicitly unset (throws when missing so missing-secret checks fail fast).
 * - Development: uses process.env.JWT_SECRET if valid, otherwise generates a per-process CSPRNG secret.
 */
export function getJwtSecret() {
  const configured = process.env.JWT_SECRET?.trim();
  if (configured) {
    if (FORBIDDEN_DEFAULT_SECRETS.has(configured.toLowerCase())) {
      throw new Error('JWT_SECRET uses an insecure forbidden placeholder value.');
    }
    if (isProduction() && configured.length < 32) {
      throw new Error('JWT_SECRET must be at least 32 characters in production.');
    }
    return configured;
  }

  if (isProduction() || isTest()) {
    throw new Error('Missing mandatory JWT_SECRET environment variable.');
  }

  if (!devEphemeralJwtSecret) {
    devEphemeralJwtSecret = crypto.randomBytes(48).toString('hex');
    console.warn('⚠️  JWT_SECRET is not set. Using an ephemeral random secret for this development process only.');
  }
  return devEphemeralJwtSecret;
}

/**
 * Parse explicit CORS allowed origins. Never returns wildcard '*'.
 */
export function getAllowedOrigins() {
  const raw = process.env.ALLOWED_ORIGINS || process.env.CLIENT_URL || '';
  const parsed = raw
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin && origin !== '*');

  if (parsed.length > 0) {
    return parsed;
  }

  if (isProduction()) {
    return [];
  }

  return ['http://localhost:5173', 'http://localhost:3000'];
}

/**
 * Explicit dev-only mock payment gate. Always false in production.
 */
export function isMockPaymentEnabled() {
  if (isProduction()) {
    return false;
  }
  return process.env.ENABLE_MOCK_PAYMENTS === 'true';
}

export function getRazorpayConfig() {
  return {
    keyId: process.env.RAZORPAY_KEY_ID?.trim() || '',
    keySecret: process.env.RAZORPAY_KEY_SECRET?.trim() || '',
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || '',
  };
}

export function isRazorpayConfigured() {
  const { keyId, keySecret } = getRazorpayConfig();
  return Boolean(keyId && keySecret);
}

/**
 * Validate required environment variables at startup.
 */
export function validateEnv(options = {}) {
  const nodeEnv = options.nodeEnv || getNodeEnv();
  const errors = [];

  if (nodeEnv === 'production') {
    if (!process.env.JWT_SECRET || process.env.JWT_SECRET.trim().length < 32) {
      errors.push('JWT_SECRET must be set and at least 32 characters in production.');
    } else if (FORBIDDEN_DEFAULT_SECRETS.has(process.env.JWT_SECRET.trim().toLowerCase())) {
      errors.push('JWT_SECRET must not use an insecure default value.');
    }

    if (!process.env.MONGODB_URI) {
      errors.push('MONGODB_URI must be set in production.');
    }

    if (getAllowedOrigins().length === 0) {
      errors.push('ALLOWED_ORIGINS or CLIENT_URL must specify explicit origin(s) in production.');
    }

    if (process.env.ENABLE_MOCK_PAYMENTS === 'true') {
      errors.push('ENABLE_MOCK_PAYMENTS cannot be enabled in production.');
    }
  } else {
    // Still validate configured JWT_SECRET isn't a known insecure placeholder
    const configured = process.env.JWT_SECRET?.trim();
    if (configured && FORBIDDEN_DEFAULT_SECRETS.has(configured.toLowerCase())) {
      errors.push('JWT_SECRET must not use an insecure default value.');
    }
  }

  if (errors.length > 0) {
    throw new Error(`Environment validation failed:\n- ${errors.join('\n- ')}`);
  }

  return getEnvConfig();
}

export function getEnvConfig() {
  return {
    nodeEnv: getNodeEnv(),
    port: Number(process.env.PORT) || 3001,
    mongodbUri: process.env.MONGODB_URI || 'mongodb://localhost:27017/mediconnect',
    mongodbDbName: process.env.MONGODB_DB_NAME || 'mediconnect',
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || '12h',
    jwtIssuer: 'mediconnect-api',
    jwtAudience: 'mediconnect-client',
    jwtAlgorithm: 'HS256',
    allowedOrigins: getAllowedOrigins(),
    clientUrl: process.env.CLIENT_URL || 'http://localhost:5173',
    rabbitmqUrl: process.env.RABBITMQ_URL || 'amqp://localhost:5672',
    redisUrl: process.env.REDIS_URL || 'redis://localhost:6379',
    elasticsearchNode: process.env.ELASTICSEARCH_NODE || 'http://localhost:9200',
    uploadsDir: path.resolve(ROOT_DIR, process.env.UPLOADS_DIR || 'storage/uploads'),
    publicAssetsDir: path.resolve(ROOT_DIR, 'public/assets'),
    distDir: path.resolve(ROOT_DIR, 'dist'),
    mockPaymentsEnabled: isMockPaymentEnabled(),
    razorpay: getRazorpayConfig(),
  };
}

export const ENV = {
  ROOT_DIR,
  getConfig: getEnvConfig,
  getJwtSecret,
  getAllowedOrigins,
  isProduction,
  isTest,
  isMockPaymentEnabled,
  isRazorpayConfigured,
  getRazorpayConfig,
  validateEnv,
};

export default ENV;
