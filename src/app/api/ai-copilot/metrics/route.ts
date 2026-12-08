/**
 * ChanceTEK One — AI Voice Copilot Observability & Verification Metrics API
 *
 * GET  /api/ai-copilot/metrics  (Admin-only) -> live Voice Copilot KPIs, tool breakdown, latency, cost & recent traces
 * POST /api/ai-copilot/metrics  (Client playback verification callback) -> confirms client-side playback directive succeeded
 */

import { NextRequest, NextResponse } from 'next/server';
import { verifyServerAdmin } from '@/lib/auth/serverAuth';
import { getWyresStatus } from '@/lib/telemetry/wyres';
import { resolveCopilotActor, sanitizeStringArg } from '@/lib/voiceCopilot/security';
import {
  getCopilotMetricsSnapshot,
  recordCopilotTelemetry,
} from '@/lib/voiceCopilot/telemetryStore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store, no-cache, must-revalidate' };

export async function GET(req: NextRequest) {
  const auth = await verifyServerAdmin(req);
  if (!auth.authorized) {
    return auth.response!;
  }

  return NextResponse.json(
    {
      ok: true,
      metrics: getCopilotMetricsSnapshot(),
      wyres: getWyresStatus(),
    },
    { headers: NO_STORE }
  );
}

export async function POST(req: NextRequest) {
  try {
    const actor = await resolveCopilotActor(req);
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ ok: false, error: 'Invalid payload' }, { status: 400, headers: NO_STORE });
    }

    const traceId = sanitizeStringArg(body.traceId, 80) || `vc_verify_${Date.now()}`;
    const verified = Boolean(body.verified);
    const directiveType = sanitizeStringArg(body.directiveType, 48) || 'playback';
    const latencyMs = Math.max(0, Math.min(30_000, Number(body.latencyMs || 0)));

    recordCopilotTelemetry({
      id: `${traceId}_verify`,
      traceId,
      timestamp: new Date().toISOString(),
      stage: 'playback_verify',
      status: verified ? 'success' : 'error',
      userId: actor.userId,
      latencyMs,
      model: 'client-playback-verifier',
      toolsExecuted: [directiveType],
      toolSuccessCount: verified ? 1 : 0,
      toolFailureCount: verified ? 0 : 1,
      errorCode: verified ? undefined : sanitizeStringArg(body.error, 80) || 'PLAYBACK_VERIFY_FAILED',
    });

    return NextResponse.json({ ok: true, recorded: true }, { headers: NO_STORE });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || 'Failed to record verification' },
      { status: 500, headers: NO_STORE }
    );
  }
}

