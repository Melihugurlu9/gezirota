import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { io } from 'socket.io-client';
import { formatDateTime } from '@gezirota/shared/locale';
import { apiRequest } from '../api/client.js';
import TripTabs from '../components/TripTabs.jsx';

export default function TripChatPage() {
  const { tripId } = useParams();

  const [tripStatus, setTripStatus] = useState('planned');
  const [messages, setMessages] = useState([]);
  const [isReadOnly, setIsReadOnly] = useState(false);
  const [body, setBody] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  const loadMessages = useCallback(async () => {
    try {
      const [planRes, chatRes] = await Promise.all([
        apiRequest(`/api/trips/${tripId}/plan`),
        apiRequest(`/api/trips/${tripId}/chat`),
      ]);
      setTripStatus(planRes.trip.status);
      setMessages(chatRes.messages || []);
      setIsReadOnly(Boolean(chatRes.isReadOnly));
      setError('');
    } catch (err) {
      setError(err.message || 'Sohbet yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }, [tripId]);

  useEffect(() => {
    loadMessages();
  }, [loadMessages]);

  useEffect(() => {
    const socket = io('/', { withCredentials: true, transports: ['websocket', 'polling'] });
    socket.emit('trip:join', Number(tripId));
    socket.on('chat:message', (msg) => {
      setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
    });
    return () => {
      socket.emit('trip:leave', Number(tripId));
      socket.disconnect();
    };
  }, [tripId]);

  async function handleSend(e) {
    e.preventDefault();
    if (!body.trim()) return;
    setSending(true);
    setError('');
    try {
      const res = await apiRequest(`/api/trips/${tripId}/chat`, {
        method: 'POST',
        body: { body },
      });
      setMessages((prev) =>
        prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message],
      );
      setBody('');
    } catch (err) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  }

  if (loading) return <div className="card empty-state">Sohbet yükleniyor...</div>;

  return (
    <section className="stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <Link to="/gezilerim" className="form-hint">
            ← Gezilerime dön
          </Link>
          <h1 className="page-title">Grup Sohbeti</h1>
        </div>
      </div>

      <TripTabs tripId={tripId} status={tripStatus} />

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <article className="card stack">
        <div className="stack" style={{ maxHeight: 420, overflowY: 'auto', gap: 10 }}>
          {messages.length === 0 ? (
            <p className="form-hint">Henüz mesaj yok.</p>
          ) : (
            messages.map((m) => (
              <div
                key={m.id}
                className="review-item"
                style={m.senderId === null ? { background: 'var(--surface-muted)' } : undefined}
              >
                <div className="venue-card-top">
                  <strong>{m.senderName}</strong>
                  <span className="form-hint">{formatDateTime(m.createdAt)}</span>
                </div>
                {/* FR-43.3 & NFR-06: Düz metin olarak gösterilir, HTML yorumlanmaz */}
                <p style={{ margin: '6px 0 0', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  {m.body}
                </p>
              </div>
            ))
          )}
        </div>

        {isReadOnly ? (
          <div className="alert alert-info" style={{ marginBottom: 0 }}>
            Gezi tamamlandığı veya iptal edildiği için sohbet salt okunurdur.
          </div>
        ) : (
          <form onSubmit={handleSend} className="hours-row" style={{ borderBottom: 'none', paddingBottom: 0 }}>
            <input
              type="text"
              className="form-input"
              style={{ flex: 1 }}
              maxLength={500}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Mesajınızı yazın (1–500 karakter)..."
            />
            <button type="submit" className="btn btn-primary" disabled={sending || !body.trim()}>
              {sending ? 'Gönderiliyor...' : 'Gönder'}
            </button>
          </form>
        )}
      </article>
    </section>
  );
}
