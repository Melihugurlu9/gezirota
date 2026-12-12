import React from 'react';
import { NavLink } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';

/**
 * SRS §3.3.1: Gezi içi üst sekmeli gezinme:
 *  Plan (Devam Ediyor iken Bugün) · Harita · Grup · Sohbet (FR-43 etkinse)
 *  Tamamlandı gezide ayrıca Özet sekmesi görünür.
 */
export default function TripTabs({ tripId, status }) {
  const { features } = useAuth();
  const isTracking = status === 'in_progress';
  const isCompleted = status === 'completed';

  return (
    <div className="tabs" role="navigation" aria-label="Gezi sekmeleri" style={{ overflowX: 'auto' }}>
      <NavLink
        to={isTracking ? `/gezilerim/${tripId}/bugun` : `/gezilerim/${tripId}/plan`}
        className={({ isActive }) => `tab-btn${isActive ? ' active' : ''}`}
        style={{ display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap' }}
      >
        {isTracking ? 'Bugün' : 'Plan'}
      </NavLink>

      {isTracking && (
        <NavLink
          to={`/gezilerim/${tripId}/plan`}
          className={({ isActive }) => `tab-btn${isActive ? ' active' : ''}`}
          style={{ display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap' }}
        >
          Tüm Plan
        </NavLink>
      )}

      <NavLink
        to={`/gezilerim/${tripId}/harita`}
        className={({ isActive }) => `tab-btn${isActive ? ' active' : ''}`}
        style={{ display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap' }}
      >
        Harita
      </NavLink>

      <NavLink
        to={`/gezilerim/${tripId}/grup`}
        className={({ isActive }) => `tab-btn${isActive ? ' active' : ''}`}
        style={{ display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap' }}
      >
        Grup
      </NavLink>

      {features.chat && (
        <NavLink
          to={`/gezilerim/${tripId}/sohbet`}
          className={({ isActive }) => `tab-btn${isActive ? ' active' : ''}`}
          style={{ display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap' }}
        >
          Sohbet
        </NavLink>
      )}

      {isCompleted && (
        <NavLink
          to={`/gezilerim/${tripId}/ozet`}
          className={({ isActive }) => `tab-btn${isActive ? ' active' : ''}`}
          style={{ display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap' }}
        >
          Özet
        </NavLink>
      )}
    </div>
  );
}
