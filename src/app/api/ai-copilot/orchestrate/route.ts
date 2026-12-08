/**
 * ChanceTEK One — AI Voice Copilot Orchestrator API Endpoint
 * POST /api/ai-copilot/orchestrate
 *
 * Authenticates the listener, enforces sliding-window rate limits,
 * runs the bounded 9-stage Multi-Agent Orchestrator Loop, and returns
 * verified results + validated client playback/playlist directives.
 */

import { NextRequest, NextResponse } from 'next/server';
import { CopilotOrchestrateRequest } from '@/types/voiceCopilot';
import { checkCopilotRateLimit, resolveCopilotActor } from '@/lib/voiceCopilot/security';
import { runVoiceCopilotOrchestrator } from '@/lib/voiceCopilot/orchestrator';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store, no-cache, must-revalidate' };

export async function POST(req: NextRequest) {
  try {
    const actor = await resolveCopilotActor(req);

    // Sliding-window rate limit: 45 orchestrator requests per actor per 5 minutes
    const limit = checkCopilotRateLimit(`orch:${actor.userId}`, 45, 5 * 60 * 1000);
    if (!limit.allowed) {
      return NextResponse.json(
        {
          ok: false,
          error: `You're sending requests quickly! Please wait ${limit.retryAfterSeconds}s and try again.`,
        },
        { status: 429, headers: NO_STORE }
      );
    }

    const body = (await req.json().catch(() => null)) as CopilotOrchestrateRequest | null;
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { ok: false, error: 'Invalid JSON request payload.' },
        { status: 400, headers: NO_STORE }
      );
    }

    const result = await runVoiceCopilotOrchestrator({
      request: body,
      actor,
    });

    return NextResponse.json(result, {
      status: result.ok ? 200 : result.error?.includes('BLOCKED') || result.error?.includes('ATTEMPT') ? 403 : 200,
      headers: {
        ...NO_STORE,
        'X-Copilot-Trace-Id': result.traceId,
      },
    });
  } catch (err: any) {
    console.error('[/api/ai-copilot/orchestrate] Unexpected error:', err?.message || err);
    return NextResponse.json(
      {
        ok: false,
        state: 'error',
        reply: 'I ran into a temporary hiccup while orchestrating your request. Please try again.',
        spokenReply: 'I ran into a temporary hiccup. Please try that request again.',
        error: err?.message || 'Orchestration failed',
      },
      { status: 500, headers: NO_STORE }
    );
  }
}

