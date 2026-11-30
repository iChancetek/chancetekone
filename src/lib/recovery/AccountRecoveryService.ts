/**
 * ChanceTEK One — Per-Account 30-Day Recovery Vault Service
 *
 * Captures EVERY deleted item on a per-account basis with a guaranteed 30-day retention window:
 * - Deleted Playlists (restores entire playlist + songs intact)
 * - Deleted Songs removed from a Playlist (restores song back to its playlist)
 * - Deleted Tracks, Videos, Audiobooks, Podcasts
 * - Deleted Comments, Listening History snapshots, and AI Memory Facts
 *
 * Automatically expires & purges items older than 30 days.
 * Persists per-account in localStorage AND syncs asynchronously to `/api/recovery` (Firestore).
 */

export const RECOVERY_RETENTION_DAYS = 30;
export const RECOVERY_RETENTION_MS = RECOVERY_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export type RecoverableItemKind =
  | 'playlist'
  | 'playlist-song'
  | 'track'
  | 'video'
  | 'audiobook'
  | 'podcast'
  | 'comment'
  | 'history'
  | 'memory';

export interface RecoverableDeletedItem {
  id: string;
  accountKey: string;
  kind: RecoverableItemKind;
  itemId: string;
  title: string;
  subtitle?: string;
  coverUrl?: string;
  deletedAt: string;
  expiresAt: string;
  /** Full serialized payload needed for 1-click restoration */
  payload: any;
  /** Optional parent context (e.g., playlistId/playlistName for a deleted playlist song) */
  parentId?: string;
  parentName?: string;
}

const STORAGE_PREFIX = 'chancetek_account_recovery_v1::';

export function resolveRecoveryAccountKey(userId?: string | null, email?: string | null): string {
  const cleanEmail = (email || '').toLowerCase().trim();
  if (cleanEmail) return `email:${cleanEmail}`;
  const cleanUid = (userId || '').trim();
  if (cleanUid && cleanUid !== 'guest') return `uid:${cleanUid}`;
  return 'guest';
}

export function getRecoveryDaysRemaining(item: RecoverableDeletedItem): number {
  const expMs = Date.parse(item.expiresAt);
  if (!Number.isFinite(expMs)) return RECOVERY_RETENTION_DAYS;
  const diff = expMs - Date.now();
  return Math.max(0, Math.ceil(diff / (24 * 60 * 60 * 1000)));
}

export class AccountRecoveryService {
  private static listeners = new Set<() => void>();

  private static storageKey(accountKey: string): string {
    return `${STORAGE_PREFIX}${accountKey}`;
  }

  private static notify() {
    this.listeners.forEach((fn) => {
      try {
        fn();
      } catch {}
    });
  }

  public static subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private static pruneExpired(items: RecoverableDeletedItem[]): RecoverableDeletedItem[] {
    const now = Date.now();
    return items.filter((item) => {
      const exp = Date.parse(item.expiresAt);
      return Number.isFinite(exp) ? exp > now : true;
    });
  }

  private static readLocal(accountKey: string): RecoverableDeletedItem[] {
    if (typeof window === 'undefined') return [];
    try {
      const raw = localStorage.getItem(this.storageKey(accountKey));
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const active = this.pruneExpired(parsed);
      if (active.length !== parsed.length) {
        localStorage.setItem(this.storageKey(accountKey), JSON.stringify(active));
      }
      return active.sort((a, b) => Date.parse(b.deletedAt) - Date.parse(a.deletedAt));
    } catch {
      return [];
    }
  }

  private static writeLocal(accountKey: string, items: RecoverableDeletedItem[]) {
    if (typeof window === 'undefined') return;
    try {
      const active = this.pruneExpired(items).slice(0, 250);
      localStorage.setItem(this.storageKey(accountKey), JSON.stringify(active));
    } catch {
      // ignore quota limits
    }
  }

  /**
   * Lists all non-expired deleted items (within 30 days) for an account.
   */
  public static getDeletedItems(userId?: string | null, email?: string | null): RecoverableDeletedItem[] {
    const key = resolveRecoveryAccountKey(userId, email);
    const primary = this.readLocal(key);
    // Also merge secondary uid bucket if user has both email and uid
    if (email && userId && userId !== 'guest') {
      const uidItems = this.readLocal(`uid:${userId.trim()}`);
      if (uidItems.length > 0) {
        const seen = new Set(primary.map((i) => i.id));
        const merged = [...primary, ...uidItems.filter((i) => !seen.has(i.id))].sort(
          (a, b) => Date.parse(b.deletedAt) - Date.parse(a.deletedAt)
        );
        return merged;
      }
    }
    return primary;
  }

  /**
   * Syncs 30-day deleted items from server/Firestore into local browser storage for cross-device recovery.
   */
  public static async syncFromServer(userId?: string | null, email?: string | null): Promise<RecoverableDeletedItem[]> {
    const accountKey = resolveRecoveryAccountKey(userId, email);
    if (typeof window === 'undefined' || accountKey === 'guest') {
      return this.getDeletedItems(userId, email);
    }

    try {
      const res = await fetch(
        `/api/recovery?accountKey=${encodeURIComponent(accountKey)}`,
        { cache: 'no-store' }
      );
      if (!res.ok) return this.getDeletedItems(userId, email);
      const json = await res.json();
      const remote: RecoverableDeletedItem[] = Array.isArray(json?.items) ? json.items : [];
      const local = this.readLocal(accountKey);

      const byId = new Map<string, RecoverableDeletedItem>();
      for (const item of [...remote, ...local]) {
        byId.set(item.id, item);
      }
      const merged = this.pruneExpired(Array.from(byId.values())).sort(
        (a, b) => Date.parse(b.deletedAt) - Date.parse(a.deletedAt)
      );
      this.writeLocal(accountKey, merged);
      this.notify();
      return merged;
    } catch {
      return this.getDeletedItems(userId, email);
    }
  }

  /**
   * Archives any deleted item into the user's 30-Day Account Recovery Vault.
   */
  public static archiveDeletedItem(params: {
    userId?: string | null;
    email?: string | null;
    kind: RecoverableItemKind;
    itemId: string;
    title: string;
    subtitle?: string;
    coverUrl?: string;
    payload: any;
    parentId?: string;
    parentName?: string;
  }): RecoverableDeletedItem {
    const accountKey = resolveRecoveryAccountKey(params.userId, params.email);
    const now = Date.now();
    const record: RecoverableDeletedItem = {
      id: `rec-${params.kind}-${now}-${Math.random().toString(36).slice(2, 7)}`,
      accountKey,
      kind: params.kind,
      itemId: String(params.itemId),
      title: String(params.title || 'Deleted Item'),
      subtitle: params.subtitle,
      coverUrl: params.coverUrl,
      deletedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + RECOVERY_RETENTION_MS).toISOString(),
      payload: params.payload,
      parentId: params.parentId,
      parentName: params.parentName,
    };

    const existing = this.readLocal(accountKey);
    const next = [record, ...existing];
    this.writeLocal(accountKey, next);
    this.notify();

    if (typeof window !== 'undefined' && accountKey !== 'guest') {
      void fetch('/api/recovery', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'archive', accountKey, item: record }),
      }).catch(() => {});
    }

    return record;
  }

  /**
   * Removes an item from the Recovery Vault (called after successful Restore or Permanent Delete).
   */
  public static removeFromVault(
    recoveryId: string,
    userId?: string | null,
    email?: string | null
  ): void {
    const keys = [resolveRecoveryAccountKey(userId, email)];
    if (email && userId && userId !== 'guest') {
      keys.push(`uid:${userId.trim()}`);
    }

    for (const key of keys) {
      const existing = this.readLocal(key);
      const filtered = existing.filter((i) => i.id !== recoveryId);
      if (filtered.length !== existing.length) {
        this.writeLocal(key, filtered);
      }
      if (typeof window !== 'undefined' && key !== 'guest') {
        void fetch('/api/recovery', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'purge', accountKey: key, recoveryId }),
        }).catch(() => {});
      }
    }
    this.notify();
  }
}

