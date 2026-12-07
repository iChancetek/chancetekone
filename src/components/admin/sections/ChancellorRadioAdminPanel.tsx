'use client';

import React, { useEffect, useState } from 'react';
import {
  Radio,
  Mic2,
  Megaphone,
  CloudSun,
  Newspaper,
  Sliders,
  Plus,
  Trash2,
  CheckCircle2,
  XCircle,
  Volume2,
  Save,
  Loader2,
  Music2,
  Eye,
  EyeOff,
} from 'lucide-react';
import {
  AiRadioConfig,
  ChancellorVoiceId,
  DEFAULT_AI_RADIO_CONFIG,
  DjIntroFrequency,
  OFFICIAL_RADIO_IDENTITY,
  RadioCommercialSpot,
} from '@/types/aiRadio';
import { MusicCatalogService } from '@/lib/music/MusicCatalogService';
import { classifyTrackForNeoSoulRnbRadio } from '@/lib/radio/chancellorCatalogIntelligence';
import { getChancellorBroadcastEngine } from '@/lib/radio/chancellorBroadcastEngine';
import { useAuth } from '@/lib/auth/AuthContext';
import { auth } from '@/lib/firebase/client';

export const ChancellorRadioAdminPanel: React.FC = () => {
  const { profile, user } = useAuth();
  const [config, setConfig] = useState<AiRadioConfig>(DEFAULT_AI_RADIO_CONFIG);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [auditioningId, setAuditioningId] = useState<string | null>(null);
  const [showCatalogInspector, setShowCatalogInspector] = useState(false);

  const [newSpotTitle, setNewSpotTitle] = useState('');
  const [newSpotScript, setNewSpotScript] = useState('');
  const [newSpotAudioUrl, setNewSpotAudioUrl] = useState('');
  const [newSpotCategory, setNewSpotCategory] = useState<RadioCommercialSpot['category']>('station-id');

  const allTracks = MusicCatalogService.getAllTracks();

  useEffect(() => {
    fetch('/api/ai-radio/config', { cache: 'no-store' })
      .then((r) => r.json())
      .then((body) => {
        if (body?.ok && body.config) {
          setConfig(body.config);
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const flash = (msg: string) => {
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg((cur) => (cur === msg ? null : cur)), 4000);
  };

  const persistConfig = async (nextConfig: AiRadioConfig, successNote: string) => {
    setSaving(true);
    setConfig(nextConfig);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const adminEmail = (profile?.email || user?.email || 'admin@chancetekone.com').trim().toLowerCase();
      headers['x-admin-email'] = adminEmail;
      headers['x-user-email'] = adminEmail;
      try {
        if (auth?.currentUser) {
          const token = await auth.currentUser.getIdToken();
          if (token) headers['Authorization'] = `Bearer ${token}`;
        }
      } catch { }

      const res = await fetch('/api/ai-radio/config', {
        method: 'POST',
        headers,
        body: JSON.stringify({ config: nextConfig }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) {
        flash(body?.error || 'Could not save broadcast settings.');
        return;
      }
      setConfig(body.config);
      getChancellorBroadcastEngine().applyConfig(body.config);
      flash(successNote);
    } catch {
      flash('Network error saving broadcast settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleAddCommercial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSpotScript.trim()) return;
    const spot: RadioCommercialSpot = {
      id: `comm-custom-${Date.now()}`,
      title: newSpotTitle.trim() || `Custom Spot #${config.commercials.length + 1}`,
      category: newSpotCategory,
      script: newSpotScript.trim(),
      approved: true,
      ...(newSpotAudioUrl.trim() ? { audioUrl: newSpotAudioUrl.trim() } : {}),
      createdAt: new Date().toISOString(),
    };
    const next = { ...config, commercials: [spot, ...config.commercials] };
    setNewSpotTitle('');
    setNewSpotScript('');
    setNewSpotAudioUrl('');
    await persistConfig(next, `Added and approved "${spot.title}".`);
  };

  const handleToggleCommercialApproved = async (spotId: string) => {
    const next = {
      ...config,
      commercials: config.commercials.map((c) =>
        c.id === spotId ? { ...c, approved: !c.approved } : c
      ),
    };
    await persistConfig(next, 'Updated commercial approval status.');
  };

  const handleDeleteCommercial = async (spotId: string) => {
    const next = {
      ...config,
      commercials: config.commercials.filter((c) => c.id !== spotId),
    };
    await persistConfig(next, 'Removed commercial spot from rotation.');
  };

  const handleAuditionSpot = async (spot: RadioCommercialSpot) => {
    setAuditioningId(spot.id);
    try {
      const res = await fetch('/api/ai-radio/chancellor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          segmentType: 'preview-voice',
          script: spot.script,
        }),
      });
      const body = await res.json().catch(() => null);
      if (body?.audioUrl) {
        const audio = new Audio(body.audioUrl);
        await audio.play();
        flash(`Auditioning Chancellor (${body.voice} · ${body.modelUsed})`);
      } else {
        flash('Voice audition unavailable (check OpenAI API key configuration).');
      }
    } catch {
      flash('Could not audition voice.');
    } finally {
      setAuditioningId(null);
    }
  };

  const handleToggleTrackOverride = async (trackId: string, currentlyEligible: boolean) => {
    const excluded = new Set(config.excludedTrackIds);
    const included = new Set(config.includedTrackIds);
    if (currentlyEligible) {
      included.delete(trackId);
      excluded.add(trackId);
    } else {
      excluded.delete(trackId);
      included.add(trackId);
    }
    const next = {
      ...config,
      excludedTrackIds: Array.from(excluded),
      includedTrackIds: Array.from(included),
    };
    await persistConfig(
      next,
      currentlyEligible
        ? 'Excluded track from Neo Soul / R&B station rotation.'
        : 'Included track in Neo Soul / R&B station rotation.'
    );
  };

  if (loading) {
    return (
      <div className="p-6 rounded-3xl glass-panel border border-brand-gold/30 flex items-center gap-3 text-sm text-neutral-300">
        <Loader2 className="w-4 h-4 text-brand-gold animate-spin" />
        <span>Loading {OFFICIAL_RADIO_IDENTITY.stationName} controls...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6 p-6 rounded-3xl bg-gradient-to-br from-[#190f2e]/95 via-[#0f0b1d]/95 to-[#161007]/95 border border-brand-gold/40 shadow-2xl">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/10 pb-4">
        <div>
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-brand-gold/20 border border-brand-gold/45 text-brand-gold text-[10px] font-black uppercase tracking-widest mb-1.5">
            <Radio className="w-3.5 h-3.5" />
            <span>{OFFICIAL_RADIO_IDENTITY.stationName}</span>
          </div>
          <h3 className="text-xl font-black text-white flex items-center gap-2">
            <Mic2 className="w-5 h-5 text-brand-gold" />
            <span>Chancellor — Agentic AI Radio DJ Controls</span>
          </h3>
          <p className="text-xs text-neutral-300 mt-0.5">
            Neo Soul / R&amp;B · Configure commercial break cadence, station ID approvals, live
            weather/entertainment briefings, and audio transitions.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void persistConfig(config, 'Saved ChanceTEK One AI Internet Radio configuration.')}
          disabled={saving}
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-gradient-to-r from-brand-gold to-amber-500 text-black text-xs font-black uppercase tracking-wider shadow-lg hover:scale-105 active:scale-95 transition-all disabled:opacity-50 cursor-pointer shrink-0"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          <span>Save Broadcast Config</span>
        </button>
      </div>

      {statusMsg && (
        <div className="p-3 rounded-2xl bg-emerald-500/15 border border-emerald-400/40 text-xs text-emerald-200 font-bold">
          {statusMsg}
        </div>
      )}

      {/* Core Broadcast Controls Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {/* Commercial Break Scheduler */}
        <div className="p-4 rounded-2xl bg-black/40 border border-white/10 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-extrabold text-white flex items-center gap-1.5">
              <Megaphone className="w-4 h-4 text-brand-gold" />
              <span>Commercial Breaks</span>
            </span>
            <button
              type="button"
              onClick={() =>
                setConfig((c) => ({ ...c, commercialsEnabled: !c.commercialsEnabled }))
              }
              className={`px-2.5 py-1 rounded-full text-[10px] font-black uppercase border cursor-pointer ${
                config.commercialsEnabled
                  ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-300'
                  : 'bg-white/5 border-white/15 text-neutral-400'
              }`}
            >
              {config.commercialsEnabled ? 'Enabled' : 'Disabled'}
            </button>
          </div>
          <label className="block space-y-1">
            <span className="text-[11px] text-neutral-400">
              Play commercial break after every N completed songs (default: 3)
            </span>
            <input
              type="number"
              min={1}
              max={20}
              value={config.commercialFrequency}
              onChange={(e) =>
                setConfig((c) => ({
                  ...c,
                  commercialFrequency: Math.max(1, Math.min(20, Number(e.target.value) || 3)),
                }))
              }
              className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-sm font-mono text-white"
            />
          </label>
        </div>

        {/* Weather & Entertainment Briefings */}
        <div className="p-4 rounded-2xl bg-black/40 border border-white/10 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-white flex items-center gap-1.5">
              <CloudSun className="w-4 h-4 text-cyan-300" />
              <span>Weather &amp; Entertainment</span>
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setConfig((c) => ({ ...c, weatherEnabled: !c.weatherEnabled }))}
                className={`px-2 py-0.5 rounded-full text-[10px] font-black border cursor-pointer ${
                  config.weatherEnabled
                    ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200'
                    : 'bg-white/5 border-white/10 text-neutral-500'
                }`}
              >
                Weather {config.weatherEnabled ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                onClick={() =>
                  setConfig((c) => ({ ...c, entertainmentEnabled: !c.entertainmentEnabled }))
                }
                className={`px-2 py-0.5 rounded-full text-[10px] font-black border cursor-pointer ${
                  config.entertainmentEnabled
                    ? 'bg-purple-500/20 border-purple-400/50 text-purple-200'
                    : 'bg-white/5 border-white/10 text-neutral-500'
                }`}
              >
                News {config.entertainmentEnabled ? 'ON' : 'OFF'}
              </button>
            </div>
          </div>
          <label className="block space-y-1">
            <span className="text-[11px] text-neutral-400">Default Broadcast Location</span>
            <input
              type="text"
              value={config.defaultWeatherLocation}
              onChange={(e) =>
                setConfig((c) => ({ ...c, defaultWeatherLocation: e.target.value }))
              }
              placeholder="Atlanta, GA"
              className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-xs text-white"
            />
          </label>
        </div>

        {/* Audio Transitions & Chancellor Voice Tuning */}
        <div className="p-4 rounded-2xl bg-black/40 border border-white/10 space-y-3">
          <span className="text-xs font-extrabold text-white flex items-center gap-1.5">
            <Sliders className="w-4 h-4 text-brand-gold" />
            <span>Mixing &amp; Chancellor Voice</span>
          </span>
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <span className="text-[10px] text-neutral-400">Crossfade (sec)</span>
              <input
                type="number"
                min={0}
                max={10}
                step={0.5}
                value={config.crossfadeSeconds}
                onChange={(e) =>
                  setConfig((c) => ({ ...c, crossfadeSeconds: Number(e.target.value) || 0 }))
                }
                className="w-full px-2.5 py-1.5 rounded-xl bg-white/5 border border-white/10 text-xs font-mono text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[10px] text-neutral-400">Voice Cadence</span>
              <input
                type="number"
                min={0.85}
                max={1.1}
                step={0.02}
                value={config.chancellorVoiceSpeed}
                onChange={(e) =>
                  setConfig((c) => ({
                    ...c,
                    chancellorVoiceSpeed: Number(e.target.value) || 0.94,
                  }))
                }
                className="w-full px-2.5 py-1.5 rounded-xl bg-white/5 border border-white/10 text-xs font-mono text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[10px] text-neutral-400">Voice Profile</span>
              <select
                value={config.chancellorVoice}
                onChange={(e) =>
                  setConfig((c) => ({
                    ...c,
                    chancellorVoice: e.target.value as ChancellorVoiceId,
                  }))
                }
                className="w-full px-2 py-1.5 rounded-xl bg-neutral-900 border border-white/10 text-xs text-white"
              >
                <option value="onyx">Onyx (Deep Baritone)</option>
                <option value="ash">Ash (Warm Urban)</option>
                <option value="echo">Echo (Smooth Male)</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[10px] text-neutral-400">DJ Intros</span>
              <select
                value={config.djIntroFrequency}
                onChange={(e) =>
                  setConfig((c) => ({
                    ...c,
                    djIntroFrequency: e.target.value as DjIntroFrequency,
                  }))
                }
                className="w-full px-2 py-1.5 rounded-xl bg-neutral-900 border border-white/10 text-xs text-white"
              >
                <option value="selective">Selective (Balanced)</option>
                <option value="every-song">Every Song</option>
                <option value="breaks-only">Commercial Breaks Only</option>
              </select>
            </label>
          </div>
        </div>
      </div>

      {/* Approved Station Identification & Commercial Library */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-black uppercase tracking-widest text-brand-gold flex items-center gap-1.5">
            <Newspaper className="w-3.5 h-3.5" />
            <span>
              Station Identification &amp; Commercial Spots ({config.commercials.filter((c) => c.approved).length}/
              {config.commercials.length} Approved)
            </span>
          </h4>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 max-h-72 overflow-y-auto pr-1">
          {config.commercials.map((spot) => (
            <div
              key={spot.id}
              className={`p-3.5 rounded-2xl border space-y-2 ${
                spot.approved
                  ? 'bg-white/[0.04] border-white/10'
                  : 'bg-black/30 border-white/5 opacity-60'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-white truncate">{spot.title}</p>
                  <span className="text-[9px] font-mono uppercase text-brand-gold">
                    {spot.category} {spot.audioUrl ? '· Pre-recorded Audio' : '· Chancellor AI Voice'}
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleAuditionSpot(spot)}
                    disabled={auditioningId === spot.id}
                    className="p-1.5 rounded-lg bg-brand-gold/15 hover:bg-brand-gold/30 text-brand-gold cursor-pointer"
                    title="Audition Chancellor's voice reading this commercial"
                  >
                    {auditioningId === spot.id ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Volume2 className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleToggleCommercialApproved(spot.id)}
                    className={`p-1.5 rounded-lg cursor-pointer ${
                      spot.approved
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-white/10 text-neutral-400'
                    }`}
                    title={spot.approved ? 'Approved (click to pause)' : 'Paused (click to approve)'}
                  >
                    {spot.approved ? (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5" />
                    )}
                  </button>
                  {!spot.id.startsWith('comm-official-') && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteCommercial(spot.id)}
                      className="p-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 text-rose-300 cursor-pointer"
                      title="Delete custom spot"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
              <p className="text-[11px] text-neutral-300 leading-relaxed italic">
                &ldquo;{spot.script}&rdquo;
              </p>
            </div>
          ))}
        </div>

        {/* Add Custom Commercial Spot */}
        <form
          onSubmit={handleAddCommercial}
          className="p-4 rounded-2xl bg-black/40 border border-white/10 space-y-3"
        >
          <p className="text-xs font-bold text-white flex items-center gap-1.5">
            <Plus className="w-3.5 h-3.5 text-brand-gold" />
            <span>Add Approved Commercial / Station Identification Spot</span>
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="text"
              value={newSpotTitle}
              onChange={(e) => setNewSpotTitle(e.target.value)}
              placeholder="Spot title (e.g., Late Night Soul Promo)"
              className="px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-xs text-white"
            />
            <select
              value={newSpotCategory}
              onChange={(e) => setNewSpotCategory(e.target.value as RadioCommercialSpot['category'])}
              className="px-3 py-2 rounded-xl bg-neutral-900 border border-white/10 text-xs text-white"
            >
              <option value="station-id">Station ID</option>
              <option value="dj-id">Chancellor ID</option>
              <option value="branding">Branding</option>
              <option value="sponsor">Sponsor / Commercial</option>
              <option value="custom">Custom</option>
            </select>
            <input
              type="text"
              value={newSpotAudioUrl}
              onChange={(e) => setNewSpotAudioUrl(e.target.value)}
              placeholder="Optional recorded MP3 URL (/audio/...)"
              className="px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-xs text-white"
            />
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <textarea
              value={newSpotScript}
              onChange={(e) => setNewSpotScript(e.target.value)}
              rows={2}
              placeholder="Enter exact script for Chancellor to deliver..."
              className="flex-1 px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-xs text-white resize-none"
            />
            <button
              type="submit"
              disabled={!newSpotScript.trim() || saving}
              className="px-4 py-2 rounded-xl bg-brand-gold text-black text-xs font-black uppercase tracking-wider disabled:opacity-40 cursor-pointer shrink-0"
            >
              Add &amp; Approve
            </button>
          </div>
        </form>
      </div>

      {/* Neo Soul / R&B Catalog Eligibility Inspector */}
      <div className="pt-2 border-t border-white/10 space-y-3">
        <button
          type="button"
          onClick={() => setShowCatalogInspector((v) => !v)}
          className="inline-flex items-center gap-2 text-xs font-extrabold text-brand-gold hover:text-amber-300 cursor-pointer"
        >
          <Music2 className="w-4 h-4" />
          <span>
            {showCatalogInspector ? 'Hide' : 'Inspect'} ChanceTEK One Catalog Format Eligibility ({allTracks.length}{' '}
            total tracks)
          </span>
          {showCatalogInspector ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
        </button>

        {showCatalogInspector && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-64 overflow-y-auto pr-1">
            {allTracks.slice(0, 60).map((t) => {
              const cls = classifyTrackForNeoSoulRnbRadio(t, config);
              return (
                <div
                  key={t.id}
                  className="p-2.5 rounded-xl bg-black/40 border border-white/5 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white truncate">{t.title}</p>
                    <p className="text-[10px] text-neutral-400 truncate">
                      {t.artistName} · {t.genre || 'Unlabeled'} · {cls.reason}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleToggleTrackOverride(t.id, cls.eligible)}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase shrink-0 cursor-pointer border ${
                      cls.eligible
                        ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-300'
                        : 'bg-white/5 border-white/10 text-neutral-400 hover:text-white'
                    }`}
                  >
                    {cls.eligible ? 'In Rotation' : 'Excluded'}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

