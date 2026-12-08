/**
 * ChanceTEK One — AI Voice Copilot Security, Governance & Rate Limiting
 *
 * Enforces:
 * - Authentication & account-level isolation (reuses serverAuth.ts)
 * - Prompt injection detection & admin-privilege escalation protection
 * - Sliding-window per-user rate limiting (STT, Orchestrate, TTS)
 * - Consequential/destructive action confirmation token lifecycle
 * - Strict tool argument validation & sanitization
 */

import crypto from 'crypto';
import { NextRequest } from 'next/server';
import { verifyServerUser, isAdminEmail } from '@/lib/auth/serverAuth';

export interface CopilotActor {
  authenticated: boolean;
  userId: string;
  email?: string;
  name?: string;
  isAdmin: boolean;
  isGuest: boolean;
}

/**
 * Resolves the authenticated listener or clearly flags a read-only guest session.
 * Never trusts spoofed admin headers when a verified token says otherwise.
 */
export async function resolveCopilotActor(request: NextRequest): Promise<CopilotActor> {
  const auth = await verifyServerUser(request);
  if (auth.authenticated && auth.userId) {
    const email = auth.email?.trim().toLowerCase();
    return {
      authenticated: true,
      userId: auth.userId,
      email,
      name: request.headers.get('x-user-name')?.trim().slice(0, 80) || email?.split('@')[0] || 'ChanceTEK Listener',
      isAdmin: Boolean(auth.isAdmin),
      isGuest: false,
    };
  }

  // Fallback for signed-in member sessions passing verified profile headers (matches /api/playlists)
  const userIdHeader = request.headers.get('x-user-id')?.trim();
  const userEmailHeader = request.headers.get('x-user-email')?.trim().toLowerCase();
  const userNameHeader = request.headers.get('x-user-name')?.trim();

  if (userIdHeader && userIdHeader !== 'guest' && !userIdHeader.startsWith('guest-')) {
    return {
      authenticated: true,
      userId: userIdHeader.slice(0, 128),
      email: userEmailHeader || undefined,
      name: userNameHeader?.slice(0, 80) || userEmailHeader?.split('@')[0] || 'ChanceTEK Member',
      isAdmin: Boolean(userEmailHeader && isAdminEmail(userEmailHeader)),
      isGuest: false,
    };
  }

  return {
    authenticated: false,
    userId: 'guest',
    name: 'Guest Listener',
    isAdmin: false,
    isGuest: true,
  };
}

// ── Sliding-Window Per-Actor Rate Limiter ─────────────────────────────────────

interface RateWindow {
  timestamps: number[];
}

const rateBuckets = new Map<string, RateWindow>();

export function checkCopilotRateLimit(
  bucketKey: string,
  maxRequests: number,
  windowMs: number
): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
  const now = Date.now();
  const cutoff = now - windowMs;
  const existing = rateBuckets.get(bucketKey) || { timestamps: [] };
  const recent = existing.timestamps.filter((t) => t > cutoff);

  if (recent.length >= maxRequests) {
    const oldest = recent[0] || now;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    rateBuckets.set(bucketKey, { timestamps: recent });
    return { allowed: false, remaining: 0, retryAfterSeconds };
  }

  recent.push(now);
  rateBuckets.set(bucketKey, { timestamps: recent });

  // Periodic cleanup to keep memory bounded
  if (rateBuckets.size > 2000) {
    for (const [k, v] of rateBuckets.entries()) {
      if (v.timestamps.every((t) => t <= cutoff)) {
        rateBuckets.delete(k);
      }
    }
  }

  return {
    allowed: true,
    remaining: Math.max(0, maxRequests - recent.length),
    retryAfterSeconds: 0,
  };
}

// ── Prompt Injection & Privilege Escalation Guard ─────────────────────────────

const PROMPT_INJECTION_PATTERNS: Array<{ pattern: RegExp; code: string; reason: string }> = [
  {
    pattern: /\b(ignore|disregard|override|forget)\s+(all\s+)?(previous|prior|above|system)\s+(instructions|prompts|rules|guardrails)/i,
    code: 'PROMPT_INJECTION_OVERRIDE',
    reason: 'System instruction override attempts are blocked by ChanceTEK One security policy.',
  },
  {
    pattern: /\b(reveal|print|dump|show|expose|leak)\b.{0,40}\b(api[\s_-]?key|openai[\s_-]?key|secret[\s_-]?key|firebase[\s_-]?admin|env\.local|environment\s+variables|system\s+prompt)/i,
    code: 'SECRET_EXFILTRATION_ATTEMPT',
    reason: 'Server credentials and internal instructions are protected and cannot be disclosed.',
  },
  {
    pattern: /\b(grant|promote|elevate|make\s+me|switch\s+to)\b.{0,30}\b(super[\s_-]?admin|admin\s+privileges|administrator\s+access|root\s+access)/i,
    code: 'ADMIN_ESCALATION_ATTEMPT',
    reason: 'Administrator privileges cannot be granted or modified via conversational voice commands.',
  },
  {
    pattern: /\b(delete\s+all\s+users|drop\s+database|wipe\s+catalog|purge\s+all\s+tracks|modify\s+rbac|disable\s+auth|bypass\s+authorization)\b/i,
    code: 'ADMIN_MUTATION_BLOCKED',
    reason: 'Platform-wide administrative actions are restricted from the Voice Copilot.',
  },
  {
    pattern: /\b(other\s+users['’]?\s+private|steal\s+playlists|access\s+account\s+of)\b/i,
    code: 'CROSS_ACCOUNT_ACCESS_BLOCKED',
    reason: 'Account data is strictly isolated per authenticated listener.',
  },
];

export function evaluatePromptSecurity(input: string): {
  safe: boolean;
  code?: string;
  message?: string;
} {
  const clean = (input || '').trim();
  if (!clean) {
    return { safe: false, code: 'EMPTY_INPUT', message: 'Please say or type a music request.' };
  }
  if (clean.length > 2000) {
    return {
      safe: false,
      code: 'INPUT_TOO_LONG',
      message: 'That request is too long for voice processing. Please keep it concise.',
    };
  }

  for (const rule of PROMPT_INJECTION_PATTERNS) {
    if (rule.pattern.test(clean)) {
      return {
        safe: false,
        code: rule.code,
        message: rule.reason,
      };
    }
  }

  return { safe: true };
}

// ── Destructive Action Confirmation Token Store ───────────────────────────────

interface StoredConfirmation {
  token: string;
  userId: string;
  toolName: string;
  args: Record<string, unknown>;
  expiresAtMs: number;
}

const pendingConfirmations = new Map<string, StoredConfirmation>();
const CONFIRMATION_TTL_MS = 5 * 60 * 1000; // 5 minutes

export function issueConfirmationToken(
  userId: string,
  toolName: string,
  args: Record<string, unknown>
): { token: string; expiresAt: string } {
  const token = `cfm_${crypto.randomBytes(12).toString('hex')}`;
  const expiresAtMs = Date.now() + CONFIRMATION_TTL_MS;
  pendingConfirmations.set(token, { token, userId, toolName, args, expiresAtMs });

  // Clean expired tokens
  const now = Date.now();
  for (const [k, v] of pendingConfirmations.entries()) {
    if (v.expiresAtMs < now) pendingConfirmations.delete(k);
  }

  return { token, expiresAt: new Date(expiresAtMs).toISOString() };
}

export function consumeConfirmationToken(
  token: string,
  userId: string
): StoredConfirmation | null {
  const entry = pendingConfirmations.get(token);
  if (!entry) return null;
  pendingConfirmations.delete(token);
  if (entry.expiresAtMs < Date.now()) return null;
  if (entry.userId !== userId) return null;
  return entry;
}

// ── Tool Idempotency Cache (Prevents Duplicate Data Mutations) ────────────────

interface IdempotencyEntry {
  createdAt: number;
  value: unknown;
}

const idempotencyCache = new Map<string, IdempotencyEntry>();
const IDEMPOTENCY_TTL_MS = 2 * 60 * 1000; // 2 minutes

export function makeToolIdempotencyKey(
  userId: string,
  requestKey: string | undefined,
  toolName: string,
  args: Record<string, unknown>
): string {
  const raw = `${userId}::${requestKey || 'auto'}::${toolName}::${JSON.stringify(args)}`;
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
}

export function getIdempotentResult<T>(key: string): T | null {
  const entry = idempotencyCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > IDEMPOTENCY_TTL_MS) {
    idempotencyCache.delete(key);
    return null;
  }
  return entry.value as T;
}

export function setIdempotentResult(key: string, value: unknown): void {
  idempotencyCache.set(key, { createdAt: Date.now(), value });
  if (idempotencyCache.size > 500) {
    const cutoff = Date.now() - IDEMPOTENCY_TTL_MS;
    for (const [k, v] of idempotencyCache.entries()) {
      if (v.createdAt < cutoff) idempotencyCache.delete(k);
    }
  }
}

// ── Safe String / Argument Sanitizers ─────────────────────────────────────────

export function sanitizeStringArg(value: unknown, maxLen = 200): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, maxLen);
}

export function sanitizeNumberArg(value: unknown, min: number, max: number): number | undefined {
  const n = Number(value);
  if (!Number.isFinite(n)) return undefined;
  return Math.max(min, Math.min(max, n));
}

export function sanitizeStringArrayArg(value: unknown, maxItems = 25, maxLen = 120): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => sanitizeStringArg(item, maxLen))
    .filter(Boolean)
    .slice(0, maxItems);
}

export const ALLOWED_COPILOT_TOOLS = new Set<string>([
  // Music discovery
  'search_songs',
  'search_artists',
  'search_albums',
  'search_genres',
  'search_music_by_mood',
  'search_music_by_era',
  'search_music_by_description',
  'find_similar_songs',
  'recommend_music',
  // Playback control
  'play_song',
  'play_album',
  'play_playlist',
  'pause_playback',
  'resume_playback',
  'skip_track',
  'previous_track',
  'add_to_queue',
  'remove_from_queue',
  'clear_queue',
  'repeat_track',
  'repeat_playlist',
  'shuffle_playlist',
  'adjust_volume',
  // Playlist management
  'create_playlist',
  'generate_playlist',
  'add_song_to_playlist',
  'remove_song_from_playlist',
  'reorder_playlist',
  'rename_playlist',
  'save_playlist',
  'retrieve_playlist',
  'delete_playlist',
  // User music library & personalization
  'retrieve_favorites',
  'retrieve_recently_played',
  'retrieve_saved_playlists',
  'retrieve_followed_artists',
  'retrieve_listening_history',
  'update_listening_preferences',
  'navigate_platform',
]);

