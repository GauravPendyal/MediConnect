/**
 * Notification Model
 * Stores notifications with user-scoped ownership enforcement.
 */

import crypto from 'crypto';
import { ObjectId } from 'mongodb';
import { getDB } from '../config/mongodb.js';

export function getNotificationsCollection() {
  return getDB().collection('notifications');
}

export async function createNotification(notificationData) {
  const collection = getNotificationsCollection();
  const id = `notif_${crypto.randomUUID()}`;
  const notification = {
    _id: id,
    id,
    userId: notificationData.userId,
    userRole: notificationData.userRole || 'doctor',
    type: notificationData.type || 'info',
    title: notificationData.title,
    message: notificationData.message,
    relatedId: notificationData.relatedId || null,
    metadata: notificationData.metadata || {},
    isRead: false,
    createdAt: new Date().toISOString(),
  };

  await collection.insertOne(notification);
  return notification;
}

export async function getNotificationsByUserId(userId, options = {}) {
  const collection = getNotificationsCollection();
  const query = { userId };
  if (options.unreadOnly) {
    query.isRead = false;
  }
  const limit = Math.min(100, Math.max(1, Number(options.limit) || 50));

  return await collection.find(query).sort({ createdAt: -1 }).limit(limit).toArray();
}

/**
 * Mark a notification as read, enforcing ownership at the DB query level when ownerUserId/ownerRole is provided.
 */
export async function markNotificationAsRead(notificationId, ownerUserId = null, ownerRole = null) {
  const collection = getNotificationsCollection();

  const idMatchers = [{ _id: notificationId }, { id: notificationId }];
  if (typeof notificationId === 'string' && ObjectId.isValid(notificationId) && notificationId.length === 24) {
    idMatchers.push({ _id: new ObjectId(notificationId) });
  }

  const query = { $or: idMatchers };
  if (ownerRole === 'admin') {
    query.userRole = 'admin';
  } else if (ownerUserId) {
    query.userId = ownerUserId;
  }

  const result = await collection.updateOne(query, {
    $set: { isRead: true, readAt: new Date().toISOString() },
  });
  return result.matchedCount > 0;
}

export async function markAllNotificationsAsRead(userId) {
  const collection = getNotificationsCollection();
  const result = await collection.updateMany(
    { userId, isRead: false },
    { $set: { isRead: true, readAt: new Date().toISOString() } }
  );
  return result.modifiedCount;
}

export async function countUnreadNotifications(userId) {
  return await getNotificationsCollection().countDocuments({ userId, isRead: false });
}

export async function getAdminNotifications(options = {}) {
  const collection = getNotificationsCollection();
  const query = { userRole: 'admin' };
  if (options.unreadOnly) {
    query.isRead = false;
  }
  const limit = Math.min(100, Math.max(1, Number(options.limit) || 50));

  return await collection.find(query).sort({ createdAt: -1 }).limit(limit).toArray();
}
