import { createClient } from 'redis';
import dotenv from 'dotenv';

dotenv.config();

const redisClient = createClient({
  url: process.env.REDIS_URL || 'redis://localhost:6379',
  socket: {
    // Fail fast if Redis is unavailable instead of retrying forever.
    connectTimeout: 2000,
    reconnectStrategy: (retries) => {
      if (retries > 2) {
        return new Error('Redis unavailable');
      }
      return Math.min(retries * 50, 200);
    },
  },
});

redisClient.on('error', (err) => {
  // Don't log connection errors here, handle in connectRedis()
  if (err.code !== 'ECONNREFUSED' && !(err instanceof Error && err.message === 'Redis unavailable')) {
    console.error('Redis Client Error', err);
  }
});

// Connect function
export async function connectRedis() {
  try {
    if (!redisClient.isOpen) {
      await redisClient.connect();
    }
    return { success: true, client: redisClient };
  } catch (error) {
    // Return error instead of throwing
    return { success: false, error };
  }
}

export default redisClient;

