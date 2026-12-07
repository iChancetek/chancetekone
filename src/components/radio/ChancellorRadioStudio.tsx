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
  Music2,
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
import { usePlayer } from '@/lib/player/PlayerContext';
import { useAuth } from '@/lib/auth/AuthContext';
import { ReactionButtons } from '@/components/social/ReactionButtons';
import { UniversalDiscussionModal } from '@/components/social/UniversalDiscussionModal';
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
  const [commentCount, setCommentCount] = useState(0);
  const [refreshingFeeds, setRefreshingFeeds] = useState(false);

  useEffect(() => {
    engine.registerExternalPauseHook(() => {
      try {
        pauseCatalogPlayer();
      } catch { }
    });
    engine.init();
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
        label: 'STATION OFFLINE · ADMIN MAINTENANCE',
        cls: 'bg-rose-500/20 border-rose-400/60 text-rose-200',
      };
    }
    switch (snap.phase) {
      case 'commercial-break':
        return {
          label: 'ON AIR · COMMERCIAL BREAK',
          cls: 'bg-amber-500/20 border-amber-400 text-amber-300',
        };
      case 'welcome':
      case 'dj-intro':
        return {
          label: 'ON AIR · CHANCELLOR SPEAKING LIVE',
          cls: 'bg-brand-purple/30 border-brand-neon text-brand-neon',
        };
      case 'crossfading':
        return {
          label: 'ON AIR · SMOOTH CROSSFADE',
          cls: 'bg-cyan-500/20 border-cyan-400 text-cyan-200',
        };
      case 'reconnecting':
        return {
          label: 'ON AIR · AUTO-RECOVERING STREAM',
          cls: 'bg-amber-500/20 border-amber-400 text-amber-200',
        };
      case 'playing':
        return {
          label: 'ON AIR · LIVE BROADCAST',
          cls: 'bg-emerald-500/20 border-emerald-400 text-emerald-300',
        };
      case 'paused':
        return {
          label: 'ON AIR · PAUSED',
          cls: 'bg-white/10 border-white/25 text-neutral-200',
        };
      case 'error':
        return {
          label: 'OFF AIR · SIGNAL INTERRUPTED',
          cls: 'bg-rose-500/20 border-rose-400 text-rose-200',
        };
      default:
        return {
          label: 'OFF AIR · RADIO OFF',
          cls: 'bg-white/5 border-white/15 text-neutral-300',
        };
    }
  })();

  const eligiblePool = engine.getEligiblePool();
  const radioPoweredOn = snap.listenerPowerOn && snap.phase !== 'off' && snap.phase !== 'offline';

  return (
    <div className="space-y-6">
      {/* ── 1. Official Station Broadcast Header + Dedicated Listener ON/OFF Power Control ── */}
      <header className="relative overflow-hidden rounded-3xl p-6 sm:p-8 bg-gradient-to-br from-[#1b0f30] via-[#0d0a1a] to-[#1a1208] border border-brand-gold/40 shadow-[0_0_50px_rgba(245,195,68,0.14)] space-y-5">
        <div className="pointer-events-none absolute -top-24 -right-24 w-72 h-72 rounded-full bg-brand-gold/10 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 -left-16 w-72 h-72 rounded-full bg-brand-purple/20 blur-3xl" />

        <div className="relative flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-3 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-2 px-3 py-1 rounded-full border text-[10px] font-black uppercase tracking-widest ${phaseBadge.cls}`}
              >
                <span
                  className={`w-2 h-2 rounded-full bg-current ${snap.isLive ? 'animate-pulse' : 'opacity-60'}`}
                />
                <span>{phaseBadge.label}</span>
              </span>
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-brand-purple/20 border border-brand-purple/40 text-purple-200 text-[10px] font-black uppercase tracking-wider">
                <Music2 className="w-3 h-3 text-brand-gold" />
                <span>{snap.activeStation.name}</span>
              </span>
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/5 border border-white/10 text-neutral-300 text-[10px] font-mono">
                <Mic2 className="w-3 h-3 text-brand-gold" />
                <span>
                  Hosted by {OFFICIAL_RADIO_IDENTITY.hostName} — {OFFICIAL_RADIO_IDENTITY.hostRole}
                </span>
              </span>
            </div>

            <div>
              <h1 className="text-2xl sm:text-4xl font-black tracking-tight text-white">
                {OFFICIAL_RADIO_IDENTITY.stationName}
              </h1>
              <p className="text-sm sm:text-base font-bold text-transparent bg-clip-text bg-gradient-to-r from-brand-gold via-amber-200 to-purple-300 mt-1">
                &ldquo;{OFFICIAL_RADIO_IDENTITY.tagline}&rdquo;
              </p>
            </div>

            <p className="text-xs sm:text-sm text-neutral-300 leading-relaxed">
              {OFFICIAL_RADIO_IDENTITY.primaryBranding} Currently tuned to{' '}
              <strong className="text-brand-gold">{snap.activeStation.name}</strong> (
              {snap.activeStation.decadeLabel} · {snap.eligibleCount} eligible verified tracks).
            </p>
          </div>

          {/* Dedicated Listener Station ON/OFF Power Switch + Live Controls */}
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => engine.togglePower()}
              disabled={!snap.stationOnline}
              aria-pressed={radioPoweredOn}
              className={`inline-flex items-center gap-2.5 px-6 py-3.5 rounded-2xl text-xs sm:text-sm font-black uppercase tracking-wider transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                radioPoweredOn
                  ? 'bg-emerald-500/20 hover:bg-rose-500/25 border-2 border-emerald-400 hover:border-rose-400 text-emerald-200 hover:text-rose-200 shadow-[0_0_24px_rgba(16,185,129,0.28)]'
                  : 'bg-gradient-to-r from-[#ffd700] via-amber-400 to-amber-500 text-black shadow-[0_0_32px_rgba(245,195,68,0.45)] hover:scale-105 active:scale-95'
              }`}
              title={
                radioPoweredOn
                  ? 'Turn Radio OFF (stops music, DJ voice, and commercials immediately)'
                  : 'Turn Radio ON and start ChanceTEK One AI Internet Radio'
              }
            >
              <Power className="w-4 h-4" />
              <span>{radioPoweredOn ? 'Radio ON · Turn OFF' : 'Turn Radio ON'}</span>
            </button>

            {radioPoweredOn && (
              <>
                <button
                  type="button"
                  onClick={() => engine.togglePause()}
                  className="inline-flex items-center gap-2 px-5 py-3.5 rounded-2xl bg-gradient-to-r from-[#ffd700] via-amber-400 to-amber-500 text-black text-xs font-black uppercase tracking-wider shadow-[0_0_24px_rgba(245,195,68,0.35)] hover:scale-105 active:scale-95 transition-all cursor-pointer"
                >
                  {snap.phase === 'paused' ? (
                    <>
                      <Play className="w-4 h-4 fill-current" />
                      <span>Resume</span>
                    </>
                  ) : (
                    <>
                      <Pause className="w-4 h-4 fill-current" />
                      <span>Pause</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void engine.skipTrack()}
                  className="inline-flex items-center gap-1.5 px-4 py-3.5 rounded-2xl bg-white/10 hover:bg-white/15 border border-white/15 text-white text-xs font-bold transition-all cursor-pointer"
                  title="Skip to next eligible track on this station"
                >
                  <SkipForward className="w-4 h-4 text-brand-gold" />
                  <span>Next</span>
                </button>
              </>
            )}

            {isAdmin && (
              <Link
                href="/admin?tab=radio"
                className="inline-flex items-center gap-1.5 px-4 py-3.5 rounded-2xl bg-white/5 hover:bg-white/10 border border-brand-gold/30 text-brand-gold text-xs font-bold transition-all"
              >
                <Sliders className="w-3.5 h-3.5" />
                <span>Admin Controls</span>
              </Link>
            )}
          </div>
        </div>

        {/* ── Selectable Decade-Based Neo Soul / R&B Stations ───────────────── */}
        <div className="relative pt-4 border-t border-white/10 space-y-2.5">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <p className="text-[10px] font-black uppercase tracking-widest text-brand-gold flex items-center gap-1.5">
              <Radio className="w-3.5 h-3.5" />
              <span>Select Neo Soul / R&amp;B Decade Station</span>
            </p>
            <span className="text-[11px] text-neutral-400">
              Each station maintains its own queue, verified decade filter, and rotation history
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {RADIO_STATIONS.map((station) => {
              const isSelected = snap.activeStationId === station.id;
              const trackCount = snap.stationPoolCounts[station.id] ?? 0;
              const isStationDisabled = config.disabledStationIds?.includes(station.id);

              return (
                <button
                  key={station.id}
                  type="button"
                  onClick={() => handleSelectStation(station.id)}
                  className={`text-left p-3.5 rounded-2xl border transition-all cursor-pointer ${
                    isSelected
                      ? 'bg-brand-gold/15 border-brand-gold shadow-[0_0_24px_rgba(245,195,68,0.22)]'
                      : 'bg-black/35 border-white/10 hover:border-brand-gold/40 hover:bg-white/[0.04]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`text-xs font-black ${
                        isSelected ? 'text-brand-gold' : 'text-white'
                      }`}
                    >
                      {station.name}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[9px] font-mono font-black uppercase ${
                        isStationDisabled
                          ? 'bg-rose-500/20 text-rose-300 border border-rose-400/40'
                          : isSelected
                            ? 'bg-brand-gold text-black'
                            : 'bg-white/10 text-neutral-300'
                      }`}
                    >
                      {isStationDisabled ? 'Paused' : station.decadeLabel}
                    </span>
                  </div>
                  <p className="text-[11px] text-neutral-400 mt-1 line-clamp-2">
                    {station.description}
                  </p>
                  <div className="flex items-center justify-between mt-2 text-[10px] font-mono">
                    <span className={trackCount > 0 ? 'text-emerald-300' : 'text-amber-300'}>
                      {trackCount > 0
                        ? `${trackCount} verified tracks`
                        : '0 verified tracks in era'}
                    </span>
                    {isSelected && (
                      <span className="text-brand-gold font-black uppercase">Selected</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {/* Station Offline / Pending Station Switch / Reconnecting / Error Banners */}
      {!snap.stationOnline && (
        <div className="p-4 rounded-2xl bg-rose-500/15 border border-rose-400/45 flex items-start gap-3 text-xs text-rose-100">
          <WifiOff className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
          <div>
            <p className="font-black uppercase tracking-wider text-rose-200">
              Station Temporarily Unavailable
            </p>
            <p className="mt-0.5 text-rose-100/90">{snap.stationOfflineMessage}</p>
          </div>
        </div>
      )}

      {snap.pendingStationNotice && (
        <div className="p-3.5 rounded-2xl bg-brand-purple/20 border border-brand-purple/50 text-xs text-purple-100 font-semibold flex items-center justify-between gap-3">
          <span>{snap.pendingStationNotice}</span>
          {radioPoweredOn && snap.eligibleCount > 0 && (
            <button
              type="button"
              onClick={() => void engine.skipTrack()}
              className="px-3 py-1 rounded-xl bg-brand-gold text-black text-[11px] font-black uppercase shrink-0 cursor-pointer"
            >
              Switch Now
            </button>
          )}
        </div>
      )}

      {snap.statusNotice && (
        <div className="p-3.5 rounded-2xl bg-amber-500/15 border border-amber-400/40 text-xs text-amber-200 font-semibold flex items-center gap-2">
          <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
          <span>{snap.statusNotice}</span>
        </div>
      )}

      {snap.error && snap.stationOnline && (
        <div className="p-4 rounded-2xl bg-rose-500/15 border border-rose-400/40 text-xs text-rose-200 font-semibold flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
          <span>{snap.error}</span>
        </div>
      )}

      {/* ── 2. Main On-Air Studio Deck + Chancellor Voice Booth ───────────── */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Left 7 Cols: Live Radio Player Console */}
        <section className="xl:col-span-7 rounded-3xl p-5 sm:p-6 bg-[#0b0916]/95 border border-white/10 shadow-2xl space-y-5">
          {/* Now Playing Showcase */}
          <div className="flex flex-col sm:flex-row items-start sm:items-center gap-5">
            <div className="relative w-28 h-28 sm:w-32 sm:h-32 rounded-2xl overflow-hidden border-2 border-brand-gold/50 shrink-0 bg-neutral-900 shadow-[0_0_30px_rgba(245,195,68,0.2)]">
              {snap.currentTrack?.coverUrl ? (
                <Image
                  src={snap.currentTrack.coverUrl}
                  alt={snap.currentTrack.title}
                  fill
                  unoptimized
                  className="object-cover"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-brand-purple/30 to-black">
                  <Disc3
                    className={`w-12 h-12 text-brand-gold ${snap.isLive ? 'animate-spin-slow' : ''}`}
                  />
                </div>
              )}
              <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded-full bg-black/80 border border-brand-gold/60 text-[9px] font-black uppercase tracking-widest flex items-center gap-1">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    snap.isLive ? 'bg-emerald-400 animate-pulse' : 'bg-neutral-500'
                  }`}
                />
                <span className={snap.isLive ? 'text-brand-gold' : 'text-neutral-400'}>
                  {snap.isLive ? 'ON AIR' : 'OFF AIR'}
                </span>
              </div>
            </div>

            <div className="min-w-0 flex-1 space-y-2 w-full">
              <div className="flex flex-wrap items-center gap-2 text-[10px] font-black uppercase tracking-widest">
                <span className="text-brand-gold">
                  {snap.phase === 'commercial-break'
                    ? 'Commercial Break In Progress'
                    : snap.phase === 'reconnecting'
                      ? 'Auto-Recovering Stream'
                      : snap.currentTrack && radioPoweredOn
                        ? 'Now Playing On Air'
                        : 'Radio OFF AIR'}
                </span>
                {snap.currentTrack && (
                  <>
                    <span className="text-neutral-600">•</span>
                    <span className="text-purple-300">{snap.currentTrack.subgenre}</span>
                    {snap.currentTrack.releaseYear && (
                      <>
                        <span className="text-neutral-600">•</span>
                        <span className="font-mono text-amber-300">
                          {snap.currentTrack.releaseYear}
                        </span>
                      </>
                    )}
                    <span className="text-neutral-600">•</span>
                    <span className="font-mono text-cyan-300">{snap.currentTrack.bpm} BPM</span>
                  </>
                )}
              </div>

              <h2 className="text-xl sm:text-2xl font-black text-white truncate">
                {snap.phase === 'commercial-break'
                  ? snap.activeCommercialTitle || 'ChanceTEK One Station Identification'
                  : snap.currentTrack && radioPoweredOn
                    ? snap.currentTrack.title
                    : `Turn Radio ON — ${snap.activeStation.name}`}
              </h2>
              <p className="text-sm text-neutral-300 truncate">
                {snap.phase === 'commercial-break'
                  ? 'Chancellor — ChanceTEK One AI Internet Radio'
                  : snap.currentTrack && radioPoweredOn
                    ? `${snap.currentTrack.artistName}${snap.currentTrack.albumTitle ? ` · ${snap.currentTrack.albumTitle}` : ''}`
                    : `${snap.activeStation.decadeLabel} · Selected & Mixed by Chancellor`}
              </p>

              {/* Live Web Audio Spectrum Visualizer */}
              <div className="h-10 flex items-end gap-1 pt-1" aria-hidden="true">
                {snap.spectrum.map((val, idx) => (
                  <div
                    key={idx}
                    className={`flex-1 rounded-full transition-all duration-100 ${
                      snap.chancellorSpeaking
                        ? 'bg-gradient-to-t from-brand-purple via-brand-neon to-brand-gold'
                        : 'bg-gradient-to-t from-brand-gold/40 via-brand-gold to-amber-200'
                    }`}
                    style={{ height: `${Math.max(10, Math.round(val * 100))}%` }}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Track Progress Bar */}
          <div className="space-y-1.5">
            <div className="h-2 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-brand-purple via-brand-gold to-amber-300 transition-all duration-150"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono text-neutral-400">
              <span>{formatTime(snap.currentTime)}</span>
              <span className="text-neutral-400">
                {config.crossfadeSeconds > 0
                  ? `Smooth ${config.crossfadeSeconds}s Crossfade · ${config.loudnessNormalization ? 'Loudness Normalized' : 'Natural Gain'}`
                  : 'Clean Radio Segue'}
              </span>
              <span>{formatTime(snap.duration)}</span>
            </div>
          </div>

          {/* Every-3-Songs Commercial Break Cadence Bar */}
          <div className="p-3.5 rounded-2xl bg-white/[0.03] border border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <p className="text-[10px] font-black uppercase tracking-widest text-brand-gold flex items-center gap-1.5">
                <Megaphone className="w-3.5 h-3.5" />
                <span>
                  {config.commercialsEnabled
                    ? `Commercial Break Cadence (Every ${breakFreq} Completed Songs)`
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
                      className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold border ${
                        completed
                          ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-300'
                          : isCurrentSlot
                            ? 'bg-brand-gold/20 border-brand-gold text-brand-gold animate-pulse'
                            : 'bg-white/5 border-white/10 text-neutral-500'
                      }`}
                    >
                      Song {i + 1}
                    </span>
                  );
                })}
                <span className="text-neutral-500 text-xs">→</span>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase border ${
                    snap.phase === 'commercial-break'
                      ? 'bg-amber-500/30 border-amber-400 text-amber-200 animate-pulse'
                      : 'bg-brand-purple/20 border-brand-purple/40 text-purple-200'
                  }`}
                >
                  Commercial Break
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {snap.isLive && config.commercialsEnabled && (
                <button
                  type="button"
                  onClick={() => void engine.triggerManualCommercialBreakPreview()}
                  className="px-3 py-1.5 rounded-xl bg-brand-purple/25 hover:bg-brand-purple/40 border border-brand-purple/50 text-purple-100 text-[11px] font-bold transition-all cursor-pointer"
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

          {/* Bottom Controls: Volume, Reshuffle, Live Emoji Reactions & Discussion */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-white/10">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => engine.toggleMute()}
                className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-neutral-300 hover:text-white cursor-pointer"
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
                className="w-24 sm:w-28 accent-brand-gold cursor-pointer"
                aria-label="Radio Volume"
              />
              <button
                type="button"
                onClick={() => engine.reshuffleRotation()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-neutral-200 cursor-pointer"
                title="Generate a fresh randomized sequence for the active station"
              >
                <Shuffle className="w-3.5 h-3.5 text-brand-gold" />
                <span>Refresh Rotation</span>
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
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/5 hover:bg-brand-gold/15 border border-white/15 text-xs font-bold text-neutral-200 hover:text-brand-gold cursor-pointer"
              >
                <MessageSquare className="w-3.5 h-3.5 text-brand-gold" />
                <span>Live Chat</span>
                <span className="px-1.5 py-0.5 rounded-full bg-brand-gold/20 text-brand-gold font-mono text-[10px] font-black">
                  {commentCount}
                </span>
              </button>
            </div>
          </div>
        </section>

        {/* Right 5 Cols: Chancellor On-Air Booth + Live Weather & Entertainment */}
        <aside className="xl:col-span-5 space-y-4">
          {/* Chancellor Agentic DJ Persona, TTS Status & Live Transcript */}
          <div className="rounded-3xl p-5 bg-gradient-to-br from-[#190e2c] via-[#100c1e] to-[#0a0914] border border-brand-purple/40 shadow-xl space-y-3.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div
                  className={`w-12 h-12 rounded-2xl flex items-center justify-center border ${
                    snap.chancellorSpeaking
                      ? 'bg-brand-gold/20 border-brand-gold shadow-[0_0_20px_rgba(245,195,68,0.4)] animate-pulse'
                      : 'bg-brand-purple/20 border-brand-purple/40'
                  }`}
                >
                  <Mic2 className="w-6 h-6 text-brand-gold" />
                </div>
                <div>
                  <p className="text-[10px] font-black uppercase tracking-widest text-brand-gold">
                    Agentic AI Radio DJ
                  </p>
                  <h3 className="text-lg font-black text-white">Chancellor</h3>
                  <p className="text-[11px] text-neutral-400">
                    Deep, Warm, Silky-Smooth Urban Radio Host
                  </p>
                </div>
              </div>
              <div className="flex flex-col items-end gap-1">
                <span
                  className={`px-2.5 py-1 rounded-full text-[10px] font-black uppercase border ${
                    snap.chancellorSpeaking
                      ? 'bg-brand-gold text-black border-brand-gold'
                      : radioPoweredOn
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/40'
                        : 'bg-white/5 text-neutral-400 border-white/10'
                  }`}
                >
                  {snap.chancellorSpeaking
                    ? 'Mic Live'
                    : radioPoweredOn
                      ? 'Monitoring'
                      : 'OFF AIR'}
                </span>
                <span className="text-[9px] font-mono text-neutral-400">
                  TTS:{' '}
                  {!config.ttsEnabled
                    ? 'Disabled'
                    : snap.ttsMetrics.serviceStatus === 'fallback'
                      ? `Fallback (${config.chancellorVoice})`
                      : `Active (${config.chancellorVoice})`}
                </span>
              </div>
            </div>

            <div className="p-3.5 rounded-2xl bg-black/45 border border-white/10 space-y-1.5">
              <p className="text-[10px] font-mono uppercase tracking-wider text-brand-neon">
                {snap.chancellorSegmentLabel === 'Standby' || snap.chancellorSegmentLabel === 'OFF AIR'
                  ? `Chancellor — Station Welcome (${snap.activeStation.shortName})`
                  : snap.chancellorSegmentLabel}
              </p>
              <p className="text-xs sm:text-sm text-neutral-100 leading-relaxed italic">
                &ldquo;
                {snap.chancellorScript || OFFICIAL_RADIO_IDENTITY.primaryBranding}
                &rdquo;
              </p>
            </div>

            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="p-2.5 rounded-2xl bg-white/[0.03] border border-white/5">
                <p className="text-base font-black text-brand-gold font-mono">{snap.totalSongsPlayed}</p>
                <p className="text-[10px] text-neutral-400">Songs Played</p>
              </div>
              <div className="p-2.5 rounded-2xl bg-white/[0.03] border border-white/5">
                <p className="text-base font-black text-purple-300 font-mono">{snap.totalCommercialBreaks}</p>
                <p className="text-[10px] text-neutral-400">Breaks Aired</p>
              </div>
              <div className="p-2.5 rounded-2xl bg-white/[0.03] border border-white/5">
                <p className="text-base font-black text-emerald-300 font-mono">{snap.eligibleCount}</p>
                <p className="text-[10px] text-neutral-400">Soul / R&amp;B Pool</p>
              </div>
            </div>
          </div>

          {/* Verified Weather & Entertainment Live Broadcast Desk */}
          <div className="rounded-3xl p-5 bg-[#0b0916]/95 border border-white/10 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-black uppercase tracking-widest text-white flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-brand-gold" />
                <span>Live Broadcast Briefings</span>
              </h3>
              <button
                type="button"
                onClick={() => void handleRefreshFeeds()}
                disabled={refreshingFeeds}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-[10px] font-bold text-neutral-300 cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 text-brand-gold ${refreshingFeeds ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            {/* Listener Location Preference for Verified Weather */}
            <form onSubmit={handleSaveLocation} className="flex items-center gap-2">
              <div className="relative flex-1">
                <MapPin className="w-3.5 h-3.5 text-brand-gold absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={locationInput}
                  onChange={(e) => setLocationInput(e.target.value)}
                  placeholder={`Your city (default: ${config.defaultWeatherLocation})`}
                  className="w-full pl-8 pr-3 py-2 rounded-xl bg-white/5 border border-white/10 text-xs text-white placeholder-neutral-500 focus:outline-none focus:border-brand-gold"
                />
              </div>
              <button
                type="submit"
                className="px-3 py-2 rounded-xl bg-brand-gold/20 hover:bg-brand-gold/30 border border-brand-gold/40 text-brand-gold text-xs font-extrabold cursor-pointer"
              >
                Set City
              </button>
            </form>

            {/* Listener Briefing Toggles */}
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
                    ? 'bg-cyan-500/15 border-cyan-400/40 text-cyan-200'
                    : 'bg-white/5 border-white/10 text-neutral-500'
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
                    ? 'bg-purple-500/20 border-purple-400/40 text-purple-200'
                    : 'bg-white/5 border-white/10 text-neutral-500'
                }`}
              >
                <Newspaper className="w-3.5 h-3.5" />
                <span>
                  Entertainment: {prefs.entertainmentEnabled && config.entertainmentEnabled ? 'ON' : 'OFF'}
                </span>
              </button>
            </div>

            {/* Verified Live Weather Card */}
            <div className="p-3.5 rounded-2xl bg-white/[0.03] border border-white/10 space-y-1">
              <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider">
                <span className="text-cyan-300 flex items-center gap-1">
                  <CloudSun className="w-3.5 h-3.5" />
                  <span>Verified Weather</span>
                </span>
                {snap.weatherReport?.localTimeFormatted && (
                  <span className="text-neutral-400 font-mono flex items-center gap-1">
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
                        ? ` · High ${snap.weatherReport.highF}° / Low ${snap.weatherReport.lowF}°`
                        : ''}
                    </p>
                    {snap.weatherReport.precipitationText && (
                      <p className="text-[11px] text-cyan-300 mt-0.5">
                        {snap.weatherReport.precipitationText}
                      </p>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-2xl font-black text-brand-gold font-mono">
                      {snap.weatherReport.temperatureF}°F
                    </p>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-neutral-500 pt-1">
                  {config.weatherEnabled && prefs.weatherEnabled
                    ? 'Weather data unavailable — Chancellor will skip weather reports (never fabricated).'
                    : 'Weather updates are turned off for this session.'}
                </p>
              )}
            </div>

            {/* Verified Live Entertainment Headlines */}
            <div className="p-3.5 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2">
              <p className="text-[10px] font-bold uppercase tracking-wider text-purple-300 flex items-center gap-1">
                <Newspaper className="w-3.5 h-3.5" />
                <span>Verified Entertainment &amp; Music News</span>
              </p>
              {snap.entertainmentReport?.available && snap.entertainmentReport.items.length > 0 ? (
                <div className="space-y-2 max-h-36 overflow-y-auto pr-1">
                  {snap.entertainmentReport.items.slice(0, 3).map((item) => (
                    <div key={item.id} className="text-xs space-y-0.5">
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
                      <p className="text-[10px] text-neutral-400">{item.source}</p>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-neutral-500">
                  {config.entertainmentEnabled && prefs.entertainmentEnabled
                    ? 'Live entertainment feed unavailable — Chancellor will skip headlines (never fabricated).'
                    : 'Entertainment updates are turned off for this session.'}
                </p>
              )}
            </div>
          </div>
        </aside>
      </div>

      {/* ── 3. Dynamic Queue, Broadcast Log & Eligible Catalog Inspector ──── */}
      <section className="rounded-3xl p-5 sm:p-6 bg-[#0b0916]/95 border border-white/10 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3">
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => setActiveTab('up-next')}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-extrabold cursor-pointer transition-all ${
                activeTab === 'up-next'
                  ? 'bg-brand-gold text-black'
                  : 'bg-white/5 text-neutral-300 hover:text-white'
              }`}
            >
              Up Next ({snap.upNext.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('log')}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-extrabold cursor-pointer transition-all ${
                activeTab === 'log'
                  ? 'bg-brand-gold text-black'
                  : 'bg-white/5 text-neutral-300 hover:text-white'
              }`}
            >
              Broadcast Log ({snap.broadcastLog.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('pool')}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-extrabold cursor-pointer transition-all ${
                activeTab === 'pool'
                  ? 'bg-brand-gold text-black'
                  : 'bg-white/5 text-neutral-300 hover:text-white'
              }`}
            >
              {snap.activeStation.shortName} Catalog ({eligiblePool.length})
            </button>
          </div>
          <span className="text-[11px] text-neutral-400 flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
            <span>Direct ChanceTEK One catalog · verified era metadata · zero duplicates</span>
          </span>
        </div>

        {activeTab === 'up-next' && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {snap.upNext.length === 0 ? (
              <p className="text-xs text-neutral-400 col-span-full py-4">
                {snap.eligibleCount === 0
                  ? `No verified ${snap.activeStation.decadeLabel} tracks are currently available for ${snap.activeStation.name}.`
                  : 'Turn Radio ON to start a fresh Neo Soul / R&B broadcast rotation.'}
              </p>
            ) : (
              snap.upNext.map((track, idx) => (
                <div
                  key={`${track.id}_${idx}`}
                  className="p-3 rounded-2xl bg-white/[0.03] border border-white/5 flex items-center gap-3"
                >
                  <div className="relative w-11 h-11 rounded-xl overflow-hidden shrink-0 border border-white/10 bg-neutral-900">
                    <Image src={track.coverUrl} alt={track.title} fill unoptimized className="object-cover" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold text-white truncate">
                      <span className="text-brand-gold font-mono mr-1.5">#{idx + 1}</span>
                      {track.title}
                    </p>
                    <p className="text-[11px] text-neutral-400 truncate">{track.artistName}</p>
                    <p className="text-[10px] font-mono text-purple-300 truncate flex items-center gap-1">
                      <span>{track.subgenre}</span>
                      {track.releaseYear && (
                        <>
                          <span>·</span>
                          <span className="text-amber-300">{track.releaseYear}</span>
                        </>
                      )}
                      <span>· {track.bpm} BPM</span>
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
              <p className="text-xs text-neutral-400 py-4">
                No broadcast events yet — turn Radio ON to start Chancellor&apos;s broadcast.
              </p>
            ) : (
              snap.broadcastLog.map((entry) => (
                <div
                  key={entry.id}
                  className="p-3 rounded-2xl bg-white/[0.03] border border-white/5 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded-md border text-[9px] font-black uppercase ${
                          entry.type === 'recovery'
                            ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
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
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-80 overflow-y-auto pr-1">
            {eligiblePool.length === 0 ? (
              <p className="text-xs text-neutral-400 col-span-full py-4">
                No tracks with verified {snap.activeStation.decadeLabel} release years found yet.
              </p>
            ) : (
              eligiblePool.map((track) => (
                <div
                  key={track.id}
                  className="p-2.5 rounded-2xl bg-white/[0.03] border border-white/5 flex items-center gap-3"
                >
                  <div className="relative w-10 h-10 rounded-xl overflow-hidden shrink-0 border border-white/10 bg-neutral-900">
                    <Image src={track.coverUrl} alt={track.title} fill unoptimized className="object-cover" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold text-white truncate">{track.title}</p>
                    <p className="text-[11px] text-neutral-400 truncate">{track.artistName}</p>
                    <p className="text-[10px] text-emerald-300 flex items-center gap-1 truncate">
                      <CheckCircle2 className="w-3 h-3 shrink-0" />
                      <span>{track.subgenre}</span>
                      {track.releaseYear && (
                        <span className="inline-flex items-center gap-0.5 text-amber-300 font-mono">
                          <Calendar className="w-2.5 h-2.5" />
                          {track.releaseYear}
                        </span>
                      )}
                      <span>· {track.bpm} BPM</span>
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
    </div>
  );
};
