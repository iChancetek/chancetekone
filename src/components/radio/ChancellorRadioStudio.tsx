'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import {
  Radio,
  Play,
  Pause,
  Power,
  SkipForward,
  Volume2,
  VolumeX,
  Sparkles,
  CloudSun,
  Newspaper,
  Shuffle,
  MapPin,
  Clock,
  Sliders,
  Disc3,
  MessageSquare,
  Megaphone,
  CheckCircle2,
  RefreshCw,
  ShieldCheck,
  ExternalLink,
  AlertTriangle,
  WifiOff,
  Calendar,
  Share2,
  Waves,
  Headphones,
  UserPlus,
  Lock,
} from 'lucide-react';
import {
  AiRadioConfig,
  ChancellorBroadcastSnapshot,
  OFFICIAL_RADIO_IDENTITY,
  RADIO_STATIONS,
  RadioStationId,
} from '@/types/aiRadio';
import {
  getChancellorBroadcastEngine,
  ListenerRadioPrefs,
} from '@/lib/radio/chancellorBroadcastEngine';
import { buildRadioStationShareMetadata } from '@/lib/radio/radioShareMeta';
import { AudioStorageService } from '@/lib/audio/AudioStorageService';
import { usePlayer } from '@/lib/player/PlayerContext';
import { useAuth } from '@/lib/auth/AuthContext';
import { AuthModal } from '@/components/auth/AuthModal';
import {
  clearGuestSharedSession,
  GUEST_RADIO_SIGNUP_ANNOUNCEMENT,
  GUEST_RADIO_SIGNUP_GATE_MESSAGE,
  markSharedRadioArrival,
} from '@/lib/auth/guestPreviewGate';
import { ReactionButtons } from '@/components/social/ReactionButtons';
import { UniversalDiscussionModal } from '@/components/social/UniversalDiscussionModal';
import { UniversalShareModal } from '@/components/social/UniversalShareModal';
import { SocialCommentService, buildCanonicalContentKey } from '@/lib/social/SocialCommentService';

const STATION_FREQUENCIES: Record<RadioStationId, string> = {
  'all-eras': '98.7 AI',
  '70s-80s': '78.4 AI',
  '90s-2000s': '94.2 AI',
};

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

const DEFAULT_RNB_COVER = '/images/genres/rnb-neo-soul.jpg';
const STATION_STANDBY_COVER = '/images/radio/chancellor_radio_station_art.jpg?v=3';

const SafeRadioThumb: React.FC<{ src?: string; alt: string; className?: string }> = ({
  src,
  alt,
  className = 'object-cover',
}) => {
  const [imgSrc, setImgSrc] = useState(
    src && !src.startsWith('indexeddb://') ? src : DEFAULT_RNB_COVER
  );
  useEffect(() => {
    setImgSrc(src && !src.startsWith('indexeddb://') ? src : DEFAULT_RNB_COVER);
  }, [src]);
  return (
    <Image
      src={imgSrc || DEFAULT_RNB_COVER}
      alt={alt}
      fill
      unoptimized
      className={className}
      onError={() => {
        if (imgSrc !== DEFAULT_RNB_COVER) setImgSrc(DEFAULT_RNB_COVER);
      }}
    />
  );
};

export const ChancellorRadioStudio: React.FC = () => {
  const { pause: pauseCatalogPlayer } = usePlayer();
  const { isAdmin, profile, user, loading: authLoading } = useAuth();
  const isAuthenticated = Boolean(profile || user || isAdmin);
  const engine = useMemo(() => getChancellorBroadcastEngine(), []);

  const [snap, setSnap] = useState<ChancellorBroadcastSnapshot>(() => engine.getSnapshot());
  const [config, setConfig] = useState<AiRadioConfig>(() => engine.getConfig());
  const [prefs, setPrefs] = useState<ListenerRadioPrefs>(() => engine.getListenerPrefs());
  const [locationInput, setLocationInput] = useState<string>(() => engine.getListenerPrefs().location);
  const [activeTab, setActiveTab] = useState<'up-next' | 'log' | 'pool'>('up-next');
  const [showDiscussion, setShowDiscussion] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showGuestSignupModal, setShowGuestSignupModal] = useState(false);
  const [commentCount, setCommentCount] = useState(0);
  const [refreshingFeeds, setRefreshingFeeds] = useState(false);
  const [hydratedCoverUrl, setHydratedCoverUrl] = useState<string>('');
  const [coverFailed, setCoverFailed] = useState(false);

  // Sync authentication status into broadcast engine once AuthContext resolves
  useEffect(() => {
    if (authLoading) return;
    engine.setListenerAuthenticated(isAuthenticated);
    if (isAuthenticated) {
      setShowGuestSignupModal(false);
    }
  }, [engine, isAuthenticated, authLoading]);

  // Automatically surface the Sign-Up modal when a guest completes their 3rd free song
  useEffect(() => {
    if (!authLoading && !isAuthenticated && snap.phase === 'guest-gate') {
      setShowGuestSignupModal(true);
    }
  }, [authLoading, isAuthenticated, snap.phase]);

  useEffect(() => {
    engine.registerExternalPauseHook(() => {
      try {
        pauseCatalogPlayer();
      } catch { }
    });
    engine.init();

    // Honor shared station deep-link query params (?station=70s-80s | 90s-2000s | all-eras & ?shared=1)
    if (typeof window !== 'undefined') {
      try {
        const params = new URLSearchParams(window.location.search);
        const sharedStation = params.get('station');
        const arrivedShared = params.get('shared') === '1' || params.get('from') === 'shared';
        if (
          sharedStation === 'all-eras' ||
          sharedStation === '70s-80s' ||
          sharedStation === '90s-2000s'
        ) {
          engine.selectStation(sharedStation);
        }
        if (arrivedShared) {
          markSharedRadioArrival(sharedStation || 'all-eras');
        }
      } catch { }
    }

    setConfig(engine.getConfig());
    const savedPrefs = engine.getListenerPrefs();
    setPrefs(savedPrefs);
    setLocationInput(savedPrefs.location);

    const unsub = engine.subscribe((next) => {
      setSnap(next);
      setConfig(engine.getConfig());
    });
    return () => {
      unsub();
    };
  }, [engine, pauseCatalogPlayer]);

  // Keep live discussion thread count synced for active song or station
  const discussionTargetId = snap.currentTrack?.id || 'chancetek-one-ai-internet-radio';
  const discussionTargetKey = snap.currentTrack
    ? buildCanonicalContentKey('song', snap.currentTrack.title, snap.currentTrack.artistName)
    : 'station:chancetekoneaiinternetradio';
  const discussionTitle = snap.currentTrack
    ? `${snap.currentTrack.title} — ${snap.currentTrack.artistName}`
    : `${OFFICIAL_RADIO_IDENTITY.stationNameTitle} (${snap.activeStation.shortName})`;

  useEffect(() => {
    const syncCount = () => {
      setCommentCount(SocialCommentService.getCommentCount(discussionTargetId, discussionTargetKey));
    };
    syncCount();
    return SocialCommentService.subscribeAll(syncCount);
  }, [discussionTargetId, discussionTargetKey]);

  const shareMeta = useMemo(() => buildRadioStationShareMetadata(snap), [snap]);

  const handleSaveLocation = (e: React.FormEvent) => {
    e.preventDefault();
    engine.updateListenerPrefs({ location: locationInput });
    setPrefs(engine.getListenerPrefs());
  };

  const handleRefreshFeeds = async () => {
    setRefreshingFeeds(true);
    try {
      await engine.refreshLiveFeeds();
    } finally {
      setRefreshingFeeds(false);
    }
  };

  const handleSelectStation = (stationId: RadioStationId) => {
    engine.selectStation(stationId);
    setPrefs(engine.getListenerPrefs());
  };

  const progressPct =
    snap.duration > 0 ? Math.min(100, (snap.currentTime / snap.duration) * 100) : 0;

  const radioPoweredOn = snap.listenerPowerOn && snap.phase !== 'off' && snap.phase !== 'offline';

  // When ON AIR / live, always display the current playing song's exact album cover art;
  // when OFF AIR / Standby, showcase the flagship futuristic Agentic AI Radio station cover art!
  const showingLiveSongCover = Boolean(radioPoweredOn && snap.currentTrack);
  const activeArtworkTrack = showingLiveSongCover ? snap.currentTrack : null;
  const activeArtworkTrackId = activeArtworkTrack?.id || '';
  const activeArtworkRawCover = activeArtworkTrack?.coverUrl || '';

  useEffect(() => {
    let cancelled = false;
    setCoverFailed(false);

    if (!showingLiveSongCover) {
      setHydratedCoverUrl(STATION_STANDBY_COVER);
      return;
    }

    const directValid =
      activeArtworkRawCover && !activeArtworkRawCover.startsWith('indexeddb://')
        ? activeArtworkRawCover
        : '';

    setHydratedCoverUrl(directValid || DEFAULT_RNB_COVER);

    if (!activeArtworkTrackId) return;

    const needsEmbeddedLookup =
      !directValid ||
      directValid === DEFAULT_RNB_COVER ||
      directValid.startsWith('/images/genres/') ||
      activeArtworkRawCover.startsWith('indexeddb://');

    if (needsEmbeddedLookup) {
      void AudioStorageService.getCoverArt(activeArtworkTrackId)
        .then((embedded) => {
          if (!cancelled && embedded && embedded.trim().length > 20) {
            setHydratedCoverUrl(embedded);
            setCoverFailed(false);
          }
        })
        .catch(() => { });
    }

    return () => {
      cancelled = true;
    };
  }, [showingLiveSongCover, activeArtworkTrackId, activeArtworkRawCover]);

  const displayCoverUrl = showingLiveSongCover
    ? coverFailed
      ? DEFAULT_RNB_COVER
      : hydratedCoverUrl || DEFAULT_RNB_COVER
    : STATION_STANDBY_COVER;

  const breakFreq = Math.max(1, config.commercialFrequency || 3);
  const songsUntilBreak = Math.max(0, breakFreq - snap.completedSongsSinceBreak);

  const phaseBadge = (() => {
    if (!snap.stationOnline || snap.phase === 'offline') {
      return {
        label: 'STATION OFFLINE',
        dot: 'bg-rose-400',
        cls: 'bg-rose-500/20 border-rose-400/50 text-rose-200',
      };
    }
    switch (snap.phase) {
      case 'commercial-break':
        return {
          label: 'ON AIR · COMMERCIAL BREAK',
          dot: 'bg-amber-300',
          cls: 'bg-amber-500/20 border-amber-400/60 text-amber-200',
        };
      case 'guest-gate':
        return {
          label: snap.chancellorSpeaking ? 'ON AIR · CHANCELLOR INVITE' : 'FREE PREVIEW COMPLETE',
          dot: 'bg-brand-gold',
          cls: 'bg-brand-gold/20 border-brand-gold/70 text-[#ffe68a]',
        };
      case 'welcome':
      case 'dj-intro':
        return {
          label: 'ON AIR · CHANCELLOR LIVE',
          dot: 'bg-fuchsia-400',
          cls: 'bg-fuchsia-500/20 border-fuchsia-400/60 text-fuchsia-100',
        };
      case 'crossfading':
        return {
          label: 'ON AIR · NEURAL CROSSFADE',
          dot: 'bg-cyan-300',
          cls: 'bg-cyan-500/20 border-cyan-400/55 text-cyan-100',
        };
      case 'reconnecting':
        return {
          label: 'ON AIR · AUTO-RECOVERING',
          dot: 'bg-amber-300',
          cls: 'bg-amber-500/20 border-amber-400/55 text-amber-100',
        };
      case 'playing':
        return {
          label: 'ON AIR · LIVE BROADCAST',
          dot: 'bg-emerald-400',
          cls: 'bg-emerald-500/20 border-emerald-400/55 text-emerald-200',
        };
      case 'paused':
        return {
          label: 'ON AIR · PAUSED',
          dot: 'bg-white',
          cls: 'bg-white/15 border-white/25 text-white',
        };
      case 'error':
        return {
          label: 'OFF AIR · SIGNAL INTERRUPTED',
          dot: 'bg-rose-400',
          cls: 'bg-rose-500/20 border-rose-400/50 text-rose-200',
        };
      default:
        return {
          label: 'OFF AIR · STANDBY',
          dot: 'bg-amber-400/70',
          cls: 'bg-black/55 border-white/15 text-neutral-200',
        };
    }
  })();

  const eligiblePool = engine.getEligiblePool();
  const activeFreq = STATION_FREQUENCIES[snap.activeStationId] || '98.7 AI';

  return (
    <div className="space-y-6">
      {/* ══════════════════════════════════════════════════════════════════════
          1. WIDESCREEN 2030 PENTHOUSE BROADCAST STAGE (HERO + SPATIAL PLAYER)
      ══════════════════════════════════════════════════════════════════════ */}
      <section className="relative overflow-hidden rounded-[2.25rem] border border-brand-gold/30 bg-[#05040a] shadow-[0_36px_110px_-20px_rgba(0,0,0,0.95),0_0_60px_-25px_rgba(245,195,68,0.28)]">
        {/* Full-Bleed Photorealistic 2030 Penthouse Studio Backdrop */}
        <div className="pointer-events-none absolute inset-0">
          <Image
            src="/images/radio/chancellor_studio_hero.jpg"
            alt="ChanceTEK One Futuristic Broadcast Studio"
            fill
            unoptimized
            priority
            className="object-cover object-center opacity-55 scale-[1.02]"
          />
          {/* Cinematic dark scrims preserving deep legibility on left/bottom while keeping penthouse glow visible */}
          <div className="absolute inset-0 bg-gradient-to-r from-[#05040a]/95 via-[#070512]/80 to-[#05040a]/55" />
          <div className="absolute inset-0 bg-gradient-to-t from-[#040308] via-[#06050f]/45 to-[#05040a]/75" />
          {/* Luminous liquid-gold top edge */}
          <div className="absolute inset-x-12 top-0 h-[1.5px] bg-gradient-to-r from-transparent via-brand-gold to-transparent opacity-80" />
        </div>

        <div className="relative z-10 flex flex-col justify-between min-h-[470px] sm:min-h-[520px] p-5 sm:p-8 lg:p-10 gap-8">
          {/* ── Top Floating Chrome Bar (Live Tally · Frequency · Volume · Share · Admin) ── */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <span
                className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full border text-[10px] font-mono font-black uppercase tracking-[0.2em] backdrop-blur-md ${phaseBadge.cls}`}
              >
                <span className="relative flex h-2 w-2">
                  {snap.isLive && (
                    <span
                      className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${phaseBadge.dot}`}
                    />
                  )}
                  <span className={`relative inline-flex rounded-full h-2 w-2 ${phaseBadge.dot}`} />
                </span>
                <span>{phaseBadge.label}</span>
              </span>

              <span className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-black/55 border border-brand-gold/30 text-brand-gold text-[11px] font-mono font-black tracking-[0.18em] backdrop-blur-md">
                <Waves className="w-3.5 h-3.5" />
                <span>{activeFreq}</span>
                <span className="text-white/30">|</span>
                <span className="text-white/90">{snap.activeStation.shortName}</span>
              </span>

              {!authLoading && !isAuthenticated && (
                <button
                  type="button"
                  onClick={() => setShowGuestSignupModal(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-brand-purple/30 hover:bg-brand-purple/45 border border-brand-gold/50 text-[#ffe68a] text-[10px] font-mono font-black uppercase tracking-wider backdrop-blur-md cursor-pointer transition-all"
                  title="Create a free ChanceTEK One account for unlimited 24/7 AI Internet Radio"
                >
                  {snap.guestPreview.limitReached ? (
                    <>
                      <Lock className="w-3 h-3 text-brand-gold" />
                      <span>3/3 Free Songs Used · Create Account</span>
                    </>
                  ) : (
                    <>
                      <UserPlus className="w-3 h-3 text-brand-gold" />
                      <span>
                        Free Preview · {snap.guestPreview.songsRemaining}/{snap.guestPreview.maxSongs} Songs Left
                      </span>
                    </>
                  )}
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Sleek Inline Master Volume Pill */}
              <div className="hidden sm:flex items-center gap-2 px-3.5 py-2 rounded-full bg-black/55 border border-white/15 backdrop-blur-md">
                <button
                  type="button"
                  onClick={() => engine.toggleMute()}
                  className="text-neutral-200 hover:text-brand-gold cursor-pointer transition-colors"
                  aria-label={snap.isMuted ? 'Unmute Radio' : 'Mute Radio'}
                >
                  {snap.isMuted ? (
                    <VolumeX className="w-4 h-4 text-rose-400" />
                  ) : (
                    <Volume2 className="w-4 h-4 text-brand-gold" />
                  )}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={snap.isMuted ? 0 : snap.volume}
                  onChange={(e) => engine.setVolume(parseFloat(e.target.value))}
                  className="w-20 accent-brand-gold cursor-pointer"
                  aria-label="Radio Volume"
                />
              </div>

              {/* Prominent Universal Share Station Pill */}
              <button
                type="button"
                onClick={() => setShowShareModal(true)}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-gradient-to-r from-brand-gold/25 to-amber-500/20 hover:from-brand-gold/40 hover:to-amber-500/35 border border-brand-gold/60 text-[#ffe68a] hover:text-white text-xs font-black uppercase tracking-wider backdrop-blur-md shadow-[0_0_24px_rgba(245,195,68,0.22)] transition-all cursor-pointer"
                title="Share ChanceTEK One AI Internet Radio across Facebook, Instagram, LinkedIn, SMS, Messenger & Famio.us"
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>Share Radio</span>
              </button>

              {isAdmin && (
                <Link
                  href="/admin?tab=radio"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-black/55 hover:bg-white/15 border border-white/20 text-white text-xs font-bold backdrop-blur-md transition-all"
                >
                  <Sliders className="w-3.5 h-3.5 text-brand-gold" />
                  <span>Admin</span>
                </Link>
              )}
            </div>
          </div>

          {/* ── Centerpiece Stage: Prominent Upright Album Cover Art + Peeking Vinyl + Master Power Console ── */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
            {/* Prominent, Unobstructed Square Artwork Showcase (Live Song Cover when ON AIR · Futuristic AI Station Cover on Standby) */}
            <div className="lg:col-span-4 flex flex-col items-center justify-center gap-3.5">
              <div
                className={`relative flex items-center justify-center transition-all duration-500 ${
                  showingLiveSongCover ? 'pr-6 sm:pr-8' : ''
                }`}
              >
                {/* Color-matched dynamic ambient glow generated from the active cover artwork */}
                <div
                  className={`pointer-events-none absolute -inset-4 rounded-3xl overflow-hidden transition-opacity duration-700 ${
                    snap.isLive ? 'opacity-65' : 'opacity-45'
                  }`}
                >
                  <Image
                    src={displayCoverUrl}
                    alt=""
                    fill
                    unoptimized
                    aria-hidden="true"
                    className="object-cover blur-2xl scale-110"
                  />
                </div>

                {/* Sleek Spinning Metallic Vinyl Record Peeking Out Behind Right Edge When Playing a Song */}
                {showingLiveSongCover && (
                  <div
                    aria-hidden="true"
                    className={`pointer-events-none absolute right-0 top-1/2 -translate-y-1/2 w-44 h-44 sm:w-52 sm:h-52 rounded-full border border-brand-gold/40 shadow-[0_18px_45px_rgba(0,0,0,0.9)] transition-transform duration-700 ${
                      snap.isLive && snap.phase !== 'paused'
                        ? 'translate-x-2 sm:translate-x-3 animate-spin-slow'
                        : '-translate-x-5 opacity-75'
                    }`}
                    style={{
                      background:
                        'repeating-radial-gradient(circle at center, #09080f 0px, #09080f 3px, #191624 4px, #0d0b15 6px)',
                    }}
                  >
                    {/* Iridescent studio reflection across vinyl grooves */}
                    <div className="absolute inset-0 rounded-full bg-[conic-gradient(from_45deg,transparent_0deg,rgba(245,195,68,0.18)_45deg,transparent_95deg,rgba(199,125,255,0.16)_220deg,transparent_275deg)]" />
                    {/* Gold Center Record Label */}
                    <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-14 h-14 rounded-full bg-gradient-to-br from-[#ffe27a] via-brand-gold to-amber-700 border-2 border-black/70 flex items-center justify-center shadow-inner">
                      <div className="w-3.5 h-3.5 rounded-full bg-[#06050a] border border-brand-gold/70" />
                    </div>
                  </div>
                )}

                {/* Unobstructed, Crisp, Upright Cover Art Frame */}
                <div className="relative z-10 w-48 h-48 sm:w-56 sm:h-56 rounded-2xl overflow-hidden border-2 border-brand-gold/75 bg-[#05040a] shadow-[0_24px_65px_rgba(0,0,0,0.95),0_0_36px_rgba(245,195,68,0.24)]">
                  <Image
                    src={displayCoverUrl}
                    alt={
                      activeArtworkTrack
                        ? `${activeArtworkTrack.title} — ${activeArtworkTrack.artistName}`
                        : `${OFFICIAL_RADIO_IDENTITY.stationNameTitle} — Agentic AI Internet Radio`
                    }
                    fill
                    unoptimized
                    priority
                    className="object-cover"
                    onError={() => {
                      if (showingLiveSongCover) setCoverFailed(true);
                    }}
                  />

                  {/* Subtle glass edge sheen — keeps 100% of artwork bright & unobstructed */}
                  <div className="pointer-events-none absolute inset-0 rounded-2xl ring-1 ring-inset ring-white/20 bg-gradient-to-tr from-transparent via-transparent to-white/[0.08]" />

                  {/* Live State Pill on Top Corner of Cover Art */}
                  <div className="absolute top-2.5 left-2.5 z-20">
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[9px] font-mono font-black uppercase tracking-wider backdrop-blur-md border shadow-lg ${
                        snap.phase === 'commercial-break'
                          ? 'bg-amber-500/85 border-amber-200/80 text-black'
                          : snap.phase === 'crossfading'
                            ? 'bg-cyan-500/85 border-cyan-200/80 text-black'
                            : showingLiveSongCover
                              ? 'bg-black/75 border-brand-gold/70 text-brand-gold'
                              : 'bg-black/75 border-brand-gold/55 text-[#ffe68a]'
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          snap.phase === 'commercial-break'
                            ? 'bg-black animate-ping'
                            : showingLiveSongCover
                              ? 'bg-emerald-400 animate-pulse'
                              : 'bg-brand-gold'
                        }`}
                      />
                      <span>
                        {snap.phase === 'commercial-break'
                          ? 'Commercial Break'
                          : snap.phase === 'crossfading'
                            ? '15s DJ Blend'
                            : showingLiveSongCover
                              ? 'Now Playing'
                              : 'Agentic AI Radio'}
                      </span>
                    </span>
                  </div>

                  {/* Precision Bottom Track Progress Bar Integrated Cleanly Into Sleeve Rim */}
                  <div className="absolute inset-x-0 bottom-0 h-1.5 bg-black/70">
                    <div
                      className="h-full bg-gradient-to-r from-brand-purple via-brand-gold to-[#fff5c2] transition-all duration-200"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* Clean Metadata Pill Below Cover Art (Never Covers Artwork) */}
              {activeArtworkTrack ? (
                <div className="px-3.5 py-1 rounded-full bg-[#08070f]/95 border border-brand-gold/45 text-[10px] font-mono font-bold text-brand-gold shadow-xl flex items-center gap-2">
                  <span>{activeArtworkTrack.subgenre}</span>
                  {activeArtworkTrack.releaseYear && (
                    <>
                      <span className="text-white/25">•</span>
                      <span className="text-white">{activeArtworkTrack.releaseYear}</span>
                    </>
                  )}
                  <span className="text-white/25">•</span>
                  <span className="text-cyan-300">{activeArtworkTrack.bpm} BPM</span>
                </div>
              ) : (
                <div className="px-3.5 py-1 rounded-full bg-[#08070f]/95 border border-brand-gold/45 text-[10px] font-mono font-bold text-brand-gold shadow-xl flex items-center gap-2">
                  <span>Neo Soul &amp; R&amp;B</span>
                  <span className="text-white/25">•</span>
                  <span className="text-white">Agentic AI Agents</span>
                  <span className="text-white/25">•</span>
                  <span className="text-cyan-300">24/7 Live</span>
                </div>
              )}
            </div>

            {/* Right 8 Cols: Editorial Station & Track Identity + Sculpted Power & Transport Console */}
            <div className="lg:col-span-8 text-center lg:text-left space-y-5">
              <div className="space-y-2">
                <p className="inline-flex items-center gap-2 text-[11px] font-mono font-bold uppercase tracking-[0.26em] text-brand-gold">
                  <Radio className="w-3.5 h-3.5" />
                  <span>{OFFICIAL_RADIO_IDENTITY.stationName}</span>
                </p>

                <h1 className="font-display text-3xl sm:text-5xl lg:text-[3.25rem] font-black tracking-tight text-white leading-[1.06] drop-shadow-[0_4px_24px_rgba(0,0,0,0.75)]">
                  {snap.phase === 'commercial-break' ? (
                    <span className="text-transparent bg-clip-text bg-gradient-to-r from-[#ffe68a] via-brand-gold to-amber-400">
                      {snap.activeCommercialTitle || 'Station Identification'}
                    </span>
                  ) : snap.currentTrack && radioPoweredOn ? (
                    snap.currentTrack.title
                  ) : (
                    <>
                      WHERE NEO SOUL{' '}
                      <span className="text-transparent bg-clip-text bg-gradient-to-r from-[#ffe68a] via-brand-gold to-[#d896ff]">
                        MEETS THE ALGORITHM
                      </span>
                    </>
                  )}
                </h1>

                <p className="text-base sm:text-xl font-semibold text-neutral-200/95">
                  {snap.phase === 'commercial-break'
                    ? 'Chancellor — ChanceTEK One AI Internet Radio'
                    : snap.currentTrack && radioPoweredOn
                      ? `${snap.currentTrack.artistName}${snap.currentTrack.albumTitle ? ` · ${snap.currentTrack.albumTitle}` : ''}`
                      : `${snap.activeStation.name} · Hosted & Mixed Live by Chancellor (${snap.eligibleCount} Verified Tracks)`}
                </p>
              </div>

              {/* Sculpted Futuristic Tactile Power & Transport Deck */}
              <div className="flex flex-wrap items-center justify-center lg:justify-start gap-3 pt-1">
                {/* Master Illuminated Power Capsule */}
                <button
                  type="button"
                  onClick={() => engine.togglePower()}
                  disabled={!snap.stationOnline}
                  aria-pressed={radioPoweredOn}
                  className={`group relative inline-flex items-center gap-3 px-7 py-4 rounded-full text-xs sm:text-sm font-black uppercase tracking-[0.16em] transition-all duration-300 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${radioPoweredOn
                      ? 'bg-emerald-500/20 hover:bg-rose-500/25 border-2 border-emerald-400 hover:border-rose-400 text-emerald-100 hover:text-rose-100 shadow-[0_0_40px_rgba(16,185,129,0.3)] backdrop-blur-md'
                      : 'bg-gradient-to-r from-[#ffea85] via-brand-gold to-amber-500 text-black shadow-[0_12px_45px_rgba(245,195,68,0.55)] hover:scale-[1.03] active:scale-[0.98]'
                    }`}
                  title={
                    radioPoweredOn
                      ? 'Turn Radio OFF (stops music, DJ voice, and commercials immediately)'
                      : 'Turn Radio ON and start ChanceTEK One AI Internet Radio'
                  }
                >
                  <span
                    className={`w-7 h-7 rounded-full flex items-center justify-center ${radioPoweredOn
                        ? 'bg-emerald-400/25 text-emerald-300 group-hover:bg-rose-400/25 group-hover:text-rose-200'
                        : 'bg-black/15 text-black'
                      }`}
                  >
                    <Power className="w-4 h-4 stroke-[2.7]" />
                  </span>
                  <span>{radioPoweredOn ? 'ON AIR · Power OFF' : 'Power ON · Tune In Live'}</span>
                </button>

                {radioPoweredOn && (
                  <>
                    <button
                      type="button"
                      onClick={() => engine.togglePause()}
                      className="w-13 h-13 rounded-full bg-white/10 hover:bg-white/20 border border-white/20 backdrop-blur-md flex items-center justify-center text-white hover:text-brand-gold transition-all cursor-pointer shadow-lg"
                      title={snap.phase === 'paused' ? 'Resume Broadcast' : 'Pause Broadcast'}
                      aria-label={snap.phase === 'paused' ? 'Resume Broadcast' : 'Pause Broadcast'}
                    >
                      {snap.phase === 'paused' ? (
                        <Play className="w-5 h-5 fill-current ml-0.5" />
                      ) : (
                        <Pause className="w-5 h-5 fill-current" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => void engine.skipTrack()}
                      className="w-13 h-13 rounded-full bg-white/10 hover:bg-white/20 border border-white/20 backdrop-blur-md flex items-center justify-center text-white hover:text-brand-gold transition-all cursor-pointer shadow-lg"
                      title="Skip to next Neo Soul / R&B selection"
                      aria-label="Skip Track"
                    >
                      <SkipForward className="w-5 h-5" />
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => engine.reshuffleRotation()}
                  className="inline-flex items-center gap-2 px-4 py-3.5 rounded-full bg-black/50 hover:bg-white/12 border border-white/15 text-neutral-200 hover:text-white text-xs font-bold backdrop-blur-md transition-all cursor-pointer"
                  title="Generate a fresh randomized sequence for this station"
                >
                  <Shuffle className="w-4 h-4 text-brand-gold" />
                  <span>Reshuffle</span>
                </button>

                {/* Mobile volume control */}
                <div className="flex sm:hidden items-center gap-2 px-3.5 py-2.5 rounded-full bg-black/55 border border-white/15">
                  <button
                    type="button"
                    onClick={() => engine.toggleMute()}
                    className="text-neutral-200 cursor-pointer"
                    aria-label={snap.isMuted ? 'Unmute Radio' : 'Mute Radio'}
                  >
                    {snap.isMuted ? (
                      <VolumeX className="w-4 h-4 text-rose-400" />
                    ) : (
                      <Volume2 className="w-4 h-4 text-brand-gold" />
                    )}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={snap.isMuted ? 0 : snap.volume}
                    onChange={(e) => engine.setVolume(parseFloat(e.target.value))}
                    className="w-20 accent-brand-gold cursor-pointer"
                    aria-label="Radio Volume"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* ── Full-Width Mirror-Reflected Horizon Audio Visualizer + Laser Scrubber ── */}
          <div className="space-y-3 pt-2">
            {/* Mirror-reflected 24-band acoustic horizon */}
            <div className="relative px-3 py-3 rounded-2xl bg-black/45 border border-white/[0.08] backdrop-blur-md overflow-hidden">
              <div className="h-12 flex items-end gap-1.5" aria-hidden="true">
                {snap.spectrum.map((val, idx) => {
                  const pct = Math.max(12, Math.round(val * 100));
                  return (
                    <div
                      key={`top-${idx}`}
                      className={`flex-1 rounded-t-full transition-all duration-100 ${snap.chancellorSpeaking
                          ? 'bg-gradient-to-t from-brand-purple via-fuchsia-400 to-[#ffe68a] shadow-[0_0_14px_rgba(216,150,255,0.5)]'
                          : snap.isLive
                            ? 'bg-gradient-to-t from-amber-500/60 via-brand-gold to-[#fff5c2]'
                            : 'bg-white/15'
                        }`}
                      style={{ height: `${pct}%` }}
                    />
                  );
                })}
              </div>
              <div className="h-px w-full bg-gradient-to-r from-transparent via-brand-gold/50 to-transparent my-0.5" />
              <div className="h-4 flex items-start gap-1.5 opacity-30" aria-hidden="true">
                {snap.spectrum.map((val, idx) => {
                  const pct = Math.max(12, Math.round(val * 100));
                  return (
                    <div
                      key={`ref-${idx}`}
                      className={`flex-1 rounded-b-full transition-all duration-100 ${snap.chancellorSpeaking
                          ? 'bg-gradient-to-b from-fuchsia-400 to-transparent'
                          : snap.isLive
                            ? 'bg-gradient-to-b from-brand-gold to-transparent'
                            : 'bg-white/10'
                        }`}
                      style={{ height: `${pct}%` }}
                    />
                  );
                })}
              </div>
            </div>

            {/* Laser Scrubber + Timecode + Mastering Metadata */}
            <div className="space-y-1.5">
              <div className="relative h-1.5 rounded-full bg-white/12">
                <div
                  className="relative h-full rounded-full bg-gradient-to-r from-brand-purple via-brand-gold to-[#fff5c2] transition-all duration-150"
                  style={{ width: `${progressPct}%` }}
                >
                  {snap.isLive && progressPct > 1 && (
                    <span className="absolute right-0 top-1/2 -translate-y-1/2 translate-x-1/2 w-3 h-3 rounded-full bg-white shadow-[0_0_14px_rgba(245,195,68,1)]" />
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-neutral-300">
                <span>{formatTime(snap.currentTime)}</span>
                <span className="text-[10px] tracking-[0.16em] uppercase text-neutral-400">
                  {config.crossfadeSeconds > 0
                    ? `${config.crossfadeSeconds}s Smooth Crossfade · ${config.loudnessNormalization ? 'Spatial Loudness Mastered' : 'Natural Gain'}`
                    : 'Clean Studio Segue'}
                </span>
                <span>{formatTime(snap.duration)}</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ══════════════════════════════════════════════════════════════════════
          2. PRECISION ANALOG-DIGITAL FM FREQUENCY TUNER (DECADE STATIONS)
      ══════════════════════════════════════════════════════════════════════ */}
      <section className="relative overflow-hidden rounded-3xl bg-[#07060d] border border-white/[0.09] p-4 sm:p-5 shadow-[0_20px_50px_-20px_rgba(0,0,0,0.85)] space-y-4">
        {/* Engraved FM Radio Scale Tick Marks */}
        <div
          className="pointer-events-none absolute inset-x-6 top-0 h-3 opacity-35"
          style={{
            backgroundImage:
              'repeating-linear-gradient(to right, rgba(245,195,68,0.8) 0px, rgba(245,195,68,0.8) 1px, transparent 1px, transparent 14px)',
          }}
        />

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-2 text-[10px] font-mono font-black uppercase tracking-[0.22em] text-brand-gold">
            <Headphones className="w-3.5 h-3.5" />
            <span>Decade Frequency Dial · Select Your Era</span>
          </div>
          <span className="text-[11px] text-neutral-400">
            Dedicated queue, verified decade filter &amp; independent rotation per channel
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {RADIO_STATIONS.map((station) => {
            const isSelected = snap.activeStationId === station.id;
            const trackCount = snap.stationPoolCounts[station.id] ?? 0;
            const isStationDisabled = config.disabledStationIds?.includes(station.id);
            const freq = STATION_FREQUENCIES[station.id];

            return (
              <button
                key={station.id}
                type="button"
                onClick={() => handleSelectStation(station.id)}
                className={`group relative text-left p-4 rounded-2xl border transition-all duration-300 cursor-pointer overflow-hidden ${isSelected
                    ? 'bg-gradient-to-br from-brand-gold/[0.18] via-[#1b1132]/85 to-black border-brand-gold shadow-[0_14px_38px_-10px_rgba(245,195,68,0.35)]'
                    : 'bg-white/[0.025] border-white/[0.07] hover:border-brand-gold/40 hover:bg-white/[0.05]'
                  }`}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span
                    className={`font-mono text-xl font-black tracking-tight ${isSelected ? 'text-brand-gold' : 'text-white/80 group-hover:text-brand-gold'
                      }`}
                  >
                    {freq}
                  </span>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[9px] font-mono font-black uppercase tracking-wider ${isStationDisabled
                        ? 'bg-rose-500/20 text-rose-300 border border-rose-400/40'
                        : isSelected
                          ? 'bg-brand-gold text-black'
                          : 'bg-white/[0.07] text-neutral-300'
                      }`}
                  >
                    {isStationDisabled ? 'Paused' : station.decadeLabel}
                  </span>
                </div>

                <p className="text-sm font-extrabold text-white mt-1.5">{station.name}</p>
                <p className="text-[11px] text-neutral-400 mt-0.5 line-clamp-2 leading-relaxed">
                  {station.description}
                </p>

                <div className="flex items-center justify-between mt-3 pt-2 border-t border-white/[0.07] text-[10px] font-mono">
                  <span className={trackCount > 0 ? 'text-emerald-300' : 'text-amber-300'}>
                    {trackCount > 0 ? `${trackCount} verified tracks` : '0 verified in era'}
                  </span>
                  <span
                    className={
                      isSelected
                        ? 'text-brand-gold font-black uppercase tracking-wider'
                        : 'text-neutral-500 group-hover:text-white transition-colors'
                    }
                  >
                    {isSelected ? '● TUNED IN' : 'SELECT →'}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Shared AI Radio 3-Song Guest Sign-Up Callout Banner */}
      {!authLoading && !isAuthenticated && (snap.phase === 'guest-gate' || snap.guestPreview.limitReached) && (
        <div className="relative overflow-hidden p-5 sm:p-6 rounded-3xl bg-gradient-to-r from-[#1d1236] via-[#120b24] to-[#0a0814] border-2 border-brand-gold/65 shadow-[0_20px_60px_-15px_rgba(245,195,68,0.3)] flex flex-col md:flex-row items-center gap-5">
          <div className="relative w-20 h-20 rounded-full overflow-hidden border-2 border-brand-gold shrink-0 shadow-xl bg-[#07060d]">
            <Image
              src="/images/radio/chancellor_dj_avatar.jpg?v=2"
              alt="DJ Chancellor"
              fill
              unoptimized
              className="object-cover object-top"
            />
          </div>
          <div className="flex-1 text-center md:text-left space-y-1.5">
            <p className="text-[10px] font-mono font-black uppercase tracking-[0.22em] text-brand-gold">
              DJ Chancellor · Free 3-Song Preview Complete
            </p>
            <p className="text-sm sm:text-base font-extrabold text-white leading-snug">
              {GUEST_RADIO_SIGNUP_GATE_MESSAGE}
            </p>
            <p className="text-xs text-neutral-300 italic">
              &ldquo;{GUEST_RADIO_SIGNUP_ANNOUNCEMENT}&rdquo;
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowGuestSignupModal(true)}
            className="inline-flex items-center gap-2 px-6 py-3.5 rounded-full bg-gradient-to-r from-[#ffea85] via-brand-gold to-amber-500 text-black text-xs font-black uppercase tracking-wider shadow-[0_10px_35px_rgba(245,195,68,0.5)] hover:scale-[1.03] active:scale-[0.98] transition-all shrink-0 cursor-pointer"
          >
            <UserPlus className="w-4 h-4" />
            <span>Create Free Account</span>
          </button>
        </div>
      )}

      {/* ── Graceful Status Banners (Offline · Station Switch · Recovery · Error) ── */}
      {!snap.stationOnline && (
        <div className="p-4 rounded-2xl bg-rose-500/15 border border-rose-400/45 flex items-start gap-3 text-xs text-rose-100">
          <WifiOff className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
          <div>
            <p className="font-mono font-black uppercase tracking-wider text-rose-200">
              Station Temporarily Unavailable
            </p>
            <p className="mt-0.5 text-rose-100/90">{snap.stationOfflineMessage}</p>
          </div>
        </div>
      )}

      {snap.pendingStationNotice && (
        <div className="p-4 rounded-2xl bg-brand-purple/20 border border-brand-purple/50 text-xs text-purple-100 font-medium flex items-center justify-between gap-3">
          <span>{snap.pendingStationNotice}</span>
          {radioPoweredOn && snap.eligibleCount > 0 && (
            <button
              type="button"
              onClick={() => void engine.skipTrack()}
              className="px-4 py-1.5 rounded-full bg-brand-gold text-black text-[11px] font-black uppercase tracking-wider shrink-0 cursor-pointer"
            >
              Switch Now
            </button>
          )}
        </div>
      )}

      {snap.statusNotice && (
        <div className="p-3.5 rounded-2xl bg-amber-500/15 border border-amber-400/40 text-xs text-amber-200 font-semibold flex items-center gap-2.5">
          <RefreshCw className="w-4 h-4 animate-spin shrink-0 text-brand-gold" />
          <span>{snap.statusNotice}</span>
        </div>
      )}

      {snap.error && snap.stationOnline && (
        <div className="p-4 rounded-2xl bg-rose-500/15 border border-rose-400/40 text-xs text-rose-200 font-semibold flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
          <span>{snap.error}</span>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════
          3. CHANCELLOR AI HOST STUDIO (LEFT 7) + ATMOSPHERE & NEWS DESK (RIGHT 5)
      ══════════════════════════════════════════════════════════════════════ */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* ── Left 7 Cols: Chancellor Portrait Studio + Automation Cue + Social Dock ── */}
        <div className="xl:col-span-7 space-y-5">
          {/* Chancellor Agentic AI DJ Editorial Portrait Studio */}
          <div className="relative overflow-hidden rounded-[2rem] p-6 bg-gradient-to-br from-[#160e2a] via-[#0c0918] to-[#07060d] border border-brand-purple/40 shadow-[0_24px_60px_-20px_rgba(0,0,0,0.9)] space-y-5">
            <div className="pointer-events-none absolute -top-24 -right-20 w-64 h-64 rounded-full bg-brand-gold/10 blur-3xl" />

            <div className="relative flex flex-col sm:flex-row sm:items-center gap-5">
              {/* Photorealistic Chancellor DJ Portrait with Reactive Live Mic Aura */}
              <div className="relative shrink-0 self-center sm:self-auto">
                {snap.chancellorSpeaking && (
                  <span className="absolute -inset-2 rounded-full bg-gradient-to-tr from-brand-gold/55 via-fuchsia-500/45 to-cyan-400/40 blur-md animate-pulse" />
                )}
                <div
                  className={`relative w-28 h-28 sm:w-32 sm:h-32 rounded-full overflow-hidden border-2 transition-all bg-[#07060d] ${snap.chancellorSpeaking
                      ? 'border-brand-gold shadow-[0_0_36px_rgba(245,195,68,0.55)]'
                      : 'border-brand-gold/40 shadow-[0_14px_34px_rgba(0,0,0,0.85)]'
                    }`}
                >
                  <Image
                    src="/images/radio/chancellor_dj_avatar.jpg?v=2"
                    alt="Chancellor — Agentic AI Radio DJ"
                    fill
                    unoptimized
                    className="object-cover object-top scale-[1.03]"
                  />
                  {/* Subtle obsidian/gold edge vignette so portrait melts seamlessly into studio card */}
                  <div className="pointer-events-none absolute inset-0 rounded-full ring-1 ring-inset ring-brand-gold/25 shadow-[inset_0_0_20px_rgba(7,6,13,0.6)]" />
                </div>
                <span
                  className={`absolute -bottom-1 left-1/2 -translate-x-1/2 px-2.5 py-0.5 rounded-full text-[9px] font-mono font-black uppercase whitespace-nowrap border shadow-lg ${snap.chancellorSpeaking
                      ? 'bg-brand-gold text-black border-brand-gold'
                      : radioPoweredOn
                        ? 'bg-emerald-500/90 text-black border-emerald-300'
                        : 'bg-[#0c0a16] text-neutral-300 border-white/20'
                    }`}
                >
                  {snap.chancellorSpeaking
                    ? '● MIC LIVE'
                    : radioPoweredOn
                      ? '● ON DECK'
                      : 'STANDBY'}
                </span>
              </div>

              <div className="flex-1 min-w-0 text-center sm:text-left space-y-2">
                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                  <span className="text-[10px] font-mono font-black uppercase tracking-[0.22em] text-brand-gold">
                    Agentic AI Radio DJ
                  </span>
                  <span className="px-2.5 py-0.5 rounded-full bg-white/[0.06] border border-white/10 text-[9px] font-mono text-neutral-300">
                    Voice: {!config.ttsEnabled ? 'Disabled' : `${config.chancellorVoice} · Studio`}
                  </span>
                </div>

                <h2 className="font-display text-2xl sm:text-3xl font-black text-white leading-tight">
                  Chancellor
                </h2>
                <p className="text-xs sm:text-sm text-neutral-300">
                  Deep, Warm, Silky-Smooth Urban Radio Host · Autonomous curation, live transitions,
                  station identifications &amp; cultural briefings.
                </p>
              </div>
            </div>

            {/* Teleprompter Glass Transcript Well */}
            <div className="relative p-4 sm:p-5 rounded-2xl bg-black/55 border border-white/[0.08] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-brand-neon">
                  {snap.chancellorSegmentLabel === 'Standby' || snap.chancellorSegmentLabel === 'OFF AIR'
                    ? `Chancellor — Station Welcome (${snap.activeStation.shortName})`
                    : snap.chancellorSegmentLabel}
                </span>
                <Sparkles className="w-3.5 h-3.5 text-brand-gold shrink-0" />
              </div>
              <p className="pl-3.5 border-l-2 border-brand-gold/75 text-xs sm:text-sm text-neutral-100 leading-relaxed italic">
                &ldquo;
                {snap.chancellorScript || OFFICIAL_RADIO_IDENTITY.primaryBranding}
                &rdquo;
              </p>
            </div>

            {/* Dynamic Live Broadcast Telemetry Counters */}
            <div className="grid grid-cols-3 divide-x divide-white/[0.08] rounded-2xl bg-white/[0.03] border border-white/[0.07] py-3.5">
              <div className="text-center px-2">
                <p className="font-mono text-xl sm:text-2xl font-black text-brand-gold leading-none">
                  {snap.totalSongsPlayed}
                </p>
                <p className="text-[10px] uppercase tracking-wider text-neutral-400 mt-1.5">
                  Songs Played
                </p>
              </div>
              <div className="text-center px-2">
                <p className="font-mono text-xl sm:text-2xl font-black text-purple-300 leading-none">
                  {snap.totalCommercialBreaks}
                </p>
                <p className="text-[10px] uppercase tracking-wider text-neutral-400 mt-1.5">
                  Breaks Aired
                </p>
              </div>
              <div className="text-center px-2">
                <p className="font-mono text-xl sm:text-2xl font-black text-emerald-300 leading-none">
                  {snap.eligibleCount}
                </p>
                <p className="text-[10px] uppercase tracking-wider text-neutral-400 mt-1.5">
                  Soul / R&amp;B Pool
                </p>
              </div>
            </div>
          </div>

          {/* Commercial Break Automation + Live Social & Share Rail */}
          <div className="rounded-[2rem] p-5 bg-[#08070f] border border-white/[0.09] space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-white/[0.07]">
              <div className="space-y-2">
                <p className="text-[10px] font-mono font-black uppercase tracking-[0.2em] text-brand-gold flex items-center gap-1.5">
                  <Megaphone className="w-3.5 h-3.5" />
                  <span>
                    {config.commercialsEnabled
                      ? `Commercial Break Cadence · Every ${breakFreq} Completed Songs`
                      : 'Commercial Breaks Paused by Admin'}
                  </span>
                </p>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {Array.from({ length: breakFreq }).map((_, i) => {
                    const completed = i < snap.completedSongsSinceBreak;
                    const isCurrentSlot =
                      snap.isLive &&
                      snap.phase !== 'commercial-break' &&
                      i === snap.completedSongsSinceBreak;
                    return (
                      <span
                        key={i}
                        className={`px-3 py-1 rounded-full text-[10px] font-mono font-bold border ${completed
                            ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-300'
                            : isCurrentSlot
                              ? 'bg-brand-gold/20 border-brand-gold text-brand-gold shadow-[0_0_16px_rgba(245,195,68,0.3)]'
                              : 'bg-white/[0.03] border-white/10 text-neutral-500'
                          }`}
                      >
                        Song {i + 1}
                      </span>
                    );
                  })}
                  <span className="text-neutral-600 text-xs">→</span>
                  <span
                    className={`px-3 py-1 rounded-full text-[10px] font-mono font-black uppercase border ${snap.phase === 'commercial-break'
                        ? 'bg-amber-500/30 border-amber-400 text-amber-200 animate-pulse'
                        : 'bg-brand-purple/20 border-brand-purple/40 text-purple-200'
                      }`}
                  >
                    Break
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2.5 shrink-0">
                {snap.isLive && config.commercialsEnabled && (
                  <button
                    type="button"
                    onClick={() => void engine.triggerManualCommercialBreakPreview()}
                    className="px-3.5 py-1.5 rounded-full bg-brand-purple/25 hover:bg-brand-purple/40 border border-brand-purple/50 text-purple-100 text-[11px] font-bold transition-all cursor-pointer"
                    title="Hear Chancellor run a commercial break with Weather & Entertainment right now"
                  >
                    Test Break Now
                  </button>
                )}
                <span className="text-[11px] font-mono text-neutral-400">
                  {config.commercialsEnabled
                    ? snap.phase === 'commercial-break'
                      ? 'On Break'
                      : `${songsUntilBreak} left`
                    : 'Off'}
                </span>
              </div>
            </div>

            {/* Live Global Reactions + Live Chat + Station Share */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <ReactionButtons
                contentId={discussionTargetId}
                contentKey={discussionTargetKey}
                contentType={snap.currentTrack ? 'music' : 'station'}
                contentTitle={discussionTitle}
                contextLocation="ChanceTEK One AI Internet Radio"
                variant="compact"
                showShare={false}
              />

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowDiscussion(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-white/[0.06] hover:bg-brand-gold/15 border border-white/15 text-xs font-bold text-white hover:text-brand-gold cursor-pointer transition-all"
                >
                  <MessageSquare className="w-3.5 h-3.5 text-brand-gold" />
                  <span>Live Chat</span>
                  <span className="px-1.5 py-0.5 rounded-full bg-brand-gold/20 text-brand-gold font-mono text-[10px] font-black">
                    {commentCount}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowShareModal(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-brand-gold text-black hover:bg-amber-300 text-xs font-black uppercase tracking-wider cursor-pointer transition-all shadow-md"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  <span>Share</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* ── Right 5 Cols: Live Atmosphere (Weather) & Culture Wire (Entertainment) ── */}
        <aside className="xl:col-span-5 rounded-[2rem] p-6 bg-[#08070f] border border-white/[0.09] shadow-[0_24px_60px_-20px_rgba(0,0,0,0.85)] space-y-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[11px] font-mono font-black uppercase tracking-[0.22em] text-white flex items-center gap-2">
              <Sparkles className="w-3.5 h-3.5 text-brand-gold" />
              <span>Atmosphere &amp; Culture Wire</span>
            </h3>
            <button
              type="button"
              onClick={() => void handleRefreshFeeds()}
              disabled={refreshingFeeds}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.05] hover:bg-white/[0.12] border border-white/10 text-[10px] font-bold text-neutral-300 cursor-pointer transition-all"
            >
              <RefreshCw
                className={`w-3 h-3 text-brand-gold ${refreshingFeeds ? 'animate-spin' : ''}`}
              />
              <span>Refresh</span>
            </button>
          </div>

          {/* City Form + Briefing Switches */}
          <form onSubmit={handleSaveLocation} className="flex items-center gap-2">
            <div className="relative flex-1">
              <MapPin className="w-3.5 h-3.5 text-brand-gold absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={locationInput}
                onChange={(e) => setLocationInput(e.target.value)}
                placeholder={`Your city (default: ${config.defaultWeatherLocation})`}
                className="w-full pl-9 pr-3 py-2.5 rounded-full bg-white/[0.04] border border-white/10 text-xs text-white placeholder-neutral-500 focus:outline-none focus:border-brand-gold"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2.5 rounded-full bg-brand-gold/20 hover:bg-brand-gold/30 border border-brand-gold/45 text-brand-gold text-xs font-extrabold cursor-pointer transition-all"
            >
              Set City
            </button>
          </form>

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <button
              type="button"
              onClick={() => {
                const next = !prefs.weatherEnabled;
                engine.updateListenerPrefs({ weatherEnabled: next });
                setPrefs(engine.getListenerPrefs());
              }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border font-bold cursor-pointer transition-all ${prefs.weatherEnabled && config.weatherEnabled
                  ? 'bg-cyan-500/15 border-cyan-400/45 text-cyan-200'
                  : 'bg-white/[0.03] border-white/10 text-neutral-500'
                }`}
            >
              <CloudSun className="w-3.5 h-3.5" />
              <span>Weather: {prefs.weatherEnabled && config.weatherEnabled ? 'ON' : 'OFF'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                const next = !prefs.entertainmentEnabled;
                engine.updateListenerPrefs({ entertainmentEnabled: next });
                setPrefs(engine.getListenerPrefs());
              }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border font-bold cursor-pointer transition-all ${prefs.entertainmentEnabled && config.entertainmentEnabled
                  ? 'bg-brand-purple/20 border-brand-purple/45 text-purple-200'
                  : 'bg-white/[0.03] border-white/10 text-neutral-500'
                }`}
            >
              <Newspaper className="w-3.5 h-3.5" />
              <span>
                News: {prefs.entertainmentEnabled && config.entertainmentEnabled ? 'ON' : 'OFF'}
              </span>
            </button>
          </div>

          {/* Sculptural Weather Card */}
          <div className="p-4 rounded-2xl bg-gradient-to-br from-cyan-500/[0.09] via-[#0f1324] to-[#08070f] border border-cyan-400/20 space-y-2">
            <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider">
              <span className="text-cyan-300 flex items-center gap-1.5 font-bold">
                <CloudSun className="w-3.5 h-3.5" />
                <span>Verified Live Weather</span>
              </span>
              {snap.weatherReport?.localTimeFormatted && (
                <span className="text-neutral-300 flex items-center gap-1">
                  <Clock className="w-3 h-3 text-brand-gold" />
                  {snap.weatherReport.localTimeFormatted}
                </span>
              )}
            </div>

            {snap.weatherReport?.available ? (
              <div className="flex items-center justify-between gap-3 pt-1">
                <div className="min-w-0">
                  <p className="text-base font-black text-white truncate">
                    {snap.weatherReport.locationLabel}
                  </p>
                  <p className="text-xs text-neutral-300 capitalize">
                    {snap.weatherReport.condition}
                    {snap.weatherReport.highF !== null && snap.weatherReport.lowF !== null
                      ? ` · H ${snap.weatherReport.highF}° / L ${snap.weatherReport.lowF}°`
                      : ''}
                  </p>
                  {snap.weatherReport.precipitationText && (
                    <p className="text-[11px] text-cyan-300 mt-0.5">
                      {snap.weatherReport.precipitationText}
                    </p>
                  )}
                </div>
                <p className="font-display text-4xl font-black text-transparent bg-clip-text bg-gradient-to-b from-white via-[#ffe68a] to-brand-gold shrink-0">
                  {snap.weatherReport.temperatureF}°
                </p>
              </div>
            ) : (
              <p className="text-xs text-neutral-500 pt-1">
                {config.weatherEnabled && prefs.weatherEnabled
                  ? 'Weather data unavailable — Chancellor skips weather reports (never fabricated).'
                  : 'Weather updates are turned off for this session.'}
              </p>
            )}
          </div>

          {/* Editorial Music & Entertainment News Wire */}
          <div className="p-4 rounded-2xl bg-white/[0.025] border border-white/[0.08] space-y-2.5">
            <p className="text-[10px] font-mono font-bold uppercase tracking-wider text-purple-300 flex items-center gap-1.5">
              <Newspaper className="w-3.5 h-3.5" />
              <span>Verified Music &amp; Entertainment Wire</span>
            </p>
            {snap.entertainmentReport?.available && snap.entertainmentReport.items.length > 0 ? (
              <div className="divide-y divide-white/[0.07] max-h-44 overflow-y-auto pr-1">
                {snap.entertainmentReport.items.slice(0, 3).map((item) => (
                  <div key={item.id} className="py-2.5 first:pt-0 last:pb-0 text-xs space-y-1">
                    <p className="text-white font-semibold leading-snug line-clamp-2">
                      {item.link ? (
                        <a
                          href={item.link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="hover:text-brand-gold transition-colors inline-flex items-start gap-1.5"
                        >
                          <span>{item.title}</span>
                          <ExternalLink className="w-3 h-3 shrink-0 mt-0.5 text-brand-gold/70" />
                        </a>
                      ) : (
                        item.title
                      )}
                    </p>
                    <p className="text-[10px] font-mono uppercase tracking-wider text-neutral-400">
                      {item.source}
                    </p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-neutral-500">
                {config.entertainmentEnabled && prefs.entertainmentEnabled
                  ? 'Live entertainment feed unavailable — Chancellor skips headlines (never fabricated).'
                  : 'Entertainment updates are turned off for this session.'}
              </p>
            )}
          </div>
        </aside>
      </div>

      {/* ══════════════════════════════════════════════════════════════════════
          4. ROTATION VAULT: UP NEXT · BROADCAST LOG · ERA CATALOG
      ══════════════════════════════════════════════════════════════════════ */}
      <section className="rounded-[2rem] p-5 sm:p-7 bg-[#08070f] border border-white/[0.09] shadow-[0_24px_60px_-20px_rgba(0,0,0,0.85)] space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-4">
          <div className="inline-flex items-center gap-1 p-1 rounded-full bg-white/[0.04] border border-white/[0.08] flex-wrap">
            <button
              type="button"
              onClick={() => setActiveTab('up-next')}
              className={`px-4 py-1.5 rounded-full text-xs font-bold cursor-pointer transition-all ${activeTab === 'up-next'
                  ? 'bg-brand-gold text-black shadow-md'
                  : 'text-neutral-300 hover:text-white'
                }`}
            >
              Up Next ({snap.upNext.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('log')}
              className={`px-4 py-1.5 rounded-full text-xs font-bold cursor-pointer transition-all ${activeTab === 'log'
                  ? 'bg-brand-gold text-black shadow-md'
                  : 'text-neutral-300 hover:text-white'
                }`}
            >
              Broadcast Log ({snap.broadcastLog.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('pool')}
              className={`px-4 py-1.5 rounded-full text-xs font-bold cursor-pointer transition-all ${activeTab === 'pool'
                  ? 'bg-brand-gold text-black shadow-md'
                  : 'text-neutral-300 hover:text-white'
                }`}
            >
              {snap.activeStation.shortName} Catalog ({eligiblePool.length})
            </button>
          </div>

          <span className="text-[11px] font-mono text-neutral-400 flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
            <span>Direct ChanceTEK One catalog · verified era metadata · zero duplicates</span>
          </span>
        </div>

        {activeTab === 'up-next' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {snap.upNext.length === 0 ? (
              <p className="text-xs text-neutral-400 col-span-full py-6 text-center">
                {snap.eligibleCount === 0
                  ? `No verified ${snap.activeStation.decadeLabel} tracks are currently available for ${snap.activeStation.name}.`
                  : 'Power ON the radio to build a fresh Neo Soul / R&B broadcast rotation.'}
              </p>
            ) : (
              snap.upNext.map((track, idx) => (
                <div
                  key={`${track.id}_${idx}`}
                  className="group p-3.5 rounded-2xl bg-white/[0.025] hover:bg-white/[0.06] border border-white/[0.06] hover:border-brand-gold/45 flex items-center gap-3.5 transition-all"
                >
                  <div className="relative w-14 h-14 rounded-xl overflow-hidden shrink-0 border border-white/15 bg-neutral-900 shadow-lg">
                    <SafeRadioThumb src={track.coverUrl} alt={track.title} />
                    <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded-md bg-black/80 text-[9px] font-mono font-black text-brand-gold">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs sm:text-sm font-bold text-white truncate group-hover:text-brand-gold transition-colors">
                      {track.title}
                    </p>
                    <p className="text-[11px] text-neutral-400 truncate">{track.artistName}</p>
                    <p className="text-[10px] font-mono text-purple-300/90 truncate flex items-center gap-1.5 mt-1">
                      <span>{track.subgenre}</span>
                      {track.releaseYear && (
                        <>
                          <span className="text-white/25">·</span>
                          <span className="text-amber-300">{track.releaseYear}</span>
                        </>
                      )}
                      <span className="text-white/25">·</span>
                      <span className="text-cyan-300">{track.bpm} BPM</span>
                    </p>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {activeTab === 'log' && (
          <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
            {snap.broadcastLog.length === 0 ? (
              <p className="text-xs text-neutral-400 py-6 text-center">
                No broadcast events yet — power ON the radio to start Chancellor&apos;s broadcast.
              </p>
            ) : (
              snap.broadcastLog.map((entry) => (
                <div
                  key={entry.id}
                  className="p-3.5 rounded-2xl bg-white/[0.025] border border-white/[0.06] flex items-start justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded-full border text-[9px] font-mono font-black uppercase ${entry.type === 'recovery'
                            ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
                            : entry.type === 'commercial'
                              ? 'bg-purple-500/20 border-purple-400/40 text-purple-200'
                              : 'bg-brand-gold/15 border-brand-gold/30 text-brand-gold'
                          }`}
                      >
                        {entry.type}
                      </span>
                      <p className="text-xs font-bold text-white truncate">{entry.title}</p>
                    </div>
                    <p className="text-[11px] text-neutral-400 mt-1 line-clamp-2">{entry.detail}</p>
                  </div>
                  <span className="text-[10px] font-mono text-neutral-500 shrink-0">
                    {new Date(entry.timestamp).toLocaleTimeString('en-US', {
                      hour: 'numeric',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
              ))
            )}
          </div>
        )}

        {activeTab === 'pool' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 max-h-80 overflow-y-auto pr-1">
            {eligiblePool.length === 0 ? (
              <p className="text-xs text-neutral-400 col-span-full py-6 text-center">
                No tracks with verified {snap.activeStation.decadeLabel} release years found yet.
              </p>
            ) : (
              eligiblePool.map((track) => (
                <div
                  key={track.id}
                  className="p-3 rounded-2xl bg-white/[0.025] hover:bg-white/[0.05] border border-white/[0.06] flex items-center gap-3 transition-colors"
                >
                  <div className="relative w-12 h-12 rounded-xl overflow-hidden shrink-0 border border-white/10 bg-neutral-900">
                    <SafeRadioThumb src={track.coverUrl} alt={track.title} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold text-white truncate">{track.title}</p>
                    <p className="text-[11px] text-neutral-400 truncate">{track.artistName}</p>
                    <p className="text-[10px] text-emerald-300/90 flex items-center gap-1.5 truncate mt-0.5">
                      <CheckCircle2 className="w-3 h-3 shrink-0" />
                      <span>{track.subgenre}</span>
                      {track.releaseYear && (
                        <span className="inline-flex items-center gap-0.5 text-amber-300 font-mono">
                          <Calendar className="w-2.5 h-2.5" />
                          {track.releaseYear}
                        </span>
                      )}
                      <span className="font-mono text-neutral-400">· {track.bpm} BPM</span>
                    </p>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </section>

      {/* Live Discussion Drawer for Current Radio Track / Station */}
      <UniversalDiscussionModal
        isOpen={showDiscussion}
        onClose={() => setShowDiscussion(false)}
        contentId={discussionTargetId}
        contentKey={discussionTargetKey}
        contentType={snap.currentTrack ? 'music' : 'station'}
        contentTitle={discussionTitle}
        contentSubtitle={`${OFFICIAL_RADIO_IDENTITY.stationNameTitle} · ${snap.activeStation.name}`}
        coverUrl={snap.currentTrack?.coverUrl}
        badgeLabel="AI Internet Radio"
      />

      {/* Universal Social Share Modal for AI Internet Radio Station */}
      <UniversalShareModal
        isOpen={showShareModal}
        onClose={() => setShowShareModal(false)}
        meta={shareMeta}
      />

      {/* Free Account Sign-Up Modal triggered after a guest's 3 free AI Radio songs */}
      <AuthModal
        isOpen={showGuestSignupModal}
        onClose={() => setShowGuestSignupModal(false)}
        title="Continue Listening on ChanceTEK One"
        description={GUEST_RADIO_SIGNUP_GATE_MESSAGE}
        initialTab="signup"
        onSuccess={() => {
          clearGuestSharedSession();
          engine.setListenerAuthenticated(true);
          setShowGuestSignupModal(false);
          void engine.turnOn();
        }}
      />
    </div>
  );
};
