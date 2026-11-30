/**
 * ChanceTEK One — Server-Side Persistent Global Social Store (Reactions & Comments)
 *
 * Persists EVERY content emoji reaction (songs, playlists, videos, albums, audiobooks,
 * podcasts, artists, producers, merch, projects) and EVERY comment, nested reply, and
 * comment emoji reaction durably to Firebase Admin Firestore (`social_reactions` and
 * `social_comments`) with automatic atomic local JSON fallback (`.data/*.json`) for
 * local development.
 *
 * Writes revision nudges to `catalog_meta/social_reactions_state` and
 * `catalog_meta/social_comments_state` (publicly readable in firestore.rules) so ALL
 * connected clients — signed-in members AND unauthenticated shared-link visitors —
 * receive near-instant live updates across every device and browser.
 */

import fs from 'fs';
import path from 'path';
import { getFirebaseAdmin } from '../../../firebaseAdmin.js';
import {
  Comment,
  CommentEmojiReaction,
  CommentReactionCounts,
  UniversalContentType,
} from '@/types/social';
import { UniversalReactionType } from '@/lib/social/ReactionService';

const REACTIONS_COLLECTION = 'social_reactions';
const COMMENTS_COLLECTION = 'social_comments';
export const SOCIAL_META_COLLECTION = 'catalog_meta';
export const SOCIAL_REACTIONS_META_DOC = 'social_reactions_state';
export const SOCIAL_COMMENTS_META_DOC = 'social_comments_state';
const CACHE_TTL_MS = 1_500;

export const ALL_CONTENT_REACTION_TYPES: UniversalReactionType[] = [
  'fire',
  'heart',
  'thumbs_up',
  'thumbs_down',
  'thumbs_up_dark',
  'thumbs_down_dark',
  'clap',
  'hundred',
];

export const ALL_COMMENT_REACTION_TYPES: CommentEmojiReaction[] = [
  'thumbs_up',
  'thumbs_down',
  'thumbs_up_dark',
  'thumbs_down_dark',
  'heart',
  'fire',
  'clap',
  'clap_dark',
  'hundred',
];

export interface ServerReactionCounts {
  fire: number;
  heart: number;
  thumbs_up: number;
  thumbs_down: number;
  thumbs_up_dark: number;
  thumbs_down_dark: number;
  clap: number;
  hundred: number;
}

export interface ServerReactionRecord {
  id: string;
  contentKey?: string;
  contentType?: string;
  contentTitle?: string;
  counts: ServerReactionCounts;
  userReactions: Record<string, Partial<Record<UniversalReactionType, boolean>>>;
  reactorNames: Record<string, string>;
  updatedAt: string;
}

interface LocalReactionsStoreShape {
  revision: number;
  reactions: Record<string, ServerReactionRecord>;
}

interface LocalCommentsStoreShape {
  revision: number;
  comments: Record<string, Comment>;
}

let reactionsCache: {
  revision: number;
  reactions: Record<string, ServerReactionRecord>;
  timestamp: number;
} | null = null;

let commentsCache: {
  revision: number;
  comments: Comment[];
  timestamp: number;
} | null = null;

export function canUseFirebaseAdmin(): boolean {
  return Boolean(
    process.env.K_SERVICE ||
      process.env.GOOGLE_APPLICATION_CREDENTIALS ||
      (process.env.FIREBASE_ADMIN_PRIVATE_KEY && process.env.FIREBASE_ADMIN_CLIENT_EMAIL)
  );
}

function getDataDir(): string {
  return path.join(process.cwd(), '.data');
}

function getLocalReactionsPath(): string {
  return path.join(getDataDir(), 'social_reactions.json');
}

function getLocalCommentsPath(): string {
  return path.join(getDataDir(), 'social_comments.json');
}

function readLocalReactions(): LocalReactionsStoreShape {
  try {
    const file = getLocalReactionsPath();
    if (!fs.existsSync(file)) return { revision: 0, reactions: {} };
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return {
      revision: Number(parsed?.revision || 0),
      reactions:
        parsed?.reactions && typeof parsed.reactions === 'object' ? parsed.reactions : {},
    };
  } catch {
    return { revision: 0, reactions: {} };
  }
}

function writeLocalReactions(store: LocalReactionsStoreShape): void {
  try {
    const dir = getDataDir();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const target = getLocalReactionsPath();
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf-8');
    fs.renameSync(tmp, target);
  } catch (err) {
    if (!process.env.K_SERVICE) {
      console.warn('[socialStore] Local reactions write warning:', err);
    }
  }
}

function readLocalComments(): LocalCommentsStoreShape {
  try {
    const file = getLocalCommentsPath();
    if (!fs.existsSync(file)) return { revision: 0, comments: {} };
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return {
      revision: Number(parsed?.revision || 0),
      comments:
        parsed?.comments && typeof parsed.comments === 'object' ? parsed.comments : {},
    };
  } catch {
    return { revision: 0, comments: {} };
  }
}

function writeLocalComments(store: LocalCommentsStoreShape): void {
  try {
    const dir = getDataDir();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const target = getLocalCommentsPath();
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf-8');
    fs.renameSync(tmp, target);
  } catch (err) {
    if (!process.env.K_SERVICE) {
      console.warn('[socialStore] Local comments write warning:', err);
    }
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeoutPromise = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function stripUndefined<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj)) as T;
}

export function normalizeSocialKey(id: string): string {
  return (id || '').trim().toLowerCase();
}

function encodeDocId(id: string): string {
  // Firestore doc IDs cannot contain '/' or exceed 1500 bytes
  return encodeURIComponent(id).slice(0, 480);
}

export function createEmptyReactionCounts(): ServerReactionCounts {
  return {
    fire: 0,
    heart: 0,
    thumbs_up: 0,
    thumbs_down: 0,
    thumbs_up_dark: 0,
    thumbs_down_dark: 0,
    clap: 0,
    hundred: 0,
  };
}

export function createEmptyCommentReactionCounts(): CommentReactionCounts {
  return {
    thumbs_up: 0,
    thumbs_down: 0,
    thumbs_up_dark: 0,
    thumbs_down_dark: 0,
    heart: 0,
    fire: 0,
    clap: 0,
    clap_dark: 0,
    hundred: 0,
  };
}

export function recomputeContentReactionCounts(
  userReactions: Record<string, Partial<Record<UniversalReactionType, boolean>>>
): ServerReactionCounts {
  const counts = createEmptyReactionCounts();
  for (const map of Object.values(userReactions || {})) {
    if (!map || typeof map !== 'object') continue;
    for (const type of ALL_CONTENT_REACTION_TYPES) {
      if (map[type]) counts[type] += 1;
    }
  }
  return counts;
}

export function recomputeCommentReactionCounts(
  userReactions: Record<string, CommentEmojiReaction[]>
): { reactions: CommentReactionCounts; likeCount: number } {
  const reactions = createEmptyCommentReactionCounts();
  for (const list of Object.values(userReactions || {})) {
    if (!Array.isArray(list)) continue;
    const dedup = new Set<CommentEmojiReaction>(list);
    for (const emoji of dedup) {
      if (ALL_COMMENT_REACTION_TYPES.includes(emoji)) {
        reactions[emoji] = (reactions[emoji] || 0) + 1;
      }
    }
  }
  const likeCount =
    (reactions.thumbs_up || 0) +
    (reactions.thumbs_up_dark || 0) +
    (reactions.fire || 0) +
    (reactions.heart || 0);
  return { reactions, likeCount };
}

function sanitizeReactionRecord(raw: any, fallbackId?: string): ServerReactionRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = normalizeSocialKey(typeof raw.id === 'string' && raw.id ? raw.id : fallbackId || '');
  if (!id) return null;

  const userReactions: Record<string, Partial<Record<UniversalReactionType, boolean>>> = {};
  if (raw.userReactions && typeof raw.userReactions === 'object') {
    for (const [uid, map] of Object.entries(raw.userReactions as Record<string, any>)) {
      const cleanUid = String(uid || '').trim();
      if (!cleanUid || !map || typeof map !== 'object') continue;
      const cleanedMap: Partial<Record<UniversalReactionType, boolean>> = {};
      let hasAny = false;
      for (const type of ALL_CONTENT_REACTION_TYPES) {
        if (map[type] === true) {
          cleanedMap[type] = true;
          hasAny = true;
        }
      }
      if (hasAny) {
        userReactions[cleanUid] = cleanedMap;
      }
    }
  }

  const reactorNames: Record<string, string> = {};
  if (raw.reactorNames && typeof raw.reactorNames === 'object') {
    for (const [uid, name] of Object.entries(raw.reactorNames as Record<string, any>)) {
      const cleanUid = String(uid || '').trim();
      const cleanName = typeof name === 'string' ? name.trim().slice(0, 80) : '';
      if (cleanUid && cleanName && userReactions[cleanUid]) {
        reactorNames[cleanUid] = cleanName;
      }
    }
  }

  const counts = recomputeContentReactionCounts(userReactions);

  return stripUndefined({
    id,
    ...(typeof raw.contentKey === 'string' && raw.contentKey.trim()
      ? { contentKey: normalizeSocialKey(raw.contentKey) }
      : {}),
    ...(typeof raw.contentType === 'string' && raw.contentType.trim()
      ? { contentType: raw.contentType.trim().slice(0, 60) }
      : {}),
    ...(typeof raw.contentTitle === 'string' && raw.contentTitle.trim()
      ? { contentTitle: raw.contentTitle.trim().slice(0, 200) }
      : {}),
    counts,
    userReactions,
    reactorNames,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  });
}

function sanitizeOptionalUrl(url?: string): string | undefined {
  if (!url || typeof url !== 'string') return undefined;
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith('blob:')) return undefined;
  if (trimmed.startsWith('data:') && trimmed.length > 24_000) return undefined;
  return trimmed;
}

export function sanitizeCommentForServer(raw: any): Comment | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const contentId = typeof raw.contentId === 'string' ? raw.contentId.trim() : '';
  const text = typeof raw.text === 'string' ? raw.text.trim() : '';
  if (!id || !contentId || !text) return null;
  if (
    id.startsWith('comm-seed-') ||
    id.startsWith('comm-1') ||
    id.startsWith('comm-2') ||
    raw.userId === 'usr-demo' ||
    raw.userId === 'demo-user'
  ) {
    return null;
  }

  const userReactions: Record<string, CommentEmojiReaction[]> = {};
  if (raw.userReactions && typeof raw.userReactions === 'object') {
    for (const [uid, list] of Object.entries(raw.userReactions as Record<string, any>)) {
      const cleanUid = String(uid || '').trim();
      if (!cleanUid || !Array.isArray(list)) continue;
      const valid = Array.from(
        new Set(
          list.filter((e: any): e is CommentEmojiReaction =>
            ALL_COMMENT_REACTION_TYPES.includes(e)
          )
        )
      );
      if (valid.length > 0) {
        userReactions[cleanUid] = valid;
      }
    }
  }

  const { reactions, likeCount } = recomputeCommentReactionCounts(userReactions);
  const avatar = sanitizeOptionalUrl(raw.userAvatar) || '/images/studio_cover.jpg';
  const videoUrl = sanitizeOptionalUrl(raw.userVideoUrl);

  return stripUndefined({
    id: id.slice(0, 120),
    contentId: contentId.slice(0, 200),
    ...(typeof raw.contentKey === 'string' && raw.contentKey.trim()
      ? { contentKey: normalizeSocialKey(raw.contentKey).slice(0, 240) }
      : {}),
    contentType: (typeof raw.contentType === 'string' && raw.contentType.trim()
      ? raw.contentType.trim().slice(0, 60)
      : 'song') as UniversalContentType,
    ...(typeof raw.contentTitle === 'string' && raw.contentTitle.trim()
      ? { contentTitle: raw.contentTitle.trim().slice(0, 200) }
      : {}),
    userId: typeof raw.userId === 'string' && raw.userId.trim() ? raw.userId.trim().slice(0, 160) : 'usr-member',
    userName:
      typeof raw.userName === 'string' && raw.userName.trim()
        ? raw.userName.trim().slice(0, 120)
        : 'ChanceTEK Member',
    ...(typeof raw.userEmail === 'string' && raw.userEmail.trim()
      ? { userEmail: raw.userEmail.trim().toLowerCase().slice(0, 160) }
      : {}),
    ...(typeof raw.userHandle === 'string' && raw.userHandle.trim()
      ? { userHandle: raw.userHandle.trim().slice(0, 80) }
      : {}),
    userAvatar: avatar,
    ...(videoUrl ? { userVideoUrl: videoUrl } : {}),
    userRole: typeof raw.userRole === 'string' && raw.userRole.trim() ? raw.userRole.trim().slice(0, 40) : 'user',
    ...(typeof raw.creatorType === 'string' && raw.creatorType.trim()
      ? { creatorType: raw.creatorType.trim().slice(0, 40) }
      : {}),
    text: text.slice(0, 3000),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    ...(typeof raw.updatedAt === 'string' ? { updatedAt: raw.updatedAt } : {}),
    ...(raw.isEdited ? { isEdited: true } : {}),
    parentCommentId:
      typeof raw.parentCommentId === 'string' && raw.parentCommentId.trim()
        ? raw.parentCommentId.trim().slice(0, 120)
        : null,
    likeCount,
    replyCount: 0,
    replies: [],
    reactions,
    userReactions,
    ...(raw.isPinned ? { isPinned: true } : {}),
  });
}

async function bumpMetaRevision(docId: string, nextRevision: number): Promise<void> {
  if (!canUseFirebaseAdmin()) return;
  try {
    await withTimeout(
      (async () => {
        const { adminDb } = await getFirebaseAdmin();
        await adminDb
          .collection(SOCIAL_META_COLLECTION)
          .doc(docId)
          .set({ revision: nextRevision, updatedAt: Date.now() }, { merge: true });
      })(),
      6_000,
      undefined
    );
  } catch (err) {
    console.warn(`[socialStore] Meta bump failed (${docId}):`, err);
  }
}

async function readMetaRevision(docId: string, localRev: number): Promise<{ revision: number; cloudOk: boolean }> {
  let cloudRev = 0;
  let cloudOk = !canUseFirebaseAdmin();
  if (canUseFirebaseAdmin()) {
    try {
      const res = await withTimeout<{ rev: number; ok: boolean }>(
        (async () => {
          const { adminDb } = await getFirebaseAdmin();
          const snap = await adminDb.collection(SOCIAL_META_COLLECTION).doc(docId).get();
          return { rev: snap.exists ? Number(snap.data()?.revision || 0) : 0, ok: true };
        })(),
        5_000,
        { rev: 0, ok: false }
      );
      cloudRev = res.rev;
      cloudOk = res.ok;
    } catch {
      cloudRev = 0;
      cloudOk = false;
    }
  }
  return { revision: Math.max(cloudRev, localRev || 0), cloudOk };
}

// ============================================================================
// 1. GLOBAL CONTENT EMOJI REACTIONS
// ============================================================================

export async function getSocialReactionsRevision(): Promise<{ revision: number; cloudOk: boolean }> {
  const local = readLocalReactions();
  return readMetaRevision(SOCIAL_REACTIONS_META_DOC, local.revision);
}

export async function listServerReactions(): Promise<{
  revision: number;
  reactions: Record<string, ServerReactionRecord>;
}> {
  const { revision, cloudOk } = await getSocialReactionsRevision();
  const now = Date.now();

  if (
    reactionsCache &&
    cloudOk &&
    reactionsCache.revision === revision &&
    now - reactionsCache.timestamp < CACHE_TTL_MS
  ) {
    return { revision: reactionsCache.revision, reactions: reactionsCache.reactions };
  }

  const merged: Record<string, ServerReactionRecord> = {};
  let cloudLoaded = false;

  if (canUseFirebaseAdmin()) {
    try {
      cloudLoaded = await withTimeout(
        (async () => {
          const { adminDb } = await getFirebaseAdmin();
          const qs = await adminDb.collection(REACTIONS_COLLECTION).get();
          qs.docs.forEach((docSnap: any) => {
            const data = docSnap.data() || {};
            const clean = sanitizeReactionRecord(data, data.id || decodeURIComponent(docSnap.id));
            if (clean) {
              merged[clean.id] = clean;
            }
          });
          return true;
        })(),
        8_000,
        false
      );
    } catch (err) {
      console.warn('[socialStore] Firestore reactions read failed, using local fallback:', err);
    }
  }

  const local = readLocalReactions();
  for (const [k, raw] of Object.entries(local.reactions)) {
    const clean = sanitizeReactionRecord(raw, k);
    if (!clean) continue;
    const existing = merged[clean.id];
    if (!existing) {
      merged[clean.id] = clean;
    } else {
      const existingTs = Date.parse(existing.updatedAt || '') || 0;
      const localTs = Date.parse(clean.updatedAt || '') || 0;
      if (localTs > existingTs) {
        merged[clean.id] = clean;
      }
    }
  }

  const countEntries = Object.keys(merged).length;
  const effectiveRevision = countEntries > 0 && revision === 0 ? 1 : revision;

  if (cloudLoaded || countEntries > 0 || !canUseFirebaseAdmin()) {
    reactionsCache = { revision: effectiveRevision, reactions: merged, timestamp: now };
  }

  return { revision: effectiveRevision, reactions: merged };
}

export async function toggleServerReaction(params: {
  contentId: string;
  contentKey?: string;
  reactionType: UniversalReactionType;
  userId: string;
  userName?: string;
  contentType?: string;
  contentTitle?: string;
  /** Optional explicit desired state so client retries are 100% idempotent */
  active?: boolean;
}): Promise<{
  ok: true;
  revision: number;
  records: Record<string, ServerReactionRecord>;
} | {
  ok: false;
  error: string;
  status: number;
}> {
  const normId = normalizeSocialKey(params.contentId);
  const normKey = params.contentKey ? normalizeSocialKey(params.contentKey) : '';
  const cleanUid = String(params.userId || '').trim().slice(0, 160);
  if (!normId || !cleanUid || !ALL_CONTENT_REACTION_TYPES.includes(params.reactionType)) {
    return { ok: false, error: 'Invalid reaction payload.', status: 400 };
  }

  const { revision: prevRev, reactions } = await listServerReactions();
  const targets = [normId];
  if (normKey && normKey !== normId) targets.push(normKey);

  // Determine current state across any matching target
  const currentlyActive = targets.some((t) => Boolean(reactions[t]?.userReactions?.[cleanUid]?.[params.reactionType]));
  const willBeActive = typeof params.active === 'boolean' ? params.active : !currentlyActive;
  const nowIso = new Date().toISOString();
  const cleanUserName = typeof params.userName === 'string' ? params.userName.trim().slice(0, 80) : '';

  const updatedRecords: Record<string, ServerReactionRecord> = {};
  const local = readLocalReactions();

  for (const tgt of targets) {
    const existing = reactions[tgt] || {
      id: tgt,
      counts: createEmptyReactionCounts(),
      userReactions: {},
      reactorNames: {},
      updatedAt: nowIso,
    };

    const nextUserReactions: Record<string, Partial<Record<UniversalReactionType, boolean>>> = {
      ...existing.userReactions,
    };
    const userEntry: Partial<Record<UniversalReactionType, boolean>> = {
      ...(nextUserReactions[cleanUid] || {}),
    };

    if (willBeActive) {
      userEntry[params.reactionType] = true;
      nextUserReactions[cleanUid] = userEntry;
    } else {
      delete userEntry[params.reactionType];
      if (Object.keys(userEntry).length === 0) {
        delete nextUserReactions[cleanUid];
      } else {
        nextUserReactions[cleanUid] = userEntry;
      }
    }

    const nextReactorNames: Record<string, string> = { ...(existing.reactorNames || {}) };
    if (nextUserReactions[cleanUid]) {
      if (cleanUserName) nextReactorNames[cleanUid] = cleanUserName;
    } else {
      delete nextReactorNames[cleanUid];
    }

    const nextRecord = sanitizeReactionRecord({
      ...existing,
      id: tgt,
      contentKey: normKey || existing.contentKey,
      contentType: params.contentType || existing.contentType,
      contentTitle: params.contentTitle || existing.contentTitle,
      userReactions: nextUserReactions,
      reactorNames: nextReactorNames,
      updatedAt: nowIso,
    })!;

    updatedRecords[tgt] = nextRecord;
    reactions[tgt] = nextRecord;
    local.reactions[tgt] = nextRecord;
  }

  const nextRevision = Math.max(prevRev, local.revision || 0) + 1;
  local.revision = nextRevision;
  writeLocalReactions(local);

  if (canUseFirebaseAdmin()) {
    try {
      await withTimeout(
        (async () => {
          const { adminDb } = await getFirebaseAdmin();
          const batch = adminDb.batch();
          for (const [tgt, rec] of Object.entries(updatedRecords)) {
            batch.set(adminDb.collection(REACTIONS_COLLECTION).doc(encodeDocId(tgt)), rec);
          }
          await batch.commit();
        })(),
        8_000,
        undefined
      );
      await bumpMetaRevision(SOCIAL_REACTIONS_META_DOC, nextRevision);
    } catch (err) {
      console.warn('[socialStore] Firestore reaction write failed (saved locally):', err);
    }
  }

  reactionsCache = { revision: nextRevision, reactions, timestamp: Date.now() };
  return { ok: true, revision: nextRevision, records: updatedRecords };
}

// ============================================================================
// 2. GLOBAL COMMENTS, NESTED REPLIES & COMMENT EMOJI REACTIONS
// ============================================================================

export async function getSocialCommentsRevision(): Promise<{ revision: number; cloudOk: boolean }> {
  const local = readLocalComments();
  return readMetaRevision(SOCIAL_COMMENTS_META_DOC, local.revision);
}

export async function listServerComments(): Promise<{
  revision: number;
  comments: Comment[];
}> {
  const { revision, cloudOk } = await getSocialCommentsRevision();
  const now = Date.now();

  if (
    commentsCache &&
    cloudOk &&
    commentsCache.revision === revision &&
    now - commentsCache.timestamp < CACHE_TTL_MS
  ) {
    return { revision: commentsCache.revision, comments: commentsCache.comments };
  }

  const merged = new Map<string, Comment>();
  let cloudLoaded = false;

  if (canUseFirebaseAdmin()) {
    try {
      cloudLoaded = await withTimeout(
        (async () => {
          const { adminDb } = await getFirebaseAdmin();
          const qs = await adminDb.collection(COMMENTS_COLLECTION).get();
          qs.docs.forEach((docSnap: any) => {
            const data = docSnap.data() || {};
            const clean = sanitizeCommentForServer({ ...data, id: data.id || docSnap.id });
            if (clean) merged.set(clean.id, clean);
          });
          return true;
        })(),
        8_000,
        false
      );
    } catch (err) {
      console.warn('[socialStore] Firestore comments read failed, using local fallback:', err);
    }
  }

  const local = readLocalComments();
  for (const raw of Object.values(local.comments)) {
    const clean = sanitizeCommentForServer(raw);
    if (!clean) continue;
    const existing = merged.get(clean.id);
    if (!existing) {
      merged.set(clean.id, clean);
    } else {
      const existingTs = Date.parse(existing.updatedAt || existing.createdAt || '') || 0;
      const localTs = Date.parse(clean.updatedAt || clean.createdAt || '') || 0;
      if (localTs > existingTs) {
        merged.set(clean.id, clean);
      }
    }
  }

  const comments = Array.from(merged.values()).sort(
    (a, b) => (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0)
  );

  const effectiveRevision = comments.length > 0 && revision === 0 ? 1 : revision;

  if (cloudLoaded || comments.length > 0 || !canUseFirebaseAdmin()) {
    commentsCache = { revision: effectiveRevision, comments, timestamp: now };
  }

  return { revision: effectiveRevision, comments };
}

export async function upsertServerComment(
  rawComment: any
): Promise<{ ok: true; comment: Comment; revision: number } | { ok: false; error: string; status: number }> {
  const clean = sanitizeCommentForServer(rawComment);
  if (!clean) {
    return { ok: false, error: 'Invalid comment payload.', status: 400 };
  }

  const { revision: prevRev, comments } = await listServerComments();
  const local = readLocalComments();
  const nextRevision = Math.max(prevRev, local.revision || 0) + 1;

  local.comments[clean.id] = clean;
  local.revision = nextRevision;
  writeLocalComments(local);

  if (canUseFirebaseAdmin()) {
    try {
      await withTimeout(
        (async () => {
          const { adminDb } = await getFirebaseAdmin();
          await adminDb.collection(COMMENTS_COLLECTION).doc(encodeDocId(clean.id)).set(clean);
        })(),
        8_000,
        undefined
      );
      await bumpMetaRevision(SOCIAL_COMMENTS_META_DOC, nextRevision);
    } catch (err) {
      console.warn('[socialStore] Firestore comment upsert failed (saved locally):', err);
    }
  }

  const nextList = [clean, ...comments.filter((c) => c.id !== clean.id)].sort(
    (a, b) => (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0)
  );
  commentsCache = { revision: nextRevision, comments: nextList, timestamp: Date.now() };
  return { ok: true, comment: clean, revision: nextRevision };
}

function canActorModifyComment(
  comment: Comment,
  actor: { userId?: string; email?: string; isAdmin?: boolean }
): boolean {
  if (actor.isAdmin) return true;
  if (actor.userId && comment.userId === actor.userId) return true;
  const actorEmail = actor.email?.trim().toLowerCase();
  const commentEmail = comment.userEmail?.trim().toLowerCase();
  if (actorEmail && commentEmail && actorEmail === commentEmail) return true;
  return false;
}

export async function editServerComment(params: {
  commentId: string;
  text: string;
  actor: { userId?: string; email?: string; isAdmin?: boolean };
}): Promise<{ ok: true; comment: Comment; revision: number } | { ok: false; error: string; status: number }> {
  const cleanText = String(params.text || '').trim().slice(0, 3000);
  if (!params.commentId || !cleanText) {
    return { ok: false, error: 'Comment text is required.', status: 400 };
  }

  const { revision: prevRev, comments } = await listServerComments();
  const existing = comments.find((c) => c.id === params.commentId);
  if (!existing) {
    return { ok: false, error: 'Comment not found.', status: 404 };
  }
  if (!canActorModifyComment(existing, params.actor)) {
    return { ok: false, error: 'Only the comment author or an admin can edit this comment.', status: 403 };
  }

  const updated: Comment = {
    ...existing,
    text: cleanText,
    updatedAt: new Date().toISOString(),
    isEdited: true,
  };

  const local = readLocalComments();
  const nextRevision = Math.max(prevRev, local.revision || 0) + 1;
  local.comments[updated.id] = updated;
  local.revision = nextRevision;
  writeLocalComments(local);

  if (canUseFirebaseAdmin()) {
    try {
      await withTimeout(
        (async () => {
          const { adminDb } = await getFirebaseAdmin();
          await adminDb.collection(COMMENTS_COLLECTION).doc(encodeDocId(updated.id)).set(updated);
        })(),
        8_000,
        undefined
      );
      await bumpMetaRevision(SOCIAL_COMMENTS_META_DOC, nextRevision);
    } catch (err) {
      console.warn('[socialStore] Firestore comment edit failed (saved locally):', err);
    }
  }

  commentsCache = {
    revision: nextRevision,
    comments: comments.map((c) => (c.id === updated.id ? updated : c)),
    timestamp: Date.now(),
  };
  return { ok: true, comment: updated, revision: nextRevision };
}

export async function toggleServerCommentReaction(params: {
  commentId: string;
  emoji: CommentEmojiReaction;
  userId: string;
  active?: boolean;
}): Promise<{ ok: true; comment: Comment; revision: number } | { ok: false; error: string; status: number }> {
  const cleanUid = String(params.userId || '').trim().slice(0, 160);
  if (!params.commentId || !cleanUid || !ALL_COMMENT_REACTION_TYPES.includes(params.emoji)) {
    return { ok: false, error: 'Invalid comment reaction payload.', status: 400 };
  }

  const { revision: prevRev, comments } = await listServerComments();
  const existing = comments.find((c) => c.id === params.commentId);
  if (!existing) {
    return { ok: false, error: 'Comment not found.', status: 404 };
  }

  const userReactions: Record<string, CommentEmojiReaction[]> = {
    ...(existing.userReactions || {}),
  };
  const currentList = [...(userReactions[cleanUid] || [])];
  const hasReacted = currentList.includes(params.emoji);
  const willBeActive = typeof params.active === 'boolean' ? params.active : !hasReacted;

  if (willBeActive) {
    if (!currentList.includes(params.emoji)) currentList.push(params.emoji);
    userReactions[cleanUid] = currentList;
  } else {
    const filtered = currentList.filter((e) => e !== params.emoji);
    if (filtered.length === 0) {
      delete userReactions[cleanUid];
    } else {
      userReactions[cleanUid] = filtered;
    }
  }

  const { reactions, likeCount } = recomputeCommentReactionCounts(userReactions);
  const updated: Comment = {
    ...existing,
    reactions,
    userReactions,
    likeCount,
    updatedAt: new Date().toISOString(),
  };

  const local = readLocalComments();
  const nextRevision = Math.max(prevRev, local.revision || 0) + 1;
  local.comments[updated.id] = updated;
  local.revision = nextRevision;
  writeLocalComments(local);

  if (canUseFirebaseAdmin()) {
    try {
      await withTimeout(
        (async () => {
          const { adminDb } = await getFirebaseAdmin();
          await adminDb.collection(COMMENTS_COLLECTION).doc(encodeDocId(updated.id)).set(updated);
        })(),
        8_000,
        undefined
      );
      await bumpMetaRevision(SOCIAL_COMMENTS_META_DOC, nextRevision);
    } catch (err) {
      console.warn('[socialStore] Firestore comment reaction write failed (saved locally):', err);
    }
  }

  commentsCache = {
    revision: nextRevision,
    comments: comments.map((c) => (c.id === updated.id ? updated : c)),
    timestamp: Date.now(),
  };
  return { ok: true, comment: updated, revision: nextRevision };
}

export async function pinServerComment(params: {
  commentId: string;
  isAdmin?: boolean;
  pinned?: boolean;
}): Promise<{ ok: true; comment: Comment; revision: number } | { ok: false; error: string; status: number }> {
  if (!params.isAdmin) {
    return { ok: false, error: 'Admin permission required to pin comments.', status: 403 };
  }

  const { revision: prevRev, comments } = await listServerComments();
  const existing = comments.find((c) => c.id === params.commentId);
  if (!existing) {
    return { ok: false, error: 'Comment not found.', status: 404 };
  }

  const nextPinned = typeof params.pinned === 'boolean' ? params.pinned : !existing.isPinned;
  const updated: Comment = {
    ...existing,
    isPinned: nextPinned,
    updatedAt: new Date().toISOString(),
  };

  const local = readLocalComments();
  const nextRevision = Math.max(prevRev, local.revision || 0) + 1;
  local.comments[updated.id] = updated;
  local.revision = nextRevision;
  writeLocalComments(local);

  if (canUseFirebaseAdmin()) {
    try {
      await withTimeout(
        (async () => {
          const { adminDb } = await getFirebaseAdmin();
          await adminDb.collection(COMMENTS_COLLECTION).doc(encodeDocId(updated.id)).set(updated);
        })(),
        8_000,
        undefined
      );
      await bumpMetaRevision(SOCIAL_COMMENTS_META_DOC, nextRevision);
    } catch (err) {
      console.warn('[socialStore] Firestore comment pin failed (saved locally):', err);
    }
  }

  commentsCache = {
    revision: nextRevision,
    comments: comments.map((c) => (c.id === updated.id ? updated : c)),
    timestamp: Date.now(),
  };
  return { ok: true, comment: updated, revision: nextRevision };
}

export async function deleteServerComment(params: {
  commentId: string;
  actor: { userId?: string; email?: string; isAdmin?: boolean };
}): Promise<{ ok: true; deletedIds: string[]; revision: number } | { ok: false; error: string; status: number }> {
  const { revision: prevRev, comments } = await listServerComments();
  const existing = comments.find((c) => c.id === params.commentId);
  if (!existing) {
    // Already deleted — idempotent success
    return { ok: true, deletedIds: [params.commentId], revision: prevRev };
  }
  if (!canActorModifyComment(existing, params.actor)) {
    return { ok: false, error: 'Only the comment author or an admin can delete this comment.', status: 403 };
  }

  const deletedIds = comments
    .filter((c) => c.id === params.commentId || c.parentCommentId === params.commentId)
    .map((c) => c.id);

  const local = readLocalComments();
  const nextRevision = Math.max(prevRev, local.revision || 0) + 1;
  for (const id of deletedIds) {
    delete local.comments[id];
  }
  local.revision = nextRevision;
  writeLocalComments(local);

  if (canUseFirebaseAdmin()) {
    try {
      await withTimeout(
        (async () => {
          const { adminDb } = await getFirebaseAdmin();
          const batch = adminDb.batch();
          for (const id of deletedIds) {
            batch.delete(adminDb.collection(COMMENTS_COLLECTION).doc(encodeDocId(id)));
          }
          await batch.commit();
        })(),
        8_000,
        undefined
      );
      await bumpMetaRevision(SOCIAL_COMMENTS_META_DOC, nextRevision);
    } catch (err) {
      console.warn('[socialStore] Firestore comment delete failed (deleted locally):', err);
    }
  }

  const deletedSet = new Set(deletedIds);
  commentsCache = {
    revision: nextRevision,
    comments: comments.filter((c) => !deletedSet.has(c.id)),
    timestamp: Date.now(),
  };
  return { ok: true, deletedIds, revision: nextRevision };
}

export async function purgeAllServerComments(
  isAdmin: boolean
): Promise<{ ok: true; revision: number } | { ok: false; error: string; status: number }> {
  if (!isAdmin) {
    return { ok: false, error: 'Admin permission required.', status: 403 };
  }

  const { revision: prevRev, comments } = await listServerComments();
  const local = readLocalComments();
  const nextRevision = Math.max(prevRev, local.revision || 0) + 1;
  local.comments = {};
  local.revision = nextRevision;
  writeLocalComments(local);

  if (canUseFirebaseAdmin()) {
    try {
      await withTimeout(
        (async () => {
          const { adminDb } = await getFirebaseAdmin();
          const chunks: Comment[][] = [];
          for (let i = 0; i < comments.length; i += 400) {
            chunks.push(comments.slice(i, i + 400));
          }
          for (const chunk of chunks) {
            const batch = adminDb.batch();
            for (const c of chunk) {
              batch.delete(adminDb.collection(COMMENTS_COLLECTION).doc(encodeDocId(c.id)));
            }
            await batch.commit();
          }
        })(),
        10_000,
        undefined
      );
      await bumpMetaRevision(SOCIAL_COMMENTS_META_DOC, nextRevision);
    } catch (err) {
      console.warn('[socialStore] Firestore comment purge failed:', err);
    }
  }

  commentsCache = { revision: nextRevision, comments: [], timestamp: Date.now() };
  return { ok: true, revision: nextRevision };
}

export function invalidateSocialStoreCaches(): void {
  reactionsCache = null;
  commentsCache = null;
}

