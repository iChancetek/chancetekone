/**
 * ChanceTEK One — Voice Copilot Dual-Tier Conversational & Preference Memory
 *
 * Strictly separates:
 * - Short-Term Session Memory (active conversation turns, session notes, active playlist/mood)
 * - Long-Term Preference Memory (strictly user-scoped, permission-controlled, transparent, wipeable)
 *
 * Integrates seamlessly with ChanceTEK One's existing MemoryManager without duplicating accounts.
 * Never persists raw microphone audio recordings.
 */

'use client';

import { MemoryManager } from '@/lib/agents/memory';
import {
  CopilotConversationMessage,
  CopilotVoicePreferences,
  DEFAULT_COPILOT_VOICE_PREFS,
} from '@/types/voiceCopilot';

const PREFS_KEY_PREFIX = 'chancetek_voice_copilot_prefs_v1_';
const SESSION_KEY_PREFIX = 'chancetek_voice_copilot_session_v1_';
const LTM_CONSENT_PREFIX = 'chancetek_voice_copilot_ltm_v1_';

export interface CopilotSessionMemory {
  sessionId: string;
  messages: CopilotConversationMessage[];
  shortTermNotes: string[];
  activePlaylistId: string | null;
  activePlaylistName: string | null;
  updatedAt: string;
}

export interface CopilotLongTermSnapshot {
  allowLearning: boolean;
  favoriteGenres: string[];
  favoriteArtists: string[];
  vibeTags: string[];
  preferredBpmRange?: { min: number; max: number };
  explicitFacts: string[];
}

function safeUserKey(userId?: string | null): string {
  const clean = (userId || '').trim();
  return clean ? clean.replace(/[^a-zA-Z0-9._:@-]/g, '_') : 'guest';
}

export function loadVoiceCopilotPrefs(userId?: string | null): CopilotVoicePreferences {
  if (typeof window === 'undefined') return { ...DEFAULT_COPILOT_VOICE_PREFS };
  try {
    const raw = localStorage.getItem(`${PREFS_KEY_PREFIX}${safeUserKey(userId)}`);
    if (!raw) return { ...DEFAULT_COPILOT_VOICE_PREFS };
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_COPILOT_VOICE_PREFS,
      ...parsed,
    };
  } catch {
    return { ...DEFAULT_COPILOT_VOICE_PREFS };
  }
}

export function saveVoiceCopilotPrefs(
  userId: string | null | undefined,
  prefs: CopilotVoicePreferences
): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(`${PREFS_KEY_PREFIX}${safeUserKey(userId)}`, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota issues
  }
}

export function loadCopilotSessionMemory(userId?: string | null): CopilotSessionMemory {
  const fallback: CopilotSessionMemory = {
    sessionId: `vc_sess_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    messages: [],
    shortTermNotes: [],
    activePlaylistId: null,
    activePlaylistName: null,
    updatedAt: new Date().toISOString(),
  };
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = sessionStorage.getItem(`${SESSION_KEY_PREFIX}${safeUserKey(userId)}`);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return fallback;
    return {
      ...fallback,
      ...parsed,
      messages: Array.isArray(parsed.messages) ? parsed.messages.slice(-40) : [],
      shortTermNotes: Array.isArray(parsed.shortTermNotes) ? parsed.shortTermNotes.slice(-10) : [],
    };
  } catch {
    return fallback;
  }
}

export function saveCopilotSessionMemory(
  userId: string | null | undefined,
  session: CopilotSessionMemory
): void {
  if (typeof window === 'undefined') return;
  try {
    const trimmed: CopilotSessionMemory = {
      ...session,
      messages: session.messages.slice(-30),
      shortTermNotes: session.shortTermNotes.slice(-10),
      updatedAt: new Date().toISOString(),
    };
    sessionStorage.setItem(`${SESSION_KEY_PREFIX}${safeUserKey(userId)}`, JSON.stringify(trimmed));
  } catch {
    // Ignore sessionStorage errors
  }
}

export function clearCopilotSessionMemory(userId?: string | null): CopilotSessionMemory {
  if (typeof window !== 'undefined') {
    try {
      sessionStorage.removeItem(`${SESSION_KEY_PREFIX}${safeUserKey(userId)}`);
    } catch {}
  }
  return loadCopilotSessionMemory(userId);
}

export function loadCopilotLongTermMemory(
  userId: string | null | undefined,
  userName: string | undefined,
  allowLearning: boolean
): CopilotLongTermSnapshot {
  if (!allowLearning || typeof window === 'undefined') {
    return {
      allowLearning: false,
      favoriteGenres: [],
      favoriteArtists: [],
      vibeTags: [],
      explicitFacts: [],
    };
  }

  // Merge user-scoped Voice Copilot preferences with ChanceTEK One's MemoryManager LTM
  const uid = safeUserKey(userId);
  const baseLtm = MemoryManager.getLongTermMemory(uid, userName);
  let custom: Partial<CopilotLongTermSnapshot> = {};
  try {
    const raw = localStorage.getItem(`${LTM_CONSENT_PREFIX}${uid}`);
    if (raw) custom = JSON.parse(raw);
  } catch {}

  return {
    allowLearning: true,
    favoriteGenres: Array.from(
      new Set([...(custom.favoriteGenres || []), ...(baseLtm.tasteProfile?.favoriteGenres || [])])
    ).slice(0, 12),
    favoriteArtists: Array.from(
      new Set([...(custom.favoriteArtists || []), ...(baseLtm.tasteProfile?.favoriteArtists || [])])
    ).slice(0, 12),
    vibeTags: Array.from(
      new Set([...(custom.vibeTags || []), ...(baseLtm.tasteProfile?.vibeTags || [])])
    ).slice(0, 12),
    preferredBpmRange: baseLtm.tasteProfile?.bpmSweetSpot
      ? {
          min: baseLtm.tasteProfile.bpmSweetSpot.min,
          max: baseLtm.tasteProfile.bpmSweetSpot.max,
        }
      : undefined,
    explicitFacts: Array.from(
      new Set([
        ...(custom.explicitFacts || []),
        ...(baseLtm.explicitFacts || []).map((f) => f.fact),
      ])
    ).slice(0, 12),
  };
}

export function applyCopilotMemoryUpdates(
  userId: string | null | undefined,
  userName: string | undefined,
  allowLearning: boolean,
  updates?: {
    learnedGenres?: string[];
    learnedArtists?: string[];
    learnedVibes?: string[];
    explicitFact?: string;
  }
): void {
  if (!allowLearning || !updates || typeof window === 'undefined') return;
  const uid = safeUserKey(userId);
  const current = loadCopilotLongTermMemory(uid, userName, true);

  const next: CopilotLongTermSnapshot = {
    allowLearning: true,
    favoriteGenres: Array.from(
      new Set([...(updates.learnedGenres || []), ...current.favoriteGenres])
    ).slice(0, 12),
    favoriteArtists: Array.from(
      new Set([...(updates.learnedArtists || []), ...current.favoriteArtists])
    ).slice(0, 12),
    vibeTags: Array.from(
      new Set([...(updates.learnedVibes || []), ...current.vibeTags])
    ).slice(0, 12),
    preferredBpmRange: current.preferredBpmRange,
    explicitFacts: updates.explicitFact
      ? Array.from(new Set([updates.explicitFact, ...current.explicitFacts])).slice(0, 12)
      : current.explicitFacts,
  };

  try {
    localStorage.setItem(`${LTM_CONSENT_PREFIX}${uid}`, JSON.stringify(next));
    // Also mirror into ChanceTEK One's MemoryManager so both assistants share unified taste DNA
    const ltm = MemoryManager.getLongTermMemory(uid, userName);
    ltm.tasteProfile.favoriteGenres = next.favoriteGenres;
    ltm.tasteProfile.favoriteArtists = next.favoriteArtists;
    ltm.tasteProfile.vibeTags = next.vibeTags;
    if (updates.explicitFact) {
      MemoryManager.addExplicitFact(updates.explicitFact, 'preference', uid, 'user_stated');
    } else {
      MemoryManager.saveLongTermMemory(ltm);
    }
  } catch {
    // Non-fatal
  }
}

export function clearCopilotLongTermMemory(userId?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(`${LTM_CONSENT_PREFIX}${safeUserKey(userId)}`);
  } catch {}
}

