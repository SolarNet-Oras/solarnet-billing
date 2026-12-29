import React, { createContext, useState, useEffect, useCallback } from 'react';
import { getCurrentUser, login as loginService, logout as logoutService, register as registerService } from '@/services/authService';
import type { User, LoginRequest, RegisterRequest } from '@/types/api';
import { tokenStorage } from '@/lib/tokenStorage';
import { logger } from '@/lib/logger';
import saasTenantService from '@/services/saasTenantService';
import api from '@/services/api';
import { refreshToken } from '@/services/authService';
import {
  clearOfflineData,
  flushOfflineQueue,
  isLikelyOfflineError,
  isOfflineEligibleUser,
  offlineQueueCount,
  loadOfflineSession,
  saveOfflineSession,
  type OfflineQueueItem,
} from '@/lib/offlineSupport';

const isTenantApp = (): boolean => typeof window !== 'undefined' && window.location.hostname.toLowerCase() === 'app.solarnetportal.com';
const tenantAdminPermissions = ['view-customers','create-customers','edit-customers','view-invoices','create-invoices','edit-invoices','download-invoices','view-payments','create-payments','view-service-plans','create-service-plans','edit-service-plans','view-tickets','create-tickets','edit-tickets','assign-tickets','close-tickets','view-routers','create-routers','edit-routers','delete-routers','manage-routers','view-dhcp','sync-dhcp','manage-dhcp','view-reports','view-settings','edit-settings'];
const tenantRoleProfiles: Record<string, { roles: string[]; permissions: string[] }> = {
  tenant_admin: { roles: ['tenant_admin','admin','office_admin','cashier','accounting','viewer'], permissions: tenantAdminPermissions },
  tenant_staff_admin: { roles: ['tenant_staff_admin','admin','office_admin','cashier','viewer'], permissions: tenantAdminPermissions.filter((permission) => !['create-routers','edit-routers','delete-routers','manage-routers','sync-dhcp','manage-dhcp','edit-settings'].includes(permission)) },
  tenant_collector: { roles: ['tenant_collector','collector','viewer'], permissions: ['view-customers','view-invoices','download-invoices','view-payments','create-payments','view-tickets','create-tickets'] },
  tenant_technician: { roles: ['tenant_technician','technician','viewer'], permissions: ['view-customers','edit-customers','view-service-plans','view-tickets','create-tickets','edit-tickets','close-tickets','view-routers','view-dhcp'] },
  tenant_collector_technician: { roles: ['tenant_collector_technician','collector','technician','viewer'], permissions: ['view-customers','edit-customers','view-invoices','download-invoices','view-payments','create-payments','view-service-plans','view-tickets','create-tickets','edit-tickets','close-tickets','view-routers','view-dhcp'] },
  tenant_staff: { roles: ['tenant_staff','viewer'], permissions: ['view-customers','view-invoices','download-invoices','view-payments','view-service-plans','view-tickets','create-tickets'] },
};

// ============================================================================
// Types
// ============================================================================

interface AuthContextType {
  user: User | null;
  loading: boolean;
  isAuthenticated: boolean;
  login: (credentials: LoginRequest) => Promise<User>;
  register: (data: RegisterRequest) => Promise<void>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

// ============================================================================
// Context
// ============================================================================

export const AuthContext = createContext<AuthContextType | undefined>(undefined);

// ============================================================================
// Provider
// ============================================================================

interface AuthProviderProps {
  children: React.ReactNode;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  const restoreOfflineUser = useCallback((): User | null => {
    const cached = loadOfflineSession();
    if (!cached) return null;
    tokenStorage.setToken(cached.access_token);
    setUser(cached.user);
    return cached.user;
  }, []);

  const syncOfflineWork = useCallback(async (): Promise<void> => {
    if (isTenantApp() || typeof navigator === 'undefined' || !navigator.onLine) return;
    if (!tokenStorage.getToken()) return;

    // Do not refresh every newly issued login token. The old implementation
    // ran this synchronizer whenever `user` changed, so a rejected refresh
    // request could immediately clear the valid token returned by /auth/login
    // and make every account appear unable to sign in. A refresh is needed
    // only when there is queued work waiting to be replayed.
    if (offlineQueueCount() === 0) return;

    // Refresh before replaying. This keeps a short-lived access token from
    // leaving queued field work stranded after a long offline visit. If the
    // refresh window has also expired, the queue remains safely on-device and
    // the user can sign in online to replay it.
    try {
      await refreshToken();
    } catch {
      const remembered = loadOfflineSession();
      if (remembered) tokenStorage.setToken(remembered.access_token);
      return;
    }

    await flushOfflineQueue(async (item: OfflineQueueItem) => {
      let refreshedForThisItem = false;
      while (true) {
        try {
          await api.request({
            method: item.method,
            url: item.url,
            params: item.params,
            data: item.data,
            headers: { 'X-SolarNet-Offline-Replay': 'true' },
          });
          return;
        } catch (error) {
          const status = (error as { response?: { status?: number } })?.response?.status;
          if (status !== 401 || refreshedForThisItem) throw error;
          refreshedForThisItem = true;
          await refreshToken();
        }
      }
    });
  }, []);

  /**
   * Fetch current user from API
   */
  const fetchUser = useCallback(async (): Promise<void> => {
    try {
      const rememberedSession = !isTenantApp() ? loadOfflineSession() : null;
      const existingStaffToken = !isTenantApp() ? tokenStorage.getToken() : null;
      const restoredRememberedSession = Boolean(rememberedSession && !existingStaffToken);
      const token = isTenantApp() ? saasTenantService.getToken() : existingStaffToken || rememberedSession?.access_token || null;
      
      if (!token) {
        if (typeof navigator !== 'undefined' && !navigator.onLine && restoreOfflineUser()) {
          setLoading(false);
          return;
        }
        setUser(null);
        setLoading(false);
        return;
      }

      // A remembered collector/technician session is kept in localStorage so
      // an installed phone/PWA can reopen after its sessionStorage container
      // is recreated. Restore it before calling /auth/me while online too.
      if (!isTenantApp() && !tokenStorage.getToken()) tokenStorage.setToken(token);

      // A browser refresh while the phone is offline must not wait for a
      // failed /auth/me request. Restore the remembered field workspace first;
      // cached API responses will hydrate each page immediately afterwards.
      if (!isTenantApp() && typeof navigator !== 'undefined' && !navigator.onLine && rememberedSession) {
        tokenStorage.setToken(rememberedSession.access_token);
        setUser(rememberedSession.user);
        setLoading(false);
        return;
      }

      // Staff JWTs are intentionally short-lived. A remembered field-staff
      // session may outlive the access token, so refresh it before /auth/me;
      // otherwise the 401 interceptor would immediately clear the offline
      // session and send the collector/technician back to the login page.
      if (!isTenantApp() && restoredRememberedSession && rememberedSession && typeof navigator !== 'undefined' && navigator.onLine) {
        const refreshedToken = await refreshToken();
        saveOfflineSession(refreshedToken, rememberedSession.user);
      }

      const userData = isTenantApp()
        ? await saasTenantService.me().then((result) => {
            const membershipRole = result.membership.membership_role;
            const profile = tenantRoleProfiles[membershipRole] || tenantRoleProfiles.tenant_staff;
            return {
              ...result.user,
              role: membershipRole,
              roles: profile.roles,
              permissions: profile.permissions,
              email_verified_at: null, created_at: '', updated_at: '',
            } as User;
          })
        : await getCurrentUser();
      setUser(userData);
    } catch (error) {
      logger.error('Failed to fetch user', error);
      if (isLikelyOfflineError(error) && restoreOfflineUser()) {
        setLoading(false);
        return;
      }

      // If the network returned while the short-lived JWT was stale, preserve
      // the remembered field workspace and let the next background refresh
      // repair the token. Reconnecting must not unexpectedly log a collector
      // or technician out in the middle of a field visit.
      if (!isTenantApp() && restoreOfflineUser()) {
        setLoading(false);
        return;
      }

      setUser(null);
      if (isTenantApp()) saasTenantService.logout(); else { tokenStorage.clearAll(); clearOfflineData(); }
    } finally {
      setLoading(false);
    }
  }, []);

  /**
   * Initialize auth state on mount
   */
  useEffect(() => {
    fetchUser();
  }, [fetchUser]);

  /**
   * Login handler
   */
  const login = useCallback(async (credentials: LoginRequest): Promise<User> => {
    setLoading(true);
    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        const cached = loadOfflineSession();
        if (cached && cached.user.email.toLowerCase() === credentials.email.trim().toLowerCase()) {
          tokenStorage.setToken(cached.access_token);
          setUser(cached.user);
          return cached.user;
        }
        // `navigator.onLine` is only a browser hint and is frequently false
        // in Android WebView/PWA shells that still have working HTTPS. Do not
        // block a normal server login for every account based on that hint;
        // only use the cached session when it matches this exact field user,
        // then let the API request decide whether the network is reachable.
      }
      const response = await loginService(credentials);
      setUser(response.user);
      const previousOfflineSession = loadOfflineSession();
      if (credentials.remember && isOfflineEligibleUser(response.user)) {
        if (previousOfflineSession && previousOfflineSession.user.id !== response.user.id) clearOfflineData();
        saveOfflineSession(response.access_token, response.user);
      } else {
        // Do not leave a previous collector/technician session available when
        // this sign-in did not explicitly opt into offline access.
        clearOfflineData();
      }
      return response.user;
    } catch (error) {
      throw error;
    } finally {
      setLoading(false);
    }
  }, []);

  /**
   * Register handler
   */
  const register = useCallback(async (data: RegisterRequest): Promise<void> => {
    setLoading(true);
    try {
      const response = await registerService(data);
      setUser(response.user);
    } catch (error) {
      throw error;
    } finally {
      setLoading(false);
    }
  }, []);

  /**
   * Logout handler
   */
  const logout = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      if (isTenantApp()) saasTenantService.logout(); else await logoutService();
      setUser(null);
      clearOfflineData();
      if (isTenantApp()) window.location.href = '/';
    } catch (error) {
      logger.error('Logout error', error);
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  /**
   * Refresh user data
   */
  const refreshUser = useCallback(async (): Promise<void> => {
    await fetchUser();
  }, [fetchUser]);

  useEffect(() => {
    let reconnectTimer: number | null = null;
    const handleOnline = (): void => {
      // Android WebView can emit `online` a fraction before HTTPS is usable.
      // Let the connection settle, then sync once and refresh visible data;
      // this avoids a competing request/flicker during reconnect.
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      reconnectTimer = window.setTimeout(() => {
        void syncOfflineWork().finally(() => {
          window.dispatchEvent(new Event('solarnet:live-data-refresh'));
        });
      }, 700);
    };
    window.addEventListener('online', handleOnline);
    const retryInterval = user
      ? window.setInterval(() => {
        if (navigator.onLine && offlineQueueCount() > 0) void syncOfflineWork();
      }, 60 * 1000)
      : null;
    if (navigator.onLine && user && offlineQueueCount() > 0) void syncOfflineWork();
    return () => {
      window.removeEventListener('online', handleOnline);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (retryInterval !== null) window.clearInterval(retryInterval);
    };
  }, [syncOfflineWork, user]);

  // Keep a remembered collector/technician session usable for a normal
  // 12-hour field shift while online. The API JWT is shorter-lived, so renew
  // it in the background only for users who opted into the offline session;
  // administrators and other roles keep the existing session behavior.
  useEffect(() => {
    if (isTenantApp() || !user || !isOfflineEligibleUser(user) || !loadOfflineSession()) return;
    const refreshRememberedSession = async (): Promise<void> => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      if (!tokenStorage.getToken()) return;
      try {
        const refreshedToken = await refreshToken();
        saveOfflineSession(refreshedToken, user);
      } catch {
        // refreshToken clears the short-lived token on failure. Restore the
        // remembered token so cached reads and queued cash work remain
        // available offline; the next successful online login replaces it.
        const remembered = loadOfflineSession();
        if (remembered) tokenStorage.setToken(remembered.access_token);
      }
    };
    const interval = window.setInterval(() => { void refreshRememberedSession(); }, 45 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, [user]);

  const value: AuthContextType = {
    user,
    loading,
    isAuthenticated: !!user,
    login,
    register,
    logout,
    refreshUser,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
