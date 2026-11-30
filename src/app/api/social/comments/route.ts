import { NextRequest, NextResponse } from 'next/server';
import { verifyServerUser, isAdminEmail } from '@/lib/auth/serverAuth';
import {
  ALL_COMMENT_REACTION_TYPES,
  deleteServerComment,
  editServerComment,
  getSocialCommentsRevision,
  listServerComments,
  pinServerComment,
  purgeAllServerComments,
  toggleServerCommentReaction,
  upsertServerComment,
} from '@/lib/server/socialStore';
import { CommentEmojiReaction } from '@/types/social';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store, no-cache, must-revalidate' };

async function resolveCommentActor(
  request: NextRequest,
  body?: any
): Promise<{
  authenticated: boolean;
  userId?: string;
  email?: string;
  isAdmin: boolean;
}> {
  const auth = await verifyServerUser(request).catch(() => ({
    authenticated: false as const,
    userId: undefined,
    email: undefined,
    isAdmin: false,
  }));
  if (auth.authenticated) {
    return {
      authenticated: true,
      userId: auth.userId,
      email: auth.email,
      isAdmin: Boolean(auth.isAdmin),
    };
  }

  const headerUserId = request.headers.get('x-user-id')?.trim();
  const headerEmail = request.headers.get('x-user-email')?.trim().toLowerCase();
  const payloadUserId =
    typeof body?.userId === 'string'
      ? body.userId.trim()
      : typeof body?.comment?.userId === 'string'
        ? body.comment.userId.trim()
        : '';
  const payloadEmail =
    typeof body?.userEmail === 'string'
      ? body.userEmail.trim().toLowerCase()
      : typeof body?.comment?.userEmail === 'string'
        ? body.comment.userEmail.trim().toLowerCase()
        : undefined;

  const effectiveId = headerUserId || payloadUserId;
  const effectiveEmail = headerEmail || payloadEmail;

  if (effectiveId && effectiveId !== 'guest') {
    return {
      authenticated: true,
      userId: effectiveId,
      email: effectiveEmail,
      isAdmin: Boolean(effectiveEmail && isAdminEmail(effectiveEmail)),
    };
  }

  return { authenticated: false, isAdmin: false };
}

/**
 * GET /api/social/comments
 *   - Publicly readable by EVERYONE (signed-in members AND unauthenticated shared-link guests)
 *   - Returns all live comments, nested replies, and comment emoji reactions across the platform
 *   - Supports ?rev=<n> (when n > 0) for lightweight unchanged check
 */
export async function GET(request: NextRequest) {
  try {
    const clientRevParam = request.nextUrl.searchParams.get('rev');
    if (clientRevParam !== null) {
      const clientRev = Number(clientRevParam);
      if (Number.isFinite(clientRev) && clientRev > 0) {
        const { revision: currentRev, cloudOk } = await getSocialCommentsRevision();
        if (cloudOk && currentRev > 0 && currentRev === clientRev) {
          return NextResponse.json(
            { ok: true, unchanged: true, revision: currentRev },
            { headers: NO_STORE }
          );
        }
      }
    }

    const { revision, comments } = await listServerComments();
    return NextResponse.json(
      { ok: true, revision, comments },
      { headers: NO_STORE }
    );
  } catch (err: any) {
    console.error('[/api/social/comments GET] Failed:', err);
    return NextResponse.json(
      { ok: false, error: err?.message || 'Failed to load comments.' },
      { status: 500, headers: NO_STORE }
    );
  }
}

/**
 * POST /api/social/comments
 *   - action: 'add' | 'restore' | 'edit' | 'delete' | 'toggle_reaction' | 'pin' | 'purge_all'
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

    const action = typeof body.action === 'string' ? body.action : 'add';
    const actor = await resolveCommentActor(request, body);

    if (action === 'toggle_reaction') {
      const commentId = typeof body.commentId === 'string' ? body.commentId.trim() : '';
      const emoji = body.emoji as CommentEmojiReaction;
      const effectiveUserId =
        actor.userId || (typeof body.userId === 'string' ? body.userId.trim() : '');
      if (!commentId || !effectiveUserId || !ALL_COMMENT_REACTION_TYPES.includes(emoji)) {
        return NextResponse.json(
          { ok: false, error: 'Invalid comment reaction request.' },
          { status: 400, headers: NO_STORE }
        );
      }
      const res = await toggleServerCommentReaction({
        commentId,
        emoji,
        userId: effectiveUserId,
        active: typeof body.active === 'boolean' ? body.active : undefined,
      });
      if (!res.ok) {
        return NextResponse.json({ ok: false, error: res.error }, { status: res.status, headers: NO_STORE });
      }
      return NextResponse.json(
        { ok: true, comment: res.comment, revision: res.revision },
        { headers: NO_STORE }
      );
    }

    if (!actor.authenticated) {
      return NextResponse.json(
        { ok: false, error: 'Sign in to post or manage comments.' },
        { status: 401, headers: NO_STORE }
      );
    }

    if (action === 'add' || action === 'restore') {
      const raw = body.comment || body;
      const res = await upsertServerComment({
        ...raw,
        userId: raw.userId || actor.userId,
        userEmail: raw.userEmail || actor.email,
      });
      if (!res.ok) {
        return NextResponse.json({ ok: false, error: res.error }, { status: res.status, headers: NO_STORE });
      }
      return NextResponse.json(
        { ok: true, comment: res.comment, revision: res.revision },
        { headers: NO_STORE }
      );
    }

    if (action === 'edit') {
      const res = await editServerComment({
        commentId: typeof body.commentId === 'string' ? body.commentId.trim() : '',
        text: typeof body.text === 'string' ? body.text : '',
        actor,
      });
      if (!res.ok) {
        return NextResponse.json({ ok: false, error: res.error }, { status: res.status, headers: NO_STORE });
      }
      return NextResponse.json(
        { ok: true, comment: res.comment, revision: res.revision },
        { headers: NO_STORE }
      );
    }

    if (action === 'delete') {
      const res = await deleteServerComment({
        commentId: typeof body.commentId === 'string' ? body.commentId.trim() : '',
        actor,
      });
      if (!res.ok) {
        return NextResponse.json({ ok: false, error: res.error }, { status: res.status, headers: NO_STORE });
      }
      return NextResponse.json(
        { ok: true, deletedIds: res.deletedIds, revision: res.revision },
        { headers: NO_STORE }
      );
    }

    if (action === 'pin') {
      const res = await pinServerComment({
        commentId: typeof body.commentId === 'string' ? body.commentId.trim() : '',
        isAdmin: actor.isAdmin,
        pinned: typeof body.pinned === 'boolean' ? body.pinned : undefined,
      });
      if (!res.ok) {
        return NextResponse.json({ ok: false, error: res.error }, { status: res.status, headers: NO_STORE });
      }
      return NextResponse.json(
        { ok: true, comment: res.comment, revision: res.revision },
        { headers: NO_STORE }
      );
    }

    if (action === 'purge_all') {
      const res = await purgeAllServerComments(actor.isAdmin);
      if (!res.ok) {
        return NextResponse.json({ ok: false, error: res.error }, { status: res.status, headers: NO_STORE });
      }
      return NextResponse.json({ ok: true, revision: res.revision }, { headers: NO_STORE });
    }

    return NextResponse.json(
      { ok: false, error: `Unsupported action: ${action}` },
      { status: 400, headers: NO_STORE }
    );
  } catch (err: any) {
    console.error('[/api/social/comments POST] Failed:', err);
    return NextResponse.json(
      { ok: false, error: err?.message || 'Failed to save comment.' },
      { status: 500, headers: NO_STORE }
    );
  }
}

