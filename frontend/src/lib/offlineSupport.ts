import type { AxiosRequestConfig, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import type { User } from '@/types/api';

const OFFLINE_SESSION_KEY = 'solarnet-offline-session-v1';
const OFFLINE_QUEUE_KEY = 'solarnet-offline-queue-v1';
const OFFLINE_FAILURE_KEY = 'solarnet-offline-failures-v1';
const OFFLINE_CACHE_PREFIX = 'solarnet-offline-cache-v1:';
const OFFLINE_SESSION_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const OFFLINE_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const OFFLINE_CACHE_MAX_BYTES = 900_000;
const OFFLINE_CACHE_MAX_ENTRIES = 80;
const OFFLINE_QUEUE_ITEM_MAX_BYTES = 450_000;

export interface OfflineSession {
  access_token: string;
  user: User;
  saved_at: string;
}

export interface OfflineQueueItem {
  id: string;
  // Bind queued work to the staff session that created it. This prevents a
  // second user on the same device from replaying another user's action.
  scope: string;
  method: string;
  url: string;
  params?: Record<string, unknown>;
  data?: unknown;
  created_at: string;
  attempts: number;
}

type StoredResponse = {
  saved_at: string;
  data: unknown;
};

const browserStorage = (): Storage | null => {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

const dispatchOfflineEvent = (name: string, detail: Record<string, unknown> = {}): void => {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(name, { detail }));
};

const roleNames = (user: User | null | undefined): string[] => [
  user?.role,
  ...(user?.roles || []).map((role) => typeof role === 'string' ? role : role.name),
].filter((role): role is string => Boolean(role));

export const isOfflineEligibleUser = (user: User | null | undefined): boolean => {
  const roles = roleNames(user);
  return roles.includes('collector') || roles.includes('technician');
};

const decodeTokenPayload = (token: string): Record<string, unknown> => {
  try {
    const encoded = token.split('.')[1];
    if (!encoded) return {};
    const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(window.atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '='))) as Record<string, unknown>;
  } catch {
    return {};
  }
};

const tokenScope = (token: string): string => {
  const payload = decodeTokenPayload(token);
  const subject = String(payload.sub || 'unknown');
  const tenant = String(payload.tenant_id || 'primary');
  return `${subject}:${tenant}`;
};

const currentToken = (): string | null => {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem('auth_token');
  } catch {
    return null;
  }
};

const currentScope = (): string | null => {
  const token = currentToken();
  return token ? tokenScope(token) : null;
};

const requestPath = (config: AxiosRequestConfig): string => {
  const raw = config.url || '';
  try {
    return new URL(raw, typeof window === 'undefined' ? 'https://offline.invalid' : window.location.origin).pathname;
  } catch {
    return raw.split('?')[0];
  }
};

const headerValue = (headers: AxiosRequestConfig['headers'], name: string): string => {
  const source = headers as (Record<string, unknown> & { get?: (key: string) => unknown }) | undefined;
  const value = source?.get ? source.get(name) : source?.[name] ?? source?.[name.toLowerCase()];
  return String(value || '').toLowerCase();
};

const isFormData = (value: unknown): boolean => typeof FormData !== 'undefined' && value instanceof FormData;

const queueablePath = (path: string): boolean => [
  /^\/collector\/remittances$/,
  /^\/collector\/invoices\/[^/]+\/collect$/,
  /^\/collector\/plans\/invoices\/[^/]+\/collect$/,
  /^\/collector\/plans\/generate$/,
  /^\/collector\/plans\/stops\/[^/]+\/(arrive|defer-location-update)$/,
  /^\/collector\/clients\/[^/]+\/(location|mac-evidence|plan-change-request|early-invoice)$/,
  /^\/tickets(?:\/[^/]+\/(comments|status|submit-installation|repair\/resolve))?$/,
  /^\/dashboard\/technician\/register-client$/,
  /^\/operations-map\/my-live-location$/,
].some((pattern) => pattern.test(path));

export const isOfflineQueueableRequest = (config: AxiosRequestConfig): boolean => {
  const method = String(config.method || 'get').toLowerCase();
  if (['get', 'head', 'options'].includes(method)) return false;
  if (isFormData(config.data)) return false;
  if (headerValue(config.headers, 'X-SolarNet-Offline-Replay') === 'true') return false;
  return headerValue(config.headers, 'X-SolarNet-Offline-Queue') === 'true' || queueablePath(requestPath(config));
};

const cacheablePath = (path: string): boolean => [
  /^\/collector\//,
  /^\/dashboard\//,
  /^\/tickets(?:$|\/)/,
  /^\/tickets-statistics$/,
  /^\/customers(?:$|\/)/,
  /^\/operations-map(?:$|\/)/,
].some((pattern) => pattern.test(path));

export const isOfflineCacheableRequest = (config: AxiosRequestConfig): boolean => {
  const method = String(config.method || 'get').toLowerCase();
  return method === 'get' && cacheablePath(requestPath(config));
};

export const saveOfflineSession = (accessToken: string, user: User): void => {
  if (!isOfflineEligibleUser(user)) return;
  const storage = browserStorage();
  if (!storage) return;
  try {
    storage.setItem(OFFLINE_SESSION_KEY, JSON.stringify({ access_token: accessToken, user, saved_at: new Date().toISOString() } satisfies OfflineSession));
  } catch {
    // Offline access is optional. A full browser storage quota must not block login.
  }
};

export const loadOfflineSession = (): OfflineSession | null => {
  const storage = browserStorage();
  if (!storage) return null;
  try {
    const value = JSON.parse(storage.getItem(OFFLINE_SESSION_KEY) || 'null') as OfflineSession | null;
    if (!value?.access_token || !value.user || !isOfflineEligibleUser(value.user)) return null;
    if (Date.now() - new Date(value.saved_at).getTime() > OFFLINE_SESSION_MAX_AGE_MS) return null;
    return value;
  } catch {
    return null;
  }
};

export const clearOfflineData = (): void => {
  const storage = browserStorage();
  if (!storage) return;
  try {
    storage.removeItem(OFFLINE_SESSION_KEY);
    storage.removeItem(OFFLINE_QUEUE_KEY);
    storage.removeItem(OFFLINE_FAILURE_KEY);
    for (let index = storage.length - 1; index >= 0; index -= 1) {
      const key = storage.key(index);
      if (key?.startsWith(OFFLINE_CACHE_PREFIX)) storage.removeItem(key);
    }
  } catch {
    // Best-effort cleanup only.
  }
  dispatchOfflineEvent('solarnet:offline-queue-updated', { pending: 0 });
};

const readQueue = (): OfflineQueueItem[] => {
  const storage = browserStorage();
  if (!storage) return [];
  try {
    const queue = JSON.parse(storage.getItem(OFFLINE_QUEUE_KEY) || '[]') as OfflineQueueItem[];
    return Array.isArray(queue) ? queue : [];
  } catch {
    return [];
  }
};

const writeQueue = (queue: OfflineQueueItem[]): void => {
  const storage = browserStorage();
  if (!storage) return;
  try {
    storage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue.slice(0, 200)));
    dispatchOfflineEvent('solarnet:offline-queue-updated', { pending: offlineQueueCount() });
  } catch {
    dispatchOfflineEvent('solarnet:offline-queue-updated', { pending: 0, storage_error: true });
  }
};

const serializable = (value: unknown): boolean => {
  if (value === undefined || value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return true;
  if (Array.isArray(value)) return value.every(serializable);
  if (typeof value === 'object') return Object.values(value as Record<string, unknown>).every(serializable);
  return false;
};

export const enqueueOfflineRequest = (config: AxiosRequestConfig): OfflineQueueItem | null => {
  if (!isOfflineQueueableRequest(config) || !serializable(config.data) || !serializable(config.params)) return null;
  const scope = currentScope();
  if (!scope) return null;
  const item: OfflineQueueItem = {
    id: typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    scope,
    method: String(config.method || 'get').toUpperCase(),
    url: config.url || '/',
    params: config.params as Record<string, unknown> | undefined,
    data: config.data,
    created_at: new Date().toISOString(),
    attempts: 0,
  };
  try {
    if (JSON.stringify(item).length > OFFLINE_QUEUE_ITEM_MAX_BYTES) return null;
  } catch {
    return null;
  }
  const queue = readQueue();
  queue.push(item);
  writeQueue(queue);
  return item;
};

export const offlineQueueCount = (): number => {
  const scope = currentScope();
  return readQueue().filter((item) => Boolean(scope && item.scope === scope)).length;
};

const cacheKey = (config: AxiosRequestConfig): string | null => {
  const token = typeof window === 'undefined' ? null : sessionStorage.getItem('auth_token');
  if (!token) return null;
  const query = config.params ? `?${new URLSearchParams(config.params as Record<string, string>).toString()}` : '';
  return `${OFFLINE_CACHE_PREFIX}${encodeURIComponent(tokenScope(token))}:${encodeURIComponent(`${requestPath(config)}${query}`)}`;
};

export const cacheApiResponse = (config: InternalAxiosRequestConfig, data: unknown): void => {
  if (!isOfflineCacheableRequest(config)) return;
  const storage = browserStorage();
  const key = cacheKey(config);
  if (!storage || !key) return;
  try {
    const payload = JSON.stringify({ saved_at: new Date().toISOString(), data } satisfies StoredResponse);
    if (payload.length > OFFLINE_CACHE_MAX_BYTES) return;
    storage.setItem(key, payload);
    const cacheKeys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const candidate = storage.key(index);
      if (candidate?.startsWith(OFFLINE_CACHE_PREFIX)) cacheKeys.push(candidate);
    }
    if (cacheKeys.length > OFFLINE_CACHE_MAX_ENTRIES) {
      cacheKeys.sort((left, right) => {
        const leftSaved = JSON.parse(storage.getItem(left) || '{}').saved_at || '';
        const rightSaved = JSON.parse(storage.getItem(right) || '{}').saved_at || '';
        return String(leftSaved).localeCompare(String(rightSaved));
      });
      cacheKeys.slice(0, cacheKeys.length - OFFLINE_CACHE_MAX_ENTRIES).forEach((oldKey) => storage.removeItem(oldKey));
    }
  } catch {
    // Cache is an optimization and must never break a successful API response.
  }
};

export const cachedApiResponse = (config: AxiosRequestConfig): AxiosResponse | null => {
  if (!isOfflineCacheableRequest(config)) return null;
  const storage = browserStorage();
  const key = cacheKey(config);
  if (!storage || !key) return null;
  try {
    const stored = JSON.parse(storage.getItem(key) || 'null') as StoredResponse | null;
    if (!stored || Date.now() - new Date(stored.saved_at).getTime() > OFFLINE_CACHE_MAX_AGE_MS) return null;
    return {
      data: stored.data,
      status: 200,
      statusText: 'OK (offline cache)',
      headers: { 'x-solarnet-offline-cache': 'true' },
      config,
    } as AxiosResponse;
  } catch {
    return null;
  }
};

const removeQueueItem = (id: string): void => writeQueue(readQueue().filter((item) => item.id !== id));

export const flushOfflineQueue = async (send: (item: OfflineQueueItem) => Promise<unknown>): Promise<{ synced: number; pending: number }> => {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return { synced: 0, pending: offlineQueueCount() };
  const scope = currentScope();
  if (!scope) return { synced: 0, pending: 0 };
  // Legacy items without a scope are intentionally left untouched. They must
  // never be replayed under a different authenticated staff account.
  const queue = readQueue().filter((item) => item.scope === scope);
  if (!queue.length) return { synced: 0, pending: 0 };
  dispatchOfflineEvent('solarnet:offline-sync-start', { pending: queue.length });
  let synced = 0;
  for (const item of queue) {
    try {
      await send(item);
      removeQueueItem(item.id);
      synced += 1;
    } catch (error) {
      const status = (error as { response?: { status?: number } })?.response?.status;
      if (status && status >= 400 && status < 500 && status !== 401 && status !== 403) {
        removeQueueItem(item.id);
        dispatchOfflineEvent('solarnet:offline-sync-failed', { item, status });
        continue;
      }
      break;
    }
  }
  const pending = offlineQueueCount();
  dispatchOfflineEvent('solarnet:offline-sync-complete', { synced, pending });
  return { synced, pending };
};

export const isLikelyOfflineError = (error: unknown): boolean => {
  const candidate = error as { response?: unknown; code?: string } | null;
  if (candidate?.response) return false;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  return ['ERR_NETWORK', 'ECONNABORTED', 'ETIMEDOUT'].includes(String(candidate?.code || ''));
};

export const queuedResponse = (config: AxiosRequestConfig, item: OfflineQueueItem): AxiosResponse => ({
  data: {
    status: 'queued_offline',
    queued: true,
    queue_id: item.id,
    message: 'Saved on this device. It will sync automatically when the connection returns.',
    data: { queued: true, queue_id: item.id },
  },
  status: 202,
  statusText: 'Accepted (offline queue)',
  headers: { 'x-solarnet-offline-queued': 'true' },
  config: config as InternalAxiosRequestConfig,
});
