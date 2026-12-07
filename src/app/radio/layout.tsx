import type { Metadata } from 'next';
import { OFFICIAL_RADIO_IDENTITY } from '@/types/aiRadio';

const PRODUCTION_ORIGIN = process.env.NEXT_PUBLIC_APP_URL || 'https://chancetekone.us';
const RADIO_CANONICAL_URL = `${PRODUCTION_ORIGIN}/radio`;
const RADIO_OG_IMAGE = `${PRODUCTION_ORIGIN}/images/radio/chancellor_radio_share_cover.jpg?v=6`;

export const metadata: Metadata = {
  title: `${OFFICIAL_RADIO_IDENTITY.stationNameTitle} — Neo Soul & R&B Hosted by DJ Chancellor`,
  description: `${OFFICIAL_RADIO_IDENTITY.tagline} Listen to your first 3 songs free — Neo Soul & R&B (All Eras, 70s–80s, 90s–2000s) hosted live by DJ Chancellor on ChanceTEK One.`,
  alternates: {
    canonical: RADIO_CANONICAL_URL,
  },
  openGraph: {
    type: 'website',
    url: RADIO_CANONICAL_URL,
    siteName: 'ChanceTEK One',
    title: `${OFFICIAL_RADIO_IDENTITY.stationName} · Hosted by DJ Chancellor`,
    description: `${OFFICIAL_RADIO_IDENTITY.tagline} Listen to your first 3 songs free — All Eras, 70s–80s, and 90s–2000s Neo Soul & R&B hosted and mixed live by DJ Chancellor.`,
    images: [
      {
        url: RADIO_OG_IMAGE,
        secureUrl: RADIO_OG_IMAGE,
        type: 'image/jpeg',
        width: 1200,
        height: 630,
        alt: `${OFFICIAL_RADIO_IDENTITY.stationNameTitle} — Hosted by DJ Chancellor`,
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: `${OFFICIAL_RADIO_IDENTITY.stationName} · Hosted by DJ Chancellor`,
    description: `${OFFICIAL_RADIO_IDENTITY.tagline} Listen to your first 3 songs free — Neo Soul & R&B hosted live by DJ Chancellor.`,
    images: [RADIO_OG_IMAGE],
  },
  other: {
    'og:image:secure_url': RADIO_OG_IMAGE,
    'og:image:type': 'image/jpeg',
  },
};

export default function RadioLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}

