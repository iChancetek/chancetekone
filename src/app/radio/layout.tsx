import type { Metadata } from 'next';
import { OFFICIAL_RADIO_IDENTITY } from '@/types/aiRadio';

const PRODUCTION_ORIGIN = process.env.NEXT_PUBLIC_APP_URL || 'https://chancetekone.us';
const RADIO_CANONICAL_URL = `${PRODUCTION_ORIGIN}/radio`;
const RADIO_OG_IMAGE = `${PRODUCTION_ORIGIN}/images/radio/chancellor_studio_hero.jpg`;

export const metadata: Metadata = {
  title: `${OFFICIAL_RADIO_IDENTITY.stationNameTitle} — Neo Soul & R&B Hosted by Chancellor`,
  description: `${OFFICIAL_RADIO_IDENTITY.tagline} ${OFFICIAL_RADIO_IDENTITY.primaryBranding}`,
  alternates: {
    canonical: RADIO_CANONICAL_URL,
  },
  openGraph: {
    type: 'website',
    url: RADIO_CANONICAL_URL,
    siteName: 'ChanceTEK One',
    title: `${OFFICIAL_RADIO_IDENTITY.stationName} · Hosted by Chancellor`,
    description: `${OFFICIAL_RADIO_IDENTITY.tagline} Tune in live to All Eras, 70s–80s, and 90s–2000s Neo Soul & R&B selected and mixed by Chancellor.`,
    images: [
      {
        url: RADIO_OG_IMAGE,
        width: 1200,
        height: 630,
        alt: OFFICIAL_RADIO_IDENTITY.stationNameTitle,
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: `${OFFICIAL_RADIO_IDENTITY.stationName} · Hosted by Chancellor`,
    description: `${OFFICIAL_RADIO_IDENTITY.tagline} Neo Soul & R&B mixed live by Chancellor.`,
    images: [RADIO_OG_IMAGE],
  },
};

export default function RadioLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}

