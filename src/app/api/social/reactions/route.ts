import { NextRequest, NextResponse } from 'next/server';
import { verifyServerUser } from '@/lib/auth/serverAuth';
import {
  ALL_CONTENT_REACTION_TYPES,
  getSocialReactionsRevision,
  listServerReactions,
  toggleServerReaction,
} from '@/lib/server/socialStore';
import { UniversalReactionType } from '@/lib/social/ReactionService';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store, no-cache, must-revalidate' };

/**
 * GET /api/social/reactions
 *   - Publicly readable by EVERYONE (signed-in members AND unauthenticated shared-link guests)
 *   - Returns all live emoji reaction counts and user reaction maps across every content item
 *   - Supports ?rev=<n> (when n > 0) for lightweight unchanged check
 */
export async function GET(request: NextRequest) {
  try {
    const clientRevParam = request.nextUrl.searchParams.get('rev');
    if (clientRevParam !== null) {
      const clientRev = Number(clientRevParam);
      if (Number.isFinite(clientRev) && clientRev > 0) {
        const { revision: currentRev, cloudOk } = await getSocialReactionsRevision();
        if (cloudOk && currentRev > 0 && currentRev === clientRev) {
          return NextResponse.json(
            { ok: true, unchanged: true, revision: currentRev },
            { headers: NO_STORE }
          );
        }
      }
    }

    const { revision, reactions } = await listServerReactions();
    return NextResponse.json(
      { ok: true, revision, reactions },
      { headers: NO_STORE }
    );
  } catch (err: any) {
    console.error('[/api/social/reactions GET] Failed:', err);
    return NextResponse.json(
      { ok: false, error: err?.message || 'Failed to load reactions.' },
      { status: 500, headers: NO_STORE }
    );
  }
}

/**
 * POST /api/social/reactions
 *   - Toggles an emoji reaction globally across any content item (song, playlist, video,
 *     album, audiobook, podcast, artist, producer, merch, project)
 *   - Works seamlessly for signed-in members AND unauthenticated shared-link visitors
 *     (visitors use a stable per-browser visitor ID so every listener's reaction counts cleanly)
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { ok: false, error: 'Invalid JSON request body.' },
        { status: 400, headers: NO_STORE }
      );
    }

    const contentId = typeof body.contentId === 'string' ? body.contentId.trim() : '';
    const reactionType = body.reactionType as UniversalReactionType;
    if (!contentId || !ALL_CONTENT_REACTION_TYPES.includes(reactionType)) {
      return NextResponse.json(
        { ok: false, error: 'Missing or invalid contentId / reactionType.' },
        { status: 400, headers: NO_STORE }
      );
    }

    // Prefer verified Firebase Auth UID when signed in; fall back to client member/guest actor ID
    const auth = await verifyServerUser(request).catch(() => ({
      authenticated: false as const,
      userId: undefined,
      email: undefined,
      isAdmin: false,
    }));
    const headerUserId = request.headers.get('x-user-id')?.trim();
    const bodyUserId = typeof body.userId === 'string' ? body.userId.trim() : '';
    const effectiveUserId =
      (auth.authenticated && auth.userId) || headerUserId || bodyUserId || '';

    if (!effectiveUserId) {
      return NextResponse.json(
        { ok: false, error: 'Actor userId is required.' },
        { status: 400, headers: NO_STORE }
      );
    }

    const result = await toggleServerReaction({
      contentId,
      contentKey: typeof body.contentKey === 'string' ? body.contentKey : undefined,
      reactionType,
      userId: effectiveUserId,
      userName: typeof body.userName === 'string' ? body.userName : undefined,
      contentType: typeof body.contentType === 'string' ? body.contentType : undefined,
      contentTitle: typeof body.contentTitle === 'string' ? body.contentTitle : undefined,
      active: typeof body.active === 'boolean' ? body.active : undefined,
    });

    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error },
        { status: result.status, headers: NO_STORE }
      );
    }

    return NextResponse.json(
      { ok: true, revision: result.revision, records: result.records },
      { headers: NO_STORE }
    );
  } catch (err: any) {
    console.error('[/api/social/reactions POST] Failed:', err);
    return NextResponse.json(
      { ok: false, error: err?.message || 'Failed to save reaction.' },
      { status: 500, headers: NO_STORE }
    );
  }
}

