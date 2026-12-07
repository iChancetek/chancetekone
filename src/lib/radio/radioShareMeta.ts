import {
  ChancellorBroadcastSnapshot,
  OFFICIAL_RADIO_IDENTITY,
} from '@/types/aiRadio';
import { ResolvedShareMetadata } from '@/lib/sharing/shareMetadataService';

const PRODUCTION_ORIGIN = process.env.NEXT_PUBLIC_APP_URL || 'https://chancetekone.us';

export const RADIO_SHARE_COVER_PATH = '/images/radio/chancellor_radio_share_cover.jpg?v=6';

/**
 * Builds rich, crawler-safe social sharing metadata for ChanceTEK One AI Internet Radio
 * compatible with UniversalShareModal (Famio.us, Messenger, Facebook, WhatsApp, SMS/iMessage,
 * X/Twitter, Instagram, LinkedIn, Telegram, Email, Device Native Share, Copy Link).
 *
 * Uses the dedicated polished DJ Chancellor + AI Internet Radio promotional cover art and
 * attaches `?shared=1` so visitors without an account immediately enjoy 3 free songs before
 * DJ Chancellor invites them to create a free ChanceTEK One account.
 */
export function buildRadioStationShareMetadata(
  snap: ChancellorBroadcastSnapshot
): ResolvedShareMetadata {
  const params = new URLSearchParams();
  if (snap.activeStationId && snap.activeStationId !== 'all-eras') {
    params.set('station', snap.activeStationId);
  }
  params.set('shared', '1');
  const stationQuery = `?${params.toString()}`;

  const canonicalUrl = `${PRODUCTION_ORIGIN}/radio${stationQuery}`;
  const directUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/radio${stationQuery}`
      : canonicalUrl;

  const title =
    snap.activeStationId === 'all-eras'
      ? OFFICIAL_RADIO_IDENTITY.stationNameTitle
      : `${OFFICIAL_RADIO_IDENTITY.stationNameTitle} — ${snap.activeStation.shortName}`;

  const creator = `Hosted by DJ ${OFFICIAL_RADIO_IDENTITY.hostName} — ${OFFICIAL_RADIO_IDENTITY.hostRole}`;

  const nowSpinningLine =
    snap.isLive && snap.currentTrack
      ? `Now spinning "${snap.currentTrack.title}" by ${snap.currentTrack.artistName}. `
      : '';

  const description = `${nowSpinningLine}${OFFICIAL_RADIO_IDENTITY.tagline} ${snap.activeStation.name} (${snap.activeStation.decadeLabel}) — Listen to 3 songs free with DJ Chancellor on ChanceTEK One.`;

  // Always showcase the polished DJ Chancellor + AI Internet Radio Station cover art when sharing
  const coverUrl = RADIO_SHARE_COVER_PATH;

  const shareText = snap.isLive && snap.currentTrack
    ? `Tune in live to ${title} on ChanceTEK One! Now playing "${snap.currentTrack.title}" by ${snap.currentTrack.artistName} — hosted by DJ Chancellor. Listen to your first 3 songs free! "${OFFICIAL_RADIO_IDENTITY.tagline}"`
    : `Tune in live to ${title} on ChanceTEK One! ${snap.activeStation.name} — Neo Soul & R&B hosted by DJ Chancellor. Listen to your first 3 songs free! "${OFFICIAL_RADIO_IDENTITY.tagline}"`;

  const textMessageBody = `${shareText}\n\nListen Live Free (First 3 Songs): ${canonicalUrl}`;

  const encodedUrl = encodeURIComponent(canonicalUrl);
  const encodedText = encodeURIComponent(shareText);
  const encodedSms = encodeURIComponent(textMessageBody);
  const emailSubject = `Listen Live: ${title} — Hosted by DJ Chancellor`;
  const emailBody = `${shareText}\n\nTune in now (first 3 songs free):\n${canonicalUrl}\n\n— ChanceTEK One AI Internet Radio`;

  const metadataBadges: string[] = [
    snap.activeStation.decadeLabel,
    '3 Free Guest Songs',
    snap.isLive ? 'LIVE ON AIR' : '24/7 AI RADIO',
  ];
  if (snap.eligibleCount > 0) {
    metadataBadges.push(`${snap.eligibleCount} Tracks`);
  }

  return {
    id: `ai-radio-${snap.activeStationId}`,
    type: 'song',
    typeLabel: 'AI Internet Radio',
    title,
    creator,
    description,
    coverUrl,
    canonicalUrl,
    directUrl,
    shareText,
    textMessageBody,
    smsUrl: `sms:?body=${encodedSms}`,
    facebookUrl: `https://www.facebook.com/sharer/sharer.php?u=${encodedUrl}`,
    messengerUrl: `fb-messenger://share/?link=${encodedUrl}`,
    famioUrl: 'https://famio.us/',
    twitterUrl: `https://twitter.com/intent/tweet?text=${encodedText}&url=${encodedUrl}`,
    linkedInUrl: `https://www.linkedin.com/sharing/share-offsite/?url=${encodedUrl}`,
    whatsAppUrl: `https://api.whatsapp.com/send?text=${encodeURIComponent(`${shareText} ${canonicalUrl}`)}`,
    telegramUrl: `https://t.me/share/url?url=${encodedUrl}&text=${encodedText}`,
    emailSubject,
    emailBody,
    emailUrl: `mailto:?subject=${encodeURIComponent(emailSubject)}&body=${encodeURIComponent(emailBody)}`,
    metadataBadges,
  };
}

