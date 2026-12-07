'use client';

import React, { useEffect, useMemo, useState } from 'react';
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
  Square,
  Save,
  Loader2,
  Music2,
  Eye,
  EyeOff,
  Power,
  Play,
  RotateCcw,
  Sparkles,
  Activity,
  ShieldAlert,
  RefreshCw,
  Ban,
  Undo2,
  FileText,
  KeyRound,
  Mic,
} from 'lucide-react';
import {
  AiRadioConfig,
  ChancellorBroadcastSnapshot,
  ChancellorVoiceId,
  DEFAULT_AI_RADIO_CONFIG,
  DjIntroFrequency,
  OFFICIAL_RADIO_IDENTITY,
  OpenAiVoiceStatus,
  RADIO_STATIONS,
  RadioCommercialSpot,
  RadioHealthStoreData,
  RadioStationId,
} from '@/types/aiRadio';
import { MusicCatalogService } from '@/lib/music/MusicCatalogService';
import {
  buildAlbumYearMap,
  classifyTrackForNeoSoulRnbRadio,
  resolveTrackReleaseYear,
} from '@/lib/radio/chancellorCatalogIntelligence';
import { getChancellorBroadcastEngine } from '@/lib/radio/chancellorBroadcastEngine';
import {
  playChancellorAudioOrFallback,
  stopChancellorVoice,
  unlockChancellorAudioInGesture,
} from '@/lib/radio/chancellorVoicePlayer';
import { toCorsSafeDJAudioUrl } from '@/lib/djchancemix/audioSourceProvider';
import { useAuth } from '@/lib/auth/AuthContext';
import { auth } from '@/lib/firebase/client';

interface GeneratedPreviewAsset {
  script: string;
  audioUrl: string | null;
  voice: ChancellorVoiceId;
  speed: number;
  modelUsed: string;
  ttsError?: string;
  generatedAt: string;
}

export const ChancellorRadioAdminPanel: React.FC = () => {
  const { profile, user } = useAuth();
  const engine = useMemo(() => getChancellorBroadcastEngine(), []);

  const [config, setConfig] = useState<AiRadioConfig>(DEFAULT_AI_RADIO_CONFIG);
  const [openaiStatus, setOpenaiStatus] = useState<OpenAiVoiceStatus | null>(null);
  const [openaiKeyInput, setOpenaiKeyInput] = useState('');
  const [savingOpenaiKey, setSavingOpenaiKey] = useState(false);
  const [recordingWhisperTarget, setRecordingWhisperTarget] = useState<'welcome' | 'commercial' | null>(null);
  const [transcribingWhisper, setTranscribingWhisper] = useState(false);
  const mediaRecorderRef = React.useRef<MediaRecorder | null>(null);
  const audioChunksRef = React.useRef<Blob[]>([]);
  const [snap, setSnap] = useState<ChancellorBroadcastSnapshot>(() => engine.getSnapshot());
  const [health, setHealth] = useState<RadioHealthStoreData | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Commercial audition state
  const [auditioningId, setAuditioningId] = useState<string | null>(null);
  const [playingSpotId, setPlayingSpotId] = useState<string | null>(null);

  // Chancellor Welcome & Voice TTS Studio state (previews NEVER count as live broadcasts!)
  const [welcomeDraft, setWelcomeDraft] = useState<string>(OFFICIAL_RADIO_IDENTITY.initialWelcomeScript);
  const [welcomePreview, setWelcomePreview] = useState<GeneratedPreviewAsset | null>(null);
  const [generatingPreview, setGeneratingPreview] = useState(false);
  const [playingWelcomePreview, setPlayingWelcomePreview] = useState(false);

  // Playback Health & Catalog Inspector UI state
  const [healthStationFilter, setHealthStationFilter] = useState<'all' | RadioStationId>('all');
  const [healthActionId, setHealthActionId] = useState<string | null>(null);
  const [showCatalogInspector, setShowCatalogInspector] = useState(false);
  const [showAuditLog, setShowAuditLog] = useState(false);

  // New commercial spot form state
  const [newSpotTitle, setNewSpotTitle] = useState('');
  const [newSpotScript, setNewSpotScript] = useState('');
  const [newSpotAudioUrl, setNewSpotAudioUrl] = useState('');
  const [newSpotCategory, setNewSpotCategory] = useState<RadioCommercialSpot['category']>('station-id');

  const allTracks = MusicCatalogService.getAllTracks();
  const albumYearMap = useMemo(
    () => buildAlbumYearMap(MusicCatalogService.getAllAlbums()),
    []
  );

  const buildAdminHeaders = async (): Promise<Record<string, string>> => {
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
    return headers;
  };

  const refreshHealth = async () => {
    try {
      const res = await fetch('/api/ai-radio/health', { cache: 'no-store' });
      const body = await res.json().catch(() => null);
      if (body?.ok && body.health) {
        setHealth(body.health);
      }
    } catch { }
  };

  useEffect(() => {
    engine.init();
    const unsub = engine.subscribe((next) => setSnap(next));

    Promise.all([
      fetch('/api/ai-radio/config', { cache: 'no-store' })
        .then((r) => r.json())
        .then((body) => {
          if (body?.ok && body.config) {
            setConfig(body.config);
            setWelcomeDraft(body.config.welcomeScript || OFFICIAL_RADIO_IDENTITY.initialWelcomeScript);
          }
          if (body?.openaiStatus) {
            setOpenaiStatus(body.openaiStatus);
          }
        })
        .catch(() => { }),
      refreshHealth(),
    ]).finally(() => setLoading(false));

    return () => {
      unsub();
      stopChancellorVoice();
    };
  }, [engine]);

  const flash = (msg: string) => {
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg((cur) => (cur === msg ? null : cur)), 4500);
  };

  const logAdminAudit = async (
    action:
      | 'retry-track'
      | 'recheck-track'
      | 'disable-track'
      | 'restore-track'
      | 'station-power'
      | 'tts-config'
      | 'welcome-approve',
    target: string,
    detail: string,
    trackId?: string
  ) => {
    try {
      const headers = await buildAdminHeaders();
      const res = await fetch('/api/ai-radio/health', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          type: 'admin-action',
          action,
          trackId,
          target,
          detail,
        }),
      });
      const body = await res.json().catch(() => null);
      if (body?.ok && body.health) {
        setHealth(body.health);
      }
    } catch { }
  };

  const persistConfig = async (
    nextConfig: AiRadioConfig,
    successNote: string,
    audit?: {
      action: 'station-power' | 'tts-config' | 'welcome-approve';
      target: string;
      detail: string;
    }
  ) => {
    setSaving(true);
    setConfig(nextConfig);
    try {
      const headers = await buildAdminHeaders();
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
      if (body?.openaiStatus) {
        setOpenaiStatus(body.openaiStatus);
      }
      setConfig(body.config);
      engine.applyConfig(body.config);
      if (audit) {
        void logAdminAudit(audit.action, audit.target, audit.detail);
      }
      flash(successNote);
    } catch {
      flash('Network error saving broadcast settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveOpenAiKeyAndTest = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = openaiKeyInput.trim();
    if (!trimmed) return;
    stopChancellorVoice();
    unlockChancellorAudioInGesture();
    setSavingOpenaiKey(true);
    try {
      const headers = await buildAdminHeaders();
      const res = await fetch('/api/ai-radio/config', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          openaiApiKey: trimmed,
          config: { ...config, allowBrowserVoiceFallback: false },
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) {
        flash(body?.error || 'Could not save OpenAI API key.');
        return;
      }
      setOpenaiKeyInput('');
      if (body.config) {
        setConfig(body.config);
        engine.applyConfig(body.config);
      }
      if (body.openaiStatus) {
        setOpenaiStatus(body.openaiStatus);
      }
      flash('OpenAI Studio Voice key connected! Testing Chancellor smooth Black male DJ voice...');
      const sampleSpot = config.commercials[0];
      if (sampleSpot) {
        await handleAuditionSpot(sampleSpot);
      }
    } catch {
      flash('Network error saving OpenAI API key.');
    } finally {
      setSavingOpenaiKey(false);
    }
  };

  const handleToggleWhisperDictation = async (target: 'welcome' | 'commercial') => {
    if (recordingWhisperTarget === target && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setRecordingWhisperTarget(null);
      return;
    }

    if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      flash('Microphone access is not available in this browser.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioChunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        if (blob.size < 100) return;

        setTranscribingWhisper(true);
        try {
          const formData = new FormData();
          formData.append('file', blob, 'dictation.webm');
          formData.append('language', 'en');
          const res = await fetch('/api/ai/voice/transcribe', {
            method: 'POST',
            body: formData,
          });
          const data = await res.json().catch(() => null);
          if (res.ok && data?.text) {
            if (target === 'welcome') {
              setWelcomeDraft(data.text.trim());
            } else {
              setNewSpotScript(data.text.trim());
            }
            flash('OpenAI Whisper transcribed your script! Click Generate/Audition to hear Chancellor deliver it.');
          } else {
            flash(data?.error || 'OpenAI Whisper transcription failed (check OpenAI API key).');
          }
        } catch {
          flash('Network error calling OpenAI Whisper transcription.');
        } finally {
          setTranscribingWhisper(false);
        }
      };

      recorder.start();
      setRecordingWhisperTarget(target);
      flash('Listening via microphone... Click Stop Dictation to transcribe with OpenAI Whisper.');
    } catch {
      flash('Could not access microphone for Whisper dictation.');
    }
  };

  // ── Chancellor TTS Voice & Welcome Studio Actions ──────────────────────────

  const handleGenerateWelcomePreview = async (opts?: { regenerate?: boolean; autoPlay?: boolean }) => {
    const scriptText = welcomeDraft.trim();
    if (!scriptText) {
      flash('Enter a welcome script before generating voice audio.');
      return;
    }

    stopChancellorVoice();
    unlockChancellorAudioInGesture();
    setPlayingSpotId(null);
    setPlayingWelcomePreview(false);
    setGeneratingPreview(true);

    try {
      const res = await fetch('/api/ai-radio/chancellor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          segmentType: 'preview-voice',
          isPreview: true,
          script: scriptText,
          voiceOverride: config.chancellorVoice,
          speedOverride: config.chancellorVoiceSpeed,
          regenerate: Boolean(opts?.regenerate),
        }),
      });
      const body = await res.json().catch(() => null);

      const preview: GeneratedPreviewAsset = {
        script: body?.script || scriptText,
        audioUrl: body?.audioUrl || null,
        voice: (body?.voice as ChancellorVoiceId) || config.chancellorVoice,
        speed: Number(body?.speed) || config.chancellorVoiceSpeed,
        modelUsed: body?.modelUsed || 'browser-fallback',
        ttsError: body?.ttsError,
        generatedAt: new Date().toISOString(),
      };
      setWelcomePreview(preview);

      if (opts?.autoPlay !== false) {
        await playGeneratedPreview(preview);
      } else {
        flash(
          preview.audioUrl
            ? `Generated Chancellor TTS preview (${preview.voice} · ${preview.modelUsed}). Click Play Preview to listen.`
            : 'Generated script preview (using deep male browser voice fallback when played).'
        );
      }
    } catch {
      const fallbackPreview: GeneratedPreviewAsset = {
        script: scriptText,
        audioUrl: null,
        voice: config.chancellorVoice,
        speed: config.chancellorVoiceSpeed,
        modelUsed: 'browser-fallback',
        ttsError: 'Network error reaching TTS route — ready for local browser voice preview.',
        generatedAt: new Date().toISOString(),
      };
      setWelcomePreview(fallbackPreview);
      if (opts?.autoPlay !== false) {
        await playGeneratedPreview(fallbackPreview);
      }
    } finally {
      setGeneratingPreview(false);
    }
  };

  const playGeneratedPreview = async (asset: GeneratedPreviewAsset) => {
    stopChancellorVoice();
    unlockChancellorAudioInGesture();
    if (engine.getSnapshot().isLive) {
      engine.togglePause();
    }
    setPlayingSpotId(null);
    setPlayingWelcomePreview(true);
    try {
      const playback = await playChancellorAudioOrFallback({
        audioUrl: asset.audioUrl,
        script: asset.script,
        volume: 0.95,
        speed: asset.speed,
        allowBrowserFallback: Boolean(config.allowBrowserVoiceFallback),
      });
      if (playback.mode === 'openai-tts') {
        flash(`Played Chancellor OpenAI Studio Voice (${asset.voice} · ${asset.modelUsed}).`);
      } else if (playback.mode === 'browser-voice') {
        flash('Played via temporary browser voice fallback (connect OpenAI API key above for smooth studio voice).');
      } else {
        flash(asset.ttsError || playback.error || 'Connect your OpenAI API key above to hear Chancellor’s smooth Black male studio voice.');
      }
    } finally {
      setPlayingWelcomePreview(false);
    }
  };

  const handleStopWelcomePreview = () => {
    stopChancellorVoice();
    setPlayingWelcomePreview(false);
    setPlayingSpotId(null);
    flash('Stopped voice preview.');
  };

  const handleApproveAndSaveWelcome = async () => {
    const clean = welcomeDraft.trim();
    if (!clean) return;
    const next: AiRadioConfig = {
      ...config,
      welcomeScript: clean,
      welcomeApproved: true,
      welcomeApprovedAt: new Date().toISOString(),
    };
    await persistConfig(
      next,
      'Approved and saved Chancellor Station Welcome announcement.',
      {
        action: 'welcome-approve',
        target: 'station-welcome',
        detail: `Approved welcome script (${clean.length} chars, voice=${config.chancellorVoice}).`,
      }
    );
  };

  // ── Commercial Spot Management & Audition ──────────────────────────────────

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
    if (playingSpotId === spot.id) {
      stopChancellorVoice();
      setPlayingSpotId(null);
      setAuditioningId(null);
      flash('Stopped commercial audition.');
      return;
    }

    stopChancellorVoice();
    unlockChancellorAudioInGesture();
    setPlayingWelcomePreview(false);

    if (engine.getSnapshot().isLive) {
      engine.togglePause();
    }

    setPlayingSpotId(null);
    setAuditioningId(spot.id);

    try {
      if (spot.audioUrl?.trim()) {
        setAuditioningId(null);
        setPlayingSpotId(spot.id);
        flash(`Playing pre-recorded commercial "${spot.title}"...`);
        const playback = await playChancellorAudioOrFallback({
          audioUrl: spot.audioUrl.trim(),
          script: spot.script,
          volume: 0.95,
          speed: config.chancellorVoiceSpeed,
          allowBrowserFallback: Boolean(config.allowBrowserVoiceFallback),
        });
        if (playback.mode === 'recorded-audio') {
          flash(`Played pre-recorded commercial "${spot.title}".`);
        } else if (playback.mode === 'browser-voice') {
          flash(`Pre-recorded URL unavailable — played "${spot.title}" via deep male voice fallback.`);
        } else if (playback.error) {
          flash(`Audition failed: ${playback.error}`);
        }
        return;
      }

      const res = await fetch('/api/ai-radio/chancellor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          segmentType: 'preview-voice',
          isPreview: true,
          script: spot.script,
          voiceOverride: config.chancellorVoice,
          speedOverride: config.chancellorVoiceSpeed,
        }),
      });
      const body = await res.json().catch(() => null);

      setAuditioningId(null);
      setPlayingSpotId(spot.id);

      const scriptToSpeak = body?.script || spot.script;
      if (body?.audioUrl) {
        flash(`Auditioning Chancellor OpenAI Studio Voice (${body.voice || config.chancellorVoice} · ${body.modelUsed || 'gpt-4o-mini-tts'})...`);
      } else if (!config.allowBrowserVoiceFallback) {
        flash(
          body?.ttsError ||
            'Connect your OpenAI API key in the OpenAI Studio Voice card above to hear Chancellor’s smooth Black male voice (robotic browser fallback is disabled).'
        );
        return;
      } else {
        flash('Auditioning commercial via temporary browser voice fallback...');
      }

      const playback = await playChancellorAudioOrFallback({
        audioUrl: body?.audioUrl || null,
        script: scriptToSpeak,
        volume: 0.95,
        speed: config.chancellorVoiceSpeed,
        allowBrowserFallback: Boolean(config.allowBrowserVoiceFallback),
      });

      if (playback.mode === 'openai-tts') {
        flash(`Played Chancellor OpenAI Studio Voice (${body?.voice || config.chancellorVoice} · ${body?.modelUsed || 'gpt-4o-mini-tts'}).`);
      } else if (playback.mode === 'browser-voice') {
        flash('Played via temporary browser voice fallback (connect OpenAI API key above for smooth studio voice).');
      } else if (playback.error) {
        flash(body?.ttsError || `Could not play audition audio: ${playback.error}`);
      }
    } catch {
      setAuditioningId(null);
      setPlayingSpotId(spot.id);
      if (config.allowBrowserVoiceFallback) {
        const playback = await playChancellorAudioOrFallback({
          audioUrl: null,
          script: spot.script,
          volume: 0.95,
          speed: config.chancellorVoiceSpeed,
          allowBrowserFallback: true,
        });
        flash(
          playback.played
            ? 'Played commercial via temporary browser voice fallback.'
            : 'Could not audition voice on this browser.'
        );
      } else {
        flash('Could not reach OpenAI Studio Voice endpoint. Check connection and OpenAI API key.');
      }
    } finally {
      setAuditioningId((cur) => (cur === spot.id ? null : cur));
      setPlayingSpotId((cur) => (cur === spot.id ? null : cur));
    }
  };

  // ── Playback Health Admin Actions (Never Deletes Original Media/Tracks!) ───

  const handleHealthTrackAction = async (
    trackId: string,
    title: string,
    audioUrl: string,
    action: 'retry-track' | 'recheck-track' | 'disable-track' | 'restore-track'
  ) => {
    setHealthActionId(trackId);
    try {
      let detail = '';
      if (action === 'recheck-track') {
        // Non-destructive HEAD/GET probe of the audio URL
        let reachable = false;
        let statusNote = 'unreachable';
        try {
          const probeUrl = toCorsSafeDJAudioUrl(audioUrl);
          const probe = await fetch(probeUrl, { method: 'HEAD' });
          reachable = probe.ok;
          statusNote = `HTTP ${probe.status}`;
        } catch {
          statusNote = 'network error';
        }
        detail = `Admin recheck of "${title}" (${audioUrl}): ${reachable ? 'OK' : 'Issue'} (${statusNote}).`;
        if (reachable) {
          engine.restoreTrackInEngine(trackId);
        }
        await logAdminAudit('recheck-track', title, detail, trackId);
        flash(detail);
      } else if (action === 'restore-track' || action === 'retry-track') {
        engine.restoreTrackInEngine(trackId);
        detail =
          action === 'retry-track'
            ? `Admin cleared suppression and queued "${title}" for retry in station rotation.`
            : `Admin restored "${title}" to active station rotation (original catalog record intact).`;
        await logAdminAudit(action, title, detail, trackId);
        flash(detail);
      } else if (action === 'disable-track') {
        engine.disableTrackInEngine(trackId);
        detail = `Admin disabled "${title}" in AI Radio playback health (original catalog track & media preserved).`;
        await logAdminAudit('disable-track', title, detail, trackId);
        flash(detail);
      }
    } finally {
      setHealthActionId(null);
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

  const handleToggleGlobalStationPower = async () => {
    const nextEnabled = !config.stationEnabled;
    const next = { ...config, stationEnabled: nextEnabled };
    await persistConfig(
      next,
      nextEnabled
        ? 'Global Station Availability set to ONLINE. Listeners can now tune in.'
        : 'Global Station Availability set to OFFLINE. New playback & broadcasts paused (settings and history preserved).',
      {
        action: 'station-power',
        target: OFFICIAL_RADIO_IDENTITY.stationName,
        detail: nextEnabled
          ? 'Administrator brought CHANCETEK ONE AI INTERNET RADIO ONLINE.'
          : 'Administrator took CHANCETEK ONE AI INTERNET RADIO OFFLINE.',
      }
    );
  };

  const handleToggleStationAvailability = async (stationId: RadioStationId) => {
    const current = new Set<RadioStationId>(config.disabledStationIds || []);
    if (current.has(stationId)) {
      current.delete(stationId);
    } else {
      current.add(stationId);
    }
    const next = { ...config, disabledStationIds: Array.from(current) };
    await persistConfig(next, `Updated ${stationId} station availability.`);
  };

  // Merged live + persisted metrics (strictly dynamic — never hardcoded!)
  const combinedSongsPlayed = Math.max(snap.totalSongsPlayed, health?.totals?.songsPlayed || 0);
  const combinedBreaksAired = Math.max(snap.totalCommercialBreaks, health?.totals?.breaksAired || 0);
  const combinedPoolSize = snap.stationPoolCounts['all-eras'] || engine.getAllEligiblePool().length;

  const trackHealthList = useMemo(() => {
    const list = Object.values(health?.tracks || {});
    const filtered =
      healthStationFilter === 'all'
        ? list
        : list.filter((t) => t.stationId === healthStationFilter);
    return filtered.sort((a, b) => {
      // Surface suppressed/failing tracks first for fast admin triage
      const score = (r: typeof a) =>
        r.status === 'suppressed' ? 3 : r.status === 'disabled' ? 2 : r.failureCount > 0 ? 1 : 0;
      return score(b) - score(a) || b.failureCount - a.failureCount;
    });
  }, [health, healthStationFilter]);

  const suppressedCount = trackHealthList.filter(
    (t) => t.status === 'suppressed' || (t.suppressedUntil && t.suppressedUntil > Date.now())
  ).length;
  const repeatedlyFailingCount = trackHealthList.filter((t) => t.failureCount >= 2).length;
  const welcomeModified = welcomeDraft.trim() !== (config.welcomeScript || '').trim();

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
      {/* ── Header + Global Admin Station Availability ON/OFF Control ─────── */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-brand-gold/20 border border-brand-gold/45 text-brand-gold text-[10px] font-black uppercase tracking-widest mb-1.5">
            <Radio className="w-3.5 h-3.5" />
            <span>{OFFICIAL_RADIO_IDENTITY.stationName}</span>
          </div>
          <h3 className="text-xl font-black text-white flex items-center gap-2">
            <Mic2 className="w-5 h-5 text-brand-gold" />
            <span>Agentic AI Radio DJ — Chancellor Broadcast &amp; TTS Control Center</span>
          </h3>
          <p className="text-xs text-neutral-300 mt-0.5">
            Deep, Warm, Silky-Smooth Urban Radio Host · Manage global station availability, decade
            stations, integrated TTS welcome studio, commercial breaks, and playback health.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void handleToggleGlobalStationPower()}
            disabled={saving}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl text-xs font-black uppercase tracking-wider border transition-all cursor-pointer disabled:opacity-50 ${config.stationEnabled
                ? 'bg-emerald-500/20 hover:bg-rose-500/20 border-emerald-400/60 hover:border-rose-400/60 text-emerald-200 hover:text-rose-200'
                : 'bg-rose-500/25 hover:bg-emerald-500/25 border-rose-400 text-rose-100 hover:text-emerald-200'
              }`}
            title="Global station-wide availability control (separate from individual listener OFF controls)"
          >
            <Power className="w-4 h-4" />
            <span>Global Station: {config.stationEnabled ? 'ONLINE' : 'OFFLINE'}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              void persistConfig(
                { ...config, welcomeScript: welcomeDraft.trim() || config.welcomeScript },
                'Saved ChanceTEK One AI Internet Radio configuration.',
                {
                  action: 'tts-config',
                  target: 'broadcast-config',
                  detail: `Saved voice=${config.chancellorVoice}, speed=${config.chancellorVoiceSpeed}, ttsEnabled=${config.ttsEnabled}, commercialFreq=${config.commercialFrequency}.`,
                }
              )
            }
            disabled={saving}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-gradient-to-r from-brand-gold to-amber-500 text-black text-xs font-black uppercase tracking-wider shadow-lg hover:scale-105 active:scale-95 transition-all disabled:opacity-50 cursor-pointer"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            <span>Save Broadcast Config</span>
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="p-3 rounded-2xl bg-emerald-500/15 border border-emerald-400/40 text-xs text-emerald-200 font-bold">
          {statusMsg}
        </div>
      )}

      {/* ── Global Station Offline Message + Decade Station Availability ──── */}
      <div className="p-4 rounded-2xl bg-black/40 border border-white/10 grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
        <div className="lg:col-span-5 space-y-1.5">
          <p className="text-[11px] font-black uppercase tracking-wider text-brand-gold">
            Global Station Offline Notice
          </p>
          <input
            type="text"
            value={config.stationOfflineMessage}
            onChange={(e) =>
              setConfig((c) => ({ ...c, stationOfflineMessage: e.target.value }))
            }
            placeholder="Message shown to listeners when station is taken offline..."
            className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-xs text-white"
          />
        </div>
        <div className="lg:col-span-7 space-y-1.5">
          <p className="text-[11px] font-black uppercase tracking-wider text-purple-300">
            Selectable Decade Stations &amp; Verified Pools
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {RADIO_STATIONS.map((st) => {
              const disabled = config.disabledStationIds?.includes(st.id);
              const count = snap.stationPoolCounts[st.id] ?? 0;
              return (
                <div
                  key={st.id}
                  className="p-2.5 rounded-xl bg-white/[0.03] border border-white/10 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold text-white truncate">{st.shortName}</p>
                    <p className="text-[10px] font-mono text-neutral-400">
                      {st.decadeLabel} · {count} tracks
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleToggleStationAvailability(st.id)}
                    className={`px-2 py-0.5 rounded-lg text-[9px] font-black uppercase border cursor-pointer shrink-0 ${disabled
                        ? 'bg-rose-500/20 border-rose-400/40 text-rose-300'
                        : 'bg-emerald-500/20 border-emerald-400/40 text-emerald-300'
                      }`}
                  >
                    {disabled ? 'Off' : 'Live'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* ── Chancellor — Agentic AI Radio DJ TTS Studio & Station Welcome ─── */}
      <div className="rounded-3xl p-5 bg-gradient-to-br from-[#20123a]/90 via-[#120d22]/95 to-[#0c0a16]/95 border border-brand-purple/50 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-white/10 pb-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-brand-gold/20 border border-brand-gold/50 flex items-center justify-center shrink-0">
              <Mic2 className="w-6 h-6 text-brand-gold" />
            </div>
            <div>
              <p className="text-[10px] font-black uppercase tracking-widest text-brand-gold">
                Agentic AI Radio DJ · Integrated TTS Studio
              </p>
              <h4 className="text-lg font-black text-white">Chancellor</h4>
              <p className="text-xs text-neutral-300">
                Deep, Warm, Silky-Smooth Urban Radio Host · Consistent voice identity across station
                welcomes, dynamic song intros, station IDs, commercials, and stream recovery.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                void persistConfig(
                  { ...config, ttsEnabled: !config.ttsEnabled },
                  !config.ttsEnabled
                    ? 'Chancellor TTS Voice enabled for live broadcasts.'
                    : 'Chancellor TTS Voice disabled (music & non-TTS radio continue normally).',
                  {
                    action: 'tts-config',
                    target: 'chancellor-tts',
                    detail: `Set ttsEnabled=${!config.ttsEnabled}.`,
                  }
                )
              }
              className={`px-3 py-1.5 rounded-full text-[11px] font-black uppercase border cursor-pointer ${config.ttsEnabled
                  ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-300'
                  : 'bg-rose-500/20 border-rose-400/40 text-rose-300'
                }`}
            >
              TTS: {config.ttsEnabled ? 'Enabled' : 'Disabled'}
            </button>
            <button
              type="button"
              onClick={() =>
                setConfig((c) => ({ ...c, welcomeEnabled: !c.welcomeEnabled }))
              }
              className={`px-3 py-1.5 rounded-full text-[11px] font-black uppercase border cursor-pointer ${config.welcomeEnabled
                  ? 'bg-brand-gold/20 border-brand-gold/50 text-brand-gold'
                  : 'bg-white/5 border-white/15 text-neutral-400'
                }`}
            >
              Welcome Intro: {config.welcomeEnabled ? 'ON' : 'OFF'}
            </button>
            <button
              type="button"
              onClick={() =>
                void persistConfig(
                  { ...config, allowBrowserVoiceFallback: !config.allowBrowserVoiceFallback },
                  !config.allowBrowserVoiceFallback
                    ? 'Enabled temporary OS browser voice fallback.'
                    : 'Disabled OS browser voice fallback (OpenAI Studio Voice only — zero robotic voice).'
                )
              }
              className={`px-3 py-1.5 rounded-full text-[11px] font-black uppercase border cursor-pointer ${config.allowBrowserVoiceFallback
                  ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                  : 'bg-white/5 border-white/15 text-neutral-400'
                }`}
              title="Keep OFF to prevent robotic OS browser voices from ever playing"
            >
              Browser Fallback: {config.allowBrowserVoiceFallback ? 'ON' : 'OFF (Studio Only)'}
            </button>
          </div>
        </div>

        {/* OpenAI Studio Voice & Whisper Engine Connection (GPT-6.1-terra + gpt-4o-mini-tts + whisper-1) */}
        <div
          className={`p-4 rounded-2xl border space-y-3 ${
            openaiStatus?.configured
              ? 'bg-emerald-500/10 border-emerald-400/35'
              : 'bg-amber-500/10 border-amber-400/45'
          }`}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="space-y-0.5">
              <p className="text-xs font-black uppercase tracking-wider flex items-center gap-1.5 text-white">
                <KeyRound
                  className={`w-4 h-4 ${
                    openaiStatus?.configured ? 'text-emerald-300' : 'text-amber-300'
                  }`}
                />
                <span>
                  {openaiStatus?.configured
                    ? 'OpenAI Studio Voice Active — Smooth Black Male DJ Ready'
                    : 'Connect OpenAI API Key for Smooth Black Male Studio Voice (No Robot Voice)'}
                </span>
              </p>
              <p className="text-[11px] text-neutral-300">
                Engine: <strong className="text-brand-gold">{openaiStatus?.llmModel || 'gpt-6.1-terra'}</strong>{' '}
                (DJ Script Writer) · <strong className="text-brand-gold">{openaiStatus?.ttsModel || 'gpt-4o-mini-tts'}</strong>{' '}
                (Smooth Black Male Voice: <code className="text-white">{config.chancellorVoice}</code>) ·{' '}
                <strong className="text-brand-gold">{openaiStatus?.whisperModel || 'whisper-1'}</strong> (Whisper Dictation)
                {openaiStatus?.maskedKey ? ` · Key: ${openaiStatus.maskedKey} (${openaiStatus.source})` : ''}
              </p>
            </div>
            <span
              className={`px-2.5 py-1 rounded-full text-[10px] font-black uppercase shrink-0 border ${
                openaiStatus?.configured
                  ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                  : 'bg-amber-500/20 border-amber-400/50 text-amber-200'
              }`}
            >
              {openaiStatus?.configured ? 'Studio Connected' : 'Key Required'}
            </span>
          </div>

          <form onSubmit={handleSaveOpenAiKeyAndTest} className="flex flex-col sm:flex-row gap-2">
            <input
              type="password"
              value={openaiKeyInput}
              onChange={(e) => setOpenaiKeyInput(e.target.value)}
              placeholder={
                openaiStatus?.configured
                  ? 'Replace server OpenAI API key (sk-...) — stored securely server-side only'
                  : 'Paste OpenAI API key (sk-...) to enable real studio voice immediately — stored server-side only'
              }
              autoComplete="off"
              className="flex-1 px-3.5 py-2 rounded-xl bg-black/50 border border-white/15 text-xs text-white placeholder-neutral-400 focus:outline-none focus:border-brand-gold"
            />
            <button
              type="submit"
              disabled={savingOpenaiKey || !openaiKeyInput.trim()}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-brand-gold hover:bg-amber-300 text-black text-xs font-black uppercase tracking-wider disabled:opacity-40 cursor-pointer shrink-0"
            >
              {savingOpenaiKey ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Volume2 className="w-3.5 h-3.5" />
              )}
              <span>Connect &amp; Test Studio Voice</span>
            </button>
          </form>
        </div>

        {/* Dynamic Live Dashboard Metrics (Never Hardcoded!) */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5">
          <div className="p-3 rounded-2xl bg-black/40 border border-white/10 text-center">
            <p className="text-lg font-black text-brand-gold font-mono">{combinedSongsPlayed}</p>
            <p className="text-[10px] text-neutral-400">Songs Played</p>
          </div>
          <div className="p-3 rounded-2xl bg-black/40 border border-white/10 text-center">
            <p className="text-lg font-black text-purple-300 font-mono">{combinedBreaksAired}</p>
            <p className="text-[10px] text-neutral-400">Breaks Aired</p>
          </div>
          <div className="p-3 rounded-2xl bg-black/40 border border-white/10 text-center">
            <p className="text-lg font-black text-emerald-300 font-mono">{combinedPoolSize}</p>
            <p className="text-[10px] text-neutral-400">Soul / R&amp;B Pool</p>
          </div>
          <div className="p-3 rounded-2xl bg-black/40 border border-white/10 text-center">
            <p className="text-lg font-black text-cyan-300 font-mono">
              {Math.max(
                snap.ttsMetrics.announcementsGenerated,
                health?.ttsMetrics?.announcementsGenerated || 0
              )}
            </p>
            <p className="text-[10px] text-neutral-400">TTS Generated</p>
          </div>
          <div className="p-3 rounded-2xl bg-black/40 border border-white/10 text-center">
            <p className="text-lg font-black text-emerald-300 font-mono">
              {Math.max(
                snap.ttsMetrics.announcementsPlayed,
                health?.ttsMetrics?.announcementsPlayed || 0
              )}
            </p>
            <p className="text-[10px] text-neutral-400">TTS Played</p>
          </div>
          <div className="p-3 rounded-2xl bg-black/40 border border-white/10 text-center">
            <p className="text-lg font-black text-rose-300 font-mono">
              {Math.max(
                snap.ttsMetrics.announcementFailures,
                health?.ttsMetrics?.announcementFailures || 0
              )}
            </p>
            <p className="text-[10px] text-neutral-400">TTS Failures</p>
          </div>
        </div>

        {/* Station Welcome — Editable Spoken Announcement Studio */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-8 p-4 rounded-2xl bg-black/45 border border-white/10 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-brand-gold" />
                <span className="text-xs font-black uppercase tracking-wider text-white">
                  Chancellor — Station Welcome (Spoken TTS Studio)
                </span>
              </div>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase border ${!config.welcomeEnabled
                    ? 'bg-white/5 border-white/15 text-neutral-400'
                    : config.welcomeApproved && !welcomeModified
                      ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-300'
                      : 'bg-amber-500/20 border-amber-400/40 text-amber-200'
                  }`}
              >
                {!config.welcomeEnabled
                  ? 'Disabled'
                  : config.welcomeApproved && !welcomeModified
                    ? 'Approved & Active'
                    : 'Draft — Unsaved Changes'}
              </span>
            </div>

            <textarea
              value={welcomeDraft}
              onChange={(e) => setWelcomeDraft(e.target.value)}
              rows={3}
              placeholder="Enter Chancellor's Station Welcome script..."
              className="w-full px-3.5 py-2.5 rounded-xl bg-white/5 border border-white/15 text-xs text-white leading-relaxed focus:outline-none focus:border-brand-gold"
            />

            <p className="text-[11px] text-neutral-400 leading-relaxed">
              Live broadcast note: The song title &amp; artist in the default script (&ldquo;Teenage Love
              Affair&rdquo; by Alicia Keys) or <code className="text-brand-gold">{'{songTitle}'}</code> /{' '}
              <code className="text-brand-gold">{'{artistName}'}</code> tokens are automatically replaced
              with the <strong className="text-white">actual currently selected track</strong> from the
              music catalog — example songs are never announced unless truly playing.
            </p>

            {/* Full TTS Welcome Studio Controls */}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => void handleGenerateWelcomePreview({ regenerate: false, autoPlay: true })}
                disabled={generatingPreview || !welcomeDraft.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-brand-gold text-black text-xs font-black uppercase tracking-wider hover:bg-amber-300 disabled:opacity-40 cursor-pointer"
              >
                {generatingPreview ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5" />
                )}
                <span>Generate Welcome</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  welcomePreview
                    ? void playGeneratedPreview(welcomePreview)
                    : void handleGenerateWelcomePreview({ regenerate: false, autoPlay: true })
                }
                disabled={generatingPreview || playingWelcomePreview}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-emerald-200 text-xs font-bold disabled:opacity-40 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>Play Preview</span>
              </button>

              <button
                type="button"
                onClick={handleStopWelcomePreview}
                disabled={!playingWelcomePreview && !playingSpotId}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/40 text-rose-200 text-xs font-bold disabled:opacity-40 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                <span>Stop Preview</span>
              </button>

              <button
                type="button"
                onClick={() => welcomePreview && void playGeneratedPreview(welcomePreview)}
                disabled={!welcomePreview || generatingPreview}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white text-xs font-bold disabled:opacity-40 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5 text-brand-gold" />
                <span>Replay Preview</span>
              </button>

              <button
                type="button"
                onClick={() => void handleGenerateWelcomePreview({ regenerate: true, autoPlay: true })}
                disabled={generatingPreview || !welcomeDraft.trim()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-brand-purple/25 hover:bg-brand-purple/40 border border-brand-purple/50 text-purple-200 text-xs font-bold disabled:opacity-40 cursor-pointer"
                title="Bypass cache and freshly synthesize this announcement"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${generatingPreview ? 'animate-spin' : ''}`} />
                <span>Regenerate Announcement</span>
              </button>

              <button
                type="button"
                onClick={() => void handleToggleWhisperDictation('welcome')}
                disabled={transcribingWhisper}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-bold cursor-pointer ${
                  recordingWhisperTarget === 'welcome'
                    ? 'bg-rose-500/30 border-rose-400 text-rose-100 animate-pulse'
                    : 'bg-cyan-500/15 hover:bg-cyan-500/25 border-cyan-400/40 text-cyan-200'
                }`}
                title="Dictate your welcome script using OpenAI Whisper (whisper-1)"
              >
                {transcribingWhisper && recordingWhisperTarget === null ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Mic className="w-3.5 h-3.5" />
                )}
                <span>
                  {recordingWhisperTarget === 'welcome' ? 'Stop Whisper Mic' : 'Dictate (Whisper)'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => void handleApproveAndSaveWelcome()}
                disabled={saving || !welcomeDraft.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500 text-black text-xs font-black uppercase tracking-wider hover:bg-emerald-400 disabled:opacity-40 cursor-pointer ml-auto"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Approve &amp; Save Welcome</span>
              </button>
            </div>
          </div>

          {/* TTS Monitoring & Status Card */}
          <div className="lg:col-span-4 p-4 rounded-2xl bg-black/45 border border-white/10 space-y-2.5 text-xs">
            <p className="text-[11px] font-black uppercase tracking-wider text-brand-neon flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5" />
              <span>TTS Service Monitoring</span>
            </p>
            <div className="space-y-1.5 text-[11px]">
              <div className="flex justify-between gap-2">
                <span className="text-neutral-400">Service Status</span>
                <span className="font-mono font-bold text-emerald-300 uppercase">
                  {!config.ttsEnabled ? 'Disabled' : snap.ttsMetrics.serviceStatus}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-neutral-400">Voice Profile</span>
                <span className="font-mono text-white">
                  {config.chancellorVoice} · {config.chancellorVoiceSpeed}x
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-neutral-400">DJ Status</span>
                <span className="font-mono text-brand-gold uppercase">{snap.ttsMetrics.djStatus}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-neutral-400">Last TTS Success</span>
                <span className="font-mono text-neutral-300">
                  {snap.ttsMetrics.lastSuccessAt || health?.ttsMetrics?.lastSuccessAt
                    ? new Date(
                      (snap.ttsMetrics.lastSuccessAt || health?.ttsMetrics?.lastSuccessAt) as string
                    ).toLocaleTimeString()
                    : '—'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-neutral-400">Welcome Approved</span>
                <span className="font-mono text-neutral-300">
                  {config.welcomeApprovedAt
                    ? new Date(config.welcomeApprovedAt).toLocaleDateString()
                    : 'Draft'}
                </span>
              </div>
            </div>

            {(snap.ttsMetrics.lastGeneratedText || health?.ttsMetrics?.lastGeneratedText) && (
              <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/5">
                <p className="text-[10px] font-bold text-neutral-400 uppercase mb-0.5">
                  Last Live Broadcast Announcement
                </p>
                <p className="text-[11px] text-neutral-200 italic line-clamp-2">
                  &ldquo;
                  {snap.ttsMetrics.lastGeneratedText || health?.ttsMetrics?.lastGeneratedText}
                  &rdquo;
                </p>
              </div>
            )}

            {(snap.ttsMetrics.lastError || welcomePreview?.ttsError) && (
              <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-400/30 text-[10px] text-amber-200">
                {snap.ttsMetrics.lastError || welcomePreview?.ttsError}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── Core Broadcast Controls Grid ──────────────────────────────────── */}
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
              className={`px-2.5 py-1 rounded-full text-[10px] font-black uppercase border cursor-pointer ${config.commercialsEnabled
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
                className={`px-2 py-0.5 rounded-full text-[10px] font-black border cursor-pointer ${config.weatherEnabled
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
                className={`px-2 py-0.5 rounded-full text-[10px] font-black border cursor-pointer ${config.entertainmentEnabled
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
                min={0.82}
                max={1.12}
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
                <option value="cedar">Cedar (Smooth Black Male FM DJ · Recommended)</option>
                <option value="onyx">Onyx (Deep Velvet Baritone)</option>
                <option value="ash">Ash (Warm Soulful Urban)</option>
                <option value="ballad">Ballad (Silky Late-Night)</option>
                <option value="verse">Verse (Relaxed Conversational)</option>
                <option value="echo">Echo (Calm Smooth Male)</option>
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

      {/* ── Playback Health, Auto-Recovery & Audit Dashboard ──────────────── */}
      <div className="p-5 rounded-3xl bg-black/45 border border-white/10 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="text-xs font-black uppercase tracking-widest text-brand-gold flex items-center gap-1.5">
              <ShieldAlert className="w-4 h-4" />
              <span>Playback Health &amp; Automatic Recovery Monitor</span>
            </h4>
            <p className="text-[11px] text-neutral-400 mt-0.5">
              Inspect played tracks, skipped streams, error sources, retry attempts, and suppressed
              tracks. Original catalog records and media files are never deleted on playback errors.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void refreshHealth()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-bold text-neutral-200 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5 text-brand-gold" />
              <span>Refresh Health</span>
            </button>
            <button
              type="button"
              onClick={() => setShowAuditLog((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-bold text-neutral-200 cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5 text-purple-300" />
              <span>Audit Log ({health?.auditLog?.length || 0})</span>
            </button>
          </div>
        </div>

        {/* Health Summary KPIs */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
          <div className="p-3 rounded-2xl bg-white/[0.03] border border-white/5 text-center">
            <p className="text-base font-black text-emerald-300 font-mono">
              {health?.totals?.songsPlayed || 0}
            </p>
            <p className="text-[10px] text-neutral-400">Successfully Played</p>
          </div>
          <div className="p-3 rounded-2xl bg-white/[0.03] border border-white/5 text-center">
            <p className="text-base font-black text-amber-300 font-mono">
              {health?.totals?.tracksSkippedOnError || 0}
            </p>
            <p className="text-[10px] text-neutral-400">Skipped on Error</p>
          </div>
          <div className="p-3 rounded-2xl bg-white/[0.03] border border-white/5 text-center">
            <p className="text-base font-black text-cyan-300 font-mono">
              {health?.totals?.recoveriesCompleted || 0}
            </p>
            <p className="text-[10px] text-neutral-400">Auto-Recoveries</p>
          </div>
          <div className="p-3 rounded-2xl bg-white/[0.03] border border-white/5 text-center">
            <p className="text-base font-black text-rose-300 font-mono">{suppressedCount}</p>
            <p className="text-[10px] text-neutral-400">Suppressed Tracks</p>
          </div>
          <div className="p-3 rounded-2xl bg-white/[0.03] border border-white/5 text-center">
            <p className="text-base font-black text-rose-400 font-mono">{repeatedlyFailingCount}</p>
            <p className="text-[10px] text-neutral-400">Repeatedly Failing</p>
          </div>
        </div>

        {/* Station-Specific Filter */}
        <div className="flex flex-wrap items-center gap-1.5">
          {(['all', ...RADIO_STATIONS.map((s) => s.id)] as const).map((stId) => (
            <button
              key={stId}
              type="button"
              onClick={() => setHealthStationFilter(stId)}
              className={`px-3 py-1 rounded-xl text-[11px] font-bold cursor-pointer ${healthStationFilter === stId
                  ? 'bg-brand-gold text-black'
                  : 'bg-white/5 text-neutral-300 hover:text-white'
                }`}
            >
              {stId === 'all'
                ? 'All Stations'
                : RADIO_STATIONS.find((s) => s.id === stId)?.shortName || stId}
            </button>
          ))}
        </div>

        {/* Per-Track Health Records */}
        <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
          {trackHealthList.length === 0 ? (
            <p className="text-xs text-neutral-400 py-3">
              No playback health events recorded yet for this station filter. Live playback successes
              and automatic recoveries appear here in real time.
            </p>
          ) : (
            trackHealthList.map((rec) => (
              <div
                key={rec.trackId}
                className="p-3 rounded-2xl bg-white/[0.03] border border-white/10 flex flex-col md:flex-row md:items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`px-2 py-0.5 rounded-md text-[9px] font-black uppercase ${rec.status === 'healthy'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : rec.status === 'suppressed'
                            ? 'bg-amber-500/20 text-amber-200'
                            : rec.status === 'disabled'
                              ? 'bg-rose-500/20 text-rose-300'
                              : 'bg-cyan-500/20 text-cyan-200'
                        }`}
                    >
                      {rec.status}
                    </span>
                    <p className="text-xs font-bold text-white truncate">
                      {rec.title} — <span className="text-neutral-300">{rec.artistName}</span>
                    </p>
                    <span className="text-[10px] font-mono text-purple-300">[{rec.stationId}]</span>
                  </div>
                  <p className="text-[10px] font-mono text-neutral-400 truncate">
                    Played: {rec.successCount} · Skipped: {rec.skipCount} · Retries:{' '}
                    {rec.retryAttempts} · Failures: {rec.failureCount} · Source: {rec.audioUrl}
                  </p>
                  {rec.lastError && (
                    <p className="text-[10px] text-rose-300">
                      Last Error ({rec.lastFailedAt ? new Date(rec.lastFailedAt).toLocaleString() : 'recent'}):{' '}
                      {rec.lastError}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={healthActionId === rec.trackId}
                    onClick={() =>
                      void handleHealthTrackAction(rec.trackId, rec.title, rec.audioUrl, 'recheck-track')
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/35 text-cyan-200 text-[10px] font-bold cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Recheck</span>
                  </button>
                  <button
                    type="button"
                    disabled={healthActionId === rec.trackId}
                    onClick={() =>
                      void handleHealthTrackAction(rec.trackId, rec.title, rec.audioUrl, 'restore-track')
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/35 text-emerald-200 text-[10px] font-bold cursor-pointer"
                  >
                    <Undo2 className="w-3 h-3" />
                    <span>Retry / Restore</span>
                  </button>
                  {!rec.manuallyDisabled && (
                    <button
                      type="button"
                      disabled={healthActionId === rec.trackId}
                      onClick={() =>
                        void handleHealthTrackAction(rec.trackId, rec.title, rec.audioUrl, 'disable-track')
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/35 text-rose-200 text-[10px] font-bold cursor-pointer"
                    >
                      <Ban className="w-3 h-3" />
                      <span>Disable</span>
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Recent Recovery Events */}
        {(health?.recoveryEvents?.length || 0) > 0 && (
          <div className="pt-2 border-t border-white/10 space-y-1.5">
            <p className="text-[10px] font-black uppercase tracking-wider text-amber-300">
              Recent Automatic Recovery Events
            </p>
            <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
              {health!.recoveryEvents.slice(0, 10).map((ev) => (
                <div
                  key={ev.id}
                  className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-400/25 text-[11px] flex items-start justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="text-amber-100 font-semibold">
                      [{ev.stationId}] Skipped &ldquo;{ev.failedTrackTitle}&rdquo; ({ev.failedArtistName}) →{' '}
                      {ev.recoveredToTitle || 'Next eligible track'}
                    </p>
                    <p className="text-[10px] text-amber-200/80">
                      {ev.reason} · Retries: {ev.retryAttempts}
                    </p>
                  </div>
                  <span className="text-[10px] font-mono text-amber-200/70 shrink-0">
                    {new Date(ev.timestamp).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Admin Audit Log */}
        {showAuditLog && (
          <div className="pt-2 border-t border-white/10 space-y-1.5">
            <p className="text-[10px] font-black uppercase tracking-wider text-purple-300">
              Administrator Audit Log
            </p>
            {(health?.auditLog?.length || 0) === 0 ? (
              <p className="text-[11px] text-neutral-400">No admin actions logged yet.</p>
            ) : (
              <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                {health!.auditLog.slice(0, 25).map((entry) => (
                  <div
                    key={entry.id}
                    className="p-2 rounded-xl bg-white/[0.03] border border-white/5 text-[10px] flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <span className="font-mono uppercase text-brand-gold mr-1.5">
                        [{entry.action}]
                      </span>
                      <span className="text-white font-semibold">{entry.actorEmail}: </span>
                      <span className="text-neutral-300">{entry.detail}</span>
                    </div>
                    <span className="font-mono text-neutral-500 shrink-0">
                      {new Date(entry.timestamp).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── Approved Station Identification & Commercial Library ──────────── */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-black uppercase tracking-widest text-brand-gold flex items-center gap-1.5">
            <Newspaper className="w-3.5 h-3.5" />
            <span>
              Station Identification &amp; Commercial Spots (
              {config.commercials.filter((c) => c.approved).length}/{config.commercials.length}{' '}
              Approved)
            </span>
          </h4>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 max-h-72 overflow-y-auto pr-1">
          {config.commercials.map((spot) => (
            <div
              key={spot.id}
              className={`p-3.5 rounded-2xl border space-y-2 ${spot.approved
                  ? 'bg-white/[0.04] border-white/10'
                  : 'bg-black/30 border-white/5 opacity-60'
                }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-white truncate">{spot.title}</p>
                  <span className="text-[9px] font-mono uppercase text-brand-gold">
                    {spot.category}{' '}
                    {spot.audioUrl ? '· Pre-recorded Audio' : '· Chancellor AI Voice'}
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleAuditionSpot(spot)}
                    disabled={auditioningId === spot.id}
                    className={`p-1.5 rounded-lg cursor-pointer transition-colors ${playingSpotId === spot.id
                        ? 'bg-emerald-500/25 hover:bg-emerald-500/40 text-emerald-300 ring-1 ring-emerald-400/50 animate-pulse'
                        : 'bg-brand-gold/15 hover:bg-brand-gold/30 text-brand-gold'
                      }`}
                    title={
                      playingSpotId === spot.id
                        ? 'Stop commercial audition'
                        : "Audition Chancellor's voice reading this commercial"
                    }
                  >
                    {auditioningId === spot.id ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : playingSpotId === spot.id ? (
                      <Square className="w-3.5 h-3.5 fill-current" />
                    ) : (
                      <Volume2 className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleToggleCommercialApproved(spot.id)}
                    className={`p-1.5 rounded-lg cursor-pointer ${spot.approved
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
              placeholder="Enter exact script for Chancellor to deliver (or dictate via OpenAI Whisper)..."
              className="flex-1 px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-xs text-white resize-none"
            />
            <button
              type="button"
              onClick={() => void handleToggleWhisperDictation('commercial')}
              disabled={transcribingWhisper}
              className={`px-3 py-2 rounded-xl border text-xs font-bold cursor-pointer shrink-0 inline-flex items-center justify-center gap-1.5 ${
                recordingWhisperTarget === 'commercial'
                  ? 'bg-rose-500/30 border-rose-400 text-rose-100 animate-pulse'
                  : 'bg-cyan-500/15 hover:bg-cyan-500/25 border-cyan-400/40 text-cyan-200'
              }`}
              title="Speak your commercial script and transcribe via OpenAI Whisper (whisper-1)"
            >
              <Mic className="w-3.5 h-3.5" />
              <span>{recordingWhisperTarget === 'commercial' ? 'Stop' : 'Whisper'}</span>
            </button>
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

      {/* ── Neo Soul / R&B Catalog Format & Release-Year Inspector ────────── */}
      <div className="pt-2 border-t border-white/10 space-y-3">
        <button
          type="button"
          onClick={() => setShowCatalogInspector((v) => !v)}
          className="inline-flex items-center gap-2 text-xs font-extrabold text-brand-gold hover:text-amber-300 cursor-pointer"
        >
          <Music2 className="w-4 h-4" />
          <span>
            {showCatalogInspector ? 'Hide' : 'Inspect'} ChanceTEK One Catalog Format &amp; Era
            Eligibility ({allTracks.length} total tracks)
          </span>
          {showCatalogInspector ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
        </button>

        {showCatalogInspector && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-64 overflow-y-auto pr-1">
            {allTracks.slice(0, 60).map((t) => {
              const cls = classifyTrackForNeoSoulRnbRadio(t, config);
              const yr = resolveTrackReleaseYear(t, albumYearMap);
              return (
                <div
                  key={t.id}
                  className="p-2.5 rounded-xl bg-black/40 border border-white/5 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white truncate">{t.title}</p>
                    <p className="text-[10px] text-neutral-400 truncate">
                      {t.artistName} · {t.genre || 'Unlabeled'} ·{' '}
                      {yr.yearVerified && yr.releaseYear ? `${yr.releaseYear}` : 'Year unverified'} ·{' '}
                      {cls.reason}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleToggleTrackOverride(t.id, cls.eligible)}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase shrink-0 cursor-pointer border ${cls.eligible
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
