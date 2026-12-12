'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { AnimatePresence, motion } from 'framer-motion';
import {
  FileText,
  LogOut,
  Menu,
  MessageSquareText,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  Upload,
  X,
} from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { CommandPalette } from '@/components/CommandPalette';
import { apiFetch } from '@/lib/api';
import type { DocumentItem } from '@/lib/types';

interface WorkspaceShellProps {
  email: string;
  children: ReactNode;
  sidebarExtra?: ReactNode;
  onUploadClick?: () => void;
  onOpenSettings?: () => void;
  needsApiKey?: boolean;
  mobileHeaderTitle?: string;
  mobileHeaderRight?: ReactNode;
  docCount?: number;
  documents?: DocumentItem[];
}

export function WorkspaceShell({
  email,
  children,
  sidebarExtra,
  onUploadClick,
  onOpenSettings,
  needsApiKey = false,
  mobileHeaderTitle,
  mobileHeaderRight,
  docCount,
  documents,
}: WorkspaceShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [pathname]);

  // Global Ctrl+K / Cmd+K shortcut for Command Palette
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.key === 'Escape' && mobileMenuOpen) {
        setMobileMenuOpen(false);
      }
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

      <div className="space-y-2 px-3 pb-3">
        {onUploadClick ? (
          <button
            type="button"
            onClick={() => {
              setMobileMenuOpen(false);
              onUploadClick();
            }}
            className="flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[13px] font-medium text-[var(--text-primary)] shadow-2xs transition-all hover:border-[var(--border-strong)] hover:bg-[#fcfbfa] active:scale-[0.98]"
          >
            <Upload className="h-3.5 w-3.5 text-[var(--accent)]" />
            Upload Document
          </button>
        ) : (
          <Link
            href="/documents"
            className="flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[13px] font-medium text-[var(--text-primary)] shadow-2xs transition-all hover:border-[var(--border-strong)] hover:bg-[#fcfbfa] active:scale-[0.98]"
          >
            <Upload className="h-3.5 w-3.5 text-[var(--accent)]" />
            Upload Document
          </Link>
        )}

        <button
          type="button"
          onClick={() => {
            setMobileMenuOpen(false);
            setPaletteOpen(true);
          }}
          className="flex h-8 w-full items-center justify-between rounded-lg border border-transparent bg-[var(--bg-hover)]/65 px-2.5 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--border-default)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
        >
          <span className="inline-flex items-center gap-2">
            <Search className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            Quick jump…
          </span>
          <kbd className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
            Ctrl K
          </kbd>
        </button>
      </div>

      <nav aria-label="Workspace navigation" className="space-y-1 px-3">
        {navItems.map((item) => {
          const active = pathname === item.href;
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`relative flex h-9 items-center justify-between rounded-lg px-3 text-[13.5px] font-medium transition-colors ${
                active
                  ? 'text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              {active && (
                <motion.span
                  layoutId={isMobile ? 'mobile-nav-pill' : 'desktop-nav-pill'}
                  transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                  className="absolute inset-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xs"
                />
              )}
              <span className="relative z-10 flex items-center gap-2.5">
                <Icon
                  className={`h-4 w-4 ${
                    active ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
                  }`}
                />
                {item.label}
              </span>
              {typeof item.badge === 'number' && (
                <span className="relative z-10 rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                  {item.badge}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      <div className="vl-scroll mt-4 flex-1 overflow-y-auto px-3 pb-3">
        {sidebarExtra}
      </div>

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
          <div className="flex shrink-0 items-center gap-1">
            {onOpenSettings && (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onOpenSettings();
                }}
                title="AI settings"
                aria-label="AI settings"
                className="group relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-[0.94]"
              >
                <Settings className="h-4 w-4 transition-transform duration-300 group-hover:rotate-45" />
                {needsApiKey && (
                  <span
                    aria-hidden="true"
                    className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-[var(--bg-sidebar)]"
                  />
                )}
              </button>
            )}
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
    </div>
  );

  return (
    <div className="flex h-screen w-full overflow-hidden bg-[var(--bg-canvas)]">
      <motion.aside
        animate={{ width: sidebarCollapsed ? 56 : 256 }}
        transition={{ type: 'spring', stiffness: 360, damping: 34 }}
        className="hidden shrink-0 overflow-hidden border-r border-[var(--border-default)] bg-[var(--bg-sidebar)] lg:block"
      >
        {!sidebarCollapsed ? (
          <div className="h-full w-64">{sidebarContent(false)}</div>
        ) : (
          <div className="flex h-full w-14 flex-col items-center justify-between py-3">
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
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                aria-label="Quick command palette (Ctrl+K)"
                title="Quick jump (Ctrl+K)"
                className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Search className="h-4 w-4" />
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
            <div className="flex flex-col items-center gap-1.5">
              {onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  title="AI settings"
                  aria-label="AI settings"
                  className="group relative flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-[0.94]"
                >
                  <Settings className="h-4 w-4 transition-transform duration-300 group-hover:rotate-45" />
                  {needsApiKey && (
                    <span
                      aria-hidden="true"
                      className="absolute right-2 top-2 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-[var(--bg-sidebar)]"
                    />
                  )}
                </button>
              )}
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
            </div>
          </div>
        )}
      </motion.aside>

      <AnimatePresence>
        {mobileMenuOpen && (
          <motion.div
            key="mobile-nav-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-0 z-40 flex lg:hidden"
            role="dialog"
            aria-modal="true"
            aria-label="Navigation menu"
          >
            <div
              className="fixed inset-0 bg-[#1c1917]/40 backdrop-blur-[2px]"
              onClick={() => setMobileMenuOpen(false)}
            />
            <motion.div
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ type: 'spring', stiffness: 360, damping: 34 }}
              className="relative z-10 h-full w-72 max-w-[85vw] border-r border-[var(--border-default)] shadow-xl"
            >
              {sidebarContent(true)}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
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
          <div className="flex shrink-0 items-center gap-1.5">
            {onOpenSettings && (
              <button
                type="button"
                onClick={onOpenSettings}
                title="AI settings"
                aria-label="AI settings"
                className="relative flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
              >
                <Settings className="h-4 w-4" />
                {needsApiKey && (
                  <span
                    aria-hidden="true"
                    className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-[var(--bg-surface)]"
                  />
                )}
              </button>
            )}
            {mobileHeaderRight}
          </div>
        </header>

        <div className="flex min-h-0 flex-1 overflow-hidden">{children}</div>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        documents={documents}
        onUploadClick={onUploadClick}
      />
    </div>
  );
}
