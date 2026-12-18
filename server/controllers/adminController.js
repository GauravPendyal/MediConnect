import { getDB } from '../config/mongodb.js';
import {
  getAppointmentById as getAppointmentFromModel,
  updateAppointmentStatus as updateAppointmentStatusInModel,
} from '../models/appointmentModel.js';
import { createAuditLog, getAuditLogs } from '../models/auditLogModel.js';
import { getSystemMetrics } from '../services/metricsService.js';
import { cancelAppointmentWithRefund } from '../services/appointmentService.js';
import {
  exportUsersReport,
  exportAppointmentsReport,
  exportPaymentsReport,
  exportActivityLogsReport,
  exportAnalyticsReport,
} from '../services/reportService.js';
import { notify } from '../services/notificationService.js';
import {
  getAdminNotifications,
  markNotificationAsRead,
} from '../models/notificationModel.js';
import { escapeRegex } from '../middleware/validate.js';
import { normalizeEmail } from '../validation/schemas.js';

const USER_SAFE_PROJECTION = {
  password: 0,
  resetPasswordTokenHash: 0,
  resetPasswordToken: 0,
  tokenVersion: 0,
};

/**
 * GET /api/admin/users
 */
export async function getAllUsers(req, res) {
  try {
    const db = getDB();
    const usersCollection = db.collection('users');

    const {
      role,
      status,
      q,
      search,
      page = 1,
      limit = 25,
      sortBy = 'createdAt',
      sortOrder = 'desc',
    } = req.query;

    const searchTerm = q || search;
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 25));
    const skip = (pageNum - 1) * limitNum;

    const allowedSortFields = new Set(['createdAt', 'updatedAt', 'name', 'email', 'role', 'status']);
    const safeSortBy = allowedSortFields.has(sortBy) ? sortBy : 'createdAt';

    const query = {};
    if (role) query.role = role;
    if (status) query.status = status;
    if (searchTerm && typeof searchTerm === 'string' && searchTerm.trim()) {
      const escaped = escapeRegex(searchTerm.trim().slice(0, 100));
      query.$or = [
        { name: { $regex: escaped, $options: 'i' } },
        { email: { $regex: escaped, $options: 'i' } },
        { mobile: { $regex: escaped, $options: 'i' } },
      ];
    }

    const sort = { [safeSortBy]: sortOrder === 'asc' ? 1 : -1 };
    const users = await usersCollection
      .find(query, { projection: USER_SAFE_PROJECTION })
      .sort(sort)
      .skip(skip)
      .limit(limitNum)
      .toArray();

    const total = await usersCollection.countDocuments(query);

    await createAuditLog({
      actorId: req.user.userId,
      actorRole: 'admin',
      action: 'users.list',
      targetType: 'system',
      details: { filters: { role, status }, total },
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    res.json({
      success: true,
      data: users,
      meta: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages: Math.ceil(total / limitNum),
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch users' });
  }
}

export async function getUserById(req, res) {
  try {
    const db = getDB();
    const user = await db
      .collection('users')
      .findOne({ id: req.params.userId }, { projection: USER_SAFE_PROJECTION });

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    res.json({ success: true, data: user });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch user' });
  }
}

export async function updateUser(req, res) {
  try {
    const { userId } = req.params;
    const { name, email, mobile, gender, status, role } = req.body;
    const adminId = req.user.userId;
    const db = getDB();
    const usersCollection = db.collection('users');

    const existingUser = await usersCollection.findOne({ id: userId });
    if (!existingUser) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    if (userId === adminId && (role || status)) {
      return res.status(400).json({
        success: false,
        message: 'Cannot change your own role or status',
      });
    }

    const normalizedEmail = email ? normalizeEmail(email) : null;
    if (normalizedEmail && normalizedEmail !== existingUser.email) {
      const emailExists = await usersCollection.findOne({
        email: normalizedEmail,
        id: { $ne: userId },
      });
      if (emailExists) {
        return res.status(409).json({
          success: false,
          message: 'Email already registered to another user',
        });
      }
    }

    const updateData = { updatedAt: new Date().toISOString() };
    if (name) updateData.name = String(name).trim();
    if (normalizedEmail) updateData.email = normalizedEmail;
    if (mobile !== undefined) updateData.mobile = mobile ? String(mobile).trim() : null;
    if (gender) updateData.gender = String(gender).trim();
    if (status) {
      if (!['active', 'inactive', 'deactivated', 'suspended', 'pending_approval', 'rejected'].includes(status)) {
        return res.status(400).json({ success: false, message: 'Invalid status' });
      }
      updateData.status = status;
    }
    if (role) {
      if (!['patient', 'doctor', 'admin', 'delivery'].includes(role)) {
        return res.status(400).json({ success: false, message: 'Invalid role' });
      }
      updateData.role = role;
    }

    const updateOp = { $set: updateData };
    // Revoke existing sessions if user deactivated or role changed
    if ((status && status !== 'active') || (role && role !== existingUser.role)) {
      updateOp.$inc = { tokenVersion: 1 };
    }

    await usersCollection.updateOne({ id: userId }, updateOp);

    if (status === 'active' || status === 'rejected') {
      await db.collection('pending_doctors').deleteOne({ doctorId: userId });
    }

    const updatedUser = await usersCollection.findOne(
      { id: userId },
      { projection: USER_SAFE_PROJECTION }
    );

    await createAuditLog({
      actorId: adminId,
      actorRole: 'admin',
      action: 'user.updated',
      targetType: 'user',
      targetId: userId,
      details: {
        changes: updateData,
        previous: {
          name: existingUser.name,
          email: existingUser.email,
          role: existingUser.role,
          status: existingUser.status,
        },
      },
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    if (status && status !== existingUser.status) {
      await notify({
        toRole: existingUser.role,
        userId,
        title: 'Account Status Updated',
        message: `Your account status has been changed to ${status}.`,
        type: 'account',
        metadata: { status },
      }).catch(() => {});
    }

    res.json({
      success: true,
      message: 'User updated successfully',
      data: updatedUser,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to update user' });
  }
}

export async function bulkUpdateUsers(req, res) {
  try {
    const { userIds, action, value } = req.body;
    const adminId = req.user.userId;

    if (!Array.isArray(userIds) || userIds.length === 0) {
      return res.status(400).json({ success: false, message: 'User IDs array is required' });
    }
    if (!['role', 'status'].includes(action)) {
      return res.status(400).json({ success: false, message: 'Action must be "role" or "status"' });
    }
    if (!value) {
      return res.status(400).json({ success: false, message: 'Value is required' });
    }
    if (userIds.includes(adminId)) {
      return res.status(400).json({ success: false, message: 'Cannot bulk update your own account' });
    }

    if (action === 'role' && !['patient', 'doctor', 'admin', 'delivery'].includes(value)) {
      return res.status(400).json({ success: false, message: 'Invalid role' });
    }
    if (action === 'status' && !['active', 'inactive', 'deactivated', 'pending_approval', 'rejected'].includes(value)) {
      return res.status(400).json({ success: false, message: 'Invalid status' });
    }

    const db = getDB();
    const updateOp = {
      $set: { [action]: value, updatedAt: new Date().toISOString() },
    };
    if (action === 'role' || (action === 'status' && value !== 'active')) {
      updateOp.$inc = { tokenVersion: 1 };
    }

    const result = await db.collection('users').updateMany({ id: { $in: userIds } }, updateOp);

    await createAuditLog({
      actorId: adminId,
      actorRole: 'admin',
      action: 'bulk.users.updated',
      targetType: 'users',
      details: { userIds, action, value, updatedCount: result.modifiedCount },
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    res.json({
      success: true,
      message: `Bulk update completed: ${result.modifiedCount} users updated`,
      data: {
        updatedCount: result.modifiedCount,
        totalRequested: userIds.length,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to bulk update users' });
  }
}

export async function deleteUser(req, res) {
  try {
    const { userId } = req.params;
    if (userId === req.user.userId) {
      return res.status(400).json({ success: false, message: 'Cannot delete your own admin account' });
    }

    const db = getDB();
    const result = await db.collection('users').deleteOne({ id: userId });
    await db.collection('pending_doctors').deleteOne({ doctorId: userId });

    if (result.deletedCount === 0) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    await createAuditLog({
      actorId: req.user.userId,
      actorRole: 'admin',
      action: 'user.deleted',
      targetType: 'user',
      targetId: userId,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    res.json({
      success: true,
      message: 'User deleted successfully',
      data: { deletedUserId: userId },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to delete user' });
  }
}

export async function getAllAppointments(req, res) {
  try {
    const { status, date, doctorId, patientId, fromDate, toDate, paymentStatus, page = 1, limit = 50 } = req.query;
    const db = getDB();

    const query = {};
    if (status) query.status = status;
    if (doctorId) query.doctorId = doctorId;
    if (patientId) query.patientId = patientId;
    if (paymentStatus) {
      query.$or = [{ 'payment.status': paymentStatus }, { paymentStatus }];
    }
    if (date) {
      query.date = date;
    } else if (fromDate || toDate) {
      query.date = {};
      if (fromDate) query.date.$gte = fromDate;
      if (toDate) query.date.$lte = toDate;
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));
    const skip = (pageNum - 1) * limitNum;

    const appointments = await db
      .collection('appointments')
      .find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .toArray();

    const total = await db.collection('appointments').countDocuments(query);

    const formattedAppointments = appointments.map((appointment) => ({
      id: appointment.id || appointment._id?.toString(),
      _id: appointment._id,
      doctorId: appointment.doctorId,
      doctorName: appointment.doctorName,
      doctorSpecialization: appointment.doctorSpecialization,
      patientId: appointment.patientId,
      patientName: appointment.patientName,
      patientEmail: appointment.patientEmail,
      patientPhone: appointment.patientPhone || 'N/A',
      date: appointment.date,
      time: appointment.time,
      status: appointment.status,
      payment: appointment.payment || {
        status: appointment.paymentStatus || 'pending',
        method: appointment.paymentMethod || null,
        transactionId: appointment.paymentId || null,
        paidAmount: appointment.payment?.paidAmount || 0,
      },
      paymentStatus: appointment.paymentStatus || appointment.payment?.status || 'pending',
      paymentMethod: appointment.paymentMethod || appointment.payment?.method || 'N/A',
      paymentId: appointment.paymentId || appointment.payment?.transactionId || 'N/A',
      transactionTime: appointment.transactionTime || appointment.payment?.timestamp || null,
      notes: appointment.notes || '',
      createdAt: appointment.createdAt,
      updatedAt: appointment.updatedAt,
    }));

    res.json({
      success: true,
      data: formattedAppointments,
      meta: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages: Math.ceil(total / limitNum),
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch appointments' });
  }
}

export async function getAllPayments(req, res) {
  try {
    const { status, method, fromDate, toDate, page = 1, limit = 50 } = req.query;
    const db = getDB();

    const query = {};
    if (status) query.paymentStatus = status;
    if (method) query.paymentMethod = method;
    if (fromDate || toDate) {
      query.createdAt = {};
      if (fromDate) query.createdAt.$gte = fromDate;
      if (toDate) query.createdAt.$lte = toDate;
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));
    const skip = (pageNum - 1) * limitNum;

    const payments = await db
      .collection('payments')
      .find(query, { projection: { razorpaySignature: 0 } })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .toArray();

    const total = await db.collection('payments').countDocuments(query);

    res.json({
      success: true,
      data: payments,
      meta: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages: Math.ceil(total / limitNum),
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch payments' });
  }
}

export async function getAppointmentById(req, res) {
  try {
    const appointment = await getAppointmentFromModel(req.params.appointmentId);
    if (!appointment) {
      return res.status(404).json({ success: false, message: 'Appointment not found' });
    }
    res.json({ success: true, data: appointment });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch appointment' });
  }
}

export async function updateAppointmentStatus(req, res) {
  try {
    const { appointmentId } = req.params;
    const { status, reason } = req.body;

    if (!status) {
      return res.status(400).json({ success: false, message: 'Status is required' });
    }

    let updatedAppointment;
    if (status === 'cancelled') {
      const result = await cancelAppointmentWithRefund({
        appointmentId,
        actorUserId: req.user.userId,
        actorRole: 'admin',
        reason: reason || 'Cancelled by administrator',
      });
      updatedAppointment = result.appointment;
    } else {
      updatedAppointment = await updateAppointmentStatusInModel(appointmentId, status);
      if (!updatedAppointment) {
        return res.status(404).json({ success: false, message: 'Appointment not found' });
      }
    }

    res.json({
      success: true,
      message: 'Appointment updated successfully',
      data: updatedAppointment,
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Failed to update appointment',
    });
  }
}

/**
 * GET /api/admin/pharmacy/inventory (backed by MongoDB medicines collection)
 */
export async function getPharmacyInventory(req, res) {
  try {
    const { status, type, search } = req.query;
    const db = getDB();
    const query = {};
    if (type) query.category = type;
    if (search && typeof search === 'string' && search.trim()) {
      const escaped = escapeRegex(search.trim().slice(0, 100));
      query.$or = [
        { name: { $regex: escaped, $options: 'i' } },
        { manufacturer: { $regex: escaped, $options: 'i' } },
      ];
    }

    let items = await db.collection('medicines').find(query).toArray();
    items = items.map((med) => {
      const stock = Number(med.stock || 0);
      const computedStatus = stock === 0 ? 'out_of_stock' : stock <= 10 ? 'low_stock' : 'in_stock';
      return {
        ...med,
        id: med.id || med._id?.toString(),
        status: med.status || computedStatus,
      };
    });

    if (status) {
      items = items.filter((item) => item.status === status);
    }

    res.json({ success: true, data: items, count: items.length });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch inventory' });
  }
}

/**
 * PUT /api/admin/pharmacy/inventory/:itemId (backed by MongoDB medicines collection)
 */
export async function updatePharmacyInventory(req, res) {
  try {
    const { itemId } = req.params;
    const { stock, price, status } = req.body;
    const db = getDB();

    const updateFields = { updatedAt: new Date().toISOString() };
    if (stock !== undefined) {
      const parsedStock = Number(stock);
      if (!Number.isInteger(parsedStock) || parsedStock < 0) {
        return res.status(400).json({ success: false, message: 'Stock must be a non-negative integer' });
      }
      updateFields.stock = parsedStock;
    }
    if (price !== undefined) {
      const parsedPrice = Number(price);
      if (!Number.isFinite(parsedPrice) || parsedPrice <= 0) {
        return res.status(400).json({ success: false, message: 'Price must be positive' });
      }
      updateFields.price = parsedPrice;
    }
    if (status) updateFields.status = status;

    const updated = await db
      .collection('medicines')
      .findOneAndUpdate({ id: itemId }, { $set: updateFields }, { returnDocument: 'after' });

    if (!updated) {
      return res.status(404).json({ success: false, message: 'Inventory item not found' });
    }

    res.json({ success: true, message: 'Inventory updated successfully', data: updated });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to update inventory' });
  }
}

export async function getSystemAnalytics(req, res) {
  try {
    const { from, to } = req.query;
    const metrics = await getSystemMetrics({ from, to, lowStockThreshold: 10 });
    const db = getDB();

    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const [activeUsers24h, pendingDoctors, totalUsers, totalAppointments, completedAppointments, pendingAppointments] =
      await Promise.all([
        db.collection('users').countDocuments({ updatedAt: { $gte: yesterday } }),
        db.collection('pending_doctors').countDocuments(),
        db.collection('users').countDocuments(),
        db.collection('appointments').countDocuments(),
        db.collection('appointments').countDocuments({ status: 'completed' }),
        db.collection('appointments').countDocuments({ status: { $in: ['pending', 'scheduled', 'confirmed'] } }),
      ]);

    res.json({
      success: true,
      data: {
        ...metrics,
        totalUsers,
        totalPatients: metrics.usersByRole?.patient || 0,
        activeDoctors: await db.collection('users').countDocuments({ role: 'doctor', status: 'active' }),
        pendingDoctors,
        totalAppointments,
        completedAppointments,
        pendingAppointments,
        totalRevenue: metrics.revenueSummary?.totalRevenue || 0,
        activeUsers24h,
        systemHealth: { status: 'healthy', checks: { database: 'connected' } },
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch analytics' });
  }
}

export async function getActivityLogs(req, res) {
  try {
    const { actorId, actorRole, action, targetType, targetId, fromDate, toDate, page = 1, limit = 50, sortBy = 'timestamp', sortOrder = 'desc' } = req.query;
    const filters = {};
    if (actorId) filters.actorId = actorId;
    if (actorRole) filters.actorRole = actorRole;
    if (action) filters.action = action;
    if (targetType) filters.targetType = targetType;
    if (targetId) filters.targetId = targetId;
    if (fromDate) filters.fromDate = fromDate;
    if (toDate) filters.toDate = toDate;

    const result = await getAuditLogs(filters, {
      page: Math.max(1, parseInt(page, 10) || 1),
      limit: Math.min(100, Math.max(1, parseInt(limit, 10) || 50)),
      sortBy,
      sortOrder,
    });

    res.json({ success: true, data: result.logs, meta: result.pagination });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch activity logs' });
  }
}

export async function exportReport(req, res) {
  try {
    const { resource, format = 'csv', from, to } = req.query;
    if (!resource) {
      return res.status(400).json({ success: false, message: 'Resource is required' });
    }

    const db = getDB();
    let reportData;

    switch (resource) {
      case 'users': {
        const users = await db.collection('users').find({}, { projection: USER_SAFE_PROJECTION }).toArray();
        reportData = await exportUsersReport(users, format);
        break;
      }
      case 'appointments': {
        const query = {};
        if (from || to) {
          query.date = {};
          if (from) query.date.$gte = from;
          if (to) query.date.$lte = to;
        }
        const appointments = await db.collection('appointments').find(query).toArray();
        reportData = await exportAppointmentsReport(appointments, format);
        break;
      }
      case 'payments': {
        const query = {};
        if (from || to) {
          query.createdAt = {};
          if (from) query.createdAt.$gte = from;
          if (to) query.createdAt.$lte = to;
        }
        const payments = await db
          .collection('payments')
          .find(query, { projection: { razorpaySignature: 0 } })
          .toArray();
        reportData = await exportPaymentsReport(payments, format);
        break;
      }
      case 'logs': {
        const filters = {};
        if (from) filters.fromDate = from;
        if (to) filters.toDate = to;
        const result = await getAuditLogs(filters, { page: 1, limit: 10000 });
        reportData = await exportActivityLogsReport(result.logs, format);
        break;
      }
      case 'analytics': {
        const metrics = await getSystemMetrics({ from, to });
        reportData = await exportAnalyticsReport(metrics, format);
        break;
      }
      default:
        return res.status(400).json({ success: false, message: 'Invalid resource' });
    }

    await createAuditLog({
      actorId: req.user.userId,
      actorRole: 'admin',
      action: 'report.exported',
      targetType: 'system',
      details: { resource, format, from, to },
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="${resource}-report-${from || 'all'}-${to || 'all'}.csv"`);
      res.send(reportData);
    } else {
      res.json({ success: true, data: reportData });
    }
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to export report' });
  }
}

export async function getPendingDoctors(req, res) {
  try {
    const db = getDB();
    const pendingDoctors = await db.collection('pending_doctors').find({}).toArray();

    const enriched = await Promise.all(
      pendingDoctors.map(async (pending) => {
        const user = await db
          .collection('users')
          .findOne({ id: pending.doctorId }, { projection: USER_SAFE_PROJECTION });
        return {
          ...pending,
          user: user || null,
          credentials: {
            name: user?.name,
            email: user?.email,
            mobile: user?.mobile,
            specialization: pending.specialization,
            qualifications: pending.qualifications,
            documents: pending.documents || [],
          },
        };
      })
    );

    res.json({ success: true, data: enriched });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch pending doctors' });
  }
}

/**
 * PUT /api/admin/doctors/:id/verify & POST /api/admin/doctors/:doctorId/approve
 */
export async function verifyDoctor(req, res) {
  try {
    const doctorId = req.params.id || req.params.doctorId;
    const { action, note } = req.body;
    const adminId = req.user.userId;

    if (!doctorId) {
      return res.status(400).json({ success: false, message: 'Doctor ID is required' });
    }
    if (!action || !['approve', 'reject'].includes(action)) {
      return res.status(400).json({ success: false, message: 'Action must be "approve" or "reject"' });
    }

    const db = getDB();
    const doctor = await db.collection('users').findOne({ id: doctorId, role: 'doctor' });
    if (!doctor) {
      return res.status(404).json({ success: false, message: 'Doctor not found' });
    }

    const newStatus = action === 'approve' ? 'active' : 'rejected';
    await db
      .collection('users')
      .updateOne(
        { id: doctorId },
        { $set: { status: newStatus, updatedAt: new Date().toISOString() } }
      );

    await db.collection('pending_doctors').deleteOne({ doctorId });

    const auditLog = await createAuditLog({
      actorId: adminId,
      actorRole: 'admin',
      action: `doctor.${action}d`,
      targetType: 'doctor',
      targetId: doctorId,
      details: { action, note: note ? String(note).trim() : null, doctorName: doctor.name },
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    await notify({
      toRole: 'doctor',
      userId: doctorId,
      title: action === 'approve' ? 'Doctor Account Approved' : 'Doctor Account Rejected',
      message:
        action === 'approve'
          ? 'Your doctor account has been approved. You can now start accepting appointments.'
          : `Your doctor account has been rejected.${note ? ` Reason: ${note}` : ''}`,
      type: 'account',
      metadata: { action, note },
    }).catch(() => {});

    res.json({
      success: true,
      message: `Doctor ${action}d successfully`,
      data: { doctorId, status: newStatus, auditId: auditLog.id },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to verify doctor' });
  }
}

export async function updateSystemConfig(req, res) {
  try {
    const { lowStockThreshold, maintenanceMode } = req.body;
    const adminId = req.user.userId;
    const db = getDB();

    const updateData = { updatedAt: new Date().toISOString() };
    if (lowStockThreshold !== undefined) updateData.lowStockThreshold = parseInt(lowStockThreshold, 10);
    if (maintenanceMode !== undefined) updateData.maintenanceMode = Boolean(maintenanceMode);

    await db.collection('systemConfig').updateOne({ id: 'main' }, { $set: updateData }, { upsert: true });

    await createAuditLog({
      actorId: adminId,
      actorRole: 'admin',
      action: 'system.config.updated',
      targetType: 'system',
      details: updateData,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    res.json({ success: true, message: 'System configuration updated', data: updateData });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to update system configuration' });
  }
}

export async function getAdminNotificationsHandler(req, res) {
  try {
    const { unreadOnly, limit } = req.query;
    const notifications = await getAdminNotifications({
      unreadOnly: unreadOnly === 'true',
      limit: limit ? parseInt(limit, 10) : 50,
    });
    const unreadCount = notifications.filter((n) => !n.isRead).length;
    res.json({ success: true, data: notifications, unreadCount });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch notifications' });
  }
}

export async function markAdminNotificationAsRead(req, res) {
  try {
    const success = await markNotificationAsRead(req.params.id, req.user.userId, 'admin');
    if (success) {
      res.json({ success: true, message: 'Notification marked as read' });
    } else {
      res.status(404).json({ success: false, message: 'Notification not found' });
    }
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to mark notification as read' });
  }
}

export async function markAllAdminNotificationsAsRead(req, res) {
  try {
    const db = getDB();
    const result = await db
      .collection('notifications')
      .updateMany({ userRole: 'admin', isRead: false }, { $set: { isRead: true, readAt: new Date().toISOString() } });
    res.json({
      success: true,
      message: `${result.modifiedCount} notifications marked as read`,
      count: result.modifiedCount,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to mark all notifications as read' });
  }
}
