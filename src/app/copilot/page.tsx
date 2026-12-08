'use client';

/**
 * ChanceTEK One — Dedicated Full-Studio AI Voice Copilot Experience (/copilot)
 */

import React from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, Sparkles, Radio, ListMusic, Mic, ShieldCheck } from 'lucide-react';
import { VoiceCopilotConsole } from '@/components/voice-copilot/VoiceCopilotConsole';

export default function VoiceCopilotPage() {
  const router = useRouter();

  return (
    <div className="space-y-5 pb-10">
      {/* Contextual Header with Back Arrow */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => {
              if (typeof window !== 'undefined' && window.history.length > 1) {
                router.back();
              } else {
                router.push('/music');
              }
            }}
            className="p-2 rounded-full bg-white/[0.06] hover:bg-white/[0.14] text-brand-gold border border-white/10 transition-all cursor-pointer"
            title="Go Back"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-cyan-400" />
              <span className="text-[11px] font-bold uppercase tracking-[0.2em] text-cyan-300">
                ChanceTEK One · Conversational Streaming
              </span>
            </div>
            <h1 className="text-xl sm:text-2xl font-black tracking-tight text-white">
              AI Voice Copilot Studio
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Link
            href="/playlists"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-xs font-semibold text-neutral-200"
          >
            <ListMusic className="w-3.5 h-3.5 text-fuchsia-300" />
            My Playlists
          </Link>
          <Link
            href="/radio"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-xs font-semibold text-neutral-200"
          >
            <Radio className="w-3.5 h-3.5 text-brand-gold" />
            AI Radio
          </Link>
        </div>
      </div>

      {/* Main Studio Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-8">
          <VoiceCopilotConsole mode="page" />
        </div>

        {/* Side Capability & Privacy Architecture Card */}
        <div className="lg:col-span-4 space-y-4">
          <div className="rounded-3xl border border-white/[0.09] bg-[#0c0a1c]/85 p-5 space-y-3">
            <h2 className="text-sm font-black uppercase tracking-wider text-cyan-300 flex items-center gap-2">
              <Mic className="w-4 h-4" />
              Autonomous Capabilities
            </h2>
            <ul className="space-y-2.5 text-xs text-neutral-300 leading-relaxed">
              <li className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.06]">
                <span className="font-bold text-white block">Conversational Discovery</span>
                Ask by mood, era, BPM, description, or independent artists — searched live across ChanceTEK One.
              </li>
              <li className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.06]">
                <span className="font-bold text-white block">Intelligent Playlist Engine</span>
                Build 25–40 song journeys, multi-genre blends, or duration-targeted sets and save directly to your account.
              </li>
              <li className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.06]">
                <span className="font-bold text-white block">Real Hands-Free Playback</span>
                Play, pause, skip, queue, shuffle, repeat, adjust volume, or say “more like this” mid-session.
              </li>
              <li className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.06]">
                <span className="font-bold text-white block">Multi-Turn Context & Verification</span>
                Every action is verified against real catalog and playlist state before the Copilot responds.
              </li>
            </ul>
          </div>

          <div className="rounded-3xl border border-emerald-500/25 bg-emerald-950/15 p-5 space-y-2">
            <h3 className="text-xs font-black uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4" />
              Privacy & Data Sovereignty
            </h3>
            <p className="text-xs text-neutral-300 leading-relaxed">
              Voice recordings are streamed securely for real-time OpenAI Whisper transcription and are never stored on disk. Long-term preference memory is strictly scoped to your account and can be toggled or cleared anytime.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

