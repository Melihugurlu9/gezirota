import React from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { USER_ROLES } from '@gezirota/shared/businessRules';
import { useAuth } from './context/AuthContext.jsx';
import AppLayout from './components/AppLayout.jsx';
import LoginPage from './pages/LoginPage.jsx';
import RegisterPage from './pages/RegisterPage.jsx';
import TripsPage from './pages/TripsPage.jsx';
import TripFormPage from './pages/TripFormPage.jsx';
import TripVenuesPage from './pages/TripVenuesPage.jsx';
import TripPlanPage from './pages/TripPlanPage.jsx';
import TripTodayPage from './pages/TripTodayPage.jsx';
import TripMapPage from './pages/TripMapPage.jsx';
import TripGroupPage from './pages/TripGroupPage.jsx';
import TripChatPage from './pages/TripChatPage.jsx';
import TripSummaryPage from './pages/TripSummaryPage.jsx';
import DiscoverPage from './pages/DiscoverPage.jsx';
import TripPreviewPage from './pages/TripPreviewPage.jsx';
import ProfilePage from './pages/ProfilePage.jsx';
import NotificationsPage from './pages/NotificationsPage.jsx';
import VenuesPage from './pages/VenuesPage.jsx';
import VenueDetailPage from './pages/VenueDetailPage.jsx';
import AdminVenuesPage from './pages/AdminVenuesPage.jsx';
import AdminVenueFormPage from './pages/AdminVenueFormPage.jsx';
import AdminTransportPage from './pages/AdminTransportPage.jsx';
import AdminReviewsPage from './pages/AdminReviewsPage.jsx';

function RequireAuthRoute({ children, allowedRoles = null }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <main className="auth-main">
        <div className="card auth-card empty-state">Yükleniyor...</div>
      </main>
    );
  }

  if (!user) {
    // FR-02.4 / AC-13.4: Paylaşım bağlantısı açıldıysa giriş sonrası geri dönmek üzere returnTo ekle
    const returnTo = `${location.pathname}${location.search}`;
    const target =
      location.pathname.startsWith('/paylas/')
        ? `/giris?returnTo=${encodeURIComponent(returnTo)}`
        : '/giris';
    return <Navigate to={target} replace />;
  }

  if (allowedRoles && !allowedRoles.includes(user.role)) {
    const fallback = user.role === USER_ROLES.ADMIN ? '/yonetim/mekanlar' : '/gezilerim';
    return <Navigate to={fallback} replace />;
  }

  return children;
}

function GuestOnlyRoute({ children }) {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <main className="auth-main">
        <div className="card auth-card empty-state">Yükleniyor...</div>
      </main>
    );
  }

  if (user) {
    const fallback = user.role === USER_ROLES.ADMIN ? '/yonetim/mekanlar' : '/gezilerim';
    return <Navigate to={fallback} replace />;
  }

  return children;
}

export default function App() {
  const { user } = useAuth();
  const defaultRoute = user
    ? user.role === USER_ROLES.ADMIN
      ? '/yonetim/mekanlar'
      : '/gezilerim'
    : '/giris';

  return (
    <Routes>
      {/* Ziyaretçi ekranları (O1, O2) */}
      <Route
        path="/giris"
        element={
          <GuestOnlyRoute>
            <LoginPage />
          </GuestOnlyRoute>
        }
      />
      <Route
        path="/kayit"
        element={
          <GuestOnlyRoute>
            <RegisterPage />
          </GuestOnlyRoute>
        }
      />

      {/* Oturum gerektiren ekranlar */}
      <Route
        element={
          <RequireAuthRoute>
            <AppLayout />
          </RequireAuthRoute>
        }
      >
        {/* Gezgin ekranları */}
        <Route
          path="/gezilerim"
          element={
            <RequireAuthRoute allowedRoles={[USER_ROLES.TRAVELER]}>
              <TripsPage />
            </RequireAuthRoute>
          }
        />
        <Route
          path="/gezilerim/yeni"
          element={
            <RequireAuthRoute allowedRoles={[USER_ROLES.TRAVELER]}>
              <TripFormPage />
            </RequireAuthRoute>
          }
        />
        <Route
          path="/gezilerim/:tripId/duzenle"
          element={
            <RequireAuthRoute allowedRoles={[USER_ROLES.TRAVELER]}>
              <TripFormPage />
            </RequireAuthRoute>
          }
        />
        <Route
          path="/gezilerim/:tripId/mekanlar"
          element={
            <RequireAuthRoute allowedRoles={[USER_ROLES.TRAVELER]}>
              <TripVenuesPage />
            </RequireAuthRoute>
          }
        />
        <Route
          path="/gezilerim/:tripId/plan"
          element={
            <RequireAuthRoute allowedRoles={[USER_ROLES.TRAVELER]}>
              <TripPlanPage />
            </RequireAuthRoute>
          }
        />
        <Route
          path="/gezilerim/:tripId/bugun"
          element={
            <RequireAuthRoute allowedRoles={[USER_ROLES.TRAVELER]}>
              <TripTodayPage />
            </RequireAuthRoute>
          }
        />
        <Route
          path="/gezilerim/:tripId/harita"
          element={
            <RequireAuthRoute allowedRoles={[USER_ROLES.TRAVELER]}>
              <TripMapPage />
            </RequireAuthRoute>
          }
        />
        <Route
          path="/gezilerim/:tripId/grup"
          element={
            <RequireAuthRoute allowedRoles={[USER_ROLES.TRAVELER]}>
              <TripGroupPage />
            </RequireAuthRoute>
          }
        />
        <Route
          path="/gezilerim/:tripId/sohbet"
          element={
            <RequireAuthRoute allowedRoles={[USER_ROLES.TRAVELER]}>
              <TripChatPage />
            </RequireAuthRoute>
          }
        />
        <Route
          path="/gezilerim/:tripId/ozet"
          element={
            <RequireAuthRoute allowedRoles={[USER_ROLES.TRAVELER]}>
              <TripSummaryPage />
            </RequireAuthRoute>
          }
        />
        <Route
          path="/kesfet"
          element={
            <RequireAuthRoute allowedRoles={[USER_ROLES.TRAVELER]}>
              <DiscoverPage />
            </RequireAuthRoute>
          }
        />
        <Route
          path="/kesfet/:tripId"
          element={
            <RequireAuthRoute allowedRoles={[USER_ROLES.TRAVELER]}>
              <TripPreviewPage />
            </RequireAuthRoute>
          }
        />
        <Route
          path="/mekanlar"
          element={
            <RequireAuthRoute allowedRoles={[USER_ROLES.TRAVELER]}>
              <VenuesPage />
            </RequireAuthRoute>
          }
        />
        <Route
          path="/mekanlar/:id"
          element={
            <RequireAuthRoute allowedRoles={[USER_ROLES.TRAVELER, USER_ROLES.ADMIN]}>
              <VenueDetailPage />
            </RequireAuthRoute>
          }
        />
        <Route
          path="/paylas/:code"
          element={
            <RequireAuthRoute allowedRoles={[USER_ROLES.TRAVELER]}>
              <TripPreviewPage />
            </RequireAuthRoute>
          }
        />

        {/* Yönetici ekranları (Y1, Y2, Y3, Y4, Y5) */}
        <Route
          path="/yonetim/mekanlar"
          element={
            <RequireAuthRoute allowedRoles={[USER_ROLES.ADMIN]}>
              <AdminVenuesPage />
            </RequireAuthRoute>
          }
        />
        <Route
          path="/yonetim/mekanlar/yeni"
          element={
            <RequireAuthRoute allowedRoles={[USER_ROLES.ADMIN]}>
              <AdminVenueFormPage />
            </RequireAuthRoute>
          }
        />
        <Route
          path="/yonetim/mekanlar/:id/duzenle"
          element={
            <RequireAuthRoute allowedRoles={[USER_ROLES.ADMIN]}>
              <AdminVenueFormPage />
            </RequireAuthRoute>
          }
        />
        <Route
          path="/yonetim/ulasim"
          element={
            <RequireAuthRoute allowedRoles={[USER_ROLES.ADMIN]}>
              <AdminTransportPage />
            </RequireAuthRoute>
          }
        />
        <Route
          path="/yonetim/yorumlar"
          element={
            <RequireAuthRoute allowedRoles={[USER_ROLES.ADMIN]}>
              <AdminReviewsPage />
            </RequireAuthRoute>
          }
        />

        {/* Ortak oturumlu ekranlar (G13, G14) */}
        <Route path="/profil" element={<ProfilePage />} />
        <Route path="/bildirimler" element={<NotificationsPage />} />
      </Route>

      <Route path="*" element={<Navigate to={defaultRoute} replace />} />
    </Routes>
  );
}
