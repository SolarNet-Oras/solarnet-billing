import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Activity, ArrowRight, Bell, CheckCircle, ClipboardList, FilePlus2, MapPin, Navigation, Search, UserPlus } from 'lucide-react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { useAuth } from '@/hooks/useAuth';
import api from '@/services/api';
import { useLiveDataRefresh } from '@/hooks/useLiveDataRefresh';
import { loadOfflineWorkspaceSnapshot, saveOfflineWorkspaceSnapshot } from '@/lib/offlineSupport';

type Client = {
  id: string;
  account_number: string;
  full_name: string;
  address?: string;
  notes?: string | null;
  status: string;
  gps_coordinates: { latitude: number; longitude: number };
};

type TicketHistory = {
  id: string;
  action: string;
  previous_status?: string | null;
  new_status?: string | null;
  notes?: string | null;
  created_at: string;
  user?: { name: string } | null;
};

type Ticket = {
  id: string;
  ticket_number: string;
  subject: string;
  description: string;
  status: string;
  workflow_status: string;
  ticket_type: 'repair' | 'installation' | 'other';
  category: string;
  priority: string;
  assigned_to?: string | null;
  assigned_technician?: { id: string; name: string; profile_photo_url?: string | null } | null;
  referral?: {
    prospect_name: string;
    phone: string;
    email?: string | null;
    address: string;
    status: string;
    referrer?: { full_name: string; account_number: string } | null;
  } | null;
  customer?: Client;
  client_notes?: string | null;
  installation_mac?: string | null;
  installation_notes?: string | null;
  return_reason?: string | null;
  resolution_notes?: string | null;
  repair_details?: Record<string, string> | null;
  created_at: string;
  updated_at: string;
  histories?: TicketHistory[];
  seen_by_current_user?: boolean;
  seen_by?: Array<{ id: string; name: string; profile_photo_url?: string | null; seen_at?: string | null }>;
};

type Monitor = {
  customer_id: string;
  full_name: string;
  customer_status: string;
  ip_address: string | null;
  lease_status: string;
  queue_name: string;
  queue_found: boolean;
  traffic: { download_bps: number | null; upload_bps: number | null };
  service_plan?: { name: string; download_speed: number; upload_speed: number };
};

type RepairForm = {
  resolution_notes: string;
  findings: string;
  actions_performed: string;
  equipment_replaced: string;
  materials_used: string;
};

type ServicePlan = {
  id: string;
  name: string;
  price: number;
  download_speed: number;
  upload_speed: number;
};

type RegistrationForm = {
  full_name: string;
  address: string;
  contact_number: string;
  email: string;
  installation_date: string;
  service_plan_id: string;
  binding_lookup: 'mac' | 'ip';
  mac_address: string;
  ip_address: string;
  gps_coordinates: { latitude: number; longitude: number } | null;
  location_accuracy_meters: number | null;
};

type RegistrationMatch = {
  mac_address: string;
  ip_address: string;
  comment?: string | null;
  router?: string | null;
  score: number;
  match_type: 'exact' | 'fuzzy_90_plus' | 'last_character_correction';
};

type PendingRegistration = {
  id: string;
  account_number: string;
  full_name: string;
  address?: string;
  contact_number?: string;
  email?: string | null;
  mac_address: string | null;
  ip_address: string | null;
  installation_date: string;
  mac_binding_status: 'waiting_for_match' | string;
  service_plan?: { name: string; download_speed: number; upload_speed: number; price: number } | null;
  created_at: string;
};

export type TechnicianWorkspaceTab = 'map' | 'traffic' | 'tickets' | 'application' | 'register';

const emptyRepairForm: RepairForm = {
  resolution_notes: '', findings: '', actions_performed: '', equipment_replaced: '', materials_used: '',
};

const emptyRegistrationForm: RegistrationForm = {
  full_name: '', address: '', contact_number: '', email: '', installation_date: '', service_plan_id: '', binding_lookup: 'mac', mac_address: '', ip_address: '', gps_coordinates: null, location_accuracy_meters: null,
};

const rate = (value: number | null) => value === null ? '—' : value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)} Mbps` : `${(value / 1_000).toFixed(1)} Kbps`;
const label = (value: string) => value.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
const isCompletedTicket = (ticket: Ticket) => ['closed', 'registered'].includes(ticket.workflow_status);

function TechnicianAvatar({ ticket }: { ticket: Ticket }) {
  const technician = ticket.assigned_technician;
  if (!technician) return null;

  const initials = technician.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('');

  return (
    <span
      className="solar-profile-avatar inline-grid h-7 w-7 aspect-square shrink-0 place-items-center overflow-hidden rounded-full border-2 border-background bg-primary/10 text-[10px] font-bold text-primary ring-1 ring-primary/20"
      title={`${technician.name}${ticket.seen_by_current_user ? ' · Seen by you' : ''}`}
      aria-label={`Processed by ${technician.name}`}
    >
      {technician.profile_photo_url
        ? <img src={technician.profile_photo_url} alt="" className="solar-profile-avatar-image h-full w-full aspect-square rounded-full object-cover" />
        : initials}
    </span>
  );
}

function SeenByAvatars({ ticket }: { ticket: Ticket }) {
  const viewers = ticket.seen_by || [];
  if (!viewers.length) return null;

  return (
    <span className="inline-flex items-center gap-1" title={`Seen by ${viewers.map((viewer) => viewer.name).join(', ')}`} aria-label={`Seen by ${viewers.map((viewer) => viewer.name).join(', ')}`}>
      <span className="text-[10px] font-medium text-muted-foreground">Seen</span>
      <span className="inline-flex -space-x-1">
        {viewers.slice(0, 4).map((viewer) => {
          const initials = viewer.name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('');
          return <span key={viewer.id} className="solar-profile-avatar inline-grid h-6 w-6 aspect-square place-items-center overflow-hidden rounded-full border-2 border-background bg-primary/10 text-[9px] font-bold text-primary ring-1 ring-primary/20" title={`${viewer.name}${viewer.seen_at ? ` · ${new Date(viewer.seen_at).toLocaleString('en-PH')}` : ''}`}>
            {viewer.profile_photo_url ? <img src={viewer.profile_photo_url} alt="" className="solar-profile-avatar-image h-full w-full aspect-square rounded-full object-cover" /> : initials}
          </span>;
        })}
      </span>
      {viewers.length > 4 && <span className="text-[10px] text-muted-foreground">+{viewers.length - 4}</span>}
    </span>
  );
}

type TechnicianDashboardPageProps = {
  dedicatedTab?: TechnicianWorkspaceTab;
};

export default function TechnicianDashboardPage({ dedicatedTab }: TechnicianDashboardPageProps = {}) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [tab, setTab] = useState<TechnicianWorkspaceTab>(dedicatedTab || 'map');
  const [clients, setClients] = useState<Client[]>(() => loadOfflineWorkspaceSnapshot<Client[]>('technician-dashboard-clients') ?? []);
  const [tickets, setTickets] = useState<Ticket[]>(() => loadOfflineWorkspaceSnapshot<Ticket[]>('technician-dashboard-tickets') ?? []);
  const [selected, setSelected] = useState<Client | null>(null);
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [monitor, setMonitor] = useState<Monitor[]>(() => loadOfflineWorkspaceSnapshot<Monitor[]>('technician-dashboard-monitor') ?? []);
  const [checkedAt, setCheckedAt] = useState('');
  const [monitorQuery, setMonitorQuery] = useState('');
  const [ticketQuery, setTicketQuery] = useState('');
  const [ticketFilter, setTicketFilter] = useState('all');
  const [installationForms, setInstallationForms] = useState<Record<string, { mac_address: string; notes: string }>>({});
  const [repairForms, setRepairForms] = useState<Record<string, RepairForm>>({});
  const [ticketBusy, setTicketBusy] = useState<string | null>(null);
  const [servicePlans, setServicePlans] = useState<ServicePlan[]>(() => loadOfflineWorkspaceSnapshot<ServicePlan[]>('technician-dashboard-service-plans') ?? []);
  const [referralPlanSelections, setReferralPlanSelections] = useState<Record<string, string>>({});
  const [registrationForm, setRegistrationForm] = useState<RegistrationForm>(emptyRegistrationForm);
  const [registrationMatch, setRegistrationMatch] = useState<RegistrationMatch | null>(null);
  const [registrationBusy, setRegistrationBusy] = useState(false);
  const [pendingRegistrations, setPendingRegistrations] = useState<PendingRegistration[]>(() => loadOfflineWorkspaceSnapshot<PendingRegistration[]>('technician-dashboard-pending-registrations') ?? []);
  const [registrationLocationBusy, setRegistrationLocationBusy] = useState(false);
  const [registrationLocationMessage, setRegistrationLocationMessage] = useState('');
  const seenTicketIds = useRef(new Set<string>());

  useEffect(() => {
    if (dedicatedTab) setTab(dedicatedTab);
  }, [dedicatedTab]);

  const loadWorkspace = useCallback(async (): Promise<void> => {
    const response = await api.get('/dashboard/technician', { headers: { 'Cache-Control': 'no-cache' } });
    if (Array.isArray(response.data.clients)) {
      setClients(response.data.clients);
      saveOfflineWorkspaceSnapshot('technician-dashboard-clients', response.data.clients);
      setSelected((current) => current || response.data.clients[0] || null);
    }
    if (Array.isArray(response.data.tickets)) {
      setTickets(response.data.tickets);
      saveOfflineWorkspaceSnapshot('technician-dashboard-tickets', response.data.tickets);
    }
    if (Array.isArray(response.data.service_plans)) {
      setServicePlans(response.data.service_plans);
      saveOfflineWorkspaceSnapshot('technician-dashboard-service-plans', response.data.service_plans);
    }
    if (Array.isArray(response.data.pending_registrations)) {
      setPendingRegistrations(response.data.pending_registrations);
      saveOfflineWorkspaceSnapshot('technician-dashboard-pending-registrations', response.data.pending_registrations);
    }
  }, []);

  const loadMonitor = useCallback(async (): Promise<void> => {
    const response = await api.get('/dashboard/technician-monitor', { params: { _: Date.now() }, headers: { 'Cache-Control': 'no-cache' } });
    if (Array.isArray(response.data.data)) {
      setMonitor(response.data.data);
      saveOfflineWorkspaceSnapshot('technician-dashboard-monitor', response.data.data);
    }
    setCheckedAt(new Date().toLocaleTimeString('en-PH'));
  }, []);

  useEffect(() => {
    void loadWorkspace().catch((requestError) => setError(requestError.response?.data?.message || 'Could not load field work.'));
  }, [loadWorkspace]);

  // Poll in the background without toggling page loading states or replacing
  // the active tab, filters, ticket forms, or selected client.
  useLiveDataRefresh(loadWorkspace, { intervalMs: 2_000 });

  const markTicketSeen = useCallback(async (ticketId: string): Promise<void> => {
    if (seenTicketIds.current.has(ticketId)) return;
    seenTicketIds.current.add(ticketId);
    try {
      await api.post(`/tickets/${ticketId}/seen`);
      setTickets((current) => current.map((ticket) => {
        if (ticket.id !== ticketId) return ticket;
        const viewer = user
          ? {
            id: user.id,
            name: user.name,
            profile_photo_url: user.profile_photo_url || null,
            seen_at: new Date().toISOString(),
          }
          : null;
        return {
          ...ticket,
          seen_by_current_user: true,
          seen_by: viewer
            ? [...(ticket.seen_by || []).filter((item) => item.id !== viewer.id), viewer]
            : ticket.seen_by,
        };
      }));
    } catch {
      // Keep the field workspace usable offline; retry the next time the ticket list is shown.
      seenTicketIds.current.delete(ticketId);
    }
  }, [user]);

  useEffect(() => {
    if (tab !== 'traffic') return;
    void loadMonitor();
  }, [loadMonitor, tab]);

  useLiveDataRefresh(loadMonitor, { enabled: tab === 'traffic', intervalMs: 2_000 });

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? clients.filter((client) => `${client.full_name} ${client.account_number} ${client.address || ''}`.toLowerCase().includes(term)) : clients;
  }, [clients, query]);

  const visibleMonitor = useMemo(() => {
    const term = monitorQuery.trim().toLowerCase();
    return term ? monitor.filter((item) => `${item.full_name} ${item.customer_id} ${item.ip_address || ''} ${item.queue_name}`.toLowerCase().includes(term)) : monitor;
  }, [monitor, monitorQuery]);

  const visibleTickets = useMemo(() => {
    const term = ticketQuery.trim().toLowerCase();
    return tickets.filter((ticket) => {
      if (isCompletedTicket(ticket)) return false;
      const matchesText = !term || `${ticket.ticket_number} ${ticket.subject} ${ticket.referral?.prospect_name || ticket.customer?.full_name || ''} ${ticket.referral?.address || ticket.customer?.address || ''}`.toLowerCase().includes(term);
      const matchesFilter = ticketFilter === 'all'
        || (ticketFilter === 'pending' && ['open', 'unclaimed', 'claimed'].includes(ticket.workflow_status))
        || ticket.ticket_type === ticketFilter
        || ticket.workflow_status === ticketFilter;
      return matchesText && matchesFilter;
    });
  }, [tickets, ticketFilter, ticketQuery]);

  const completedTickets = useMemo(() => {
    const term = ticketQuery.trim().toLowerCase();
    return tickets.filter((ticket) => {
      if (!isCompletedTicket(ticket)) return false;
      const matchesText = !term || `${ticket.ticket_number} ${ticket.subject} ${ticket.customer?.full_name || ''} ${ticket.customer?.address || ''}`.toLowerCase().includes(term);
      const matchesFilter = ticketFilter === 'all' || ticket.workflow_status === ticketFilter;
      return matchesText && matchesFilter;
    });
  }, [tickets, ticketFilter, ticketQuery]);

  useEffect(() => {
    if (tab !== 'tickets') return;
    [...visibleTickets, ...completedTickets].forEach((ticket) => {
      void markTicketSeen(ticket.id);
    });
  }, [completedTickets, markTicketSeen, tab, visibleTickets]);

  const mapUrl = selected ? `https://www.google.com/maps?q=${selected.gps_coordinates.latitude},${selected.gps_coordinates.longitude}&output=embed` : '';
  const directions = selected ? `https://www.google.com/maps/dir/?api=1&destination=${selected.gps_coordinates.latitude},${selected.gps_coordinates.longitude}` : '#';

  const runTicketAction = async (ticket: Ticket, endpoint: string, payload: Record<string, unknown> = {}, success = 'Ticket updated.'): Promise<void> => {
    await markTicketSeen(ticket.id);
    setTicketBusy(ticket.id);
    setError('');
    setNotice('');
    try {
      await api.post(`/tickets/${ticket.id}/${endpoint}`, payload);
      await loadWorkspace();
      setNotice(success);
    } catch (requestError: any) {
      const errors = requestError.response?.data?.errors;
      const firstError = errors ? Object.values(errors).flat()[0] : null;
      setError(String(firstError || requestError.response?.data?.message || 'Could not update this ticket.'));
    } finally {
      setTicketBusy(null);
    }
  };

  const submitInstallation = (ticket: Ticket): Promise<void> => {
    const form = installationForms[ticket.id] || { mac_address: '', notes: '' };
    return runTicketAction(ticket, 'submit-installation', form, 'Installation sent to the administrator for validation.');
  };

  const resolveRepair = (ticket: Ticket): Promise<void> => {
    const form = repairForms[ticket.id] || emptyRepairForm;
    return runTicketAction(ticket, 'repair/resolve', form, 'Repair marked resolved. Close it after the final check.');
  };

  const registerClient = async (confirmFuzzyMatch = false): Promise<void> => {
    setRegistrationBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await api.post('/dashboard/technician/register-client', {
        ...registrationForm,
        confirm_fuzzy_match: confirmFuzzyMatch,
      });
      await loadWorkspace();
      const correction = response.data?.mac_correction;
      setRegistrationForm(emptyRegistrationForm);
      setRegistrationMatch(null);
      setNotice(correction?.applied
        ? `Client registered. SolarNet corrected the final MAC character and used the current MikroTik MAC: ${correction.mikrotik_mac}.`
        : response.data?.binding_status === 'waiting_for_ip_match'
        ? `Registration saved with IP ${registrationForm.ip_address}. It will activate automatically after DHCP sync finds one unique current lease using that IP.`
        : response.data?.binding_status === 'waiting_for_match'
        ? 'Registration saved. Waiting for the exact MAC to appear in a current bound DHCP lease; it will bind automatically after the next sync.'
        : response.data?.binding_lookup === 'ip'
        ? `Client registered using the current DHCP IP ${registrationForm.ip_address}; SolarNet bound the exact MikroTik MAC from that one live lease.`
        : 'Client information submitted for administrator approval and matched to the current MikroTik DHCP lease.');
    } catch (requestError: any) {
      const body = requestError.response?.data;
      if (requestError.response?.status === 409 && body?.requires_confirmation && body.match) {
        setRegistrationMatch(body.match as RegistrationMatch);
      } else {
        const errors = body?.errors;
        const firstError = errors ? Object.values(errors).flat()[0] : null;
        setError(String(firstError || body?.message || 'Could not register this client.'));
      }
    } finally {
      setRegistrationBusy(false);
    }
  };

  const captureRegistrationLocation = (): void => {
    if (!navigator.geolocation) {
      setRegistrationLocationMessage('This device cannot provide GPS location. Registration requires coordinates.');
      return;
    }

    setRegistrationLocationBusy(true);
    setRegistrationLocationMessage('Stay at the client installation point while GPS is captured…');
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setRegistrationForm((current) => ({
          ...current,
          gps_coordinates: {
            latitude: Number(position.coords.latitude.toFixed(6)),
            longitude: Number(position.coords.longitude.toFixed(6)),
          },
          location_accuracy_meters: Number(position.coords.accuracy.toFixed(1)),
        }));
        setRegistrationLocationMessage(`Captured ${position.coords.latitude.toFixed(6)}, ${position.coords.longitude.toFixed(6)} · accuracy approximately ${Math.round(position.coords.accuracy)} m.`);
        setRegistrationLocationBusy(false);
      },
      () => {
        setRegistrationLocationMessage('Location permission was not granted or GPS could not be read. Capture coordinates before registering.');
        setRegistrationLocationBusy(false);
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  };

  const activeTicketCount = useMemo(
    () => tickets.filter((ticket) => !isCompletedTicket(ticket)).length,
    [tickets],
  );
  const newTicketCount = useMemo(
    () => tickets.filter((ticket) => !isCompletedTicket(ticket) && !ticket.seen_by_current_user).length,
    [tickets],
  );

  const assignedTicketCount = useMemo(
    () => tickets.filter((ticket) => !isCompletedTicket(ticket) && ticket.assigned_to === user?.id).length,
    [tickets, user?.id],
  );
  const availableTicketCount = useMemo(
    () => tickets.filter((ticket) => !isCompletedTicket(ticket) && !ticket.assigned_to).length,
    [tickets],
  );

  const openWorkspace = (nextTab: TechnicianWorkspaceTab): void => {
    if (dedicatedTab) {
      setTab(nextTab);
      return;
    }
    navigate(`/technician/${nextTab}`);
  };

  const openTicketsWorkspace = async (): Promise<void> => {
    // The click is the audit event. The endpoint marks every active ticket
    // visible to this technician in one request, while the existing row-level
    // fallback keeps the workspace usable if the device is temporarily offline.
    try {
      await api.post('/dashboard/technician/tickets/seen');
    } catch {
      // Offline field sessions continue to use the cached ticket snapshot.
    }
    if (dedicatedTab) {
      setTab('tickets');
      await loadWorkspace().catch(() => undefined);
    } else {
      navigate('/technician/tickets');
    }
  };

  const dedicatedTitle: Record<TechnicianWorkspaceTab, string> = {
    tickets: 'My tickets',
    application: 'New client application',
    register: 'New client registration',
    map: 'Client location map',
    traffic: 'Live traffic monitor',
  };
  const dedicatedDescription: Record<TechnicianWorkspaceTab, string> = {
    tickets: 'Review every assigned or available field ticket, claim work, and submit completion details.',
    application: 'Submit a prospective client application for administrator approval.',
    register: 'Capture the exact installation point and register the installed client device.',
    map: 'Search saved client locations and open directions for the selected installation point.',
    traffic: 'Inspect current DHCP leases, queues, and network traffic for registered clients.',
  };

  return <DashboardLayout><main className="mx-auto max-w-7xl space-y-5 p-4 md:p-6">
    <header className={`technician-field-header rounded-2xl border bg-card p-5 shadow-sm ${dedicatedTab === 'tickets' ? 'border-primary/30 bg-gradient-to-br from-primary/10 via-card to-card' : ''}`}><div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start"><div><p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">Field workspace</p><h1 className="mt-1 text-2xl font-bold">{dedicatedTab ? dedicatedTitle[dedicatedTab] : 'Technician dashboard'}</h1><p className="mt-1 max-w-2xl text-sm text-muted-foreground">{dedicatedTab ? dedicatedDescription[dedicatedTab] : 'Choose a workspace below to focus on one field task at a time.'}</p></div>{dedicatedTab && <Link to="/dashboard" className="inline-flex shrink-0 items-center justify-center rounded-lg border border-border bg-background px-3 py-2 text-sm font-semibold hover:bg-muted">← Dashboard</Link>}</div></header>
    {!dedicatedTab && <section aria-label="Technician workspaces" className="technician-workspace-grid grid grid-cols-2 gap-2 sm:grid-cols-2 lg:grid-cols-3">
      <button type="button" onClick={() => void openTicketsWorkspace()} className={`technician-workspace-card group relative min-h-36 rounded-2xl border p-4 text-left transition hover:-translate-y-0.5 hover:border-primary/60 hover:shadow-md ${tab === 'tickets' ? 'border-primary bg-primary/5 ring-1 ring-primary/30' : 'bg-card'}`}>
        {newTicketCount > 0 && <span className="absolute right-3 top-3 inline-flex items-center gap-1 rounded-full bg-rose-500 px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-white"><Bell className="h-3 w-3" />New</span>}
        <span className="technician-workspace-icon inline-grid h-8 w-8 place-items-center rounded-lg bg-primary/10 text-primary"><ClipboardList className="h-4 w-4" /></span>
        <span className="mt-2 flex min-w-0 items-end justify-between gap-2"><span className="min-w-0"><span className="block truncate font-semibold">My tickets</span><span className="mt-0.5 block truncate text-[10px] text-muted-foreground">Assigned and available work.</span></span><span className="text-xl font-bold text-primary">{activeTicketCount}</span></span>
        {newTicketCount > 0 && <span className="mt-2 block text-xs font-semibold text-rose-600">{newTicketCount} new ticket{newTicketCount === 1 ? '' : 's'} waiting</span>}
        <span className="mt-3 inline-flex items-center text-xs font-semibold text-primary">Open workspace <ArrowRight className="ml-1 h-3.5 w-3.5 transition group-hover:translate-x-0.5" /></span>
      </button>
      <button type="button" onClick={() => openWorkspace('application')} className={`technician-workspace-card group min-h-36 rounded-2xl border p-4 text-left transition hover:-translate-y-0.5 hover:border-primary/60 hover:shadow-md ${tab === 'application' ? 'border-primary bg-primary/5 ring-1 ring-primary/30' : 'bg-card'}`}>
        <span className="technician-workspace-icon inline-grid h-8 w-8 place-items-center rounded-lg bg-emerald-500/10 text-emerald-600"><FilePlus2 className="h-4 w-4" /></span>
        <span className="mt-2 flex min-w-0 items-end justify-between gap-2"><span className="min-w-0"><span className="block truncate font-semibold">New client application</span><span className="mt-0.5 block truncate text-[10px] text-muted-foreground">Submit for office approval.</span></span><span className="text-xl font-bold text-emerald-600">{pendingRegistrations.length}</span></span>
        <span className="mt-3 inline-flex items-center text-xs font-semibold text-primary">Open application <ArrowRight className="ml-1 h-3.5 w-3.5 transition group-hover:translate-x-0.5" /></span>
      </button>
      <button type="button" onClick={() => openWorkspace('register')} className={`technician-workspace-card group min-h-36 rounded-2xl border p-4 text-left transition hover:-translate-y-0.5 hover:border-primary/60 hover:shadow-md ${tab === 'register' ? 'border-primary bg-primary/5 ring-1 ring-primary/30' : 'bg-card'}`}>
        <span className="technician-workspace-icon inline-grid h-8 w-8 place-items-center rounded-lg bg-sky-500/10 text-sky-600"><UserPlus className="h-4 w-4" /></span>
        <span className="mt-2 block truncate font-semibold">New client registration</span><span className="mt-0.5 block truncate text-[10px] text-muted-foreground">Capture GPS and device.</span>
        <span className="mt-3 inline-flex items-center text-xs font-semibold text-primary">Open registration <ArrowRight className="ml-1 h-3.5 w-3.5 transition group-hover:translate-x-0.5" /></span>
      </button>
      <button type="button" onClick={() => openWorkspace('map')} className={`technician-workspace-card group min-h-36 rounded-2xl border p-4 text-left transition hover:-translate-y-0.5 hover:border-primary/60 hover:shadow-md ${tab === 'map' ? 'border-primary bg-primary/5 ring-1 ring-primary/30' : 'bg-card'}`}>
        <span className="technician-workspace-icon inline-grid h-8 w-8 place-items-center rounded-lg bg-violet-500/10 text-violet-600"><MapPin className="h-4 w-4" /></span>
        <span className="mt-2 flex min-w-0 items-end justify-between gap-2"><span className="min-w-0"><span className="block truncate font-semibold">Client map</span><span className="mt-0.5 block truncate text-[10px] text-muted-foreground">Saved locations and directions.</span></span><span className="text-xl font-bold text-violet-600">{clients.length}</span></span>
        <span className="mt-3 inline-flex items-center text-xs font-semibold text-primary">Open map <ArrowRight className="ml-1 h-3.5 w-3.5 transition group-hover:translate-x-0.5" /></span>
      </button>
      <button type="button" onClick={() => openWorkspace('traffic')} className={`technician-workspace-card group min-h-36 rounded-2xl border p-4 text-left transition hover:-translate-y-0.5 hover:border-primary/60 hover:shadow-md ${tab === 'traffic' ? 'border-primary bg-primary/5 ring-1 ring-primary/30' : 'bg-card'}`}>
        <span className="technician-workspace-icon inline-grid h-8 w-8 place-items-center rounded-lg bg-amber-500/10 text-amber-600"><Activity className="h-4 w-4" /></span>
        <span className="mt-2 flex min-w-0 items-end justify-between gap-2"><span className="min-w-0"><span className="block truncate font-semibold">Live traffic</span><span className="mt-0.5 block truncate text-[10px] text-muted-foreground">Queues, leases, and traffic.</span></span><span className="text-xl font-bold text-amber-600">{monitor.length}</span></span>
        <span className="mt-3 inline-flex items-center text-xs font-semibold text-primary">Open monitor <ArrowRight className="ml-1 h-3.5 w-3.5 transition group-hover:translate-x-0.5" /></span>
      </button>
    </section>}
    {dedicatedTab === 'tickets' && <section className="technician-ticket-summary grid grid-cols-2 gap-2" aria-label="Ticket summary"><div className="rounded-xl border border-primary/20 bg-primary/5 p-2.5"><p className="truncate text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">All active</p><p className="mt-0.5 text-xl font-bold text-primary">{activeTicketCount}</p><p className="truncate text-[10px] text-muted-foreground">Assigned or available</p></div><div className="rounded-xl border border-rose-200 bg-rose-50/70 p-2.5 dark:border-rose-900/50 dark:bg-rose-950/20"><p className="truncate text-[10px] font-semibold uppercase tracking-wide text-rose-700 dark:text-rose-300">New tickets</p><p className="mt-0.5 text-xl font-bold text-rose-700 dark:text-rose-300">{newTicketCount}</p><p className="truncate text-[10px] text-rose-700/70 dark:text-rose-300/70">Not yet seen</p></div><div className="rounded-xl border border-sky-200 bg-sky-50/70 p-2.5 dark:border-sky-900/50 dark:bg-sky-950/20"><p className="truncate text-[10px] font-semibold uppercase tracking-wide text-sky-700 dark:text-sky-300">Assigned to you</p><p className="mt-0.5 text-xl font-bold text-sky-700 dark:text-sky-300">{assignedTicketCount}</p><p className="truncate text-[10px] text-sky-700/70 dark:text-sky-300/70">Your field work</p></div><div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-2.5 dark:border-emerald-900/50 dark:bg-emerald-950/20"><p className="truncate text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">Available</p><p className="mt-0.5 text-xl font-bold text-emerald-700 dark:text-emerald-300">{availableTicketCount}</p><p className="truncate text-[10px] text-emerald-700/70 dark:text-emerald-300/70">Ready to claim</p></div></section>}
    {error && <p className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
    {notice && <p className="rounded-xl bg-emerald-500/10 p-3 text-sm text-emerald-700">{notice}</p>}

    {tab === 'map' && <section className="grid gap-5 lg:grid-cols-[340px_1fr]"><article className="rounded-2xl border bg-card"><div className="border-b p-4"><h2 className="font-semibold">Client location map</h2><p className="mt-1 text-xs text-muted-foreground">Search a client, select their pin, then open Google Maps for directions.</p><div className="relative mt-4"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search client name or account" className="w-full rounded-lg border bg-background py-2 pl-9 pr-3 text-sm" /></div></div><div className="max-h-[540px] overflow-y-auto">{visible.map((client) => <button key={client.id} onClick={() => setSelected(client)} className={`w-full border-b p-4 text-left hover:bg-muted/50 ${selected?.id === client.id ? 'bg-primary/5' : ''}`}><p className="font-semibold">{client.full_name}</p><p className="text-xs text-muted-foreground">{client.account_number} · {client.address || 'To be updated'}</p><span className="mt-2 inline-flex rounded-full bg-muted px-2 py-1 text-[11px] font-semibold capitalize">{client.status}</span></button>)}{!visible.length && <p className="p-5 text-sm text-muted-foreground">No clients with saved coordinates found.</p>}</div></article><article className="overflow-hidden rounded-2xl border bg-card">{selected ? <><iframe title={`Google map for ${selected.full_name}`} src={mapUrl} className="h-[440px] w-full border-0" loading="lazy" /><div className="flex items-center justify-between gap-3 p-4"><div><p className="font-semibold">Selected: {selected.full_name}</p><p className="text-sm text-muted-foreground">{selected.gps_coordinates.latitude}, {selected.gps_coordinates.longitude}</p></div><a href={directions} target="_blank" rel="noreferrer" className="rounded-lg bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground"><Navigation className="mr-1 inline h-4 w-4" />Open Google Maps</a></div></> : <p className="p-8 text-sm text-muted-foreground">Select a client to open their location.</p>}</article></section>}

    {tab === 'tickets' && <section className="space-y-4">
      <div className="rounded-2xl border bg-card p-4"><div className="flex flex-col gap-3 md:flex-row"><label className="relative flex-1"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" /><input value={ticketQuery} onChange={(event) => setTicketQuery(event.target.value)} placeholder="Search ticket, client, or address" className="w-full rounded-lg border bg-background py-2 pl-9 pr-3 text-sm" /></label><select value={ticketFilter} onChange={(event) => setTicketFilter(event.target.value)} className="rounded-lg border bg-background px-3 py-2 text-sm"><option value="all">All tickets</option><option value="repair">Repair</option><option value="installation">New installation</option><option value="pending">Pending</option><option value="in_progress">In progress</option><option value="resolved">Resolved</option><option value="waiting_admin_approval">Waiting admin</option><option value="returned_for_correction">Returned</option><option value="registered">Registered</option><option value="closed">Closed</option></select></div></div>
      {visibleTickets.map((ticket) => {
        const installForm = installationForms[ticket.id] || { mac_address: ticket.installation_mac || '', notes: ticket.installation_notes || '' };
        const repairForm = repairForms[ticket.id] || emptyRepairForm;
        const busy = ticketBusy === ticket.id;
        return <article key={ticket.id} className="technician-ticket-card rounded-xl border bg-card p-3 shadow-sm">
          <div className="flex flex-col justify-between gap-2 sm:flex-row"><div className="min-w-0"><div className="flex flex-wrap items-center gap-1.5"><p className="text-xs font-bold text-primary">{ticket.ticket_number}</p><span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold">{ticket.referral ? 'INSTALLATION' : ticket.ticket_type === 'installation' ? 'INSTALLATION' : ticket.ticket_type.toUpperCase()}</span><span className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary"><span>{label(ticket.workflow_status)}</span><TechnicianAvatar ticket={ticket} />{ticket.workflow_status === 'unclaimed' && <SeenByAvatars ticket={ticket} />}</span></div><h2 className="mt-1 truncate font-semibold" title={ticket.subject}>{ticket.subject}</h2></div><div className="shrink-0 text-[10px] text-muted-foreground sm:text-right"><p>{new Date(ticket.created_at).toLocaleDateString('en-PH')}</p><p>{new Date(ticket.created_at).toLocaleTimeString('en-PH', { hour: '2-digit', minute: '2-digit' })}</p></div></div>
          <div className="technician-ticket-meta mt-2 grid gap-1 rounded-lg bg-muted/40 px-3 py-2 text-xs sm:grid-cols-3"><p className="truncate"><strong>Client:</strong> {ticket.referral?.prospect_name || ticket.customer?.full_name || 'No client'}</p><p className="truncate"><strong>Address:</strong> {ticket.referral?.address || ticket.customer?.address || 'No address'}</p><p><strong>Priority:</strong> <span className="capitalize">{ticket.priority}</span></p></div>
          {ticket.description && <details className="mt-2 rounded-lg border border-border/70 px-3 py-2 text-xs"><summary className="cursor-pointer font-semibold">View request details</summary><p className="mt-2 whitespace-pre-line text-muted-foreground">{ticket.description}</p></details>}

          {ticket.referral && <details className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-950"><summary className="cursor-pointer font-semibold">Installation application details</summary><p className="mt-2">Contact: {ticket.referral.phone}{ticket.referral.email ? ` · ${ticket.referral.email}` : ''}</p><p className="mt-1">Referred by: {ticket.referral.referrer?.full_name || ticket.customer?.full_name || 'Customer'}{ticket.referral.referrer?.account_number ? ` (${ticket.referral.referrer.account_number})` : ''}</p><p className="mt-2 text-emerald-800">Confirm the requested service plan before claiming. The prospect follows the normal installation approval process.</p></details>}

          {ticket.referral && ticket.ticket_type === 'other' && ticket.workflow_status === 'open' && <div className="mt-4 rounded-xl border border-primary/30 bg-primary/5 p-4"><h3 className="font-semibold">Claim this installation application</h3><p className="mt-1 text-xs text-muted-foreground">Select the client’s confirmed plan. Claiming creates a separate pending customer record for the referred person and assigns this installation to you.</p><div className="mt-3 flex flex-col gap-3 sm:flex-row"><select value={referralPlanSelections[ticket.id] || ''} onChange={(event) => setReferralPlanSelections((current) => ({ ...current, [ticket.id]: event.target.value }))} className="min-w-0 flex-1 rounded-lg border bg-background px-3 py-2 text-sm"><option value="">Select confirmed service plan</option>{servicePlans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name} · {plan.download_speed}/{plan.upload_speed} Mbps · ₱{Number(plan.price).toLocaleString('en-PH')}/month</option>)}</select><button disabled={busy || !referralPlanSelections[ticket.id]} onClick={() => void runTicketAction(ticket, 'claim-referral-installation', { service_plan_id: referralPlanSelections[ticket.id] }, 'Referral installation claimed. Complete the work and submit the ONU/router MAC for administrator approval.')} className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50">{busy ? 'Claiming…' : 'CLAIM INSTALLATION'}</button></div></div>}

          <details className="mt-2 rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs text-blue-950"><summary className="cursor-pointer font-semibold">Client signup notes</summary><p className="mt-2 whitespace-pre-line">{ticket.client_notes || ticket.customer?.notes || 'No client signup notes recorded.'}</p></details>

          {ticket.ticket_type === 'repair' && ticket.workflow_status === 'open' && <button disabled={busy} onClick={() => void runTicketAction(ticket, 'repair/mark-in', {}, 'Repair claimed and marked in progress.')} className="mt-4 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60">{busy ? 'Marking in…' : 'MARK IN'}</button>}
          {ticket.ticket_type === 'repair' && ticket.workflow_status === 'in_progress' && <div className="mt-4 grid gap-3 rounded-xl border bg-muted/20 p-4"><h3 className="font-semibold">Repair completion report</h3><label className="text-sm font-medium">Resolution notes *<textarea rows={3} value={repairForm.resolution_notes} onChange={(event) => setRepairForms((current) => ({ ...current, [ticket.id]: { ...repairForm, resolution_notes: event.target.value } }))} className="mt-1 w-full rounded-lg border bg-background px-3 py-2" placeholder="Describe the completed repair and result" /></label><div className="grid gap-3 md:grid-cols-2"><label className="text-sm font-medium">Findings<textarea rows={2} value={repairForm.findings} onChange={(event) => setRepairForms((current) => ({ ...current, [ticket.id]: { ...repairForm, findings: event.target.value } }))} className="mt-1 w-full rounded-lg border bg-background px-3 py-2" /></label><label className="text-sm font-medium">Actions performed<textarea rows={2} value={repairForm.actions_performed} onChange={(event) => setRepairForms((current) => ({ ...current, [ticket.id]: { ...repairForm, actions_performed: event.target.value } }))} className="mt-1 w-full rounded-lg border bg-background px-3 py-2" /></label><label className="text-sm font-medium">Equipment replaced<textarea rows={2} value={repairForm.equipment_replaced} onChange={(event) => setRepairForms((current) => ({ ...current, [ticket.id]: { ...repairForm, equipment_replaced: event.target.value } }))} className="mt-1 w-full rounded-lg border bg-background px-3 py-2" /></label><label className="text-sm font-medium">Materials used<textarea rows={2} value={repairForm.materials_used} onChange={(event) => setRepairForms((current) => ({ ...current, [ticket.id]: { ...repairForm, materials_used: event.target.value } }))} className="mt-1 w-full rounded-lg border bg-background px-3 py-2" /></label></div><button disabled={busy || repairForm.resolution_notes.trim().length < 5} onClick={() => void resolveRepair(ticket)} className="justify-self-start rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">{busy ? 'Saving…' : 'MARK RESOLVED'}</button></div>}
          {ticket.ticket_type === 'repair' && ticket.workflow_status === 'resolved' && <div className="mt-4"><p className="mb-3 rounded-lg bg-emerald-500/10 p-3 text-sm text-emerald-700"><CheckCircle className="mr-1 inline h-4 w-4" />Resolution: {ticket.resolution_notes}</p><button disabled={busy} onClick={() => { const notes = window.prompt('Optional final closure note:') ?? undefined; if (notes !== undefined) void runTicketAction(ticket, 'repair/close', { notes }, 'Repair ticket closed.'); }} className="rounded-lg bg-slate-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">CLOSE TICKET</button></div>}

          {ticket.ticket_type === 'installation' && ticket.workflow_status === 'unclaimed' && <button disabled={busy} onClick={() => void runTicketAction(ticket, 'claim-installation', {}, 'Installation claimed. Enter the MAC after completing the work.')} className="mt-4 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60">{busy ? 'Claiming…' : 'CLAIM INSTALLATION'}</button>}
          {ticket.ticket_type === 'installation' && ['claimed', 'returned_for_correction'].includes(ticket.workflow_status) && <div className="mt-4 grid gap-3 rounded-xl border bg-muted/20 p-4">{ticket.return_reason && <p className="rounded-lg bg-amber-500/10 p-3 text-sm text-amber-800"><strong>Administrator correction:</strong> {ticket.return_reason}</p>}<label className="text-sm font-medium">ONU/router MAC address *<input value={installForm.mac_address} onChange={(event) => setInstallationForms((current) => ({ ...current, [ticket.id]: { ...installForm, mac_address: event.target.value } }))} placeholder="AA:BB:CC:DD:EE:FF" className="mt-1 w-full rounded-lg border bg-background px-3 py-2 font-mono text-sm" /></label><label className="text-sm font-medium">Installation notes *<textarea value={installForm.notes} onChange={(event) => setInstallationForms((current) => ({ ...current, [ticket.id]: { ...installForm, notes: event.target.value } }))} rows={3} className="mt-1 w-full rounded-lg border bg-background px-3 py-2 text-sm" placeholder="Installed equipment, signal/check result, and relevant details" /></label><button disabled={busy || !installForm.mac_address.trim() || !installForm.notes.trim()} onClick={() => void submitInstallation(ticket)} className="justify-self-start rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">{busy ? 'Submitting…' : 'DONE — SUBMIT FOR ADMIN REVIEW'}</button></div>}
          {ticket.ticket_type === 'installation' && ticket.workflow_status === 'waiting_admin_approval' && <p className="mt-4 rounded-lg bg-blue-500/10 p-3 text-sm text-blue-700"><strong>Waiting for administrator approval.</strong> Submitted MAC: <span className="font-mono">{ticket.installation_mac}</span></p>}
          {['closed', 'registered'].includes(ticket.workflow_status) && <p className="mt-4 rounded-lg bg-emerald-500/10 p-3 text-sm text-emerald-700"><CheckCircle className="mr-1 inline h-4 w-4" />This ticket is complete and remains visible in your history.</p>}

          {!!ticket.histories?.length && <details className="mt-4 border-t pt-3"><summary className="cursor-pointer text-sm font-semibold">Audit history ({ticket.histories.length})</summary><ol className="mt-3 space-y-2">{ticket.histories.map((history) => <li key={history.id} className="border-l-2 border-primary/30 pl-3 text-xs"><p className="font-semibold">{label(history.action)} · {history.user?.name || 'System'}</p><p className="text-muted-foreground">{new Date(history.created_at).toLocaleString('en-PH')}{history.new_status ? ` · ${label(history.new_status)}` : ''}</p>{history.notes && <p className="mt-1">{history.notes}</p>}</li>)}</ol></details>}
        </article>;
      })}
      {!visibleTickets.length && !completedTickets.length && <p className="rounded-2xl border bg-card p-8 text-center text-sm text-muted-foreground">No active ticket matches this search and filter.</p>}
      {!!completedTickets.length && <article className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-5"><div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-semibold text-emerald-950">Completed ticket history</h2><p className="mt-1 text-sm text-emerald-900/80">Completed tickets are archived here and removed from the active work list.</p></div><span className="rounded-full bg-emerald-200 px-2.5 py-1 text-xs font-bold text-emerald-950">{completedTickets.length}</span></div><div className="mt-4 space-y-2">{completedTickets.map((ticket) => <details key={ticket.id} className="rounded-xl border border-emerald-200 bg-background/80 p-3"><summary className="cursor-pointer list-none"><div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between"><div><p className="text-xs font-bold text-primary">{ticket.ticket_number}</p><p className="font-semibold">{ticket.subject}</p><p className="text-xs text-muted-foreground">{ticket.customer?.full_name || 'No client'} · {new Date(ticket.updated_at).toLocaleString('en-PH')}</p></div><span className="inline-flex w-fit rounded-full bg-emerald-100 px-2 py-1 text-[11px] font-bold text-emerald-800">{label(ticket.workflow_status)}</span></div></summary><div className="mt-3 border-t border-emerald-100 pt-3 text-sm"><p><strong>Address:</strong> {ticket.customer?.address || 'No address'}</p>{ticket.resolution_notes && <p className="mt-1 whitespace-pre-line"><strong>Resolution:</strong> {ticket.resolution_notes}</p>}{ticket.installation_notes && <p className="mt-1 whitespace-pre-line"><strong>Installation notes:</strong> {ticket.installation_notes}</p>}{ticket.histories?.length ? <ol className="mt-3 space-y-2 border-l-2 border-emerald-200 pl-3">{ticket.histories.map((history) => <li key={history.id} className="text-xs"><p className="font-semibold">{label(history.action)} · {history.user?.name || 'System'}</p><p className="text-muted-foreground">{new Date(history.created_at).toLocaleString('en-PH')}{history.new_status ? ` · ${label(history.new_status)}` : ''}</p>{history.notes && <p className="mt-1">{history.notes}</p>}</li>)}</ol> : <p className="mt-2 text-xs text-muted-foreground">No audit history recorded.</p>}</div></details>)}</div></article>}
    </section>}

    {tab === 'application' && <section className="rounded-2xl border bg-card p-6"><UserPlus className="h-8 w-8 text-primary" /><h2 className="mt-3 text-lg font-semibold">New client application</h2><p className="mt-2 max-w-xl text-sm text-muted-foreground">Record a prospective client’s details and exact installation location. The application remains pending for office approval.</p><Link to="/signup" className="mt-5 inline-flex rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground">Start new application</Link></section>}

    {tab === 'traffic' && <section className="overflow-x-auto rounded-2xl border bg-card"><div className="flex flex-col gap-3 border-b p-4 md:flex-row md:items-center md:justify-between"><div><h2 className="font-semibold">Live queue & lease monitor</h2><p className="mt-1 text-xs text-muted-foreground">All registered clients are shown. Live traffic is available when a current DHCP lease and queue are found · last checked {checkedAt || '—'}.</p></div><label className="relative block md:w-80"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" /><input value={monitorQuery} onChange={(event) => setMonitorQuery(event.target.value)} placeholder="Search client, IP, or queue" className="w-full rounded-lg border bg-background py-2 pl-9 pr-3 text-sm" /></label></div><table className="w-full min-w-[820px] text-left text-sm"><thead className="bg-muted/40 text-xs uppercase text-muted-foreground"><tr><th className="p-4">Client</th><th className="p-4">Lease</th><th className="p-4">Queue</th><th className="p-4">Plan</th><th className="p-4">Traffic</th><th className="p-4">Status</th></tr></thead><tbody>{visibleMonitor.map((item) => <tr key={item.customer_id} className="border-t"><td className="p-4 font-medium">{item.full_name}</td><td className="p-4"><p>{item.ip_address || '—'}</p><small className="text-muted-foreground">{item.lease_status}</small></td><td className="p-4"><p className="max-w-40 truncate">{item.queue_name}</p><small className="text-muted-foreground">{item.queue_found ? 'Queue found' : 'Queue unavailable'}</small></td><td className="p-4">{item.service_plan ? `${item.service_plan.name} · ${item.service_plan.download_speed}/${item.service_plan.upload_speed} Mbps` : 'No plan'}</td><td className="p-4"><p className="text-sky-600">↓ {rate(item.traffic.download_bps)}</p><p className="text-rose-600">↑ {rate(item.traffic.upload_bps)}</p></td><td className="p-4 capitalize">{item.customer_status}</td></tr>)}{!visibleMonitor.length && <tr><td colSpan={6} className="p-8 text-center text-sm text-muted-foreground">No registered client matches this search.</td></tr>}</tbody></table></section>}
    {tab === 'register' && <section className="space-y-5"><article className="rounded-2xl border bg-card p-6"><div className="flex items-start gap-3"><UserPlus className="mt-1 h-8 w-8 text-primary" /><div><h2 className="text-lg font-semibold">Add / register client</h2><p className="mt-1 max-w-2xl text-sm text-muted-foreground">Capture the client’s exact installation coordinates, then identify the installed device by its MAC address or its current DHCP IP address. GPS is required before registration. MAC registration may wait for a future exact DHCP match; IP registration is allowed only when one current unregistered lease is found.</p></div></div><div className="mt-5 grid gap-4 md:grid-cols-2"><label className="text-sm font-medium">Client name *<input value={registrationForm.full_name} onChange={(event) => setRegistrationForm((current) => ({ ...current, full_name: event.target.value }))} className="mt-1 w-full rounded-lg border bg-background px-3 py-2" /></label><label className="text-sm font-medium">Address *<input value={registrationForm.address} onChange={(event) => setRegistrationForm((current) => ({ ...current, address: event.target.value }))} className="mt-1 w-full rounded-lg border bg-background px-3 py-2" /></label><label className="text-sm font-medium">Contact number *<input value={registrationForm.contact_number} onChange={(event) => setRegistrationForm((current) => ({ ...current, contact_number: event.target.value }))} className="mt-1 w-full rounded-lg border bg-background px-3 py-2" /></label><label className="text-sm font-medium">Email<input type="email" value={registrationForm.email} onChange={(event) => setRegistrationForm((current) => ({ ...current, email: event.target.value }))} className="mt-1 w-full rounded-lg border bg-background px-3 py-2" /></label><label className="text-sm font-medium">Installation date *<input type="date" value={registrationForm.installation_date} onChange={(event) => setRegistrationForm((current) => ({ ...current, installation_date: event.target.value }))} className="mt-1 w-full rounded-lg border bg-background px-3 py-2" /></label><label className="text-sm font-medium">Service plan *<select value={registrationForm.service_plan_id} onChange={(event) => setRegistrationForm((current) => ({ ...current, service_plan_id: event.target.value }))} className="mt-1 w-full rounded-lg border bg-background px-3 py-2"><option value="">Select plan</option>{servicePlans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name} · {plan.download_speed}/{plan.upload_speed} Mbps · ₱{Number(plan.price).toLocaleString('en-PH')}</option>)}</select></label><div className="md:col-span-2 rounded-xl border border-blue-200 bg-blue-50/60 p-4"><div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"><div><p className="font-semibold text-blue-950"><MapPin className="mr-1 inline h-4 w-4" />Installation coordinates <span className="text-red-600">*</span></p><p className="mt-1 text-xs text-blue-900/80">You must be at the client’s exact installation point. Capture this device’s GPS; SolarNet stores one point and does not continuously track the technician.</p>{registrationForm.gps_coordinates && <p className="mt-2 font-mono text-xs text-blue-950">{registrationForm.gps_coordinates.latitude.toFixed(6)}, {registrationForm.gps_coordinates.longitude.toFixed(6)} · ±{Math.round(registrationForm.location_accuracy_meters || 0)} m</p>}</div><button type="button" onClick={captureRegistrationLocation} disabled={registrationLocationBusy} className="inline-flex shrink-0 items-center justify-center rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60">{registrationLocationBusy ? 'Getting GPS…' : registrationForm.gps_coordinates ? 'Update coordinates' : 'Capture coordinates'}</button></div>{registrationForm.gps_coordinates && <a href={`https://www.google.com/maps/search/?api=1&query=${registrationForm.gps_coordinates.latitude},${registrationForm.gps_coordinates.longitude}`} target="_blank" rel="noreferrer" className="mt-3 inline-flex text-xs font-semibold text-blue-700 hover:underline">View captured point on Google Maps</a>}{registrationLocationMessage && <p className="mt-2 text-xs text-blue-900">{registrationLocationMessage}</p>}</div><fieldset className="md:col-span-2 rounded-xl border border-border bg-muted/20 p-4"><legend className="px-1 text-sm font-semibold">Identify the installed device *</legend><div className="mt-1 grid gap-3 sm:grid-cols-2"><button type="button" onClick={() => { setRegistrationMatch(null); setRegistrationForm((current) => ({ ...current, binding_lookup: 'mac', ip_address: '' })); }} className={`rounded-lg border p-3 text-left transition ${registrationForm.binding_lookup === 'mac' ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'border-border bg-background hover:bg-muted/50'}`}><p className="font-semibold">MAC address</p><p className="mt-1 text-xs text-muted-foreground">Use the ONU/router label. If the device is not online yet, the record can wait for an exact DHCP MAC match.</p></button><button type="button" onClick={() => { setRegistrationMatch(null); setRegistrationForm((current) => ({ ...current, binding_lookup: 'ip', mac_address: '' })); }} className={`rounded-lg border p-3 text-left transition ${registrationForm.binding_lookup === 'ip' ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'border-border bg-background hover:bg-muted/50'}`}><p className="font-semibold">Current DHCP IP address</p><p className="mt-1 text-xs text-muted-foreground">Use only a current client IP. SolarNet derives the exact MAC from one unique, unregistered MikroTik lease.</p></button></div>{registrationForm.binding_lookup === 'mac' ? <label className="mt-4 block text-sm font-medium">ONU/router MAC address *<input value={registrationForm.mac_address} onChange={(event) => { setRegistrationMatch(null); setRegistrationForm((current) => ({ ...current, mac_address: event.target.value })); }} placeholder="AA:BB:CC:DD:EE:FF" className="mt-1 w-full rounded-lg border bg-background px-3 py-2 font-mono" /><span className="mt-1 block text-xs text-muted-foreground">If one unique current unregistered MikroTik lease differs only in the final character, SolarNet automatically saves the router’s full MAC. Other fuzzy matches remain review-only.</span></label> : <label className="mt-4 block text-sm font-medium">Current DHCP IP address *<input inputMode="decimal" value={registrationForm.ip_address} onChange={(event) => { setRegistrationMatch(null); setRegistrationForm((current) => ({ ...current, ip_address: event.target.value })); }} placeholder="192.168.50.40" className="mt-1 w-full rounded-lg border bg-background px-3 py-2 font-mono" /><span className="mt-1 block text-xs text-muted-foreground">The IP must resolve to exactly one current bound unregistered lease. If duplicate routers use this IP, SolarNet stops and asks for the MAC address.</span></label>}</fieldset></div>{registrationMatch && <div className="mt-5 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"><p className="font-semibold">Confirm 90%+ MAC match before binding</p><p className="mt-1">Entered MAC: <span className="font-mono">{registrationForm.mac_address}</span></p><p>Lease MAC: <span className="font-mono">{registrationMatch.mac_address}</span> · {registrationMatch.score}% match</p><p>IP: {registrationMatch.ip_address} · Router: {registrationMatch.router || 'Unknown'}</p>{registrationMatch.comment && <p>Comment: {registrationMatch.comment}</p>}<button disabled={registrationBusy} onClick={() => void registerClient(true)} className="mt-3 rounded-lg bg-amber-600 px-4 py-2 font-semibold text-white disabled:opacity-60">{registrationBusy ? 'Binding…' : 'Confirm and bind this lease'}</button></div>}<div className="mt-5 flex flex-wrap gap-3"><button disabled={registrationBusy || !registrationForm.full_name.trim() || !registrationForm.address.trim() || !registrationForm.contact_number.trim() || !registrationForm.installation_date || !registrationForm.service_plan_id || !(registrationForm.binding_lookup === 'mac' ? registrationForm.mac_address.trim() : registrationForm.ip_address.trim()) || !registrationForm.gps_coordinates} onClick={() => void registerClient(false)} className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60">{registrationBusy ? 'Checking lease…' : registrationForm.gps_coordinates ? 'Register client' : 'Capture coordinates first'}</button><button type="button" onClick={() => { setRegistrationForm(emptyRegistrationForm); setRegistrationMatch(null); setError(''); setRegistrationLocationMessage(''); }} className="rounded-lg border px-4 py-2 text-sm font-semibold">Clear</button></div></article>{pendingRegistrations.length > 0 && <article className="rounded-2xl border border-amber-300/70 bg-amber-50/60 p-5"><div className="flex items-center justify-between gap-3"><div><h3 className="font-semibold text-amber-950">Waiting for matching MAC</h3><p className="mt-1 text-sm text-amber-900/80">These registrations are saved and will bind automatically after an exact MAC appears in an unregistered current bound DHCP lease.</p></div><span className="rounded-full bg-amber-200 px-2.5 py-1 text-xs font-bold text-amber-950">{pendingRegistrations.length}</span></div><div className="mt-4 space-y-3">{pendingRegistrations.map((pending) => <div key={pending.id} className="rounded-xl border border-amber-200 bg-background/80 p-4"><div className="flex flex-col justify-between gap-2 sm:flex-row"><div><p className="font-semibold">{pending.full_name}</p><p className="text-xs text-muted-foreground">{pending.account_number} · {pending.address || 'No address'} · {pending.service_plan?.name || 'Plan pending'}</p></div><span className="inline-flex h-fit rounded-full bg-amber-100 px-2 py-1 text-[11px] font-bold text-amber-900">WAITING FOR MATCHING MAC</span></div><p className="mt-2 font-mono text-sm">{pending.mac_address}</p><p className="mt-1 text-xs text-muted-foreground">Saved {new Date(pending.created_at).toLocaleString('en-PH')} · registration remains pending until an exact DHCP match.</p></div>)}</div></article>}</section>}
  </main></DashboardLayout>;
}
