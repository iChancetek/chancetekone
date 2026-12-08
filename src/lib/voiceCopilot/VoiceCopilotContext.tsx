'use client';

/**
 * ChanceTEK One — AI Voice Copilot Context & Real-Time Execution Controller
 *
 * Bridges the Voice Intelligence Pipeline (Mic Capture -> Whisper STT ->
 * Multi-Agent Orchestrator -> Real Playback/Playlist Verification -> OpenAI TTS)
 * natively into ChanceTEK One's PlayerContext, PlaylistService, MusicCatalogService,
 * FavoritesService, HistoryService, AuthContext, and Next.js Router.
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Track } from '@/types/media';
import { Playlist } from '@/types/playlist';
import { auth } from '@/lib/firebase/client';
import { useAuth } from '@/lib/auth/AuthContext';
import { usePlayer } from '@/lib/player/PlayerContext';
import { MusicCatalogService } from '@/lib/music/MusicCatalogService';
import { PlaylistService } from '@/lib/playlist/PlaylistService';
import { FavoritesService } from '@/lib/favorites/FavoritesService';
import { HistoryService, resolveHistoryUserId } from '@/lib/history/HistoryService';
import {
  CopilotClientContext,
  CopilotConversationMessage,
  CopilotInteractionState,
  CopilotOrchestrateResponse,
  CopilotPendingConfirmation,
  CopilotPlaybackDirective,
  CopilotVoicePreferences,
  DEFAULT_COPILOT_VOICE_PREFS,
} from '@/types/voiceCopilot';
import {
  VoiceCaptureController,
  queryMicrophonePermission,
} from '@/lib/voiceCopilot/voiceCapture';
import {
  applyCopilotMemoryUpdates,
  clearCopilotLongTermMemory,
  clearCopilotSessionMemory,
  loadCopilotLongTermMemory,
  loadCopilotSessionMemory,
  loadVoiceCopilotPrefs,
  saveCopilotSessionMemory,
  saveVoiceCopilotPrefs,
} from '@/lib/voiceCopilot/copilotMemory';

const IDLE_WAVEFORM = new Array(24).fill(0.12);

interface VoiceCopilotContextValue {
  isDrawerOpen: boolean;
  openDrawer: (autoStartListening?: boolean) => void;
  closeDrawer: () => void;
  toggleDrawer: () => void;

  interactionState: CopilotInteractionState;
  statusDetail: string;
  liveTranscript: string;
  waveformBars: number[];
  micPermission: 'granted' | 'denied' | 'prompt' | 'unknown';
  isRecording: boolean;
  isSpeaking: boolean;
  isBusy: boolean;
  errorMessage: string | null;

  messages: CopilotConversationMessage[];
  pendingConfirmation: CopilotPendingConfirmation | null;
  activePlaylistId: string | null;
  activePlaylistName: string | null;
  voicePrefs: CopilotVoicePreferences;
  updateVoicePrefs: (patch: Partial<CopilotVoicePreferences>) => void;

  startListening: () => Promise<void>;
  stopListening: () => void;
  cancelActiveInteraction: () => void;
  stopSpeaking: () => void;
  sendCommand: (text: string, inputMode?: 'voice' | 'text') => Promise<void>;
  resolvePendingConfirmation: (confirm: boolean) => Promise<void>;
  playTrackFromCopilot: (track: Track, queue?: Track[]) => void;
  playPlaylistFromCopilot: (playlist: Playlist) => void;
  clearConversation: () => void;
  clearPersonalMemory: () => void;
}

const VoiceCopilotContext = createContext<VoiceCopilotContextValue | undefined>(undefined);

export const VoiceCopilotProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const pathname = usePathname();
  const router = useRouter();
  const { profile, user, isAdmin } = useAuth();
  const player = usePlayer();

  const effectiveUserId = profile?.id || user?.uid || 'guest';
  const effectiveUserName = profile?.name || user?.displayName || undefined;

  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [interactionState, setInteractionState] = useState<CopilotInteractionState>('ready');
  const [statusDetail, setStatusDetail] = useState('Tap the orb and tell me what you want to hear.');
  const [liveTranscript, setLiveTranscript] = useState('');
  const [waveformBars, setWaveformBars] = useState<number[]>(IDLE_WAVEFORM);
  const [micPermission, setMicPermission] = useState<'granted' | 'denied' | 'prompt' | 'unknown'>('unknown');
  const [isRecording, setIsRecording] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [messages, setMessages] = useState<CopilotConversationMessage[]>([]);
  const [shortTermNotes, setShortTermNotes] = useState<string[]>([]);
  const [sessionId, setSessionId] = useState<string>('vc_init');
  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null);
  const [activePlaylistName, setActivePlaylistName] = useState<string | null>(null);
  const [pendingConfirmation, setPendingConfirmation] = useState<CopilotPendingConfirmation | null>(null);
  const [voicePrefs, setVoicePrefs] = useState<CopilotVoicePreferences>(DEFAULT_COPILOT_VOICE_PREFS);

  const captureRef = useRef<VoiceCaptureController | null>(null);
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);
  const ttsBlobUrlRef = useRef<string | null>(null);
  const ttsWaveTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const preDuckVolumeRef = useRef<number | null>(null);
  const isDuckingRef = useRef<boolean>(false);

  // Hydrate per-user preferences & session memory
  useEffect(() => {
    const prefs = loadVoiceCopilotPrefs(effectiveUserId);
    setVoicePrefs(prefs);
    const sess = loadCopilotSessionMemory(effectiveUserId);
    setSessionId(sess.sessionId);
    setMessages(sess.messages);
    setShortTermNotes(sess.shortTermNotes);
    setActivePlaylistId(sess.activePlaylistId);
    setActivePlaylistName(sess.activePlaylistName);
    void queryMicrophonePermission().then(setMicPermission);
  }, [effectiveUserId]);

  // Persist session memory cleanly
  useEffect(() => {
    if (sessionId === 'vc_init') return;
    saveCopilotSessionMemory(effectiveUserId, {
      sessionId,
      messages,
      shortTermNotes,
      activePlaylistId,
      activePlaylistName,
      updatedAt: new Date().toISOString(),
    });
  }, [effectiveUserId, sessionId, messages, shortTermNotes, activePlaylistId, activePlaylistName]);

  const updateVoicePrefs = useCallback(
    (patch: Partial<CopilotVoicePreferences>) => {
      setVoicePrefs((prev) => {
        const next = { ...prev, ...patch };
        saveVoiceCopilotPrefs(effectiveUserId, next);
        return next;
      });
    },
    [effectiveUserId]
  );

  // ── Smart Music Ducking (never blocks playback; smoothly dips & restores) ──
  const duckMusic = useCallback(() => {
    if (!voicePrefs.duckMusicWhileActive || !player.isPlaying) return;
    if (!isDuckingRef.current) {
      preDuckVolumeRef.current = player.volume;
      isDuckingRef.current = true;
      const duckTarget = Math.min(player.volume, 0.22);
      player.setVolume(duckTarget);
    }
  }, [voicePrefs.duckMusicWhileActive, player]);

  const restoreDuckedMusic = useCallback(() => {
    if (isDuckingRef.current && preDuckVolumeRef.current !== null) {
      player.setVolume(preDuckVolumeRef.current);
    }
    preDuckVolumeRef.current = null;
    isDuckingRef.current = false;
  }, [player]);

  // ── Auth Headers Helper ────────────────────────────────────────────────────
  const buildAuthHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const headers: Record<string, string> = {};
    if (profile?.id || user?.uid) {
      headers['x-user-id'] = profile?.id || user?.uid || '';
    }
    const email = profile?.email || user?.email;
    if (email) headers['x-user-email'] = email;
    if (effectiveUserName) headers['x-user-name'] = effectiveUserName;
    try {
      const token = await auth?.currentUser?.getIdToken();
      if (token) headers['Authorization'] = `Bearer ${token}`;
    } catch {
      // Non-fatal fallback to session headers
    }
    return headers;
  }, [profile, user, effectiveUserName]);

  // ── Interruptible TTS Speech Output ────────────────────────────────────────
  const stopSpeaking = useCallback(() => {
    if (ttsWaveTimerRef.current) {
      clearInterval(ttsWaveTimerRef.current);
      ttsWaveTimerRef.current = null;
    }
    if (ttsAudioRef.current) {
      try {
        ttsAudioRef.current.pause();
        ttsAudioRef.current.currentTime = 0;
        ttsAudioRef.current.src = '';
      } catch {}
      ttsAudioRef.current = null;
    }
    if (ttsBlobUrlRef.current) {
      URL.revokeObjectURL(ttsBlobUrlRef.current);
      ttsBlobUrlRef.current = null;
    }
    setIsSpeaking(false);
    setWaveformBars(IDLE_WAVEFORM);
    restoreDuckedMusic();
  }, [restoreDuckedMusic]);

  const speakText = useCallback(
    async (text: string) => {
      if (!voicePrefs.autoSpeakResponses || !text.trim()) {
        restoreDuckedMusic();
        return;
      }
      stopSpeaking();
      setIsSpeaking(true);
      setInteractionState('speaking');
      setStatusDetail('ChanceTEK One Copilot is speaking...');
      duckMusic();

      try {
        const headers = await buildAuthHeaders();
        const res = await fetch('/api/ai-copilot/speak', {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text,
            voice: voicePrefs.voice,
            speed: voicePrefs.speakingRate,
          }),
        });

        if (!res.ok) {
          stopSpeaking();
          return;
        }

        const audioBlob = await res.blob();
        const url = URL.createObjectURL(audioBlob);
        ttsBlobUrlRef.current = url;

        const audio = new Audio(url);
        audio.volume = 0.96;
        ttsAudioRef.current = audio;

        // Smooth expressive speaking waveform animation synced while audio plays
        ttsWaveTimerRef.current = setInterval(() => {
          setWaveformBars(
            Array.from({ length: 24 }, (_, idx) => {
              const centerWeight = 1 - Math.abs(idx - 11.5) / 14;
              return Math.max(0.14, Math.min(0.95, centerWeight * (0.35 + Math.random() * 0.65)));
            })
          );
        }, 90);

        audio.onended = () => {
          stopSpeaking();
          setInteractionState((curr) => (curr === 'speaking' ? 'completed' : curr));
          setStatusDetail('Ready for your next command.');
        };
        audio.onerror = () => {
          stopSpeaking();
          setInteractionState((curr) => (curr === 'speaking' ? 'completed' : curr));
        };

        await audio.play().catch(() => {
          // Autoplay policy blocked; fail silently while keeping text visible
          stopSpeaking();
        });
      } catch {
        stopSpeaking();
      }
    },
    [voicePrefs, buildAuthHeaders, duckMusic, restoreDuckedMusic, stopSpeaking]
  );

  // ── Real Verified Client Playback & Playlist Directive Execution ───────────
  const executeDirectives = useCallback(
    async (directives: CopilotPlaybackDirective[], traceId: string): Promise<boolean> => {
      if (!directives || directives.length === 0) return false;
      let startedPlayback = false;
      const headers = await buildAuthHeaders();

      const resolveClientTrack = (candidate?: Track): Track | null => {
        if (!candidate) return null;
        return MusicCatalogService.getTrackById(candidate.id) || candidate;
      };

      for (const dir of directives) {
        const t0 = Date.now();
        let verified = false;
        let verifyError = '';

        try {
          switch (dir.type) {
            case 'play_song':
            case 'play_tracks_sequence':
            case 'play_album': {
              const list = (dir.tracks || (dir.track ? [dir.track] : []))
                .map((t) => resolveClientTrack(t))
                .filter((t): t is Track => Boolean(t));
              if (list.length > 0) {
                const [first, ...rest] = list;
                player.playTrack(first, rest, [], false);
                startedPlayback = true;
                verified = true;
              } else {
                verifyError = 'No playable track resolved.';
              }
              break;
            }

            case 'play_playlist': {
              let pl = dir.playlist || null;
              if (!pl && dir.playlistId) {
                pl = PlaylistService.getPlaylistById(dir.playlistId, effectiveUserId).playlist || null;
              }
              if (pl && pl.items.length > 0) {
                // Ensure newly created playlists are refreshed in local service state
                PlaylistService.startCloudSync();
                player.playPlaylist(pl, 0, Boolean(dir.shuffle));
                setActivePlaylistId(pl.id);
                setActivePlaylistName(pl.name);
                startedPlayback = true;
                verified = true;
              } else {
                verifyError = 'Playlist had no playable items.';
              }
              break;
            }

            case 'sync_playlist': {
              if (dir.playlist) {
                setActivePlaylistId(dir.playlist.id);
                setActivePlaylistName(dir.playlist.name);
              }
              // Trigger real-time refresh so /playlists & /library immediately show the new/edited playlist
              PlaylistService.startCloudSync();
              if (dir.playlistId) {
                void PlaylistService.fetchPlaylistFromServer(dir.playlistId).catch(() => {});
              }
              verified = true;
              break;
            }

            case 'pause_playback':
              player.pause();
              verified = true;
              break;

            case 'resume_playback':
              player.resume();
              startedPlayback = true;
              verified = true;
              break;

            case 'skip_track':
              player.playNext();
              startedPlayback = true;
              verified = true;
              break;

            case 'previous_track':
              player.playPrev();
              startedPlayback = true;
              verified = true;
              break;

            case 'add_to_queue': {
              const items = (dir.tracks || [])
                .map((t) => resolveClientTrack(t))
                .filter((t): t is Track => Boolean(t));
              items.forEach((t) => player.addToQueue(t));
              verified = items.length > 0;
              break;
            }

            case 'remove_from_queue': {
              if (typeof dir.queueIndex === 'number' && dir.queueIndex >= 0 && dir.queueIndex < player.queue.length) {
                player.removeFromQueue(dir.queueIndex);
                verified = true;
              } else if (dir.trackId) {
                const idx = player.queue.findIndex((t) => t.id === dir.trackId);
                if (idx >= 0) {
                  player.removeFromQueue(idx);
                  verified = true;
                }
              } else if (player.queue.length > 0) {
                player.removeFromQueue(player.queue.length - 1);
                verified = true;
              }
              break;
            }

            case 'clear_queue':
              player.clearQueue();
              verified = true;
              break;

            case 'repeat_track':
              player.setRepeatModeDirect('one');
              verified = true;
              break;

            case 'repeat_playlist':
              player.setRepeatModeDirect('all');
              verified = true;
              break;

            case 'repeat_off':
              player.setRepeatModeDirect('off');
              verified = true;
              break;

            case 'shuffle_playlist':
              player.setShuffledDirect(dir.shuffle !== false);
              verified = true;
              break;

            case 'adjust_volume': {
              if (typeof dir.volume === 'number') {
                // Cancel pre-duck snapshot so explicit volume changes persist!
                preDuckVolumeRef.current = dir.volume;
                player.setVolume(dir.volume);
                verified = true;
              }
              break;
            }

            case 'navigate': {
              if (dir.route) {
                router.push(dir.route);
                verified = true;
              }
              break;
            }
          }
        } catch (err: any) {
          verifyError = err?.message || 'Client directive error';
        }

        // Report real client verification asynchronously to observability metrics
        void fetch('/api/ai-copilot/metrics', {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            traceId,
            directiveType: dir.type,
            verified,
            latencyMs: Date.now() - t0,
            error: verifyError || undefined,
          }),
        }).catch(() => {});
      }

      return startedPlayback;
    },
    [player, router, effectiveUserId, buildAuthHeaders]
  );

  // ── Snapshot Current Platform State for Context-Aware Reasoning ────────────
  const buildClientContext = useCallback((): CopilotClientContext => {
    const historyUid = resolveHistoryUserId(profile, user, isAdmin);
    const recentHistory = HistoryService.getMergedHistory(historyUid, user?.uid).slice(0, 20);
    const favs = FavoritesService.getMergedFavorites(effectiveUserId).slice(0, 25);
    const userPlaylists = PlaylistService.getUserPlaylists(
      effectiveUserId,
      profile?.email || user?.email || undefined
    );
    const publicPlaylists = PlaylistService.getPublicPlaylists();
    const mergedPlaylistsMap = new Map<string, Playlist>();
    for (const p of [...userPlaylists, ...publicPlaylists]) {
      mergedPlaylistsMap.set(p.id, p);
    }

    const followedArtists = favs
      .filter((f) => f.category === 'artists')
      .map((f) => f.metadata?.title || f.metadata?.artistName || f.id)
      .filter(Boolean);

    const ltm = loadCopilotLongTermMemory(
      effectiveUserId,
      effectiveUserName,
      voicePrefs.allowLongTermMemory
    );

    return {
      sessionId,
      currentPage: pathname || '/',
      currentTrack: player.currentTrack
        ? {
            id: player.currentTrack.id,
            title: player.currentTrack.title,
            artistName: player.currentTrack.artistName,
            albumTitle: player.currentTrack.albumTitle,
            genre: player.currentTrack.genre,
            bpm: player.currentTrack.bpm,
            releaseYear: player.currentTrack.releaseYear,
          }
        : null,
      isPlaying: player.isPlaying,
      volume: isDuckingRef.current && preDuckVolumeRef.current !== null ? preDuckVolumeRef.current : player.volume,
      isShuffled: player.isShuffled,
      repeatMode: player.repeatMode,
      queue: player.queue.slice(0, 15).map((q) => ({
        id: q.id,
        title: q.title,
        artistName: q.artistName,
        genre: q.genre,
        bpm: q.bpm,
      })),
      activePlaylistId,
      activePlaylistName,
      favorites: favs.map((f) => ({
        id: f.id,
        category: f.category,
        title: f.metadata?.title,
        artistName: f.metadata?.artistName,
        genre: f.metadata?.genre,
      })),
      recentlyPlayed: recentHistory.map((h) => ({
        mediaId: h.mediaId,
        title: h.title,
        artistName: h.artistName || h.subtitle,
        genre: h.genre,
        bpm: h.bpm,
        playedAt: h.playedAt,
      })),
      savedPlaylists: Array.from(mergedPlaylistsMap.values())
        .slice(0, 12)
        .map((p) => ({
          id: p.id,
          name: p.name,
          itemCount: p.itemCount,
          ownerName: p.ownerName,
          visibility: p.visibility,
          trackTitles: p.items.slice(0, 5).map((it) => it.title),
        })),
      followedArtists,
      shortTermNotes,
      longTermPreferences: ltm,
    };
  }, [
    profile,
    user,
    isAdmin,
    effectiveUserId,
    effectiveUserName,
    voicePrefs.allowLongTermMemory,
    sessionId,
    pathname,
    player.currentTrack,
    player.isPlaying,
    player.volume,
    player.isShuffled,
    player.repeatMode,
    player.queue,
    activePlaylistId,
    activePlaylistName,
    shortTermNotes,
  ]);

  // ── Core Orchestrator Invocation ───────────────────────────────────────────
  const sendCommand = useCallback(
    async (text: string, inputMode: 'voice' | 'text' = 'text') => {
      const clean = text.trim();
      if (!clean) return;

      // Cancel any in-flight request or TTS playback cleanly (barge-in support)
      stopSpeaking();
      if (abortRef.current) {
        abortRef.current.abort();
      }
      const controller = new AbortController();
      abortRef.current = controller;

      setErrorMessage(null);
      setLiveTranscript(clean);
      setPendingConfirmation(null);

      const userMsg: CopilotConversationMessage = {
        id: `u_${Date.now()}`,
        role: 'user',
        content: clean,
        timestamp: new Date().toISOString(),
        inputMode,
      };
      setMessages((prev) => [...prev, userMsg]);

      // Progressive UX states while orchestrator reasons & searches real catalog
      setInteractionState('understanding');
      setStatusDetail('Understanding your request...');

      const lower = clean.toLowerCase();
      const stageTimer = setTimeout(() => {
        if (controller.signal.aborted) return;
        if (lower.includes('playlist')) {
          setInteractionState('creating_playlist');
          setStatusDetail('Curating & sequencing tracks from ChanceTEK One...');
        } else {
          setInteractionState('finding_music');
          setStatusDetail('Searching the live ChanceTEK One catalog...');
        }
      }, 450);

      try {
        const headers = await buildAuthHeaders();
        const context = buildClientContext();
        const historyPayload = messages.slice(-10).map((m) => ({
          role: m.role,
          content: m.content,
        }));

        const res = await fetch('/api/ai-copilot/orchestrate', {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            transcript: clean,
            inputMode,
            idempotencyKey: `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            history: historyPayload,
            context,
            voicePreferences: voicePrefs,
          }),
        });

        clearTimeout(stageTimer);
        const data = (await res.json()) as CopilotOrchestrateResponse;

        if (!res.ok && !data.reply) {
          throw new Error(data.error || 'Voice Copilot request failed.');
        }

        if (data.directives && data.directives.length > 0) {
          setInteractionState('executing_action');
          setStatusDetail('Executing verified music actions...');
        }

        const startedPlayback = await executeDirectives(data.directives || [], data.traceId);

        if (data.playlistResult?.playlist) {
          setActivePlaylistId(data.playlistResult.playlist.id);
          setActivePlaylistName(data.playlistResult.playlist.name);
        }

        if (data.pendingConfirmation) {
          setPendingConfirmation(data.pendingConfirmation);
        }

        // Update Short-Term & User-Permitted Long-Term Memory
        if (data.memoryUpdates?.shortTermNote) {
          setShortTermNotes((prev) => [...prev.slice(-7), data.memoryUpdates!.shortTermNote!]);
        }
        applyCopilotMemoryUpdates(
          effectiveUserId,
          effectiveUserName,
          voicePrefs.allowLongTermMemory,
          data.memoryUpdates
        );

        const finalState: CopilotInteractionState = data.pendingConfirmation
          ? 'awaiting_confirmation'
          : startedPlayback
            ? 'playing_music'
            : data.state || 'completed';

        const assistantMsg: CopilotConversationMessage = {
          id: `a_${Date.now()}`,
          role: 'assistant',
          content: data.reply,
          spokenText: data.spokenReply,
          timestamp: new Date().toISOString(),
          state: finalState,
          agentsUsed: data.agentsUsed,
          plan: data.plan,
          toolCalls: data.toolCalls,
          tracks: data.tracks,
          artists: data.artists,
          albums: data.albums,
          playlistResult: data.playlistResult,
          pendingConfirmation: data.pendingConfirmation,
          verificationSummary: data.verificationSummary,
          traceId: data.traceId,
          latencyMs: data.latencyMs,
        };

        setMessages((prev) => [...prev, assistantMsg]);
        setInteractionState(finalState);
        setStatusDetail(
          startedPlayback
            ? 'Playing now on ChanceTEK One.'
            : data.pendingConfirmation
              ? 'Confirmation required before continuing.'
              : data.verificationSummary || 'Completed.'
        );

        // Speak response asynchronously without blocking music playback
        if (data.spokenReply) {
          void speakText(data.spokenReply);
        }
      } catch (err: any) {
        clearTimeout(stageTimer);
        if (err?.name === 'AbortError') return;
        const msg = err?.message || 'Something went wrong processing your voice request.';
        setErrorMessage(msg);
        setInteractionState('error');
        setStatusDetail('Recovered from an error — ready to try again.');
        setMessages((prev) => [
          ...prev,
          {
            id: `e_${Date.now()}`,
            role: 'assistant',
            content: msg,
            timestamp: new Date().toISOString(),
            state: 'error',
          },
        ]);
      }
    },
    [
      stopSpeaking,
      buildAuthHeaders,
      buildClientContext,
      messages,
      voicePrefs,
      executeDirectives,
      effectiveUserId,
      effectiveUserName,
      speakText,
    ]
  );

  // ── Resolve Destructive Action Confirmation ────────────────────────────────
  const resolvePendingConfirmation = useCallback(
    async (confirm: boolean) => {
      if (!pendingConfirmation) return;
      const token = pendingConfirmation.confirmationToken;
      setPendingConfirmation(null);
      setInteractionState('executing_action');
      setStatusDetail(confirm ? 'Executing confirmed action...' : 'Cancelling...');

      try {
        const headers = await buildAuthHeaders();
        const res = await fetch('/api/ai-copilot/orchestrate', {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            transcript: confirm ? 'Confirm action' : 'Cancel action',
            confirmationToken: token,
            confirmDestructive: confirm,
            history: [],
            context: buildClientContext(),
          }),
        });
        const data = (await res.json()) as CopilotOrchestrateResponse;
        if (confirm) {
          PlaylistService.startCloudSync();
        }

        setMessages((prev) => [
          ...prev,
          {
            id: `cfm_${Date.now()}`,
            role: 'assistant',
            content: data.reply,
            spokenText: data.spokenReply,
            timestamp: new Date().toISOString(),
            state: data.state,
            agentsUsed: data.agentsUsed,
            plan: data.plan,
            toolCalls: data.toolCalls,
            verificationSummary: data.verificationSummary,
            traceId: data.traceId,
            latencyMs: data.latencyMs,
          },
        ]);

        setInteractionState(data.state || 'completed');
        setStatusDetail(data.verificationSummary || 'Done.');
        if (data.spokenReply) void speakText(data.spokenReply);
      } catch (err: any) {
        setErrorMessage(err?.message || 'Failed to resolve confirmation.');
        setInteractionState('error');
      }
    },
    [pendingConfirmation, buildAuthHeaders, buildClientContext, speakText]
  );

  // ── Voice Capture Start / Stop / Cancel ────────────────────────────────────
  const startListening = useCallback(async () => {
    // Immediate barge-in interruption of any ongoing TTS or request
    stopSpeaking();
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    if (captureRef.current) {
      captureRef.current.cancel();
      captureRef.current = null;
    }

    setErrorMessage(null);
    setLiveTranscript('');
    setIsRecording(true);
    setInteractionState('listening');
    setStatusDetail(
      voicePrefs.handsFreeAutoStop
        ? 'Listening... speak naturally (auto-stops when you finish).'
        : 'Listening... tap stop when finished speaking.'
    );
    duckMusic();

    const controller = new VoiceCaptureController();
    captureRef.current = controller;

    await controller.start({
      handsFreeAutoStop: voicePrefs.handsFreeAutoStop,
      onWaveform: (bars) => setWaveformBars(bars),
      onSpeechDetected: () => {
        setStatusDetail('Hearing you clearly...');
      },
      onError: (errMsg) => {
        setIsRecording(false);
        setWaveformBars(IDLE_WAVEFORM);
        restoreDuckedMusic();
        setErrorMessage(errMsg);
        setInteractionState('error');
        setStatusDetail('Microphone unavailable.');
        void queryMicrophonePermission().then(setMicPermission);
      },
      onComplete: async (result) => {
        setIsRecording(false);
        setWaveformBars(IDLE_WAVEFORM);
        restoreDuckedMusic();
        void queryMicrophonePermission().then(setMicPermission);

        if (result.blob.size < 450) {
          setInteractionState('ready');
          setStatusDetail('Tap the microphone and speak your request.');
          return;
        }

        setInteractionState('transcribing');
        setStatusDetail('Transcribing with OpenAI Whisper...');

        try {
          const headers = await buildAuthHeaders();
          const formData = new FormData();
          const ext = result.mimeType.includes('mp4') ? 'm4a' : 'webm';
          formData.append('file', result.blob, `copilot.${ext}`);
          formData.append('durationSec', String(result.durationSec.toFixed(2)));
          if (player.currentTrack) {
            formData.append(
              'contextPrompt',
              `Currently playing ${player.currentTrack.title} by ${player.currentTrack.artistName}`
            );
          }

          const sttRes = await fetch('/api/ai-copilot/transcribe', {
            method: 'POST',
            headers,
            body: formData,
          });
          const sttData = await sttRes.json();

          if (!sttData.ok || !sttData.text) {
            const msg =
              sttData.error ||
              "I couldn't clearly hear that. Tap the mic and try again, or type below.";
            setErrorMessage(msg);
            setInteractionState(sttData.unclearAudio ? 'needs_clarification' : 'error');
            setStatusDetail('Ready to listen again.');
            return;
          }

          setLiveTranscript(sttData.text);
          await sendCommand(sttData.text, 'voice');
        } catch (err: any) {
          setErrorMessage(err?.message || 'Speech transcription failed.');
          setInteractionState('error');
          setStatusDetail('Transcription issue — try speaking again or typing.');
        }
      },
    });
  }, [
    stopSpeaking,
    voicePrefs.handsFreeAutoStop,
    duckMusic,
    restoreDuckedMusic,
    buildAuthHeaders,
    player.currentTrack,
    sendCommand,
  ]);

  const stopListening = useCallback(() => {
    if (captureRef.current) {
      captureRef.current.stop();
    }
  }, []);

  const cancelActiveInteraction = useCallback(() => {
    if (captureRef.current) {
      captureRef.current.cancel();
      captureRef.current = null;
    }
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    stopSpeaking();
    setIsRecording(false);
    setWaveformBars(IDLE_WAVEFORM);
    setInteractionState('ready');
    setStatusDetail('Cancelled. Ready whenever you are.');
  }, [stopSpeaking]);

  const openDrawer = useCallback(
    (autoStartListening = false) => {
      setIsDrawerOpen(true);
      if (autoStartListening) {
        setTimeout(() => {
          void startListening();
        }, 160);
      }
    },
    [startListening]
  );

  const closeDrawer = useCallback(() => {
    cancelActiveInteraction();
    setIsDrawerOpen(false);
  }, [cancelActiveInteraction]);

  const toggleDrawer = useCallback(() => {
    setIsDrawerOpen((prev) => {
      if (prev) cancelActiveInteraction();
      return !prev;
    });
  }, [cancelActiveInteraction]);

  const playTrackFromCopilot = useCallback(
    (track: Track, queue?: Track[]) => {
      const resolved = MusicCatalogService.getTrackById(track.id) || track;
      const rest = (queue || [])
        .filter((t) => t.id !== resolved.id)
        .map((t) => MusicCatalogService.getTrackById(t.id) || t);
      player.playTrack(resolved, rest, [], false);
      setInteractionState('playing_music');
      setStatusDetail(`Now playing "${resolved.title}" by ${resolved.artistName}.`);
    },
    [player]
  );

  const playPlaylistFromCopilot = useCallback(
    (playlist: Playlist) => {
      player.playPlaylist(playlist, 0, false);
      setActivePlaylistId(playlist.id);
      setActivePlaylistName(playlist.name);
      setInteractionState('playing_music');
      setStatusDetail(`Playing playlist "${playlist.name}".`);
    },
    [player]
  );

  const clearConversation = useCallback(() => {
    const fresh = clearCopilotSessionMemory(effectiveUserId);
    setSessionId(fresh.sessionId);
    setMessages([]);
    setShortTermNotes([]);
    setPendingConfirmation(null);
    setLiveTranscript('');
    setErrorMessage(null);
    setInteractionState('ready');
    setStatusDetail('Fresh conversation started. Tap the orb to speak.');
  }, [effectiveUserId]);

  const clearPersonalMemory = useCallback(() => {
    clearCopilotLongTermMemory(effectiveUserId);
    setStatusDetail('Your personal Voice Copilot preference memory has been cleared.');
  }, [effectiveUserId]);

  const isBusy =
    interactionState === 'transcribing' ||
    interactionState === 'understanding' ||
    interactionState === 'finding_music' ||
    interactionState === 'creating_playlist' ||
    interactionState === 'executing_action';

  return (
    <VoiceCopilotContext.Provider
      value={{
        isDrawerOpen,
        openDrawer,
        closeDrawer,
        toggleDrawer,
        interactionState,
        statusDetail,
        liveTranscript,
        waveformBars,
        micPermission,
        isRecording,
        isSpeaking,
        isBusy,
        errorMessage,
        messages,
        pendingConfirmation,
        activePlaylistId,
        activePlaylistName,
        voicePrefs,
        updateVoicePrefs,
        startListening,
        stopListening,
        cancelActiveInteraction,
        stopSpeaking,
        sendCommand,
        resolvePendingConfirmation,
        playTrackFromCopilot,
        playPlaylistFromCopilot,
        clearConversation,
        clearPersonalMemory,
      }}
    >
      {children}
    </VoiceCopilotContext.Provider>
  );
};

export function useVoiceCopilot(): VoiceCopilotContextValue {
  const ctx = useContext(VoiceCopilotContext);
  if (!ctx) {
    throw new Error('useVoiceCopilot must be used inside VoiceCopilotProvider');
  }
  return ctx;
}

