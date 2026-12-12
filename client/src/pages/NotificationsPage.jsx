import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatDateTime } from '@gezirota/shared/locale';
import { apiRequest } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';

export default function NotificationsPage() {
  const { setUnreadCount, latestNotification } = useAuth();
  const navigate = useNavigate();

  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [markingAll, setMarkingAll] = useState(false);

  const loadNotifications = useCallback(async () => {
    try {
      const data = await apiRequest('/api/notifications');
      setNotifications(data.notifications || []);
      setUnreadCount(data.unreadCount ?? 0);
      setError('');
    } catch (err) {
      setError(err.message || 'Bildirimler yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }, [setUnreadCount]);

  useEffect(() => {
    loadNotifications();
  }, [loadNotifications]);

  // Gerçek zamanlı yeni bildirim geldiğinde listeyi güncelle (NFR-13)
  useEffect(() => {
    if (!latestNotification) return;
    setNotifications((prev) => {
      const filtered = prev.filter((item) => item.id !== latestNotification.id);
      return [latestNotification, ...filtered];
    });
  }, [latestNotification]);

  async function handleNotificationClick(item) {
    if (!item.isRead) {
      try {
        const data = await apiRequest(`/api/notifications/${item.id}/read`, {
          method: 'PATCH',
        });
        setNotifications((prev) =>
          prev.map((n) => (n.id === item.id ? { ...n, isRead: true } : n)),
        );
        setUnreadCount(data.unreadCount ?? 0);
      } catch {
        // Okundu işaretlenemese bile gezinmeyi engelleme
      }
    }
    if (item.link && item.link.startsWith('/')) {
      navigate(item.link);
    }
  }

  async function handleMarkAllRead() {
    setMarkingAll(true);
    try {
      await apiRequest('/api/notifications/read-all', { method: 'PATCH' });
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setUnreadCount(0);
    } catch (err) {
      setError(err.message || 'İşlem tamamlanamadı.');
    } finally {
      setMarkingAll(false);
    }
  }

  const hasUnread = notifications.some((n) => !n.isRead);

  return (
    <section>
      <div className="page-header">
        <div>
          <h1 className="page-title">Bildirimler</h1>
          <p className="form-hint">
            Uygulama içi bildirimler 30 gün boyunca saklanır.
          </p>
        </div>

        <button
          type="button"
          className="btn btn-secondary"
          disabled={!hasUnread || markingAll}
          onClick={handleMarkAllRead}
        >
          {markingAll ? 'İşleniyor...' : 'Tümünü okundu say'}
        </button>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <div className="card empty-state">Bildirimler yükleniyor...</div>
      ) : notifications.length === 0 ? (
        <div className="card empty-state">
          <p>Henüz bildiriminiz bulunmuyor.</p>
        </div>
      ) : (
        <ul className="notif-list">
          {notifications.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className={`notif-item${item.isRead ? '' : ' unread'}`}
                onClick={() => handleNotificationClick(item)}
              >
                <div className="notif-body">
                  <p className="notif-message">{item.message}</p>
                  <span className="notif-time">{formatDateTime(item.createdAt)}</span>
                </div>
                {!item.isRead && <span className="unread-dot" aria-label="Okunmamış" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
