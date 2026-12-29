import React, { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { Bell, ChevronDown, Menu, X } from 'lucide-react';
import type { GlobalStatus } from '@vigilante/shared';
import { useAuth } from '../../context/AuthContext';
import { apiRequest } from '../../lib/api';
import { recent } from '../../lib/format';
import { toggleTheme } from '../../lib/theme';
import { OwlLogo } from '../brand/OwlLogo';

interface AppShellProps {
  children: React.ReactNode;
}

const STATUS: Record<GlobalStatus, string | null> = {
  idle: null,
  running: 'Shift running',
  paused: 'Shift stopping',
  needs_you: 'Needs you',
};

const PAGES = [
  { to: '/dashboard', label: 'Dashboard' },
  { to: '/repositories', label: 'Repositories' },
  { to: '/night-shifts', label: 'Shifts' },
  { to: '/pull-requests', label: 'Pull requests' },
  { to: '/reports', label: 'Reports' },
];
const MORE = [
  { to: '/settings', label: 'Settings' },
  { to: '/developer-mode', label: 'Developer mode' },
  { to: '/help', label: 'Help' },
];
const SITE = [
  { to: '/#how-it-works', label: 'How it works' },
  { to: '/#safety', label: 'Safety' },
  { to: '/#faq', label: 'Questions' },
];

const MENU_ITEM = 'block w-full rounded px-3 py-2 text-left hover:bg-line';

export const AppShell: React.FC<AppShellProps> = ({ children }) => {
  const { user, globalStatus, unreadNotifications, refreshSession, logout, logoutAll } =
    useAuth();
  const navigate = useNavigate();
  const controls = useRef<HTMLDivElement>(null);

  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [notifList, setNotifList] = useState<
    Array<{ id: string; title: string; body: string; readAt: string | null; createdAt: string }>
  >([]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileOpen(false);
        setNotifOpen(false);
        setAccountOpen(false);
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (controls.current?.contains(e.target as Node)) return;
      setNotifOpen(false);
      setAccountOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, []);

  const openNotifications = async () => {
    const next = !notifOpen;
    setMobileOpen(false);
    setNotifOpen(next);
    setAccountOpen(false);
    if (next && user) {
      try {
        const res = await apiRequest<{
          notifications: Array<{
            id: string;
            title: string;
            body: string;
            readAt: string | null;
            createdAt: string;
          }>;
        }>('/api/notifications');
        setNotifList(res.notifications);
      } catch {
        setNotifList([]);
      }
    }
  };

  const markAllRead = async () => {
    await apiRequest('/api/notifications/read-all', { method: 'POST', body: '{}' });
    setNotifList((prev) => prev.map((n) => ({ ...n, readAt: new Date().toISOString() })));
    await refreshSession();
  };

  const handleDeleteAccount = async () => {
    const confirmed = window.confirm(
      'Permanently delete your Vigilante account and all repositories, keys, shifts, and reports?',
    );
    if (!confirmed) return;
    try {
      await apiRequest('/api/auth/account', { method: 'DELETE' });
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'The account could not be deleted.');
      return;
    }
    await refreshSession();
    navigate('/');
  };

  const status = STATUS[globalStatus];
  const closeAll = () => {
    setMobileOpen(false);
    setNotifOpen(false);
    setAccountOpen(false);
  };
  const leave = async (how: () => Promise<void>) => {
    closeAll();
    await how();
    navigate('/');
  };

  return (
    <div className="flex min-h-screen flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded focus:bg-fill focus:px-4 focus:py-2 focus:font-semibold focus:text-on-fill"
      >
        Skip to main content
      </a>

      <header className="sticky top-0 z-30 bg-page">
        <div className="mx-auto flex max-w-[1360px] items-center gap-x-8 px-[clamp(20px,4vw,56px)] py-2.5">
          <Link to={user ? '/dashboard' : '/'} onClick={closeAll} className="flex shrink-0 items-center gap-2.5">
            <OwlLogo part="head" className="h-[34px] w-[34px]" />
            <span className="font-wide text-[21px]">Vigilante</span>
          </Link>

          <nav aria-label="Main" className="hidden flex-1 items-center gap-7 lg:flex">
            {user
              ? PAGES.map(({ to, label }) => (
                  <NavLink key={to} to={to} className="nav-link">
                    {label}
                  </NavLink>
                ))
              : SITE.map(({ to, label }) => (
                  <a key={to} href={to} className="nav-link">
                    {label}
                  </a>
                ))}
          </nav>

          <div ref={controls} className="relative ml-auto flex shrink-0 items-center gap-2">
            {user && status && (
              <Link
                to="/night-shifts"
                className={`mr-2 hidden items-center gap-2 font-medium sm:flex ${globalStatus === 'needs_you' ? 'text-need' : 'text-gold'}`}
              >
                <span
                  aria-hidden="true"
                  className={`h-2.5 w-2.5 rounded-full ${globalStatus === 'needs_you' ? 'bg-need' : 'bg-fill'} ${globalStatus === 'running' ? 'animate-pulse' : ''}`}
                />
                {status}
              </Link>
            )}

            <button
              type="button"
              aria-label="Switch between dark and light"
              onClick={(e) => {
                const box = e.currentTarget.getBoundingClientRect();
                toggleTheme({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
              }}
              className="icon-btn"
            >
              <svg width="19" height="19" viewBox="0 0 20 20" aria-hidden="true" className="theme-mark">
                <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="1.8" />
                <path d="M10 2a8 8 0 0 1 0 16Z" fill="currentColor" />
              </svg>
            </button>

            {!user && (
              <>
                <Link to="/login" className="btn btn-quiet hidden sm:inline-flex">
                  Log in
                </Link>
                <Link to="/signup" className="btn btn-gold hidden sm:inline-flex">
                  Get started
                </Link>
              </>
            )}

            {user && (
              <>
                <button
                  type="button"
                  aria-label={unreadNotifications > 0 ? `Notifications, ${unreadNotifications} new` : 'Notifications'}
                  aria-expanded={notifOpen}
                  onClick={() => void openNotifications()}
                  className="icon-btn relative"
                >
                  <Bell className="h-[18px] w-[18px]" />
                  {unreadNotifications > 0 && (
                    <span className="absolute -right-1.5 -top-1.5 grid h-5 min-w-5 place-items-center rounded-full bg-fill px-1 text-[13px] font-bold leading-none text-on-fill">
                      {unreadNotifications}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  aria-expanded={accountOpen}
                  onClick={() => {
                    setAccountOpen((open) => !open);
                    setNotifOpen(false);
                    setMobileOpen(false);
                  }}
                  className="btn btn-quiet hidden px-4 sm:inline-flex"
                >
                  <span className="max-w-[140px] truncate">{user.githubUsername || user.displayName}</span>
                  <ChevronDown className="h-4 w-4" />
                </button>
              </>
            )}

            <button
              type="button"
              aria-label={mobileOpen ? 'Close the menu' : 'Open the menu'}
              aria-expanded={mobileOpen}
              onClick={() => {
                setMobileOpen((open) => !open);
                setNotifOpen(false);
                setAccountOpen(false);
              }}
              className="icon-btn lg:hidden"
            >
              {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>

            {notifOpen && (
              <section aria-label="Notifications" className="popover w-[min(380px,calc(100vw-40px))]">
                <div className="flex items-center justify-between gap-3 px-3 py-2">
                  <h2 className="font-title text-lg font-semibold">Notifications</h2>
                  {notifList.some((n) => !n.readAt) && (
                    <button type="button" onClick={() => void markAllRead()} className="link">
                      Mark all as read
                    </button>
                  )}
                </div>
                <div className="max-h-[60vh] overflow-y-auto">
                  {notifList.length === 0 ? (
                    <p className="px-3 pb-4 pt-1 text-soft">Nothing yet. You hear from Vigilante when a shift ends or needs you.</p>
                  ) : (
                    notifList.map((n) => (
                      <div key={n.id} className={`rounded px-3 py-2.5 ${n.readAt ? 'text-soft' : 'bg-page'}`}>
                        <div className="flex justify-between gap-3">
                          <strong className="font-semibold">{n.title}</strong>
                          <time dateTime={n.createdAt} className="shrink-0 text-sm text-soft">
                            {recent(n.createdAt)}
                          </time>
                        </div>
                        <p className="mt-0.5 text-sm text-soft">{n.body}</p>
                      </div>
                    ))
                  )}
                </div>
              </section>
            )}

            {user && (accountOpen || mobileOpen) && (
              <div className="popover w-[min(280px,calc(100vw-40px))]">
                {mobileOpen && (
                  <nav aria-label="Main" className="mb-2 border-b border-line pb-2 lg:hidden">
                    {PAGES.map(({ to, label }) => (
                      <NavLink key={to} to={to} onClick={closeAll} className={({ isActive }) => `${MENU_ITEM} ${isActive ? 'font-semibold text-gold' : ''}`}>
                        {label}
                      </NavLink>
                    ))}
                  </nav>
                )}
                <div className="px-3 py-2">
                  <div className="font-semibold">{user.displayName}</div>
                  <div className="truncate text-sm text-soft">{user.email || user.githubUsername}</div>
                </div>
                {MORE.map(({ to, label }) => (
                  <Link key={to} to={to} onClick={closeAll} className={MENU_ITEM}>
                    {label}
                  </Link>
                ))}
                <div className="mt-2 border-t border-line pt-2">
                  <button type="button" onClick={() => void leave(logout)} className={MENU_ITEM}>
                    Log out
                  </button>
                  <button type="button" onClick={() => void leave(logoutAll)} className={MENU_ITEM}>
                    Log out on all devices
                  </button>
                  <button type="button" onClick={() => void handleDeleteAccount()} className={`${MENU_ITEM} text-need`}>
                    Delete account and data
                  </button>
                </div>
              </div>
            )}

            {!user && mobileOpen && (
              <nav aria-label="Main" className="popover w-60 lg:hidden">
                {SITE.map(({ to, label }) => (
                  <a key={to} href={to} onClick={closeAll} className={MENU_ITEM}>
                    {label}
                  </a>
                ))}
                <div className="mt-2 grid gap-2 border-t border-line p-2 sm:hidden">
                  <Link to="/login" onClick={closeAll} className="btn btn-quiet">
                    Log in
                  </Link>
                  <Link to="/signup" onClick={closeAll} className="btn btn-gold">
                    Get started
                  </Link>
                </div>
              </nav>
            )}
          </div>
        </div>
      </header>

      <main id="main-content" tabIndex={-1} className="flex-1 outline-none">
        {children}
      </main>
    </div>
  );
};
