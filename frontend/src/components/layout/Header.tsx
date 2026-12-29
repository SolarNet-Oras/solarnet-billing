import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';

interface HeaderProps {
  onMenuClick: () => void;
  title?: string;
  subtitle?: string;
  mobileMode?: boolean;
}

export const Header: React.FC<HeaderProps> = ({ onMenuClick, title = 'Network Operations Center', subtitle, mobileMode = false }) => {
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const [online, setOnline] = useState<boolean>(() => typeof navigator === 'undefined' || navigator.onLine);
  const userMenu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const closeMenu = (event: MouseEvent) => {
      if (userMenu.current && !userMenu.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', closeMenu);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeMenu);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, []);

  useEffect(() => {
    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const handleLogout = async (): Promise<void> => {
    setMenuOpen(false);
    await logout();
    navigate('/login');
  };

  const goTo = (path: string): void => {
    setMenuOpen(false);
    navigate(path);
  };

  const primaryRole = user?.roles?.[0];
  const roleLabel = typeof primaryRole === 'string' ? primaryRole : primaryRole?.display_name || primaryRole?.name || 'User';

  return (
    <header className="sticky top-0 z-30 h-16 border-b border-border bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/85">
      <div className="flex h-full min-w-0 items-center justify-between gap-2 px-3 sm:gap-4 sm:px-5 lg:px-6">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <button
            type="button"
            onClick={onMenuClick}
            className={`rounded-lg p-2 text-foreground transition-colors hover:bg-secondary focus:outline-none focus:ring-2 focus:ring-primary ${mobileMode ? '' : 'lg:hidden'}`}
            aria-label="Open navigation"
          >
            <svg className="h-5 w-5 sm:h-6 sm:w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>

          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold leading-tight text-foreground sm:text-base">{title}</h2>
            {subtitle && <p className={`mt-0.5 max-w-xl truncate text-xs text-muted-foreground ${mobileMode ? 'hidden' : 'hidden sm:block'}`}>{subtitle}</p>}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2 sm:gap-3">
          <div className="hidden max-w-[13rem] text-right md:block">
            <p className="truncate text-sm font-medium text-foreground">{user?.name}</p>
            <p className="truncate text-xs text-muted-foreground">{roleLabel}</p>
          </div>

          <div ref={userMenu} className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((open) => !open)}
              className="solar-profile-avatar flex h-9 w-9 aspect-square shrink-0 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 sm:h-10 sm:w-10"
              aria-label="Open account menu"
              aria-expanded={menuOpen}
            >
              {user?.profile_photo_url ? (
                <img src={user.profile_photo_url} alt="" className="solar-profile-avatar-image h-full w-full aspect-square rounded-full object-cover" />
              ) : (
                user?.name?.charAt(0).toUpperCase() || 'U'
              )}
            </button>
            <span
              className={`pointer-events-none absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-card ${online ? 'bg-emerald-500' : 'bg-rose-500'}`}
              title={online ? 'Online' : 'Offline — cached field work remains available'}
              aria-label={online ? 'Online' : 'Offline'}
            />

            <div
              className={`absolute right-0 mt-2 w-52 origin-top-right rounded-lg border border-border bg-card p-1 shadow-xl transition ${
                menuOpen ? 'visible scale-100 opacity-100' : 'invisible scale-95 opacity-0'
              }`}
            >
              <div className={`${mobileMode ? '' : 'md:hidden'} border-b border-border px-3 py-2`}>
                <p className="truncate text-sm font-medium text-foreground">{user?.name}</p>
                <p className="truncate text-xs text-muted-foreground">{roleLabel}</p>
              </div>
              <button type="button" onClick={() => goTo('/profile')} className="w-full rounded-md px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-secondary">
                Profile
              </button>
              <button type="button" onClick={() => goTo('/settings')} className="w-full rounded-md px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-secondary">
                Settings
              </button>
              <hr className="my-1 border-border" />
              <button type="button" onClick={handleLogout} className="w-full rounded-md px-3 py-2 text-left text-sm text-red-600 transition-colors hover:bg-secondary">
                Log out
              </button>
            </div>
          </div>
        </div>
      </div>
    </header>
  );
};
