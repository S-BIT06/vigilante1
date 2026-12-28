import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { GlobalStatus, PublicUser } from '@vigilante/shared';
import { apiRequest, setCsrfToken } from '../lib/api';

interface AuthContextValue {
  user: PublicUser | null;
  globalStatus: GlobalStatus;
  unreadNotifications: number;
  loading: boolean;
  refreshSession: () => Promise<void>;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [globalStatus, setGlobalStatus] = useState<GlobalStatus>('idle');
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [loading, setLoading] = useState(true);

  const refreshSession = useCallback(async () => {
    try {
      const me = await apiRequest<{
        user: PublicUser | null;
        csrfToken: string | null;
        globalStatus: GlobalStatus;
      }>('/api/auth/me');
      setUser(me.user);
      setCsrfToken(me.csrfToken);
      setGlobalStatus(me.globalStatus || 'idle');

      if (me.user) {
        try {
          const notif = await apiRequest<{ unreadCount: number }>('/api/notifications');
          setUnreadNotifications(notif.unreadCount || 0);
        } catch {
          setUnreadNotifications(0);
        }
      } else {
        setUnreadNotifications(0);
      }
    } catch {
      setUser(null);
      setCsrfToken(null);
      setGlobalStatus('idle');
      setUnreadNotifications(0);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  // Shifts start and end by themselves, so the badge and the bell follow them on every page.
  const signedIn = user !== null;
  useEffect(() => {
    if (!signedIn) return;
    const timer = setInterval(async () => {
      if (document.hidden) return;
      try {
        const [me, notif] = await Promise.all([
          apiRequest<{ user: PublicUser | null; globalStatus: GlobalStatus }>('/api/auth/me'),
          apiRequest<{ unreadCount: number }>('/api/notifications'),
        ]);
        if (!me.user) return;
        setGlobalStatus(me.globalStatus);
        setUnreadNotifications(notif.unreadCount);
      } catch {
        // The connection dropped for a moment. The next round tries again.
      }
    }, 30_000);
    return () => clearInterval(timer);
  }, [signedIn]);

  const logout = useCallback(async () => {
    await apiRequest('/api/auth/logout', { method: 'POST', body: '{}' });
    setUser(null);
    setCsrfToken(null);
    setGlobalStatus('idle');
    setUnreadNotifications(0);
  }, []);

  const logoutAll = useCallback(async () => {
    await apiRequest('/api/auth/logout-all', { method: 'POST', body: '{}' });
    setUser(null);
    setCsrfToken(null);
    setGlobalStatus('idle');
    setUnreadNotifications(0);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        globalStatus,
        unreadNotifications,
        loading,
        refreshSession,
        logout,
        logoutAll,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
