import React, { useEffect, useState } from 'react';
import { ArrowLeft, MapPin, CreditCard, Truck, CheckCircle, ShieldCheck, Wallet, Smartphone, Loader2, AlertTriangle } from 'lucide-react';
import { paymentAPI } from '../../utils/api';
import { executeVerifiedPayment } from '../../utils/paymentFlow';
import { marketplaceAPI } from '../../src/services/patientService';

interface CheckoutProps {
  cartItems: any[];
  total: number;
  onOrderPlaced: () => void;
  onBack: () => void;
}

export default function CheckoutPage({ cartItems, total, onOrderPlaced, onBack }: CheckoutProps) {
  const [step, setStep] = useState<'address' | 'payment' | 'success'>('address');
  const [address, setAddress] = useState({ street: '', city: '', state: '', zip: '', phone: '' });
  const [paymentMethod, setPaymentMethod] = useState<'razorpay' | 'upi' | 'card' | 'cod' | 'mock'>('cod');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [prescriptionId, setPrescriptionId] = useState('');
  const [gatewayConfig, setGatewayConfig] = useState<{
    razorpayConfigured: boolean;
    mockPaymentsEnabled: boolean;
  }>({ razorpayConfigured: false, mockPaymentsEnabled: false });

  useEffect(() => {
    paymentAPI
      .getConfig()
      .then((cfg) => {
        setGatewayConfig({
          razorpayConfigured: Boolean(cfg.razorpayConfigured),
          mockPaymentsEnabled: Boolean(cfg.mockPaymentsEnabled),
        });
        if (cfg.razorpayConfigured) {
          setPaymentMethod('razorpay');
        } else if (cfg.mockPaymentsEnabled) {
          setPaymentMethod('mock');
        } else {
          setPaymentMethod('cod');
        }
      })
      .catch(() => {});
  }, []);

  const requiresPrescription = cartItems.some((item) => Boolean(item.requiresPrescription));

  const handlePlaceOrder = async () => {
    if (loading) return;
    setErrorMsg(null);

    if (!address.street.trim() || !address.city.trim() || !address.zip.trim()) {
      setErrorMsg('Please fill in all required shipping address fields.');
      return;
    }

    if (!cartItems || cartItems.length === 0) {
      setErrorMsg('Your cart is empty.');
      return;
    }

    const formattedItems = cartItems.map((item: any) => ({
      medicineId: String(item.medicineId || item.id),
      quantity: Math.max(1, Math.floor(Number(item.quantity) || 1)),
    }));

    const shippingAddress = `${address.street.trim()}, ${address.city.trim()}, ${address.state.trim()} - ${address.zip.trim()}`;
    const idempotencyKey = `chk_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

    setLoading(true);
    try {
      let paymentRecordId: string | undefined;

      if (paymentMethod !== 'cod') {
        const verified = await executeVerifiedPayment({
          purpose: 'order',
          paymentMethod,
          items: formattedItems,
          description: 'MediConnect Pharmacy Order',
        });
        paymentRecordId = verified.paymentRecordId;
      }

      const order = await marketplaceAPI.checkoutOrder(
        {
          items: formattedItems,
          shippingAddress,
          paymentMethod,
          paymentRecordId,
          ...(prescriptionId.trim() ? { prescriptionId: prescriptionId.trim() } : {}),
        },
        idempotencyKey
      );

      setOrderId(order.id);
      setStep('success');
      setTimeout(() => {
        onOrderPlaced();
      }, 2500);
    } catch (error: any) {
      setErrorMsg(error.response?.data?.message || error.message || 'Checkout failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  if (step === 'success') {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] text-center p-8">
        <div className="w-24 h-24 bg-green-100 rounded-full flex items-center justify-center mb-6">
          <CheckCircle className="w-14 h-14 text-green-600" />
        </div>
        <h2 className="text-3xl font-bold text-gray-900 mb-2">Order Placed Successfully!</h2>
        {orderId && (
          <p className="text-sm text-gray-500 mb-2">
            Order ID: <span className="font-mono font-semibold text-gray-700">{orderId}</span>
          </p>
        )}
        <p className="text-gray-500 max-w-md mb-8">
          Thank you for your purchase. Your order has been verified and confirmed.
        </p>
        <div className="flex gap-4">
          <button
            onClick={onOrderPlaced}
            className="px-8 py-3 bg-gradient-to-r from-[#3F53D9] to-[#7C74EB] text-white rounded-xl font-semibold"
          >
            Continue Shopping
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto p-6">
      <button onClick={onBack} className="flex items-center text-gray-500 hover:text-primary mb-6">
        <ArrowLeft className="w-4 h-4 mr-2" /> Back to Store
      </button>

      <h1 className="text-2xl font-bold text-gray-900 mb-6">Secure Checkout</h1>

      {errorMsg && (
        <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-xl text-red-700 text-sm">
          {errorMsg}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
        <div className="md:col-span-2 space-y-6">
          <div className={`bg-white p-6 rounded-2xl shadow-sm border ${step === 'address' ? 'border-primary ring-2 ring-primary/10' : 'border-gray-200'}`}>
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-full bg-blue-50 flex items-center justify-center text-blue-600">
                <MapPin className="w-5 h-5" />
              </div>
              <h3 className="text-lg font-semibold text-gray-900">Shipping Address</h3>
            </div>

            {step === 'address' ? (
              <div className="space-y-4">
                <input
                  type="text"
                  placeholder="Street Address *"
                  required
                  className="w-full p-3.5 border border-[#E8EAFF] rounded-xl bg-white text-black"
                  value={address.street}
                  onChange={(e) => setAddress({ ...address, street: e.target.value })}
                />
                <div className="grid grid-cols-2 gap-4">
                  <input
                    type="text"
                    placeholder="City *"
                    required
                    className="w-full p-3.5 border border-[#E8EAFF] rounded-xl bg-white text-black"
                    value={address.city}
                    onChange={(e) => setAddress({ ...address, city: e.target.value })}
                  />
                  <input
                    type="text"
                    placeholder="State"
                    className="w-full p-3.5 border border-[#E8EAFF] rounded-xl bg-white text-black"
                    value={address.state}
                    onChange={(e) => setAddress({ ...address, state: e.target.value })}
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <input
                    type="text"
                    placeholder="ZIP Code *"
                    required
                    className="w-full p-3.5 border border-[#E8EAFF] rounded-xl bg-white text-black"
                    value={address.zip}
                    onChange={(e) => setAddress({ ...address, zip: e.target.value })}
                  />
                  <input
                    type="tel"
                    placeholder="Phone Number *"
                    required
                    className="w-full p-3.5 border border-[#E8EAFF] rounded-xl bg-white text-black"
                    value={address.phone}
                    onChange={(e) => setAddress({ ...address, phone: e.target.value })}
                  />
                </div>
                <button
                  onClick={() => setStep('payment')}
                  disabled={!address.street.trim() || !address.city.trim() || !address.zip.trim() || !address.phone.trim()}
                  className="w-full py-3.5 bg-gradient-to-r from-[#3F53D9] to-[#7C74EB] text-white rounded-xl font-semibold disabled:opacity-50"
                >
                  Continue to Payment
                </button>
              </div>
            ) : (
              <div className="flex justify-between items-center text-gray-600 bg-[#F5F3FA] p-4 rounded-xl">
                <div>
                  <p className="font-medium">{address.street}</p>
                  <p className="text-sm">{address.city}, {address.state} - {address.zip}</p>
                </div>
                <button onClick={() => setStep('address')} className="text-[#3F53D9] text-sm font-medium hover:underline">
                  Change
                </button>
              </div>
            )}
          </div>

          {requiresPrescription && (
            <div className="bg-amber-50 p-5 rounded-2xl border border-amber-200 space-y-2">
              <div className="flex items-center gap-2 text-amber-800 font-semibold">
                <AlertTriangle className="w-5 h-5" />
                Prescription Verification Required
              </div>
              <p className="text-xs text-amber-700">
                Your cart contains prescription-required medicine(s). The server will verify your doctor-issued or clinically verified prescription before placing the order.
              </p>
              <input
                type="text"
                placeholder="Optional: Verified Prescription ID (e.g., pres_... or rx_...)"
                value={prescriptionId}
                onChange={(e) => setPrescriptionId(e.target.value)}
                className="w-full p-2.5 text-sm border border-amber-300 rounded-lg bg-white text-black"
              />
            </div>
          )}

          <div className={`bg-white p-6 rounded-2xl shadow-sm border ${step === 'payment' ? 'border-primary ring-2 ring-primary/10' : 'border-gray-200 opacity-60'}`}>
            <div className="flex items-center gap-3 mb-6">
              <div className="w-10 h-10 rounded-full bg-purple-50 flex items-center justify-center text-purple-600">
                <CreditCard className="w-5 h-5" />
              </div>
              <h3 className="text-lg font-semibold text-gray-900">Payment Method</h3>
            </div>

            {step === 'payment' && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {gatewayConfig.razorpayConfigured && (
                    <>
                      <label className={`cursor-pointer p-4 border-2 rounded-xl flex items-center gap-3 ${paymentMethod === 'razorpay' ? 'border-[#3F53D9] bg-[#E8EAFF]/40' : 'border-[#E8EAFF]'}`}>
                        <input
                          type="radio"
                          name="payment"
                          checked={paymentMethod === 'razorpay'}
                          onChange={() => setPaymentMethod('razorpay')}
                        />
                        <CreditCard className="w-5 h-5 text-[#3F53D9]" />
                        <div>
                          <span className="font-semibold block">Razorpay Checkout</span>
                          <span className="text-xs text-gray-500">UPI, Cards, NetBanking</span>
                        </div>
                      </label>
                      <label className={`cursor-pointer p-4 border-2 rounded-xl flex items-center gap-3 ${paymentMethod === 'upi' ? 'border-[#3F53D9] bg-[#E8EAFF]/40' : 'border-[#E8EAFF]'}`}>
                        <input
                          type="radio"
                          name="payment"
                          checked={paymentMethod === 'upi'}
                          onChange={() => setPaymentMethod('upi')}
                        />
                        <Smartphone className="w-5 h-5 text-[#3F53D9]" />
                        <div>
                          <span className="font-semibold block">UPI via Razorpay</span>
                          <span className="text-xs text-gray-500">Verified gateway</span>
                        </div>
                      </label>
                    </>
                  )}

                  {gatewayConfig.mockPaymentsEnabled && (
                    <label className={`cursor-pointer p-4 border-2 rounded-xl flex items-center gap-3 ${paymentMethod === 'mock' ? 'border-amber-500 bg-amber-50' : 'border-[#E8EAFF]'}`}>
                      <input
                        type="radio"
                        name="payment"
                        checked={paymentMethod === 'mock'}
                        onChange={() => setPaymentMethod('mock')}
                      />
                      <Wallet className="w-5 h-5 text-amber-600" />
                      <div>
                        <span className="font-semibold block">Simulated Dev Payment</span>
                        <span className="text-xs text-amber-700">Development only (not real)</span>
                      </div>
                    </label>
                  )}

                  <label className={`cursor-pointer p-4 border-2 rounded-xl flex items-center gap-3 ${paymentMethod === 'cod' ? 'border-[#3F53D9] bg-[#E8EAFF]/40' : 'border-[#E8EAFF]'}`}>
                    <input
                      type="radio"
                      name="payment"
                      checked={paymentMethod === 'cod'}
                      onChange={() => setPaymentMethod('cod')}
                    />
                    <Truck className="w-5 h-5 text-[#3F53D9]" />
                    <div>
                      <span className="font-semibold block">Cash on Delivery</span>
                      <span className="text-xs text-gray-500">Pay upon delivery</span>
                    </div>
                  </label>
                </div>

                <div className="bg-green-50 p-4 rounded-xl flex gap-3 text-sm text-green-700 border border-green-200">
                  <ShieldCheck className="w-5 h-5 shrink-0 text-green-600" />
                  <p>
                    Totals and stock are verified authoritatively on the server. Online payments are verified via cryptographic gateway signatures.
                  </p>
                </div>

                <button
                  onClick={handlePlaceOrder}
                  disabled={loading}
                  className="w-full py-4 bg-gradient-to-r from-[#3F53D9] to-[#7C74EB] text-white rounded-xl font-bold text-lg disabled:opacity-70 flex items-center justify-center gap-2"
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin" />
                      Processing Order...
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="w-5 h-5" />
                      Place Order (₹{total.toFixed(2)})
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="md:col-span-1">
          <div className="bg-white p-6 rounded-2xl shadow-sm border border-gray-200 sticky top-6">
            <h3 className="text-lg font-semibold text-gray-900 mb-4">Order Summary</h3>
            <div className="space-y-4 max-h-80 overflow-y-auto pr-2 mb-4">
              {cartItems.map((item) => (
                <div key={item.medicineId} className="flex justify-between items-start text-sm">
                  <div className="flex gap-2">
                    <span className="px-1.5 py-0.5 rounded bg-gray-100 text-xs">{item.quantity}x</span>
                    <span className="text-gray-700 max-w-[140px] truncate">{item.name}</span>
                  </div>
                  <span className="font-medium text-gray-900">₹{(item.price * item.quantity).toFixed(2)}</span>
                </div>
              ))}
            </div>
            <div className="border-t pt-4 flex justify-between text-xl font-bold text-gray-900">
              <span>Total</span>
              <span>₹{total.toFixed(2)}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
