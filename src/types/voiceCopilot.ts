/**
 * ChanceTEK One — Intelligent AI Voice Copilot & Autonomous Music Agent
 * Shared TypeScript Contracts & Schemas
 */

import { Track, Album, Artist } from '@/types/media';
import { Playlist } from '@/types/playlist';

export type CopilotInteractionState =
  | 'ready'
  | 'listening'
  | 'transcribing'
  | 'understanding'
  | 'finding_music'
  | 'creating_playlist'
  | 'executing_action'
  | 'playing_music'
  | 'speaking'
  | 'completed'
  | 'needs_clarification'
  | 'awaiting_confirmation'
  | 'error';

export type CopilotAgentRole =
  | 'voice_orchestrator'
  | 'speech_intelligence'
  | 'music_discovery'
  | 'playlist_intelligence'
  | 'playback_control'
  | 'personalization';

export type CopilotVoiceId =
  | 'nova'
  | 'cedar'
  | 'alloy'
  | 'shimmer'
  | 'echo'
  | 'onyx'
  | 'fable'
  | 'ash'
  | 'ballad'
  | 'verse';

export interface CopilotVoicePreferences {
  voice: CopilotVoiceId;
  speakingRate: number; // 0.85 to 1.25
  autoSpeakResponses: boolean;
  handsFreeAutoStop: boolean; // Automatic speech endpoint detection (VAD)
  duckMusicWhileActive: boolean;
  allowLongTermMemory: boolean;
}

export const DEFAULT_COPILOT_VOICE_PREFS: CopilotVoicePreferences = {
  voice: 'nova',
  speakingRate: 1.0,
  autoSpeakResponses: true,
  handsFreeAutoStop: true,
  duckMusicWhileActive: true,
  allowLongTermMemory: true,
};

export interface CopilotExecutionStep {
  stepNumber: number;
  agent: CopilotAgentRole;
  action: string;
  status: 'planned' | 'running' | 'verified' | 'recovered' | 'failed' | 'awaiting_confirmation';
  detail?: string;
  latencyMs?: number;
}

export interface CopilotToolCallRecord {
  id: string;
  toolName: string;
  agent: CopilotAgentRole;
  args: Record<string, unknown>;
  status: 'verified' | 'recovered' | 'failed' | 'awaiting_confirmation';
  attempts: number;
  latencyMs: number;
  summary: string;
  error?: string;
}

export type CopilotPlaybackActionType =
  | 'play_song'
  | 'play_tracks_sequence'
  | 'play_album'
  | 'play_playlist'
  | 'pause_playback'
  | 'resume_playback'
  | 'skip_track'
  | 'previous_track'
  | 'add_to_queue'
  | 'remove_from_queue'
  | 'clear_queue'
  | 'repeat_track'
  | 'repeat_playlist'
  | 'repeat_off'
  | 'shuffle_playlist'
  | 'adjust_volume'
  | 'sync_playlist'
  | 'navigate';

export interface CopilotPlaybackDirective {
  id: string;
  type: CopilotPlaybackActionType;
  track?: Track;
  tracks?: Track[];
  playlist?: Playlist;
  playlistId?: string;
  albumTitle?: string;
  queueIndex?: number;
  trackId?: string;
  volume?: number; // 0..1
  shuffle?: boolean;
  repeatMode?: 'off' | 'all' | 'one';
  route?: string;
  description: string;
}

export interface CopilotPendingConfirmation {
  confirmationToken: string;
  toolName: string;
  actionSummary: string;
  warning: string;
  args: Record<string, unknown>;
  expiresAt: string;
}

export interface CopilotCatalogArtistSummary {
  id: string;
  name: string;
  genres: string[];
  isIndependent: boolean;
  verified: boolean;
  trackCount: number;
  bio?: string;
  avatarUrl?: string;
  label?: string;
}

export interface CopilotCatalogAlbumSummary {
  id: string;
  title: string;
  artistName: string;
  releaseYear?: number;
  genre?: string;
  coverUrl?: string;
  trackCount: number;
  trackIds: string[];
}

export interface CopilotPlaylistResult {
  playlist: Playlist;
  targetCount?: number;
  targetDurationMinutes?: number;
  actualDurationSeconds: number;
  sections?: Array<{ label: string; trackCount: number }>;
  catalogLimitationNote?: string;
  savedToAccount: boolean;
}

export interface CopilotConversationMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  spokenText?: string;
  timestamp: string;
  inputMode?: 'voice' | 'text';
  state?: CopilotInteractionState;
  agentsUsed?: CopilotAgentRole[];
  plan?: CopilotExecutionStep[];
  toolCalls?: CopilotToolCallRecord[];
  tracks?: Track[];
  artists?: CopilotCatalogArtistSummary[];
  albums?: CopilotCatalogAlbumSummary[];
  playlistResult?: CopilotPlaylistResult;
  pendingConfirmation?: CopilotPendingConfirmation;
  verificationSummary?: string;
  traceId?: string;
  latencyMs?: number;
}

export interface CopilotClientContext {
  sessionId: string;
  currentPage?: string;
  currentTrack?: {
    id: string;
    title: string;
    artistName: string;
    albumTitle?: string;
    genre?: string;
    bpm?: number;
    releaseYear?: number;
  } | null;
  isPlaying?: boolean;
  volume?: number;
  isShuffled?: boolean;
  repeatMode?: 'off' | 'all' | 'one';
  queue?: Array<{
    id: string;
    title: string;
    artistName: string;
    genre?: string;
    bpm?: number;
  }>;
  activePlaylistId?: string | null;
  activePlaylistName?: string | null;
  favorites?: Array<{
    id: string;
    category: string;
    title?: string;
    artistName?: string;
    genre?: string;
  }>;
  recentlyPlayed?: Array<{
    mediaId: string;
    title: string;
    artistName?: string;
    genre?: string;
    bpm?: number;
    playedAt: string;
  }>;
  savedPlaylists?: Array<{
    id: string;
    name: string;
    itemCount: number;
    ownerName?: string;
    visibility?: string;
    trackTitles?: string[];
  }>;
  followedArtists?: string[];
  shortTermNotes?: string[];
  longTermPreferences?: {
    allowLearning: boolean;
    favoriteGenres: string[];
    favoriteArtists: string[];
    vibeTags: string[];
    preferredBpmRange?: { min: number; max: number };
    explicitFacts: string[];
  };
}

export interface CopilotOrchestrateRequest {
  transcript: string;
  inputMode?: 'voice' | 'text';
  idempotencyKey?: string;
  confirmationToken?: string;
  confirmDestructive?: boolean;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  context: CopilotClientContext;
  voicePreferences?: Partial<CopilotVoicePreferences>;
}

export interface CopilotOrchestrateResponse {
  ok: boolean;
  traceId: string;
  state: CopilotInteractionState;
  reply: string;
  spokenReply: string;
  agentsUsed: CopilotAgentRole[];
  plan: CopilotExecutionStep[];
  toolCalls: CopilotToolCallRecord[];
  directives: CopilotPlaybackDirective[];
  tracks: Track[];
  artists: CopilotCatalogArtistSummary[];
  albums: CopilotCatalogAlbumSummary[];
  playlists: Playlist[];
  playlistResult?: CopilotPlaylistResult;
  pendingConfirmation?: CopilotPendingConfirmation;
  memoryUpdates?: {
    shortTermNote?: string;
    learnedGenres?: string[];
    learnedArtists?: string[];
    learnedVibes?: string[];
    explicitFact?: string;
  };
  verificationSummary: string;
  loopIterations: number;
  retryCount: number;
  executionMode: 'openai-agentic-loop' | 'resilient-local-orchestrator';
  modelUsed: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
  };
  latencyMs: number;
  error?: string;
}

export interface CopilotTraceEntry {
  id: string;
  traceId: string;
  timestamp: string;
  stage: 'transcribe' | 'orchestrate' | 'speak' | 'playback_verify';
  status: 'success' | 'error' | 'blocked';
  userId: string;
  latencyMs: number;
  model: string;
  agentsUsed?: CopilotAgentRole[];
  toolsExecuted?: string[];
  toolSuccessCount?: number;
  toolFailureCount?: number;
  playlistGenerated?: boolean;
  playbackDirected?: boolean;
  loopIterations?: number;
  retryCount?: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  estimatedCostUsd?: number;
  errorCode?: string;
}

export interface CopilotMetricsSnapshot {
  generatedAt: string;
  totalVoiceRequests: number;
  transcriptionCount: number;
  transcriptionSuccessRate: number;
  avgTranscriptionLatencyMs: number;
  orchestrationCount: number;
  orchestrationSuccessRate: number;
  avgAiResponseLatencyMs: number;
  ttsCount: number;
  ttsSuccessRate: number;
  avgTtsLatencyMs: number;
  totalToolExecutions: number;
  toolSuccessRate: number;
  playlistsGenerated: number;
  playbackActionsDirected: number;
  playbackVerificationsPassed: number;
  avgLoopIterations: number;
  totalRetries: number;
  failedRequests: number;
  blockedSecurityRequests: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  toolBreakdown: Record<string, { calls: number; successes: number; failures: number }>;
  recentTraces: CopilotTraceEntry[];
}

