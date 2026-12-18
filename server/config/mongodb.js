import { MongoClient } from 'mongodb';
import { ENV } from './env.js';
import { ensureDatabaseIndexes } from './dbIndexes.js';

const mongoOptions = {
  maxPoolSize: 20,
  serverSelectionTimeoutMS: 5000,
  socketTimeoutMS: 45000,
  family: 4,
};

let client = null;
let db = null;
let isConnecting = false;
let connectionPromise = null;
let indexesEnsured = false;

const connectWithRetry = async (uri, retries = 3, delay = 1000) => {
  for (let i = 0; i < retries; i++) {
    try {
      const newClient = new MongoClient(uri, mongoOptions);
      await newClient.connect();
      return newClient;
    } catch (error) {
      console.warn(`⚠️ MongoDB connection attempt ${i + 1} failed:`, error.message);
      if (i < retries - 1) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      } else {
        throw new Error(`Failed to connect to MongoDB after ${retries} attempts: ${error.message}`);
      }
    }
  }
};

export async function connectMongoDB() {
  if (db && client) return { success: true, client, db };
  if (isConnecting && connectionPromise) return connectionPromise;

  const config = ENV.getConfig();
  isConnecting = true;
  connectionPromise = (async () => {
    try {
      client = await connectWithRetry(config.mongodbUri);
      db = client.db(config.mongodbDbName);

      if (!indexesEnsured) {
        await ensureDatabaseIndexes();
        indexesEnsured = true;
      }

      return { success: true, client, db };
    } catch (error) {
      console.error('❌ MongoDB connection error:', error.message);
      await closeMongoDB();
      return { success: false, error };
    } finally {
      isConnecting = false;
      connectionPromise = null;
    }
  })();

  return await connectionPromise;
}

export function getDB() {
  if (!db) {
    throw new Error('MongoDB not connected. Call connectMongoDB() first.');
  }
  return db;
}

export function getMongoClient() {
  return client;
}

export function isMongoConnected() {
  return Boolean(db && client);
}

export async function closeMongoDB() {
  if (client) {
    await client.close().catch(() => {});
  }
  client = null;
  db = null;
  indexesEnsured = false;
}

export default { connectMongoDB, getDB, getMongoClient, isMongoConnected, closeMongoDB };
