import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  Banknote,
  CheckCircle2,
  CircleAlert,
  CircleDollarSign,
  CircleOff,
  Clock3,
  CreditCard,
  Gauge,
  MapPin,
  Navigation,
  Radio,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
  UserPlus,
  Wifi,
  X,
  type LucideIcon,
} from 'lucide-react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { useAuth } from '@/hooks/useAuth';
import api from '@/services/api';
import { logger } from '@/lib/logger';
import { loadOfflineWorkspaceSnapshot, saveOfflineWorkspaceSnapshot } from '@/lib/offlineSupport';
import TechnicianDashboardPage from '@/pages/TechnicianDashboardPage';
import { useLiveDataRefresh } from '@/hooks/useLiveDataRefresh';

interface ClientMonitor {
  customer_id: string;
  full_name: string;
  customer_status: string;
  ip_address: string | null;
  lease_status: string;
  last_seen_at: string | null;
  router_name: string | null;
  queue_name: string;
  queue_found: boolean;
  queue_snapshot_at: string | null;
  traffic: { download_bps: number | null; upload_bps: number | null; download_bytes: number | null; upload_bytes: number | null };
  service_plan: {
    name: string;
    download_speed: number;
    upload_speed: number;
  } | null;
}

interface DashboardMetrics {
  active_subscribers: number;
  expired_subscribers: number;
  suspended_subscribers: number;
  total_subscribers: number;
  today_revenue: number;
  monthly_revenue: number;
  pending_payments: number;
  overdue_invoices: number;
  paid_invoices: number;
  partial_invoices: number;
  unpaid_invoices: number;
  due_today?: number;
  total_collected?: number;
  total_need_to_collect?: number;
  collection_target_percentage?: number;
  collector_contribution_percentage?: number;
  total_billed: number;
  total_paid: number;
  partial_paid: number;
  collectible: number;
  disconnected_collectible?: number;
  previous_collectible?: number;
  overall_collectible?: number;
  overall_collection_rate?: number;
  billing_period: { month: string; label: string; start: string; end: string; timezone: string };
  collection_rate: number;
  online_users: number;
  offline_users: number;
  router_status: { online: number; offline: number; error: number; total: number };
  automation_activity: Array<{ id: string; job: string; status: 'success' | 'partial' | 'error'; summary: Record<string, unknown> | null; finished_at: string | null }>;
  client_monitor: ClientMonitor[];
}

type DashboardDeltaKey =
  | 'total_subscribers'
  | 'paid_invoices'
  | 'unpaid_invoices'
  | 'partial_invoices'
  | 'active_subscribers'
  | 'suspended_subscribers'
  | 'expired_subscribers'
  | 'due_today'
  | 'overdue_invoices'
  | 'collectible'
  | 'total_collected'
  | 'disconnected_collectible'
  | 'previous_collectible'
  | 'overall_collectible'
  | 'collection_rate';

const DASHBOARD_DELTA_KEYS: DashboardDeltaKey[] = [
  'total_subscribers', 'paid_invoices', 'unpaid_invoices', 'partial_invoices',
  'active_subscribers', 'suspended_subscribers', 'expired_subscribers',
  'due_today', 'overdue_invoices', 'collectible', 'total_collected',
  'disconnected_collectible', 'previous_collectible', 'overall_collectible',
  'collection_rate',
];

const dashboardMetricValue = (metrics: DashboardMetrics | null, key: DashboardDeltaKey): number =>
  Number(metrics?.[key] ?? 0);

interface CollectorCollectibleClient {
  customer_id: string;
  full_name: string | null;
  account_number: string | null;
  address: string | null;
  customer_status: string | null;
  invoice_number: string;
  due_date: string | null;
  balance: number;
}

interface CollectorCollectedClient {
  customer_id: string;
  full_name: string | null;
  account_number: string | null;
  address: string | null;
  invoice_number: string | null;
  payment_number: string;
  payment_date: string | null;
  payment_method: string;
  amount: number;
}

interface ClientLocation {
  id: string;
  account_number: string;
  full_name: string;
  address: string | null;
  status: string;
  latitude: number;
  longitude: number;
}

interface CollectorClient {
  id: string;
  account_number: string;
  full_name: string;
  address: string | null;
  contact_number: string | null;
  status: string;
  mac_address?: string | null;
  mac_evidence?: {
    id: string;
    status: 'pending' | 'returned_for_correction';
    submitted_mac_address?: string | null;
    review_notes?: string | null;
    created_at?: string;
  } | null;
  gps_coordinates: { latitude: number; longitude: number } | null;
  service_plan: { id: string; name: string; price: number; download_speed: number; upload_speed: number } | null;
}

interface PlanOption { id: string; name: string; price: number; download_speed: number; upload_speed: number }

const emptyCollectorApplication = { full_name: '', email: '', contact_number: '', address: '', service_plan_id: '', notes: '' };

const peso = (value: number): string =>
  new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', maximumFractionDigits: 0 }).format(value);

const formatDashboardDelta = (value: number, format: 'count' | 'peso' | 'percent'): string => {
  const rounded = Math.round(value * 10) / 10;
  const sign = rounded < 0 ? '-' : '+';
  const absolute = Math.abs(rounded);
  if (format === 'peso') return `${sign}${peso(absolute)}`;
  if (format === 'percent') return `${sign}${absolute.toFixed(1)}%`;
  return `${sign}${Number.isInteger(absolute) ? absolute : absolute.toFixed(1)}`;
};

const COLLECTION_INCENTIVE_TIERS = [
  { threshold: 70, amount: 1000 },
  { threshold: 80, amount: 2000 },
  { threshold: 90, amount: 3000 },
  { threshold: 100, amount: 5000 },
] as const;

// The starting schedule is based on 370 clients. As the customer base grows,
// each tier increases proportionally so the incentive remains fair to the
// collector while preserving the published 70/80/90/100% starting amounts.
const COLLECTION_INCENTIVE_BASELINE_CLIENTS = 370;

const scaledCollectionIncentive = (amount: number, clientCount: number): number => {
  if (clientCount <= 0) return 0;
  return Math.round((amount * clientCount) / COLLECTION_INCENTIVE_BASELINE_CLIENTS);
};

const titleCase = (value: string): string => value.replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());

const statusTheme = (status: string): { label: string; className: string; Icon: LucideIcon } => {
  switch (status) {
    case 'active':
      return { label: 'Active', className: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300', Icon: CheckCircle2 };
    case 'suspended':
      return { label: 'Suspended', className: 'bg-rose-500/10 text-rose-700 dark:text-rose-300', Icon: CircleOff };
    case 'expired':
      return { label: 'Disconnected', className: 'bg-slate-500/10 text-slate-700 dark:text-slate-300', Icon: CircleOff };
    default:
      return { label: titleCase(status || 'pending'), className: 'bg-amber-500/10 text-amber-700 dark:text-amber-300', Icon: Clock3 };
  }
};

const activityLabel = (job: string): string => ({
  recurring_invoices: 'Monthly billing run',
  update_overdue: 'Overdue invoice update',
  invoice_reminders: 'Payment reminders',
  auto_suspend: 'Automatic suspension',
  db_backup: 'Database backup',
}[job] ?? titleCase(job));

const formatRate = (bitsPerSecond: number | null): string => {
  if (bitsPerSecond === null) return '—';
  if (bitsPerSecond >= 1_000_000) return `${(bitsPerSecond / 1_000_000).toFixed(1)} Mbps`;
  if (bitsPerSecond >= 1_000) return `${(bitsPerSecond / 1_000).toFixed(1)} Kbps`;
  return `${bitsPerSecond} bps`;
};

const formatBytes = (bytes: number | null): string => {
  if (bytes === null) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
};

type TrafficSample = { download: number; upload: number };

const QueueTraffic = ({ customer, history }: { customer: ClientMonitor; history: TrafficSample[] }): React.JSX.Element => {
  const hasLiveRate = customer.traffic.download_bps !== null || customer.traffic.upload_bps !== null;

  if (!hasLiveRate) {
    return <span className="text-xs">↓ {formatBytes(customer.traffic.download_bytes)} · ↑ {formatBytes(customer.traffic.upload_bytes)}</span>;
  }

  const samples = history.length ? history : [{ download: customer.traffic.download_bps ?? 0, upload: customer.traffic.upload_bps ?? 0 }];
  const maximum = Math.max(1, ...samples.flatMap((sample) => [sample.download, sample.upload]));
  const path = (key: keyof TrafficSample): string => samples.map((sample, index) => {
    const x = samples.length === 1 ? 0 : (index / (samples.length - 1)) * 160;
    const y = 44 - ((sample[key] / maximum) * 40);
    return `${index === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(' ');

  return <div className="min-w-[145px]">
    <div className="mb-1 flex items-center justify-between gap-2 text-[11px] font-medium tabular-nums"><span className="text-sky-600 dark:text-sky-400">↓ {formatRate(customer.traffic.download_bps)}</span><span className="text-red-600 dark:text-red-400">↑ {formatRate(customer.traffic.upload_bps)}</span></div>
    <svg viewBox="0 0 160 48" className="h-8 w-full overflow-visible" role="img" aria-label="Live download and upload traffic graph">
      <path d="M0 44 H160" stroke="currentColor" className="text-border" strokeWidth="1" />
      <path d={path('download')} fill="none" stroke="#0ea5e9" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="transition-all duration-700" />
      <path d={path('upload')} fill="none" stroke="#ef4444" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="transition-all duration-700" />
    </svg>
    <p className="mt-0.5 text-[10px] text-muted-foreground">Blue download · Red upload</p>
  </div>;
};

/**
 * A compact, native usage dial. The dial is deliberately scaled to the recent
 * aggregate peak rather than a guessed router capacity, so it remains an
 * honest visualisation when the router has multiple WANs or VLANs.
 */
const UsageSpeedGauge = ({
  label,
  rate,
  history,
  color,
  tint,
}: {
  label: string;
  rate: number;
  history: number[];
  color: string;
  tint: string;
}): React.JSX.Element => {
  const recentPeak = Math.max(1, rate, ...history);
  const level = Math.min(100, Math.max(0, (rate / recentPeak) * 100));

  return <article className="min-w-0 rounded-xl border border-border/70 bg-card p-3 shadow-sm">
    <div className="flex items-start justify-between gap-3">
      <div>
        <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{label}</p>
        <p className="mt-0.5 text-[10px] text-muted-foreground">Current aggregate</p>
      </div>
      <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${tint}`}><Activity className="h-3.5 w-3.5" /></span>
    </div>
    <div className="mt-1 grid grid-cols-[96px_minmax(0,1fr)] items-center gap-2">
      <svg viewBox="0 0 120 76" className="h-[66px] w-24" role="img" aria-label={`${label} usage gauge`}>
        <path d="M 14 62 A 46 46 0 0 1 106 62" fill="none" stroke="currentColor" className="text-muted/90" strokeWidth="10" strokeLinecap="round" pathLength="100" />
        <path d="M 14 62 A 46 46 0 0 1 106 62" fill="none" stroke={color} strokeWidth="10" strokeLinecap="round" pathLength="100" strokeDasharray="100" strokeDashoffset={100 - level} className="transition-[stroke-dashoffset] duration-700" />
        <text x="60" y="56" textAnchor="middle" className="fill-foreground text-[15px] font-bold">{formatRate(rate)}</text>
        <text x="60" y="70" textAnchor="middle" className="fill-muted-foreground text-[8px]">LIVE</text>
      </svg>
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold tabular-nums text-foreground">{formatRate(rate)}</p>
        <p className="mt-0.5 text-[10px] text-muted-foreground">Recent peak {formatRate(recentPeak)}</p>
      </div>
    </div>
  </article>;
};

const MetricTile = ({ label, value, Icon, tone, change = 0, changeFormat = 'count' }: { label: string; value: string | number; Icon: LucideIcon; tone: string; change?: number; changeFormat?: 'count' | 'peso' | 'percent' }) => (
  <div className="group relative overflow-hidden rounded-md border border-border/70 bg-card p-2 shadow-sm transition-all duration-300 hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-lg hover:shadow-primary/5">
    <div className={`absolute -right-5 -top-5 h-16 w-16 rounded-full opacity-20 blur-2xl ${tone}`} />
    <div className="relative pr-9">
      <div className="min-w-0">
        <p className="text-[8px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">{label}</p>
        <p className="mt-0.5 text-base font-bold tracking-tight text-foreground tabular-nums">{value}</p>
      </div>
      <div className={`absolute right-2 top-0 flex h-6 w-6 items-center justify-center rounded-md text-white shadow-md ${tone}`}>
        <Icon className="h-3 w-3" strokeWidth={2.25} />
      </div>
    </div>
    <span className={`absolute bottom-1.5 right-2 text-[9px] font-bold tabular-nums ${change > 0 ? 'text-emerald-600 dark:text-emerald-400' : change < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-muted-foreground'}`} title="Change from the previous live sync">{formatDashboardDelta(change, changeFormat)}</span>
  </div>
);

const NewDashboardPageContent: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const dashboardRoles = [user?.role, ...(user?.roles || []).map((role) => typeof role === 'string' ? role : role.name)]
    .filter(Boolean)
    .map((role) => String(role).trim().toLowerCase());
  // Some legacy accounts carry both a field role and an administrator role.
  // Administrator dashboards must never receive collector-only metrics,
  // even when `collector` is present in the secondary role list.
  const hasCollectionAdminRole = dashboardRoles.some((role) => ['super_admin', 'admin', 'office_admin', 'cashier', 'accounting'].includes(role));
  const collector = dashboardRoles.includes('collector') && !hasCollectionAdminRole;
  const initialMetricsSnapshot = loadOfflineWorkspaceSnapshot<DashboardMetrics>(collector ? 'collector-dashboard-metrics' : 'admin-dashboard-metrics');
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(initialMetricsSnapshot);
  const previousMetricsRef = useRef<DashboardMetrics | null>(initialMetricsSnapshot);
  const [metricDeltas, setMetricDeltas] = useState<Partial<Record<DashboardDeltaKey, number>>>({});
  const [loading, setLoading] = useState(() => !initialMetricsSnapshot);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState('');
  const [clientMonitor, setClientMonitor] = useState<ClientMonitor[]>([]);
  const [trafficHistory, setTrafficHistory] = useState<Record<string, TrafficSample[]>>({});
  const [networkTrafficHistory, setNetworkTrafficHistory] = useState<TrafficSample[]>([]);
  const [locations, setLocations] = useState<ClientLocation[]>(() => loadOfflineWorkspaceSnapshot<ClientLocation[]>('collector-dashboard-locations') ?? []);
  const [locationQuery, setLocationQuery] = useState('');
  const [selectedLocation, setSelectedLocation] = useState<ClientLocation | null>(() => loadOfflineWorkspaceSnapshot<ClientLocation[]>('collector-dashboard-locations')?.[0] ?? null);
  const [collectorSearch, setCollectorSearch] = useState('');
  const [collectorClients, setCollectorClients] = useState<CollectorClient[]>(() => loadOfflineWorkspaceSnapshot<CollectorClient[]>('collector-dashboard-clients') ?? []);
  const [missingMacClients, setMissingMacClients] = useState<CollectorClient[]>(() => loadOfflineWorkspaceSnapshot<CollectorClient[]>('collector-dashboard-missing-mac') ?? []);
  const [macInputs, setMacInputs] = useState<Record<string, string>>({});
  const [collectionAttempts, setCollectionAttempts] = useState<any[]>([]);
  const [attemptPopupNumber, setAttemptPopupNumber] = useState<number | null>(null);
  const [showCollectionRatePopup, setShowCollectionRatePopup] = useState(false);
  const [collectionFinancePopup, setCollectionFinancePopup] = useState<'collectibles' | 'collected' | null>(null);
  const [collectorCollectibleClients, setCollectorCollectibleClients] = useState<CollectorCollectibleClient[]>([]);
  const [collectorCollectedClients, setCollectorCollectedClients] = useState<CollectorCollectedClient[]>([]);
  const [collectionFinanceLoading, setCollectionFinanceLoading] = useState(false);
  const [collectionFinanceLoaded, setCollectionFinanceLoaded] = useState(false);
  const [planOptions, setPlanOptions] = useState<PlanOption[]>([]);
  const [selectedPlans, setSelectedPlans] = useState<Record<string, string>>({});
  const [collectorActionBusy, setCollectorActionBusy] = useState<string | null>(null);
  const [locationCaptureTarget, setLocationCaptureTarget] = useState<CollectorClient | null>(null);
  const [showNewClientApplication, setShowNewClientApplication] = useState(false);
  const [newClientApplication, setNewClientApplication] = useState(emptyCollectorApplication);
  const [applicationBusy, setApplicationBusy] = useState(false);
  const monitorRequestInFlight = useRef(false);

  const applyMetrics = useCallback((nextMetrics: DashboardMetrics): void => {
    const previous = previousMetricsRef.current ?? nextMetrics;
    const nextDeltas = DASHBOARD_DELTA_KEYS.reduce<Partial<Record<DashboardDeltaKey, number>>>((deltas, key) => {
      deltas[key] = dashboardMetricValue(nextMetrics, key) - dashboardMetricValue(previous, key);
      return deltas;
    }, {});
    previousMetricsRef.current = nextMetrics;
    setMetricDeltas(nextDeltas);
    setMetrics(nextMetrics);
  }, []);

  const fetchMetrics = useCallback(async (manual = false): Promise<void> => {
    if (manual) setRefreshing(true);
    try {
      const response = await api.get<{ data: DashboardMetrics }>('/dashboard/metrics', { headers: { 'Cache-Control': 'no-cache' } });
      const overall = response.data.data;
      if (collector) {
        const collectorResponse = await api.get<{ summary?: Record<string, number> }>('/collector/dashboard', { params: { per_page: 1 }, headers: { 'Cache-Control': 'no-cache' } });
        const summary = collectorResponse.data.summary ?? {};
        const nextMetrics = {
          ...overall,
          due_today: overall.due_today || summary.due_today || 0,
          paid_invoices: Number(summary.paid_count ?? overall.paid_invoices ?? 0),
          unpaid_invoices: overall.unpaid_invoices || summary.unpaid || 0,
          suspended_subscribers: overall.suspended_subscribers || summary.suspended || 0,
          expired_subscribers: overall.expired_subscribers || summary.disconnected || 0,
          collectible: overall.collectible || summary.total_collectibles || 0,
          total_collected: overall.total_collected || summary.total_collected || 0,
        };
        applyMetrics(nextMetrics);
        saveOfflineWorkspaceSnapshot(collector ? 'collector-dashboard-metrics' : 'admin-dashboard-metrics', nextMetrics);
      } else {
        applyMetrics(overall);
        saveOfflineWorkspaceSnapshot('admin-dashboard-metrics', overall);
      }
    } catch (error) {
      logger.error('Failed to fetch dashboard metrics', error);
      if (collector) {
        try {
          const response = await api.get<{ summary?: Record<string, number> }>('/collector/dashboard', { params: { per_page: 1 }, headers: { 'Cache-Control': 'no-cache' } });
          const summary = response.data.summary ?? {};
          const collected = Number(summary.total_collected ?? 0);
          const collectible = Number(summary.total_collectibles ?? 0);
          const rate = collected + collectible > 0 ? Number(((collected / (collected + collectible)) * 100).toFixed(1)) : 0;
          const next = { ...(previousMetricsRef.current ?? {}), due_today: Number(summary.due_today ?? 0), overdue_invoices: Number(summary.overdue ?? 0), paid_invoices: Number(summary.paid_count ?? 0), unpaid_invoices: Number(summary.unpaid ?? 0), suspended_subscribers: Number(summary.suspended ?? 0), expired_subscribers: Number(summary.disconnected ?? 0), collectible, total_collected: collected, collection_rate: rate, collection_target_percentage: rate, billing_period: previousMetricsRef.current?.billing_period ?? { month: '', label: 'current month', start: '', end: '', timezone: 'Asia/Manila' } } as DashboardMetrics;
          applyMetrics(next);
          saveOfflineWorkspaceSnapshot('collector-dashboard-metrics', next);
        } catch (fallbackError) {
          logger.error('Failed to fetch collector dashboard metrics', fallbackError);
        }
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [applyMetrics, collector]);

  const openCollectionFinancePopup = useCallback(async (kind: 'collectibles' | 'collected'): Promise<void> => {
    if (!collector) return;
    setCollectionFinancePopup(kind);
    if (collectionFinanceLoaded) return;
    setCollectionFinanceLoading(true);
    try {
      const response = await api.get<{
        collectible_clients?: CollectorCollectibleClient[];
        collected_clients?: CollectorCollectedClient[];
      }>('/collector/dashboard', { params: { per_page: 200, include_lists: 1 } });
      setCollectorCollectibleClients(response.data.collectible_clients ?? []);
      setCollectorCollectedClients(response.data.collected_clients ?? []);
      setCollectionFinanceLoaded(true);
    } catch (error) {
      logger.error('Failed to load collection client lists', error);
      window.alert('Could not load the collection list. Please try again.');
    } finally {
      setCollectionFinanceLoading(false);
    }
  }, [collector, collectionFinanceLoaded]);

  const fetchClientMonitor = useCallback(async (): Promise<void> => {
    if (monitorRequestInFlight.current) return;

    monitorRequestInFlight.current = true;
    try {
      // The timestamp prevents an intermediary from returning a cached queue
      // snapshot. The backend polls the actual RouterOS Simple Queue counters.
      const response = await api.get<{ data: ClientMonitor[]; refreshed_at: string }>('/dashboard/client-monitor', {
        params: { _: Date.now() },
        headers: { 'Cache-Control': 'no-cache' },
      });
      const monitoredCustomers = response.data.data ?? [];
      setClientMonitor(monitoredCustomers);
      setTrafficHistory((previous) => {
        const next = { ...previous };
        monitoredCustomers.forEach((customer) => {
          const sample = { download: customer.traffic.download_bps ?? 0, upload: customer.traffic.upload_bps ?? 0 };
          next[customer.customer_id] = [...(next[customer.customer_id] ?? []), sample].slice(-18);
        });
        return next;
      });
      const aggregate = monitoredCustomers.reduce<TrafficSample>((total, customer) => ({
        download: total.download + (customer.traffic.download_bps ?? 0),
        upload: total.upload + (customer.traffic.upload_bps ?? 0),
      }), { download: 0, upload: 0 });
      setNetworkTrafficHistory((previous) => [...previous, aggregate].slice(-18));
    } catch (error) {
      // Preserve the last good counters when a router is temporarily offline.
      logger.error('Failed to refresh client queue monitor', error);
    } finally {
      monitorRequestInFlight.current = false;
    }
  }, [collector]);

  const fetchLocations = useCallback(async (): Promise<void> => {
    try {
      const response = await api.get<{ data: ClientLocation[] }>('/collector/locations', { headers: { 'Cache-Control': 'no-cache' } });
      const next = response.data.data ?? [];
      if (!Array.isArray(next)) return;
      setLocations(next);
      saveOfflineWorkspaceSnapshot('collector-dashboard-locations', next);
      setSelectedLocation((current) => current ? next.find((location) => location.id === current.id) ?? next[0] ?? null : next[0] ?? null);
    } catch (error) {
      logger.error('Failed to fetch collector client locations', error);
    }
  }, []);

  const fetchCollectorClients = useCallback(async (term = ''): Promise<void> => {
    try {
      const response = await api.get<{ data: CollectorClient[]; service_plans: PlanOption[] }>('/collector/clients', { params: { q: term } });
      if (Array.isArray(response.data.data)) {
        setCollectorClients(response.data.data);
        saveOfflineWorkspaceSnapshot('collector-dashboard-clients', response.data.data);
      }
      if (Array.isArray(response.data.service_plans)) setPlanOptions(response.data.service_plans);
    } catch (error) {
      logger.error('Failed to search collector clients', error);
    }
  }, []);

  const fetchMissingMacClients = useCallback(async (): Promise<void> => {
    if (!collector) return;
    try {
      const response = await api.get<{ data: CollectorClient[] }>('/collector/clients', { params: { missing_mac: 1, per_page: 200 }, headers: { 'Cache-Control': 'no-cache' } });
      if (Array.isArray(response.data.data)) {
        setMissingMacClients(response.data.data);
        saveOfflineWorkspaceSnapshot('collector-dashboard-missing-mac', response.data.data);
      }
    } catch (error) {
      logger.error('Failed to load clients missing MAC addresses', error);
    }
  }, [collector]);

  useEffect(() => {
    fetchMetrics();
  }, [collector, fetchMetrics]);

  useEffect(() => {
    if (collector) {
      fetchLocations();
      return;
    }
    fetchClientMonitor();
  }, [collector, fetchClientMonitor, fetchLocations]);

  useLiveDataRefresh(async () => {
    if (collector) {
      // Keep collector cards, map pins, and missing-MAC work synchronized
      // without touching search text, open dialogs, or form state.
      await Promise.all([fetchMetrics(), fetchLocations(), fetchMissingMacClients()]);
      return;
    }
    await Promise.all([fetchMetrics(),fetchClientMonitor()]);
  });

  useEffect(() => { if (collector) void fetchCollectorClients(); }, [collector, fetchCollectorClients]);
  useEffect(() => { if (collector) void fetchMissingMacClients(); }, [collector, fetchMissingMacClients]);
  useEffect(() => { if (collector) setCollectionAttempts(JSON.parse(localStorage.getItem('solarnet_collection_attempts') || '[]')); }, [collector]);
  useEffect(() => {
    if (!collector) return undefined;
    const handleAttemptCardClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const button = target?.closest('button');
      const text = button?.textContent?.trim().toLowerCase() || '';
      if (button && text.startsWith('collection rate')) {
        event.preventDefault();
        event.stopPropagation();
        setShowCollectionRatePopup(true);
        return;
      }
      const attemptNumber = text.startsWith('1st attempt') ? 1 : text.startsWith('2nd attempt') ? 2 : text.startsWith('3rd+ attempts') ? 3 : null;
      if (!button || !attemptNumber) return;
      event.preventDefault();
      event.stopPropagation();
      setAttemptPopupNumber(attemptNumber);
    };
    document.addEventListener('click', handleAttemptCardClick, true);
    return () => document.removeEventListener('click', handleAttemptCardClick, true);
  }, [collector]);

  const customers = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    if (!normalizedQuery) return clientMonitor;
    return clientMonitor.filter((customer) =>
      [customer.full_name, customer.ip_address, customer.queue_name, customer.service_plan?.name]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(normalizedQuery)),
    );
  }, [clientMonitor, query]);

  const usageMonitoring = useMemo(() => {
    const current = clientMonitor.reduce<TrafficSample>((total, customer) => ({
      download: total.download + (customer.traffic.download_bps ?? 0),
      upload: total.upload + (customer.traffic.upload_bps ?? 0),
    }), { download: 0, upload: 0 });
    const currentLeaseCount = clientMonitor.filter((customer) => customer.lease_status.toLowerCase() === 'bound').length;
    const queueCount = clientMonitor.filter((customer) => customer.queue_found).length;

    return {
      ...current,
      currentLeaseCount,
      queueCount,
      noLiveLeaseCount: clientMonitor.length - currentLeaseCount,
    };
  }, [clientMonitor]);

  const collectionRate = Math.min(100, Math.max(0, metrics?.collection_rate ?? 0));
  const overallCollectible = metrics?.overall_collectible
    ?? ((metrics?.collectible ?? 0) + (metrics?.previous_collectible ?? 0));
  const metricDelta = (key: DashboardDeltaKey): number => metricDeltas[key] ?? 0;
  const incentiveClientCount = metrics?.total_subscribers && metrics.total_subscribers > 0
    ? metrics.total_subscribers
    : COLLECTION_INCENTIVE_BASELINE_CLIENTS;
  const collectionIncentive = [...COLLECTION_INCENTIVE_TIERS]
    .reverse()
    .find((tier) => collectionRate >= tier.threshold);
  const collectionIncentiveAmount = collectionIncentive
    ? scaledCollectionIncentive(collectionIncentive.amount, incentiveClientCount)
    : 0;
  const nextCollectionIncentiveTier = COLLECTION_INCENTIVE_TIERS.find((tier) => collectionRate < tier.threshold);
  const locationMatches = useMemo(() => {
    const term = locationQuery.trim().toLowerCase();
    return term ? locations.filter((location) => [location.full_name, location.account_number, location.address].filter(Boolean).some((value) => String(value).toLowerCase().includes(term))) : locations;
  }, [locations, locationQuery]);
  const openNavigation = (location: ClientLocation) => window.open(`https://www.google.com/maps/dir/?api=1&destination=${location.latitude},${location.longitude}`, '_blank', 'noopener,noreferrer');
  const updateCollectorLocation = (client: CollectorClient) => setLocationCaptureTarget(client);
  const captureCollectorLocation = async () => {
    const client = locationCaptureTarget;
    if (!client) return;
    if (!navigator.geolocation) return window.alert('This device does not support GPS location. Use a GPS-enabled phone or browser.');
    setCollectorActionBusy(client.id);
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        try {
          await api.put(`/collector/clients/${client.id}/location`, {
            latitude: Number(position.coords.latitude.toFixed(6)),
            longitude: Number(position.coords.longitude.toFixed(6)),
            accuracy_meters: Math.round(position.coords.accuracy),
          });
          window.alert(`Exact location saved for ${client.full_name}. GPS accuracy: approximately ${Math.round(position.coords.accuracy)} meters.`);
          await Promise.all([fetchCollectorClients(collectorSearch), fetchLocations()]);
          setLocationCaptureTarget(null);
        } catch (error: any) {
          window.alert(error.response?.data?.message || 'Could not update client coordinates.');
        } finally { setCollectorActionBusy(null); }
      },
      (error) => {
        setCollectorActionBusy(null);
        window.alert(error.code === error.PERMISSION_DENIED ? 'Location permission was denied. Allow location access, then try again at the client installation.' : 'Could not get an accurate GPS location. Move outside or enable device location, then try again.');
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    );
  };
  const requestPlanChange = async (client: CollectorClient) => {
    const servicePlanId = selectedPlans[client.id];
    if (!servicePlanId) return window.alert('Choose a requested service plan first.');
    setCollectorActionBusy(client.id);
    try { await api.post(`/collector/clients/${client.id}/plan-change-request`, { service_plan_id: servicePlanId }); window.alert('Plan change request sent for administrator approval.'); }
    catch (error: any) { window.alert(error.response?.data?.message || 'Could not submit the plan change request.'); }
    finally { setCollectorActionBusy(null); }
  };
  const submitMacEvidence = async (client: CollectorClient) => {
    const mac = (macInputs[client.id] || '').trim();
    if (!/^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/.test(mac)) return window.alert('Enter a complete MAC address, for example AA:BB:CC:DD:EE:FF.');
    setCollectorActionBusy(`mac-${client.id}`);
    try {
      await api.post(`/collector/clients/${client.id}/mac-evidence`, { mac_address: mac });
      window.alert(`MAC submitted for ${client.full_name}. An administrator must verify it before the customer record changes.`);
      setMacInputs((current) => ({ ...current, [client.id]: '' }));
      await fetchMissingMacClients();
    } catch (error: any) {
      window.alert(error.response?.data?.message || 'Could not submit the MAC for approval.');
    } finally { setCollectorActionBusy(null); }
  };
  const createEarlyInvoice = async (client: CollectorClient) => {
    if (!window.confirm(`Create an early payment invoice for ${client.full_name}?`)) return;
    setCollectorActionBusy(client.id);
    try { const response = await api.post(`/collector/clients/${client.id}/early-invoice`); window.alert(`${response.data.message} ${response.data.invoice?.invoice_number ?? ''}`); await fetchCollectorClients(collectorSearch); }
    catch (error: any) { window.alert(error.response?.data?.message || 'Could not create the early invoice.'); }
    finally { setCollectorActionBusy(null); }
  };
  const submitNewClientApplication = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    setApplicationBusy(true);
    try {
      const response = await api.post('/customer-portal/signup', newClientApplication);
      const application = response.data?.data;
      window.alert(`New client application submitted.\n\nAccount: ${application?.account_number || 'Pending review'}\nTicket: ${application?.ticket_number || 'Installation application created'}`);
      setNewClientApplication(emptyCollectorApplication);
      setShowNewClientApplication(false);
    } catch (error: any) {
      const errors = error.response?.data?.errors;
      const firstError = errors ? Object.values(errors).flat()[0] : null;
      window.alert(String(firstError || error.response?.data?.message || 'Could not submit the new client application.'));
    } finally { setApplicationBusy(false); }
  };

  return (
    <DashboardLayout headerTitle="Client & billing overview" headerSubtitle="A real-time view of your subscribers, collections, and network readiness.">
      <div className="mx-auto flex max-w-7xl flex-col gap-6 pb-10">
        <section>
          <div className="mb-2 flex items-center justify-between gap-2">
            <div>
            <div className="flex items-center gap-2">
            <div className="h-2 w-2 rounded-full bg-primary" />
            <h2 className="text-sm font-bold uppercase tracking-[0.14em] text-foreground">Client & billing overview</h2>
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">Billing cards: {metrics?.billing_period?.label ?? 'current month'} · Client and service-status cards: all clients</p>
            </div>
            <button type="button" onClick={() => fetchMetrics(true)} disabled={refreshing} className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-70"><RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />Refresh data</button>
          </div>
           {!collector && <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <MetricTile label="All clients" value={metrics?.total_subscribers ?? 0} change={metricDelta('total_subscribers')} Icon={Users} tone="bg-primary" />
            <MetricTile label={`Paid · ${metrics?.billing_period?.label ?? 'This month'}`} value={metrics?.paid_invoices ?? 0} change={metricDelta('paid_invoices')} Icon={CheckCircle2} tone="bg-emerald-500" />
            <MetricTile label={`Unpaid · ${metrics?.billing_period?.label ?? 'This month'}`} value={metrics?.unpaid_invoices ?? 0} change={metricDelta('unpaid_invoices')} Icon={CircleAlert} tone="bg-rose-500" />
            <MetricTile label={`Partial · ${metrics?.billing_period?.label ?? 'This month'}`} value={metrics?.partial_invoices ?? 0} change={metricDelta('partial_invoices')} Icon={CreditCard} tone="bg-amber-500" />
            <MetricTile label="Active" value={metrics?.active_subscribers ?? 0} change={metricDelta('active_subscribers')} Icon={Wifi} tone="bg-cyan-500" />
            <MetricTile label="Suspended" value={metrics?.suspended_subscribers ?? 0} change={metricDelta('suspended_subscribers')} Icon={ShieldCheck} tone="bg-orange-500" />
            <MetricTile label="Disconnected" value={metrics?.expired_subscribers ?? 0} change={metricDelta('expired_subscribers')} Icon={CircleOff} tone="bg-slate-600" />
            <MetricTile label={`Collectible · ${metrics?.billing_period?.label ?? 'This month'}`} value={peso(metrics?.collectible ?? 0)} change={metricDelta('collectible')} changeFormat="peso" Icon={Banknote} tone="bg-violet-600" />
            <MetricTile label="Disconnected collectibles · all months / years" value={peso(metrics?.disconnected_collectible ?? 0)} change={metricDelta('disconnected_collectible')} changeFormat="peso" Icon={CircleOff} tone="bg-slate-700" />
            <MetricTile label="Previous month collectibles · excluding disconnected" value={peso(metrics?.previous_collectible ?? 0)} change={metricDelta('previous_collectible')} changeFormat="peso" Icon={Clock3} tone="bg-indigo-600" />
            <MetricTile label="Overall collectibles · all months / years · excluding disconnected" value={peso(overallCollectible)} change={metricDelta('overall_collectible')} changeFormat="peso" Icon={Banknote} tone="bg-fuchsia-600" />
            <MetricTile label={`Collection rate · ${metrics?.billing_period?.label ?? 'current month'}`} value={`${collectionRate}%`} change={metricDelta('collection_rate')} changeFormat="percent" Icon={Gauge} tone="bg-emerald-600" />
           </div>}
             {collector && <div className="collector-summary-grid col-span-full grid min-w-0 grid-cols-2 gap-1 border-t border-border/60 pt-2 md:grid-cols-4 xl:grid-cols-9">{[
              ['Due today', metrics?.due_today ?? 0, 'bg-blue-600'],
               [`Paid · ${metrics?.billing_period?.label ?? 'This month'}`, metrics?.paid_invoices ?? 0, 'bg-emerald-600'],
              ['Unpaid', metrics?.unpaid_invoices ?? 0, 'bg-rose-600'],
              ['Overdue', metrics?.overdue_invoices ?? 0, 'bg-red-700'],
              ['Suspended', metrics?.suspended_subscribers ?? 0, 'bg-amber-500'],
              ['Disconnected', metrics?.expired_subscribers ?? 0, 'bg-slate-600'],
              ['Total collectibles', peso(metrics?.collectible ?? 0), 'bg-violet-600'],
              ['Total collected', peso(metrics?.total_collected ?? 0), 'bg-cyan-600'],
              ['Collection rate', `${metrics?.collection_rate ?? 0}%`, 'bg-orange-600'],
              ['1st attempt', collectionAttempts.filter((attempt) => Number(attempt.attempt_number || 1) === 1).length, 'bg-amber-600'],
              ['2nd attempt', collectionAttempts.filter((attempt) => Number(attempt.attempt_number) === 2).length, 'bg-orange-600'],
              ['3rd+ attempts', collectionAttempts.filter((attempt) => Number(attempt.attempt_number) >= 3).length, 'bg-red-700'],
             ].map(([label, value, color]) => {
               const name = String(label).toLowerCase();
               const paid = name.startsWith('paid');
               const collectionRate = name === 'collection rate';
               const financePopup = name === 'total collectibles' ? 'collectibles' : name === 'total collected' ? 'collected' : null;
               const linked = !paid && !collectionRate && !financePopup;
               const deltaKey: DashboardDeltaKey | null = name.startsWith('due today') ? 'due_today' : paid ? 'paid_invoices' : name === 'unpaid' ? 'unpaid_invoices' : name === 'overdue' ? 'overdue_invoices' : name === 'suspended' ? 'suspended_subscribers' : name === 'disconnected' ? 'expired_subscribers' : name === 'total collectibles' ? 'collectible' : name === 'total collected' ? 'total_collected' : collectionRate ? 'collection_rate' : null;
               const deltaFormat = name.includes('collectibles') || name === 'total collected' ? 'peso' : collectionRate ? 'percent' : 'count';
               const delta = deltaKey ? metricDelta(deltaKey) : 0;
               const query = name.startsWith('1st attempt') ? '?attempt=1' : name.startsWith('2nd attempt') ? '?attempt=2' : name.startsWith('3rd+ attempts') ? '?attempt=3' : name.startsWith('due today') ? '?due_today=1' : name === 'unpaid' ? '?filter=unpaid' : name === 'overdue' ? '?filter=overdue' : name === 'suspended' ? '?filter=suspended' : name === 'disconnected' ? '?filter=disconnected' : '';
               return <button type="button" key={String(label)} disabled={!linked && !collectionRate && !financePopup} onClick={() => collectionRate ? setShowCollectionRatePopup(true) : financePopup ? void openCollectionFinancePopup(financePopup) : linked && navigate(`/remittances${query}`)} className={`collector-summary-card min-w-0 rounded-lg p-1 text-left text-white shadow-sm transition sm:p-1.5 ${linked || collectionRate || financePopup ? 'hover:-translate-y-0.5 hover:shadow-md' : 'cursor-default'} ${color}`}><span className="block truncate text-[7px] font-semibold uppercase tracking-wide text-white/80 sm:text-[9px]">{label}</span><strong className="mt-0.5 block truncate text-xs sm:text-base">{value}</strong><span className={`mt-0.5 block truncate text-[7px] font-semibold tabular-nums sm:text-[9px] ${delta > 0 ? 'text-emerald-100' : delta < 0 ? 'text-rose-100' : 'text-white/70'}`}>{formatDashboardDelta(delta, deltaFormat)} since last sync</span><span className="collector-summary-hint mt-0.5 block truncate text-[7px] text-white/70 sm:text-[9px]">{collectionRate ? 'View incentive tiers' : financePopup ? 'View client list' : linked ? 'Open collection desk' : 'Overall paid this month'}</span></button>;
             })}</div>}
         </section>

        {!collector && <section className="grid gap-2 lg:grid-cols-2">
          <div className="rounded-md border border-border/70 bg-card p-2.5 shadow-sm">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Collection</p>
                <h2 className="mt-0.5 text-sm font-semibold text-foreground">Revenue pulse</h2>
              </div>
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"><CircleDollarSign className="h-4 w-4" /></div>
            </div>
            <div className="mt-2 grid grid-cols-3 gap-2">
              <div><p className="text-[9px] text-muted-foreground">Today</p><p className="mt-0.5 text-xs font-semibold tabular-nums">{peso(metrics?.today_revenue ?? 0)}</p></div>
              <div><p className="text-[9px] text-muted-foreground">This month</p><p className="mt-0.5 text-xs font-semibold tabular-nums">{peso(metrics?.monthly_revenue ?? 0)}</p></div>
              <div><p className="text-[9px] text-muted-foreground">Overdue</p><p className="mt-0.5 text-xs font-semibold tabular-nums text-rose-600 dark:text-rose-400">{metrics?.overdue_invoices ?? 0}</p></div>
            </div>
            <div className="mt-2">
              <div className="mb-1 flex items-center justify-between text-xs"><span className="text-muted-foreground">Overall collection rate</span><span className="font-bold tabular-nums">{collectionRate}%</span></div>
              {collector && <p className="mt-2 text-[10px] text-muted-foreground">Individual collection rate contribution for the whole month: <strong className="text-foreground">{metrics?.collector_contribution_percentage ?? 0}%</strong></p>}
              <div className="h-2 overflow-hidden rounded-full bg-secondary"><div className="h-full rounded-full bg-gradient-to-r from-cyan-500 to-emerald-500 transition-all duration-700" style={{ width: `${collectionRate}%` }} /></div>
            </div>
          </div>

          <div className="rounded-md border border-border/70 bg-card p-2.5 shadow-sm">
            <div className="flex items-start justify-between gap-4">
              <div><p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Billing summary</p><h2 className="mt-0.5 text-sm font-semibold text-foreground">Account position</h2></div>
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary"><Gauge className="h-4 w-4" /></div>
            </div>
            <div className="mt-1.5 divide-y divide-border/70">
              {[
                ['Total billed', peso(metrics?.total_billed ?? 0)],
                ['Paid', peso(metrics?.total_paid ?? 0)],
                ['Partial', peso(metrics?.partial_paid ?? 0)],
                ['Outstanding', peso(metrics?.collectible ?? 0)],
              ].map(([label, value]) => <div key={label} className="flex items-center justify-between py-1 text-[11px]"><span className="text-muted-foreground">{label}</span><span className="font-semibold tabular-nums text-foreground">{value}</span></div>)}
            </div>
          </div>
        </section>}

        {collector && <section className="overflow-hidden rounded-2xl border border-amber-200 bg-amber-50/70 shadow-sm dark:border-amber-900/60 dark:bg-amber-950/20">
          <div className="flex flex-col gap-3 border-b border-amber-200/70 p-4 sm:flex-row sm:items-end sm:justify-between dark:border-amber-900/60"><div><p className="text-xs font-semibold uppercase tracking-[0.12em] text-amber-700 dark:text-amber-300">MAC verification workspace</p><h2 className="mt-1 text-lg font-semibold text-amber-950 dark:text-amber-100">Clients with missing MAC addresses</h2><p className="mt-1 text-sm text-amber-800 dark:text-amber-200">Enter the client ONU/router MAC. Submissions create an approval request; the customer record changes only after administrator verification.</p></div><span className="rounded-full bg-amber-200 px-2.5 py-1 text-xs font-bold text-amber-900 dark:bg-amber-900/60 dark:text-amber-100">{missingMacClients.length} awaiting MAC</span></div>
          <div className="overflow-x-auto"><table className="w-full min-w-[960px] text-left text-sm"><thead className="bg-amber-100/60 text-[10px] font-semibold uppercase tracking-[0.1em] text-amber-900/70 dark:bg-amber-950/30 dark:text-amber-200/80"><tr><th className="px-4 py-3">Client</th><th className="px-4 py-3">Address</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Current plan</th><th className="px-4 py-3">Collector actions</th></tr></thead><tbody className="divide-y divide-amber-200/70 dark:divide-amber-900/60">{missingMacClients.map((client) => <tr key={client.id}><td className="px-4 py-3"><p className="font-semibold text-foreground">{client.full_name}</p><p className="text-xs text-muted-foreground">{client.account_number || 'No account number'}</p>{client.mac_evidence?.status === 'returned_for_correction' && <p className="mt-1 max-w-xs text-[11px] font-semibold text-rose-700 dark:text-rose-300">Returned: {client.mac_evidence.review_notes || 'Ask the Super Administrator for the router WAN MAC address or current WAN IP address, then resubmit.'}</p>}</td><td className="px-4 py-3 text-xs text-muted-foreground">{client.address || 'Not recorded'}</td><td className="px-4 py-3"><span className="inline-flex rounded-full bg-muted px-2 py-1 text-xs font-semibold capitalize text-foreground">{client.status}</span></td><td className="px-4 py-3 text-xs"><p className="font-medium text-foreground">{client.service_plan?.name || 'No plan'}</p><p className="text-muted-foreground">{client.service_plan ? `${client.service_plan.download_speed}/${client.service_plan.upload_speed} Mbps - ${peso(client.service_plan.price)}` : '-'}</p></td><td className="px-4 py-3"><div className="flex min-w-[290px] gap-2"><input value={macInputs[client.id] || ''} onChange={(event) => setMacInputs((current) => ({ ...current, [client.id]: event.target.value }))} placeholder="AA:BB:CC:DD:EE:FF" className="min-w-0 flex-1 rounded-lg border border-input bg-background px-3 py-2 text-xs" /><button type="button" disabled={collectorActionBusy === `mac-${client.id}`} onClick={() => void submitMacEvidence(client)} className="rounded-lg bg-amber-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-60">{collectorActionBusy === `mac-${client.id}` ? 'Sending...' : 'Submit'}</button></div></td></tr>)}{missingMacClients.length === 0 && <tr><td colSpan={5} className="px-5 py-10 text-center text-sm text-muted-foreground">No clients are currently missing a MAC address.</td></tr>}</tbody></table></div>
        </section>}
        {collector && <section className="overflow-hidden rounded-2xl border border-border/70 bg-card shadow-sm">
          <div className="flex flex-col gap-3 border-b border-border/70 p-4 md:flex-row md:items-center md:justify-between">
            <div><p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">Collection workspace</p><h2 className="mt-1 text-lg font-semibold text-foreground">Search client & status</h2><p className="mt-1 text-sm text-muted-foreground">View accounts or submit a new installation application. Customer activation remains administrator-only.</p></div>
            <div className="flex w-full flex-col gap-2 md:w-auto md:flex-row"><button type="button" onClick={() => setShowNewClientApplication(true)} className="inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-emerald-600 px-3 text-xs font-bold text-white hover:bg-emerald-700"><UserPlus className="h-4 w-4"/>New Client Application</button><form onSubmit={(event) => { event.preventDefault(); void fetchCollectorClients(collectorSearch); }} className="relative w-full md:w-80"><Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" /><input value={collectorSearch} onChange={(event) => setCollectorSearch(event.target.value)} placeholder="Client name, account, address" className="h-9 w-full rounded-lg border border-input bg-background pl-8 pr-16 text-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary/15" /><button className="absolute right-1 top-1 rounded-md bg-primary px-2 py-1 text-xs font-semibold text-primary-foreground">Find</button></form></div>
          </div>
          <div className="overflow-x-auto"><table className="w-full min-w-[960px] text-left text-sm"><thead className="bg-muted/45 text-[10px] font-semibold uppercase tracking-[0.1em] text-muted-foreground"><tr><th className="px-4 py-3">Client</th><th className="px-4 py-3">Address</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Current plan</th><th className="px-4 py-3">Collector actions</th></tr></thead><tbody className="divide-y divide-border/70">{collectorClients.map((client) => <tr key={client.id}><td className="px-4 py-3"><p className="font-semibold text-foreground">{client.full_name}</p><p className="text-xs text-muted-foreground">{client.account_number} · {client.contact_number || 'No contact'}</p></td><td className="px-4 py-3 text-xs text-muted-foreground">{client.address || 'Not recorded'}<button type="button" disabled={collectorActionBusy === client.id} onClick={() => void updateCollectorLocation(client)} className="mt-1 block text-primary hover:underline">{client.gps_coordinates ? 'Capture exact location' : 'Capture current location'}</button></td><td className="px-4 py-3"><span className="inline-flex rounded-full bg-muted px-2 py-1 text-xs font-semibold capitalize text-foreground">{client.status}</span><p className="mt-1 text-[10px] text-muted-foreground">View only</p></td><td className="px-4 py-3 text-xs"><p className="font-medium text-foreground">{client.service_plan?.name || 'No plan'}</p><p className="text-muted-foreground">{client.service_plan ? `${client.service_plan.download_speed}/${client.service_plan.upload_speed} Mbps · ${peso(client.service_plan.price)}` : '—'}</p></td><td className="px-4 py-3"><div className="flex min-w-[250px] flex-wrap gap-2"><button type="button" disabled={collectorActionBusy === client.id} onClick={() => void createEarlyInvoice(client)} className="rounded-lg bg-primary px-2.5 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-60">Create early invoice</button><select value={selectedPlans[client.id] || ''} onChange={(event) => setSelectedPlans((current) => ({ ...current, [client.id]: event.target.value }))} className="rounded-lg border border-input bg-background px-2 py-1.5 text-xs"><option value="">Request plan…</option>{planOptions.filter((plan) => plan.id !== client.service_plan?.id && !/company\s*owned/i.test(plan.name)).map((plan) => <option value={plan.id} key={plan.id}>{plan.name} · {peso(plan.price)}</option>)}</select><button type="button" disabled={collectorActionBusy === client.id} onClick={() => void requestPlanChange(client)} className="rounded-lg border border-primary/30 px-2.5 py-1.5 text-xs font-semibold text-primary disabled:opacity-60">Send request</button></div></td></tr>)}{collectorClients.length === 0 && <tr><td colSpan={5} className="px-5 py-10 text-center text-sm text-muted-foreground">No matching clients found.</td></tr>}</tbody></table></div>
        </section>}

        {!collector && <section className="order-last rounded-2xl border border-border/70 bg-card p-5 shadow-sm">
          <div className="flex items-center justify-between gap-4">
            <div><p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">Operations log</p><h2 className="mt-1 text-xl font-semibold text-foreground">Billing updates & warnings</h2></div>
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary"><Activity className="h-5 w-5" /></div>
          </div>
          <div className="mt-5 grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {(metrics?.automation_activity ?? []).length === 0 && !loading && <p className="text-sm text-muted-foreground">No billing automation logs yet. Scheduled runs and manual actions will appear here.</p>}
            {(metrics?.automation_activity ?? []).map((activity) => {
              const hasWarning = activity.status !== 'success' || Boolean(activity.summary?.errors) || Boolean(activity.summary?.error);
              const detail = activity.status === 'error' ? String(activity.summary?.error ?? 'The job needs attention') : activity.status === 'partial' ? 'Completed with warnings' : 'Completed successfully';
              return <div key={activity.id} className="rounded-xl border border-border/70 bg-muted/25 p-4"><div className="flex items-start gap-3"><div className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${hasWarning ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400' : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'}`}>{hasWarning ? <CircleAlert className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}</div><div className="min-w-0"><p className="font-semibold text-foreground">{activityLabel(activity.job)}</p><p className="mt-1 text-sm text-muted-foreground">{detail}</p><p className="mt-2 text-xs text-muted-foreground">{activity.finished_at ? new Date(activity.finished_at).toLocaleString() : 'In progress'}</p></div></div></div>;
            })}
          </div>
        </section>}

        {!collector && <section className="overflow-hidden rounded-xl border border-border/70 bg-gradient-to-br from-sky-500/[0.05] via-card to-rose-500/[0.04] p-3 shadow-sm">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex items-center gap-1.5"><Gauge className="h-3.5 w-3.5 text-primary" /><h2 className="text-sm font-semibold text-foreground">Usage monitoring</h2></div>
              <p className="mt-1 text-[10px] text-muted-foreground">Live aggregate of current Simple Queue samples. Blue is download; red is upload.</p>
            </div>
            <p className="text-[10px] font-medium tabular-nums text-muted-foreground">{clientMonitor.length} registered clients loaded</p>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_220px]">
            <UsageSpeedGauge label="Download" rate={usageMonitoring.download} history={networkTrafficHistory.map((sample) => sample.download)} color="#0ea5e9" tint="bg-sky-500/10 text-sky-600 dark:text-sky-300" />
            <UsageSpeedGauge label="Upload" rate={usageMonitoring.upload} history={networkTrafficHistory.map((sample) => sample.upload)} color="#ef4444" tint="bg-red-500/10 text-red-600 dark:text-red-300" />
            <article className="rounded-xl border border-border/70 bg-card p-3 shadow-sm sm:col-span-2 xl:col-span-1">
              <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Monitor coverage</p>
              <div className="mt-2 grid grid-cols-3 gap-2 text-center">
                <div><p className="text-lg font-bold tabular-nums text-foreground">{clientMonitor.length}</p><p className="text-[9px] text-muted-foreground">Registered</p></div>
                <div><p className="text-lg font-bold tabular-nums text-emerald-600 dark:text-emerald-400">{usageMonitoring.queueCount}</p><p className="text-[9px] text-muted-foreground">Live queues</p></div>
                <div><p className="text-lg font-bold tabular-nums text-amber-600 dark:text-amber-400">{usageMonitoring.noLiveLeaseCount}</p><p className="text-[9px] text-muted-foreground">No lease</p></div>
              </div>
              <p className="mt-2 border-t border-border/70 pt-2 text-[10px] text-muted-foreground">All registered customers stay visible, including those without a current lease or traffic sample.</p>
            </article>
          </div>
        </section>}

        {!collector && <section className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-sm">
          <div className="flex flex-col gap-2 border-b border-border/70 p-3 md:flex-row md:items-center md:justify-between">
            <div>
              <div className="flex items-center gap-1.5"><Radio className="h-3.5 w-3.5 text-primary" /><h2 className="text-sm font-semibold text-foreground">Live queue & lease monitor</h2></div>
              <p className="mt-1 text-[10px] text-muted-foreground">Showing {customers.length} of {clientMonitor.length} registered clients. Traffic appears when a client has a current DHCP lease and Simple Queue.</p>
            </div>
            <label className="relative block md:w-60"><Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search clients" className="h-8 w-full rounded-lg border border-input bg-background pl-8 pr-2 text-xs outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/15" /></label>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="bg-muted/45 text-[9px] font-semibold uppercase tracking-[0.1em] text-muted-foreground"><tr><th className="px-3 py-2">Client</th><th className="px-3 py-2">Lease</th><th className="px-3 py-2">Queue</th><th className="px-3 py-2">Plan</th><th className="px-3 py-2">Traffic</th><th className="px-3 py-2">Status</th></tr></thead>
              <tbody className="divide-y divide-border/70">
                {loading ? <tr><td colSpan={6} className="px-5 py-12 text-center text-muted-foreground">Loading client monitor…</td></tr> : customers.length === 0 ? <tr><td colSpan={6} className="px-5 py-12 text-center text-muted-foreground">No registered clients match this search.</td></tr> : customers.map((customer) => {
                  const theme = statusTheme(customer.customer_status);
                  const StatusIcon = theme.Icon;
                  return <tr key={customer.customer_id} className="transition-colors hover:bg-muted/35"><td className="px-3 py-2 text-xs font-medium text-foreground">{customer.full_name}</td><td className="px-3 py-2 text-xs text-muted-foreground"><p>{customer.ip_address || '—'}</p><p className="mt-0.5 text-[10px] capitalize">{customer.lease_status}</p></td><td className="px-3 py-2 text-muted-foreground"><p className="font-mono text-[10px]">{customer.queue_name}</p><p className={`mt-0.5 text-[10px] ${customer.queue_found ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>{customer.queue_found ? 'Queue found' : 'No live queue'}</p></td><td className="px-3 py-2 text-[10px] text-muted-foreground">{customer.service_plan ? `${customer.service_plan.name} · ${customer.service_plan.download_speed}/${customer.service_plan.upload_speed} Mbps` : 'No plan'}</td><td className="px-3 py-2 text-muted-foreground"><QueueTraffic customer={customer} history={trafficHistory[customer.customer_id] ?? []} /></td><td className="px-3 py-2"><span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${theme.className}`}><StatusIcon className="h-3 w-3" />{theme.label}</span></td></tr>;
                })}
              </tbody>
            </table>
          </div>
        </section>}

        {collector && <section className="overflow-hidden rounded-2xl border border-border/70 bg-card shadow-sm">
          <div className="flex flex-col gap-3 border-b border-border/70 p-4 md:flex-row md:items-center md:justify-between">
            <div><div className="flex items-center gap-2"><MapPin className="h-4 w-4 text-primary" /><h2 className="font-semibold text-foreground">Client location map</h2></div><p className="mt-1 text-sm text-muted-foreground">Search a client, select their pin, then open Google Maps for directions.</p></div>
            <label className="relative block md:w-72"><Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" /><input value={locationQuery} onChange={(event) => setLocationQuery(event.target.value)} placeholder="Search client name or account" className="h-9 w-full rounded-lg border border-input bg-background pl-8 pr-2 text-xs outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/15" /></label>
          </div>
          <div className="grid lg:grid-cols-[minmax(0,1.6fr)_minmax(240px,0.9fr)]">
            <div className="min-h-[360px] bg-muted/30">
              {selectedLocation ? <iframe title={`Google map for ${selectedLocation.full_name}`} className="h-[360px] w-full border-0" src={`https://www.google.com/maps?q=${selectedLocation.latitude},${selectedLocation.longitude}&z=16&output=embed`} /> : <div className="flex h-[360px] items-center justify-center p-6 text-center text-sm text-muted-foreground">No customer coordinates are available yet. Add coordinates in the customer profile to place a client on this map.</div>}
            </div>
            <div className="max-h-[360px] overflow-y-auto border-t border-border/70 lg:border-l lg:border-t-0">
              {locationMatches.length ? locationMatches.map((location) => <button type="button" key={location.id} onClick={() => setSelectedLocation(location)} className={`flex w-full items-start gap-3 border-b border-border/70 p-3 text-left transition hover:bg-muted/60 ${selectedLocation?.id === location.id ? 'bg-primary/5' : ''}`}><span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary"><MapPin className="h-4 w-4" /></span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-foreground">{location.full_name}</span><span className="block truncate text-xs text-muted-foreground">{location.account_number} · {location.address || 'Address not recorded'}</span></span><span onClick={(event) => { event.stopPropagation(); openNavigation(location); }} className="rounded-md p-1.5 text-primary hover:bg-primary/10" role="link" aria-label={`Navigate to ${location.full_name}`}><Navigation className="h-4 w-4" /></span></button>) : <p className="p-6 text-center text-sm text-muted-foreground">No client location matches this search.</p>}
            </div>
          </div>
          {selectedLocation && <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/70 p-3 text-sm"><span className="text-muted-foreground">Selected: <b className="text-foreground">{selectedLocation.full_name}</b> · {selectedLocation.latitude.toFixed(6)}, {selectedLocation.longitude.toFixed(6)}</span><button type="button" onClick={() => openNavigation(selectedLocation)} className="inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground"><Navigation className="h-3.5 w-3.5" />Open Google Maps</button></div>}
        </section>}

        {collector && attemptPopupNumber && <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
          <section className="max-h-[80vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-amber-200 bg-card p-5 shadow-2xl dark:border-amber-900/60">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.12em] text-amber-600 dark:text-amber-400">Collection follow-up</p>
                <h2 className="mt-1 text-lg font-bold text-foreground">{attemptPopupNumber === 1 ? '1st attempt' : attemptPopupNumber === 2 ? '2nd attempt' : '3rd+ attempts'}</h2>
                <p className="mt-1 text-sm text-muted-foreground">Clients recorded during this collection attempt.</p>
              </div>
              <button type="button" onClick={() => setAttemptPopupNumber(null)} aria-label="Close attempt list" className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"><X className="h-5 w-5" /></button>
            </div>
            <div className="mt-4 space-y-2">
              {collectionAttempts.filter((attempt) => attemptPopupNumber === 3 ? Number(attempt.attempt_number) >= 3 : Number(attempt.attempt_number || 1) === attemptPopupNumber).map((attempt) => (
                <div key={attempt.id} className="rounded-xl border border-border/70 bg-muted/30 p-3">
                  <p className="font-semibold text-foreground">{attempt.customer?.full_name || attempt.customer_name || 'Client'}</p>
                  <p className="text-xs text-muted-foreground">{attempt.customer?.account_number || attempt.account_number || ''}{attempt.invoice_number ? ` · ${attempt.invoice_number}` : ''}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{attempt.reason === 'not_around' ? 'Client not around' : attempt.reason === 'no_money' ? 'No money available' : attempt.reason === 'refuse_to_pay' ? 'Refused to pay' : titleCase(String(attempt.reason || 'Collection attempt'))}</p>
                  {attempt.next_visit && <p className="mt-1 text-xs text-muted-foreground">Next visit: {attempt.next_visit}</p>}
                </div>
              ))}
              {!collectionAttempts.some((attempt) => attemptPopupNumber === 3 ? Number(attempt.attempt_number) >= 3 : Number(attempt.attempt_number || 1) === attemptPopupNumber) && <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">No clients recorded for this attempt yet.</p>}
            </div>
          </section>
        </div>}
        {collector && collectionFinancePopup && <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
          <section className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-violet-200 bg-card p-5 shadow-2xl dark:border-violet-900/60">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.12em] text-violet-600 dark:text-violet-400">Collection details</p>
                <h2 className="mt-1 text-lg font-bold text-foreground">{collectionFinancePopup === 'collectibles' ? 'Clients with collectibles' : 'Clients collected this month'}</h2>
                <p className="mt-1 text-sm text-muted-foreground">{collectionFinancePopup === 'collectibles' ? 'Unpaid invoices due today or earlier, with the balance still to collect.' : 'Payments recorded by you during the current billing month.'}</p>
              </div>
              <button type="button" onClick={() => setCollectionFinancePopup(null)} aria-label="Close collection details" className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"><X className="h-5 w-5" /></button>
            </div>
            {collectionFinanceLoading ? <div className="mt-5 rounded-xl bg-muted p-5 text-center text-sm text-muted-foreground">Loading client list…</div> : collectionFinancePopup === 'collectibles' ? <div className="mt-4 space-y-2">
              {collectorCollectibleClients.map((client) => <div key={`${client.customer_id}-${client.invoice_number}`} className="rounded-xl border border-border/70 bg-muted/30 p-3"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="font-semibold text-foreground">{client.full_name || 'Client record unavailable'}</p><p className="text-xs text-muted-foreground">{client.account_number || 'No account number'}{client.address ? ` · ${client.address}` : ''}</p></div><p className="text-right text-lg font-bold tabular-nums text-violet-700 dark:text-violet-300">{peso(client.balance)}</p></div><p className="mt-1 text-xs text-muted-foreground">{client.invoice_number} · Due {client.due_date || 'date unavailable'} · {client.customer_status === 'expired' ? 'Disconnected' : client.customer_status === 'suspended' ? 'Suspended' : 'Active'}</p></div>)}
              {!collectorCollectibleClients.length && <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">No collectible client invoices were found.</p>}
            </div> : <div className="mt-4 space-y-2">
              {collectorCollectedClients.map((client) => <div key={client.payment_number} className="rounded-xl border border-border/70 bg-muted/30 p-3"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="font-semibold text-foreground">{client.full_name || 'Client record unavailable'}</p><p className="text-xs text-muted-foreground">{client.account_number || 'No account number'}{client.invoice_number ? ` · ${client.invoice_number}` : ''}</p></div><p className="text-right text-lg font-bold tabular-nums text-cyan-700 dark:text-cyan-300">{peso(client.amount)}</p></div><p className="mt-1 text-xs text-muted-foreground">{client.payment_number} · {client.payment_date || 'date unavailable'} · {String(client.payment_method || '').replace('_', ' ')}</p></div>)}
              {!collectorCollectedClients.length && <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">No collected client payments were found for this month.</p>}
            </div>}
          </section>
        </div>}
        {collector && showCollectionRatePopup && <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
          <section className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-orange-200 bg-card p-5 shadow-2xl dark:border-orange-900/60">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.12em] text-orange-600 dark:text-orange-400">Monthly collection incentive</p>
                <h2 className="mt-1 text-lg font-bold text-foreground">Collection rate</h2>
                <p className="mt-1 text-sm text-muted-foreground">The current monthly rate maps to the incentive schedule below for salary review. Amounts scale with the current client count.</p>
              </div>
              <button type="button" onClick={() => setShowCollectionRatePopup(false)} aria-label="Close collection incentive" className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"><X className="h-5 w-5" /></button>
            </div>
            <div className="mt-4 rounded-xl bg-orange-500/10 p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-orange-700 dark:text-orange-300">Current monthly rate</p>
              <div className="mt-1 flex items-end justify-between gap-3"><strong className="text-3xl font-bold tabular-nums text-foreground">{collectionRate.toFixed(1)}%</strong><span className="text-right text-sm font-semibold text-orange-700 dark:text-orange-300">{collectionIncentive ? `${peso(collectionIncentiveAmount)} eligible` : 'No incentive yet'}</span></div>
              {nextCollectionIncentiveTier && <p className="mt-2 text-xs text-muted-foreground">Next tier: {nextCollectionIncentiveTier.threshold}% earns {peso(scaledCollectionIncentive(nextCollectionIncentiveTier.amount, incentiveClientCount))}.</p>}
              {!nextCollectionIncentiveTier && <p className="mt-2 text-xs text-muted-foreground">Maximum incentive tier reached for this month.</p>}
              <p className="mt-2 text-xs text-muted-foreground">Scaled for {incentiveClientCount.toLocaleString('en-PH')} clients; baseline is {COLLECTION_INCENTIVE_BASELINE_CLIENTS} clients.</p>
            </div>
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              {COLLECTION_INCENTIVE_TIERS.map((tier) => {
                const reached = collectionRate >= tier.threshold;
                return <div key={tier.threshold} className={`rounded-xl border p-3 ${reached ? 'border-emerald-300 bg-emerald-500/10 dark:border-emerald-800' : 'border-border/70 bg-muted/30'}`}><div className="flex items-center justify-between gap-3"><span className="font-semibold text-foreground">{tier.threshold}% collection rate</span><span className={`text-xs font-bold ${reached ? 'text-emerald-700 dark:text-emerald-300' : 'text-muted-foreground'}`}>{reached ? 'Reached' : 'Pending'}</span></div><p className="mt-1 text-lg font-bold tabular-nums text-foreground">{peso(scaledCollectionIncentive(tier.amount, incentiveClientCount))} <span className="text-xs font-normal text-muted-foreground">salary incentive</span></p></div>;
              })}
            </div>
            <p className="mt-4 rounded-xl border border-border/70 bg-muted/30 p-3 text-xs leading-5 text-muted-foreground">This popup is read-only. It shows the tier selected from the current month’s collection figures; posting the incentive to payroll requires payroll preparation and release.</p>
          </section>
        </div>}
        {locationCaptureTarget && <div className="fixed inset-0 z-50 flex items-end bg-slate-950/55 p-4 backdrop-blur-sm sm:items-center sm:justify-center">
          <section className="w-full max-w-md overflow-hidden rounded-3xl border border-white/15 bg-card shadow-2xl">
            <div className="relative overflow-hidden bg-gradient-to-br from-primary via-cyan-600 to-blue-700 p-6 text-primary-foreground">
              <div className="absolute -right-10 -top-10 h-36 w-36 rounded-full bg-white/10 blur-2xl" />
              <div className="relative flex items-start gap-4"><div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white/15 ring-1 ring-white/25"><MapPin className="h-6 w-6" /></div><div><p className="text-xs font-semibold uppercase tracking-[0.14em] text-white/75">Exact installation point</p><h2 className="mt-1 text-xl font-bold">Capture client location</h2><p className="mt-2 text-sm leading-5 text-white/85">Use your current device GPS only while standing at the installation address.</p></div></div>
            </div>
            <div className="space-y-4 p-6"><div className="rounded-2xl border border-border bg-muted/40 p-4"><p className="font-semibold text-foreground">{locationCaptureTarget.full_name}</p><p className="mt-1 text-sm text-muted-foreground">{locationCaptureTarget.account_number} · {locationCaptureTarget.address || 'Address not recorded'}</p></div><div className="flex gap-3 rounded-xl bg-emerald-500/10 p-3 text-sm text-emerald-800 dark:text-emerald-200"><ShieldCheck className="mt-0.5 h-5 w-5 shrink-0" /><p>SolarNet saves one GPS coordinate and its accuracy for this client. It does not track the collector continuously.</p></div><p className="text-sm leading-6 text-muted-foreground">Confirm only after you have arrived at the client’s exact location. Your browser will ask for location permission if it has not been granted.</p><div className="flex gap-3 pt-1"><button type="button" disabled={collectorActionBusy === locationCaptureTarget.id} onClick={() => setLocationCaptureTarget(null)} className="flex-1 rounded-xl border border-border px-4 py-3 text-sm font-semibold text-foreground hover:bg-muted disabled:opacity-50">Cancel</button><button type="button" disabled={collectorActionBusy === locationCaptureTarget.id} onClick={() => void captureCollectorLocation()} className="flex-1 rounded-xl bg-primary px-4 py-3 text-sm font-bold text-primary-foreground shadow-lg shadow-primary/25 disabled:opacity-60">{collectorActionBusy === locationCaptureTarget.id ? 'Getting GPS…' : 'Proceed & capture'}</button></div></div>
          </section>
        </div>}
        {collector && showNewClientApplication && <div className="fixed inset-0 z-50 flex items-end bg-slate-950/60 p-3 backdrop-blur-sm sm:items-center sm:justify-center"><section className="max-h-[94dvh] w-full max-w-2xl overflow-y-auto rounded-3xl border border-border bg-card shadow-2xl"><div className="flex items-start justify-between border-b border-border p-5"><div><p className="text-xs font-bold uppercase tracking-[.14em] text-emerald-600">Installation application</p><h2 className="mt-1 text-xl font-bold text-foreground">Register a prospective client</h2><p className="mt-1 text-sm text-muted-foreground">This creates a pending application and technician ticket. It does not activate service.</p></div><button type="button" onClick={() => setShowNewClientApplication(false)} aria-label="Close"><X className="h-5 w-5"/></button></div><form onSubmit={submitNewClientApplication} className="space-y-4 p-5"><div className="grid gap-4 sm:grid-cols-2"><label className="text-sm font-medium text-foreground">Full name *<input required value={newClientApplication.full_name} onChange={e=>setNewClientApplication({...newClientApplication,full_name:e.target.value})} className="mt-1 w-full rounded-xl border border-input bg-background px-3 py-2.5"/></label><label className="text-sm font-medium text-foreground">Phone number *<input required value={newClientApplication.contact_number} onChange={e=>setNewClientApplication({...newClientApplication,contact_number:e.target.value})} placeholder="09XXXXXXXXX" className="mt-1 w-full rounded-xl border border-input bg-background px-3 py-2.5"/></label><label className="text-sm font-medium text-foreground">Email address *<input required type="email" value={newClientApplication.email} onChange={e=>setNewClientApplication({...newClientApplication,email:e.target.value})} className="mt-1 w-full rounded-xl border border-input bg-background px-3 py-2.5"/></label><label className="text-sm font-medium text-foreground">Preferred plan *<select required value={newClientApplication.service_plan_id} onChange={e=>setNewClientApplication({...newClientApplication,service_plan_id:e.target.value})} className="mt-1 w-full rounded-xl border border-input bg-background px-3 py-2.5"><option value="">Select plan</option>{planOptions.filter(p=>!/company\s*owned/i.test(p.name)).map(p=><option key={p.id} value={p.id}>{p.name} · {peso(p.price)}/month</option>)}</select></label></div><label className="block text-sm font-medium text-foreground">Installation address *<textarea required rows={3} value={newClientApplication.address} onChange={e=>setNewClientApplication({...newClientApplication,address:e.target.value})} className="mt-1 w-full rounded-xl border border-input bg-background px-3 py-2.5"/></label><label className="block text-sm font-medium text-foreground">Landmark or notes<textarea rows={3} value={newClientApplication.notes} onChange={e=>setNewClientApplication({...newClientApplication,notes:e.target.value})} className="mt-1 w-full rounded-xl border border-input bg-background px-3 py-2.5"/></label><div className="rounded-xl bg-muted p-3 text-xs leading-5 text-muted-foreground">SolarNet checks duplicate names, email addresses, and phone numbers through the existing application workflow. Final approval and MikroTik binding remain with authorized staff.</div><div className="flex gap-3"><button type="button" disabled={applicationBusy} onClick={()=>setShowNewClientApplication(false)} className="flex-1 rounded-xl border border-border px-4 py-3 text-sm font-semibold">Cancel</button><button disabled={applicationBusy} className="flex-1 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-bold text-white disabled:opacity-60">{applicationBusy?'Submitting…':'Submit Application'}</button></div></form></section></div>}
      </div>
    </DashboardLayout>
  );
};

const NewDashboardPage: React.FC = () => {
  const { user } = useAuth();
  const technicianRoles = ['technician', 'tenant_technician', 'tenant_collector_technician'];
  const technician = technicianRoles.some((roleName) => user?.role === roleName || user?.roles?.some((role) => typeof role === 'string' ? role === roleName : role.name === roleName));
  return technician ? <TechnicianDashboardPage /> : <NewDashboardPageContent />;
};

export default NewDashboardPage;
