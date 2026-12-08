'use client';

/**
 * ChanceTEK One — AI Voice Copilot Studio Interface
 *
 * Native dark-obsidian, electric-cyan, violet, and magenta conversational music experience.
 * Used in both the global slide-over VoiceCopilotDrawer and the dedicated /copilot studio page.
 */

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Mic,
  Square,
  Send,
  Volume2,
  VolumeX,
  Play,
  Pause,
  SkipForward,
  SkipBack,
  Shuffle,
  Repeat,
  ListMusic,
  Sparkles,
  Settings2,
  Trash2,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Loader2,
  Radio,
  Disc3,
  UserCheck,
  X,
  ExternalLink,
  Maximize2,
  SlidersHorizontal,
} from 'lucide-react';
import { useVoiceCopilot } from '@/lib/voiceCopilot/VoiceCopilotContext';
import { usePlayer } from '@/lib/player/PlayerContext';
import {
  CopilotConversationMessage,
  CopilotInteractionState,
  CopilotVoiceId,
} from '@/types/voiceCopilot';

const STATE_LABELS: Record<
  CopilotInteractionState,
  { label: string; tone: string; dot: string }
> = {
  ready: {
    label: 'Ready to Listen',
    tone: 'text-cyan-300 border-cyan-500/30 bg-cyan-500/10',
    dot: 'bg-cyan-400',
  },
  listening: {
    label: 'Listening',
    tone: 'text-fuchsia-200 border-fuchsia-500/50 bg-fuchsia-500/20',
    dot: 'bg-fuchsia-400 animate-ping',
  },
  transcribing: {
    label: 'Transcribing',
    tone: 'text-sky-200 border-sky-400/40 bg-sky-500/15',
    dot: 'bg-sky-400 animate-pulse',
  },
  understanding: {
    label: 'Understanding Request',
    tone: 'text-violet-200 border-violet-400/40 bg-violet-500/15',
    dot: 'bg-violet-400 animate-pulse',
  },
  finding_music: {
    label: 'Finding Music',
    tone: 'text-cyan-200 border-cyan-400/40 bg-cyan-500/15',
    dot: 'bg-cyan-400 animate-pulse',
  },
  creating_playlist: {
    label: 'Creating Playlist',
    tone: 'text-fuchsia-200 border-fuchsia-400/40 bg-fuchsia-500/15',
    dot: 'bg-fuchsia-400 animate-pulse',
  },
  executing_action: {
    label: 'Executing Action',
    tone: 'text-amber-200 border-amber-400/40 bg-amber-500/15',
    dot: 'bg-amber-400 animate-pulse',
  },
  playing_music: {
    label: 'Playing Music',
    tone: 'text-emerald-200 border-emerald-400/40 bg-emerald-500/15',
    dot: 'bg-emerald-400',
  },
  speaking: {
    label: 'Speaking',
    tone: 'text-violet-200 border-violet-400/50 bg-violet-500/20',
    dot: 'bg-violet-400 animate-pulse',
  },
  completed: {
    label: 'Completed',
    tone: 'text-emerald-300 border-emerald-500/35 bg-emerald-500/10',
    dot: 'bg-emerald-400',
  },
  needs_clarification: {
    label: 'Needs Clarification',
    tone: 'text-amber-200 border-amber-400/40 bg-amber-500/15',
    dot: 'bg-amber-400',
  },
  awaiting_confirmation: {
    label: 'Confirm Action',
    tone: 'text-amber-200 border-amber-400/50 bg-amber-500/20',
    dot: 'bg-amber-400 animate-pulse',
  },
  error: {
    label: 'Error / Recovery',
    tone: 'text-rose-200 border-rose-500/45 bg-rose-500/15',
    dot: 'bg-rose-400',
  },
};

const QUICK_VOICE_PROMPTS = [
  'Play something relaxing for me tonight',
  'I’m in a good mood — play something upbeat',
  'Create a playlist for a summer party',
  'Find independent artists who make R&B',
  'Play music from the 90s',
  'Build a 25-song playlist: smooth R&B, classic soul, and jazz — relaxing but not sleepy',
  'Play something similar to what I listened to recently',
];

const VOICE_OPTIONS: Array<{ id: CopilotVoiceId; label: string }> = [
  { id: 'nova', label: 'Nova (Warm Companion)' },
  { id: 'cedar', label: 'Cedar (Deep Smooth)' },
  { id: 'shimmer', label: 'Shimmer (Bright Modern)' },
  { id: 'alloy', label: 'Alloy (Balanced Crisp)' },
  { id: 'onyx', label: 'Onyx (Studio Baritone)' },
  { id: 'echo', label: 'Echo (Smooth Tenor)' },
  { id: 'ash', label: 'Ash (Calm Focused)' },
  { id: 'ballad', label: 'Ballad (Expressive)' },
  { id: 'verse', label: 'Verse (Dynamic)' },
];

interface VoiceCopilotConsoleProps {
  mode?: 'drawer' | 'page';
  onCloseDrawer?: () => void;
}

const MessageTracePanel: React.FC<{ message: CopilotConversationMessage }> = ({ message }) => {
  const [expanded, setExpanded] = useState(false);
  const toolCount = message.toolCalls?.length || 0;
  const stepCount = message.plan?.length || 0;

  if (toolCount === 0 && stepCount === 0) return null;

  return (
    <div className="mt-2.5 rounded-xl border border-white/[0.08] bg-black/35 overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full px-3 py-1.5 flex items-center justify-between text-[11px] text-neutral-300 hover:text-white transition-colors cursor-pointer"
      >
        <span className="flex items-center gap-1.5 font-medium">
          <CheckCircle2 className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
          <span>
            {message.verificationSummary || `${toolCount} verified action(s)`}
          </span>
          {typeof message.latencyMs === 'number' && (
            <span className="text-neutral-500 font-mono">· {(message.latencyMs / 1000).toFixed(1)}s</span>
          )}
        </span>
        {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
      </button>

      {expanded && (
        <div className="px-3 pb-2.5 pt-1 border-t border-white/[0.06] space-y-1.5 text-[11px]">
          {message.agentsUsed && message.agentsUsed.length > 0 && (
            <div className="flex flex-wrap gap-1 pb-1">
              {message.agentsUsed.map((ag) => (
                <span
                  key={ag}
                  className="px-2 py-0.5 rounded-full bg-violet-500/20 border border-violet-400/30 text-violet-200 font-mono text-[10px]"
                >
                  {ag.replace(/_/g, ' ')}
                </span>
              ))}
            </div>
          )}
          {(message.toolCalls || []).map((tc) => (
            <div
              key={tc.id}
              className="flex items-start justify-between gap-2 text-neutral-300 bg-white/[0.03] rounded-lg px-2 py-1"
            >
              <div className="min-w-0">
                <span className="font-mono text-cyan-300">{tc.toolName}()</span>
                <p className="text-neutral-400 leading-snug">{tc.summary}</p>
              </div>
              <span
                className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                  tc.status === 'verified' || tc.status === 'recovered'
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : tc.status === 'awaiting_confirmation'
                      ? 'bg-amber-500/20 text-amber-300'
                      : 'bg-rose-500/20 text-rose-300'
                }`}
              >
                {tc.status}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const VoiceCopilotConsole: React.FC<VoiceCopilotConsoleProps> = ({
  mode = 'drawer',
  onCloseDrawer,
}) => {
  const copilot = useVoiceCopilot();
  const player = usePlayer();

  const [textInput, setTextInput] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const feedEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [copilot.messages.length, copilot.interactionState]);

  const stateMeta = STATE_LABELS[copilot.interactionState] || STATE_LABELS.ready;

  const handleSubmitText = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = textInput.trim();
    if (!val || copilot.isBusy) return;
    setTextInput('');
    await copilot.sendCommand(val, 'text');
  };

  const handleMicToggle = () => {
    if (copilot.isRecording) {
      copilot.stopListening();
    } else if (copilot.isSpeaking) {
      // Immediate barge-in interruption: stop TTS and begin listening right away
      void copilot.startListening();
    } else if (copilot.isBusy) {
      copilot.cancelActiveInteraction();
    } else {
      void copilot.startListening();
    }
  };

  return (
    <div
      className={`flex flex-col h-full bg-gradient-to-b from-[#0b0918] via-[#070611] to-[#050509] text-white ${
        mode === 'page'
          ? 'rounded-3xl border border-white/[0.09] shadow-[0_24px_90px_rgba(0,0,0,0.75)] overflow-hidden min-h-[76vh]'
          : ''
      }`}
    >
      {/* Top Studio Header */}
      <div className="px-4 sm:px-5 py-3.5 border-b border-white/[0.08] bg-[#0c0a1d]/90 backdrop-blur-xl flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="relative w-10 h-10 rounded-2xl bg-gradient-to-br from-cyan-400 via-violet-500 to-fuchsia-500 p-[1.5px] shrink-0 shadow-[0_0_24px_rgba(139,92,246,0.45)]">
            <div className="w-full h-full rounded-[14px] bg-[#080712] flex items-center justify-center">
              <Sparkles className="w-5 h-5 text-cyan-300" />
            </div>
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-sm sm:text-base font-black tracking-tight text-white truncate">
                ChanceTEK One AI Copilot
              </h2>
              <span className="hidden sm:inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-cyan-500/15 text-cyan-300 border border-cyan-400/30">
                Agentic Voice
              </span>
            </div>
            <p className="text-[11px] text-neutral-400 truncate">
              Discover · Play · Curate Playlists · Conversational Music Control
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() =>
              copilot.updateVoicePrefs({ autoSpeakResponses: !copilot.voicePrefs.autoSpeakResponses })
            }
            title={copilot.voicePrefs.autoSpeakResponses ? 'Mute Copilot Voice' : 'Enable Copilot Voice'}
            className={`p-2 rounded-xl border text-xs transition-all cursor-pointer ${
              copilot.voicePrefs.autoSpeakResponses
                ? 'bg-violet-500/20 border-violet-400/40 text-violet-200'
                : 'bg-white/[0.04] border-white/[0.08] text-neutral-400 hover:text-white'
            }`}
          >
            {copilot.voicePrefs.autoSpeakResponses ? (
              <Volume2 className="w-4 h-4" />
            ) : (
              <VolumeX className="w-4 h-4" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setShowSettings((prev) => !prev)}
            title="Voice & Privacy Settings"
            className={`p-2 rounded-xl border text-xs transition-all cursor-pointer ${
              showSettings
                ? 'bg-cyan-500/20 border-cyan-400/40 text-cyan-200'
                : 'bg-white/[0.04] border-white/[0.08] text-neutral-300 hover:text-white'
            }`}
          >
            <Settings2 className="w-4 h-4" />
          </button>

          {mode === 'drawer' && (
            <Link
              href="/copilot"
              onClick={onCloseDrawer}
              title="Open Full Voice Copilot Studio"
              className="p-2 rounded-xl border border-white/[0.08] bg-white/[0.04] text-neutral-300 hover:text-cyan-300 hover:border-cyan-400/40 transition-all"
            >
              <Maximize2 className="w-4 h-4" />
            </Link>
          )}

          {mode === 'drawer' && onCloseDrawer && (
            <button
              type="button"
              onClick={onCloseDrawer}
              title="Close Voice Copilot"
              className="p-2 rounded-xl border border-white/[0.08] bg-white/[0.04] text-neutral-300 hover:text-white transition-all cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Collapsible Voice & Privacy Preferences Panel */}
      {showSettings && (
        <div className="px-4 sm:px-5 py-3.5 border-b border-white/[0.08] bg-[#0f0c24]/95 space-y-3 text-xs shrink-0 animate-in fade-in duration-150">
          <div className="flex items-center justify-between">
            <span className="font-bold text-cyan-300 flex items-center gap-1.5">
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Voice, Speech & Privacy Controls
            </span>
            <button
              type="button"
              onClick={() => setShowSettings(false)}
              className="text-neutral-400 hover:text-white cursor-pointer"
            >
              Done
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-[11px] text-neutral-400 block">Copilot Voice (OpenAI TTS)</span>
              <select
                value={copilot.voicePrefs.voice}
                onChange={(e) =>
                  copilot.updateVoicePrefs({ voice: e.target.value as CopilotVoiceId })
                }
                className="w-full rounded-xl bg-black/50 border border-white/15 px-3 py-2 text-xs text-white focus:border-cyan-400 focus:outline-none"
              >
                {VOICE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[11px] text-neutral-400 flex justify-between">
                <span>Speaking Pace</span>
                <span className="font-mono text-cyan-300">{copilot.voicePrefs.speakingRate.toFixed(2)}x</span>
              </span>
              <input
                type="range"
                min="0.85"
                max="1.25"
                step="0.05"
                value={copilot.voicePrefs.speakingRate}
                onChange={(e) =>
                  copilot.updateVoicePrefs({ speakingRate: Number(e.target.value) })
                }
                className="w-full accent-cyan-400"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.07] cursor-pointer">
              <span className="text-neutral-200">Hands-Free Auto-Stop (VAD)</span>
              <input
                type="checkbox"
                checked={copilot.voicePrefs.handsFreeAutoStop}
                onChange={(e) =>
                  copilot.updateVoicePrefs({ handsFreeAutoStop: e.target.checked })
                }
                className="accent-cyan-400 w-4 h-4"
              />
            </label>

            <label className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.07] cursor-pointer">
              <span className="text-neutral-200">Smart Music Ducking</span>
              <input
                type="checkbox"
                checked={copilot.voicePrefs.duckMusicWhileActive}
                onChange={(e) =>
                  copilot.updateVoicePrefs({ duckMusicWhileActive: e.target.checked })
                }
                className="accent-cyan-400 w-4 h-4"
              />
            </label>

            <label className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.07] cursor-pointer sm:col-span-2">
              <div>
                <span className="text-neutral-200 block font-medium">Long-Term Taste Memory</span>
                <span className="text-[10px] text-neutral-400">
                  User-scoped preference learning. Turn off for session-only listening.
                </span>
              </div>
              <input
                type="checkbox"
                checked={copilot.voicePrefs.allowLongTermMemory}
                onChange={(e) =>
                  copilot.updateVoicePrefs({ allowLongTermMemory: e.target.checked })
                }
                className="accent-violet-400 w-4 h-4"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/[0.06]">
            <p className="text-[10px] text-neutral-400 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              Microphone audio is transcribed in memory and never stored.
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={copilot.clearConversation}
                className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-neutral-200 text-[11px] flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" /> Clear Chat
              </button>
              <button
                type="button"
                onClick={copilot.clearPersonalMemory}
                className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-200 text-[11px] cursor-pointer"
              >
                Reset Memory
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Voice Orb, Waveform & Live State Centerpiece */}
      <div className="px-4 sm:px-6 py-4 border-b border-white/[0.07] bg-gradient-to-b from-[#130f2b]/70 to-transparent shrink-0">
        <div className="flex flex-col items-center gap-3">
          {/* Status Pill */}
          <div className="flex items-center gap-2 flex-wrap justify-center">
            <span
              className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider border ${stateMeta.tone}`}
            >
              <span className={`w-2 h-2 rounded-full ${stateMeta.dot}`} />
              {stateMeta.label}
            </span>
            {(copilot.isRecording || copilot.isBusy || copilot.isSpeaking) && (
              <button
                type="button"
                onClick={copilot.cancelActiveInteraction}
                className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-white/[0.07] hover:bg-white/[0.14] text-neutral-200 border border-white/10 cursor-pointer"
              >
                Interrupt / Stop
              </button>
            )}
          </div>

          {/* Animated Microphone Orb + Live 24-Bar Waveform */}
          <div className="flex items-center justify-center gap-4 sm:gap-6 w-full">
            {/* Left 12 Waveform Bars */}
            <div className="flex items-center justify-end gap-1 h-12 flex-1 max-w-[140px]">
              {copilot.waveformBars.slice(0, 12).map((level, i) => (
                <div
                  key={`wl-${i}`}
                  className="w-1 rounded-full bg-gradient-to-t from-blue-500 via-cyan-400 to-violet-400 transition-all duration-75"
                  style={{
                    height: `${Math.max(6, Math.round(level * 46))}px`,
                    opacity: copilot.isRecording || copilot.isSpeaking ? 0.95 : 0.35,
                  }}
                />
              ))}
            </div>

            {/* Central Glowing Microphone Orb */}
            <button
              type="button"
              onClick={handleMicToggle}
              aria-label={copilot.isRecording ? 'Stop listening' : 'Start speaking to AI Copilot'}
              className={`relative w-16 h-16 sm:w-20 sm:h-20 rounded-full flex items-center justify-center transition-all duration-300 cursor-pointer focus:outline-none focus:ring-2 focus:ring-cyan-400/60 ${
                copilot.isRecording
                  ? 'bg-gradient-to-tr from-fuchsia-600 via-violet-600 to-cyan-400 scale-105 shadow-[0_0_45px_rgba(232,121,249,0.7)]'
                  : copilot.isBusy
                    ? 'bg-gradient-to-tr from-blue-600 via-violet-600 to-cyan-500 shadow-[0_0_36px_rgba(56,189,248,0.55)]'
                    : copilot.isSpeaking
                      ? 'bg-gradient-to-tr from-violet-600 via-fuchsia-500 to-cyan-400 shadow-[0_0_40px_rgba(139,92,246,0.65)]'
                      : 'bg-gradient-to-tr from-blue-600 via-violet-600 to-fuchsia-500 hover:scale-105 shadow-[0_0_28px_rgba(139,92,246,0.45)]'
              }`}
            >
              {copilot.isRecording && (
                <span className="absolute -inset-2.5 rounded-full border-2 border-fuchsia-400/60 animate-ping pointer-events-none" />
              )}
              <span className="absolute -inset-1 rounded-full bg-gradient-to-tr from-cyan-400/25 via-violet-500/25 to-fuchsia-500/25 blur-md pointer-events-none" />
              <div className="relative z-10 flex items-center justify-center">
                {copilot.isBusy ? (
                  <Loader2 className="w-7 h-7 sm:w-8 sm:h-8 text-white animate-spin" />
                ) : copilot.isRecording ? (
                  <Square className="w-6 h-6 sm:w-7 sm:h-7 text-white fill-white" />
                ) : (
                  <Mic className="w-7 h-7 sm:w-8 sm:h-8 text-white" />
                )}
              </div>
            </button>

            {/* Right 12 Waveform Bars */}
            <div className="flex items-center justify-start gap-1 h-12 flex-1 max-w-[140px]">
              {copilot.waveformBars.slice(12, 24).map((level, i) => (
                <div
                  key={`wr-${i}`}
                  className="w-1 rounded-full bg-gradient-to-t from-violet-500 via-fuchsia-400 to-cyan-300 transition-all duration-75"
                  style={{
                    height: `${Math.max(6, Math.round(level * 46))}px`,
                    opacity: copilot.isRecording || copilot.isSpeaking ? 0.95 : 0.35,
                  }}
                />
              ))}
            </div>
          </div>

          <p className="text-xs text-neutral-300 text-center max-w-md leading-relaxed">
            {copilot.statusDetail}
          </p>

          {copilot.liveTranscript && (copilot.isBusy || copilot.interactionState === 'transcribing') && (
            <div className="w-full max-w-lg px-3.5 py-2 rounded-xl bg-white/[0.05] border border-cyan-400/25 text-xs text-cyan-100 text-center italic">
              “{copilot.liveTranscript}”
            </div>
          )}

          {copilot.errorMessage && (
            <div className="w-full max-w-lg px-3.5 py-2 rounded-xl bg-rose-500/15 border border-rose-500/35 text-xs text-rose-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-300" />
              <span>{copilot.errorMessage}</span>
            </div>
          )}
        </div>
      </div>

      {/* Compact Live Playback Control Strip (synced with real ChanceTEK One PlayerContext) */}
      {player.currentTrack && (
        <div className="px-4 py-2.5 border-b border-white/[0.07] bg-[#0a0817]/90 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <img
              src={player.currentTrack.coverUrl || '/images/genres/rnb-neo-soul.jpg'}
              alt={player.currentTrack.title}
              className="w-10 h-10 rounded-lg object-cover border border-white/15 shrink-0"
            />
            <div className="min-w-0">
              <p className="text-xs font-bold text-white truncate">{player.currentTrack.title}</p>
              <p className="text-[11px] text-cyan-300/90 truncate">
                {player.currentTrack.artistName}
                {player.queue.length > 0 ? ` · ${player.queue.length} queued` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={player.playPrev}
              className="p-1.5 rounded-lg hover:bg-white/10 text-neutral-300 hover:text-white cursor-pointer"
              title="Previous Track"
            >
              <SkipBack className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={player.togglePlay}
              className="p-2 rounded-full bg-gradient-to-r from-cyan-500 to-violet-500 text-white shadow cursor-pointer"
              title={player.isPlaying ? 'Pause' : 'Play'}
            >
              {player.isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={player.playNext}
              className="p-1.5 rounded-lg hover:bg-white/10 text-neutral-300 hover:text-white cursor-pointer"
              title="Skip Track"
            >
              <SkipForward className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={player.toggleShuffle}
              className={`p-1.5 rounded-lg hover:bg-white/10 cursor-pointer ${
                player.isShuffled ? 'text-cyan-400' : 'text-neutral-500'
              }`}
              title="Shuffle"
            >
              <Shuffle className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={player.toggleRepeat}
              className={`p-1.5 rounded-lg hover:bg-white/10 cursor-pointer ${
                player.repeatMode !== 'off' ? 'text-fuchsia-400' : 'text-neutral-500'
              }`}
              title={`Repeat: ${player.repeatMode}`}
            >
              <Repeat className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Conversation History & Action Results Feed */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4">
        {copilot.messages.length === 0 ? (
          <div className="space-y-4 py-2">
            <div className="rounded-2xl border border-white/[0.08] bg-gradient-to-br from-violet-950/35 via-[#0d0a1f]/80 to-cyan-950/25 p-4 space-y-2">
              <p className="text-xs font-bold uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
                <Radio className="w-3.5 h-3.5" />
                Action-Taking Autonomous Music Copilot
              </p>
              <p className="text-sm text-neutral-200 leading-relaxed">
                Speak naturally to play songs, match your mood, discover independent artists, build custom multi-section playlists, or control playback hands-free.
              </p>
            </div>

            <div className="space-y-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">
                Try Saying or Tapping:
              </p>
              <div className="flex flex-wrap gap-2">
                {QUICK_VOICE_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void copilot.sendCommand(prompt, 'text')}
                    className="text-left text-xs px-3 py-2 rounded-xl bg-white/[0.05] hover:bg-violet-500/20 border border-white/[0.09] hover:border-cyan-400/45 text-neutral-200 hover:text-white transition-all cursor-pointer"
                  >
                    “{prompt}”
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          copilot.messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[92%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                  msg.role === 'user'
                    ? 'bg-gradient-to-r from-violet-600/85 to-blue-600/85 text-white border border-white/15 rounded-br-sm'
                    : 'bg-[#120f24]/95 text-neutral-100 border border-white/[0.09] rounded-bl-sm w-full'
                }`}
              >
                {msg.role === 'user' && msg.inputMode === 'voice' && (
                  <span className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wider text-cyan-200 mb-1 font-bold">
                    <Mic className="w-3 h-3" /> Voice
                  </span>
                )}
                <p className="whitespace-pre-wrap">{msg.content}</p>

                {/* Generated Playlist Showcase Card */}
                {msg.playlistResult?.playlist && (
                  <div className="mt-3 rounded-xl border border-fuchsia-400/35 bg-gradient-to-br from-fuchsia-950/40 via-[#120d26] to-cyan-950/35 p-3.5 space-y-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <img
                          src={msg.playlistResult.playlist.coverUrl || '/images/genres/rnb-neo-soul.jpg'}
                          alt={msg.playlistResult.playlist.name}
                          className="w-12 h-12 rounded-xl object-cover border border-white/15 shrink-0"
                        />
                        <div className="min-w-0">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-fuchsia-300 flex items-center gap-1">
                            <ListMusic className="w-3 h-3" />
                            {msg.playlistResult.savedToAccount ? 'Saved to Your Account' : 'Generated Playlist'}
                          </p>
                          <p className="text-sm font-black text-white truncate">
                            {msg.playlistResult.playlist.name}
                          </p>
                          <p className="text-[11px] text-neutral-300">
                            {msg.playlistResult.playlist.itemCount} tracks · ~
                            {Math.max(1, Math.round(msg.playlistResult.actualDurationSeconds / 60))} min
                          </p>
                        </div>
                      </div>
                    </div>

                    {msg.playlistResult.sections && msg.playlistResult.sections.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {msg.playlistResult.sections.map((sec, idx) => (
                          <span
                            key={`${sec.label}-${idx}`}
                            className="px-2 py-0.5 rounded-full bg-white/[0.06] border border-white/10 text-[10px] text-cyan-200"
                          >
                            {sec.label} ({sec.trackCount})
                          </span>
                        ))}
                      </div>
                    )}

                    {msg.playlistResult.catalogLimitationNote && (
                      <p className="text-[11px] text-amber-200/90 bg-amber-500/10 border border-amber-400/25 rounded-lg px-2.5 py-1.5">
                        {msg.playlistResult.catalogLimitationNote}
                      </p>
                    )}

                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => copilot.playPlaylistFromCopilot(msg.playlistResult!.playlist)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-gradient-to-r from-cyan-500 to-violet-500 hover:opacity-95 text-white text-xs font-bold cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" /> Play Playlist
                      </button>
                      <Link
                        href={`/playlists/${msg.playlistResult.playlist.id}`}
                        onClick={onCloseDrawer}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/[0.07] hover:bg-white/[0.14] text-neutral-200 text-xs font-semibold border border-white/10"
                      >
                        Open Playlist <ExternalLink className="w-3 h-3" />
                      </Link>
                    </div>
                  </div>
                )}

                {/* Playable Matched Tracks */}
                {msg.tracks && msg.tracks.length > 0 && !msg.playlistResult && (
                  <div className="mt-3 space-y-1.5">
                    {msg.tracks.slice(0, 6).map((tr) => (
                      <div
                        key={tr.id}
                        className="flex items-center justify-between gap-2.5 p-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.06] transition-all"
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <img
                            src={tr.coverUrl || '/images/genres/rnb-neo-soul.jpg'}
                            alt={tr.title}
                            className="w-9 h-9 rounded-lg object-cover shrink-0 border border-white/10"
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-white truncate">{tr.title}</p>
                            <p className="text-[11px] text-neutral-400 truncate">
                              {tr.artistName}
                              {tr.genre ? ` · ${tr.genre}` : ''}
                              {tr.releaseYear ? ` · ${tr.releaseYear}` : ''}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => copilot.playTrackFromCopilot(tr, msg.tracks)}
                          className="p-2 rounded-full bg-cyan-500/20 hover:bg-cyan-500 text-cyan-200 hover:text-white border border-cyan-400/35 transition-all cursor-pointer shrink-0"
                          title={`Play ${tr.title}`}
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {/* Discovered Independent / Catalog Artists */}
                {msg.artists && msg.artists.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {msg.artists.slice(0, 6).map((art) => (
                      <button
                        key={art.id}
                        type="button"
                        onClick={() => void copilot.sendCommand(`Play music by ${art.name}`, 'text')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-violet-500/15 hover:bg-violet-500/30 border border-violet-400/30 text-xs text-violet-100 transition-all cursor-pointer"
                      >
                        <UserCheck className="w-3.5 h-3.5 text-cyan-300" />
                        <span className="font-semibold">{art.name}</span>
                        {art.isIndependent && (
                          <span className="text-[10px] px-1.5 py-0.2 rounded bg-cyan-500/25 text-cyan-200 font-bold">
                            Indie
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}

                {/* Discovered Albums */}
                {msg.albums && msg.albums.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {msg.albums.slice(0, 4).map((alb) => (
                      <button
                        key={alb.id}
                        type="button"
                        onClick={() => void copilot.sendCommand(`Play album ${alb.title}`, 'text')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-xs text-neutral-100 cursor-pointer"
                      >
                        <Disc3 className="w-3.5 h-3.5 text-fuchsia-300" />
                        <span>
                          {alb.title} · {alb.artistName}
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                {/* Collapsible Agent Verification Trace */}
                {msg.role === 'assistant' && <MessageTracePanel message={msg} />}
              </div>
            </div>
          ))
        )}

        {/* Destructive Action Confirmation Prompt */}
        {copilot.pendingConfirmation && (
          <div className="rounded-2xl border border-amber-400/50 bg-amber-500/10 p-4 space-y-3 animate-in fade-in">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-amber-300 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-xs font-black uppercase tracking-wider text-amber-200">
                  Confirm Consequential Action
                </p>
                <p className="text-sm font-semibold text-white">
                  {copilot.pendingConfirmation.actionSummary}
                </p>
                <p className="text-xs text-neutral-300">{copilot.pendingConfirmation.warning}</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void copilot.resolvePendingConfirmation(true)}
                className="px-4 py-2 rounded-full bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer"
              >
                Yes, Delete Playlist
              </button>
              <button
                type="button"
                onClick={() => void copilot.resolvePendingConfirmation(false)}
                className="px-4 py-2 rounded-full bg-white/10 hover:bg-white/20 text-white text-xs font-semibold cursor-pointer"
              >
                Cancel & Keep
              </button>
            </div>
          </div>
        )}

        <div ref={feedEndRef} />
      </div>

      {/* Bottom Conversational Input Bar */}
      <form
        onSubmit={handleSubmitText}
        className="px-3.5 sm:px-4 py-3 border-t border-white/[0.08] bg-[#0a0817]/95 flex items-center gap-2 shrink-0"
      >
        <input
          type="text"
          value={textInput}
          onChange={(e) => setTextInput(e.target.value)}
          placeholder="Speak above or type any music request..."
          disabled={copilot.isBusy}
          className="flex-1 min-w-0 px-4 py-2.5 rounded-full bg-white/[0.06] border border-white/[0.12] focus:border-cyan-400/60 focus:outline-none text-sm text-white placeholder-neutral-400"
        />
        <button
          type="submit"
          disabled={!textInput.trim() || copilot.isBusy}
          className="p-2.5 rounded-full bg-gradient-to-r from-cyan-500 via-violet-500 to-fuchsia-500 disabled:opacity-40 text-white shadow cursor-pointer"
          title="Send request"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </div>
  );
};

