import { paymentAPI } from './api';

declare global {
  interface Window {
    Razorpay?: any;
  }
}

let razorpayScriptPromise: Promise<boolean> | null = null;

function loadRazorpayCheckoutScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.Razorpay) return Promise.resolve(true);
  if (razorpayScriptPromise) return razorpayScriptPromise;

  razorpayScriptPromise = new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => {
      razorpayScriptPromise = null;
      resolve(false);
    };
    document.body.appendChild(script);
  });

  return razorpayScriptPromise;
}

export interface ExecutePaymentResult {
  paymentRecordId: string;
  razorpayOrderId: string;
  razorpayPaymentId: string;
  isSimulated: boolean;
  amount: number;
}

/**
 * Execute a backend-verified payment via Razorpay Checkout (or explicit dev-only simulation).
 * Amounts are always computed on the backend from authoritative database records.
 */
export async function executeVerifiedPayment(params: {
  purpose: 'appointment' | 'order';
  doctorId?: string;
  appointmentDate?: string;
  appointmentTime?: string;
  paymentType?: 'advance' | 'full';
  paymentMethod?: 'upi' | 'card' | 'netbanking' | 'razorpay' | 'mock';
  items?: Array<{ medicineId: string; quantity: number }>;
  customerName?: string;
  customerEmail?: string;
  description?: string;
}): Promise<ExecutePaymentResult> {
  const idempotencyKey = `pay_${params.purpose}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

  const order = await paymentAPI.createOrder(
    {
      purpose: params.purpose,
      doctorId: params.doctorId,
      appointmentDate: params.appointmentDate,
      appointmentTime: params.appointmentTime,
      paymentType: params.paymentType || 'full',
      paymentMethod: params.paymentMethod || 'razorpay',
      items: params.items,
    },
    idempotencyKey
  );

  // Explicit development-only simulated mode (never available in production)
  if (order.isSimulated) {
    const verified = await paymentAPI.simulateComplete(order.paymentRecordId || order.id);
    return {
      paymentRecordId: verified.id,
      razorpayOrderId: verified.razorpayOrderId,
      razorpayPaymentId: verified.razorpayPaymentId,
      isSimulated: true,
      amount: verified.amount,
    };
  }

  // Real Razorpay Checkout flow
  if (!order.gatewayKeyId) {
    throw new Error('Payment gateway key is missing. Please contact support.');
  }

  const loaded = await loadRazorpayCheckoutScript();
  if (!loaded || !window.Razorpay) {
    throw new Error('Unable to load Razorpay Checkout. Please check your network connection.');
  }

  return await new Promise<ExecutePaymentResult>((resolve, reject) => {
    const options = {
      key: order.gatewayKeyId,
      amount: order.amountInPaise,
      currency: order.currency || 'INR',
      name: 'MediConnect Healthcare',
      description: params.description || 'MediConnect Payment',
      order_id: order.razorpayOrderId,
      prefill: {
        name: params.customerName || undefined,
        email: params.customerEmail || undefined,
      },
      theme: { color: '#3F53D9' },
      handler: async (response: {
        razorpay_order_id: string;
        razorpay_payment_id: string;
        razorpay_signature: string;
      }) => {
        try {
          const verified = await paymentAPI.verifyPayment({
            paymentRecordId: order.paymentRecordId || order.id,
            razorpay_order_id: response.razorpay_order_id,
            razorpay_payment_id: response.razorpay_payment_id,
            razorpay_signature: response.razorpay_signature,
            paymentMethod: params.paymentMethod,
          });
          resolve({
            paymentRecordId: verified.id,
            razorpayOrderId: verified.razorpayOrderId,
            razorpayPaymentId: verified.razorpayPaymentId,
            isSimulated: false,
            amount: verified.amount,
          });
        } catch (err) {
          reject(err);
        }
      },
      modal: {
        ondismiss: () => {
          reject(new Error('Payment was cancelled before completion.'));
        },
      },
    };

    const rzp = new window.Razorpay(options);
    rzp.on('payment.failed', (failure: any) => {
      reject(new Error(failure?.error?.description || 'Payment failed at gateway.'));
    });
    rzp.open();
  });
}
