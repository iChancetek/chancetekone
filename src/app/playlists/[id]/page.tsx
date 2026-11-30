'use client';

import React, { useState, useEffect, use, useCallback } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Play,
  Shuffle,
  Heart,
  Bookmark,
  Share2,
  Edit,
  Trash2,
  Plus,
  ArrowUp,
  ArrowDown,
  Clock,
  Globe,
  Lock,
  Link as LinkIcon,
  Music,
  Video as VideoIcon,
  BookOpen,
  Layers,
  Sparkles,
  Search,
  Check,
  ChevronLeft,
  Flame,
  Radio,
  Eye,
  MessageSquare,
  GripVertical,
} from 'lucide-react';
import { Playlist, PlaylistItem, PlaylistType } from '@/types/playlist';
import { MediaType, Track, Video, Audiobook } from '@/types/media';
import { CommentSection } from '@/components/comments/CommentSection';
import { SocialCommentService, buildCanonicalContentKey } from '@/lib/social/SocialCommentService';
import { PlaylistService } from '@/lib/playlist/PlaylistService';
import { useAuth } from '@/lib/auth/AuthContext';
import { usePlayer } from '@/lib/player/PlayerContext';
import { MOCK_TRACKS, MOCK_VIDEOS, MOCK_AUDIOBOOKS } from '@/lib/mockData';
import { MusicCatalogService } from '@/lib/music/MusicCatalogService';
import { MediaCatalogService } from '@/lib/media/MediaCatalogService';
import { filterAndRankTracks, matchesGenericMediaSearch } from '@/lib/search/universalSearch';
import { EditPlaylistModal } from '@/components/playlist/EditPlaylistModal';
import { SharePlaylistModal } from '@/components/playlist/SharePlaylistModal';
import { AuthPromptModal } from '@/components/auth/AuthPromptModal';
import { ReactionButtons } from '@/components/social/ReactionButtons';
import { ConfirmDeleteModal } from '@/components/common/ConfirmDeleteModal';
import { usePressHoldReorder } from '@/hooks/usePressHoldReorder';
import {
  GUEST_SHARED_PLAYLIST_GATE_MESSAGE,
  MAX_GUEST_SHARED_LISTENS,
  SharedPlaylistGuestState,
  buildGuestSignupRedirectUrl,
  getSharedPlaylistPreviewState,
  markSharedPlaylistArrival,
  subscribeGuestPreview,
} from '@/lib/auth/guestPreviewGate';

export default function PlaylistDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const resolvedParams = use(params);
  const router = useRouter();
  const { profile, user, isAdmin } = useAuth();
  const { playPlaylist, playTrack, playAudiobookChapter } = usePlayer();

  const [playlist, setPlaylist] = useState<Playlist | null>(null);
  const [isOwner, setIsOwner] = useState(false);
  const [isSaved, setIsSaved] = useState(false);
  const [isLiked, setIsLiked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Modals & Drawer State
  const [showEditModal, setShowEditModal] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [showAddDrawer, setShowAddDrawer] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [pendingDeleteItem, setPendingDeleteItem] = useState<PlaylistItem | null>(null);

  // Add content catalog search state
  const [catalogQuery, setCatalogQuery] = useState('');
  const [catalogType, setCatalogType] = useState<MediaType>('music');
  const [justAddedIds, setJustAddedIds] = useState<Set<string>>(new Set());

  const currentEmail = (profile?.email || user?.email) || undefined;
  const currentUserId = profile?.id || user?.uid || '';
  const isAuthenticated = Boolean(profile || user || isAdmin);
  // STRICT OWNER-ONLY: Only the playlist owner can make changes to the playlist.
  const canManage = Boolean(isOwner);

  const [sharedGuestState, setSharedGuestState] = useState<SharedPlaylistGuestState | null>(null);
  const [playlistCommentCount, setPlaylistCommentCount] = useState<number>(0);

  // When a receiver opens a shared playlist link (`/playlists/[id]?shared=1`), open directly
  // in DJChanceMix by default for the full dual-turntable experience (unless `?view=playlist` was chosen).
  useEffect(() => {
    if (typeof window === 'undefined' || !resolvedParams.id) return;
    const params = new URLSearchParams(window.location.search || '');
    const isSharedLink = params.get('shared') === '1' || params.get('from') === 'shared';
    const wantsTracklistView = params.get('view') === 'playlist';
    if (isSharedLink && !wantsTracklistView) {
      if (!isAuthenticated) {
        markSharedPlaylistArrival(resolvedParams.id, playlist?.name);
      }
      router.replace(
        `/djchancemix?playlist=${encodeURIComponent(resolvedParams.id)}&shared=1`
      );
    }
  }, [resolvedParams.id, isAuthenticated, playlist?.name, router]);

  // Keep playlist discussion thread count live as cloud comments arrive across devices
  useEffect(() => {
    if (!playlist) {
      setPlaylistCommentCount(0);
      return;
    }
    const plKey = buildCanonicalContentKey('playlist', playlist.name);
    const syncCount = () => {
      setPlaylistCommentCount(SocialCommentService.getCommentCount(playlist.id, plKey));
    };
    syncCount();
    return SocialCommentService.subscribeAll(syncCount);
  }, [playlist?.id, playlist?.name]);

  // Track shared playlist guest arrival & keep live 2-listen remaining banner synced
  useEffect(() => {
    if (isAuthenticated || !playlist) {
      setSharedGuestState(null);
      return;
    }
    if (playlist.visibility === 'public' || playlist.visibility === 'unlisted') {
      markSharedPlaylistArrival(playlist.id, playlist.name);
      const syncState = () => setSharedGuestState(getSharedPlaylistPreviewState(playlist.id));
      syncState();
      return subscribeGuestPreview(syncState);
    }
  }, [isAuthenticated, playlist?.id, playlist?.name, playlist?.visibility]);

  const applyLocalPlaylistResult = (res: ReturnType<typeof PlaylistService.getPlaylistById>) => {
    if (res.playlist) {
      setPlaylist(res.playlist);
      const isDirectOwner = Boolean(
        (currentUserId && res.playlist.ownerId === currentUserId) ||
        (profile?.id && res.playlist.ownerId === profile.id) ||
        (user?.uid && res.playlist.ownerId === user.uid) ||
        (currentEmail && res.playlist.ownerEmail && currentEmail.toLowerCase() === res.playlist.ownerEmail.toLowerCase())
      );
      setIsOwner(isDirectOwner);
      setIsSaved(res.isSaved);
      setIsLiked(res.isLiked);
      setError(null);
      return true;
    }
    return false;
  };

  const loadPlaylist = () => {
    const res = PlaylistService.getPlaylistById(resolvedParams.id, currentUserId, currentEmail, isAdmin);
    if (applyLocalPlaylistResult(res)) {
      setLoading(false);
      return true;
    }
    setError(res.error || 'Playlist not found');
    setLoading(false);
    return false;
  };

  useEffect(() => {
    let active = true;
    const localRes = PlaylistService.getPlaylistById(resolvedParams.id, currentUserId, currentEmail, isAdmin);
    if (applyLocalPlaylistResult(localRes)) {
      setLoading(false);
      // Refresh latest version from server in background
      void PlaylistService.fetchPlaylistFromServer(resolvedParams.id);
    } else {
      setLoading(true);
      setError(null);
      void PlaylistService.fetchPlaylistFromServer(resolvedParams.id).then((remote) => {
        if (!active) return;
        const afterRes = PlaylistService.getPlaylistById(resolvedParams.id, currentUserId, currentEmail, isAdmin);
        if (!applyLocalPlaylistResult(afterRes)) {
          if (remote) {
            setPlaylist(remote);
            setError(null);
          } else {
            setError(afterRes.error || 'Playlist not found');
          }
        }
        setLoading(false);
      });
    }

    const unsubscribe = PlaylistService.subscribe(() => {
      if (active) loadPlaylist();
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [resolvedParams.id, currentUserId, currentEmail, isAdmin]);

  const handlePlayAll = () => {
    if (playlist && playlist.items.length > 0) {
      playPlaylist(playlist, 0, false);
    }
  };

  const handleShuffle = () => {
    if (playlist && playlist.items.length > 0) {
      playPlaylist(playlist, 0, true);
    }
  };

  const handlePlayItem = (item: PlaylistItem, index: number) => {
    if (!playlist) return;
    playPlaylist(playlist, index, false);
  };

  const handleToggleLike = () => {
    if (!currentUserId) {
      setShowAuthModal(true);
      return;
    }
    if (!playlist) return;
    const liked = PlaylistService.toggleLikePlaylist(playlist.id, currentUserId);
    setIsLiked(liked);
    loadPlaylist();
  };

  const handleToggleSave = () => {
    if (!currentUserId) {
      setShowAuthModal(true);
      return;
    }
    if (!playlist) return;
    const saved = PlaylistService.toggleSavePlaylist(playlist.id, currentUserId);
    setIsSaved(saved);
    loadPlaylist();
  };

  const handleMoveItem = (index: number, direction: 'up' | 'down') => {
    if (!playlist || !currentUserId) return;
    const newIdx = direction === 'up' ? index - 1 : index + 1;
    if (newIdx < 0 || newIdx >= playlist.items.length) return;

    const newItems = [...playlist.items];
    const temp = newItems[index];
    newItems[index] = newItems[newIdx];
    newItems[newIdx] = temp;

    const itemIds = newItems.map((it) => it.id);
    const res = PlaylistService.reorderPlaylistItems(playlist.id, currentUserId, itemIds, isAdmin, currentEmail);
    if (res.success && res.items) {
      setPlaylist({ ...playlist, items: res.items });
    }
  };

  const handleRemoveItem = (itemId: string) => {
    if (!playlist || !currentUserId) return;
    const res = PlaylistService.removeItemFromPlaylist(playlist.id, currentUserId, itemId, isAdmin, currentEmail);
    if (res.success) {
      loadPlaylist();
    }
  };

  const handleCommitPressHoldOrder = useCallback(
    (reordered: PlaylistItem[]) => {
      if (!playlist || !currentUserId || !canManage) return;
      const itemIds = reordered.map((it) => it.id);
      const res = PlaylistService.reorderPlaylistItems(
        playlist.id,
        currentUserId,
        itemIds,
        isAdmin,
        currentEmail
      );
      if (res.success && res.items) {
        const updated = { ...playlist, items: res.items };
        setPlaylist(updated);
        void PlaylistService.syncPlaylistNow(updated);
      }
    },
    [playlist, currentUserId, canManage, isAdmin, currentEmail]
  );

  const {
    containerRef: sequenceContainerRef,
    displayItems: orderedItems,
    draggingIndex,
    registerRowRef,
    onRowPointerDown,
    onHandlePointerDown,
  } = usePressHoldReorder<PlaylistItem>({
    items: playlist?.items || [],
    enabled: Boolean(canManage && playlist && playlist.items.length > 1),
    onCommitOrder: handleCommitPressHoldOrder,
  });

  const handleAddMedia = (mediaId: string, mediaType: MediaType) => {
    if (!playlist || !currentUserId) return;
    const res = PlaylistService.addItemToPlaylist(
      playlist.id,
      currentUserId,
      {
        mediaId,
        mediaType,
      },
      isAdmin,
      currentEmail
    );
    if (res.success) {
      setJustAddedIds((prev) => new Set(prev).add(mediaId));
      setTimeout(() => {
        setJustAddedIds((prev) => {
          const next = new Set(prev);
          next.delete(mediaId);
          return next;
        });
      }, 2500);
      loadPlaylist();
    }
  };

  const formatDuration = (secs: number) => {
    const hrs = Math.floor(secs / 3600);
    const mins = Math.floor((secs % 3600) / 60);
    const s = Math.floor(secs % 60);
    if (hrs > 0) return `${hrs}h ${mins}m`;
    return `${mins}:${s < 10 ? '0' : ''}${s}`;
  };

  const getTypeIcon = (type: string) => {
    switch (type) {
      case 'music': return Music;
      case 'video': return VideoIcon;
      case 'audiobook': return BookOpen;
      default: return Layers;
    }
  };

  // Filter catalog items for adding
  const getFilteredCatalog = () => {
    if (catalogType === 'music') {
      return filterAndRankTracks(MusicCatalogService.getAllTracks(), catalogQuery);
    }
    if (catalogType === 'video') {
      const allVideos = MediaCatalogService.getAllVideos();
      const list = allVideos.length > 0 ? allVideos : MOCK_VIDEOS;
      return list.filter((v) => matchesGenericMediaSearch(v, catalogQuery));
    }
    if (catalogType === 'audiobook') {
      const allBooks = MediaCatalogService.getAllAudiobooks();
      const list = allBooks.length > 0 ? allBooks : MOCK_AUDIOBOOKS;
      return list.filter((b) => matchesGenericMediaSearch(b, catalogQuery));
    }
    return [];
  };

  if (loading) {
    return (
      <div className="py-20 text-center space-y-3">
        <Sparkles className="w-8 h-8 mx-auto text-brand-gold animate-spin-slow" />
        <p className="text-sm text-neutral-400">Loading playlist sequence...</p>
      </div>
    );
  }

  if (error || !playlist) {
    return (
      <div className="py-20 text-center space-y-4">
        <div className="w-14 h-14 rounded-2xl bg-red-500/20 text-red-400 mx-auto flex items-center justify-center">
          <Lock className="w-6 h-6" />
        </div>
        <h2 className="text-xl font-bold text-white">{error || 'Playlist Not Found'}</h2>
        <p className="text-xs text-neutral-400 max-w-sm mx-auto">
          This playlist may have been made private by its creator or deleted.
        </p>
        <Link
          href="/playlists"
          className="inline-flex items-center gap-2 px-6 py-2.5 rounded-full bg-white/10 hover:bg-white/20 text-white text-xs font-semibold"
        >
          <ChevronLeft className="w-4 h-4" />
          Back to Playlists
        </Link>
      </div>
    );
  }

  const TypeIcon = getTypeIcon(playlist.type);

  return (
    <div className="space-y-8 py-6">
      {/* Back Button */}
      <button
        onClick={() => (typeof window !== 'undefined' && window.history.length > 1 ? router.back() : router.push('/playlists'))}
        className="inline-flex items-center gap-2 text-xs sm:text-sm font-semibold text-neutral-400 hover:text-brand-gold transition-all duration-200 cursor-pointer group py-1.5 px-3 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10"
        title="Return to Previous Page"
      >
        <ChevronLeft className="w-4 h-4 text-brand-gold group-hover:-translate-x-1 transition-transform" />
        <span>Back</span>
      </button>

      {/* Shared Playlist 2-Listen Guest Preview Banner */}
      {!isAuthenticated && sharedGuestState && (
        <div
          className={`p-4 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${sharedGuestState.limitReached
              ? 'bg-red-500/10 border-red-400/40 text-red-100'
              : 'bg-gradient-to-r from-brand-gold/15 via-brand-purple/20 to-cyan-500/15 border-brand-gold/40 text-white'
            }`}
        >
          <div className="space-y-0.5">
            <p className="text-xs font-black uppercase tracking-wider text-brand-gold">
              {sharedGuestState.limitReached
                ? `Shared Playlist Free Preview Complete (${MAX_GUEST_SHARED_LISTENS}/${MAX_GUEST_SHARED_LISTENS} Listens)`
                : `Shared Playlist Free Preview · ${sharedGuestState.listensRemaining} of ${MAX_GUEST_SHARED_LISTENS} Listens Remaining`}
            </p>
            <p className="text-xs text-neutral-200">
              {sharedGuestState.limitReached
                ? GUEST_SHARED_PLAYLIST_GATE_MESSAGE
                : 'Listen to this shared playlist up to twice — including full turntable mixing in DJChanceMix for this playlist\'s songs. Create a free account anytime for unlimited access.'}
            </p>
          </div>
          <Link
            href={buildGuestSignupRedirectUrl(undefined, playlist.id, 'playlist')}
            className="px-5 py-2.5 rounded-full bg-gradient-to-r from-[#ffd700] via-[#f59e0b] to-[#fbbf24] text-black text-xs font-black uppercase tracking-wider shadow-lg hover:scale-105 transition-transform shrink-0 text-center"
          >
            Create Free Account
          </Link>
        </div>
      )}

      {/* 1. Header Hero Card */}
      <div className="relative rounded-3xl overflow-hidden glass-panel border border-brand-purple/30 p-6 sm:p-10 shadow-2xl bg-gradient-to-r from-[#180e29]/95 via-[#0d0918]/90 to-[#08080c]/95">
        <div className="relative z-10 flex flex-col md:flex-row gap-6 md:gap-8 items-start md:items-center">
          {/* Cover Art */}
          <div className="relative w-40 h-40 sm:w-52 sm:h-52 md:w-60 md:h-60 rounded-3xl overflow-hidden shadow-2xl border border-white/15 shrink-0 bg-black/60">
            <Image
              src={playlist.coverUrl || '/images/studio_cover.jpg'}
              alt={playlist.name}
              fill
              unoptimized={Boolean(
                playlist.coverUrl &&
                (playlist.coverUrl.startsWith('data:') ||
                  playlist.coverUrl.startsWith('blob:') ||
                  playlist.coverUrl.startsWith('http') ||
                  playlist.coverUrl.startsWith('/api/'))
              )}
              className="object-cover"
              priority
            />
          </div>

          {/* Details */}
          <div className="flex-1 space-y-3 sm:space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-brand-gold/15 border border-brand-gold/40 text-brand-gold text-xs font-bold uppercase tracking-widest">
                <TypeIcon className="w-3.5 h-3.5" />
                <span className="capitalize">{playlist.type} Playlist</span>
              </span>

              {canManage ? (
                <button
                  type="button"
                  onClick={async () => {
                    const nextVis = playlist.visibility === 'public' ? 'private' : 'public';
                    const res = PlaylistService.updatePlaylist(
                      playlist.id,
                      currentUserId || 'admin',
                      { visibility: nextVis },
                      isAdmin,
                      currentEmail
                    );
                    if (res.success && res.playlist) {
                      setPlaylist(res.playlist);
                      await PlaylistService.syncPlaylistNow(res.playlist);
                    }
                  }}
                  title={
                    playlist.visibility === 'public'
                      ? 'Public on Platform — Tap to make Private'
                      : 'Private — Tap to make Public for all members'
                  }
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border transition-all cursor-pointer ${playlist.visibility === 'public'
                    ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-300 hover:bg-emerald-500/30'
                    : 'bg-white/10 border-white/15 text-neutral-200 hover:border-emerald-400/50 hover:text-emerald-300'
                    }`}
                >
                  {playlist.visibility === 'private' ? (
                    <>
                      <Lock className="w-3 h-3 text-red-400" />
                      <span>Private · Tap to Make Public</span>
                    </>
                  ) : (
                    <>
                      <Globe className="w-3 h-3 text-emerald-400" />
                      <span>Public on Platform</span>
                    </>
                  )}
                </button>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/10 text-neutral-300 text-xs font-semibold">
                  {playlist.visibility === 'private' ? (
                    <>
                      <Lock className="w-3 h-3 text-red-400" />
                      <span>Private</span>
                    </>
                  ) : (
                    <>
                      <Globe className="w-3 h-3 text-emerald-400" />
                      <span className="capitalize">{playlist.visibility}</span>
                    </>
                  )}
                </span>
              )}
            </div>

            <h1 className="text-2xl sm:text-4xl md:text-5xl font-black text-white tracking-tight leading-tight">
              {playlist.name}
            </h1>

            {playlist.description && (
              <p className="text-xs sm:text-sm text-neutral-300 leading-relaxed max-w-2xl">
                {playlist.description}
              </p>
            )}

            {/* Creator Row */}
            <div className="flex flex-wrap items-center gap-4 text-xs text-neutral-300 pt-1">
              <div className="flex items-center gap-2">
                <div className="relative w-6 h-6 rounded-full overflow-hidden border border-brand-gold/50">
                  <Image
                    src={playlist.ownerAvatarUrl || 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=80'}
                    alt={playlist.ownerName}
                    fill
                    className="object-cover"
                  />
                </div>
                <span className="font-bold text-white">{playlist.ownerName}</span>
              </div>

              <span>•</span>
              <span className="font-mono text-brand-neon">{playlist.itemCount} items</span>

              <span>•</span>
              <span className="flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 text-brand-gold" />
                <span>{formatDuration(playlist.totalDuration)}</span>
              </span>

              {playlist.stats.plays > 0 && (
                <>
                  <span>•</span>
                  <span>{playlist.stats.plays.toLocaleString()} plays</span>
                </>
              )}
            </div>

            {/* Actions Bar */}
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                onClick={handlePlayAll}
                disabled={playlist.items.length === 0}
                className="flex items-center gap-2 px-6 py-3 rounded-full bg-gradient-to-r from-brand-gold via-brand-amber to-brand-neon text-black font-extrabold text-xs uppercase tracking-wider shadow-xl hover:scale-105 transition-transform disabled:opacity-40"
              >
                <Play className="w-4 h-4 fill-current ml-0.5" />
                Play All
              </button>

              <button
                onClick={handleShuffle}
                disabled={playlist.items.length === 0}
                className="flex items-center gap-2 px-5 py-3 rounded-full bg-white/10 hover:bg-white/20 border border-white/15 text-white font-semibold text-xs transition-all hover:scale-105 disabled:opacity-40"
                title="Play in Random Order"
              >
                <Shuffle className="w-4 h-4 text-brand-gold" />
                Random
              </button>

              {playlist.items.some((it) => it.mediaType === 'music') && (
                !isAuthenticated && sharedGuestState?.limitReached ? (
                  <Link
                    href={buildGuestSignupRedirectUrl(undefined, playlist.id, 'djchancemix')}
                    className="flex items-center gap-2 px-5 py-3 rounded-full bg-gradient-to-r from-brand-purple/80 to-cyan-600/80 hover:from-brand-purple hover:to-cyan-500 border border-cyan-300/40 text-white font-extrabold text-xs uppercase tracking-wider shadow-lg hover:scale-105 transition-all"
                    title="Create a free account to keep mixing this playlist in DJChanceMix"
                  >
                    <Sparkles className="w-4 h-4 text-brand-gold" />
                    <span>Unlock DJChanceMix</span>
                  </Link>
                ) : (
                  <Link
                    href={`/djchancemix?playlist=${encodeURIComponent(playlist.id)}${!isAuthenticated ? '&shared=1' : ''}`}
                    onClick={() => {
                      if (!isAuthenticated) {
                        markSharedPlaylistArrival(playlist.id, playlist.name);
                      }
                    }}
                    className="flex items-center gap-2 px-5 py-3 rounded-full bg-gradient-to-r from-brand-purple/80 to-cyan-600/80 hover:from-brand-purple hover:to-cyan-500 border border-cyan-300/40 text-white font-extrabold text-xs uppercase tracking-wider shadow-lg hover:scale-105 transition-all"
                    title={
                      !isAuthenticated
                        ? 'Mix this shared playlist in DJChanceMix during your 2 free listens'
                        : 'Launch this playlist in DJChanceMix AI AutoMix Studio'
                    }
                  >
                    <Sparkles className="w-4 h-4 text-brand-gold" />
                    <span>DJChanceMix</span>
                  </Link>
                )
              )}

              <button
                onClick={handleToggleSave}
                className={`p-3 rounded-full border transition-all ${isSaved
                  ? 'bg-brand-gold text-black border-brand-gold'
                  : 'bg-white/5 border-white/10 text-neutral-300 hover:text-white hover:bg-white/10'
                  }`}
                title={isSaved ? 'Saved to your library' : 'Save playlist to library'}
              >
                <Bookmark className="w-4 h-4" />
              </button>

              {(() => {
                const plKey = buildCanonicalContentKey('playlist', playlist.name);
                return (
                  <>
                    <ReactionButtons
                      contentId={playlist.id}
                      contentKey={plKey}
                      contentType="playlist"
                      contentTitle={playlist.name}
                      contextLocation="Crate / Playlist Page"
                      initialLikes={playlist.stats.likes}
                      showShare={false}
                    />

                    <button
                      type="button"
                      onClick={() => {
                        const elem = document.getElementById('playlist-comments-section');
                        if (elem) elem.scrollIntoView({ behavior: 'smooth' });
                      }}
                      className="flex items-center gap-2 px-4 py-3 rounded-full bg-white/5 hover:bg-brand-gold/15 border border-white/10 hover:border-brand-gold/40 text-neutral-200 hover:text-brand-gold text-xs font-bold transition-all cursor-pointer shadow-sm"
                      title={`${playlistCommentCount} Discussion Comments & Threads`}
                    >
                      <MessageSquare className="w-4 h-4 text-brand-gold" />
                      <span className="font-mono text-brand-gold font-black">{playlistCommentCount}</span>
                      <span className="hidden sm:inline">Threads</span>
                    </button>
                  </>
                );
              })()}

              <button
                onClick={() => setShowShareModal(true)}
                className="flex items-center gap-2 px-4 py-3 rounded-full bg-white/5 hover:bg-white/10 border border-white/10 text-neutral-200 hover:text-white text-xs font-bold transition-all cursor-pointer shadow-sm"
                title="Share playlist or invite members"
              >
                <Share2 className="w-4 h-4 text-brand-neon" />
                <span>Share & Members</span>
                {playlist.sharedWith && playlist.sharedWith.length > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-brand-neon/20 text-brand-neon font-mono text-[10px]">
                    {playlist.sharedWith.length}
                  </span>
                )}
              </button>

              {canManage && (
                <>
                  <button
                    onClick={() => setShowAddDrawer(!showAddDrawer)}
                    className="flex items-center gap-1.5 px-4 py-3 rounded-full bg-brand-purple/30 hover:bg-brand-purple/50 border border-brand-neon/40 text-brand-neon hover:text-white text-xs font-bold transition-all shadow-sm cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>{showAddDrawer ? 'Close Search' : 'Add Content'}</span>
                  </button>

                  <button
                    onClick={() => setShowEditModal(true)}
                    className="flex items-center gap-1.5 px-4 py-3 rounded-full bg-white/5 hover:bg-white/10 border border-white/15 text-white text-xs font-bold transition-all cursor-pointer shadow-sm hover:border-brand-gold/50"
                    title="Edit Songs, Order, Name, Artwork, & Privacy"
                  >
                    <Edit className="w-4 h-4 text-brand-gold" />
                    <span>Edit Songs &amp; Playlist</span>
                  </button>

                  <button
                    onClick={() => setShowDeleteConfirm(true)}
                    className="flex items-center gap-1.5 px-4 py-3 rounded-full bg-red-500/10 hover:bg-red-500/25 border border-red-500/30 hover:border-red-500/60 text-red-300 hover:text-red-200 text-xs font-bold transition-all cursor-pointer shadow-sm"
                    title="Delete this playlist"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>Delete Playlist</span>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* 2. Add Content Search Drawer (For Playlist Owner & Admins) */}
      {canManage && showAddDrawer && (
        <div className="p-6 rounded-3xl glass-panel border border-brand-neon/40 space-y-4 bg-[#0d0918]/95 animate-in slide-in-from-top-4 duration-300 shadow-2xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/10 pb-4">
            <div>
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-brand-gold" />
                Add Media from Catalog
              </h3>
              <p className="text-xs text-neutral-400">
                Search songs, 4K videos, and audiobooks to add to this playlist.
              </p>
            </div>

            {/* Type selector */}
            <div className="flex items-center gap-1 bg-white/5 p-1 rounded-2xl border border-white/10">
              <button
                onClick={() => setCatalogType('music')}
                className={`px-3 py-1 rounded-xl text-xs font-bold transition-all ${catalogType === 'music' ? 'bg-brand-purple text-white shadow-sm' : 'text-neutral-400 hover:text-white'
                  }`}
              >
                Music
              </button>
              <button
                onClick={() => setCatalogType('video')}
                className={`px-3 py-1 rounded-xl text-xs font-bold transition-all ${catalogType === 'video' ? 'bg-brand-purple text-white shadow-sm' : 'text-neutral-400 hover:text-white'
                  }`}
              >
                Videos
              </button>
              <button
                onClick={() => setCatalogType('audiobook')}
                className={`px-3 py-1 rounded-xl text-xs font-bold transition-all ${catalogType === 'audiobook' ? 'bg-brand-purple text-white shadow-sm' : 'text-neutral-400 hover:text-white'
                  }`}
              >
                Books
              </button>
            </div>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={catalogQuery}
              onChange={(e) => setCatalogQuery(e.target.value)}
              placeholder={`Search ${catalogType} catalog by title or artist...`}
              className="w-full pl-10 pr-4 py-2.5 rounded-2xl bg-white/5 border border-white/10 text-xs sm:text-sm text-white placeholder-neutral-400 focus:outline-none focus:border-brand-purple"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 max-h-60 overflow-y-auto pr-1">
            {getFilteredCatalog().map((item: any) => {
              const inPlaylist = playlist.items.some((it) => it.mediaId === item.id);
              const wasJustAdded = justAddedIds.has(item.id);

              return (
                <div
                  key={item.id}
                  className="p-2.5 rounded-2xl bg-white/5 border border-white/5 hover:border-brand-purple/30 flex items-center justify-between gap-3 transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="relative w-10 h-10 rounded-xl overflow-hidden shrink-0 border border-white/10">
                      <Image
                        src={item.coverUrl || item.thumbnailUrl || '/images/studio_cover.jpg'}
                        alt={item.title}
                        fill
                        className="object-cover"
                      />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-white truncate">{item.title}</p>
                      <p className="text-[10px] text-neutral-400 truncate">
                        {item.artistName || item.author}
                      </p>
                    </div>
                  </div>

                  <button
                    onClick={() => handleAddMedia(item.id, catalogType)}
                    disabled={inPlaylist}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 flex items-center gap-1 ${inPlaylist
                      ? 'bg-white/10 text-neutral-400 cursor-default'
                      : wasJustAdded
                        ? 'bg-emerald-600 text-white'
                        : 'bg-gradient-to-r from-brand-gold to-brand-amber text-black hover:scale-105'
                      }`}
                  >
                    {inPlaylist ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>Added</span>
                      </>
                    ) : wasJustAdded ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>Added!</span>
                      </>
                    ) : (
                      <>
                        <Plus className="w-3.5 h-3.5" />
                        <span>Add</span>
                      </>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 3. Playlist Items List */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg sm:text-xl font-bold text-white tracking-tight">
            Sequence ({playlist.items.length})
          </h2>
          {canManage && playlist.items.length > 1 && (
            <p className="text-xs text-neutral-400">
              Press &amp; hold any song (or drag its grip handle) to move it up or down.
            </p>
          )}
        </div>

        {playlist.items.length === 0 ? (
          <div className="p-12 rounded-3xl glass-card border border-white/5 text-center space-y-3">
            <Layers className="w-10 h-10 mx-auto text-neutral-500" />
            <h3 className="text-base font-bold text-white">This playlist is empty</h3>
            <p className="text-xs text-neutral-400 max-w-sm mx-auto">
              Add your favorite songs, 4K videos, and audiobooks to start listening.
            </p>
            {canManage && (
              <button
                onClick={() => setShowAddDrawer(true)}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-gradient-to-r from-brand-gold to-brand-amber text-black text-xs font-bold uppercase tracking-wider hover:scale-105 transition-transform"
              >
                <Plus className="w-4 h-4" />
                Add Media Now
              </button>
            )}
          </div>
        ) : (
          <div ref={sequenceContainerRef} className="space-y-2">
            {orderedItems.map((item, index) => {
              const isBeingDragged = draggingIndex === index;

              return (
                <div
                  key={item.id}
                  ref={registerRowRef(index)}
                  onPointerDown={canManage ? onRowPointerDown(index) : undefined}
                  style={isBeingDragged ? { touchAction: 'none' } : undefined}
                  className={`group p-3 rounded-2xl glass-card border flex items-center justify-between gap-3 sm:gap-4 transition-all select-none ${isBeingDragged
                      ? 'border-brand-gold bg-brand-gold/20 shadow-[0_12px_32px_rgba(245,195,68,0.28)] scale-[1.01] relative z-10'
                      : 'border-white/5 hover:border-brand-purple/40 bg-[#0d0d16]/70 hover:bg-[#141224]'
                    }`}
                >
                  {/* Left: Grip Handle, Position / Play button & Thumbnail */}
                  <div className="flex items-center gap-2.5 sm:gap-4 min-w-0 flex-1">
                    {canManage && (
                      <span
                        onPointerDown={onHandlePointerDown(index)}
                        style={{ touchAction: 'none' }}
                        className={`p-1 -ml-1 rounded-lg cursor-grab active:cursor-grabbing shrink-0 transition-colors ${isBeingDragged
                            ? 'text-brand-gold bg-brand-gold/20'
                            : 'text-neutral-500 hover:text-brand-gold hover:bg-white/10'
                          }`}
                        title="Press & hold or drag to move song up or down"
                        aria-label="Drag handle to reorder song"
                      >
                        <GripVertical className="w-4 h-4" />
                      </span>
                    )}
                    <div className="w-7 text-center shrink-0">
                      <button
                        onClick={() => handlePlayItem(item, index)}
                        className="w-7 h-7 rounded-full bg-brand-gold/90 hover:bg-brand-gold text-black flex items-center justify-center mx-auto hover:scale-110 active:scale-95 transition-transform cursor-pointer shadow-sm"
                        title={`Play ${item.title}`}
                        aria-label={`Play ${item.title}`}
                      >
                        <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                      </button>
                    </div>

                    <div className="relative w-12 h-12 rounded-xl overflow-hidden shrink-0 border border-white/10 bg-black/50">
                      <Image src={item.coverUrl} alt={item.title} fill className="object-cover pointer-events-none" />
                      <div className="absolute top-1 left-1 px-1 rounded bg-black/70 backdrop-blur-sm text-[8px] font-bold uppercase text-brand-gold">
                        {item.mediaType}
                      </div>
                    </div>

                    <div className="min-w-0 flex-1">
                      <p className="text-xs sm:text-sm font-bold text-white group-hover:text-brand-gold transition-colors truncate">
                        {item.title}
                      </p>
                      <div className="flex items-center gap-2 text-[11px] text-neutral-400">
                        <span className="truncate">{item.artistName}</span>
                        {item.bpm && (
                          <span className="text-brand-neon font-mono">· {item.bpm} BPM</span>
                        )}
                        {item.genre && (
                          <span className="hidden sm:inline text-neutral-400">· {item.genre}</span>
                        )}
                        {isBeingDragged && (
                          <span className="text-brand-gold font-bold">Moving...</span>
                        )}
                      </div>
                      {/* Mobile-visible live emoji reactions per song */}
                      <div
                        className="flex md:hidden items-center pt-1.5"
                        onPointerDown={(e) => e.stopPropagation()}
                      >
                        <ReactionButtons
                          contentId={item.mediaId}
                          contentKey={buildCanonicalContentKey(
                            item.mediaType === 'music' ? 'song' : item.mediaType,
                            item.title,
                            item.artistName
                          )}
                          contentType={item.mediaType}
                          contentTitle={item.title}
                          contextLocation="Playlist Song Row"
                          variant="minimal"
                          showShare={false}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Right: Live Emoji Reactions, Duration & Reorder/Remove Controls */}
                  <div
                    className="flex items-center gap-2 sm:gap-3 shrink-0"
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    <div className="hidden md:flex items-center">
                      <ReactionButtons
                        contentId={item.mediaId}
                        contentKey={buildCanonicalContentKey(
                          item.mediaType === 'music' ? 'song' : item.mediaType,
                          item.title,
                          item.artistName
                        )}
                        contentType={item.mediaType}
                        contentTitle={item.title}
                        contextLocation="Playlist Song Row"
                        variant="minimal"
                        showShare={false}
                      />
                    </div>

                    <span className="text-xs font-mono text-neutral-400 w-12 text-right">
                      {formatDuration(item.duration)}
                    </span>

                    {canManage && (
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => handleMoveItem(index, 'up')}
                          disabled={index === 0}
                          className="p-1.5 rounded-lg bg-white/5 hover:bg-white/15 text-neutral-400 hover:text-white disabled:opacity-20 transition-colors cursor-pointer"
                          title="Move Up"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => handleMoveItem(index, 'down')}
                          disabled={index === orderedItems.length - 1}
                          className="p-1.5 rounded-lg bg-white/5 hover:bg-white/15 text-neutral-400 hover:text-white disabled:opacity-20 transition-colors cursor-pointer"
                          title="Move Down"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => setPendingDeleteItem(item)}
                          className="p-1.5 rounded-lg hover:bg-red-500/20 text-neutral-400 hover:text-red-400 transition-colors cursor-pointer"
                          title="Remove from playlist"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Modals */}
      <ConfirmDeleteModal
        isOpen={Boolean(pendingDeleteItem)}
        title="Remove Song from Playlist?"
        itemName={pendingDeleteItem?.title}
        description={`Remove "${pendingDeleteItem?.title || 'this song'}" from "${playlist.name}"?`}
        recoverableFor30Days={true}
        confirmLabel="Confirm Delete"
        onCancel={() => setPendingDeleteItem(null)}
        onConfirm={() => {
          if (pendingDeleteItem) {
            handleRemoveItem(pendingDeleteItem.id);
          }
          setPendingDeleteItem(null);
        }}
      />

      {showDeleteConfirm && canManage && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-in fade-in duration-200">
          <div className="relative w-full max-w-md glass-panel p-6 rounded-3xl border border-red-500/40 bg-gradient-to-b from-[#1c0d16]/98 to-[#0a070c]/98 shadow-[0_25px_70px_rgba(0,0,0,0.9)] space-y-4">
            <div className="flex items-start gap-3.5">
              <div className="p-3 rounded-2xl bg-red-500/20 text-red-400 border border-red-500/30 shrink-0">
                <Trash2 className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <h4 className="text-base font-bold text-white">Delete &ldquo;{playlist.name}&rdquo;?</h4>
                <p className="text-xs text-neutral-300 leading-relaxed">
                  This playlist will be removed from your Library and member catalogs. You can recover it anytime within <strong className="text-emerald-300">30 days</strong> from Library → Recently Deleted.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-white/10">
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(false)}
                className="px-4 py-2 rounded-full text-xs font-semibold text-neutral-300 hover:text-white bg-white/5 hover:bg-white/10 transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  PlaylistService.deletePlaylist(playlist.id, currentUserId, isAdmin, currentEmail);
                  setShowDeleteConfirm(false);
                  router.push('/playlists');
                }}
                className="px-5 py-2 rounded-full bg-red-600 hover:bg-red-500 text-white text-xs font-bold uppercase tracking-wider shadow-lg hover:scale-105 transition-all cursor-pointer flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Confirm Delete</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Community Comments & Discussion Threads */}
      <div id="playlist-comments-section" className="pt-4">
        <CommentSection
          contentId={playlist.id}
          contentKey={buildCanonicalContentKey('playlist', playlist.name)}
          contentType="playlist"
          contentTitle={playlist.name}
        />
      </div>

      {showEditModal && (
        <EditPlaylistModal
          isOpen={showEditModal}
          onClose={() => setShowEditModal(false)}
          playlist={playlist}
          onUpdated={(updated) => setPlaylist(updated)}
          onDeleted={() => {
            router.push('/playlists');
          }}
        />
      )}

      {showShareModal && (
        <SharePlaylistModal
          isOpen={showShareModal}
          onClose={() => setShowShareModal(false)}
          playlist={playlist}
          onUpdated={(updated) => setPlaylist(updated)}
        />
      )}

      {showAuthModal && (
        <AuthPromptModal
          isOpen={showAuthModal}
          onClose={() => setShowAuthModal(false)}
          onSuccess={() => {
            setShowAuthModal(false);
            loadPlaylist();
          }}
        />
      )}
    </div>
  );
}
