/**
 * Patient Service
 * API calls for patient dashboard features
 */

import api from '../../utils/api';

export interface Doctor {
  id: string;
  name: string;
  specialization: string;
  experience: string;
  rating: number;
  consultationPrice: number;
  location?: string;
  image: string;
  availability?: string[];
  about?: string;
}

export interface Appointment {
  id: string;
  _id?: string;
  doctorId: string;
  doctorName: string;
  patientId: string;
  patientName: string;
  date: string;
  time: string;
  type: string;
  status: 'scheduled' | 'completed' | 'cancelled' | 'pending' | 'rescheduled' | 'confirmed';
  paymentStatus?: 'pending' | 'paid' | 'failed' | 'refunded';
  paymentMethod?: string;
  paymentId?: string;
  transactionTime?: string;
  location?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Medicine {
  id: string;
  name: string;
  category: string;
  description: string;
  price: number;
  stock: number;
  image: string;
  requiresPrescription: boolean;
}

export interface Notification {
  id: string;
  userId: string;
  userRole: string;
  type: string;
  title: string;
  message: string;
  relatedId?: string;
  isRead: boolean;
  createdAt: string;
}

export interface Order {
  id: string;
  userId: string;
  items: Array<{
    medicineId: string;
    name: string;
    quantity: number;
    price: number;
  }>;
  totalAmount: number;
  status: string;
  paymentStatus?: string;
  paymentMethod?: string;
  createdAt: string;
}

export interface OrderWithTracking extends Order {
  trackingInfo?: {
    status: string;
    estimatedDelivery?: string;
    carrier?: string;
    trackingNumber?: string;
  };
}

export interface PrescriptionOCRResult {
  id: string;
  status: string;
  requiresHumanVerification: boolean;
  ocrConfidence?: number | null;
  rawText: string;
  extractedText: string;
  extractedMedicines: string[];
  structuredMedicines?: Array<{
    rawLine: string;
    name: string;
    strength?: string | null;
    dosageForm?: string | null;
    frequency?: string | null;
    duration?: string | null;
  }>;
  matches: Array<{
    extractedName: string;
    rawLine?: string;
    matchedMedicines: Medicine[];
  }>;
  recommendations?: any;
}

export interface MedicalRecord {
  id: string;
  patientId: string;
  patientName: string;
  patientEmail: string;
  patientAge: number | null;
  patientGender: string | null;
  doctorId: string;
  doctorName: string;
  appointmentId: string;
  appointmentDate: string;
  appointmentTime: string;
  diagnosis: string | null;
  symptoms: string | null;
  prescribedMedicines: Array<{
    name: string;
    dosage: string;
    frequency: string;
    duration: string;
  }>;
  dosageInstructions: string | null;
  followUpDate: string | null;
  notes: string | null;
  vitalSigns: any;
  createdAt: string;
  updatedAt: string;
}

export interface TreatmentSummary {
  totalRecords: number;
  latestDiagnosis: string | null;
  commonDiagnoses: string[];
  prescribedMedicinesHistory: string[];
  lastVisit: string | null;
  doctorsVisited: string[];
  records: MedicalRecord[];
}

export const patientAPI = {
  getDoctors: async (category?: string, search?: string): Promise<Doctor[]> => {
    const params: Record<string, string> = {};
    if (category) params.category = category;
    if (search) params.search = search;
    const response = await api.get('/patient/doctors', { params });
    return response.data.data;
  },

  getPublicDoctors: async (category?: string, search?: string): Promise<Doctor[]> => {
    const params: Record<string, string> = {};
    if (category) params.category = category;
    if (search) params.search = search;
    const response = await api.get('/patient/doctors/public', { params });
    return response.data.data;
  },

  getDoctorSlots: async (
    doctorId: string,
    date: string
  ): Promise<Array<{ time: string; available: boolean }>> => {
    const tzOffset = new Date().getTimezoneOffset();
    const response = await api.get(`/patient/doctors/${encodeURIComponent(doctorId)}/slots`, {
      params: { date, timezoneOffsetMinutes: tzOffset },
    });
    return response.data.data || [];
  },

  bookAppointment: async (data: {
    doctorId: string;
    date: string;
    time: string;
    paymentRecordId: string;
    paymentOrderId?: string;
    notes?: string;
    type?: 'consultation' | 'follow-up' | 'emergency';
    timezoneOffsetMinutes?: number;
  }): Promise<Appointment> => {
    const response = await api.post('/patient/appointments', {
      ...data,
      timezoneOffsetMinutes:
        data.timezoneOffsetMinutes ?? new Date().getTimezoneOffset(),
    });
    return response.data.data;
  },

  getAppointments: async (): Promise<Appointment[]> => {
    const response = await api.get('/patient/appointments');
    return response.data.data;
  },

  getNotifications: async (options?: {
    unreadOnly?: boolean;
    limit?: number;
  }): Promise<{ notifications: Notification[]; unreadCount: number }> => {
    const params: Record<string, string> = {};
    if (options?.unreadOnly) params.unreadOnly = 'true';
    if (options?.limit) params.limit = options.limit.toString();

    const response = await api.get('/patient/notifications', { params });
    return {
      notifications: response.data.data,
      unreadCount: response.data.unreadCount,
    };
  },

  markNotificationAsRead: async (notificationId: string): Promise<void> => {
    await api.put(`/patient/notifications/${encodeURIComponent(notificationId)}/read`);
  },

  markAllNotificationsAsRead: async (): Promise<void> => {
    await api.put('/patient/notifications/read-all');
  },

  getProfile: async (): Promise<any> => {
    const response = await api.get('/patient/profile');
    return response.data.data;
  },

  updateProfile: async (data: Record<string, any>): Promise<any> => {
    const response = await api.put('/patient/profile', data);
    return response.data.data;
  },

  getMedicalRecords: async (): Promise<{
    medicalRecords: MedicalRecord[];
    treatmentSummary: TreatmentSummary;
  }> => {
    const response = await api.get('/patient/medical-records');
    return response.data.data;
  },

  rescheduleAppointment: async (
    appointmentId: string,
    newDate: string,
    newTime: string
  ): Promise<void> => {
    await api.put(`/patient/appointments/${encodeURIComponent(appointmentId)}/reschedule`, {
      newDate,
      newTime,
      timezoneOffsetMinutes: new Date().getTimezoneOffset(),
    });
  },

  cancelAppointment: async (appointmentId: string, reason?: string): Promise<void> => {
    await api.put(`/patient/appointments/${encodeURIComponent(appointmentId)}/cancel`, {
      reason,
    });
  },
};

export const storeAPI = {
  getCart: async () => {
    const response = await api.get('/store/cart');
    return response.data.data;
  },
  setCartItemQuantity: async (medicineId: string, quantity: number) => {
    const response = await api.post('/store/cart', { medicineId, quantity });
    return response.data.data;
  },
  removeCartItem: async (medicineId: string) => {
    const response = await api.delete(`/store/cart/${encodeURIComponent(medicineId)}`);
    return response.data.data;
  },
};

export const marketplaceAPI = {
  getMedicines: async (filters?: {
    category?: string;
    search?: string;
    limit?: number;
    page?: number;
  }): Promise<Medicine[]> => {
    const params: Record<string, string> = {};
    if (filters?.category) params.category = filters.category;
    if (filters?.search) params.search = filters.search;
    if (filters?.limit) params.limit = filters.limit.toString();
    if (filters?.page) params.page = filters.page.toString();

    const response = await api.get('/marketplace/medicines', { params });
    return response.data.data;
  },

  getMedicine: async (id: string): Promise<Medicine> => {
    const response = await api.get(`/marketplace/medicines/${encodeURIComponent(id)}`);
    return response.data.data;
  },

  checkoutOrder: async (
    data: {
      items: Array<{ medicineId: string; quantity: number }>;
      shippingAddress: string;
      paymentMethod: 'razorpay' | 'upi' | 'card' | 'cod' | 'mock';
      paymentRecordId?: string;
      prescriptionId?: string;
    },
    idempotencyKey?: string
  ): Promise<Order> => {
    const response = await api.post('/orders/checkout', data, {
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
    });
    return response.data.data;
  },

  getOrders: async (): Promise<Order[]> => {
    const response = await api.get('/orders');
    return response.data.data;
  },

  cancelOrder: async (orderId: string): Promise<Order> => {
    const response = await api.put(`/orders/${encodeURIComponent(orderId)}/cancel`);
    return response.data.data;
  },

  deleteOrder: async (orderId: string): Promise<void> => {
    await api.delete(`/orders/${encodeURIComponent(orderId)}`);
  },

  trackOrder: async (orderId: string): Promise<OrderWithTracking> => {
    const response = await api.get(`/orders/${encodeURIComponent(orderId)}/track`);
    return response.data.data;
  },
};

export const searchAPI = {
  uploadPrescription: async (image: string): Promise<PrescriptionOCRResult> => {
    const response = await api.post('/search/upload-prescription', { image }, { timeout: 60000 });
    return response.data.data;
  },

  getPrescriptionStatus: async (prescriptionId: string): Promise<PrescriptionOCRResult> => {
    const response = await api.get(`/search/prescription/${encodeURIComponent(prescriptionId)}`);
    return response.data.data;
  },

  globalSearch: async (
    query: string,
    options?: {
      category?: string;
      type?: 'medicine' | 'doctor';
    }
  ): Promise<{ medicines: Medicine[]; doctors: Doctor[] }> => {
    const params: Record<string, string> = { q: query };
    if (options?.category) params.category = options.category;
    if (options?.type) params.type = options.type;

    const response = await api.get('/search/global', { params });
    return response.data.data;
  },
};
