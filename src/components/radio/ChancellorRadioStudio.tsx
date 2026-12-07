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
  Mic2,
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
  AudioWaveform,
  Waves,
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
import { usePlayer } from '@/lib/player/PlayerContext';
import { useAuth } from '@/lib/auth/AuthContext';
import { ReactionButtons } from '@/components/social/ReactionButtons';
import { UniversalDiscussionModal } from '@/components/social/UniversalDiscussionModal';
import { UniversalShareModal } from '@/components/social/UniversalShareModal';
import { SocialCommentService, buildCanonicalContentKey } from '@/lib/social/SocialCommentService';

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const ChancellorRadioStudio: React.FC = () => {
  const { pause: pauseCatalogPlayer } = usePlayer();
  const { isAdmin } = useAuth();
  const engine = useMemo(() => getChancellorBroadcastEngine(), []);

  const [snap, setSnap] = useState<ChancellorBroadcastSnapshot>(() => engine.getSnapshot());
  const [config, setConfig] = useState<AiRadioConfig>(() => engine.getConfig());
  const [prefs, setPrefs] = useState<ListenerRadioPrefs>(() => engine.getListenerPrefs());
  const [locationInput, setLocationInput] = useState<string>(() => engine.getListenerPrefs().location);
  const [activeTab, setActiveTab] = useState<'up-next' | 'log' | 'pool'>('up-next');
  const [showDiscussion, setShowDiscussion] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [commentCount, setCommentCount] = useState(0);
  const [refreshingFeeds, setRefreshingFeeds] = useState(false);

  useEffect(() => {
    engine.registerExternalPauseHook(() => {
      try {
        pauseCatalogPlayer();
      } catch { }
    });
    engine.init();

    // Honor shared station deep-link query param (?station=70s-80s | 90s-2000s | all-eras)
    if (typeof window !== 'undefined') {
      try {
        const params = new URLSearchParams(window.location.search);
        const sharedStation = params.get('station');
        if (
          sharedStation === 'all-eras' ||
          sharedStation === '70s-80s' ||
          sharedStation === '90s-2000s'
        ) {
          engine.selectStation(sharedStation);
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

  const breakFreq = Math.max(1, config.commercialFrequency || 3);
  const songsUntilBreak = Math.max(0, breakFreq - snap.completedSongsSinceBreak);

  const phaseBadge = (() => {
    if (!snap.stationOnline || snap.phase === 'offline') {
      return {
        label: 'STATION OFFLINE',
        dot: 'bg-rose-400',
        cls: 'bg-rose-500/15 border-rose-400/40 text-rose-200',
      };
    }
    switch (snap.phase) {
      case 'commercial-break':
        return {
          label: 'ON AIR · COMMERCIAL BREAK',
          dot: 'bg-amber-300',
          cls: 'bg-amber-500/15 border-amber-400/50 text-amber-200',
        };
      case 'welcome':
      case 'dj-intro':
        return {
          label: 'ON AIR · CHANCELLOR LIVE',
          dot: 'bg-fuchsia-400',
          cls: 'bg-fuchsia-500/15 border-fuchsia-400/50 text-fuchsia-200',
        };
      case 'crossfading':
        return {
          label: 'ON AIR · NEURAL CROSSFADE',
          dot: 'bg-cyan-300',
          cls: 'bg-cyan-500/15 border-cyan-400/50 text-cyan-200',
        };
      case 'reconnecting':
        return {
          label: 'ON AIR · AUTO-RECOVERING',
          dot: 'bg-amber-300',
          cls: 'bg-amber-500/15 border-amber-400/50 text-amber-200',
        };
      case 'playing':
        return {
          label: 'ON AIR · LIVE BROADCAST',
          dot: 'bg-emerald-400',
          cls: 'bg-emerald-500/15 border-emerald-400/45 text-emerald-200',
        };
      case 'paused':
        return {
          label: 'ON AIR · PAUSED',
          dot: 'bg-neutral-300',
          cls: 'bg-white/10 border-white/20 text-neutral-200',
        };
      case 'error':
        return {
          label: 'OFF AIR · SIGNAL INTERRUPTED',
          dot: 'bg-rose-400',
          cls: 'bg-rose-500/15 border-rose-400/40 text-rose-200',
        };
      default:
        return {
          label: 'OFF AIR · STANDBY',
          dot: 'bg-neutral-500',
          cls: 'bg-white/[0.05] border-white/15 text-neutral-300',
        };
    }
  })();

  const eligiblePool = engine.getEligiblePool();
  const radioPoweredOn = snap.listenerPowerOn && snap.phase !== 'off' && snap.phase !== 'offline';
  const ambientBackdropCover =
    snap.currentTrack?.coverUrl || '/images/genres/rnb-neo-soul.jpg';

  return (
    <div className="space-y-6">
      {/* ══════════════════════════════════════════════════════════════════════
          1. FUTURISTIC SPATIAL BROADCAST COMMAND HEADER & FREQUENCY TUNER
      ══════════════════════════════════════════════════════════════════════ */}
      <header className="relative overflow-hidden rounded-[2rem] bg-[#08070f]/95 border border-white/[0.09] shadow-[0_30px_90px_-24px_rgba(0,0,0,0.9),inset_0_1px_0_rgba(255,255,255,0.08)]">
        {/* Ambient architectural light field & precision grid */}
        <div
          className="pointer-events-none absolute inset-0 opacity-45"
          style={{
            backgroundImage:
              'radial-gradient(ellipse 65% 55% at 12% 0%, rgba(245, 195, 68, 0.16), transparent 60%), radial-gradient(ellipse 55% 55% at 88% 15%, rgba(157, 78, 221, 0.22), transparent 62%), radial-gradient(circle at 50% 100%, rgba(34, 211, 238, 0.08), transparent 55%)',
          }}
        />
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.06]"
          style={{
            backgroundImage:
              'linear-gradient(to right, rgba(255,255,255,0.4) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.4) 1px, transparent 1px)',
            backgroundSize: '44px 44px',
            maskImage: 'radial-gradient(ellipse 80% 70% at 50% 30%, black 20%, transparent 80%)',
          }}
        />
        {/* Luminous top hairline */}
        <div className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-brand-gold/70 to-transparent" />

        <div className="relative p-6 sm:p-8 lg:p-9 space-y-7">
          {/* Top Signal Telemetry Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full border text-[10px] font-mono font-bold uppercase tracking-[0.18em] backdrop-blur-md ${phaseBadge.cls}`}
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

              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/[0.04] border border-white/[0.08] text-neutral-300 text-[10px] font-mono uppercase tracking-[0.16em]">
                <Waves className="w-3 h-3 text-brand-gold" />
                <span>Spatial HD · {snap.activeStation.decadeLabel}</span>
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowShareModal(true)}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-white/[0.06] hover:bg-brand-gold/15 border border-white/15 hover:border-brand-gold/50 text-white hover:text-brand-gold text-xs font-bold transition-all cursor-pointer shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                title="Share ChanceTEK One AI Internet Radio across social media, SMS, Messenger & Famio.us"
              >
                <Share2 className="w-3.5 h-3.5 text-brand-gold" />
                <span>Share Station</span>
              </button>

              {isAdmin && (
                <Link
                  href="/admin?tab=radio"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-brand-gold/10 hover:bg-brand-gold/20 border border-brand-gold/35 text-brand-gold text-xs font-bold transition-all"
                >
                  <Sliders className="w-3.5 h-3.5" />
                  <span>Studio Admin</span>
                </Link>
              )}
            </div>
          </div>

          {/* Center Hero Title + Primary Power & Transport Rail */}
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
            <div className="space-y-3 max-w-2xl">
              <div className="inline-flex items-center gap-2 text-[11px] font-mono uppercase tracking-[0.22em] text-brand-gold/90">
                <Radio className="w-3.5 h-3.5" />
                <span>{snap.activeStation.name}</span>
                <span className="text-white/25">•</span>
                <span className="text-purple-300/90">
                  {OFFICIAL_RADIO_IDENTITY.hostName} — {OFFICIAL_RADIO_IDENTITY.hostRole}
                </span>
              </div>

              <h1 className="font-display text-3xl sm:text-5xl font-black tracking-tight text-white leading-[1.05]">
                CHANCETEK ONE{' '}
                <span className="text-transparent bg-clip-text bg-gradient-to-r from-[#ffe27a] via-brand-gold to-[#d896ff]">
                  AI RADIO
                </span>
              </h1>

              <p className="text-sm sm:text-base font-medium text-neutral-300 leading-relaxed max-w-xl">
                <span className="text-white font-semibold">
                  &ldquo;{OFFICIAL_RADIO_IDENTITY.tagline}&rdquo;
                </span>{' '}
                Autonomous Neo Soul &amp; R&amp;B broadcasting — curated, voiced, and seamlessly mixed
                live from {snap.eligibleCount} verified catalog tracks.
              </p>
            </div>

            {/* Tactile Hardware-Inspired Power & Transport Bar */}
            <div className="flex flex-wrap items-center gap-2.5 p-2 rounded-[1.5rem] bg-black/50 border border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] shrink-0">
              <button
                type="button"
                onClick={() => engine.togglePower()}
                disabled={!snap.stationOnline}
                aria-pressed={radioPoweredOn}
                className={`group relative inline-flex items-center gap-2.5 px-6 py-3.5 rounded-2xl text-xs sm:text-sm font-black uppercase tracking-[0.14em] transition-all duration-300 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  radioPoweredOn
                    ? 'bg-gradient-to-r from-emerald-500/20 to-teal-500/15 hover:from-rose-500/25 hover:to-rose-600/20 border border-emerald-400/60 hover:border-rose-400/70 text-emerald-200 hover:text-rose-100 shadow-[0_0_30px_rgba(16,185,129,0.22)]'
                    : 'bg-gradient-to-r from-[#ffe066] via-brand-gold to-amber-500 text-[#09070d] shadow-[0_10px_35px_-5px_rgba(245,195,68,0.55)] hover:brightness-110 active:scale-[0.98]'
                }`}
                title={
                  radioPoweredOn
                    ? 'Turn Radio OFF (stops music, DJ voice, and commercials immediately)'
                    : 'Turn Radio ON and start ChanceTEK One AI Internet Radio'
                }
              >
                <span
                  className={`flex items-center justify-center w-6 h-6 rounded-full ${
                    radioPoweredOn
                      ? 'bg-emerald-400/20 text-emerald-300 group-hover:bg-rose-400/20 group-hover:text-rose-200'
                      : 'bg-black/15 text-black'
                  }`}
                >
                  <Power className="w-3.5 h-3.5 stroke-[2.6]" />
                </span>
                <span>{radioPoweredOn ? 'ON AIR · Power OFF' : 'Power ON · Listen Live'}</span>
              </button>

              {radioPoweredOn && (
                <>
                  <button
                    type="button"
                    onClick={() => engine.togglePause()}
                    className="inline-flex items-center gap-2 px-5 py-3.5 rounded-2xl bg-white/[0.08] hover:bg-white/[0.14] border border-white/10 text-white text-xs font-bold uppercase tracking-wider transition-all cursor-pointer"
                  >
                    {snap.phase === 'paused' ? (
                      <>
                        <Play className="w-4 h-4 fill-brand-gold text-brand-gold" />
                        <span>Resume</span>
                      </>
                    ) : (
                      <>
                        <Pause className="w-4 h-4 fill-brand-gold text-brand-gold" />
                        <span>Pause</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => void engine.skipTrack()}
                    className="inline-flex items-center gap-1.5 px-4 py-3.5 rounded-2xl bg-white/[0.05] hover:bg-white/[0.12] border border-white/10 text-neutral-200 hover:text-white text-xs font-bold uppercase tracking-wider transition-all cursor-pointer"
                    title="Skip to next eligible track on this station"
                  >
                    <SkipForward className="w-4 h-4 text-brand-gold" />
                    <span>Next</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Precision Multi-Decade Frequency Tuner Strip */}
          <div className="pt-5 border-t border-white/[0.07] space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2 text-[10px] font-mono font-bold uppercase tracking-[0.2em] text-neutral-400">
                <AudioWaveform className="w-3.5 h-3.5 text-brand-gold" />
                <span>Frequency Tuner · Select Decade Channel</span>
              </div>
              <span className="text-[11px] text-neutral-500">
                Isolated rotation &amp; verified release-year filtering per station
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {RADIO_STATIONS.map((station, idx) => {
                const isSelected = snap.activeStationId === station.id;
                const trackCount = snap.stationPoolCounts[station.id] ?? 0;
                const isStationDisabled = config.disabledStationIds?.includes(station.id);
                const channelNum = `CH 0${idx + 1}`;

                return (
                  <button
                    key={station.id}
                    type="button"
                    onClick={() => handleSelectStation(station.id)}
                    className={`group relative text-left p-4 rounded-2xl border transition-all duration-300 cursor-pointer overflow-hidden ${
                      isSelected
                        ? 'bg-gradient-to-br from-brand-gold/[0.14] via-brand-purple/[0.10] to-black/60 border-brand-gold/70 shadow-[0_12px_36px_-10px_rgba(245,195,68,0.28)]'
                        : 'bg-white/[0.025] border-white/[0.07] hover:border-white/20 hover:bg-white/[0.05]'
                    }`}
                  >
                    {/* Active illuminated top bar */}
                    <div
                      className={`absolute inset-x-0 top-0 h-[2px] transition-opacity duration-300 ${
                        isSelected
                          ? 'opacity-100 bg-gradient-to-r from-brand-gold via-amber-200 to-brand-neon'
                          : 'opacity-0 group-hover:opacity-40 bg-white/40'
                      }`}
                    />

                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <span
                        className={`text-[10px] font-mono font-black tracking-[0.2em] ${
                          isSelected ? 'text-brand-gold' : 'text-neutral-500'
                        }`}
                      >
                        {channelNum}
                      </span>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[9px] font-mono font-bold uppercase tracking-wider ${
                          isStationDisabled
                            ? 'bg-rose-500/20 text-rose-300 border border-rose-400/35'
                            : isSelected
                              ? 'bg-brand-gold text-black'
                              : 'bg-white/[0.06] text-neutral-300 border border-white/10'
                        }`}
                      >
                        {isStationDisabled ? 'Paused' : station.decadeLabel}
                      </span>
                    </div>

                    <p
                      className={`text-sm font-extrabold tracking-tight ${
                        isSelected ? 'text-white' : 'text-neutral-200 group-hover:text-white'
                      }`}
                    >
                      {station.name}
                    </p>
                    <p className="text-[11px] text-neutral-400 mt-1 line-clamp-2 leading-relaxed">
                      {station.description}
                    </p>

                    <div className="flex items-center justify-between mt-3 pt-2.5 border-t border-white/[0.06] text-[10px] font-mono">
                      <span className={trackCount > 0 ? 'text-emerald-300/90' : 'text-amber-300/90'}>
                        {trackCount > 0 ? `${trackCount} verified tracks` : '0 verified in era'}
                      </span>
                      {isSelected ? (
                        <span className="inline-flex items-center gap-1 text-brand-gold font-bold uppercase tracking-wider">
                          <span className="w-1.5 h-1.5 rounded-full bg-brand-gold" />
                          Locked
                        </span>
                      ) : (
                        <span className="text-neutral-500 group-hover:text-neutral-300 transition-colors">
                          Tune →
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </header>

      {/* ── Graceful Status Banners (Offline · Station Switch · Recovery · Error) ── */}
      {!snap.stationOnline && (
        <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-400/35 flex items-start gap-3 text-xs text-rose-100 backdrop-blur-md">
          <WifiOff className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
          <div>
            <p className="font-mono font-bold uppercase tracking-wider text-rose-200">
              Station Temporarily Unavailable
            </p>
            <p className="mt-0.5 text-rose-100/90">{snap.stationOfflineMessage}</p>
          </div>
        </div>
      )}

      {snap.pendingStationNotice && (
        <div className="p-4 rounded-2xl bg-brand-purple/15 border border-brand-purple/40 text-xs text-purple-100 font-medium flex items-center justify-between gap-3 backdrop-blur-md">
          <span>{snap.pendingStationNotice}</span>
          {radioPoweredOn && snap.eligibleCount > 0 && (
            <button
              type="button"
              onClick={() => void engine.skipTrack()}
              className="px-3.5 py-1.5 rounded-full bg-brand-gold text-black text-[11px] font-black uppercase tracking-wider shrink-0 cursor-pointer hover:brightness-110 transition-all"
            >
              Switch Now
            </button>
          )}
        </div>
      )}

      {snap.statusNotice && (
        <div className="p-3.5 rounded-2xl bg-amber-500/12 border border-amber-400/35 text-xs text-amber-200 font-medium flex items-center gap-2.5">
          <RefreshCw className="w-4 h-4 animate-spin shrink-0 text-brand-gold" />
          <span>{snap.statusNotice}</span>
        </div>
      )}

      {snap.error && snap.stationOnline && (
        <div className="p-4 rounded-2xl bg-rose-500/12 border border-rose-400/35 text-xs text-rose-200 font-medium flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
          <span>{snap.error}</span>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════
          2. MAIN BROADCAST STAGE (LEFT 7) + CHANCELLOR NEURAL BOOTH (RIGHT 5)
      ══════════════════════════════════════════════════════════════════════ */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* ── Left 7 Cols: Spatial Now-Playing Stage & Mastering Console ──── */}
        <section className="xl:col-span-7 relative overflow-hidden rounded-[2rem] bg-[#08070f]/95 border border-white/[0.09] shadow-[0_24px_70px_-20px_rgba(0,0,0,0.88),inset_0_1px_0_rgba(255,255,255,0.07)]">
          {/* Dynamic ambient album-art mood bleed */}
          <div className="pointer-events-none absolute inset-0 overflow-hidden">
            <Image
              src={ambientBackdropCover}
              alt=""
              fill
              unoptimized
              className="object-cover opacity-[0.14] scale-110 blur-2xl transition-opacity duration-700"
            />
            <div className="absolute inset-0 bg-gradient-to-b from-[#090812]/70 via-[#08070f]/92 to-[#07060d]" />
          </div>

          <div className="relative p-6 sm:p-7 space-y-6">
            {/* Now Playing Holographic Showcase */}
            <div className="flex flex-col sm:flex-row items-center sm:items-start gap-6">
              {/* Floating Spatial Vinyl Frame */}
              <div className="relative shrink-0">
                <div
                  className={`pointer-events-none absolute -inset-2 rounded-[1.85rem] transition-opacity duration-500 ${
                    snap.isLive
                      ? 'opacity-100 bg-gradient-to-tr from-brand-gold/35 via-brand-purple/30 to-cyan-400/25 blur-md'
                      : 'opacity-0'
                  }`}
                />
                <div className="relative w-36 h-36 sm:w-44 sm:h-44 rounded-[1.5rem] overflow-hidden border border-white/20 bg-neutral-950 shadow-[0_20px_50px_-12px_rgba(0,0,0,0.9)]">
                  {snap.currentTrack?.coverUrl ? (
                    <Image
                      src={snap.currentTrack.coverUrl}
                      alt={snap.currentTrack.title}
                      fill
                      unoptimized
                      className="object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-brand-purple/25 via-[#120d22] to-black">
                      <Disc3
                        className={`w-16 h-16 text-brand-gold/90 ${snap.isLive ? 'animate-spin-slow' : ''}`}
                      />
                    </div>
                  )}

                  {/* Precision ON AIR / OFF AIR Tally Pill */}
                  <div className="absolute bottom-2.5 left-2.5 right-2.5 flex items-center justify-between px-2.5 py-1 rounded-full bg-black/75 border border-white/15 backdrop-blur-md">
                    <span className="flex items-center gap-1.5 text-[9px] font-mono font-black uppercase tracking-[0.18em]">
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          snap.isLive ? 'bg-emerald-400 animate-pulse' : 'bg-neutral-500'
                        }`}
                      />
                      <span className={snap.isLive ? 'text-brand-gold' : 'text-neutral-400'}>
                        {snap.isLive ? 'ON AIR' : 'OFF AIR'}
                      </span>
                    </span>
                    {snap.currentTrack?.releaseYear && (
                      <span className="text-[9px] font-mono text-white/75">
                        {snap.currentTrack.releaseYear}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Track Identity + Sculpted 24-Band Live Acoustic Visualizer */}
              <div className="min-w-0 flex-1 w-full text-center sm:text-left space-y-3">
                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 text-[10px] font-mono uppercase tracking-[0.16em]">
                  <span className="text-brand-gold font-bold">
                    {snap.phase === 'commercial-break'
                      ? 'Commercial Break'
                      : snap.phase === 'reconnecting'
                        ? 'Auto-Recovering Stream'
                        : snap.currentTrack && radioPoweredOn
                          ? 'Now Playing Live'
                          : 'Broadcast Ready'}
                  </span>
                  {snap.currentTrack && (
                    <>
                      <span className="text-white/20">/</span>
                      <span className="px-2 py-0.5 rounded-full bg-brand-purple/20 border border-brand-purple/35 text-purple-200">
                        {snap.currentTrack.subgenre}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-cyan-500/10 border border-cyan-400/25 text-cyan-200">
                        {snap.currentTrack.bpm} BPM
                      </span>
                    </>
                  )}
                </div>

                <div className="space-y-1">
                  <h2 className="font-display text-2xl sm:text-3xl font-black text-white tracking-tight truncate">
                    {snap.phase === 'commercial-break'
                      ? snap.activeCommercialTitle || 'ChanceTEK One Station Identification'
                      : snap.currentTrack && radioPoweredOn
                        ? snap.currentTrack.title
                        : snap.activeStation.name}
                  </h2>
                  <p className="text-sm sm:text-base text-neutral-300 truncate">
                    {snap.phase === 'commercial-break'
                      ? 'Chancellor — ChanceTEK One AI Internet Radio'
                      : snap.currentTrack && radioPoweredOn
                        ? `${snap.currentTrack.artistName}${snap.currentTrack.albumTitle ? ` · ${snap.currentTrack.albumTitle}` : ''}`
                        : `Press "Power ON · Listen Live" · Mixed by Chancellor`}
                  </p>
                </div>

                {/* Sculpted 24-Band Acoustic Spectrum Analyzer */}
                <div
                  className="h-14 px-3 py-2.5 rounded-2xl bg-black/45 border border-white/[0.06] flex items-end gap-1"
                  aria-hidden="true"
                >
                  {snap.spectrum.map((val, idx) => {
                    const pct = Math.max(12, Math.round(val * 100));
                    return (
                      <div
                        key={idx}
                        className={`flex-1 rounded-full transition-all duration-100 ${
                          snap.chancellorSpeaking
                            ? 'bg-gradient-to-t from-brand-purple via-fuchsia-400 to-[#ffe27a] shadow-[0_0_10px_rgba(199,125,255,0.45)]'
                            : snap.isLive
                              ? 'bg-gradient-to-t from-amber-500/50 via-brand-gold to-[#fff2b2]'
                              : 'bg-white/10'
                        }`}
                        style={{ height: `${pct}%` }}
                      />
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Precision Laser Progress Scrubber & Mastering Readout */}
            <div className="space-y-2">
              <div className="relative h-1.5 rounded-full bg-white/[0.08] overflow-visible">
                <div
                  className="relative h-full rounded-full bg-gradient-to-r from-brand-purple via-brand-gold to-[#fff0a6] transition-all duration-150"
                  style={{ width: `${progressPct}%` }}
                >
                  {snap.isLive && progressPct > 1 && (
                    <span className="absolute right-0 top-1/2 -translate-y-1/2 translate-x-1/2 w-3 h-3 rounded-full bg-white shadow-[0_0_12px_rgba(245,195,68,0.95)]" />
                  )}
                </div>
              </div>
              <div className="flex items-center justify-between text-[11px] font-mono text-neutral-400">
                <span className="text-neutral-200">{formatTime(snap.currentTime)}</span>
                <span className="text-[10px] tracking-wider uppercase text-neutral-400">
                  {config.crossfadeSeconds > 0
                    ? `${config.crossfadeSeconds}s Equal-Power Crossfade · ${config.loudnessNormalization ? 'Broadcast Mastered' : 'Natural Gain'}`
                    : 'Clean Radio Segue'}
                </span>
                <span>{formatTime(snap.duration)}</span>
              </div>
            </div>

            {/* Broadcast Automation Commercial Cue Rail */}
            <div className="p-4 rounded-2xl bg-white/[0.025] border border-white/[0.07] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-2">
                <p className="text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-brand-gold flex items-center gap-1.5">
                  <Megaphone className="w-3.5 h-3.5" />
                  <span>
                    {config.commercialsEnabled
                      ? `Automation Cue · Break Every ${breakFreq} Completed Songs`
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
                        className={`px-2.5 py-1 rounded-full text-[10px] font-mono font-bold border transition-all ${
                          completed
                            ? 'bg-emerald-500/15 border-emerald-400/45 text-emerald-300'
                            : isCurrentSlot
                              ? 'bg-brand-gold/20 border-brand-gold text-brand-gold shadow-[0_0_14px_rgba(245,195,68,0.25)]'
                              : 'bg-white/[0.03] border-white/[0.08] text-neutral-500'
                        }`}
                      >
                        Song {i + 1}
                      </span>
                    );
                  })}
                  <span className="text-neutral-600 text-xs">→</span>
                  <span
                    className={`px-2.5 py-1 rounded-full text-[10px] font-mono font-bold uppercase border ${
                      snap.phase === 'commercial-break'
                        ? 'bg-amber-500/25 border-amber-400 text-amber-200 animate-pulse'
                        : 'bg-brand-purple/15 border-brand-purple/35 text-purple-200'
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
                      ? 'Live Break'
                      : `${songsUntilBreak} left`
                    : 'Off'}
                </span>
              </div>
            </div>

            {/* Unified Studio Control Dock (Volume · Shuffle · Reactions · Chat · Share) */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-white/[0.07]">
              <div className="flex items-center gap-2">
                <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-white/[0.04] border border-white/[0.08]">
                  <button
                    type="button"
                    onClick={() => engine.toggleMute()}
                    className="text-neutral-300 hover:text-white cursor-pointer"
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
                    className="w-20 sm:w-24 accent-brand-gold cursor-pointer"
                    aria-label="Radio Volume"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => engine.reshuffleRotation()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white/[0.04] hover:bg-white/[0.1] border border-white/[0.08] text-xs font-bold text-neutral-200 cursor-pointer transition-all"
                  title="Generate a fresh randomized sequence for the active station"
                >
                  <Shuffle className="w-3.5 h-3.5 text-brand-gold" />
                  <span>Refresh Mix</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <ReactionButtons
                  contentId={discussionTargetId}
                  contentKey={discussionTargetKey}
                  contentType={snap.currentTrack ? 'music' : 'station'}
                  contentTitle={discussionTitle}
                  contextLocation="ChanceTEK One AI Internet Radio"
                  variant="compact"
                  showShare={false}
                />
                <button
                  type="button"
                  onClick={() => setShowDiscussion(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/[0.05] hover:bg-brand-gold/15 border border-white/12 text-xs font-bold text-neutral-200 hover:text-brand-gold cursor-pointer transition-all"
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
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-brand-gold/15 hover:bg-brand-gold/25 border border-brand-gold/40 text-xs font-bold text-brand-gold cursor-pointer transition-all"
                  title="Share this live radio station"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  <span>Share</span>
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* ── Right 5 Cols: Chancellor Neural DJ Booth & Live Briefings ───── */}
        <aside className="xl:col-span-5 space-y-5">
          {/* Chancellor Agentic AI DJ Booth */}
          <div className="relative overflow-hidden rounded-[2rem] p-6 bg-gradient-to-b from-[#150e26]/95 via-[#0d0a18]/95 to-[#08070f]/95 border border-brand-purple/35 shadow-[0_24px_60px_-20px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.08)] space-y-4">
            <div className="pointer-events-none absolute -top-16 -right-16 w-44 h-44 rounded-full bg-brand-purple/20 blur-3xl" />

            <div className="relative flex items-center justify-between gap-3">
              <div className="flex items-center gap-3.5">
                {/* Reactive Neural Voice Orb */}
                <div className="relative shrink-0">
                  {snap.chancellorSpeaking && (
                    <span className="absolute -inset-1.5 rounded-2xl bg-brand-gold/30 blur-md animate-pulse" />
                  )}
                  <div
                    className={`relative w-13 h-13 rounded-2xl flex items-center justify-center border transition-all ${
                      snap.chancellorSpeaking
                        ? 'bg-gradient-to-br from-brand-gold/30 to-brand-purple/35 border-brand-gold shadow-[0_0_24px_rgba(245,195,68,0.4)]'
                        : 'bg-white/[0.05] border-white/15'
                    }`}
                  >
                    <Mic2 className="w-6 h-6 text-brand-gold" />
                  </div>
                </div>

                <div>
                  <p className="text-[10px] font-mono font-bold uppercase tracking-[0.2em] text-brand-gold">
                    Agentic AI Radio DJ
                  </p>
                  <h3 className="font-display text-xl font-black text-white leading-tight">
                    Chancellor
                  </h3>
                  <p className="text-[11px] text-neutral-400">
                    Deep, Warm, Silky-Smooth Urban Radio Host
                  </p>
                </div>
              </div>

              <div className="flex flex-col items-end gap-1.5 shrink-0">
                <span
                  className={`px-3 py-1 rounded-full text-[10px] font-mono font-black uppercase tracking-wider border ${
                    snap.chancellorSpeaking
                      ? 'bg-brand-gold text-black border-brand-gold shadow-[0_0_16px_rgba(245,195,68,0.45)]'
                      : radioPoweredOn
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/40'
                        : 'bg-white/[0.05] text-neutral-400 border-white/10'
                  }`}
                >
                  {snap.chancellorSpeaking
                    ? 'Mic Live'
                    : radioPoweredOn
                      ? 'Monitoring'
                      : 'OFF AIR'}
                </span>
                <span className="text-[9px] font-mono text-neutral-400">
                  Voice:{' '}
                  {!config.ttsEnabled
                    ? 'Disabled'
                    : snap.ttsMetrics.serviceStatus === 'fallback'
                      ? `Fallback (${config.chancellorVoice})`
                      : `Studio (${config.chancellorVoice})`}
                </span>
              </div>
            </div>

            {/* Live On-Air Teleprompter Glass Well */}
            <div className="relative p-4 rounded-2xl bg-black/50 border border-white/[0.08] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-mono uppercase tracking-[0.16em] text-brand-neon font-bold">
                  {snap.chancellorSegmentLabel === 'Standby' || snap.chancellorSegmentLabel === 'OFF AIR'
                    ? `Station Welcome · ${snap.activeStation.shortName}`
                    : snap.chancellorSegmentLabel}
                </span>
                <Sparkles className="w-3.5 h-3.5 text-brand-gold/80 shrink-0" />
              </div>
              <div className="pl-3 border-l-2 border-brand-gold/60">
                <p className="text-xs sm:text-[13px] text-neutral-100 leading-relaxed italic">
                  &ldquo;
                  {snap.chancellorScript || OFFICIAL_RADIO_IDENTITY.primaryBranding}
                  &rdquo;
                </p>
              </div>
            </div>

            {/* Dynamic Live Telemetry Strip */}
            <div className="grid grid-cols-3 divide-x divide-white/[0.08] rounded-2xl bg-white/[0.03] border border-white/[0.06] py-3">
              <div className="text-center px-2">
                <p className="text-lg font-black text-brand-gold font-mono leading-none">
                  {snap.totalSongsPlayed}
                </p>
                <p className="text-[10px] text-neutral-400 mt-1">Songs Played</p>
              </div>
              <div className="text-center px-2">
                <p className="text-lg font-black text-purple-300 font-mono leading-none">
                  {snap.totalCommercialBreaks}
                </p>
                <p className="text-[10px] text-neutral-400 mt-1">Breaks Aired</p>
              </div>
              <div className="text-center px-2">
                <p className="text-lg font-black text-emerald-300 font-mono leading-none">
                  {snap.eligibleCount}
                </p>
                <p className="text-[10px] text-neutral-400 mt-1">Soul / R&amp;B Pool</p>
              </div>
            </div>
          </div>

          {/* Verified Weather & Entertainment Broadcast Desk */}
          <div className="rounded-[2rem] p-5 sm:p-6 bg-[#08070f]/95 border border-white/[0.09] shadow-[0_20px_50px_-20px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.06)] space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[11px] font-mono font-bold uppercase tracking-[0.2em] text-white flex items-center gap-2">
                <Sparkles className="w-3.5 h-3.5 text-brand-gold" />
                <span>Live Broadcast Briefings</span>
              </h3>
              <button
                type="button"
                onClick={() => void handleRefreshFeeds()}
                disabled={refreshingFeeds}
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-[10px] font-bold text-neutral-300 cursor-pointer transition-all"
              >
                <RefreshCw
                  className={`w-3 h-3 text-brand-gold ${refreshingFeeds ? 'animate-spin' : ''}`}
                />
                <span>Sync</span>
              </button>
            </div>

            {/* Listener City Input + Toggle Pills */}
            <form onSubmit={handleSaveLocation} className="flex items-center gap-2">
              <div className="relative flex-1">
                <MapPin className="w-3.5 h-3.5 text-brand-gold absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={locationInput}
                  onChange={(e) => setLocationInput(e.target.value)}
                  placeholder={`Your city (default: ${config.defaultWeatherLocation})`}
                  className="w-full pl-9 pr-3 py-2 rounded-full bg-white/[0.04] border border-white/10 text-xs text-white placeholder-neutral-500 focus:outline-none focus:border-brand-gold/70 transition-colors"
                />
              </div>
              <button
                type="submit"
                className="px-4 py-2 rounded-full bg-brand-gold/15 hover:bg-brand-gold/25 border border-brand-gold/40 text-brand-gold text-xs font-extrabold cursor-pointer transition-all"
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
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border font-bold cursor-pointer transition-all ${
                  prefs.weatherEnabled && config.weatherEnabled
                    ? 'bg-cyan-500/12 border-cyan-400/40 text-cyan-200'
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
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border font-bold cursor-pointer transition-all ${
                  prefs.entertainmentEnabled && config.entertainmentEnabled
                    ? 'bg-brand-purple/15 border-brand-purple/40 text-purple-200'
                    : 'bg-white/[0.03] border-white/10 text-neutral-500'
                }`}
              >
                <Newspaper className="w-3.5 h-3.5" />
                <span>
                  Entertainment: {prefs.entertainmentEnabled && config.entertainmentEnabled ? 'ON' : 'OFF'}
                </span>
              </button>
            </div>

            {/* Verified Live Weather Module */}
            <div className="p-4 rounded-2xl bg-gradient-to-br from-cyan-500/[0.06] via-white/[0.02] to-transparent border border-white/[0.07] space-y-1.5">
              <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider">
                <span className="text-cyan-300 flex items-center gap-1.5 font-bold">
                  <CloudSun className="w-3.5 h-3.5" />
                  <span>Verified Weather</span>
                </span>
                {snap.weatherReport?.localTimeFormatted && (
                  <span className="text-neutral-400 flex items-center gap-1">
                    <Clock className="w-3 h-3" />
                    {snap.weatherReport.localTimeFormatted}
                  </span>
                )}
              </div>

              {snap.weatherReport?.available ? (
                <div className="flex items-center justify-between gap-3 pt-1">
                  <div className="min-w-0">
                    <p className="text-sm font-black text-white truncate">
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
                  <p className="font-display text-3xl font-black text-transparent bg-clip-text bg-gradient-to-b from-white to-brand-gold shrink-0">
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

            {/* Verified Entertainment Headlines Module */}
            <div className="p-4 rounded-2xl bg-white/[0.02] border border-white/[0.07] space-y-2.5">
              <p className="text-[10px] font-mono font-bold uppercase tracking-wider text-purple-300 flex items-center gap-1.5">
                <Newspaper className="w-3.5 h-3.5" />
                <span>Verified Entertainment &amp; Music News</span>
              </p>
              {snap.entertainmentReport?.available && snap.entertainmentReport.items.length > 0 ? (
                <div className="divide-y divide-white/[0.06] max-h-40 overflow-y-auto pr-1">
                  {snap.entertainmentReport.items.slice(0, 3).map((item) => (
                    <div key={item.id} className="py-2 first:pt-0 last:pb-0 text-xs space-y-0.5">
                      <p className="text-white font-semibold leading-snug line-clamp-2">
                        {item.link ? (
                          <a
                            href={item.link}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="hover:text-brand-gold transition-colors inline-flex items-start gap-1"
                          >
                            <span>{item.title}</span>
                            <ExternalLink className="w-3 h-3 shrink-0 mt-0.5 opacity-60" />
                          </a>
                        ) : (
                          item.title
                        )}
                      </p>
                      <p className="text-[10px] font-mono text-neutral-400">{item.source}</p>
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
          </div>
        </aside>
      </div>

      {/* ══════════════════════════════════════════════════════════════════════
          3. ROTATION VAULT: UP NEXT · BROADCAST LOG · ERA CATALOG
      ══════════════════════════════════════════════════════════════════════ */}
      <section className="rounded-[2rem] p-5 sm:p-7 bg-[#08070f]/95 border border-white/[0.09] shadow-[0_20px_60px_-20px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.06)] space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-4">
          {/* Sleek Segmented Control Pill Bar */}
          <div className="inline-flex items-center gap-1 p-1 rounded-full bg-white/[0.04] border border-white/[0.08] flex-wrap">
            <button
              type="button"
              onClick={() => setActiveTab('up-next')}
              className={`px-4 py-1.5 rounded-full text-xs font-bold cursor-pointer transition-all ${
                activeTab === 'up-next'
                  ? 'bg-brand-gold text-black shadow-md'
                  : 'text-neutral-300 hover:text-white'
              }`}
            >
              Up Next ({snap.upNext.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('log')}
              className={`px-4 py-1.5 rounded-full text-xs font-bold cursor-pointer transition-all ${
                activeTab === 'log'
                  ? 'bg-brand-gold text-black shadow-md'
                  : 'text-neutral-300 hover:text-white'
              }`}
            >
              Broadcast Log ({snap.broadcastLog.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('pool')}
              className={`px-4 py-1.5 rounded-full text-xs font-bold cursor-pointer transition-all ${
                activeTab === 'pool'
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
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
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
                  className="group p-3.5 rounded-2xl bg-white/[0.025] hover:bg-white/[0.05] border border-white/[0.06] hover:border-brand-gold/35 flex items-center gap-3.5 transition-all"
                >
                  <div className="relative w-12 h-12 rounded-xl overflow-hidden shrink-0 border border-white/10 bg-neutral-900">
                    <Image src={track.coverUrl} alt={track.title} fill unoptimized className="object-cover" />
                    <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded-md bg-black/75 text-[9px] font-mono font-black text-brand-gold">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold text-white truncate group-hover:text-brand-gold transition-colors">
                      {track.title}
                    </p>
                    <p className="text-[11px] text-neutral-400 truncate">{track.artistName}</p>
                    <p className="text-[10px] font-mono text-purple-300/90 truncate flex items-center gap-1.5 mt-0.5">
                      <span>{track.subgenre}</span>
                      {track.releaseYear && (
                        <>
                          <span className="text-white/20">·</span>
                          <span className="text-amber-300">{track.releaseYear}</span>
                        </>
                      )}
                      <span className="text-white/20">·</span>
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
                        className={`px-2 py-0.5 rounded-full border text-[9px] font-mono font-black uppercase ${
                          entry.type === 'recovery'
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
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 max-h-80 overflow-y-auto pr-1">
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
                  <div className="relative w-11 h-11 rounded-xl overflow-hidden shrink-0 border border-white/10 bg-neutral-900">
                    <Image src={track.coverUrl} alt={track.title} fill unoptimized className="object-cover" />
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
    </div>
  );
};
