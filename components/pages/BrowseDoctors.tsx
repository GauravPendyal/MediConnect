import React, { useEffect, useState } from 'react';
import { Stethoscope, Search, Star, Clock, ArrowLeft, Loader2, Award, DollarSign } from 'lucide-react';
import { Logo } from '../branding/Logo';
import { MedicalButton } from '../ui-kit/MedicalButton';
import { MedicalCard } from '../ui-kit/MedicalCard';
import { patientAPI, type Doctor } from '../../src/services/patientService';
import type { NavigateFn } from '../../types/navigation';

export function BrowseDoctors({ onNavigate }: { onNavigate: NavigateFn }) {
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('');

  const categories = [
    { id: '', label: 'All Specialties' },
    { id: 'Cardiology', label: 'Cardiology' },
    { id: 'Dermatology', label: 'Dermatology' },
    { id: 'Orthopedics', label: 'Orthopedics' },
    { id: 'General Health checkup', label: 'General Health checkup' },
  ];

  useEffect(() => {
    fetchDoctors();
  }, [selectedCategory]);

  const fetchDoctors = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await patientAPI.getPublicDoctors(
        selectedCategory || undefined,
        searchQuery || undefined
      );
      setDoctors(Array.isArray(data) ? data : []);
    } catch (err: any) {
      setError(
        err.isNetworkError
          ? 'Cannot connect to server. Please check if the backend is running.'
          : err.response?.data?.message || err.message || 'Failed to load doctors.'
      );
      setDoctors([]);
    } finally {
      setLoading(false);
    }
  };

  const handleSearch = () => {
    fetchDoctors();
  };

  const filteredDoctors = doctors.filter((doctor) => {
    if (!searchQuery) return true;
    const query = searchQuery.toLowerCase();
    return (
      doctor.name.toLowerCase().includes(query) ||
      doctor.specialization.toLowerCase().includes(query) ||
      doctor.about?.toLowerCase().includes(query)
    );
  });

  return (
    <div className="min-h-screen bg-gradient-to-br from-[#F5F3FA] via-[#FAFBFF] to-[#F0EDFF]">
      <nav className="bg-white/80 backdrop-blur-md shadow-sm sticky top-0 z-50 border-b border-[#E8EAFF]">
        <div className="max-w-[1500px] mx-auto px-4 sm:px-6 py-4">
          <div className="flex items-center justify-between">
            <button
              onClick={() => onNavigate('landing')}
              className="cursor-pointer transform hover:scale-105 transition-transform duration-300"
            >
              <Logo variant="primary" size="md" />
            </button>
            <div className="flex items-center gap-4">
              <MedicalButton variant="outlined" size="sm" onClick={() => onNavigate('landing')}>
                <ArrowLeft className="w-4 h-4 mr-2" />
                Back to Home
              </MedicalButton>
              <MedicalButton variant="primary" size="sm" onClick={() => onNavigate('login')}>
                Login
              </MedicalButton>
            </div>
          </div>
        </div>
      </nav>

      <div className="max-w-[1500px] mx-auto px-4 sm:px-6 py-8">
        <div className="text-center mb-8">
          <h1 className="text-4xl font-bold text-gray-900 mb-4 flex items-center justify-center gap-3">
            <Stethoscope className="w-10 h-10 text-[#3F53D9]" />
            Browse Our Doctors
          </h1>
          <p className="text-lg text-gray-600">
            Find the right verified specialist for your healthcare needs
          </p>
        </div>

        <div className="bg-white rounded-xl shadow-sm p-6 mb-8">
          <div className="flex flex-col md:flex-row gap-4">
            <div className="flex-1 relative">
              <Search className="absolute left-4 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5" />
              <input
                type="text"
                placeholder="Search by name or specialty..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
                className="w-full pl-12 pr-4 py-3 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#3F53D9] focus:border-transparent"
              />
            </div>
            <MedicalButton variant="primary" size="md" onClick={handleSearch}>
              Search
            </MedicalButton>
          </div>

          <div className="flex flex-wrap gap-3 mt-4">
            {categories.map((category) => (
              <button
                key={category.id}
                onClick={() => setSelectedCategory(category.id)}
                className={`px-4 py-2 rounded-lg font-medium transition-all ${
                  selectedCategory === category.id
                    ? 'bg-[#3F53D9] text-white'
                    : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                }`}
              >
                {category.label}
              </button>
            ))}
          </div>
        </div>

        {loading && (
          <div className="flex flex-col items-center justify-center py-16">
            <Loader2 className="w-12 h-12 text-[#3F53D9] animate-spin mb-4" />
            <p className="text-gray-500">Loading doctors...</p>
          </div>
        )}

        {error && !loading && (
          <div className="bg-red-50 border border-red-200 rounded-xl p-6 text-center">
            <h3 className="text-lg font-semibold text-red-800 mb-2">Error Loading Doctors</h3>
            <p className="text-red-700 text-sm mb-4">{error}</p>
            <MedicalButton variant="outlined" size="sm" onClick={fetchDoctors}>
              Try Again
            </MedicalButton>
          </div>
        )}

        {!loading && !error && (
          <>
            {filteredDoctors.length === 0 ? (
              <div className="text-center py-16">
                <Stethoscope className="w-16 h-16 text-gray-300 mx-auto mb-4" />
                <h3 className="text-xl font-semibold text-gray-900 mb-2">No doctors found</h3>
                <p className="text-gray-500">Try adjusting your search or filter criteria</p>
              </div>
            ) : (
              <>
                <div className="mb-4 text-gray-600">
                  Found {filteredDoctors.length} doctor{filteredDoctors.length !== 1 ? 's' : ''}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                  {filteredDoctors.map((doctor) => (
                    <MedicalCard
                      key={doctor.id}
                      variant="outlined"
                      className="hover:shadow-xl transition-all duration-300"
                    >
                      <div className="p-6">
                        <div className="flex items-start gap-4 mb-4">
                          <div className="w-20 h-20 rounded-full bg-[#E8EAFF] flex items-center justify-center overflow-hidden flex-shrink-0">
                            {doctor.image ? (
                              <img
                                src={doctor.image}
                                alt={doctor.name}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <Stethoscope className="w-10 h-10 text-[#3F53D9]" />
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            <h3 className="font-bold text-xl text-gray-900 mb-2 truncate">
                              {doctor.name}
                            </h3>
                            <div className="flex items-center gap-2 mb-2">
                              <Star className="w-4 h-4 text-yellow-400 fill-yellow-400" />
                              <span className="text-sm font-semibold text-gray-900">
                                {Number(doctor.rating || 4.5).toFixed(1)}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="space-y-3 mb-4">
                          <div className="flex items-center gap-2">
                            <Award className="w-4 h-4 text-[#3F53D9]" />
                            <span className="text-sm font-semibold text-[#3F53D9] bg-[#E8EAFF] px-2 py-1 rounded">
                              {doctor.specialization}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 text-sm text-gray-600">
                            <Clock className="w-4 h-4 text-[#3F53D9]" />
                            <span className="font-medium">{doctor.experience} of experience</span>
                          </div>
                          {doctor.about && (
                            <p className="text-sm text-gray-600 leading-relaxed pt-2 border-t border-gray-100">
                              {doctor.about}
                            </p>
                          )}
                        </div>

                        <div className="pt-4 border-t border-gray-200">
                          <div className="flex items-center justify-between mb-4">
                            <div className="flex items-center gap-2">
                              <DollarSign className="w-5 h-5 text-[#3F53D9]" />
                              <div>
                                <p className="text-xs text-gray-500 uppercase">Consultation Fee</p>
                                <p className="text-2xl font-bold text-[#3F53D9]">
                                  ₹{doctor.consultationPrice}
                                </p>
                              </div>
                            </div>
                          </div>
                          <MedicalButton
                            variant="primary"
                            size="md"
                            onClick={() => {
                              sessionStorage.setItem('selectedDoctorId', doctor.id);
                              sessionStorage.setItem('selectedSpecialty', doctor.specialization);
                              sessionStorage.setItem('redirectAfterLogin', 'patient-dashboard');
                              onNavigate('login');
                            }}
                            className="w-full"
                          >
                            Book Appointment
                          </MedicalButton>
                        </div>
                      </div>
                    </MedicalCard>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
