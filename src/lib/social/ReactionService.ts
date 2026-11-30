'use client';

import { doc, onSnapshot } from 'firebase/firestore';
import { auth, db } from '@/lib/firebase/client';
import { FavoritesService, FavoriteCategory } from '@/lib/favorites/FavoritesService';
import { EngagementMetricsService, ReactionKind } from '@/lib/analytics/EngagementMetricsService';

export type UniversalReactionType =
  | 'fire'
  | 'heart'
  | 'thumbs_up'
  | 'thumbs_down'
  | 'thumbs_up_dark'
  | 'thumbs_down_dark'
  | 'clap'
  | 'hundred';

export const ALL_REACTION_TYPES: UniversalReactionType[] = [
  'fire',
  'heart',
  'thumbs_up',
  'thumbs_down',
  'thumbs_up_dark',
  'thumbs_down_dark',
  'clap',
  'hundred',
];

export interface ContentReactions {
  fireCount: number;
  heartCount: number;
  thumbsUpCount: number;
  thumbsDownCount: number;
  thumbsUpDarkCount: number;
  thumbsDownDarkCount: number;
  clapCount: number;
  hundredCount: number;
  totalReactions: number;
  hasFire: boolean;
  hasHeart: boolean;
  hasThumbsUp: boolean;
  hasThumbsDown: boolean;
  hasThumbsUpDark: boolean;
  hasThumbsDownDark: boolean;
  hasClap: boolean;
  hasHundred: boolean;
  /** Display names of recent users who reacted with each emoji (for live tooltips & social proof) */
  reactorsByType?: Partial<Record<UniversalReactionType, string[]>>;
}

type ReactionListener = (reactions: ContentReactions) => void;

interface SubscriberEntry {
  contentId: string;
  contentKey?: string;
  userId: string;
  listener: ReactionListener;
}

interface ItemReactionStore {
  id?: string;
  contentKey?: string;
  contentType?: string;
  contentTitle?: string;
  counts: {
    fire: number;
    heart: number;
    thumbs_up: number;
    thumbs_down: number;
    thumbs_up_dark: number;
    thumbs_down_dark: number;
    clap: number;
    hundred: number;
  };
  userReactions: Record<string, Partial<Record<UniversalReactionType, boolean>>>;
  reactorNames?: Record<string, string>;
  updatedAt?: string;
}

interface PendingReactionOp {
  key: string;
  contentId: string;
  contentKey?: string;
  reactionType: UniversalReactionType;
  userId: string;
  userName?: string;
  contentType?: string;
  contentTitle?: string;
  active: boolean;
  queuedAt: number;
}

const STORAGE_KEY = 'spades_content_emoji_reactions_v2';
const OUTBOX_STORAGE_KEY = 'chancetek_social_reactions_outbox_v1';
const VISITOR_ID_STORAGE_KEY = 'chancetek_social_visitor_id_v1';
const BROADCAST_CHANNEL = 'spades_emoji_reactions_channel';
const META_COLLECTION = 'catalog_meta';
const META_DOC_ID = 'social_reactions_state';
const POLL_INTERVAL_MS = 12_000;

export class ReactionService {
  private static subscribers: Set<SubscriberEntry> = new Set();
  private static globalListeners: Set<() => void> = new Set();
  private static store: Record<string, ItemReactionStore> = {};
  private static isInitialized = false;
  private static cloudSyncStarted = false;
  private static broadcastChannel: BroadcastChannel | null = null;
  private static metaUnsub: (() => void) | null = null;
  private static lastServerRevision = 0;
  private static lastSyncedAt = 0;
  private static isFetchingServer = false;
  private static refetchQueued = false;
  private static pendingOutbox: Map<string, PendingReactionOp> = new Map();
  private static retryTimer: ReturnType<typeof setTimeout> | null = null;
  private static syncIdentity: { userId?: string; email?: string; isAdmin?: boolean } = {};
  private static migratedLegacyKeys: Set<string> = new Set();

  /**
   * Returns a stable actor ID: the signed-in user's ID, or a persistent per-browser
   * guest visitor ID so multiple unauthenticated/shared-link viewers count independently.
   */
  public static getActorId(profileId?: string | null, authUid?: string | null): string {
    const cleanSignedIn = (profileId || authUid || '').trim();
    if (cleanSignedIn && cleanSignedIn !== 'guest') return cleanSignedIn;
    if (typeof window === 'undefined') return 'guest';
    try {
      let existing = window.localStorage.getItem(VISITOR_ID_STORAGE_KEY);
      if (!existing || !existing.startsWith('visitor_')) {
        existing = `visitor_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
        window.localStorage.setItem(VISITOR_ID_STORAGE_KEY, existing);
      }
      return existing;
    } catch {
      return 'guest';
    }
  }

  public static setSyncIdentity(identity: { userId?: string; email?: string; isAdmin?: boolean }): void {
    this.syncIdentity = {
      userId: identity.userId,
      email: identity.email?.trim().toLowerCase() || undefined,
      isAdmin: identity.isAdmin,
    };
  }

  private static initStore(): void {
    if (this.isInitialized || typeof window === 'undefined') return;
    this.isInitialized = true;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          this.store = parsed;
        }
      }
    } catch {
      this.store = {};
    }

    this.loadOutbox();

    if ('BroadcastChannel' in window) {
      try {
        this.broadcastChannel = new BroadcastChannel(BROADCAST_CHANNEL);
        this.broadcastChannel.onmessage = (event) => {
          if (event.data?.type === 'REACTION_UPDATED') {
            this.reloadFromStorage();
            this.notifyAllSubscribers();
          }
        };
      } catch { }
    }

    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_KEY) {
        this.reloadFromStorage();
        this.notifyAllSubscribers();
      }
    });

    // Ensure live cloud sync starts automatically even if a component mounts before bootstrap
    this.startCloudSync();
  }

  /**
   * Starts real-time cross-device & cross-user synchronization for ALL emoji reactions
   * (signed-in members AND unauthenticated shared-link visitors).
   */
  public static startCloudSync(): void {
    if (this.cloudSyncStarted || typeof window === 'undefined') return;
    this.cloudSyncStarted = true;
    this.initStore();

    // Immediate initial pull so everyone sees live global reactions right away
    void this.syncFromServer(true);

    // Near-instant real-time push via publicly readable Firestore meta-doc revision nudge
    try {
      this.metaUnsub = onSnapshot(
        doc(db, META_COLLECTION, META_DOC_ID),
        (snap) => {
          const rev = Number(snap.data()?.revision || 0);
          if (rev > 0 && rev !== this.lastServerRevision) {
            void this.syncFromServer(true);
          }
        },
        () => {
          /* Firestore offline/rules fallback — polling continues seamlessly */
        }
      );
    } catch { }

    // Resilient background polling + focus/visibility/online sync
    window.setInterval(() => {
      if (!document.hidden) {
        void this.syncFromServer(false);
      }
    }, POLL_INTERVAL_MS);

    window.addEventListener('focus', () => {
      if (Date.now() - this.lastSyncedAt > 2_500) {
        void this.syncFromServer(true);
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - this.lastSyncedAt > 2_500) {
        void this.syncFromServer(true);
      }
    });

    window.addEventListener('online', () => {
      void this.flushOutbox();
      void this.syncFromServer(true);
    });
  }

  private static loadOutbox(): void {
    if (typeof window === 'undefined') return;
    try {
      const raw = localStorage.getItem(OUTBOX_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const op of parsed) {
          if (op?.key && op?.contentId && op?.reactionType && op?.userId) {
            this.pendingOutbox.set(op.key, op);
          }
        }
      }
    } catch { }
  }

  private static persistOutbox(): void {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(
        OUTBOX_STORAGE_KEY,
        JSON.stringify(Array.from(this.pendingOutbox.values()))
      );
    } catch { }
  }

  private static scheduleOutboxRetry(delayMs = 3_500): void {
    if (typeof window === 'undefined' || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.flushOutbox();
    }, delayMs);
  }

  private static async buildSyncHeaders(json = true): Promise<Record<string, string>> {
    const headers: Record<string, string> = {};
    if (json) headers['Content-Type'] = 'application/json';
    if (this.syncIdentity.userId) headers['x-user-id'] = this.syncIdentity.userId;
    if (this.syncIdentity.email) headers['x-user-email'] = this.syncIdentity.email;
    try {
      if (auth?.currentUser) {
        const token = await auth.currentUser.getIdToken();
        if (token) headers['Authorization'] = `Bearer ${token}`;
      }
    } catch { }
    return headers;
  }

  private static async pushReactionOp(op: PendingReactionOp): Promise<boolean> {
    if (typeof window === 'undefined') return false;
    try {
      const headers = await this.buildSyncHeaders(true);
      const res = await fetch('/api/social/reactions', {
        method: 'POST',
        headers,
        keepalive: true,
        body: JSON.stringify({
          contentId: op.contentId,
          contentKey: op.contentKey,
          reactionType: op.reactionType,
          userId: op.userId,
          userName: op.userName,
          contentType: op.contentType,
          contentTitle: op.contentTitle,
          active: op.active,
        }),
      });
      if (!res.ok) return false;
      const body = await res.json().catch(() => null);
      if (body?.ok) {
        if (typeof body.revision === 'number' && body.revision > this.lastServerRevision) {
          this.lastServerRevision = body.revision;
        }
        if (body.records && typeof body.records === 'object') {
          for (const [k, rec] of Object.entries(body.records as Record<string, ItemReactionStore>)) {
            this.store[this.normalizeKey(k)] = this.normalizeRecord(rec);
          }
          this.saveToStorage();
          this.notifyAllSubscribers();
        }
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  private static async flushOutbox(): Promise<void> {
    if (this.pendingOutbox.size === 0) return;
    const ops = Array.from(this.pendingOutbox.values());
    let anyFailed = false;
    for (const op of ops) {
      const ok = await this.pushReactionOp(op);
      if (ok) {
        // Only remove if no newer toggle replaced the same key while in flight
        const current = this.pendingOutbox.get(op.key);
        if (current && current.queuedAt === op.queuedAt) {
          this.pendingOutbox.delete(op.key);
        }
      } else {
        anyFailed = true;
      }
    }
    this.persistOutbox();
    if (anyFailed && this.pendingOutbox.size > 0) {
      this.scheduleOutboxRetry(4_000);
    }
  }

  public static async syncFromServer(force = false): Promise<void> {
    if (typeof window === 'undefined') return;
    if (this.isFetchingServer) {
      this.refetchQueued = true;
      return;
    }
    this.isFetchingServer = true;
    try {
      if (this.pendingOutbox.size > 0) {
        await this.flushOutbox();
      }
      const url =
        !force && this.lastServerRevision > 0
          ? `/api/social/reactions?rev=${this.lastServerRevision}`
          : '/api/social/reactions';
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) return;
      const body = await res.json().catch(() => null);
      this.lastSyncedAt = Date.now();
      if (!body?.ok || body.unchanged) return;

      if (typeof body.revision === 'number') {
        this.lastServerRevision = body.revision;
      }

      const serverReactions: Record<string, ItemReactionStore> =
        body.reactions && typeof body.reactions === 'object' ? body.reactions : {};

      // Auto-migrate any existing real local-only reactions once so historical browser clicks become global
      const localOnlyToMigrate: PendingReactionOp[] = [];
      for (const [k, localRec] of Object.entries(this.store)) {
        const normK = this.normalizeKey(k);
        if (!normK || serverReactions[normK] || this.migratedLegacyKeys.has(normK)) continue;
        this.migratedLegacyKeys.add(normK);
        for (const [uid, map] of Object.entries(localRec?.userReactions || {})) {
          if (!map || typeof map !== 'object') continue;
          for (const type of ALL_REACTION_TYPES) {
            if (map[type]) {
              const opKey = `${normK}::${uid}::${type}`;
              if (!this.pendingOutbox.has(opKey)) {
                localOnlyToMigrate.push({
                  key: opKey,
                  contentId: normK,
                  contentKey: localRec.contentKey,
                  reactionType: type,
                  userId: uid,
                  userName: localRec.reactorNames?.[uid],
                  contentType: localRec.contentType,
                  contentTitle: localRec.contentTitle,
                  active: true,
                  queuedAt: Date.now(),
                });
              }
            }
          }
        }
      }

      // Build authoritative store from server + overlay any still-pending local outbox ops
      const nextStore: Record<string, ItemReactionStore> = {};
      for (const [k, rec] of Object.entries(serverReactions)) {
        nextStore[this.normalizeKey(k)] = this.normalizeRecord(rec);
      }
      for (const op of this.pendingOutbox.values()) {
        this.applyOpToStore(nextStore, op);
      }

      const prevJson = JSON.stringify(this.store);
      const nextJson = JSON.stringify(nextStore);
      if (prevJson !== nextJson) {
        this.store = nextStore;
        this.saveToStorage();
        this.notifyAllSubscribers();
      }

      if (localOnlyToMigrate.length > 0) {
        for (const op of localOnlyToMigrate.slice(0, 40)) {
          this.pendingOutbox.set(op.key, op);
        }
        this.persistOutbox();
        void this.flushOutbox();
      }
    } catch {
      /* offline — keep serving cached local store */
    } finally {
      this.isFetchingServer = false;
      if (this.refetchQueued) {
        this.refetchQueued = false;
        void this.syncFromServer(true);
      }
    }
  }

  private static normalizeRecord(raw: any): ItemReactionStore {
    const userReactions: Record<string, Partial<Record<UniversalReactionType, boolean>>> = {};
    if (raw?.userReactions && typeof raw.userReactions === 'object') {
      for (const [uid, map] of Object.entries(raw.userReactions as Record<string, any>)) {
        if (!uid || !map || typeof map !== 'object') continue;
        const clean: Partial<Record<UniversalReactionType, boolean>> = {};
        let hasAny = false;
        for (const t of ALL_REACTION_TYPES) {
          if (map[t] === true) {
            clean[t] = true;
            hasAny = true;
          }
        }
        if (hasAny) userReactions[uid] = clean;
      }
    }

    const counts = {
      fire: 0,
      heart: 0,
      thumbs_up: 0,
      thumbs_down: 0,
      thumbs_up_dark: 0,
      thumbs_down_dark: 0,
      clap: 0,
      hundred: 0,
    };
    for (const map of Object.values(userReactions)) {
      for (const t of ALL_REACTION_TYPES) {
        if (map[t]) counts[t] += 1;
      }
    }

    return {
      id: typeof raw?.id === 'string' ? this.normalizeKey(raw.id) : undefined,
      contentKey: typeof raw?.contentKey === 'string' ? this.normalizeKey(raw.contentKey) : undefined,
      contentType: typeof raw?.contentType === 'string' ? raw.contentType : undefined,
      contentTitle: typeof raw?.contentTitle === 'string' ? raw.contentTitle : undefined,
      counts,
      userReactions,
      reactorNames:
        raw?.reactorNames && typeof raw.reactorNames === 'object' ? { ...raw.reactorNames } : {},
      updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : undefined,
    };
  }

  private static applyOpToStore(
    targetStore: Record<string, ItemReactionStore>,
    op: PendingReactionOp
  ): void {
    const normId = this.normalizeKey(op.contentId);
    const normKey = op.contentKey ? this.normalizeKey(op.contentKey) : '';
    const targets = [normId];
    if (normKey && normKey !== normId) targets.push(normKey);

    for (const tgt of targets) {
      if (!targetStore[tgt]) {
        targetStore[tgt] = this.normalizeRecord({ id: tgt });
      }
      const rec = targetStore[tgt];
      const nextEntry = { ...(rec.userReactions[op.userId] || {}) };
      if (op.active) {
        nextEntry[op.reactionType] = true;
        rec.userReactions[op.userId] = nextEntry;
        if (op.userName) {
          if (!rec.reactorNames) rec.reactorNames = {};
          rec.reactorNames[op.userId] = op.userName;
        }
      } else {
        delete nextEntry[op.reactionType];
        if (Object.keys(nextEntry).length === 0) {
          delete rec.userReactions[op.userId];
        } else {
          rec.userReactions[op.userId] = nextEntry;
        }
      }
      targetStore[tgt] = this.normalizeRecord({
        ...rec,
        contentKey: normKey || rec.contentKey,
        contentType: op.contentType || rec.contentType,
        contentTitle: op.contentTitle || rec.contentTitle,
        updatedAt: new Date().toISOString(),
      });
    }
  }

  private static reloadFromStorage(): void {
    if (typeof window === 'undefined') return;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        this.store = JSON.parse(raw);
      }
    } catch { }
  }

  private static saveToStorage(): void {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.store));
    } catch { }
  }

  private static normalizeKey(k: string): string {
    return (k || '').trim().toLowerCase();
  }

  private static stripPrefix(k: string): string {
    return this.normalizeKey(k).replace(/^(project|audiobook|podcast|song|album|video|media|playlist):/, '');
  }

  /**
   * Get global cloud-synced reactions for ANY content item or canonical key.
   * Deduplicates user IDs across matching contentId / contentKey records so counts
   * are always exact and visible to EVERY user (signed-in AND unauthenticated guests).
   */
  public static getReactions(
    contentId: string,
    userId: string = 'guest',
    _fallbackLikes: number = 0,
    contentKey?: string
  ): ContentReactions {
    this.initStore();

    const normId = this.normalizeKey(contentId);
    const normKey = contentKey ? this.normalizeKey(contentKey) : '';
    const strippedId = this.stripPrefix(normId);
    const strippedKey = normKey ? this.stripPrefix(normKey) : '';

    const matchingRecords: ItemReactionStore[] = [];
    if (this.store[normId]) matchingRecords.push(this.store[normId]);
    if (normKey && normKey !== normId && this.store[normKey]) {
      matchingRecords.push(this.store[normKey]);
    }

    // Cross-match canonical keys (e.g., song/album/playlist/project across pages)
    if (strippedId || strippedKey) {
      Object.entries(this.store).forEach(([k, rec]) => {
        if (!rec) return;
        const recKey = rec.contentKey ? this.normalizeKey(rec.contentKey) : '';
        const stripped = this.stripPrefix(k);
        const strippedRecKey = recKey ? this.stripPrefix(recKey) : '';
        const matches =
          (normKey && (k === normKey || recKey === normKey)) ||
          (strippedKey &&
            strippedKey.length >= 4 &&
            (stripped === strippedKey || strippedRecKey === strippedKey)) ||
          (strippedId &&
            strippedId.includes(':::') &&
            (stripped === strippedId || strippedRecKey === strippedId));
        if (matches && !matchingRecords.includes(rec)) {
          matchingRecords.push(rec);
        }
      });
    }

    // Merge unique user reactions + reactor names across matching records
    const mergedUsers: Record<string, Partial<Record<UniversalReactionType, boolean>>> = {};
    const mergedNames: Record<string, string> = {};

    for (const rec of matchingRecords) {
      if (rec.reactorNames) {
        for (const [uid, name] of Object.entries(rec.reactorNames)) {
          if (uid && name) mergedNames[uid] = name;
        }
      }
      for (const [uid, map] of Object.entries(rec.userReactions || {})) {
        if (!uid || !map) continue;
        if (!mergedUsers[uid]) mergedUsers[uid] = {};
        for (const t of ALL_REACTION_TYPES) {
          if (map[t]) mergedUsers[uid][t] = true;
        }
      }
    }

    const counts = {
      fire: 0,
      heart: 0,
      thumbs_up: 0,
      thumbs_down: 0,
      thumbs_up_dark: 0,
      thumbs_down_dark: 0,
      clap: 0,
      hundred: 0,
    };
    const reactorsByType: Partial<Record<UniversalReactionType, string[]>> = {};

    for (const [uid, map] of Object.entries(mergedUsers)) {
      const displayName = mergedNames[uid] || (uid.startsWith('visitor_') ? 'Listener' : 'Member');
      for (const t of ALL_REACTION_TYPES) {
        if (map[t]) {
          counts[t] += 1;
          if (!reactorsByType[t]) reactorsByType[t] = [];
          if (reactorsByType[t]!.length < 12) {
            reactorsByType[t]!.push(displayName);
          }
        }
      }
    }

    // Check active state for current actor (also match legacy 'guest' if visitorId just transitioned)
    const effectiveActor = mergedUsers[userId] || {};
    const hasFire = Boolean(effectiveActor.fire);
    const hasHeart = Boolean(effectiveActor.heart);
    const hasThumbsUp = Boolean(effectiveActor.thumbs_up);
    const hasThumbsDown = Boolean(effectiveActor.thumbs_down);
    const hasThumbsUpDark = Boolean(effectiveActor.thumbs_up_dark);
    const hasThumbsDownDark = Boolean(effectiveActor.thumbs_down_dark);
    const hasClap = Boolean(effectiveActor.clap);
    const hasHundred = Boolean(effectiveActor.hundred);

    const totalReactions =
      counts.fire +
      counts.heart +
      counts.thumbs_up +
      counts.thumbs_down +
      counts.thumbs_up_dark +
      counts.thumbs_down_dark +
      counts.clap +
      counts.hundred;

    return {
      fireCount: counts.fire,
      heartCount: counts.heart,
      thumbsUpCount: counts.thumbs_up,
      thumbsDownCount: counts.thumbs_down,
      thumbsUpDarkCount: counts.thumbs_up_dark,
      thumbsDownDarkCount: counts.thumbs_down_dark,
      clapCount: counts.clap,
      hundredCount: counts.hundred,
      totalReactions,
      hasFire,
      hasHeart,
      hasThumbsUp,
      hasThumbsDown,
      hasThumbsUpDark,
      hasThumbsDownDark,
      hasClap,
      hasHundred,
      reactorsByType,
    };
  }

  /**
   * Toggle any emoji reaction globally across the platform.
   * Updates optimistically in 0ms, broadcasts across tabs, AND persists to Firestore
   * via `/api/social/reactions` so every user & guest across every device sees it live.
   */
  public static toggleReaction(
    contentId: string,
    reactionType: UniversalReactionType,
    contentType: string = 'media',
    userId: string = 'guest',
    _fallbackLikes: number = 0,
    options?: {
      contentTitle?: string;
      userName?: string;
      userEmail?: string;
      contextLocation?: string;
      contentKey?: string;
    }
  ): ContentReactions {
    this.initStore();

    const effectiveUserId = userId === 'guest' ? this.getActorId() : userId;
    const normId = this.normalizeKey(contentId);
    const normKey = options?.contentKey ? this.normalizeKey(options.contentKey) : '';

    const current = this.getReactions(contentId, effectiveUserId, 0, options?.contentKey);
    let isCurrentlyActive = false;
    switch (reactionType) {
      case 'fire': isCurrentlyActive = current.hasFire; break;
      case 'heart': isCurrentlyActive = current.hasHeart; break;
      case 'thumbs_up': isCurrentlyActive = current.hasThumbsUp; break;
      case 'thumbs_down': isCurrentlyActive = current.hasThumbsDown; break;
      case 'thumbs_up_dark': isCurrentlyActive = current.hasThumbsUpDark; break;
      case 'thumbs_down_dark': isCurrentlyActive = current.hasThumbsDownDark; break;
      case 'clap': isCurrentlyActive = current.hasClap; break;
      case 'hundred': isCurrentlyActive = current.hasHundred; break;
    }

    const willBeActive = !isCurrentlyActive;

    // Log fire & heart telemetry for admin analytics
    if (reactionType === 'fire' || reactionType === 'heart') {
      try {
        EngagementMetricsService.recordInteraction({
          contentId: normId,
          contentTitle: options?.contentTitle,
          contentType,
          reactionType: reactionType as ReactionKind,
          action: willBeActive ? 'add' : 'remove',
          userId: effectiveUserId,
          userName: options?.userName,
          userEmail: options?.userEmail,
          contextLocation: options?.contextLocation || 'Platform Player',
        });
      } catch { }
    }

    const op: PendingReactionOp = {
      key: `${normId}::${effectiveUserId}::${reactionType}`,
      contentId: normId,
      contentKey: normKey || undefined,
      reactionType,
      userId: effectiveUserId,
      userName: options?.userName,
      contentType,
      contentTitle: options?.contentTitle,
      active: willBeActive,
      queuedAt: Date.now(),
    };

    // Optimistic 0ms local update
    this.applyOpToStore(this.store, op);
    this.saveToStorage();

    // Persist globally to server / Firestore via resilient outbox
    this.pendingOutbox.set(op.key, op);
    this.persistOutbox();
    void this.flushOutbox();

    // Sync positive reactions to user favorites
    try {
      let favCategory: FavoriteCategory = 'music';
      const ct = contentType.toLowerCase();
      if (ct.includes('video')) favCategory = 'videos';
      else if (ct.includes('playlist')) favCategory = 'playlists';
      else if (ct.includes('artist')) favCategory = 'artists';
      else if (ct.includes('producer')) favCategory = 'producers';
      else if (ct.includes('project')) favCategory = 'projects';
      else if (ct.includes('audiobook') || ct.includes('podcast')) favCategory = 'audiobooks';

      if (
        willBeActive &&
        (reactionType === 'fire' ||
          reactionType === 'heart' ||
          reactionType === 'thumbs_up' ||
          reactionType === 'thumbs_up_dark')
      ) {
        FavoritesService.addFavorite({ id: contentId, category: favCategory }, effectiveUserId);
      }
    } catch { }

    const result = this.getReactions(contentId, effectiveUserId, 0, options?.contentKey);

    // Notify all matching subscribers with their own actor identity
    this.notifyAllSubscribers();

    // Broadcast update across tabs in the same browser
    if (this.broadcastChannel) {
      try {
        this.broadcastChannel.postMessage({
          type: 'REACTION_UPDATED',
          contentId,
          contentKey: options?.contentKey,
          timestamp: Date.now(),
        });
      } catch { }
    }

    return result;
  }

  /**
   * Subscribe to real-time reaction updates for a specific content item or canonical key.
   * Each subscriber retains its own `userId` so cloud pushes preserve exact active highlights.
   */
  public static subscribe(
    contentId: string,
    listener: ReactionListener,
    contentKey?: string,
    userId: string = 'guest'
  ): () => void {
    this.initStore();
    const effectiveUserId = userId === 'guest' ? this.getActorId() : userId;
    const entry: SubscriberEntry = {
      contentId,
      contentKey,
      userId: effectiveUserId,
      listener,
    };
    this.subscribers.add(entry);

    return () => {
      this.subscribers.delete(entry);
    };
  }

  public static subscribeAll(listener: () => void): () => void {
    this.initStore();
    this.globalListeners.add(listener);
    return () => {
      this.globalListeners.delete(listener);
    };
  }

  private static notifyAllSubscribers(): void {
    this.subscribers.forEach((entry) => {
      try {
        const next = this.getReactions(entry.contentId, entry.userId, 0, entry.contentKey);
        entry.listener(next);
      } catch (e) {
        console.error('Error in reaction subscriber:', e);
      }
    });
    this.globalListeners.forEach((cb) => {
      try {
        cb();
      } catch { }
    });
  }
}
