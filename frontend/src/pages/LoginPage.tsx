import React, { useEffect, useState } from 'react';
import { useNavigate, Link, useLocation } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import customerPortalService from '@/services/customerPortalService';
import FiberOpticBackground from '@/components/FiberOpticBackground';
import { Eye, EyeOff } from 'lucide-react';

const REMEMBERED_STAFF_EMAIL_KEY = 'solarnet-remembered-staff-email';
const isInstalledStaffApp = (): boolean => typeof window !== 'undefined'
  && (window.matchMedia('(display-mode: standalone)').matches
    || (window.navigator as Navigator & { standalone?: boolean }).standalone === true);

const LoginPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const attendanceLogin = location.pathname.startsWith('/attendance-app/');
  const billingLogin = window.location.hostname.toLowerCase() === 'billing.solarnetportal.com';
  const { login, user: authenticatedUser, loading: authLoading } = useAuth();
  const [branding, setBranding] = useState({ name: 'Solarnet Internet', logo_url: '' });
  
  const [formData, setFormData] = useState({
    email: '',
    password: '',
  });
  const [error, setError] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  // An installed phone app needs a durable session: Android/iOS may create a
  // fresh sessionStorage container each time the PWA is opened. The checkbox
  // remains visible so the user can turn this off on shared devices.
  const [rememberSignIn, setRememberSignIn] = useState<boolean>(() => isInstalledStaffApp());
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [online, setOnline] = useState<boolean>(() => typeof navigator === 'undefined' || navigator.onLine);

  useEffect(() => {
    void customerPortalService.getBranding().then(setBranding).catch(() => undefined);
    const rememberedEmail = window.localStorage.getItem(REMEMBERED_STAFF_EMAIL_KEY);
    if (rememberedEmail) {
      setFormData((current) => ({ ...current, email: rememberedEmail }));
      setRememberSignIn(true);
    }
    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    if (attendanceLogin || authLoading || !authenticatedUser) return;
    const isCollector = authenticatedUser.role === 'collector'
      || authenticatedUser.roles?.some((role) => typeof role === 'string' ? role === 'collector' : role.name === 'collector');
    const requestedReturn = (location.state as { returnTo?: unknown } | null)?.returnTo;
    const safeReturn = typeof requestedReturn === 'string'
      && requestedReturn.startsWith('/')
      && !requestedReturn.startsWith('//')
      ? requestedReturn
      : null;
    navigate(safeReturn || (isCollector ? '/remittances' : '/dashboard'), { replace: true });
  }, [attendanceLogin, authLoading, authenticatedUser, location.state, navigate]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>): void => {
    setFormData({
      ...formData,
      [e.target.name]: e.target.value,
    });
    setError('');
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const signedInUser = await login({ ...formData, remember: rememberSignIn });
      if (rememberSignIn) window.localStorage.setItem(REMEMBERED_STAFF_EMAIL_KEY, formData.email.trim().toLowerCase());
      else window.localStorage.removeItem(REMEMBERED_STAFF_EMAIL_KEY);
      const isCollector = signedInUser.role === 'collector' || signedInUser.roles?.some((role) => typeof role === 'string' ? role === 'collector' : role.name === 'collector');
      const requestedReturn = (location.state as { returnTo?: unknown } | null)?.returnTo;
      const safeReturn = typeof requestedReturn === 'string'
        && requestedReturn.startsWith('/')
        && !requestedReturn.startsWith('//')
        ? requestedReturn
        : null;
      navigate(safeReturn || (isCollector ? '/remittances' : '/dashboard'), { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden p-4">
      <FiberOpticBackground />
      <div className="relative z-10 w-full max-w-md">
        {/* Header */}
        <div className="text-center mb-8">
          <img src="/solarnet-company-logo-192.png?v=20261015-official" alt={branding.name} className="mx-auto mb-4 h-16 w-16 object-contain" />
          <h1 className="mb-2 text-3xl font-bold text-white">{attendanceLogin ? 'SolarNet Attendance' : branding.name}</h1>
          <p className="text-slate-200">
            {attendanceLogin ? 'Super Administrator kiosk authorization' : 'Sign in to your account'}
          </p>
        </div>

        {/* Login Form */}
        <div className="rounded-2xl border border-white/40 bg-card/95 p-8 shadow-2xl backdrop-blur-xl">
          <form onSubmit={handleSubmit} autoComplete="on" className="space-y-6">
            {/* Error Alert */}
            {error && (
              <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-md p-4">
                <p className="text-sm text-red-800 dark:text-red-200">{error}</p>
              </div>
            )}
            {!online && (
              <div className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                Offline. Collectors and technicians can sign in here only after this device has completed a successful online sign-in.
              </div>
            )}

            {/* Email Field */}
            <div>
              <label htmlFor="email" className="block text-sm font-medium text-foreground mb-2">
                Email Address
              </label>
              <input
                type="email"
                id="email"
                name="email"
                value={formData.email}
                onChange={handleChange}
                required
                className="w-full px-4 py-2 border border-input rounded-md bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                placeholder="you@company.com"
                autoComplete="username"
              />
            </div>

            {/* Password Field */}
            <div>
              <label htmlFor="password" className="block text-sm font-medium text-foreground mb-2">
                Password
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  id="password"
                  name="password"
                  value={formData.password}
                  onChange={handleChange}
                  required
                  className="w-full rounded-md border border-input bg-background px-4 py-2 pr-12 text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                  placeholder="••••••••"
                  autoComplete="current-password"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((visible) => !visible)}
                  className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-muted-foreground hover:text-foreground"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                >
                  {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                </button>
              </div>
            </div>

            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-muted/35 p-3 text-sm text-foreground">
              <input
                type="checkbox"
                name="remember"
                checked={rememberSignIn}
                onChange={(event) => setRememberSignIn(event.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
              />
              <span>
                <span className="block font-medium">Remember sign-in and enable offline access</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">After one successful online sign-in, collectors and technicians can reopen this app without internet for up to 12 hours. SolarNet never stores the password.</span>
              </span>
            </label>

            {/* Submit Button */}
            <button
              type="submit"
              disabled={loading}
              className="w-full bg-primary text-primary-foreground py-2 px-4 rounded-md font-medium hover:opacity-90 transition-opacity disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? 'Signing in...' : 'Sign In'}
            </button>
          </form>

          {!attendanceLogin && <div className="mt-6 text-center">
            <Link to="/forgot-password" className="text-sm font-medium text-primary hover:underline">Forgot your password?</Link>
            {!billingLogin && <p className="mt-2 text-xs text-muted-foreground">Need a staff account? <Link to="/staff-signup" className="font-medium text-primary hover:underline">Submit a signup request</Link>.</p>}
          </div>}
        </div>

        {/* Footer */}
        <div className="mt-8 text-center">
          <p className="text-xs text-slate-300">
            Secure staff authentication and role-based access
          </p>
        </div>
      </div>
    </div>
  );
};

export default LoginPage;
