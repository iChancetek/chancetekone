'use client';

import React, { useState, useEffect, useRef } from 'react';
import { Share2, Check, SmilePlus } from 'lucide-react';
import { MediaType } from '@/types/media';
import {
  ReactionService,
  ContentReactions,
  UniversalReactionType,
} from '@/lib/social/ReactionService';
import { useAuth } from '@/lib/auth/AuthContext';
import { UniversalShareModal } from '@/components/social/UniversalShareModal';
import { FavoriteButton } from '@/components/social/FavoriteButton';
import { FavoriteCategory } from '@/lib/favorites/FavoritesService';
import { ShareContentType } from '@/lib/sharing/shareMetadataService';

interface ReactionButtonsProps {
  contentId: string;
  contentKey?: string;
  contentType: MediaType | 'album' | 'artist' | 'playlist' | 'project' | 'podcast' | string;
  contentTitle?: string;
  contextLocation?: string;
  initialLikes?: number;
  initialDislikes?: number;
  variant?: 'standard' | 'compact' | 'minimal';
  showShare?: boolean;
}

interface EmojiMeta {
  type: UniversalReactionType;
  emoji: string;
  label: string;
  shortLabel?: string;
  activeClass: string;
  populatedClass: string;
  idleClass: string;
  countTextClass: string;
}

const EMOJI_META_LIST: EmojiMeta[] = [
  {
    type: 'fire',
    emoji: '🔥',
    label: 'Fire',
    shortLabel: 'Fire',
    activeClass:
      'bg-gradient-to-r from-amber-500/30 via-orange-500/25 to-red-500/25 text-amber-300 border-amber-400 shadow-[0_0_16px_rgba(245,158,11,0.4)]',
    populatedClass:
      'bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border-amber-400/45 shadow-[0_0_10px_rgba(245,158,11,0.18)]',
    idleClass:
      'bg-white/5 hover:bg-white/10 text-neutral-300 hover:text-amber-300 border-white/10 hover:border-amber-400/40',
    countTextClass: 'text-amber-300',
  },
  {
    type: 'heart',
    emoji: '❤️',
    label: 'Love',
    shortLabel: 'Love',
    activeClass:
      'bg-gradient-to-r from-rose-500/30 via-pink-500/25 to-red-500/25 text-rose-300 border-rose-400 shadow-[0_0_16px_rgba(244,63,94,0.4)]',
    populatedClass:
      'bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 border-rose-400/45 shadow-[0_0_10px_rgba(244,63,94,0.18)]',
    idleClass:
      'bg-white/5 hover:bg-white/10 text-neutral-300 hover:text-rose-300 border-white/10 hover:border-rose-400/40',
    countTextClass: 'text-rose-300',
  },
  {
    type: 'thumbs_up_dark',
    emoji: '👍🏿',
    label: 'Black Thumbs Up',
    activeClass:
      'bg-amber-500/30 text-amber-200 border-amber-400 shadow-[0_0_14px_rgba(245,158,11,0.35)]',
    populatedClass:
      'bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border-amber-400/40',
    idleClass:
      'bg-white/5 hover:bg-white/10 text-neutral-300 hover:text-amber-300 border-white/10',
    countTextClass: 'text-amber-200',
  },
  {
    type: 'thumbs_down_dark',
    emoji: '👎🏿',
    label: 'Black Thumbs Down',
    activeClass:
      'bg-neutral-700/90 text-white border-neutral-400 shadow-md',
    populatedClass:
      'bg-neutral-800/80 hover:bg-neutral-700/80 text-neutral-200 border-neutral-500/60',
    idleClass:
      'bg-white/5 hover:bg-white/10 text-neutral-400 hover:text-white border-white/10',
    countTextClass: 'text-neutral-200',
  },
  {
    type: 'thumbs_up',
    emoji: '👍',
    label: 'Thumbs Up',
    activeClass:
      'bg-sky-500/30 text-sky-200 border-sky-400 shadow-[0_0_14px_rgba(56,189,248,0.35)]',
    populatedClass:
      'bg-sky-500/15 hover:bg-sky-500/25 text-sky-200 border-sky-400/45',
    idleClass:
      'bg-white/5 hover:bg-white/10 text-neutral-300 hover:text-sky-300 border-white/10',
    countTextClass: 'text-sky-300',
  },
  {
    type: 'thumbs_down',
    emoji: '👎',
    label: 'Thumbs Down',
    activeClass:
      'bg-neutral-700/90 text-white border-neutral-400 shadow-md',
    populatedClass:
      'bg-neutral-800/80 hover:bg-neutral-700/80 text-neutral-200 border-neutral-500/60',
    idleClass:
      'bg-white/5 hover:bg-white/10 text-neutral-400 hover:text-white border-white/10',
    countTextClass: 'text-neutral-200',
  },
  {
    type: 'clap',
    emoji: '👏',
    label: 'Applause',
    activeClass:
      'bg-purple-500/30 text-purple-200 border-purple-400 shadow-[0_0_14px_rgba(168,85,247,0.35)]',
    populatedClass:
      'bg-purple-500/15 hover:bg-purple-500/25 text-purple-200 border-purple-400/45',
    idleClass:
      'bg-white/5 hover:bg-white/10 text-neutral-300 hover:text-purple-300 border-white/10',
    countTextClass: 'text-purple-200',
  },
  {
    type: 'hundred',
    emoji: '💯',
    label: 'Hundred',
    activeClass:
      'bg-gradient-to-r from-amber-500/30 to-yellow-500/25 text-brand-gold border-brand-gold shadow-[0_0_14px_rgba(245,195,68,0.4)]',
    populatedClass:
      'bg-brand-gold/15 hover:bg-brand-gold/25 text-brand-gold border-brand-gold/45',
    idleClass:
      'bg-white/5 hover:bg-white/10 text-neutral-300 hover:text-brand-gold border-white/10',
    countTextClass: 'text-brand-gold',
  },
];

function getReactionStat(
  reactions: ContentReactions,
  type: UniversalReactionType
): { count: number; active: boolean } {
  switch (type) {
    case 'fire':
      return { count: reactions.fireCount, active: reactions.hasFire };
    case 'heart':
      return { count: reactions.heartCount, active: reactions.hasHeart };
    case 'thumbs_up_dark':
      return { count: reactions.thumbsUpDarkCount, active: reactions.hasThumbsUpDark };
    case 'thumbs_down_dark':
      return { count: reactions.thumbsDownDarkCount, active: reactions.hasThumbsDownDark };
    case 'thumbs_up':
      return { count: reactions.thumbsUpCount, active: reactions.hasThumbsUp };
    case 'thumbs_down':
      return { count: reactions.thumbsDownCount, active: reactions.hasThumbsDown };
    case 'clap':
      return { count: reactions.clapCount, active: reactions.hasClap };
    case 'hundred':
      return { count: reactions.hundredCount, active: reactions.hasHundred };
  }
}

function buildReactionTooltip(meta: EmojiMeta, count: number, reactors?: string[]): string {
  if (count <= 0) return `React with ${meta.label} ${meta.emoji}`;
  const names = (reactors || []).filter(Boolean);
  if (names.length === 0) {
    return `${meta.emoji} ${meta.label} · ${count} ${count === 1 ? 'reaction' : 'reactions'}`;
  }
  const shown = names.slice(0, 3).join(', ');
  const overflow = count - Math.min(count, 3);
  return `${meta.emoji} ${meta.label} · ${shown}${overflow > 0 ? ` +${overflow} more` : ''}`;
}

export const ReactionButtons: React.FC<ReactionButtonsProps> = ({
  contentId,
  contentKey,
  contentType,
  contentTitle,
  contextLocation = 'Platform Surface',
  initialLikes = 0,
  variant = 'standard',
  showShare = true,
}) => {
  const { profile, user } = useAuth();
  const actorId = ReactionService.getActorId(profile?.id, user?.uid);
  const userName =
    profile?.name ||
    user?.displayName ||
    profile?.email?.split('@')[0] ||
    user?.email?.split('@')[0] ||
    'Listener';

  const [reactions, setReactions] = useState<ContentReactions>({
    fireCount: 0,
    heartCount: 0,
    thumbsUpCount: 0,
    thumbsDownCount: 0,
    thumbsUpDarkCount: 0,
    thumbsDownDarkCount: 0,
    clapCount: 0,
    hundredCount: 0,
    totalReactions: 0,
    hasFire: false,
    hasHeart: false,
    hasThumbsUp: false,
    hasThumbsDown: false,
    hasThumbsUpDark: false,
    hasThumbsDownDark: false,
    hasClap: false,
    hasHundred: false,
  });

  const [copied] = useState(false);
  const [animatingEmoji, setAnimatingEmoji] = useState<UniversalReactionType | null>(null);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const current = ReactionService.getReactions(contentId, actorId, initialLikes, contentKey);
    setReactions(current);

    const unsubscribe = ReactionService.subscribe(
      contentId,
      (updated) => {
        setReactions(updated);
      },
      contentKey,
      actorId
    );

    return () => unsubscribe();
  }, [contentId, actorId, initialLikes, contentKey]);

  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setShowEmojiPicker(false);
      }
    };
    if (showEmojiPicker) {
      document.addEventListener('mousedown', handleOutsideClick);
    }
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [showEmojiPicker]);

  const handleToggle = (type: UniversalReactionType, e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    setAnimatingEmoji(type);
    setTimeout(() => setAnimatingEmoji(null), 600);

    const updated = ReactionService.toggleReaction(
      contentId,
      type,
      contentType,
      actorId,
      0,
      {
        contentTitle,
        userName,
        userEmail: profile?.email || user?.email || undefined,
        contextLocation,
        contentKey,
      }
    );
    setReactions(updated);
    setShowEmojiPicker(false);
  };

  const mappedShareType: ShareContentType =
    contentType === 'music'
      ? 'song'
      : contentType === 'video'
        ? 'video'
        : contentType === 'podcast'
          ? 'podcast'
          : contentType === 'audiobook'
            ? 'audiobook'
            : contentType === 'book'
              ? 'book'
              : contentType === 'merch'
                ? 'merch'
                : contentType === 'producer'
                  ? 'producer'
                  : contentType === 'artist'
                    ? 'artist'
                    : contentType === 'album' || contentType === 'project'
                      ? 'album'
                      : contentType === 'playlist'
                        ? 'playlist'
                        : 'song';

  const mappedFavoriteCategory: FavoriteCategory =
    contentType === 'album'
      ? 'albums'
      : contentType === 'artist'
        ? 'artists'
        : contentType === 'video'
          ? 'videos'
          : contentType === 'audiobook' || contentType === 'book'
            ? 'audiobooks'
            : contentType === 'podcast'
              ? 'podcasts'
              : contentType === 'playlist'
                ? 'playlists'
                : contentType === 'producer'
                  ? 'producers'
                  : contentType === 'project'
                    ? 'projects'
                    : 'music';

  const handleShare = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setShowShareModal(true);
  };

  const renderEmojiPopover = (sizeClass: string) => (
    <div
      ref={pickerRef}
      data-emoji-popover="true"
      className="absolute bottom-full right-0 mb-2 p-2 rounded-2xl bg-neutral-900/98 border border-brand-gold/40 shadow-2xl backdrop-blur-xl flex items-center gap-1 z-50 animate-in fade-in zoom-in-95 duration-150"
    >
      {EMOJI_META_LIST.map((item) => {
        const { count, active } = getReactionStat(reactions, item.type);
        return (
          <button
            key={item.type}
            type="button"
            onClick={(e) => handleToggle(item.type, e)}
            className={`relative ${sizeClass} rounded-xl transition-all hover:scale-125 cursor-pointer flex items-center gap-1 ${
              active
                ? 'bg-brand-gold/25 ring-1 ring-brand-gold'
                : count > 0
                  ? 'bg-white/10 ring-1 ring-white/20 hover:bg-white/20'
                  : 'hover:bg-white/15'
            }`}
            title={buildReactionTooltip(item, count, reactions.reactorsByType?.[item.type])}
          >
            <span>{item.emoji}</span>
            {count > 0 && (
              <span className="text-[10px] font-mono font-black text-brand-gold leading-none">
                {count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );

  // =========================================================================
  // 1. MINIMAL VARIANT (Track rows, playlist rows, compact list items)
  // Always shows Fire + Heart, plus EVERY other emoji anyone has selected!
  // =========================================================================
  if (variant === 'minimal') {
    const visibleMinimal = EMOJI_META_LIST.filter((meta) => {
      const { count, active } = getReactionStat(reactions, meta.type);
      return meta.type === 'fire' || meta.type === 'heart' || count > 0 || active;
    });

    return (
      <div
        data-reaction-group="true"
        className="relative flex items-center gap-1 flex-wrap"
        onClick={(e) => e.stopPropagation()}
      >
        {visibleMinimal.map((meta) => {
          const { count, active } = getReactionStat(reactions, meta.type);
          const stateClass = active
            ? `${meta.activeClass} border`
            : count > 0
              ? `${meta.populatedClass} border`
              : `${meta.idleClass} border border-transparent`;
          return (
            <button
              key={meta.type}
              type="button"
              data-reaction-pill="true"
              data-reaction-active={active ? 'true' : undefined}
              onClick={(e) => handleToggle(meta.type, e)}
              className={`flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-full transition-all cursor-pointer ${stateClass}`}
              title={buildReactionTooltip(meta, count, reactions.reactorsByType?.[meta.type])}
            >
              <span
                className={`text-xs ${animatingEmoji === meta.type ? 'scale-125 animate-bounce' : ''}`}
              >
                {meta.emoji}
              </span>
              <span
                className={`font-mono text-[11px] font-bold ${
                  count > 0 || active ? meta.countTextClass : 'text-neutral-400'
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}

        {/* Quick Popover Trigger for full emoji menu */}
        <div className="relative">
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setShowEmojiPicker((p) => !p);
            }}
            className="p-1 rounded-full text-neutral-400 hover:text-brand-gold hover:bg-white/10 transition-colors cursor-pointer"
            title="Add emoji reaction (🔥 ❤️ 👍🏿 👎🏿 👍 👎 👏 💯)"
          >
            <SmilePlus className="w-3.5 h-3.5" />
          </button>

          {showEmojiPicker && renderEmojiPopover('p-1.5 text-sm')}
        </div>
      </div>
    );
  }

  // =========================================================================
  // 2. COMPACT VARIANT (Cards, slides, headers, grid items)
  // Always shows core 4 + EVERY extra emoji anyone has selected!
  // =========================================================================
  if (variant === 'compact') {
    const visibleCompact = EMOJI_META_LIST.filter((meta) => {
      const { count, active } = getReactionStat(reactions, meta.type);
      const isCore =
        meta.type === 'fire' ||
        meta.type === 'heart' ||
        meta.type === 'thumbs_up_dark' ||
        meta.type === 'thumbs_down_dark';
      return isCore || count > 0 || active;
    });

    return (
      <div
        data-reaction-group="true"
        className="relative flex items-center gap-1.5 flex-wrap"
        onClick={(e) => e.stopPropagation()}
      >
        {visibleCompact.map((meta) => {
          const { count, active } = getReactionStat(reactions, meta.type);
          const stateClass = active
            ? `${meta.activeClass} border`
            : count > 0
              ? `${meta.populatedClass} border`
              : `bg-black/60 hover:bg-white/10 text-neutral-300 border border-white/10`;
          return (
            <button
              key={meta.type}
              type="button"
              data-reaction-pill="true"
              data-reaction-active={active ? 'true' : undefined}
              onClick={(e) => handleToggle(meta.type, e)}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold transition-all cursor-pointer ${stateClass}`}
              title={buildReactionTooltip(meta, count, reactions.reactorsByType?.[meta.type])}
            >
              <span
                className={`transition-transform duration-200 ${
                  animatingEmoji === meta.type ? 'scale-150 animate-pulse' : ''
                }`}
              >
                {meta.emoji}
              </span>
              <span
                className={`font-mono text-[11px] font-bold ${
                  count > 0 || active ? meta.countTextClass : 'text-neutral-300'
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}

        {/* Emoji picker trigger */}
        <div className="relative">
          <button
            type="button"
            data-reaction-pill="true"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setShowEmojiPicker((p) => !p);
            }}
            className="p-1.5 rounded-full bg-black/60 hover:bg-white/15 text-neutral-300 hover:text-brand-gold border border-white/10 transition-colors cursor-pointer"
            title="More emojis (👍, 👎, 👏, 💯)"
          >
            <SmilePlus className="w-3.5 h-3.5 text-brand-gold" />
          </button>

          {showEmojiPicker && renderEmojiPopover('p-2 text-sm')}
        </div>
      </div>
    );
  }

  // =========================================================================
  // 3. STANDARD VARIANT (Detail hero bars: playlists, songs, videos, albums, projects)
  // Always shows core 4 + EVERY extra emoji anyone has selected!
  // =========================================================================
  const visibleStandard = EMOJI_META_LIST.filter((meta) => {
    const { count, active } = getReactionStat(reactions, meta.type);
    const isCore =
      meta.type === 'fire' ||
      meta.type === 'heart' ||
      meta.type === 'thumbs_up_dark' ||
      meta.type === 'thumbs_down_dark';
    return isCore || count > 0 || active;
  });

  return (
    <div
      data-reaction-group="true"
      className="relative flex items-center gap-2.5 flex-wrap"
      onClick={(e) => e.stopPropagation()}
    >
      {visibleStandard.map((meta) => {
        const { count, active } = getReactionStat(reactions, meta.type);
        const stateClass = active
          ? `${meta.activeClass} border-2 scale-105`
          : count > 0
            ? `${meta.populatedClass} border`
            : `${meta.idleClass} border`;
        return (
          <button
            key={meta.type}
            type="button"
            data-reaction-pill="true"
            data-reaction-active={active ? 'true' : undefined}
            onClick={(e) => handleToggle(meta.type, e)}
            className={`group flex items-center gap-1.5 px-3 py-2 rounded-full text-xs font-extrabold tracking-wide transition-all duration-200 cursor-pointer ${stateClass}`}
            title={buildReactionTooltip(meta, count, reactions.reactorsByType?.[meta.type])}
          >
            <span
              className={`text-sm transition-transform duration-300 group-hover:scale-125 ${
                animatingEmoji === meta.type ? 'scale-150 animate-bounce' : ''
              }`}
            >
              {meta.emoji}
            </span>
            {meta.shortLabel && (
              <span className="uppercase text-[11px] font-black">{meta.shortLabel}</span>
            )}
            <span
              className={`px-1.5 py-0.5 rounded-md bg-black/40 text-[10px] font-mono font-bold border border-white/10 ${
                count > 0 || active ? meta.countTextClass : 'text-neutral-300'
              }`}
            >
              {count.toLocaleString()}
            </span>
          </button>
        );
      })}

      {/* Emoji picker trigger */}
      <div className="relative">
        <button
          type="button"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setShowEmojiPicker((p) => !p);
          }}
          className="p-2 rounded-full bg-white/5 hover:bg-white/15 text-neutral-300 hover:text-brand-gold border border-white/10 transition-colors cursor-pointer"
          title="More reaction emojis (👍, 👎, 👏, 💯)"
        >
          <SmilePlus className="w-4 h-4 text-brand-gold" />
        </button>

        {showEmojiPicker && renderEmojiPopover('p-2 text-base')}
      </div>

      {/* Universal Favorite Toggle (Synced to Library) */}
      <FavoriteButton
        id={contentId}
        category={mappedFavoriteCategory}
        title={contentTitle}
        variant="pill"
        size="md"
      />

      {/* Optional Share Button */}
      {showShare && (
        <button
          type="button"
          onClick={handleShare}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-medium text-neutral-300 hover:text-white transition-all shadow-sm cursor-pointer"
          title="Share link"
        >
          {copied ? (
            <Check className="w-3.5 h-3.5 text-green-400" />
          ) : (
            <Share2 className="w-3.5 h-3.5 text-neutral-400" />
          )}
          <span>{copied ? 'Copied' : 'Share'}</span>
        </button>
      )}

      {showShareModal && (
        <UniversalShareModal
          isOpen={showShareModal}
          onClose={() => setShowShareModal(false)}
          entity={{
            type: mappedShareType,
            id: contentId,
            customTitle: contentTitle,
          }}
        />
      )}
    </div>
  );
};
