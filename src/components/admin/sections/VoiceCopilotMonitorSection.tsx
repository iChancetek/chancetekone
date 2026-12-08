'use client';

/**
 * ChanceTEK One — Admin AI Voice Copilot Observability & Performance Monitor
 *
 * Displays live operational metrics from GET /api/ai-copilot/metrics:
 * - Voice requests, transcription success rate & latency
 * - AI orchestrator response latency & average reasoning loop iterations
 * - Tool execution success rate & per-tool breakdown
 * - Playlist generations, playback verifications, retries, security blocks
 * - Token consumption & estimated OpenAI operational cost
 * - Sanitized recent trace stream (zero raw audio or private PII)
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  Mic,
  Activity,
  Cpu,
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  RefreshCw,
  ListMusic,
  PlayCircle,
  DollarSign,
  Clock,
  Layers,
} from 'lucide-react';
import { auth } from '@/lib/firebase/client';
import { useAuth } from '@/lib/auth/AuthContext';
import { CopilotMetricsSnapshot } from '@/types/voiceCopilot';

export const VoiceCopilotMonitorSection: React.FC = () => {
  const { profile, user } = useAuth();
  const [metrics, setMetrics] = useState<CopilotMetricsSnapshot | null>(null);
  const [wyresEnabled, setWyresEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadMetrics = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const headers: Record<string, string> = {};
      const email = profile?.email || user?.email;
      if (email) headers['x-admin-email'] = email;
      try {
        const token = await auth?.currentUser?.getIdToken();
        if (token) headers['Authorization'] = `Bearer ${token}`;
      } catch {}

      const res = await fetch('/api/ai-copilot/metrics', { headers, cache: 'no-store' });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Failed to load Voice Copilot telemetry');
      }
      setMetrics(data.metrics);
      setWyresEnabled(Boolean(data.wyres?.enabled));
    } catch (err: any) {
      setError(err?.message || 'Unable to fetch metrics');
    } finally {
      setLoading(false);
    }
  }, [profile, user]);

  useEffect(() => {
    void loadMetrics();
  }, [loadMetrics]);

  const toolEntries = Object.entries(metrics?.toolBreakdown || {}).sort(
    (a, b) => b[1].calls - a[1].calls
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Mic className="w-4 h-4 text-cyan-400" />
            <span className="text-xs font-bold uppercase tracking-widest text-cyan-300">
              AI Voice Copilot Observability
            </span>
          </div>
          <h2 className="text-xl font-black text-white mt-0.5">
            Voice Intelligence & Autonomous Agent Telemetry
          </h2>
          <p className="text-xs text-neutral-400">
            Real-time STT, bounded agentic loop performance, verified music tool execution, token cost, and security audit trail.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`px-3 py-1.5 rounded-full text-xs font-bold border ${
              wyresEnabled
                ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300'
                : 'bg-white/[0.05] border-white/10 text-neutral-400'
            }`}
          >
            Wyres Tracing: {wyresEnabled ? 'LIVE' : 'LOCAL ONLY'}
          </span>
          <button
            type="button"
            onClick={() => void loadMetrics()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/40 text-cyan-200 text-xs font-bold cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-2xl bg-rose-500/15 border border-rose-500/35 text-sm text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {metrics && (
        <>
          {/* Primary KPI Deck */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="rounded-2xl p-4 bg-[#0d0b1d] border border-white/[0.08] space-y-1">
              <p className="text-[11px] uppercase tracking-wider text-neutral-400 flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5 text-cyan-400" /> Voice Requests
              </p>
              <p className="text-2xl font-black text-white">{metrics.totalVoiceRequests}</p>
              <p className="text-[11px] text-emerald-300">
                {metrics.orchestrationSuccessRate}% orchestration success
              </p>
            </div>

            <div className="rounded-2xl p-4 bg-[#0d0b1d] border border-white/[0.08] space-y-1">
              <p className="text-[11px] uppercase tracking-wider text-neutral-400 flex items-center gap-1.5">
                <Mic className="w-3.5 h-3.5 text-fuchsia-400" /> Whisper STT
              </p>
              <p className="text-2xl font-black text-white">{metrics.transcriptionSuccessRate}%</p>
              <p className="text-[11px] text-neutral-400">
                {metrics.transcriptionCount} calls · avg {metrics.avgTranscriptionLatencyMs}ms
              </p>
            </div>

            <div className="rounded-2xl p-4 bg-[#0d0b1d] border border-white/[0.08] space-y-1">
              <p className="text-[11px] uppercase tracking-wider text-neutral-400 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-violet-400" /> AI Response Latency
              </p>
              <p className="text-2xl font-black text-white">{metrics.avgAiResponseLatencyMs}ms</p>
              <p className="text-[11px] text-neutral-400">
                TTS avg {metrics.avgTtsLatencyMs}ms ({metrics.ttsCount} spoken)
              </p>
            </div>

            <div className="rounded-2xl p-4 bg-[#0d0b1d] border border-white/[0.08] space-y-1">
              <p className="text-[11px] uppercase tracking-wider text-neutral-400 flex items-center gap-1.5">
                <DollarSign className="w-3.5 h-3.5 text-amber-400" /> Est. OpenAI Cost
              </p>
              <p className="text-2xl font-black text-white">
                ${metrics.estimatedCostUsd.toFixed(4)}
              </p>
              <p className="text-[11px] text-neutral-400">
                {metrics.totalTokens.toLocaleString()} tokens used
              </p>
            </div>
          </div>

          {/* Secondary Operational Health Row */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div className="rounded-xl p-3 bg-white/[0.03] border border-white/[0.07]">
              <p className="text-[10px] uppercase text-neutral-400 flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3 text-emerald-400" /> Tool Success
              </p>
              <p className="text-lg font-black text-white mt-0.5">
                {metrics.toolSuccessRate}% ({metrics.totalToolExecutions})
              </p>
            </div>
            <div className="rounded-xl p-3 bg-white/[0.03] border border-white/[0.07]">
              <p className="text-[10px] uppercase text-neutral-400 flex items-center gap-1">
                <ListMusic className="w-3 h-3 text-fuchsia-400" /> Playlists Built
              </p>
              <p className="text-lg font-black text-white mt-0.5">{metrics.playlistsGenerated}</p>
            </div>
            <div className="rounded-xl p-3 bg-white/[0.03] border border-white/[0.07]">
              <p className="text-[10px] uppercase text-neutral-400 flex items-center gap-1">
                <PlayCircle className="w-3 h-3 text-cyan-400" /> Verified Playbacks
              </p>
              <p className="text-lg font-black text-white mt-0.5">
                {metrics.playbackVerificationsPassed} / {metrics.playbackActionsDirected}
              </p>
            </div>
            <div className="rounded-xl p-3 bg-white/[0.03] border border-white/[0.07]">
              <p className="text-[10px] uppercase text-neutral-400 flex items-center gap-1">
                <Layers className="w-3 h-3 text-violet-400" /> Avg Loop / Retries
              </p>
              <p className="text-lg font-black text-white mt-0.5">
                {metrics.avgLoopIterations} / {metrics.totalRetries}
              </p>
            </div>
            <div className="rounded-xl p-3 bg-white/[0.03] border border-white/[0.07]">
              <p className="text-[10px] uppercase text-neutral-400 flex items-center gap-1">
                <ShieldAlert className="w-3 h-3 text-amber-400" /> Security Blocks
              </p>
              <p className="text-lg font-black text-white mt-0.5">
                {metrics.blockedSecurityRequests}
              </p>
            </div>
          </div>

          {/* Tool Execution Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-5 rounded-2xl p-4 bg-[#0c0a1a] border border-white/[0.08] space-y-3">
              <h3 className="text-xs font-black uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5" /> Tool Execution Breakdown
              </h3>
              {toolEntries.length === 0 ? (
                <p className="text-xs text-neutral-500">No tool invocations recorded yet.</p>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                  {toolEntries.map(([name, stat]) => (
                    <div
                      key={name}
                      className="flex items-center justify-between text-xs px-3 py-2 rounded-xl bg-white/[0.03] border border-white/[0.05]"
                    >
                      <span className="font-mono text-cyan-200">{name}</span>
                      <span className="text-neutral-300 font-semibold">
                        {stat.calls} calls ·{' '}
                        <span className="text-emerald-300">{stat.successes} ok</span>
                        {stat.failures > 0 && (
                          <span className="text-rose-300"> · {stat.failures} err</span>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Sanitized Recent Trace Stream */}
            <div className="lg:col-span-7 rounded-2xl p-4 bg-[#0c0a1a] border border-white/[0.08] space-y-3">
              <h3 className="text-xs font-black uppercase tracking-wider text-violet-300">
                Recent Sanitized Voice Pipeline Traces (Zero Raw Audio)
              </h3>
              {metrics.recentTraces.length === 0 ? (
                <p className="text-xs text-neutral-500">
                  Start a conversation in AI Voice Copilot to populate live telemetry traces.
                </p>
              ) : (
                <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
                  {metrics.recentTraces.slice(0, 20).map((tr) => (
                    <div
                      key={tr.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white/[0.03] border border-white/[0.05] text-[11px]"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`px-1.5 py-0.5 rounded font-bold uppercase text-[10px] ${
                            tr.status === 'success'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : tr.status === 'blocked'
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'bg-rose-500/20 text-rose-300'
                          }`}
                        >
                          {tr.stage}
                        </span>
                        <span className="font-mono text-neutral-300 truncate max-w-[160px]">
                          {tr.model}
                        </span>
                        {tr.toolsExecuted && tr.toolsExecuted.length > 0 && (
                          <span className="text-cyan-300/90 truncate max-w-[180px]">
                            {tr.toolsExecuted.join(', ')}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-neutral-400 font-mono">
                        <span>{tr.latencyMs}ms</span>
                        <span>{new Date(tr.timestamp).toLocaleTimeString()}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};

