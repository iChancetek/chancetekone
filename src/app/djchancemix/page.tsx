import React, { Suspense } from 'react';
import type { Metadata } from 'next';
import { DJChanceMixStudio } from '@/components/djchancemix/DJChanceMixStudio';
import { DJChanceMixErrorBoundary } from '@/components/djchancemix/DJChanceMixErrorBoundary';
import { getServerPlaylistById } from '@/lib/server/playlistStore';
import { Disc3 } from 'lucide-react';

const PRODUCTION_ORIGIN = process.env.NEXT_PUBLIC_APP_URL || 'https://chancetekone.us';

function toAbsoluteCoverUrl(url?: string | null): string {
  if (!url || !url.trim() || url.startsWith('data:') || url.startsWith('blob:')) {
    return `${PRODUCTION_ORIGIN}/images/studio_cover.jpg`;
  }
  if (url.startsWith('http://') || url.startsWith('https://')) return url;
  return `${PRODUCTION_ORIGIN}${url.startsWith('/') ? url : `/${url}`}`;
}

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}): Promise<Metadata> {
  const resolved = await searchParams;
  const rawPlaylist = resolved?.playlist;
  const playlistId =
    typeof rawPlaylist === 'string'
      ? rawPlaylist.trim()
      : Array.isArray(rawPlaylist)
        ? rawPlaylist[0]?.trim() || ''
        : '';

  if (playlistId) {
    try {
      const playlist = await getServerPlaylistById(playlistId, undefined);
      if (playlist) {
        const title = `${playlist.name} — Live in DJChanceMix | ChanceTEK One`;
        const description =
          playlist.description?.trim() ||
          `Mix, scratch, and experience "${playlist.name}" (${playlist.itemCount} tracks curated by ${playlist.ownerName}) live on dual turntables in DJChanceMix on ChanceTEK One.`;
        const cover = toAbsoluteCoverUrl(playlist.coverUrl || playlist.items?.[0]?.coverUrl);
        return {
          title,
          description,
          openGraph: {
            title,
            description,
            type: 'music.playlist',
            url: `${PRODUCTION_ORIGIN}/djchancemix?playlist=${encodeURIComponent(playlist.id)}&shared=1`,
            images: [{ url: cover, width: 1200, height: 1200, alt: playlist.name }],
          },
          twitter: {
            card: 'summary_large_image',
            title,
            description,
            images: [cover],
          },
        };
      }
    } catch {
      // Fall back to default DJChanceMix metadata cleanly
    }
  }

  return {
    title: 'DJChanceMix — Let the music flow.',
    description:
      'Intelligent AI-powered music mixing & beat-matched AutoMix studio on ChanceTEK One. Real-time BPM sync, Camelot harmonic mixing, dual-deck waveforms, vinyl scratching, and per-deck beat-synced Echo FX.',
  };
}

export default function DJChanceMixPage() {
  return (
    <DJChanceMixErrorBoundary>
      <Suspense
        fallback={
          <div className="py-24 flex flex-col items-center justify-center gap-3 text-neutral-400">
            <Disc3 className="w-8 h-8 text-brand-gold animate-spin-slow" />
            <p className="text-xs font-mono uppercase tracking-widest">
              Initializing DJChanceMix Dual-Deck DSP Engine...
            </p>
          </div>
        }
      >
        <DJChanceMixStudio />
      </Suspense>
    </DJChanceMixErrorBoundary>
  );
}
