import { z } from 'zod';

/**
 * Normalize email consistently across all auth and user flows.
 */
export function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

export const emailSchema = z
  .string({ required_error: 'Email is required' })
  .trim()
  .min(3, 'Email is required')
  .max(254, 'Email is too long')
  .email('Invalid email address')
  .transform((val) => val.toLowerCase());

export const strongPasswordSchema = z
  .string({ required_error: 'Password is required' })
  .min(8, 'Password must be at least 8 characters long')
  .max(128, 'Password must not exceed 128 characters')
  .refine((val) => /[a-z]/.test(val), 'Password must contain at least one lowercase letter')
  .refine((val) => /[A-Z]/.test(val), 'Password must contain at least one uppercase letter')
  .refine((val) => /\d/.test(val), 'Password must contain at least one number');

export const safeIdSchema = z
  .string({ required_error: 'ID is required' })
  .trim()
  .min(1, 'ID is required')
  .max(128, 'Invalid ID')
  .regex(/^[a-zA-Z0-9_-]+$/, 'Invalid ID format');

export const publicSignupRoleSchema = z.enum(['patient', 'doctor'], {
  errorMap: () => ({ message: 'Public registration only supports patient or doctor roles' }),
});

export const loginRoleSchema = z.enum(['patient', 'doctor', 'admin', 'delivery'], {
  errorMap: () => ({ message: 'Invalid role' }),
});

export const allRoleSchema = z.enum(['patient', 'doctor', 'admin', 'delivery']);

export const signupSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(120, 'Name is too long'),
  email: emailSchema,
  password: strongPasswordSchema,
  role: publicSignupRoleSchema,
  mobile: z
    .string()
    .trim()
    .regex(/^[+\d\s()-]{7,20}$/, 'Invalid mobile number')
    .optional()
    .or(z.literal('')),
  gender: z.enum(['male', 'female', 'other', 'Male', 'Female', 'Other']).optional().or(z.literal('')),
  specialization: z.string().trim().max(100).optional(),
  qualifications: z.string().trim().max(300).optional(),
  consultationPrice: z.coerce.number().positive().max(100000).optional(),
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required').max(128),
  role: loginRoleSchema,
});

export const forgotPasswordSchema = z.object({
  email: emailSchema,
  role: loginRoleSchema.optional(),
});

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(16, 'Invalid reset token').max(256),
  email: emailSchema,
  role: loginRoleSchema.optional(),
  newPassword: strongPasswordSchema,
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required').max(128),
  newPassword: strongPasswordSchema,
});

export const dateStringSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format');

export const timeStringSchema = z
  .string()
  .trim()
  .min(4, 'Time is required')
  .max(12, 'Invalid time format');

export const createPaymentOrderSchema = z.object({
  purpose: z.enum(['appointment', 'order']).optional().default('appointment'),
  doctorId: safeIdSchema.optional(),
  appointmentDate: dateStringSchema.optional(),
  appointmentTime: timeStringSchema.optional(),
  paymentType: z.enum(['advance', 'full']).optional().default('full'),
  paymentMethod: z.enum(['upi', 'card', 'netbanking', 'razorpay', 'mock']).optional().default('razorpay'),
  items: z
    .array(
      z.object({
        medicineId: safeIdSchema,
        quantity: z.number().int().positive().max(100),
      })
    )
    .optional(),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

export const verifyPaymentSchema = z.object({
  paymentRecordId: safeIdSchema.optional(),
  razorpay_order_id: z.string().trim().min(1, 'Order ID is required').max(128),
  razorpay_payment_id: z.string().trim().min(1, 'Payment ID is required').max(128),
  razorpay_signature: z.string().trim().min(1, 'Signature is required').max(256),
  paymentMethod: z.enum(['upi', 'card', 'netbanking', 'razorpay', 'mock']).optional(),
});

export const refundPaymentSchema = z.object({
  reason: z.string().trim().max(500).optional(),
  amount: z.coerce.number().positive().optional(),
});

export const bookAppointmentSchema = z.object({
  doctorId: safeIdSchema,
  date: dateStringSchema,
  time: timeStringSchema,
  paymentRecordId: safeIdSchema.optional(),
  paymentId: z.string().trim().max(128).optional(),
  paymentOrderId: z.string().trim().max(128).optional(),
  notes: z.string().trim().max(1000).optional(),
  type: z.enum(['consultation', 'follow-up', 'emergency']).optional().default('consultation'),
  timezoneOffsetMinutes: z.coerce.number().int().min(-840).max(840).optional(),
});

export const rescheduleAppointmentSchema = z.object({
  newDate: dateStringSchema,
  newTime: timeStringSchema,
  timezoneOffsetMinutes: z.coerce.number().int().min(-840).max(840).optional(),
});

export const cancelAppointmentSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export const cartItemSchema = z.object({
  medicineId: safeIdSchema,
  quantity: z.number().int('Quantity must be an integer').min(0).max(100),
});

export const checkoutSchema = z.object({
  items: z
    .array(
      z.object({
        medicineId: safeIdSchema,
        quantity: z.number().int('Quantity must be a positive integer').positive('Quantity must be at least 1').max(100),
      })
    )
    .min(1, 'Cart cannot be empty')
    .max(50, 'Too many items in one order'),
  shippingAddress: z.string().trim().min(5, 'Shipping address is required').max(500),
  paymentMethod: z.enum(['razorpay', 'upi', 'card', 'cod', 'mock']),
  paymentRecordId: safeIdSchema.optional(),
  razorpay_order_id: z.string().trim().max(128).optional(),
  razorpay_payment_id: z.string().trim().max(128).optional(),
  razorpay_signature: z.string().trim().max(256).optional(),
  prescriptionId: safeIdSchema.optional(),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

export const verifyPrescriptionSchema = z.object({
  verifiedMedicines: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        dosage: z.string().trim().max(80).optional(),
        frequency: z.string().trim().max(80).optional(),
        duration: z.string().trim().max(80).optional(),
      })
    )
    .optional(),
  notes: z.string().trim().max(1000).optional(),
  approved: z.boolean().optional().default(true),
  expiresAt: z.string().datetime().optional(),
});

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(25),
});
