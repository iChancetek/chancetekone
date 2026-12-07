import {
  ChancellorBroadcastSnapshot,
  OFFICIAL_RADIO_IDENTITY,
} from '@/types/aiRadio';
import { ResolvedShareMetadata } from '@/lib/sharing/shareMetadataService';

const PRODUCTION_ORIGIN = process.env.NEXT_PUBLIC_APP_URL || 'https://chancetekone.us';

/**
 * Builds rich, crawler-safe social sharing metadata for ChanceTEK One AI Internet Radio
 * compatible with UniversalShareModal (Famio.us, Messenger, Facebook, WhatsApp, SMS/iMessage,
 * X/Twitter, Instagram, LinkedIn, Telegram, Email, Device Native Share, Copy Link).
 */
export function buildRadioStationShareMetadata(
  snap: ChancellorBroadcastSnapshot
): ResolvedShareMetadata {
  const stationQuery =
    snap.activeStationId && snap.activeStationId !== 'all-eras'
      ? `?station=${encodeURIComponent(snap.activeStationId)}`
      : '';

  const canonicalUrl = `${PRODUCTION_ORIGIN}/radio${stationQuery}`;
  const directUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/radio${stationQuery}`
      : canonicalUrl;

  const title =
    snap.activeStationId === 'all-eras'
      ? OFFICIAL_RADIO_IDENTITY.stationNameTitle
      : `${OFFICIAL_RADIO_IDENTITY.stationNameTitle} — ${snap.activeStation.shortName}`;

  const creator = `Hosted by ${OFFICIAL_RADIO_IDENTITY.hostName} — ${OFFICIAL_RADIO_IDENTITY.hostRole}`;

  const nowSpinningLine =
    snap.isLive && snap.currentTrack
      ? `Now spinning "${snap.currentTrack.title}" by ${snap.currentTrack.artistName}. `
      : '';

  const description = `${nowSpinningLine}${OFFICIAL_RADIO_IDENTITY.tagline} ${snap.activeStation.name} (${snap.activeStation.decadeLabel}) — Neo Soul & R&B selected and mixed live by Chancellor.`;

  const coverUrl =
    snap.isLive && snap.currentTrack?.coverUrl
      ? snap.currentTrack.coverUrl
      : '/images/radio/chancellor_studio_hero.jpg';

  const shareText = snap.isLive && snap.currentTrack
    ? `Tune in live to ${title} on ChanceTEK One! Now playing "${snap.currentTrack.title}" by ${snap.currentTrack.artistName} — mixed by Chancellor. "${OFFICIAL_RADIO_IDENTITY.tagline}"`
    : `Tune in live to ${title} on ChanceTEK One! ${snap.activeStation.name} — Neo Soul & R&B hosted by Chancellor. "${OFFICIAL_RADIO_IDENTITY.tagline}"`;

  const textMessageBody = `${shareText}\n\nListen Live: ${canonicalUrl}`;

  const encodedUrl = encodeURIComponent(canonicalUrl);
  const encodedText = encodeURIComponent(shareText);
  const encodedSms = encodeURIComponent(textMessageBody);
  const emailSubject = `Listen Live: ${title} on ChanceTEK One`;
  const emailBody = `${shareText}\n\nTune in now:\n${canonicalUrl}\n\n— ChanceTEK One AI Internet Radio`;

  const metadataBadges: string[] = [
    snap.activeStation.decadeLabel,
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

