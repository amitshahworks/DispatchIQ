import { useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';

import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import {
  IconChevronLeft,
  IconDeadLetter,
  IconJobs,
  IconKey,
  IconMenu,
  IconMetrics,
  IconOverview,
  IconWorkers,
} from './Icons.jsx';

export function AppShell() {
  const { user, isAdmin, logout } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();

  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  const userNav = [
    { to: '/', label: 'Overview', icon: IconOverview, end: true },
    { to: '/jobs', label: 'Jobs', icon: IconJobs },
    { to: '/dead-letter', label: 'Dead Letter Queue', icon: IconDeadLetter },
    { to: '/api-keys', label: 'API Keys', icon: IconKey },
  ];

  const adminNav = [
    { to: '/admin/metrics', label: 'Metrics & Analytics', icon: IconMetrics },
    { to: '/admin/workers', label: 'Workers', icon: IconWorkers },
  ];

  async function handleLogout() {
    await logout();
    toast.info('Signed out', 'Your session has been cleared.');
    navigate('/login', { replace: true });
  }

  const renderNavLink = (item) => {
    const Icon = item.icon;
    return (
      <NavLink
        key={item.to}
        to={item.to}
        end={item.end}
        onClick={() => setMobileOpen(false)}
        className={({ isActive }) =>
          `flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition ${
            isActive
              ? 'bg-indigo-500/15 text-indigo-300 ring-1 ring-inset ring-indigo-500/30'
              : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-100'
          }`
        }
      >
        <Icon className="h-4 w-4 shrink-0" />
        {!collapsed ? <span className="truncate">{item.label}</span> : null}
      </NavLink>
    );
  };

  return (
    <div className="flex min-h-screen bg-[#090b10] text-slate-200">
      {/* Mobile overlay */}
      {mobileOpen ? (
        <div
          className="fixed inset-0 z-30 bg-black/60 lg:hidden"
          onClick={() => setMobileOpen(false)}
        />
      ) : null}

      {/* Sidebar */}
      <aside
        aria-label="Primary navigation"
        className={`fixed inset-y-0 left-0 z-40 flex flex-col border-r border-slate-800/80 bg-[#0d1017] transition-all duration-150 lg:static ${
          collapsed ? 'w-16' : 'w-60'
        } ${mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}`}
      >
        <div className="flex h-14 items-center justify-between border-b border-slate-800/80 px-3.5">
          <div className="flex items-center gap-2.5 overflow-hidden">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-indigo-600 font-mono text-xs font-bold text-white">
              DQ
            </span>
            {!collapsed ? (
              <span className="truncate text-sm font-semibold tracking-tight text-slate-100">
                DispatchIQ
              </span>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="hidden rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 lg:inline-flex"
          >
            <IconChevronLeft
              className={`h-4 w-4 transition-transform ${collapsed ? 'rotate-180' : ''}`}
            />
          </button>
        </div>

        <nav className="flex-1 space-y-6 overflow-y-auto px-2.5 py-4">
          <div className="space-y-1">
            {!collapsed ? (
              <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Workspace
              </p>
            ) : null}
            {userNav.map(renderNavLink)}
          </div>

          {isAdmin ? (
            <div className="space-y-1">
              {!collapsed ? (
                <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Administration
                </p>
              ) : null}
              {adminNav.map(renderNavLink)}
            </div>
          ) : null}
        </nav>

        <div className="border-t border-slate-800/80 p-3">
          {!collapsed ? (
            <div className="mb-2.5 rounded-lg border border-slate-800/80 bg-[#10141d] px-3 py-2">
              <p className="truncate text-xs font-medium text-slate-200">{user?.email}</p>
              <p className="mt-0.5 font-mono text-[11px] text-indigo-400">{user?.role}</p>
            </div>
          ) : null}
          <button
            type="button"
            onClick={handleLogout}
            className="flex w-full items-center justify-center rounded-lg border border-slate-700/80 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800 hover:text-white"
          >
            {collapsed ? 'Out' : 'Sign out'}
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-slate-800/80 bg-[#090b10]/90 px-4 backdrop-blur sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
              className="rounded-md p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 lg:hidden"
            >
              <IconMenu />
            </button>
            <span className="text-xs font-medium text-slate-400">
              PostgreSQL Distributed Job Queue
            </span>
          </div>

          <div className="flex items-center gap-3 text-xs">
            <span className="hidden rounded-md border border-slate-800 bg-[#0d1017] px-2.5 py-1 text-slate-400 sm:inline-block">
              MVP Handlers: <strong className="font-medium text-slate-200">Simulated</strong>
            </span>
            <span className="rounded-md border border-slate-800 bg-[#0d1017] px-2.5 py-1 font-mono text-[11px] text-slate-300">
              {user?.role}
            </span>
          </div>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
