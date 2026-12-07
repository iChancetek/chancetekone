import { NextRequest, NextResponse } from 'next/server';
import { verifyServerUser, isAdminEmail } from '@/lib/auth/serverAuth';
import { getServerAiRadioConfig, saveServerAiRadioConfig } from '@/lib/server/aiRadioStore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store, no-cache, must-revalidate' };

async function isAuthorizedAdmin(request: NextRequest): Promise<boolean> {
  const auth = await verifyServerUser(request).catch(() => ({
    authenticated: false as const,
    isAdmin: false,
    email: undefined,
  }));
  if (auth.authenticated && auth.isAdmin) return true;
  const adminHeader = request.headers.get('x-admin-email')?.trim().toLowerCase();
  const userHeader = request.headers.get('x-user-email')?.trim().toLowerCase();
  if (adminHeader && isAdminEmail(adminHeader)) return true;
  if (userHeader && isAdminEmail(userHeader)) return true;
  return false;
}

/**
 * GET /api/ai-radio/config
 * Publicly readable broadcast configuration for ChanceTEK One AI Internet Radio.
 */
export async function GET() {
  try {
    const config = await getServerAiRadioConfig();
    return NextResponse.json({ ok: true, config }, { headers: NO_STORE });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || 'Failed to load AI Internet Radio config.' },
      { status: 500, headers: NO_STORE }
    );
  }
}

/**
 * POST /api/ai-radio/config
 * Admin-only update for commercial frequency, approved commercials, weather/entertainment toggles,
 * crossfade duration, voice speed, and Neo Soul / R&B catalog overrides.
 */
export async function POST(request: NextRequest) {
  try {
    const allowed = await isAuthorizedAdmin(request);
    if (!allowed) {
      return NextResponse.json(
        { ok: false, error: 'Administrator privileges required to modify radio broadcast settings.' },
        { status: 403, headers: NO_STORE }
      );
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { ok: false, error: 'Invalid JSON payload.' },
        { status: 400, headers: NO_STORE }
      );
    }

    const config = await saveServerAiRadioConfig(body.config || body);
    return NextResponse.json({ ok: true, config }, { headers: NO_STORE });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || 'Failed to save AI Internet Radio config.' },
      { status: 500, headers: NO_STORE }
    );
  }
}

