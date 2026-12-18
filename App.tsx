import React, { useEffect, useState } from "react";
import { LandingPage } from "./components/pages/LandingPage";
import { LoginPage } from "./components/pages/LoginPage";
import { PatientDashboard } from "./components/pages/PatientDashboard";
import { DoctorDashboard } from "./components/pages/DoctorDashboard";
import { AppointmentBooking } from "./components/pages/AppointmentBook";
import { BrowseDoctors } from "./components/pages/BrowseDoctors";
import { AdminDashboard } from "./components/pages/AdminDashboard";
import { authAPI } from "./utils/api";
import type {
  NavigateFn,
  Page,
  UserRole,
  UserInfo,
} from "./types/navigation";

const defaultRoleDestination: Record<UserRole, Page> = {
  patient: "patient-dashboard",
  doctor: "doctor-dashboard",
  admin: "admin-dashboard",
};

const protectedPageRoles: Partial<Record<Page, UserRole[]>> = {
  "patient-dashboard": ["patient"],
  "doctor-dashboard": ["doctor"],
  "admin-dashboard": ["admin"],
  appointment: ["patient"],
};

export default function App() {
  const [currentPage, setCurrentPage] = useState<Page>("landing");
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return Boolean(localStorage.getItem("token") && localStorage.getItem("user"));
  });
  const [pendingPage, setPendingPage] = useState<Page | null>(null);
  const [userRole, setUserRole] = useState<UserRole | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      const storedUser = localStorage.getItem("user");
      if (storedUser) {
        const user = JSON.parse(storedUser);
        return (user.role as UserRole) || null;
      }
    } catch {
      return null;
    }
    return null;
  });
  const [userInfo, setUserInfo] = useState<UserInfo | null>(() => {
    if (typeof window !== "undefined") {
      try {
        const storedUser = localStorage.getItem("user");
        if (storedUser) {
          const user = JSON.parse(storedUser);
          return {
            userId: user.userId || user.id,
            name: user.name,
            email: user.email,
            role: user.role,
            mobile: user.mobile,
            gender: user.gender,
          };
        }
      } catch {
        // Ignore corrupted localStorage
      }
    }
    return null;
  });

  // Verify stored token against backend on initial mount
  useEffect(() => {
    const token = localStorage.getItem("token");
    if (!token) {
      setIsAuthenticated(false);
      setUserRole(null);
      setUserInfo(null);
      return;
    }

    authAPI
      .getMe()
      .then((res) => {
        if (res.success && res.data) {
          const role = res.data.role as UserRole;
          setIsAuthenticated(true);
          setUserRole(role);
          setUserInfo({
            userId: res.data.userId,
            name: res.data.name,
            email: res.data.email,
            role,
          });
        }
      })
      .catch(() => {
        setIsAuthenticated(false);
        setUserRole(null);
        setUserInfo(null);
      });
  }, []);

  // Listen for 401 unauthorized events from API interceptor
  useEffect(() => {
    const onUnauthorized = () => {
      setIsAuthenticated(false);
      setUserRole(null);
      setUserInfo(null);
      setCurrentPage((prev) => (protectedPageRoles[prev] ? "login" : prev));
    };
    window.addEventListener("mediconnect:unauthorized", onUnauthorized);
    return () => window.removeEventListener("mediconnect:unauthorized", onUnauthorized);
  }, []);

  const scrollToTop = () => window.scrollTo({ top: 0, behavior: "smooth" });

  const navigateToPage = (page: Page) => {
    const allowedRoles = protectedPageRoles[page];
    if (allowedRoles) {
      if (!isAuthenticated || !userRole) {
        setPendingPage(page);
        setCurrentPage("login");
        scrollToTop();
        return;
      }
      if (!allowedRoles.includes(userRole)) {
        setCurrentPage(defaultRoleDestination[userRole] || "landing");
        scrollToTop();
        return;
      }
    }
    setCurrentPage(page);
    scrollToTop();
  };

  const handleNavigate: NavigateFn = (page, options) => {
    if (options?.requireAuth && !isAuthenticated) {
      setPendingPage(page);
      setCurrentPage("login");
      scrollToTop();
      return;
    }
    navigateToPage(page);
  };

  const handleAuthSuccess = (role: UserRole, userData?: UserInfo) => {
    setIsAuthenticated(true);
    setUserRole(role);

    if (!userData && typeof window !== "undefined") {
      try {
        const storedUser = localStorage.getItem("user");
        if (storedUser) {
          const user = JSON.parse(storedUser);
          userData = {
            userId: user.userId || user.id,
            name: user.name || "",
            email: user.email || "",
            role: user.role || role,
            mobile: user.mobile,
            gender: user.gender,
          };
        }
      } catch {
        // Ignore parse failure
      }
    }

    if (userData) {
      setUserInfo(userData);
    }

    let destination: Page = defaultRoleDestination[role];
    if (typeof window !== "undefined") {
      const redirectAfterLogin = sessionStorage.getItem("redirectAfterLogin") as Page | null;
      if (redirectAfterLogin && role === "patient") {
        sessionStorage.removeItem("redirectAfterLogin");
        destination = redirectAfterLogin;
      } else if (pendingPage) {
        const allowed = protectedPageRoles[pendingPage];
        if (!allowed || allowed.includes(role)) {
          destination = pendingPage;
        }
      }
    }

    setPendingPage(null);
    setCurrentPage(destination);
    scrollToTop();
  };

  const handleLogout = async () => {
    await authAPI.logout();
    setIsAuthenticated(false);
    setUserRole(null);
    setUserInfo(null);
    setPendingPage(null);
    setCurrentPage("landing");
    scrollToTop();
  };

  return (
    <div className="min-h-screen">
      {currentPage === "landing" && <LandingPage onNavigate={handleNavigate} />}
      {currentPage === "login" && (
        <LoginPage onNavigate={handleNavigate} onAuthSuccess={handleAuthSuccess} />
      )}
      {currentPage === "patient-dashboard" && isAuthenticated && userRole === "patient" && (
        <PatientDashboard
          onNavigate={handleNavigate}
          onLogout={handleLogout}
          userRole={userRole}
          userInfo={userInfo}
        />
      )}
      {currentPage === "doctor-dashboard" && isAuthenticated && userRole === "doctor" && (
        <DoctorDashboard
          onNavigate={handleNavigate}
          onLogout={handleLogout}
          userRole={userRole}
          userInfo={userInfo}
        />
      )}
      {currentPage === "admin-dashboard" && isAuthenticated && userRole === "admin" && (
        <AdminDashboard
          onNavigate={handleNavigate}
          onLogout={handleLogout}
          userRole={userRole}
          userInfo={userInfo}
        />
      )}
      {currentPage === "appointment" && isAuthenticated && userRole === "patient" && (
        <AppointmentBooking onNavigate={handleNavigate} />
      )}
      {currentPage === "browse-doctors" && <BrowseDoctors onNavigate={handleNavigate} />}
    </div>
  );
}
