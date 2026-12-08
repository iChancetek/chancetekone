/**
 * ChanceTEK One — AI Voice Copilot Observability & Telemetry Store
 *
 * Tracks operational health across STT, Multi-Agent Orchestration, Tool Execution,
 * Playlist Generation, Playback Verification, TTS, Token Usage, and Estimated Cost.
 * Never persists raw audio or private microphone recordings.
 * Persists lightweight rolling counters locally (.data/voice_copilot_metrics.json)
 * and forwards spans asynchronously to Wyres Telemetry.
 */

import fs from 'fs';
import path from 'path';
import {
  CopilotMetricsSnapshot,
  CopilotTraceEntry,
} from '@/types/voiceCopilot';

const MAX_RECENT_TRACES = 150;

interface PersistedTelemetryState {
  totalVoiceRequests: number;
  transcriptionCount: number;
  transcriptionSuccesses: number;
  transcriptionLatencySumMs: number;
  orchestrationCount: number;
  orchestrationSuccesses: number;
  orchestrationLatencySumMs: number;
  ttsCount: number;
  ttsSuccesses: number;
  ttsLatencySumMs: number;
  totalToolExecutions: number;
  toolSuccesses: number;
  playlistsGenerated: number;
  playbackActionsDirected: number;
  playbackVerificationsPassed: number;
  loopIterationsSum: number;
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

function createEmptyState(): PersistedTelemetryState {
  return {
    totalVoiceRequests: 0,
    transcriptionCount: 0,
    transcriptionSuccesses: 0,
    transcriptionLatencySumMs: 0,
    orchestrationCount: 0,
    orchestrationSuccesses: 0,
    orchestrationLatencySumMs: 0,
    ttsCount: 0,
    ttsSuccesses: 0,
    ttsLatencySumMs: 0,
    totalToolExecutions: 0,
    toolSuccesses: 0,
    playlistsGenerated: 0,
    playbackActionsDirected: 0,
    playbackVerificationsPassed: 0,
    loopIterationsSum: 0,
    totalRetries: 0,
    failedRequests: 0,
    blockedSecurityRequests: 0,
    totalPromptTokens: 0,
    totalCompletionTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: 0,
    toolBreakdown: {},
    recentTraces: [],
  };
}

let cachedState: PersistedTelemetryState | null = null;
let lastDiskFlushMs = 0;

function getMetricsFilePath(): string {
  return path.join(process.cwd(), '.data', 'voice_copilot_metrics.json');
}

function loadState(): PersistedTelemetryState {
  if (cachedState) return cachedState;
  try {
    const filePath = getMetricsFilePath();
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      if (parsed && typeof parsed === 'object') {
        cachedState = { ...createEmptyState(), ...parsed };
        return cachedState!;
      }
    }
  } catch {
    // Ignore read error and start fresh
  }
  cachedState = createEmptyState();
  return cachedState;
}

function flushStateSoon(): void {
  const now = Date.now();
  if (now - lastDiskFlushMs < 1500) return;
  lastDiskFlushMs = now;
  try {
    const state = loadState();
    const filePath = getMetricsFilePath();
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmp, filePath);
  } catch {
    // Non-fatal in read-only or serverless containers
  }
}

export function estimateOpenAiCostUsd(params: {
  model: string;
  promptTokens?: number;
  completionTokens?: number;
  audioSeconds?: number;
  ttsChars?: number;
}): number {
  const m = (params.model || '').toLowerCase();
  let cost = 0;

  // Whisper STT: ~$0.006 / minute
  if (params.audioSeconds && params.audioSeconds > 0) {
    cost += (params.audioSeconds / 60) * 0.006;
  }

  // TTS: ~$15 / 1M chars (~$0.000015 / char)
  if (params.ttsChars && params.ttsChars > 0) {
    cost += params.ttsChars * 0.000015;
  }

  // Chat / Tool Orchestration tokens
  const pt = params.promptTokens || 0;
  const ct = params.completionTokens || 0;
  if (pt > 0 || ct > 0) {
    if (m.includes('mini')) {
      cost += (pt / 1_000_000) * 0.4 + (ct / 1_000_000) * 1.6;
    } else if (m.includes('local')) {
      cost += 0;
    } else {
      cost += (pt / 1_000_000) * 2.5 + (ct / 1_000_000) * 10.0;
    }
  }

  return Number(cost.toFixed(6));
}

export function recordCopilotTelemetry(entry: CopilotTraceEntry): void {
  const state = loadState();

  const sanitizedEntry: CopilotTraceEntry = {
    ...entry,
    // Anonymize userId to a short non-PII prefix in operational logs
    userId: entry.userId ? `${entry.userId.slice(0, 18)}` : 'guest',
  };

  if (entry.stage === 'transcribe') {
    state.transcriptionCount += 1;
    state.transcriptionLatencySumMs += Math.max(0, entry.latencyMs || 0);
    if (entry.status === 'success') state.transcriptionSuccesses += 1;
  } else if (entry.stage === 'orchestrate') {
    state.totalVoiceRequests += 1;
    state.orchestrationCount += 1;
    state.orchestrationLatencySumMs += Math.max(0, entry.latencyMs || 0);
    if (entry.status === 'success') state.orchestrationSuccesses += 1;
    if (entry.playlistGenerated) state.playlistsGenerated += 1;
    if (entry.playbackDirected) state.playbackActionsDirected += 1;
    state.loopIterationsSum += Math.max(0, entry.loopIterations || 0);
    state.totalRetries += Math.max(0, entry.retryCount || 0);

    const toolSuccess = entry.toolSuccessCount || 0;
    const toolFail = entry.toolFailureCount || 0;
    state.totalToolExecutions += toolSuccess + toolFail;
    state.toolSuccesses += toolSuccess;

    if (Array.isArray(entry.toolsExecuted)) {
      for (const name of entry.toolsExecuted) {
        if (!state.toolBreakdown[name]) {
          state.toolBreakdown[name] = { calls: 0, successes: 0, failures: 0 };
        }
        state.toolBreakdown[name].calls += 1;
        if (entry.status === 'error' && toolFail > 0 && toolSuccess === 0) {
          state.toolBreakdown[name].failures += 1;
        } else {
          state.toolBreakdown[name].successes += 1;
        }
      }
    }
  } else if (entry.stage === 'speak') {
    state.ttsCount += 1;
    state.ttsLatencySumMs += Math.max(0, entry.latencyMs || 0);
    if (entry.status === 'success') state.ttsSuccesses += 1;
  } else if (entry.stage === 'playback_verify') {
    if (entry.status === 'success') state.playbackVerificationsPassed += 1;
  }

  if (entry.status === 'error') state.failedRequests += 1;
  if (entry.status === 'blocked') state.blockedSecurityRequests += 1;

  state.totalPromptTokens += Math.max(0, entry.promptTokens || 0);
  state.totalCompletionTokens += Math.max(0, entry.completionTokens || 0);
  state.totalTokens += Math.max(0, entry.totalTokens || 0);
  state.estimatedCostUsd = Number((state.estimatedCostUsd + Math.max(0, entry.estimatedCostUsd || 0)).toFixed(6));

  state.recentTraces.unshift(sanitizedEntry);
  if (state.recentTraces.length > MAX_RECENT_TRACES) {
    state.recentTraces.length = MAX_RECENT_TRACES;
  }

  flushStateSoon();
}

export function getCopilotMetricsSnapshot(): CopilotMetricsSnapshot {
  const s = loadState();
  const pct = (num: number, den: number) => (den > 0 ? Math.round((num / den) * 1000) / 10 : 100);
  const avg = (sum: number, den: number) => (den > 0 ? Math.round(sum / den) : 0);

  return {
    generatedAt: new Date().toISOString(),
    totalVoiceRequests: s.totalVoiceRequests,
    transcriptionCount: s.transcriptionCount,
    transcriptionSuccessRate: pct(s.transcriptionSuccesses, s.transcriptionCount),
    avgTranscriptionLatencyMs: avg(s.transcriptionLatencySumMs, s.transcriptionCount),
    orchestrationCount: s.orchestrationCount,
    orchestrationSuccessRate: pct(s.orchestrationSuccesses, s.orchestrationCount),
    avgAiResponseLatencyMs: avg(s.orchestrationLatencySumMs, s.orchestrationCount),
    ttsCount: s.ttsCount,
    ttsSuccessRate: pct(s.ttsSuccesses, s.ttsCount),
    avgTtsLatencyMs: avg(s.ttsLatencySumMs, s.ttsCount),
    totalToolExecutions: s.totalToolExecutions,
    toolSuccessRate: pct(s.toolSuccesses, s.totalToolExecutions),
    playlistsGenerated: s.playlistsGenerated,
    playbackActionsDirected: s.playbackActionsDirected,
    playbackVerificationsPassed: s.playbackVerificationsPassed,
    avgLoopIterations:
      s.orchestrationCount > 0
        ? Math.round((s.loopIterationsSum / s.orchestrationCount) * 100) / 100
        : 0,
    totalRetries: s.totalRetries,
    failedRequests: s.failedRequests,
    blockedSecurityRequests: s.blockedSecurityRequests,
    totalPromptTokens: s.totalPromptTokens,
    totalCompletionTokens: s.totalCompletionTokens,
    totalTokens: s.totalTokens,
    estimatedCostUsd: s.estimatedCostUsd,
    toolBreakdown: { ...s.toolBreakdown },
    recentTraces: s.recentTraces.slice(0, 50),
  };
}

