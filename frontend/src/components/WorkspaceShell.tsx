'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  FileText,
  LogOut,
  Menu,
  MessageSquareText,
  PanelLeftClose,
  PanelLeftOpen,
  Upload,
  X,
} from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { apiFetch } from '@/lib/api';

interface WorkspaceShellProps {
  email: string;
  children: ReactNode;
  sidebarExtra?: ReactNode;
  onUploadClick?: () => void;
  mobileHeaderTitle?: string;
  mobileHeaderRight?: ReactNode;
  docCount?: number;
}

export function WorkspaceShell({
  email,
  children,
  sidebarExtra,
  onUploadClick,
  mobileHeaderTitle,
  mobileHeaderRight,
  docCount,
}: WorkspaceShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileMenuOpen]);

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
    } finally {
      router.replace('/login');
    }
  }

  const initial = (email?.[0] ?? 'U').toUpperCase();

  const navItems = [
    {
      href: '/chat',
      label: 'Workspace',
      icon: MessageSquareText,
    },
    {
      href: '/documents',
      label: 'Documents',
      icon: FileText,
      badge: typeof docCount === 'number' ? docCount : undefined,
    },
  ];

  const sidebarContent = (isMobile = false) => (
    <div className="flex h-full flex-col bg-[var(--bg-sidebar)]">
      {/* Top brand row */}
      <div className="flex h-14 shrink-0 items-center justify-between px-4">
        <BrandMark href="/chat" subtitle="Document Intelligence" />
        {isMobile ? (
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Close navigation menu"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          >
            <X className="h-4 w-4" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setSidebarCollapsed(true)}
            aria-label="Collapse sidebar"
            title="Collapse sidebar"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <PanelLeftClose className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Primary Upload Shortcut */}
      <div className="px-3 pb-3">
        {onUploadClick ? (
          <button
            type="button"
            onClick={() => {
              setMobileMenuOpen(false);
              onUploadClick();
            }}
            className="flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[13px] font-medium text-[var(--text-primary)] shadow-2xs transition-colors hover:border-[var(--border-strong)] hover:bg-[#fcfbfa]"
          >
            <Upload className="h-3.5 w-3.5 text-[var(--accent)]" />
            Upload Document
          </button>
        ) : (
          <Link
            href="/documents"
            className="flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[13px] font-medium text-[var(--text-primary)] shadow-2xs transition-colors hover:border-[var(--border-strong)] hover:bg-[#fcfbfa]"
          >
            <Upload className="h-3.5 w-3.5 text-[var(--accent)]" />
            Upload Document
          </Link>
        )}
      </div>

      {/* Main Nav */}
      <nav aria-label="Workspace navigation" className="space-y-1 px-3">
        {navItems.map((item) => {
          const active = pathname === item.href;
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`flex h-9 items-center justify-between rounded-lg px-3 text-[13.5px] font-medium transition-colors ${
                active
                  ? 'border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <Icon
                  className={`h-4 w-4 ${
                    active ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
                  }`}
                />
                {item.label}
              </span>
              {typeof item.badge === 'number' && (
                <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                  {item.badge}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      {/* Optional contextual section (e.g., Active Context document checkboxes in Chat) */}
      <div className="vl-scroll mt-4 flex-1 overflow-y-auto px-3 pb-3">
        {sidebarExtra}
      </div>

      {/* User profile footer */}
      <div className="shrink-0 border-t border-[var(--border-default)] p-3">
        <div className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-xs font-semibold text-[var(--accent)] ring-1 ring-[var(--accent-border)]">
              {initial}
            </span>
            <span className="truncate text-xs font-medium text-[var(--text-primary)]" title={email}>
              {email}
            </span>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            disabled={loggingOut}
            title="Sign out"
            aria-label="Sign out"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex h-screen w-full overflow-hidden bg-[var(--bg-canvas)]">
      {/* Desktop Left Sidebar */}
      {!sidebarCollapsed ? (
        <aside className="hidden w-64 shrink-0 border-r border-[var(--border-default)] lg:block">
          {sidebarContent(false)}
        </aside>
      ) : (
        <aside className="hidden w-14 shrink-0 flex-col items-center justify-between border-r border-[var(--border-default)] bg-[var(--bg-sidebar)] py-3 lg:flex">
          <div className="flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={() => setSidebarCollapsed(false)}
              aria-label="Expand sidebar"
              title="Expand sidebar"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
            {navItems.map((item) => {
              const active = pathname === item.href;
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  title={item.label}
                  aria-label={item.label}
                  className={`flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${
                    active
                      ? 'border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--accent)] shadow-2xs'
                      : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                </Link>
              );
            })}
          </div>
          <button
            type="button"
            onClick={handleLogout}
            disabled={loggingOut}
            title={`Sign out (${email})`}
            aria-label="Sign out"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </aside>
      )}

      {/* Mobile Slide-Over Sidebar Drawer */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div
            className="fixed inset-0 bg-[#1c1917]/40 backdrop-blur-[1px]"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative z-10 h-full w-72 max-w-[85vw] border-r border-[var(--border-default)] shadow-xl">
            {sidebarContent(true)}
          </div>
        </div>
      )}

      {/* Main Content Column */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Mobile Top Bar (< lg) */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3 lg:hidden">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
            >
              <Menu className="h-5 w-5" />
            </button>
            <span className="truncate font-serif text-lg font-medium text-[var(--text-primary)]">
              {mobileHeaderTitle ?? 'ViralLens Docs'}
            </span>
          </div>
          {mobileHeaderRight && (
            <div className="flex shrink-0 items-center gap-1.5">{mobileHeaderRight}</div>
          )}
        </header>

        {/* Page Body */}
        <div className="flex min-h-0 flex-1 overflow-hidden">{children}</div>
      </div>
    </div>
  );
}
