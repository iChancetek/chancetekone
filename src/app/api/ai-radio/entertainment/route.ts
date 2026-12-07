import { NextResponse } from 'next/server';
import { VerifiedEntertainmentHeadline, VerifiedEntertainmentReport } from '@/types/aiRadio';
import { getServerAiRadioConfig } from '@/lib/server/aiRadioStore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store, no-cache, must-revalidate' };
const CACHE_TTL_MS = 15 * 60 * 1000;

let entertainmentCache: { report: VerifiedEntertainmentReport; ts: number } | null = null;

const PUBLIC_MUSIC_FEEDS: Array<{ source: string; url: string }> = [
  { source: 'Billboard Music', url: 'https://www.billboard.com/c/music/rb-hip-hop/feed/' },
  { source: 'NPR Music', url: 'https://feeds.npr.org/1039/rss.xml' },
  { source: 'Pitchfork', url: 'https://pitchfork.com/feed/feed-news/rss' },
];

function decodeXmlEntities(str: string): string {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#8217;/g, "'")
    .replace(/&#8216;/g, "'")
    .replace(/&#8220;/g, '"')
    .replace(/&#8221;/g, '"')
    .replace(/&#8211;/g, '-')
    .replace(/&#8212;/g, '—')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseRssItems(xml: string, source: string): VerifiedEntertainmentHeadline[] {
  const items: VerifiedEntertainmentHeadline[] = [];
  const itemMatches = xml.match(/<item[\s\S]*?<\/item>/gi) || [];

  for (let i = 0; i < itemMatches.length && items.length < 6; i++) {
    const block = itemMatches[i];
    const titleMatch = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const descMatch = block.match(/<description[^>]*>([\s\S]*?)<\/description>/i);
    const dateMatch = block.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i);
    const linkMatch = block.match(/<link[^>]*>([\s\S]*?)<\/link>/i);

    const title = titleMatch ? decodeXmlEntities(titleMatch[1]).slice(0, 160) : '';
    if (!title || title.length < 12) continue;

    const rawDesc = descMatch ? decodeXmlEntities(descMatch[1]) : '';
    const summary = rawDesc.slice(0, 220);
    const publishedAt = dateMatch ? decodeXmlEntities(dateMatch[1]) : new Date().toISOString();
    const link = linkMatch ? decodeXmlEntities(linkMatch[1]) : undefined;

    items.push({
      id: `ent_${source.toLowerCase().replace(/[^a-z0-9]/g, '')}_${i}_${title.slice(0, 18).replace(/[^a-z0-9]/gi, '')}`,
      title,
      summary,
      source,
      publishedAt,
      link,
    });
  }

  return items;
}

async function fetchFeedText(url: string, timeoutMs = 4_500): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      cache: 'no-store',
      headers: {
        'User-Agent': 'ChanceTEKOneAIRadio/1.0 (+https://chancetekone.us)',
        Accept: 'application/rss+xml, application/xml, text/xml',
      },
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * GET /api/ai-radio/entertainment
 * Fetches verified live music & R&B/Soul culture headlines from public music feeds.
 * STRICT ZERO-FABRICATION POLICY: never invents headlines if feeds are unavailable.
 */
export async function GET() {
  try {
    const cfg = await getServerAiRadioConfig();
    if (!cfg.entertainmentEnabled) {
      return NextResponse.json(
        { ok: false, available: false, items: [], reason: 'Entertainment updates disabled by station administrator.' },
        { headers: NO_STORE }
      );
    }

    if (entertainmentCache && Date.now() - entertainmentCache.ts < CACHE_TTL_MS) {
      return NextResponse.json(
        { ok: true, available: entertainmentCache.report.available, entertainment: entertainmentCache.report },
        { headers: NO_STORE }
      );
    }

    const settled = await Promise.all(
      PUBLIC_MUSIC_FEEDS.map(async (feed) => {
        const xml = await fetchFeedText(feed.url);
        return xml ? parseRssItems(xml, feed.source) : [];
      })
    );

    const allItems = settled.flat();
    // Prioritize Neo Soul / R&B / Soul / Music Awards / Album & Tour news
    const soulKeywords = /r&b|neo.?soul|soul|grammy|album|tour|single|concert|singer|producer|billboard|bet|music/i;
    const sorted = allItems.sort((a, b) => {
      const aMatch = soulKeywords.test(`${a.title} ${a.summary}`) ? 1 : 0;
      const bMatch = soulKeywords.test(`${b.title} ${b.summary}`) ? 1 : 0;
      return bMatch - aMatch;
    });

    const deduped: VerifiedEntertainmentHeadline[] = [];
    const seen = new Set<string>();
    for (const item of sorted) {
      const key = item.title.toLowerCase().slice(0, 48);
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(item);
      if (deduped.length >= 10) break;
    }

    const report: VerifiedEntertainmentReport = {
      available: deduped.length > 0,
      items: deduped,
      fetchedAt: new Date().toISOString(),
    };

    entertainmentCache = { report, ts: Date.now() };
    return NextResponse.json(
      { ok: report.available, available: report.available, entertainment: report },
      { headers: NO_STORE }
    );
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, available: false, items: [], reason: err?.message || 'Entertainment lookup failed.' },
      { headers: NO_STORE }
    );
  }
}

