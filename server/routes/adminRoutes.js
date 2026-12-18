import express from 'express';
import rateLimit from 'express-rate-limit';
import { authenticateToken, requireRole } from '../middleware/authMiddleware.js';
import { validateParamId } from '../middleware/validate.js';
import {
  getAllUsers,
  getUserById,
  updateUser,
  deleteUser,
  bulkUpdateUsers,
  getAllAppointments,
  getAppointmentById,
  updateAppointmentStatus,
  getAllPayments,
  getPharmacyInventory,
  updatePharmacyInventory,
  getSystemAnalytics,
  getActivityLogs,
  exportReport,
  getPendingDoctors,
  verifyDoctor,
  updateSystemConfig,
  getAdminNotificationsHandler,
  markAdminNotificationAsRead,
  markAllAdminNotificationsAsRead,
} from '../controllers/adminController.js';

const isTestEnv = process.env.NODE_ENV === 'test';

const analyticsRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTestEnv ? 1000 : 50,
  message: { success: false, message: 'Too many analytics requests. Please try again later.' },
});

const exportRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: isTestEnv ? 1000 : 10,
  message: { success: false, message: 'Too many export requests. Please try again later.' },
});

const router = express.Router();

// All admin routes strictly require authenticated admin
router.use(authenticateToken);
router.use(requireRole('admin'));

// User Management
router.get('/users', getAllUsers);
router.post('/users/bulk', bulkUpdateUsers);
router.get('/users/:userId', validateParamId('userId'), getUserById);
router.put('/users/:userId', validateParamId('userId'), updateUser);
router.delete('/users/:userId', validateParamId('userId'), deleteUser);

// Doctor Approval (canonical PUT /:id/verify + backward-compatible POST /:doctorId/approve)
router.get('/doctors/pending', getPendingDoctors);
router.put('/doctors/:id/verify', validateParamId('id'), verifyDoctor);
router.post('/doctors/:doctorId/approve', validateParamId('doctorId'), async (req, res) => {
  req.params.id = req.params.doctorId;
  req.body = { ...(req.body || {}), action: 'approve' };
  return verifyDoctor(req, res);
});

// Appointments Management
router.get('/appointments', getAllAppointments);
router.get('/appointments/:appointmentId', validateParamId('appointmentId'), getAppointmentById);
router.put('/appointments/:appointmentId/status', validateParamId('appointmentId'), updateAppointmentStatus);

// Payments Management
router.get('/payments', getAllPayments);

// Pharmacy Inventory Management (backed by MongoDB medicines collection)
router.get('/pharmacy/inventory', getPharmacyInventory);
router.put('/pharmacy/inventory/:itemId', validateParamId('itemId'), updatePharmacyInventory);

// System Analytics & Logs & Reports
router.get('/analytics', analyticsRateLimit, getSystemAnalytics);
router.get('/activity-logs', getActivityLogs);
router.get('/export', exportRateLimit, exportReport);
router.put('/system/config', updateSystemConfig);

// Notifications — /read-all MUST precede /:id/read
router.get('/notifications', getAdminNotificationsHandler);
router.put('/notifications/read-all', markAllAdminNotificationsAsRead);
router.put('/notifications/:id/read', validateParamId('id'), markAdminNotificationAsRead);

export default router;
