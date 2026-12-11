import {
  CommercialDailyBriefingPayload,
  VerifiedCryptoQuote,
  VerifiedMarketIndexQuote,
} from '@/types/aiRadio';

/**
 * Determines whether a given commercial break (1-indexed: Break #1, #2, #3...)
 * should include the live Stock Market, Crypto & National Current Events News briefing.
 * Included on alternating breaks (#1, #3, #5...) so SOME commercials deliver live
 * markets/crypto/national news while the remaining breaks keep the classic station/weather/culture flow.
 */
export function shouldIncludeDailyBriefingInBreak(breakNumber: number): boolean {
  if (!Number.isFinite(breakNumber) || breakNumber < 1) return false;
  return Math.floor(breakNumber) % 2 === 1;
}

function formatSpokenPercentDirection(pct: number): string {
  const rounded = Math.round(Math.abs(pct) * 10) / 10;
  if (rounded < 0.05) return 'holding steady';
  const dir = pct > 0 ? 'up' : 'down';
  const numStr = Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
  return `${dir} ${numStr} percent`;
}

function formatSpokenUsdPrice(priceUsd: number): string {
  if (priceUsd >= 1000) {
    return `$${Math.round(priceUsd).toLocaleString('en-US')}`;
  }
  if (priceUsd >= 10) {
    return `$${Math.round(priceUsd).toLocaleString('en-US')}`;
  }
  return `$${priceUsd.toFixed(2)}`;
}

function formatStockClause(q: VerifiedMarketIndexQuote): string {
  return `the ${q.name} is ${formatSpokenPercentDirection(q.changePercent)}`;
}

function formatCryptoClause(q: VerifiedCryptoQuote): string {
  return `${q.name} is near ${formatSpokenUsdPrice(q.priceUsd)}, ${formatSpokenPercentDirection(q.changePercent24h)}`;
}

/**
 * Formats verified live Stock Market, Crypto, and National Current Events News into
 * concise, smooth, broadcast-ready radio speech for DJ Chancellor.
 * STRICT ZERO-FABRICATION POLICY: returns empty string if no verified data is supplied.
 */
export function buildDailyBriefingSpeech(briefing?: CommercialDailyBriefingPayload | null): string {
  if (!briefing) return '';

  const parts: string[] = [];

  const validStocks = (briefing.stocks || [])
    .filter((s) => s && s.name && Number.isFinite(s.price) && s.price > 0 && Number.isFinite(s.changePercent))
    .slice(0, 3);

  if (validStocks.length > 0) {
    const clauses = validStocks.map(formatStockClause);
    const joined =
      clauses.length === 1
        ? clauses[0]
        : clauses.length === 2
          ? `${clauses[0]}, and ${clauses[1]}`
          : `${clauses.slice(0, -1).join(', ')}, and ${clauses[clauses.length - 1]}`;
    parts.push(`Here's a quick look at today's markets: ${joined}.`);
  }

  const validCrypto = (briefing.crypto || [])
    .filter(
      (c) =>
        c &&
        c.name &&
        Number.isFinite(c.priceUsd) &&
        c.priceUsd > 0 &&
        Number.isFinite(c.changePercent24h)
    )
    .slice(0, 2);

  if (validCrypto.length > 0) {
    const clauses = validCrypto.map(formatCryptoClause);
    const joined = clauses.length === 1 ? clauses[0] : `${clauses[0]}, while ${clauses[1]}`;
    parts.push(`In crypto, ${joined}.`);
  }

  const headline = briefing.nationalHeadline;
  if (headline && headline.title && headline.title.trim().length >= 8) {
    const cleanTitle = headline.title.trim().replace(/\.+$/, '');
    const src = headline.source?.trim();
    parts.push(
      src
        ? `And in today's national news from ${src}: ${cleanTitle}.`
        : `And in today's national news: ${cleanTitle}.`
    );
  }

  return parts.join(' ');
}

