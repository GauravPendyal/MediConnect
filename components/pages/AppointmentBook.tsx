import React, { useState, useEffect } from 'react';
import { Logo } from '../branding/Logo';
import { MedicalCard } from '../ui-kit/MedicalCard';
import { MedicalButton } from '../ui-kit/MedicalButton';
import { MedicalInput } from '../ui-kit/MedicalInput';
import { Calendar, Clock, MapPin, Search, Star, ArrowLeft, CreditCard, Smartphone, Building, X, Loader2 } from 'lucide-react';
import { ImageWithFallback } from '../figma/ImageWithFallback';
import { patientAPI, type Doctor } from '../../src/services/patientService';
import { executeVerifiedPayment } from '../../utils/paymentFlow';
import type { NavigateFn } from '../../types/navigation';

interface AppointmentBookingProps {
  onNavigate: NavigateFn;
}

export function AppointmentBooking({ onNavigate }: AppointmentBookingProps) {
  const todayStr = new Date().toISOString().split('T')[0];
  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
  const [selectedTime, setSelectedTime] = useState<string>('');
  const [selectedDoctor, setSelectedDoctor] = useState<string | null>(null);
  const [allDoctors, setAllDoctors] = useState<Doctor[]>([]);
  const [loadingDoctors, setLoadingDoctors] = useState<boolean>(true);
  const [availableSlots, setAvailableSlots] = useState<Array<{ time: string; available: boolean }>>([]);
  const [loadingSlots, setLoadingSlots] = useState<boolean>(false);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [paymentMethod, setPaymentMethod] = useState<'upi' | 'card' | 'netbanking' | null>(null);
  const [isProcessingPayment, setIsProcessingPayment] = useState(false);
  const [paymentSuccess, setPaymentSuccess] = useState(false);
  const [bookingNotes, setBookingNotes] = useState('');
  const [selectedSpecialty, setSelectedSpecialty] = useState<string>('');
  const [selectedLocation, setSelectedLocation] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    const specialty = sessionStorage.getItem('selectedSpecialty');
    const location = sessionStorage.getItem('selectedLocation');
    if (specialty) {
      setSelectedSpecialty(specialty);
      sessionStorage.removeItem('selectedSpecialty');
    }
    if (location) {
      setSelectedLocation(location);
      sessionStorage.removeItem('selectedLocation');
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    setLoadingDoctors(true);
    patientAPI
      .getDoctors()
      .then((data) => {
        if (mounted) setAllDoctors(Array.isArray(data) ? data : []);
      })
      .catch(() => {
        if (mounted) setErrorMessage('Failed to load doctors. Please try again.');
      })
      .finally(() => {
        if (mounted) setLoadingDoctors(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (!selectedDoctor || !selectedDate) return;
    setLoadingSlots(true);
    setSelectedTime('');
    patientAPI
      .getDoctorSlots(selectedDoctor, selectedDate)
      .then((slots) => setAvailableSlots(slots))
      .catch(() => setAvailableSlots([]))
      .finally(() => setLoadingSlots(false));
  }, [selectedDoctor, selectedDate]);

  const specialties = [
    'Cardiology',
    'Neurology',
    'Orthopedics',
    'Pediatrics',
    'Dermatology',
    'General Health checkup',
    'Gynecology',
    'ENT',
  ];

  const doctors = allDoctors.filter((doctor) => {
    let matchesSpecialty = !selectedSpecialty;
    if (selectedSpecialty) {
      const specialtyLower = selectedSpecialty.toLowerCase();
      const doctorSpecialty = (doctor.specialization || '').toLowerCase();
      if (doctorSpecialty.includes(specialtyLower) || specialtyLower.includes(doctorSpecialty)) {
        matchesSpecialty = true;
      } else if (
        specialtyLower.includes('general health checkup') &&
        doctorSpecialty.includes('general')
      ) {
        matchesSpecialty = true;
      }
    }

    const matchesLocation =
      !selectedLocation ||
      (doctor.location || '').toLowerCase().includes(selectedLocation.toLowerCase());
    const matchesSearch =
      !searchQuery ||
      doctor.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      doctor.specialization.toLowerCase().includes(searchQuery.toLowerCase());

    return matchesSpecialty && matchesLocation && matchesSearch;
  });

  const selectedDoctorData = allDoctors.find((d) => d.id === selectedDoctor) || null;

  const handlePayment = async () => {
    if (!paymentMethod || !selectedDoctorData || isProcessingPayment) return;

    setIsProcessingPayment(true);
    setErrorMessage(null);

    try {
      const verified = await executeVerifiedPayment({
        purpose: 'appointment',
        doctorId: selectedDoctorData.id,
        appointmentDate: selectedDate,
        appointmentTime: selectedTime,
        paymentMethod,
        description: `Consultation with ${selectedDoctorData.name}`,
      });

      await patientAPI.bookAppointment({
        doctorId: selectedDoctorData.id,
        date: selectedDate,
        time: selectedTime,
        paymentRecordId: verified.paymentRecordId,
        paymentOrderId: verified.razorpayOrderId,
        notes: bookingNotes,
      });

      setPaymentSuccess(true);
      setTimeout(() => {
        onNavigate('patient-dashboard');
      }, 1200);
    } catch (error: any) {
      setErrorMessage(
        error.response?.data?.message || error.message || 'Payment or booking failed. Please try again.'
      );
      setPaymentSuccess(false);
    } finally {
      setIsProcessingPayment(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F5F3FA]">
      <nav className="bg-white shadow-sm sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-6 py-4">
          <div className="flex items-center justify-between">
            <Logo variant="primary" size="md" />
            <button
              onClick={() => onNavigate('patient-dashboard')}
              className="flex items-center gap-2 text-[#6E6E6E] hover:text-[#3F53D9]"
            >
              <ArrowLeft className="w-5 h-5" />
              Back to Dashboard
            </button>
          </div>
        </div>
      </nav>

      <div className="max-w-7xl mx-auto px-6 py-8">
        <div className="mb-8">
          <div className="flex items-center justify-center gap-4">
            {[1, 2, 3].map((s) => (
              <React.Fragment key={s}>
                <div className="flex items-center gap-2">
                  <div
                    className={`w-10 h-10 rounded-full flex items-center justify-center font-medium ${
                      step >= s ? 'bg-[#3F53D9] text-white' : 'bg-[#E5E5E5] text-[#6E6E6E]'
                    }`}
                  >
                    {s}
                  </div>
                  <span className={`hidden md:block ${step >= s ? 'text-[#3F53D9]' : 'text-[#6E6E6E]'}`}>
                    {s === 1 ? 'Select Doctor' : s === 2 ? 'Choose Time' : 'Payment & Booking'}
                  </span>
                </div>
                {s < 3 && <div className={`w-12 h-1 ${step > s ? 'bg-[#3F53D9]' : 'bg-[#E5E5E5]'}`} />}
              </React.Fragment>
            ))}
          </div>
        </div>

        {errorMessage && (
          <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-xl text-red-700 text-sm flex justify-between items-center">
            <span>{errorMessage}</span>
            <button onClick={() => setErrorMessage(null)}>
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {step === 1 && (
          <div className="animate-fade-in-up">
            <h2 className="mb-6">Select a Doctor</h2>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
              <div className="md:col-span-2">
                <MedicalInput
                  placeholder="Search doctors by name or specialty..."
                  icon={<Search className="w-5 h-5" />}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>
              <select
                value={selectedSpecialty}
                onChange={(e) => setSelectedSpecialty(e.target.value)}
                className="w-full rounded-xl border-2 border-[#E5E5E5] bg-white px-4 py-3 text-black focus:border-[#3F53D9] focus:outline-none focus:ring-2 focus:ring-[#E8EAFF]"
              >
                <option value="">All Specialties</option>
                {specialties.map((specialty) => (
                  <option key={specialty} value={specialty}>
                    {specialty}
                  </option>
                ))}
              </select>
            </div>

            {loadingDoctors ? (
              <div className="flex justify-center py-12">
                <Loader2 className="w-8 h-8 animate-spin text-[#3F53D9]" />
              </div>
            ) : doctors.length === 0 ? (
              <MedicalCard variant="filled" className="text-center py-12">
                <p className="text-[#6E6E6E] mb-4">No doctors found matching your filters.</p>
                <MedicalButton
                  variant="outlined"
                  size="sm"
                  onClick={() => {
                    setSelectedSpecialty('');
                    setSelectedLocation('');
                    setSearchQuery('');
                  }}
                >
                  Clear Filters
                </MedicalButton>
              </MedicalCard>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {doctors.map((doctor) => (
                  <MedicalCard
                    key={doctor.id}
                    variant={selectedDoctor === doctor.id ? 'pastel' : 'filled'}
                    className={selectedDoctor === doctor.id ? 'border-2 border-[#3F53D9]' : ''}
                  >
                    <div className="flex flex-col items-center text-center">
                      <div className="w-24 h-24 rounded-full overflow-hidden mb-4">
                        <ImageWithFallback
                          src={doctor.image}
                          alt={doctor.name}
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <h4 className="text-[#333333] mb-1">{doctor.name}</h4>
                      <p className="text-sm text-[#7C74EB] mb-2">{doctor.specialization}</p>
                      <div className="flex items-center gap-1 mb-2">
                        <Star className="w-4 h-4 fill-[#FFB020] text-[#FFB020]" />
                        <span className="text-sm font-medium">{doctor.rating}</span>
                      </div>
                      <div className="text-sm text-[#6E6E6E] mb-2">{doctor.experience} experience</div>
                      {doctor.location && (
                        <div className="flex items-center gap-1 text-sm text-[#6E6E6E] mb-4">
                          <MapPin className="w-4 h-4" />
                          {doctor.location}
                        </div>
                      )}
                      <div className="text-lg font-medium text-[#3F53D9] mb-4">
                        ₹{doctor.consultationPrice}
                      </div>
                      <MedicalButton
                        variant={selectedDoctor === doctor.id ? 'primary' : 'outlined'}
                        size="sm"
                        className="w-full"
                        onClick={() => {
                          setSelectedDoctor(doctor.id);
                          setStep(2);
                        }}
                      >
                        {selectedDoctor === doctor.id ? 'Selected' : 'Select'}
                      </MedicalButton>
                    </div>
                  </MedicalCard>
                ))}
              </div>
            )}
          </div>
        )}

        {step === 2 && (
          <div className="max-w-4xl mx-auto animate-fade-in-up">
            <h2 className="mb-6">Choose Date & Time</h2>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <MedicalCard variant="filled" hover={false}>
                <h3 className="mb-4 flex items-center gap-2">
                  <Calendar className="w-5 h-5 text-[#3F53D9]" />
                  Select Date
                </h3>
                <input
                  type="date"
                  min={todayStr}
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                  className="w-full rounded-xl border-2 border-[#E5E5E5] bg-white px-4 py-3 text-black focus:border-[#3F53D9] focus:outline-none focus:ring-2 focus:ring-[#E8EAFF]"
                />
              </MedicalCard>

              <MedicalCard variant="pastel" hover={false}>
                <h3 className="mb-4">Selected Doctor</h3>
                {selectedDoctorData && (
                  <div className="flex items-center gap-4">
                    <div className="w-16 h-16 rounded-full overflow-hidden">
                      <ImageWithFallback
                        src={selectedDoctorData.image || ''}
                        alt={selectedDoctorData.name || ''}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div>
                      <h4>{selectedDoctorData.name}</h4>
                      <p className="text-sm text-[#6E6E6E]">{selectedDoctorData.specialization}</p>
                    </div>
                  </div>
                )}
              </MedicalCard>
            </div>

            <MedicalCard variant="filled" hover={false} className="mt-6">
              <h3 className="mb-4 flex items-center gap-2">
                <Clock className="w-5 h-5 text-[#3F53D9]" />
                Available Time Slots
              </h3>
              {loadingSlots ? (
                <div className="flex justify-center py-6">
                  <Loader2 className="w-6 h-6 animate-spin text-[#3F53D9]" />
                </div>
              ) : (
                <div className="grid grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
                  {availableSlots.map((slot) => (
                    <button
                      key={slot.time}
                      disabled={!slot.available}
                      onClick={() => setSelectedTime(slot.time)}
                      className={`py-3 px-2 rounded-xl border-2 text-sm font-medium transition-all ${
                        selectedTime === slot.time
                          ? 'border-[#3F53D9] bg-[#E8EAFF] text-[#3F53D9]'
                          : slot.available
                          ? 'border-[#E5E5E5] hover:border-[#7C74EB]'
                          : 'border-[#EEEEEE] bg-gray-100 text-gray-400 cursor-not-allowed'
                      }`}
                    >
                      {slot.time}
                    </button>
                  ))}
                </div>
              )}

              <div className="mt-4">
                <label className="block text-sm font-medium text-[#333333] mb-2">Notes (optional)</label>
                <textarea
                  value={bookingNotes}
                  onChange={(e) => setBookingNotes(e.target.value)}
                  rows={2}
                  placeholder="Describe your symptoms or reason for visit..."
                  className="w-full rounded-xl border-2 border-[#E5E5E5] bg-white px-4 py-2 text-black"
                />
              </div>
            </MedicalCard>

            <div className="flex gap-4 mt-6">
              <MedicalButton variant="outlined" size="lg" onClick={() => setStep(1)}>
                Back
              </MedicalButton>
              <MedicalButton
                variant="primary"
                size="lg"
                onClick={() => setStep(3)}
                disabled={!selectedTime}
                className="flex-1"
              >
                Proceed to Payment
              </MedicalButton>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="max-w-2xl mx-auto animate-fade-in-up">
            <h2 className="mb-6">Complete Payment to Confirm Booking</h2>

            <MedicalCard variant="filled" hover={false}>
              <div className="space-y-6">
                <div className="pb-6 border-b border-[#E5E5E5]">
                  <h3 className="mb-4">Payment Summary</h3>
                  <div className="flex justify-between py-3">
                    <span className="text-[#6E6E6E]">Consultation Fee</span>
                    <span className="font-medium">₹{selectedDoctorData?.consultationPrice || 500}</span>
                  </div>
                  <div className="flex justify-between py-3 font-medium">
                    <span>Total Amount</span>
                    <span className="text-xl text-[#3F53D9]">
                      ₹{selectedDoctorData?.consultationPrice || 500}
                    </span>
                  </div>
                </div>

                <div>
                  <h3 className="mb-4">Select Payment Method</h3>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <MedicalCard
                      variant={paymentMethod === 'upi' ? 'pastel' : 'filled'}
                      className={`cursor-pointer transition-all ${
                        paymentMethod === 'upi' ? 'border-2 border-[#3F53D9]' : 'hover:border-[#7C74EB]'
                      }`}
                      onClick={() => setPaymentMethod('upi')}
                    >
                      <div className="flex flex-col items-center text-center p-4">
                        <Smartphone className="w-8 h-8 text-[#3F53D9] mb-2" />
                        <h4 className="font-medium mb-1">UPI</h4>
                        <p className="text-xs text-[#6E6E6E]">Google Pay, PhonePe</p>
                      </div>
                    </MedicalCard>

                    <MedicalCard
                      variant={paymentMethod === 'card' ? 'pastel' : 'filled'}
                      className={`cursor-pointer transition-all ${
                        paymentMethod === 'card' ? 'border-2 border-[#3F53D9]' : 'hover:border-[#7C74EB]'
                      }`}
                      onClick={() => setPaymentMethod('card')}
                    >
                      <div className="flex flex-col items-center text-center p-4">
                        <CreditCard className="w-8 h-8 text-[#3F53D9] mb-2" />
                        <h4 className="font-medium mb-1">Card</h4>
                        <p className="text-xs text-[#6E6E6E]">Credit/Debit Card</p>
                      </div>
                    </MedicalCard>

                    <MedicalCard
                      variant={paymentMethod === 'netbanking' ? 'pastel' : 'filled'}
                      className={`cursor-pointer transition-all ${
                        paymentMethod === 'netbanking' ? 'border-2 border-[#3F53D9]' : 'hover:border-[#7C74EB]'
                      }`}
                      onClick={() => setPaymentMethod('netbanking')}
                    >
                      <div className="flex flex-col items-center text-center p-4">
                        <Building className="w-8 h-8 text-[#3F53D9] mb-2" />
                        <h4 className="font-medium mb-1">Net Banking</h4>
                        <p className="text-xs text-[#6E6E6E]">Bank Transfer</p>
                      </div>
                    </MedicalCard>
                  </div>
                </div>

                {paymentMethod && (
                  <div className="pt-4">
                    <MedicalButton
                      variant="primary"
                      size="lg"
                      onClick={handlePayment}
                      disabled={isProcessingPayment || paymentSuccess}
                      className="w-full"
                    >
                      {isProcessingPayment
                        ? 'Processing Payment...'
                        : paymentSuccess
                        ? 'Payment Verified — Confirmed!'
                        : `Pay Now ₹${selectedDoctorData?.consultationPrice || 500}`}
                    </MedicalButton>
                  </div>
                )}
              </div>
            </MedicalCard>

            <div className="flex gap-4 mt-6">
              <MedicalButton variant="outlined" size="lg" onClick={() => setStep(2)}>
                Back to Time Selection
              </MedicalButton>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
