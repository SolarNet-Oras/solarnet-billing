import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  CalendarClock,
  ClipboardList,
  ChartNoAxesCombined,
  LayoutDashboard,
  MapPinned,
  MessageCircle,
  MessageSquareText,
  Moon,
  Monitor,
  MonitorSmartphone,
  Network,
  Radio,
  Package,
  PhilippinePeso,
  WalletCards,
  CreditCard,
  Banknote,
  Settings,
  ShieldCheck,
  Sun,
  Ticket,
  UserRound,
  Users,
  Upload,
  Wifi,
  Waypoints,
  Download,
  Globe2,
  SlidersHorizontal,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useTheme } from '@/hooks/useTheme';
import customerPortalService, { type CompanyBranding } from '@/services/customerPortalService';

interface SidebarProps {
  isOpen: boolean;
  onClose: () => void;
  mobileMode?: boolean;
}

interface NavItem {
  name: string;
  path: string;
  icon: LucideIcon;
  permission?: string;
  roles?: string[];
  tenantBadge?: string;
}

const navItems: NavItem[] = [
  { name: 'Dashboard', path: '/dashboard', icon: LayoutDashboard },
  { name: 'Customers', path: '/customers', icon: UserRound, permission: 'view-customers' },
  { name: 'Billing', path: '/billing', icon: PhilippinePeso, permission: 'view-invoices' },
  { name: 'Other Services', path: '/other-services', icon: Package, roles: ['super_admin', 'admin', 'office_admin'] },
  { name: 'Remittances', path: '/remittances', icon: Banknote, roles: ['collector', 'super_admin', 'admin', 'cashier', 'office_admin'] },
  { name: 'Collection Monitoring', path: '/collection-monitoring', icon: MapPinned, roles: ['super_admin', 'admin', 'office_admin'] },
  { name: 'Daily Operations', path: '/operations', icon: WalletCards, permission: 'view-payments' },
  { name: 'Attendance & Payroll', path: '/staff-attendance', icon: CalendarClock, roles: ['super_admin', 'tenant_admin'], tenantBadge: 'Soon' },
  { name: 'Leave Requests', path: '/staff-leave', icon: CalendarClock, roles: ['super_admin', 'tenant_admin', 'tenant_staff_admin', 'tenant_collector', 'tenant_technician', 'tenant_collector_technician', 'tenant_staff', 'admin', 'cashier', 'office_admin', 'collector', 'technician', 'noc', 'accounting', 'viewer'], tenantBadge: 'Soon' },
  { name: 'Financial Monitoring', path: '/financial-monitoring', icon: ChartNoAxesCombined, roles: ['super_admin', 'admin', 'cashier', 'accounting'] },
  { name: 'Service Plans', path: '/service-plans', icon: Package, permission: 'view-service-plans' },
  { name: 'Unregistered', path: '/unregistered-clients', icon: Wifi, permission: 'view-customers' },
  { name: 'Tickets', path: '/tickets', icon: Ticket, permission: 'view-tickets' },
  { name: 'Operations Map', path: '/operations-map', icon: MapPinned, roles: ['super_admin', 'admin', 'office_admin', 'technician', 'collector', 'noc'] },
  { name: 'Facebook Automation', path: '/facebook-automation', icon: MessageCircle, roles: ['super_admin', 'admin', 'office_admin'] },
  { name: 'Mass SMS Advisory', path: '/sms-advisories', icon: MessageSquareText, roles: ['super_admin', 'admin', 'office_admin'] },
  { name: 'Network Devices', path: '/network-devices', icon: Network, permission: 'view-routers' },
  { name: 'Config ONU', path: '/config-onu', icon: SlidersHorizontal, roles: ['super_admin'] },
  { name: 'Cybersecurity', path: '/cybersecurity', icon: ShieldCheck, roles: ['super_admin', 'admin', 'noc'] },
  { name: 'RADIUS / IPoE', path: '/radius-ipoe', icon: Radio, roles: ['super_admin', 'admin'] },
  { name: 'WireGuard', path: '/wireguard', icon: Waypoints, roles: ['super_admin'] },
  { name: 'Device Controller', path: '/employee-device-controller', icon: MonitorSmartphone, roles: ['super_admin'] },
  { name: 'IP / ASN Lookup', path: '/ip-intelligence', icon: Globe2, roles: ['super_admin'] },
  { name: 'Logs & Reports', path: '/reports', icon: ClipboardList, permission: 'view-reports' },
  { name: 'Users', path: '/users', icon: Users, roles: ['super_admin'] },
  { name: 'Company Staff', path: '/tenant-staff', icon: Users, roles: ['tenant_admin'] },
  { name: 'Client Migration', path: '/super-admin/client-migrations', icon: Upload, roles: ['super_admin'] },
  { name: 'Install Staff App', path: '/install-staff-app', icon: Download, roles: ['super_admin', 'admin', 'cashier', 'office_admin', 'collector', 'technician', 'noc', 'accounting', 'viewer'] },
  { name: 'Subscription', path: '/subscription', icon: CreditCard, roles: ['tenant_admin'] },
  { name: 'Settings', path: '/settings', icon: Settings, permission: 'view-settings' },
];

export const Sidebar: React.FC<SidebarProps> = ({ isOpen, onClose, mobileMode = false }) => {
  const location = useLocation();
  const { user } = useAuth();
  const { theme, resolvedTheme, toggleTheme } = useTheme();
  const [branding, setBranding] = React.useState({ name: 'Solarnet Internet', logo_url: '' });
  const tenantWorkspace = window.location.hostname.toLowerCase() === 'app.solarnetportal.com';
  const tenantCanaryPaths = new Set(['/dashboard','/customers','/billing','/other-services','/operations','/staff-attendance','/staff-leave','/financial-monitoring','/service-plans','/unregistered-clients','/tickets','/sms-advisories','/network-devices','/reports','/install-staff-app','/subscription','/settings','/tenant-staff']);

  React.useEffect(() => {
    const loadBranding = (): void => {
      void customerPortalService.getBranding().then(setBranding).catch(() => undefined);
    };
    const updateBranding = (event: Event): void => {
      const branding = (event as CustomEvent<CompanyBranding>).detail;
      if (branding) setBranding(branding);
    };

    loadBranding();
    window.addEventListener('solarnet:branding-changed', updateBranding);
    return () => window.removeEventListener('solarnet:branding-changed', updateBranding);
  }, []);

  const hasRole = (role: string): boolean => user?.role === role || user?.roles?.some((item) => typeof item === 'string' ? item === role : item.name === role) || false;
  const hasPermission = (permission?: string, roles?: string[]): boolean =>
    (!permission || user?.permissions?.includes(permission) || false) && (!roles || roles.some(hasRole));

  return (
    <>
      {isOpen && <div className={`fixed inset-0 z-40 bg-black/50 backdrop-blur-[1px] ${mobileMode ? '' : 'lg:hidden'}`} onClick={onClose} />}

      <aside
        className={`fixed top-0 left-0 z-50 flex h-full w-[min(18rem,calc(100vw-1rem))] flex-col border-r border-border bg-card shadow-2xl transition-transform duration-300 ease-in-out ${mobileMode ? '' : 'lg:w-64 lg:shadow-none'} ${
          isOpen ? 'translate-x-0' : '-translate-x-full'
        } ${mobileMode ? '' : 'lg:translate-x-0'}`}
      >
        <div className="flex h-16 items-center justify-between border-b border-border px-4">
          <Link to="/dashboard" className="flex min-w-0 items-center gap-3">
            <img src="/solarnet-company-logo-192.png?v=20261015-official" alt={branding.name} className="h-9 w-9 shrink-0 object-contain" />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold tracking-tight text-foreground">{branding.name}</p>
              <p className="text-[10px] font-medium uppercase tracking-[0.18em] text-muted-foreground">{tenantWorkspace ? 'Tenant workspace' : 'Billing'}</p>
            </div>
          </Link>
          <button onClick={onClose} className="rounded-md p-2 hover:bg-secondary lg:hidden" aria-label="Close navigation">
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto overscroll-contain p-3 sm:p-4">
          {navItems.filter((item) => (!tenantWorkspace || tenantCanaryPaths.has(item.path)) && (!hasRole('technician')
            || item.path === '/dashboard'
            || item.path === '/operations-map'
            || item.path === '/install-staff-app'
            || (hasRole('collector') && item.path === '/remittances'))).map((item) => {
            if (!hasPermission(item.permission, item.roles)) return null;
            const Icon = item.icon;
            const active = location.pathname === item.path || location.pathname.startsWith(`${item.path}/`);
            const label = item.path === '/remittances' && hasRole('collector')
              ? 'Collection Desk'
              : item.name;

            return (
              <Link
                key={item.path}
                to={item.path}
                onClick={onClose}
                className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                  active
                    ? 'bg-primary text-primary-foreground shadow-sm hover:bg-primary/90'
                    : 'text-foreground hover:bg-secondary'
                }`}
              >
                <span className={`flex h-8 w-8 items-center justify-center rounded-lg ${
                  active ? 'bg-primary-foreground/15' : 'bg-secondary'
                }`}>
                  <Icon className="h-4 w-4" strokeWidth={1.8} />
                </span>
                <span className="min-w-0 flex-1 truncate">{label}</span>
                {tenantWorkspace && item.tenantBadge && <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${active ? 'bg-primary-foreground/20 text-primary-foreground' : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200'}`}>{item.tenantBadge}</span>}
              </Link>
            );
          })}
        </nav>

        <div className="space-y-2 border-t border-border p-4">
          <button
            onClick={toggleTheme}
            className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-foreground transition-colors hover:bg-secondary"
            title="Switch between Light, Dark, and System theme"
            aria-label={`Theme: ${theme}. Switch theme`}
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-secondary/70">
              {theme === 'system' ? <Monitor className="h-4 w-4" strokeWidth={1.8} /> : resolvedTheme === 'dark' ? <Moon className="h-4 w-4" strokeWidth={1.8} /> : <Sun className="h-4 w-4" strokeWidth={1.8} />}
            </span>
            <span>{theme === 'system' ? `System Mode (${resolvedTheme})` : theme === 'dark' ? 'Dark Mode' : 'Light Mode'}</span>
          </button>

          <div className="px-3 py-2 text-sm text-muted-foreground">
            <p className="truncate font-medium text-foreground">{user?.name}</p>
            <p className="truncate">{user?.email}</p>
          </div>
        </div>
      </aside>
    </>
  );
};
