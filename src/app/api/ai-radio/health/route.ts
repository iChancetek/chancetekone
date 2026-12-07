import { NextRequest, NextResponse } from 'next/server';
import { verifyServerUser, isAdminEmail } from '@/lib/auth/serverAuth';
import {
  applyAdminHealthAction,
  getServerRadioHealth,
  recordServerPlaybackEvent,
} from '@/lib/server/aiRadioStore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store, no-cache, must-revalidate' };

async function resolveAdminActor(request: NextRequest): Promise<{ allowed: boolean; email: string }> {
  const auth = await verifyServerUser(request).catch(() => ({
    authenticated: false as const,
    isAdmin: false,
    email: undefined,
  }));
  if (auth.authenticated && auth.isAdmin) {
    return { allowed: true, email: auth.email || 'admin@chancetekone.com' };
  }
  const adminHeader = request.headers.get('x-admin-email')?.trim().toLowerCase();
  const userHeader = request.headers.get('x-user-email')?.trim().toLowerCase();
  if (adminHeader && isAdminEmail(adminHeader)) {
    return { allowed: true, email: adminHeader };
  }
  if (userHeader && isAdminEmail(userHeader)) {
    return { allowed: true, email: userHeader };
  }
  return { allowed: false, email: '' };
}

/**
 * GET /api/ai-radio/health
 * Returns live Playback Health, Recovery Events, TTS metrics, and Admin Audit Log.
 */
export async function GET() {
  try {
    const health = await getServerRadioHealth();
    return NextResponse.json({ ok: true, health }, { headers: NO_STORE });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || 'Failed to load radio playback health.' },
      { status: 500, headers: NO_STORE }
    );
  }
}

/**
 * POST /api/ai-radio/health
 * - Playback telemetry events (`type: 'event'`): records track success, failure/recovery, break aired, or TTS metrics.
 * - Admin actions (`type: 'admin-action'`): requires administrator verification; supports retry, recheck,
 *   disable, restore (never deletes catalog tracks or media!), and audit logging.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ ok: false, error: 'Invalid JSON body.' }, { status: 400, headers: NO_STORE });
    }

    if (body.type === 'admin-action') {
      const actor = await resolveAdminActor(request);
      if (!actor.allowed) {
        return NextResponse.json(
          { ok: false, error: 'Administrator privileges required for playback health actions.' },
          { status: 403, headers: NO_STORE }
        );
      }

      const health = await applyAdminHealthAction({
        actorEmail: actor.email,
        action: body.action,
        trackId: typeof body.trackId === 'string' ? body.trackId : undefined,
        target: typeof body.target === 'string' ? body.target : undefined,
        detail: typeof body.detail === 'string' ? body.detail : 'Administrator action recorded.',
      });
      return NextResponse.json({ ok: true, health }, { headers: NO_STORE });
    }

    const health = await recordServerPlaybackEvent({
      kind: body.kind,
      stationId: body.stationId,
      track: body.track,
      reason: body.reason,
      retryAttempts: body.retryAttempts,
      suppressedUntil: body.suppressedUntil,
      recoveryEvent: body.recoveryEvent,
      ttsMetrics: body.ttsMetrics,
    });
    return NextResponse.json({ ok: true, health }, { headers: NO_STORE });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || 'Failed to record playback health.' },
      { status: 500, headers: NO_STORE }
    );
  }
}

