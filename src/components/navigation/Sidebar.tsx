'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname, useRouter } from 'next/navigation';
import {
  Home,
  Music,
  Video,
  BookOpen,
  Mic,
  Users,
  Disc3,
  ListMusic,
  ShoppingBag,
  Sparkles,
  Heart,
  History,
  Radio,
  Library,
  Download,
  ShieldAlert,
  PanelLeftClose,
  PanelLeftOpen,
  HelpCircle,
  Info,
  Type,
  Sliders,
  FolderKanban,
  Compass,
  Share2,
  ExternalLink,
  X,
  LogOut,
  FileText,
  FileSignature,
  User as UserIcon,
  BarChart3,
  Sun,
  Moon,
} from 'lucide-react';
import { useAuth } from '@/lib/auth/AuthContext';
import { useAI } from '@/lib/ai/AIContext';
import { UserAvatar } from '@/components/navigation/UserAvatar';
import { usePWA } from '@/lib/pwa/PWAContext';
import { useSidebar } from '@/lib/navigation/SidebarContext';
import { useAccessibility } from '@/lib/accessibility/AccessibilityContext';
import { useTheme } from '@/lib/theme/ThemeContext';
import { BrandLogo } from '@/components/brand/BrandLogo';

interface NavItem {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
  isExternal?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { label: 'Home', href: '/', icon: Home },
  { label: 'Music', href: '/music', icon: Music },
  { label: 'Videos', href: '/videos', icon: Video },
  { label: 'Audiobooks', href: '/audiobooks', icon: BookOpen },
  { label: 'Podcasts', href: '/podcasts', icon: Mic },
  { label: 'Artists', href: '/artists', icon: Users },
  { label: 'Producers', href: '/producers', icon: Sliders },
  { label: 'Projects', href: '/projects', icon: FolderKanban },
  { label: 'Albums', href: '/albums', icon: Disc3 },
  { label: 'Playlists', href: '/playlists', icon: ListMusic },
  { label: 'DJChanceMix', href: '/djchancemix', icon: Disc3, badge: 'AI DJ' },
  { label: 'Brands & Collections', href: '/merch', icon: ShoppingBag, badge: 'By Members' },
  { label: 'The Fam... Famio', href: 'https://famio.us', icon: Share2, isExternal: true, badge: 'Social Media' },
  { label: 'AI Internet Radio', href: '/radio', icon: Radio, badge: 'LIVE' },
  { label: 'AI Voice Copilot', href: '/copilot', icon: Sparkles, badge: 'VOICE' },
];

const LIBRARY_ITEMS = [
  { label: 'Library', href: '/library', icon: Library },
  { label: 'Account Profile & Settings', href: '/profile', icon: UserIcon },
  { label: 'Creator Studio', href: '/studio', icon: Sparkles, badge: 'Studio' },
  { label: 'Favorites', href: '/library?tab=all', icon: Heart },
  { label: 'Listening History', href: '/library?tab=history', icon: History },
];

const INFO_ITEMS = [
  { label: 'Advertisement', href: '/advertisement', icon: Radio, badge: 'ChanceTEK' },
  { label: 'Membership Plans', href: '/membership', icon: Sparkles, badge: 'VIP' },
  { label: 'About Platform', href: '/about', icon: Compass },
  { label: 'Learn More', href: '/learn-more', icon: Info },
  { label: 'Support Center', href: '/support', icon: HelpCircle },
  { label: 'Terms of Service', href: '/terms', icon: FileText },
  { label: 'Privacy Policy', href: '/privacy', icon: ShieldAlert },
  { label: 'Artist Agreement', href: '/distribution-agreement', icon: FileSignature, badge: 'Sign' },
];

export const Sidebar: React.FC = () => {
  const pathname = usePathname();
  const router = useRouter();
  const { profile, isAdmin, signInAsDemo, signOut } = useAuth();
  const { openAI } = useAI();
  const { isInstallable, installPWA } = usePWA();
  const {
    isCollapsed,
    toggleSidebar,
    isMobileOpen,
    closeMobileSidebar,
    isMobileNavHidden,
    toggleMobileNavHidden,
    isMobilePlayerHidden,
    toggleMobilePlayerHidden,
  } = useSidebar();
  const { openModal: openAccessibilityModal, fontScale } = useAccessibility();
  const { theme, isLight, toggleTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  const [pendingHref, setPendingHref] = useState<string | null>(null);
  const navWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prefetchedSetRef = useRef<Set<string>>(new Set());
  const drawerTouchStartXRef = useRef<number | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    setPendingHref(null);
    if (navWatchdogRef.current) {
      clearTimeout(navWatchdogRef.current);
      navWatchdogRef.current = null;
    }
  }, [pathname]);

  const handleIntentPrefetch = useCallback(
    (href: string, isExternal?: boolean) => {
      if (isExternal || !href.startsWith('/') || prefetchedSetRef.current.has(href)) return;
      prefetchedSetRef.current.add(href);
      try {
        router.prefetch(href);
      } catch {
        /* ignore */
      }
    },
    [router]
  );

  const handleMenuNavigate = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>, href: string, isExternal?: boolean, fromMobileDrawer = false) => {
      if (isExternal) {
        if (fromMobileDrawer) closeMobileSidebar();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
        return;
      }
      e.preventDefault();

      const targetPathOnly = href.split('?')[0];
      const currentFull =
        typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : pathname;

      if (currentFull === href || (pathname === href && !href.includes('?'))) {
        setPendingHref(null);
        if (fromMobileDrawer) closeMobileSidebar();
        return;
      }

      setPendingHref(href);
      if (fromMobileDrawer) {
        setTimeout(() => closeMobileSidebar(), 40);
      }

      try {
        router.push(href);
      } catch {
        if (typeof window !== 'undefined') {
          window.location.assign(href);
          return;
        }
      }

      if (typeof window !== 'undefined') {
        if (navWatchdogRef.current) clearTimeout(navWatchdogRef.current);
        const startFull = `${window.location.pathname}${window.location.search}`;
        navWatchdogRef.current = setTimeout(() => {
          const nowFull = `${window.location.pathname}${window.location.search}`;
          if (nowFull === startFull && window.location.pathname !== targetPathOnly) {
            window.location.assign(href);
          }
        }, 900);
      }
    },
    [pathname, router, closeMobileSidebar]
  );

  const activePath = pendingHref ? pendingHref.split('?')[0] : pathname;

  return (
    <>
      {/* ========================================================================= */}
      {/* 1. DESKTOP & LANDSCAPE SIDEBAR (>= md)                                    */}
      {/* ========================================================================= */}
      <aside
        className={`hidden md:flex flex-col h-[100dvh] fixed top-0 left-0 border-r border-white/[0.07] z-50 bg-[#07070d]/92 backdrop-blur-2xl shadow-[12px_0_40px_-15px_rgba(0,0,0,0.8)] transition-all duration-300 ease-in-out ${isCollapsed ? 'w-20' : 'w-72'
          }`}
      >
        {/* Brand Header with Toggle */}
        <div
          className={`p-3.5 border-b border-white/[0.07] flex items-center ${isCollapsed ? 'justify-center flex-col gap-2' : 'justify-between'
            }`}
        >
          <Link
            href="/"
            prefetch={false}
            onClick={(e) => handleMenuNavigate(e, '/', false, false)}
            className="group flex items-center gap-2 transition-transform hover:scale-[1.02]"
          >
            {isCollapsed ? (
              <BrandLogo variant="compact" showSlogan={false} />
            ) : (
              <BrandLogo variant="sidebar" showSlogan />
            )}
          </Link>

          {/* Sidebar Collapse Toggle Button */}
          <button
            onClick={toggleSidebar}
            className="p-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-neutral-400 hover:text-white transition-colors cursor-pointer touch-manipulation"
            title={isCollapsed ? 'Expand Sidebar (Show Labels)' : 'Collapse Sidebar (More Screen Space)'}
          >
            {isCollapsed ? (
              <PanelLeftOpen className="w-4 h-4 text-brand-gold" />
            ) : (
              <PanelLeftClose className="w-4 h-4" />
            )}
          </button>
        </div>

        {/* Navigation Sections with Momentum Touch Scrolling and bottom clearance */}
        <div className="flex-1 touch-scroll-y px-2.5 py-3 space-y-5 pb-28">
          {/* Discover Menu */}
          <div>
            {!isCollapsed && (
              <div className="px-3 mb-2 text-xs font-extrabold uppercase tracking-wider text-neutral-400">
                Discover
              </div>
            )}
            <nav className="space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive =
                  !item.isExternal &&
                  (activePath === item.href || (item.href !== '/' && activePath.startsWith(item.href)));
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    prefetch={false}
                    target={item.isExternal ? '_blank' : undefined}
                    rel={item.isExternal ? 'noopener noreferrer' : undefined}
                    onMouseEnter={() => handleIntentPrefetch(item.href, item.isExternal)}
                    onTouchStart={() => handleIntentPrefetch(item.href, item.isExternal)}
                    onClick={(e) => handleMenuNavigate(e, item.href, item.isExternal, false)}
                    title={isCollapsed ? item.label : undefined}
                    data-nav-item="true"
                    data-nav-active={isActive ? 'true' : undefined}
                    className={`group relative flex items-center touch-manipulation ${isCollapsed ? 'justify-center p-2.5' : 'justify-between gap-3 px-3.5 py-2.5'
                      } rounded-xl text-[15px] font-semibold transition-all duration-200 ${isActive
                        ? 'bg-gradient-to-r from-brand-purple/30 via-brand-violet/15 to-transparent text-white border border-brand-purple/40 shadow-[inset_3px_0_0_#f5c344,0_4px_20px_rgba(157,78,221,0.15)]'
                        : 'text-neutral-200 hover:text-white hover:bg-white/[0.06] border border-transparent'
                      }`}
                  >
                    <div className="flex items-center gap-2.5 flex-1 min-w-0">
                      <Icon className={`w-5 h-5 shrink-0 ${isActive ? 'text-brand-gold' : 'text-neutral-400 group-hover:text-white'}`} />
                      {!isCollapsed && <span className="truncate">{item.label}</span>}
                    </div>

                    {!isCollapsed && item.badge && (
                      <span
                        data-nav-badge="true"
                        className="text-[10px] px-2 py-0.5 rounded-full bg-brand-gold/20 text-brand-gold font-bold border border-brand-gold/30 shrink-0 whitespace-nowrap"
                      >
                        {item.badge}
                      </span>
                    )}

                    {!isCollapsed && item.isExternal && !item.badge && (
                      <ExternalLink className="w-4 h-4 text-neutral-500 group-hover:text-brand-gold transition-colors shrink-0 ml-1.5 opacity-60 group-hover:opacity-100" />
                    )}

                    {/* Tooltip in Collapsed Mode */}
                    {isCollapsed && (
                      <div className="absolute left-full ml-2 px-3 py-1.5 rounded-lg bg-[#141224] border border-white/10 text-white text-xs font-semibold whitespace-nowrap opacity-0 pointer-events-none group-hover:opacity-100 transition-opacity z-50 shadow-xl">
                        {item.label}
                      </div>
                    )}
                  </Link>
                );
              })}
            </nav>
          </div>

          {/* Your Library Menu */}
          <div>
            {!isCollapsed && (
              <div className="px-3 mb-2 text-xs font-extrabold uppercase tracking-wider text-neutral-400">
                Your Space
              </div>
            )}
            <nav className="space-y-1">
              {LIBRARY_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = (pendingHref || pathname) === item.href;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    prefetch={false}
                    onMouseEnter={() => handleIntentPrefetch(item.href)}
                    onTouchStart={() => handleIntentPrefetch(item.href)}
                    onClick={(e) => handleMenuNavigate(e, item.href, false, false)}
                    title={isCollapsed ? item.label : undefined}
                    data-nav-item="true"
                    data-nav-active={isActive ? 'true' : undefined}
                    className={`group relative flex items-center touch-manipulation ${isCollapsed ? 'justify-center p-2.5' : 'gap-3 px-3.5 py-2.5'
                      } rounded-xl text-[15px] font-semibold transition-all ${isActive
                        ? 'bg-white/10 text-white border border-white/10'
                        : 'text-neutral-200 hover:text-white hover:bg-white/5'
                      }`}
                  >
                    <Icon className="w-5 h-5 text-neutral-400 group-hover:text-white shrink-0" />
                    {!isCollapsed && <span className="truncate">{item.label}</span>}

                    {isCollapsed && (
                      <div className="absolute left-full ml-2 px-2.5 py-1 rounded-lg bg-[#141224] border border-white/10 text-white text-[11px] font-semibold whitespace-nowrap opacity-0 pointer-events-none group-hover:opacity-100 transition-opacity z-50 shadow-xl">
                        {item.label}
                      </div>
                    )}
                  </Link>
                );
              })}

              {/* Quick Create Playlist Shortcut */}
              <Link
                data-create-playlist="true"
                href="/playlists"
                prefetch={false}
                onMouseEnter={() => handleIntentPrefetch('/playlists')}
                onTouchStart={() => handleIntentPrefetch('/playlists')}
                onClick={(e) => handleMenuNavigate(e, '/playlists', false, false)}
                title={isCollapsed ? 'Create Playlist' : undefined}
                className={`group relative flex items-center touch-manipulation ${isCollapsed ? 'justify-center p-2.5' : 'gap-2.5 px-3 py-2'
                  } rounded-xl text-xs font-black bg-gradient-to-r from-[#ffd700]/15 to-[#f59e0b]/15 hover:from-[#ffd700] hover:to-[#f59e0b] text-brand-gold hover:text-black border border-brand-gold/40 hover:border-white shadow-[0_0_15px_rgba(245,158,11,0.2)] transition-all`}
              >
                <ListMusic className="w-4 h-4 text-brand-gold group-hover:text-black shrink-0" />
                {!isCollapsed && <span>+ Create Playlist</span>}

                {isCollapsed && (
                  <div className="absolute left-full ml-2 px-2.5 py-1 rounded-lg bg-[#141224] border border-brand-gold/40 text-brand-gold text-[11px] font-bold whitespace-nowrap opacity-0 pointer-events-none group-hover:opacity-100 transition-opacity z-50 shadow-xl">
                    + Create Playlist
                  </div>
                )}
              </Link>

              {/* Admin Operations & API Management shortcuts — strictly Admins Only */}
              {Boolean(profile && isAdmin) && (
                <>
                  <Link
                    data-nav-admin="true"
                    href="/admin"
                    prefetch={false}
                    onMouseEnter={() => handleIntentPrefetch('/admin')}
                    onTouchStart={() => handleIntentPrefetch('/admin')}
                    onClick={(e) => handleMenuNavigate(e, '/admin', false, false)}
                    title={isCollapsed ? 'Operations Center (Super Admin)' : undefined}
                    className={`group relative flex items-center touch-manipulation ${isCollapsed ? 'justify-center p-2.5' : 'gap-3 px-3.5 py-2.5'
                      } rounded-xl text-[15px] font-bold text-red-400 hover:text-red-300 bg-red-950/30 border border-red-500/30 hover:border-red-500/60 transition-all`}
                  >
                    <ShieldAlert className="w-5 h-5 text-red-400 shrink-0 animate-pulse" />
                    {!isCollapsed && <span>Admin Ops</span>}

                    {isCollapsed && (
                      <div className="absolute left-full ml-2 px-3 py-1.5 rounded-lg bg-red-950 border border-red-500/40 text-red-200 text-xs font-bold whitespace-nowrap opacity-0 pointer-events-none group-hover:opacity-100 transition-opacity z-50 shadow-xl">
                        Admin Operations Center
                      </div>
                    )}
                  </Link>

                  <Link
                    data-nav-api="true"
                    href="/admin?tab=api-management"
                    prefetch={false}
                    onMouseEnter={() => handleIntentPrefetch('/admin?tab=api-management')}
                    onTouchStart={() => handleIntentPrefetch('/admin?tab=api-management')}
                    onClick={(e) => handleMenuNavigate(e, '/admin?tab=api-management', false, false)}
                    title={isCollapsed ? 'API Management' : undefined}
                    className={`group relative flex items-center touch-manipulation ${isCollapsed ? 'justify-center p-2.5' : 'gap-3 px-3.5 py-2.5'
                      } rounded-xl text-[15px] font-bold text-cyan-300 hover:text-cyan-200 bg-cyan-950/30 border border-cyan-500/30 hover:border-cyan-500/60 transition-all`}
                  >
                    <BarChart3 className="w-5 h-5 text-cyan-400 shrink-0" />
                    {!isCollapsed && <span>API Management</span>}

                    {isCollapsed && (
                      <div className="absolute left-full ml-2 px-3 py-1.5 rounded-lg bg-cyan-950 border border-cyan-500/40 text-cyan-200 text-xs font-bold whitespace-nowrap opacity-0 pointer-events-none group-hover:opacity-100 transition-opacity z-50 shadow-xl">
                        API Management
                      </div>
                    )}
                  </Link>
                </>
              )}
            </nav>
          </div>

          {/* Info & Support Menu */}
          <div>
            {!isCollapsed && (
              <div className="px-3 mb-2 text-xs font-extrabold uppercase tracking-wider text-neutral-400">
                Platform & Support
              </div>
            )}
            <nav className="space-y-1">
              {INFO_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activePath === item.href;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    prefetch={false}
                    onMouseEnter={() => handleIntentPrefetch(item.href)}
                    onTouchStart={() => handleIntentPrefetch(item.href)}
                    onClick={(e) => handleMenuNavigate(e, item.href, false, false)}
                    title={isCollapsed ? item.label : undefined}
                    data-nav-item="true"
                    data-nav-active={isActive ? 'true' : undefined}
                    className={`group relative flex items-center touch-manipulation ${isCollapsed ? 'justify-center p-2.5' : 'justify-start gap-3 px-3.5 py-2'
                      } rounded-xl text-sm font-medium transition-all duration-200 ${isActive
                        ? 'bg-gradient-to-r from-brand-purple/30 to-transparent text-white border border-brand-purple/40 shadow-[inset_3px_0_0_#f5c344]'
                        : 'text-neutral-300 hover:text-white hover:bg-white/[0.06] border border-transparent'
                      }`}
                  >
                    <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-brand-gold' : 'text-neutral-400 group-hover:text-white'}`} />
                    {!isCollapsed && <span className="truncate">{item.label}</span>}

                    {isCollapsed && (
                      <div className="absolute left-full ml-2 px-3 py-1.5 rounded-lg bg-[#141224] border border-white/10 text-white text-xs font-semibold whitespace-nowrap opacity-0 pointer-events-none group-hover:opacity-100 transition-opacity z-50 shadow-xl">
                        {item.label}
                      </div>
                    )}
                  </Link>
                );
              })}

              {/* Light / Dark Mode Appearance Switcher */}
              <button
                onClick={toggleTheme}
                title={isCollapsed ? (isLight ? 'Switch to Dark Mode' : 'Switch to Light Mode') : undefined}
                className={`group relative flex items-center ${isCollapsed ? 'justify-center p-2.5' : 'justify-between px-3.5 py-2'
                  } rounded-xl text-sm font-medium text-neutral-300 hover:text-white hover:bg-white/[0.06] transition-all w-full cursor-pointer`}
              >
                <div className="flex items-center gap-3">
                  {isLight ? (
                    <Moon className="w-4 h-4 shrink-0 text-brand-gold" />
                  ) : (
                    <Sun className="w-4 h-4 shrink-0 text-brand-gold" />
                  )}
                  {!isCollapsed && <span>{isLight ? 'Light Mode' : 'Dark Mode'}</span>}
                </div>
                {!isCollapsed && (
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-white/10 text-brand-gold font-mono font-bold">
                    {isLight ? 'Apple' : 'Dark'}
                  </span>
                )}
              </button>

              {/* Accessibility & Font Size Controls Button */}
              <button
                onClick={openAccessibilityModal}
                title={isCollapsed ? `Text Size (${fontScale}%)` : undefined}
                className={`group relative flex items-center ${isCollapsed ? 'justify-center p-2.5' : 'justify-between px-3.5 py-2'
                  } rounded-xl text-sm font-medium text-neutral-300 hover:text-white hover:bg-white/[0.06] transition-all w-full cursor-pointer`}
              >
                <div className="flex items-center gap-3">
                  <Type className="w-4 h-4 shrink-0 text-brand-gold" />
                  {!isCollapsed && <span>Text Size</span>}
                </div>
                {!isCollapsed && (
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-white/10 text-brand-gold font-mono font-bold">
                    {fontScale}%
                  </span>
                )}

                {isCollapsed && (
                  <div className="absolute left-full ml-2 px-3 py-1.5 rounded-lg bg-[#141224] border border-brand-gold/30 text-white text-xs font-semibold whitespace-nowrap opacity-0 pointer-events-none group-hover:opacity-100 transition-opacity z-50 shadow-xl">
                    Text Size ({fontScale}%)
                  </div>
                )}
              </button>
            </nav>
          </div>

          {/* AI Assistant Quick Card / Icon Trigger */}
          {isCollapsed ? (
            <div className="flex justify-center pt-2">
              <button
                onClick={() => openAI()}
                className="group relative p-2.5 rounded-2xl bg-gradient-to-tr from-brand-purple to-brand-gold text-white shadow-[0_0_24px_rgba(157,78,221,0.45)] hover:scale-110 transition-transform cursor-pointer"
                title="Open ChanceTEK One AI Assistant"
              >
                <Sparkles className="w-4 h-4 text-brand-gold animate-spin-slow" />
                <div className="absolute left-full ml-2 px-3 py-1.5 rounded-lg bg-[#141224] border border-brand-purple/40 text-white text-xs font-semibold whitespace-nowrap opacity-0 pointer-events-none group-hover:opacity-100 transition-opacity z-50 shadow-xl">
                  ChanceTEK One AI
                </div>
              </button>
            </div>
          ) : (
            <div
              data-light-card="true"
              className="specular-edge p-3.5 rounded-2xl bg-gradient-to-br from-brand-purple/25 via-[#131024] to-brand-gold/10 border border-white/10 space-y-2.5 shadow-xl"
            >
              <div className="flex items-center gap-2.5">
                <div
                  data-solid-icon-badge="true"
                  className="w-7 h-7 rounded-xl bg-gradient-to-br from-brand-gold to-amber-500 flex items-center justify-center text-[#050509] shadow-[0_0_16px_rgba(245,195,68,0.4)]"
                >
                  <Sparkles className="w-4 h-4 fill-current" />
                </div>
                <div>
                  <p className="text-sm font-bold text-white leading-tight">ChanceTEK One AI</p>
                  <p className="text-[11px] text-brand-neon font-medium">ChanceTEK One Concierge</p>
                </div>
              </div>
              <p className="text-xs text-neutral-300 leading-relaxed">
                Agentic music, audiobook &amp; culture assistant with dual memory.
              </p>
              <button
                data-solid-cta="true"
                onClick={() => openAI()}
                className="shimmer-cta w-full py-2 px-3 rounded-xl bg-gradient-to-r from-brand-purple to-violet-600 hover:from-brand-purple hover:to-brand-gold text-white hover:text-[#050509] text-xs font-bold transition-all flex items-center justify-center gap-1.5 shadow-md hover:scale-[1.02] cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-brand-gold" />
                <span>Ask AI Assistant</span>
              </button>
            </div>
          )}

          {/* PWA Install Card (when applicable) */}
          {isInstallable && !isCollapsed && (
            <div data-light-card="true" className="p-2.5 rounded-2xl bg-white/5 border border-brand-gold/30 space-y-1.5">
              <div className="flex items-center gap-2">
                <div className="w-5 h-5 rounded-full bg-brand-gold/20 flex items-center justify-center text-brand-gold">
                  <Download className="w-3 h-3" />
                </div>
                <p className="text-[11px] font-bold text-white">Install App</p>
              </div>
              <p className="text-[9px] text-neutral-400 leading-tight">
                Standalone audio & lock-screen controls.
              </p>
              <button
                data-solid-cta="true"
                onClick={installPWA}
                aria-label="Install ChanceTEK One App"
                className="w-full py-1.5 px-2 rounded-lg bg-gradient-to-r from-[#f5c344] via-[#ff9f1c] to-[#f5c344] text-[#08080c] text-[11px] font-black uppercase tracking-wider transition-all flex items-center justify-center gap-1.5 shadow-[0_0_15px_rgba(245,195,68,0.5)] hover:shadow-[0_0_22px_rgba(245,195,68,0.8)] border border-amber-200/60 hover:scale-[1.03] active:scale-95 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 stroke-[3] text-[#08080c]" />
                <span>Install</span>
              </button>
            </div>
          )}
        </div>

        {/* User Footer Profile */}
        <div data-drawer-footer="true" className="p-2.5 border-t border-white/5 bg-[#08080c]/60">
          {profile ? (
            <div
              className={`flex items-center ${isCollapsed ? 'justify-center' : 'justify-between'
                } p-1.5 rounded-xl bg-white/5 border border-white/5 hover:border-brand-gold/40 transition-all`}
              title={isCollapsed ? `${profile.name} — Account Profile & Settings` : undefined}
            >
              <Link
                href="/profile"
                className="flex items-center gap-2 min-w-0 flex-1 hover:opacity-90 transition-opacity"
              >
                <UserAvatar
                  avatarUrl={profile.avatarUrl}
                  videoUrl={profile.profileVideoUrl}
                  name={profile.name}
                  size="sm"
                  borderClassName="border border-brand-gold/50"
                />
                {!isCollapsed && (
                  <div className="flex-1 min-w-0 text-left">
                    <p className="text-xs font-semibold text-white truncate hover:text-brand-gold transition-colors">
                      {profile.name}
                    </p>
                    <p className="text-[10px] text-brand-gold truncate">
                      {profile.role === 'admin' ? 'Super Admin' : profile.role || 'Member'}
                    </p>
                  </div>
                )}
              </Link>

              {!isCollapsed && (
                <button
                  onClick={signOut}
                  title="Sign Out"
                  className="p-1.5 rounded-lg text-neutral-400 hover:text-red-400 hover:bg-white/5 transition-colors cursor-pointer ml-1"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          ) : (
            !isCollapsed && (
              <button
                data-solid-cta-secondary="true"
                onClick={signInAsDemo}
                className="w-full py-2 px-3 rounded-xl bg-gradient-to-r from-brand-purple to-brand-violet hover:from-brand-violet hover:to-brand-purple text-white text-xs font-semibold shadow-md transition-all flex items-center justify-center gap-2 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-brand-gold" />
                <span>Demo Session</span>
              </button>
            )
          )}
        </div>
      </aside>

      {/* ========================================================================= */}
      {/* 2. COMPACT VERTICAL-FRIENDLY MOBILE SLIDE-OVER DRAWER (Portaled to body)  */}
      {/* ========================================================================= */}
      {mounted && isMobileOpen && createPortal(
        <>
          {/* Dimmed Tap-Outside-To-Close Backdrop (leaves ~26% visible strip on right) */}
          <div
            onClick={closeMobileSidebar}
            style={{ position: 'fixed', inset: 0 }}
            className="md:hidden bg-black/65 z-[80] touch-manipulation animate-in fade-in duration-150"
            aria-label="Tap outside to close navigation menu"
          />

          {/* Compact Portrait Slide Drawer (74vw max 285px — never full-screen!) */}
          <aside
            onTouchStart={(e) => {
              drawerTouchStartXRef.current = e.touches[0]?.clientX ?? null;
            }}
            onTouchEnd={(e) => {
              if (drawerTouchStartXRef.current === null) return;
              const endX = e.changedTouches[0]?.clientX ?? drawerTouchStartXRef.current;
              const deltaX = endX - drawerTouchStartXRef.current;
              drawerTouchStartXRef.current = null;
              if (deltaX < -45) closeMobileSidebar();
            }}
            style={{
              position: 'fixed',
              top: 0,
              bottom: 0,
              left: 0,
              transform: 'translate3d(0, 0, 0)',
              WebkitTransform: 'translate3d(0, 0, 0)',
            }}
            className="md:hidden w-[74vw] max-w-[285px] border-r border-white/15 z-[85] bg-[#0b0b15]/98 flex flex-col h-[100dvh] shadow-[12px_0_48px_rgba(0,0,0,0.92)] animate-in slide-in-from-left duration-150"
            aria-label="Mobile Navigation Menu"
          >
            {/* Pinned Compact Header with Impossible-to-Miss Close Button */}
            <div
              data-drawer-header="true"
              className="shrink-0 sticky top-0 z-20 px-3 py-2.5 pt-[max(0.75rem,env(safe-area-inset-top))] border-b border-white/10 flex items-center justify-between gap-2 bg-[#10101e]"
            >
              <Link
                href="/"
                prefetch={false}
                onClick={(e) => handleMenuNavigate(e, '/', false, true)}
                className="flex items-center gap-2 min-w-0 flex-1 active:scale-95 transition-transform touch-manipulation"
              >
                <BrandLogo variant="compact" showSlogan={false} className="[&_img]:w-7 [&_img]:h-7" />
                <span className="text-sm font-black text-white truncate tracking-tight">
                  ChanceTEK One
                </span>
              </Link>

              {/* Prominent Guaranteed-Visible Close Pill */}
              <button
                type="button"
                data-drawer-close="true"
                onClick={closeMobileSidebar}
                className="shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-brand-gold text-[#050509] font-black text-xs shadow-md active:scale-95 transition-all cursor-pointer touch-manipulation"
                title="Close Menu"
                aria-label="Close Menu"
              >
                <X className="w-3.5 h-3.5 stroke-[3]" />
                <span>Close</span>
              </button>
            </div>

            {/* Compact Portrait Scrollable Body */}
            <div className="flex-1 touch-scroll-y px-2.5 py-3 space-y-4 pb-6">
              {/* Discover Section */}
              <div className="space-y-0.5">
                <div className="px-2.5 mb-1.5 text-[10px] font-extrabold uppercase tracking-wider text-brand-gold flex items-center gap-1.5">
                  <span>Discover</span>
                  <div className="flex-1 h-px bg-white/10" />
                </div>
                <nav className="space-y-0.5">
                  {NAV_ITEMS.map((item) => {
                    const Icon = item.icon;
                    const isActive =
                      !item.isExternal &&
                      (activePath === item.href || (item.href !== '/' && activePath.startsWith(item.href)));
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        prefetch={false}
                        target={item.isExternal ? '_blank' : undefined}
                        rel={item.isExternal ? 'noopener noreferrer' : undefined}
                        onMouseEnter={() => handleIntentPrefetch(item.href, item.isExternal)}
                        onTouchStart={() => handleIntentPrefetch(item.href, item.isExternal)}
                        onClick={(e) => handleMenuNavigate(e, item.href, item.isExternal, true)}
                        data-nav-item="true"
                        data-nav-active={isActive ? 'true' : undefined}
                        className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-[13.5px] font-semibold transition-all touch-manipulation ${isActive
                          ? 'bg-gradient-to-r from-brand-purple/40 to-brand-violet/20 text-white border border-brand-purple/50 shadow-sm'
                          : 'text-neutral-200 hover:text-white hover:bg-white/5 active:bg-white/10'
                          }`}
                      >
                        <div className="flex items-center gap-2.5 flex-1 min-w-0">
                          <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-brand-gold' : 'text-neutral-400'}`} />
                          <span className="truncate">{item.label}</span>
                        </div>

                        {item.badge && (
                          <span
                            data-nav-badge="true"
                            className="text-[9px] px-1.5 py-0.5 rounded-full bg-brand-gold/20 text-brand-gold font-bold border border-brand-gold/30 shrink-0 whitespace-nowrap"
                          >
                            {item.badge}
                          </span>
                        )}

                        {item.isExternal && !item.badge && (
                          <ExternalLink className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                        )}
                      </Link>
                    );
                  })}
                </nav>
              </div>

              {/* Your Space Section */}
              <div className="space-y-0.5">
                <div className="px-2.5 mb-1.5 text-[10px] font-extrabold uppercase tracking-wider text-brand-gold flex items-center gap-1.5">
                  <span>Your Space</span>
                  <div className="flex-1 h-px bg-white/10" />
                </div>
                <nav className="space-y-0.5">
                  {LIBRARY_ITEMS.map((item) => {
                    const Icon = item.icon;
                    const isActive = (pendingHref || pathname) === item.href;
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        prefetch={false}
                        onMouseEnter={() => handleIntentPrefetch(item.href)}
                        onTouchStart={() => handleIntentPrefetch(item.href)}
                        onClick={(e) => handleMenuNavigate(e, item.href, false, true)}
                        data-nav-item="true"
                        data-nav-active={isActive ? 'true' : undefined}
                        className={`flex items-center gap-2.5 px-3 py-2 rounded-xl text-[13.5px] font-semibold transition-all touch-manipulation ${isActive
                          ? 'bg-white/10 text-white border border-white/15'
                          : 'text-neutral-200 hover:text-white hover:bg-white/5 active:bg-white/10'
                          }`}
                      >
                        <Icon className="w-4 h-4 text-neutral-400 shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </Link>
                    );
                  })}

                  {/* Create Playlist Button */}
                  <Link
                    data-create-playlist="true"
                    href="/playlists"
                    prefetch={false}
                    onMouseEnter={() => handleIntentPrefetch('/playlists')}
                    onTouchStart={() => handleIntentPrefetch('/playlists')}
                    onClick={(e) => handleMenuNavigate(e, '/playlists', false, true)}
                    className="flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-black bg-gradient-to-r from-[#ffd700]/20 to-[#f59e0b]/20 active:from-[#ffd700] active:to-[#f59e0b] text-brand-gold active:text-black border border-brand-gold/40 shadow-sm transition-all mt-1 touch-manipulation"
                  >
                    <ListMusic className="w-4 h-4 text-brand-gold shrink-0" />
                    <span>+ Create Playlist</span>
                  </Link>

                  {/* Admin Operations & API Management shortcuts — strictly Admins Only */}
                  {Boolean(profile && isAdmin) && (
                    <>
                      <Link
                        data-nav-admin="true"
                        href="/admin"
                        prefetch={false}
                        onMouseEnter={() => handleIntentPrefetch('/admin')}
                        onTouchStart={() => handleIntentPrefetch('/admin')}
                        onClick={(e) => handleMenuNavigate(e, '/admin', false, true)}
                        className="flex items-center gap-2.5 px-3 py-2 rounded-xl text-[13.5px] font-bold text-red-400 bg-red-950/40 border border-red-500/40 active:border-red-500/70 transition-all mt-1 touch-manipulation"
                      >
                        <ShieldAlert className="w-4 h-4 text-red-400 shrink-0 animate-pulse" />
                        <span>Admin Operations</span>
                      </Link>

                      <Link
                        data-nav-api="true"
                        href="/admin?tab=api-management"
                        prefetch={false}
                        onMouseEnter={() => handleIntentPrefetch('/admin?tab=api-management')}
                        onTouchStart={() => handleIntentPrefetch('/admin?tab=api-management')}
                        onClick={(e) => handleMenuNavigate(e, '/admin?tab=api-management', false, true)}
                        className="flex items-center gap-2.5 px-3 py-2 rounded-xl text-[13.5px] font-bold text-cyan-300 bg-cyan-950/40 border border-cyan-500/40 active:border-cyan-500/70 transition-all mt-1 touch-manipulation"
                      >
                        <BarChart3 className="w-4 h-4 text-cyan-400 shrink-0" />
                        <span>API Management</span>
                      </Link>
                    </>
                  )}
                </nav>
              </div>

              {/* Platform & Mobile Display Controls */}
              <div className="space-y-0.5">
                <div className="px-2.5 mb-1.5 text-[10px] font-extrabold uppercase tracking-wider text-neutral-400 flex items-center gap-1.5">
                  <span>Controls &amp; Support</span>
                  <div className="flex-1 h-px bg-white/10" />
                </div>
                <nav className="space-y-0.5">
                  {/* Bottom Menu Bar Toggle */}
                  <button
                    type="button"
                    onClick={() => {
                      toggleMobileNavHidden();
                      closeMobileSidebar();
                    }}
                    className="flex items-center justify-between px-3 py-2 rounded-xl text-xs font-semibold text-neutral-200 hover:text-white hover:bg-white/5 active:bg-white/10 transition-all w-full cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5">
                      <Sliders className="w-4 h-4 shrink-0 text-brand-gold" />
                      <span>Bottom Menu Bar</span>
                    </div>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/10 text-brand-gold font-mono font-bold">
                      {isMobileNavHidden ? 'Hidden' : 'Shown'}
                    </span>
                  </button>

                  {/* Music Player Bar Toggle */}
                  <button
                    type="button"
                    onClick={() => {
                      toggleMobilePlayerHidden();
                      closeMobileSidebar();
                    }}
                    className="flex items-center justify-between px-3 py-2 rounded-xl text-xs font-semibold text-neutral-200 hover:text-white hover:bg-white/5 active:bg-white/10 transition-all w-full cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5">
                      <Disc3 className="w-4 h-4 shrink-0 text-brand-gold" />
                      <span>Music Player Bar</span>
                    </div>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/10 text-brand-gold font-mono font-bold">
                      {isMobilePlayerHidden ? 'Hidden' : 'Shown'}
                    </span>
                  </button>

                  {/* Light / Dark Mode Switcher */}
                  <button
                    type="button"
                    onClick={toggleTheme}
                    className="flex items-center justify-between px-3 py-2 rounded-xl text-xs font-semibold text-neutral-200 hover:text-white hover:bg-white/5 active:bg-white/10 transition-all w-full cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5">
                      {isLight ? (
                        <Moon className="w-4 h-4 shrink-0 text-brand-gold" />
                      ) : (
                        <Sun className="w-4 h-4 shrink-0 text-brand-gold" />
                      )}
                      <span>{isLight ? 'Light Mode' : 'Dark Mode'}</span>
                    </div>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/10 text-brand-gold font-mono font-bold">
                      {isLight ? 'Apple' : 'Dark'}
                    </span>
                  </button>

                  {/* Accessibility Font Scale */}
                  <button
                    type="button"
                    onClick={() => {
                      closeMobileSidebar();
                      openAccessibilityModal();
                    }}
                    className="flex items-center justify-between px-3 py-2 rounded-xl text-xs font-semibold text-neutral-300 hover:text-white hover:bg-white/5 active:bg-white/10 transition-all w-full cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5">
                      <Type className="w-4 h-4 shrink-0 text-brand-gold" />
                      <span>Text Size</span>
                    </div>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/10 text-brand-gold font-mono font-bold">
                      {fontScale}%
                    </span>
                  </button>

                  {INFO_ITEMS.map((item) => {
                    const Icon = item.icon;
                    const isActive = activePath === item.href;
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        prefetch={false}
                        onMouseEnter={() => handleIntentPrefetch(item.href)}
                        onTouchStart={() => handleIntentPrefetch(item.href)}
                        onClick={(e) => handleMenuNavigate(e, item.href, false, true)}
                        data-nav-item="true"
                        data-nav-active={isActive ? 'true' : undefined}
                        className={`flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-semibold transition-all touch-manipulation ${isActive
                          ? 'bg-gradient-to-r from-brand-purple/40 to-brand-violet/20 text-white border border-brand-purple/50 shadow-sm'
                          : 'text-neutral-300 hover:text-white hover:bg-white/5 active:bg-white/10'
                          }`}
                      >
                        <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-brand-gold' : 'text-neutral-400'}`} />
                        <span className="truncate">{item.label}</span>
                      </Link>
                    );
                  })}
                </nav>
              </div>

              {/* ChanceTEK One Assistant Interactive Card */}
              <div data-light-card="true" className="p-3 rounded-2xl bg-gradient-to-br from-brand-purple/30 via-brand-dark to-brand-gold/10 border border-brand-purple/40 space-y-2 shadow-lg">
                <div className="flex items-center gap-2">
                  <div data-solid-icon-badge="true" className="w-6 h-6 rounded-full bg-brand-gold flex items-center justify-center text-black shrink-0">
                    <Sparkles className="w-3.5 h-3.5 fill-current" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white truncate">ChanceTEK One AI</p>
                    <p className="text-[10px] text-brand-neon font-medium truncate">ChanceTEK One Assistant</p>
                  </div>
                </div>
                <button
                  type="button"
                  data-solid-cta="true"
                  onClick={() => {
                    closeMobileSidebar();
                    openAI();
                  }}
                  className="w-full py-2 px-3 rounded-xl bg-brand-purple hover:bg-brand-violet active:scale-98 text-white text-xs font-bold transition-all flex items-center justify-center gap-1.5 shadow-md cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5 text-brand-gold" />
                  Ask ChanceTEK One
                </button>
              </div>
            </div>

            {/* Pinned Compact Footer with User Profile & Thumb-Reachable Close Button */}
            <div
              data-drawer-footer="true"
              className="shrink-0 p-2.5 border-t border-white/10 bg-[#08080c]/95 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-2"
            >
              {profile ? (
                <div className="flex items-center justify-between p-1.5 rounded-xl bg-white/5 border border-white/10">
                  <Link
                    href="/profile"
                    onClick={closeMobileSidebar}
                    className="flex items-center gap-2 min-w-0 flex-1"
                  >
                    <UserAvatar
                      avatarUrl={profile.avatarUrl}
                      videoUrl={profile.profileVideoUrl}
                      name={profile.name}
                      size="sm"
                      borderClassName="border border-brand-gold/50"
                    />
                    <div className="flex-1 min-w-0 text-left">
                      <p className="text-xs font-bold text-white truncate">{profile.name}</p>
                      <p className="text-[10px] text-brand-gold truncate">
                        {profile.role === 'admin' ? 'Super Admin' : profile.role || 'Member'}
                      </p>
                    </div>
                  </Link>

                  <button
                    type="button"
                    onClick={() => {
                      signOut();
                      closeMobileSidebar();
                    }}
                    title="Sign Out"
                    className="p-1.5 rounded-lg bg-white/5 hover:bg-red-500/20 text-neutral-300 hover:text-red-400 transition-colors cursor-pointer shrink-0 ml-1"
                  >
                    <LogOut className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <Link
                  href="/signup"
                  onClick={(e) => handleMenuNavigate(e, '/signup', false, true)}
                  className="shimmer-cta w-full py-2 px-3 rounded-xl bg-gradient-to-r from-[#f7cf62] via-brand-gold to-amber-500 text-[#050509] text-xs font-extrabold shadow-md flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <UserIcon className="w-3.5 h-3.5" />
                  Sign In / Create Account
                </Link>
              )}

              <button
                type="button"
                onClick={closeMobileSidebar}
                className="w-full py-2 px-3 rounded-xl bg-white/10 hover:bg-white/15 active:bg-white/25 border border-white/15 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer touch-manipulation"
              >
                <X className="w-3.5 h-3.5 text-brand-gold" />
                <span>Close Menu</span>
              </button>
            </div>
          </aside>
        </>,
        document.body
      )}
    </>
  );
};
