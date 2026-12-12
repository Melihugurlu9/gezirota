import React from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { USER_ROLES } from '@gezirota/shared/businessRules';
import { useAuth } from '../context/AuthContext.jsx';

export default function AppLayout() {
  const { user, features, unreadCount, logout } = useAuth();
  const navigate = useNavigate();

  const isAdmin = user?.role === USER_ROLES.ADMIN;

  // SRS §3.3.1 ve §2.3 yetki matrisine göre rol bazlı menü öğeleri
  const travelerNavItems = [
    { to: '/gezilerim', label: 'Gezilerim', shortLabel: 'Gezilerim' },
    ...(features.discover ? [{ to: '/kesfet', label: 'Keşfet', shortLabel: 'Keşfet' }] : []),
    { to: '/mekanlar', label: 'Mekanlar', shortLabel: 'Mekanlar' },
    { to: '/profil', label: 'Profil', shortLabel: 'Profil' },
  ];

  const adminNavItems = [
    { to: '/yonetim/mekanlar', label: 'Mekan Listesi', shortLabel: 'Mekanlar' },
    { to: '/yonetim/ulasim', label: 'Ulaşım Verisi', shortLabel: 'Ulaşım' },
    { to: '/yonetim/yorumlar', label: 'Yorum Denetimi', shortLabel: 'Yorumlar' },
    { to: '/profil', label: 'Profil', shortLabel: 'Profil' },
  ];

  const navItems = isAdmin ? adminNavItems : travelerNavItems;
  const homePath = isAdmin ? '/yonetim/mekanlar' : '/gezilerim';

  async function handleLogout() {
    await logout();
    navigate('/giris', { replace: true });
  }

  return (
    <>
      <header className="app-header">
        <div className="header-inner">
          <Link to={homePath} className="brand">
            <span>GeziRota</span>
            {isAdmin && <span className="brand-badge">Yönetici</span>}
          </Link>

          <nav className="desktop-nav" aria-label="Ana menü">
            {navItems.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
              >
                {item.label}
              </NavLink>
            ))}
          </nav>

          <div className="header-actions">
            {/* FR-06.1: Her ekranın üst kısmında bildirim simgesi ve okunmamış sayısı */}
            <Link
              to="/bildirimler"
              className="icon-btn"
              aria-label={`Bildirimler${unreadCount > 0 ? `, ${unreadCount} okunmamış` : ''}`}
              title="Bildirimler"
            >
              <svg
                width="22"
                height="22"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                <path d="M13.73 21a2 2 0 0 1-3.46 0" />
              </svg>
              {unreadCount > 0 && (
                <span className="notif-badge" data-testid="unread-count">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </Link>

            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleLogout}
              aria-label="Çıkış yap"
            >
              Çıkış
            </button>
          </div>
        </div>
      </header>

      <main className="app-main">
        <Outlet />
      </main>

      {/* SRS §3.3.1: Mobilde dört sekmeli alt menü */}
      <nav className="bottom-nav" aria-label="Alt menü">
        {navItems.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            className={({ isActive }) => `bottom-nav-item${isActive ? ' active' : ''}`}
          >
            <span>{item.shortLabel}</span>
          </NavLink>
        ))}
      </nav>
    </>
  );
}
