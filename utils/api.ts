/// <reference types="vite/client" />
import axios from 'axios';

function resolveApiBaseUrl(): string {
  const configured = import.meta.env.VITE_API_URL?.trim();
  if (configured) {
    const cleaned = configured.replace(/\/+$/, '');
    return cleaned.endsWith('/api') ? cleaned : `${cleaned}/api`;
  }
  if (import.meta.env.PROD) {
    return '/api';
  }
  return 'http://localhost:3001/api';
}

export const API_BASE_URL = resolveApiBaseUrl();
export const SERVER_BASE_URL = API_BASE_URL.replace(/\/api$/, '') || '';

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 15000,
});

// Add token to requests if available
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Response interceptor for network, auth, and server errors
api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.code === 'ECONNABORTED' || error.message === 'Network Error') {
      return Promise.reject({
        ...error,
        message: 'Cannot connect to server. Please check your connection and try again.',
        isNetworkError: true,
      });
    }

    if (error.response?.status === 401) {
      const requestUrl = String(error.config?.url || '');
      const isAuthAttempt =
        requestUrl.includes('/auth/login') || requestUrl.includes('/auth/signup');
      if (!isAuthAttempt && typeof window !== 'undefined') {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        window.dispatchEvent(new CustomEvent('mediconnect:unauthorized'));
      }
    }

    return Promise.reject(error);
  }
);

export interface SignupData {
  name: string;
  email: string;
  password: string;
  role: 'patient' | 'doctor';
  mobile?: string;
  gender?: string;
}

export interface LoginData {
  email: string;
  password: string;
  role: 'patient' | 'doctor' | 'admin';
}

export interface AuthResponse {
  success: boolean;
  message: string;
  data: {
    userId: string;
    email: string;
    name: string;
    role: string;
    token?: string;
    status?: string;
  };
}

export const authAPI = {
  signup: async (data: SignupData): Promise<AuthResponse> => {
    const response = await api.post<AuthResponse>('/auth/signup', data);
    if (response.data.success && response.data.data.token) {
      localStorage.setItem('token', response.data.data.token);
      localStorage.setItem('user', JSON.stringify(response.data.data));
    }
    return response.data;
  },

  login: async (data: LoginData): Promise<AuthResponse> => {
    const response = await api.post<AuthResponse>('/auth/login', data);
    if (response.data.success && response.data.data.token) {
      localStorage.setItem('token', response.data.data.token);
      localStorage.setItem('user', JSON.stringify(response.data.data));
    }
    return response.data;
  },

  getMe: async (): Promise<AuthResponse> => {
    const response = await api.get<AuthResponse>('/auth/me');
    return response.data;
  },

  logout: async (): Promise<void> => {
    try {
      await api.post('/auth/logout');
    } catch {
      // Clear local session even if server call fails
    } finally {
      localStorage.removeItem('token');
      localStorage.removeItem('user');
    }
  },

  forgotPassword: async (email: string, role?: string) => {
    const response = await api.post('/auth/forgot-password', { email, role });
    return response.data;
  },

  resetPassword: async (payload: {
    token: string;
    email: string;
    newPassword: string;
    role?: string;
  }) => {
    const response = await api.post('/auth/reset-password', payload);
    return response.data;
  },

  changePassword: async (currentPassword: string, newPassword: string) => {
    const response = await api.put('/auth/change-password', { currentPassword, newPassword });
    if (response.data?.data?.token) {
      localStorage.setItem('token', response.data.data.token);
    }
    return response.data;
  },
};

export const paymentAPI = {
  getConfig: async (): Promise<{
    razorpayConfigured: boolean;
    keyId: string | null;
    mockPaymentsEnabled: boolean;
    currency: string;
  }> => {
    const response = await api.get('/payment/config');
    return response.data.data;
  },

  createOrder: async (
    payload: {
      purpose: 'appointment' | 'order';
      doctorId?: string;
      appointmentDate?: string;
      appointmentTime?: string;
      paymentType?: 'advance' | 'full';
      paymentMethod?: 'upi' | 'card' | 'netbanking' | 'razorpay' | 'mock';
      items?: Array<{ medicineId: string; quantity: number }>;
    },
    idempotencyKey?: string
  ) => {
    const response = await api.post('/payment/create-order', payload, {
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
    });
    return response.data.data;
  },

  verifyPayment: async (payload: {
    paymentRecordId?: string;
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
    paymentMethod?: string;
  }) => {
    const response = await api.post('/payment/verify', payload);
    return response.data.data;
  },

  simulateComplete: async (paymentRecordId: string) => {
    const response = await api.post('/payment/simulate-complete', { paymentRecordId });
    return response.data.data;
  },
};

export default api;
