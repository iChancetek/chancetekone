'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Image from 'next/image';
import {
  RotateCcw,
  Trash2,
  ListMusic,
  Music,
  Video,
  BookOpen,
  Mic,
  MessageSquare,
  History,
  Brain,
  Clock,
  ShieldCheck,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import {
  AccountRecoveryService,
  RecoverableDeletedItem,
  RecoverableItemKind,
  RECOVERY_RETENTION_DAYS,
  getRecoveryDaysRemaining,
} from '@/lib/recovery/AccountRecoveryService';
import { ConfirmDeleteModal } from '@/components/common/ConfirmDeleteModal';
import { PlaylistService } from '@/lib/playlist/PlaylistService';
import { MusicCatalogService } from '@/lib/music/MusicCatalogService';
import { MediaCatalogService } from '@/lib/media/MediaCatalogService';
import { HistoryService, resolveHistoryUserId } from '@/lib/history/HistoryService';
import { SocialCommentService } from '@/lib/social/SocialCommentService';
import { MemoryManager } from '@/lib/agents/memory';
import { useAuth } from '@/lib/auth/AuthContext';

type RecoveryFilter = 'all' | 'playlists' | 'songs' | 'media' | 'other';

function kindLabel(kind: RecoverableItemKind): string {
  switch (kind) {
    case 'playlist':
      return 'Playlist';
    case 'playlist-song':
      return 'Playlist Song';
    case 'track':
      return 'Music Track';
    case 'video':
      return '4K Video';
    case 'audiobook':
      return 'Audiobook';
    case 'podcast':
      return 'Podcast';
    case 'comment':
      return 'Comment';
    case 'history':
      return 'Listening History';
    case 'memory':
      return 'AI Memory';
  }
}

function KindIcon({ kind }: { kind: RecoverableItemKind }) {
  switch (kind) {
    case 'playlist':
      return <ListMusic className="w-4 h-4 text-brand-gold" />;
    case 'playlist-song':
    case 'track':
      return <Music className="w-4 h-4 text-brand-neon" />;
    case 'video':
      return <Video className="w-4 h-4 text-purple-300" />;
    case 'audiobook':
      return <BookOpen className="w-4 h-4 text-amber-300" />;
    case 'podcast':
      return <Mic className="w-4 h-4 text-sky-300" />;
    case 'comment':
      return <MessageSquare className="w-4 h-4 text-emerald-300" />;
    case 'history':
      return <History className="w-4 h-4 text-amber-200" />;
    case 'memory':
      return <Brain className="w-4 h-4 text-fuchsia-300" />;
  }
}

export const AccountRecoveryVaultSection: React.FC = () => {
  const { profile, user, isAdmin } = useAuth();
  const userId = profile?.id || user?.uid || 'guest';
  const userEmail = (profile?.email || user?.email || '').toLowerCase().trim() || undefined;
  const historyUserId = resolveHistoryUserId(profile, user, isAdmin);

  const [items, setItems] = useState<RecoverableDeletedItem[]>([]);
  const [filter, setFilter] = useState<RecoveryFilter>('all');
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [pendingPermanentDelete, setPendingPermanentDelete] = useState<RecoverableDeletedItem | null>(null);

  const refreshItems = useCallback(() => {
    setItems(AccountRecoveryService.getDeletedItems(userId, userEmail));
  }, [userId, userEmail]);

  useEffect(() => {
    refreshItems();
    void AccountRecoveryService.syncFromServer(userId, userEmail).then(setItems);
    const unsub = AccountRecoveryService.subscribe(refreshItems);
    return () => unsub();
  }, [userId, userEmail, refreshItems]);

  const flashStatus = (type: 'success' | 'error', text: string) => {
    setStatusMessage({ type, text });
    setTimeout(() => {
      setStatusMessage((cur) => (cur?.text === text ? null : cur));
    }, 4500);
  };

  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      if (filter === 'all') return true;
      if (filter === 'playlists') return item.kind === 'playlist';
      if (filter === 'songs') return item.kind === 'playlist-song' || item.kind === 'track';
      if (filter === 'media') {
        return item.kind === 'video' || item.kind === 'audiobook' || item.kind === 'podcast';
      }
      return item.kind === 'comment' || item.kind === 'history' || item.kind === 'memory';
    });
  }, [items, filter]);

  const handleRestore = (item: RecoverableDeletedItem) => {
    try {
      if (item.kind === 'playlist') {
        const res = PlaylistService.restorePlaylistFromAccountVault(item.payload, userId, userEmail);
        if (!res.success) {
          flashStatus('error', res.error || 'Could not restore playlist.');
          return;
        }
        AccountRecoveryService.removeFromVault(item.id, userId, userEmail);
        flashStatus('success', `Restored playlist "${item.title}" back to your Library.`);
        return;
      }

      if (item.kind === 'playlist-song') {
        const parentId = item.parentId;
        const song = item.payload;
        if (!parentId || !song) {
          flashStatus('error', 'Missing parent playlist information for this song.');
          return;
        }
        const existingPl = PlaylistService.getPlaylistById(parentId, userId, userEmail, isAdmin);
        if (!existingPl.playlist) {
          flashStatus(
            'error',
            `Restore the playlist "${item.parentName || 'Original Playlist'}" first before restoring this song.`
          );
          return;
        }
        const addRes = PlaylistService.addItemToPlaylist(
          parentId,
          userId,
          {
            mediaId: song.mediaId,
            mediaType: song.mediaType || 'music',
            title: song.title,
            artistName: song.artistName,
            coverUrl: song.coverUrl,
            duration: song.duration,
            audioUrl: song.audioUrl,
            videoUrl: song.videoUrl,
          },
          isAdmin,
          userEmail
        );
        if (!addRes.success && !addRes.error?.toLowerCase().includes('already')) {
          flashStatus('error', addRes.error || 'Could not restore song to playlist.');
          return;
        }
        AccountRecoveryService.removeFromVault(item.id, userId, userEmail);
        flashStatus('success', `Restored "${item.title}" back into "${item.parentName || 'your playlist'}".`);
        return;
      }

      if (item.kind === 'track' && item.payload) {
        MusicCatalogService.unremoveTrack(item.payload.id, item.payload.title, item.payload.artistName);
        MusicCatalogService.publishTracks(
          [item.payload],
          item.payload.crateId || 'crate-direct',
          item.payload.albumId,
          profile?.name || userEmail || 'Account Recovery'
        );
        AccountRecoveryService.removeFromVault(item.id, userId, userEmail);
        flashStatus('success', `Restored track "${item.title}" to the platform catalog.`);
        return;
      }

      if (item.kind === 'audiobook' && item.payload) {
        MediaCatalogService.addAudiobook(item.payload);
        AccountRecoveryService.removeFromVault(item.id, userId, userEmail);
        flashStatus('success', `Restored audiobook "${item.title}".`);
        return;
      }

      if (item.kind === 'video' && item.payload) {
        MediaCatalogService.addVideo(item.payload);
        AccountRecoveryService.removeFromVault(item.id, userId, userEmail);
        flashStatus('success', `Restored video "${item.title}".`);
        return;
      }

      if (item.kind === 'podcast' && item.payload) {
        MediaCatalogService.addPodcast(item.payload);
        AccountRecoveryService.removeFromVault(item.id, userId, userEmail);
        flashStatus('success', `Restored podcast "${item.title}".`);
        return;
      }

      if (item.kind === 'comment' && item.payload) {
        SocialCommentService.restoreComment(item.payload);
        AccountRecoveryService.removeFromVault(item.id, userId, userEmail);
        flashStatus('success', 'Restored your comment back to the discussion.');
        return;
      }

      if (item.kind === 'history' && Array.isArray(item.payload)) {
        HistoryService.restoreHistoryEntries(historyUserId, item.payload);
        AccountRecoveryService.removeFromVault(item.id, userId, userEmail);
        flashStatus('success', `Restored ${item.payload.length} listening history items.`);
        return;
      }

      if (item.kind === 'memory' && item.payload) {
        const factText = item.payload.fact || item.title;
        const factCategory = item.payload.category || 'preference';
        MemoryManager.addExplicitFact(factText, factCategory, userId, 'user_stated');
        AccountRecoveryService.removeFromVault(item.id, userId, userEmail);
        flashStatus('success', `Restored AI memory "${factText}".`);
        return;
      }

      flashStatus('error', 'Unable to restore this item type.');
    } catch (err) {
      console.error('Failed to restore deleted item:', err);
      flashStatus('error', 'Something went wrong while restoring this item.');
    }
  };

  const handleConfirmPermanentDelete = () => {
    if (!pendingPermanentDelete) return;
    AccountRecoveryService.removeFromVault(pendingPermanentDelete.id, userId, userEmail);
    flashStatus('success', `Permanently removed "${pendingPermanentDelete.title}" from your Recovery Vault.`);
    setPendingPermanentDelete(null);
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="p-5 rounded-3xl bg-gradient-to-br from-emerald-500/10 via-[#120c24] to-brand-gold/10 border border-emerald-400/25 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-emerald-500/15 border border-emerald-400/35 flex items-center justify-center text-emerald-400 shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-black text-white flex items-center gap-2">
              <span>Recently Deleted — {RECOVERY_RETENTION_DAYS}-Day Account Recovery</span>
              <span className="px-2 py-0.5 rounded-full bg-white/10 text-brand-gold text-[11px] font-bold">
                {items.length}
              </span>
            </h2>
            <p className="text-xs text-neutral-300 mt-0.5 leading-relaxed">
              Every playlist, song, media item, comment, AI memory, or history snapshot you delete is safely held in your personal account vault for{' '}
              <strong className="text-white">{RECOVERY_RETENTION_DAYS} days</strong> before automatic permanent removal.
            </p>
          </div>
        </div>
      </div>

      {/* Feedback Banner */}
      {statusMessage && (
        <div
          className={`p-3.5 rounded-2xl border text-xs font-semibold flex items-center gap-2.5 animate-in fade-in ${statusMessage.type === 'success'
              ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-200'
              : 'bg-red-500/15 border-red-400/40 text-red-200'
            }`}
        >
          {statusMessage.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
          )}
          <span>{statusMessage.text}</span>
        </div>
      )}

      {/* Filter Pills */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            { id: 'all', label: 'All Deleted' },
            { id: 'playlists', label: 'Playlists' },
            { id: 'songs', label: 'Songs' },
            { id: 'media', label: 'Videos & Books' },
            { id: 'other', label: 'History, Comments & AI' },
          ] as { id: RecoveryFilter; label: string }[]
        ).map((pill) => (
          <button
            key={pill.id}
            type="button"
            onClick={() => setFilter(pill.id)}
            className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer ${filter === pill.id
                ? 'bg-brand-gold text-black shadow'
                : 'bg-white/5 text-neutral-300 hover:bg-white/10 hover:text-white border border-white/10'
              }`}
          >
            {pill.label}
          </button>
        ))}
      </div>

      {/* Items List */}
      {filteredItems.length === 0 ? (
        <div className="py-14 px-6 rounded-3xl bg-white/[0.02] border border-white/10 text-center space-y-2">
          <RotateCcw className="w-10 h-10 mx-auto text-neutral-600" />
          <p className="text-sm font-bold text-white">Your 30-Day Recovery Vault is clean</p>
          <p className="text-xs text-neutral-400 max-w-md mx-auto">
            Nothing has been deleted recently under this filter. Anything you delete across ChanceTEK One will appear here for {RECOVERY_RETENTION_DAYS} days for instant 1-click restoration.
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredItems.map((item) => {
            const daysLeft = getRecoveryDaysRemaining(item);
            return (
              <div
                key={item.id}
                className="p-3.5 sm:p-4 rounded-2xl bg-white/[0.03] hover:bg-white/[0.05] border border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="relative w-12 h-12 rounded-xl overflow-hidden bg-neutral-900 border border-white/10 shrink-0 flex items-center justify-center">
                    {item.coverUrl ? (
                      <Image
                        src={item.coverUrl}
                        alt={item.title}
                        fill
                        unoptimized
                        className="object-cover"
                      />
                    ) : (
                      <KindIcon kind={item.kind} />
                    )}
                  </div>

                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/10 text-[10px] font-bold uppercase tracking-wider text-neutral-200">
                        <KindIcon kind={item.kind} />
                        <span>{kindLabel(item.kind)}</span>
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${daysLeft <= 5
                            ? 'bg-red-500/20 text-red-300 border border-red-400/30'
                            : 'bg-emerald-500/15 text-emerald-300 border border-emerald-400/30'
                          }`}
                      >
                        <Clock className="w-3 h-3" />
                        <span>{daysLeft} {daysLeft === 1 ? 'day' : 'days'} left</span>
                      </span>
                    </div>
                    <p className="text-sm font-bold text-white truncate mt-1">{item.title}</p>
                    <p className="text-[11px] text-neutral-400 truncate">
                      {item.subtitle || 'Deleted item'} · Deleted{' '}
                      {new Date(item.deletedAt).toLocaleDateString()}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0 justify-end">
                  <button
                    type="button"
                    onClick={() => handleRestore(item)}
                    className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black text-xs font-black uppercase tracking-wider flex items-center gap-1.5 cursor-pointer transition-all hover:scale-[1.02]"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Restore</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingPermanentDelete(item)}
                    className="px-3 py-2 rounded-xl bg-white/5 hover:bg-red-500/20 border border-white/10 hover:border-red-400/40 text-neutral-300 hover:text-red-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors"
                    title="Permanently delete now"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Delete Forever</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDeleteModal
        isOpen={Boolean(pendingPermanentDelete)}
        title="Permanently Delete Item?"
        itemName={pendingPermanentDelete?.title}
        description="This will remove the item immediately from your 30-Day Account Recovery Vault. Once deleted forever, it cannot be recovered."
        recoverableFor30Days={false}
        confirmLabel="Delete Forever"
        onCancel={() => setPendingPermanentDelete(null)}
        onConfirm={handleConfirmPermanentDelete}
      />
    </div>
  );
};
