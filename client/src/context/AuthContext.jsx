import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { apiRequest, setOnUnauthorized } from '../api/client.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [features, setFeatures] = useState({ transit: true, discover: true, chat: true });
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [latestNotification, setLatestNotification] = useState(null);
  const socketRef = useRef(null);

  const disconnectSocket = useCallback(() => {
    if (socketRef.current) {
      socketRef.current.disconnect();
      socketRef.current = null;
    }
  }, []);

  const connectSocket = useCallback(() => {
    disconnectSocket();
    const socket = io('/', {
      withCredentials: true,
      transports: ['websocket', 'polling'],
    });

    socket.on('notification:unread_count', (payload) => {
      if (typeof payload?.unreadCount === 'number') {
        setUnreadCount(payload.unreadCount);
      }
    });

    socket.on('notification:new', (payload) => {
      if (typeof payload?.unreadCount === 'number') {
        setUnreadCount(payload.unreadCount);
      }
      if (payload?.notification) {
        setLatestNotification(payload.notification);
      }
    });

    socketRef.current = socket;
  }, [disconnectSocket]);

  const refreshUnreadCount = useCallback(async () => {
    try {
      const data = await apiRequest('/api/notifications/unread-count', { skipAuthRedirect: true });
      setUnreadCount(data.unreadCount ?? 0);
    } catch {
      // Oturum kapalıysa sessizce geç
    }
  }, []);

  const loadSession = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest('/api/auth/me', { skipAuthRedirect: true });
      setUser(data.user);
      if (data.features) setFeatures(data.features);
      connectSocket();
      await refreshUnreadCount();
    } catch {
      setUser(null);
      setUnreadCount(0);
      disconnectSocket();
    } finally {
      setLoading(false);
    }
  }, [connectSocket, disconnectSocket, refreshUnreadCount]);

  useEffect(() => {
    setOnUnauthorized(() => {
      setUser(null);
      setUnreadCount(0);
      disconnectSocket();
    });
    loadSession();
    return () => disconnectSocket();
  }, [disconnectSocket, loadSession]);

  const register = useCallback(
    async (payload) => {
      const data = await apiRequest('/api/auth/register', {
        method: 'POST',
        body: payload,
        skipAuthRedirect: true,
      });
      setUser(data.user);
      connectSocket();
      await refreshUnreadCount();
      return data;
    },
    [connectSocket, refreshUnreadCount],
  );

  const login = useCallback(
    async (payload) => {
      const data = await apiRequest('/api/auth/login', {
        method: 'POST',
        body: payload,
        skipAuthRedirect: true,
      });
      setUser(data.user);
      connectSocket();
      await refreshUnreadCount();
      return data;
    },
    [connectSocket, refreshUnreadCount],
  );

  const logout = useCallback(async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST', skipAuthRedirect: true });
    } finally {
      setUser(null);
      setUnreadCount(0);
      disconnectSocket();
    }
  }, [disconnectSocket]);

  const value = {
    user,
    setUser,
    features,
    unreadCount,
    setUnreadCount,
    latestNotification,
    loading,
    register,
    login,
    logout,
    refreshUnreadCount,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth yalnızca AuthProvider içinde kullanılabilir.');
  return ctx;
}
