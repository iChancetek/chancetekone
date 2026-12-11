import {
  CommercialDailyBriefingPayload,
  VerifiedCryptoQuote,
  VerifiedDailyBriefingReport,
  VerifiedMarketIndexQuote,
  VerifiedNationalHeadline,
} from '@/types/aiRadio';

const CACHE_TTL_MS = 10 * 60 * 1000; // 10-minute live cache

let briefingCache: { report: VerifiedDailyBriefingReport; ts: number } | null = null;
let serverHeadlineCursor = -1;

const MARKET_INDICES: Array<{ symbol: string; encoded: string; name: string }> = [
  { symbol: '^GSPC', encoded: '%5EGSPC', name: 'S&P 500' },
  { symbol: '^DJI', encoded: '%5EDJI', name: 'Dow Jones' },
  { symbol: '^IXIC', encoded: '%5EIXIC', name: 'Nasdaq' },
];

const CRYPTO_ASSETS: Array<{ cgId: string; yahooSymbol: string; symbol: string; name: string }> = [
  { cgId: 'bitcoin', yahooSymbol: 'BTC-USD', symbol: 'BTC', name: 'Bitcoin' },
  { cgId: 'ethereum', yahooSymbol: 'ETH-USD', symbol: 'ETH', name: 'Ethereum' },
  { cgId: 'solana', yahooSymbol: 'SOL-USD', symbol: 'SOL', name: 'Solana' },
];

const PUBLIC_NATIONAL_NEWS_FEEDS: Array<{ source: string; url: string }> = [
  { source: 'NPR National', url: 'https://feeds.npr.org/1003/rss.xml' },
  { source: 'CBS News', url: 'https://www.cbsnews.com/latest/rss/us' },
  { source: 'ABC News', url: 'https://abcnews.go.com/abcnews/usheadlines' },
  { source: 'NPR News', url: 'https://feeds.npr.org/1001/rss.xml' },
];

export function decodeBroadcastXmlEntities(str: string): string {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#0*39;/g, "'")
    .replace(/&#x0*27;/gi, "'")
    .replace(/&#8217;/g, "'")
    .replace(/&#8216;/g, "'")
    .replace(/&#8220;/g, '"')
    .replace(/&#8221;/g, '"')
    .replace(/&#8211;/g, '-')
    .replace(/&#8212;/g, '—')
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code >= 32 && code <= 126 ? String.fromCharCode(code) : ' ';
    })
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isSpokenWorthyNationalHeadline(title: string): boolean {
  const t = title.trim();
  if (t.length < 18) return false;
  // Exclude interactive quiz / fill-in-the-blank / puzzle entries that sound awkward when spoken aloud
  if (/\b(news\s+quiz|fill\s+in\s+the\s+blank|crossword|wordle|podcast\s+episode)\b/i.test(t)) {
    return false;
  }
  if (/_{2,}/.test(t)) return false;
  return true;
}

async function fetchWithTimeout(
  url: string,
  accept: string,
  timeoutMs = 4_500
): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      cache: 'no-store',
      headers: {
        'User-Agent': 'ChanceTEKOneAIRadio/1.0 (+https://chancetekone.us)',
        Accept: accept,
      },
    });
    return res.ok ? res : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchYahooChartQuote(
  encodedSymbol: string
): Promise<{ price: number; changePercent: number } | null> {
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  for (const host of hosts) {
    const res = await fetchWithTimeout(
      `https://${host}/v8/finance/chart/${encodedSymbol}?interval=1d&range=2d`,
      'application/json'
    );
    if (!res) continue;
    try {
      const json = await res.json();
      const meta = json?.chart?.result?.[0]?.meta;
      const price = Number(meta?.regularMarketPrice);
      const prevClose = Number(meta?.chartPreviousClose ?? meta?.previousClose);
      if (Number.isFinite(price) && price > 0 && Number.isFinite(prevClose) && prevClose > 0) {
        const changePercent = ((price - prevClose) / prevClose) * 100;
        if (Number.isFinite(changePercent) && Math.abs(changePercent) < 60) {
          return {
            price: Math.round(price * 100) / 100,
            changePercent: Math.round(changePercent * 100) / 100,
          };
        }
      }
    } catch {
      // Try next host
    }
  }
  return null;
}

async function fetchLiveStockIndices(): Promise<VerifiedMarketIndexQuote[]> {
  const settled = await Promise.all(
    MARKET_INDICES.map(async (idx) => {
      const quote = await fetchYahooChartQuote(idx.encoded);
      if (!quote) return null;
      return {
        symbol: idx.symbol,
        name: idx.name,
        price: quote.price,
        changePercent: quote.changePercent,
      };
    })
  );
  return settled.filter((q): q is VerifiedMarketIndexQuote => q !== null);
}

async function fetchLiveCryptoQuotes(): Promise<VerifiedCryptoQuote[]> {
  // Primary: CoinGecko public spot & 24h change endpoint
  const res = await fetchWithTimeout(
    'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum,solana&vs_currencies=usd&include_24hr_change=true',
    'application/json'
  );

  if (res) {
    try {
      const json = await res.json();
      const quotes: VerifiedCryptoQuote[] = [];
      for (const asset of CRYPTO_ASSETS) {
        const entry = json?.[asset.cgId];
        const priceUsd = Number(entry?.usd);
        const changePercent24h = Number(entry?.usd_24h_change);
        if (
          Number.isFinite(priceUsd) &&
          priceUsd > 0 &&
          Number.isFinite(changePercent24h) &&
          Math.abs(changePercent24h) < 80
        ) {
          quotes.push({
            symbol: asset.symbol,
            name: asset.name,
            priceUsd: Math.round(priceUsd * 100) / 100,
            changePercent24h: Math.round(changePercent24h * 100) / 100,
          });
        }
      }
      if (quotes.length > 0) return quotes;
    } catch {
      // Fall through to Yahoo Finance crypto pairs
    }
  }

  // Fallback: Yahoo Finance live spot crypto pairs (BTC-USD, ETH-USD, SOL-USD)
  const fallbackSettled = await Promise.all(
    CRYPTO_ASSETS.map(async (asset) => {
      const quote = await fetchYahooChartQuote(asset.yahooSymbol);
      if (!quote) return null;
      return {
        symbol: asset.symbol,
        name: asset.name,
        priceUsd: quote.price,
        changePercent24h: quote.changePercent,
      };
    })
  );
  return fallbackSettled.filter((q): q is VerifiedCryptoQuote => q !== null);
}

function parseNationalRssItems(xml: string, source: string): VerifiedNationalHeadline[] {
  const items: VerifiedNationalHeadline[] = [];
  const itemMatches = xml.match(/<item[\s\S]*?<\/item>/gi) || [];
  const nowMs = Date.now();
  const maxAgeMs = 48 * 60 * 60 * 1000;

  for (let i = 0; i < itemMatches.length && items.length < 6; i++) {
    const block = itemMatches[i];
    const titleMatch = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const dateMatch = block.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i);
    const linkMatch = block.match(/<link[^>]*>([\s\S]*?)<\/link>/i);

    const title = titleMatch ? decodeBroadcastXmlEntities(titleMatch[1]).slice(0, 150) : '';
    if (!title || !isSpokenWorthyNationalHeadline(title)) continue;

    const publishedAt = dateMatch ? decodeBroadcastXmlEntities(dateMatch[1]) : new Date().toISOString();
    const parsedTime = Date.parse(publishedAt);
    if (Number.isFinite(parsedTime) && nowMs - parsedTime > maxAgeMs) {
      continue;
    }

    const link = linkMatch ? decodeBroadcastXmlEntities(linkMatch[1]) : undefined;
    items.push({
      id: `nat_${source.toLowerCase().replace(/[^a-z0-9]/g, '')}_${i}_${title.slice(0, 18).replace(/[^a-z0-9]/gi, '')}`,
      title,
      source,
      publishedAt,
      link,
    });
  }

  return items;
}

async function fetchLiveNationalNews(): Promise<VerifiedNationalHeadline[]> {
  const settled = await Promise.all(
    PUBLIC_NATIONAL_NEWS_FEEDS.map(async (feed) => {
      const res = await fetchWithTimeout(
        feed.url,
        'application/rss+xml, application/xml, text/xml'
      );
      if (!res) return [];
      try {
        const xml = await res.text();
        return parseNationalRssItems(xml, feed.source);
      } catch {
        return [];
      }
    })
  );

  const deduped: VerifiedNationalHeadline[] = [];
  const seen = new Set<string>();
  for (const item of settled.flat()) {
    const key = item.title.toLowerCase().slice(0, 48);
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
    if (deduped.length >= 8) break;
  }
  return deduped;
}

/**
 * Fetches and caches verified live Stock Market indices (S&P 500, Dow Jones, Nasdaq),
 * Crypto quotes (Bitcoin, Ethereum, Solana), and today's U.S. National Current Events News.
 * Shared by BOTH GET /api/ai-radio/daily-briefing and server-side auto-injection in /api/ai-radio/chancellor.
 */
export async function getVerifiedDailyBriefing(): Promise<VerifiedDailyBriefingReport> {
  if (briefingCache && Date.now() - briefingCache.ts < CACHE_TTL_MS) {
    return briefingCache.report;
  }

  const [stocks, crypto, nationalNews] = await Promise.all([
    fetchLiveStockIndices(),
    fetchLiveCryptoQuotes(),
    fetchLiveNationalNews(),
  ]);

  const available = stocks.length > 0 || crypto.length > 0 || nationalNews.length > 0;
  const report: VerifiedDailyBriefingReport = {
    available,
    stocks,
    crypto,
    nationalNews,
    fetchedAt: new Date().toISOString(),
  };

  if (available) {
    briefingCache = { report, ts: Date.now() };
  }

  return report;
}

/**
 * Builds a concise rotating commercial briefing payload directly on the server when
 * a client (including cached mobile PWAs) omits `dailyBriefing` on a commercial break.
 */
export async function getServerAutoCommercialDailyBriefing(): Promise<CommercialDailyBriefingPayload | null> {
  try {
    const report = await getVerifiedDailyBriefing();
    if (!report.available) return null;

    let nationalHeadline: VerifiedNationalHeadline | null = null;
    if (report.nationalNews.length > 0) {
      serverHeadlineCursor = (serverHeadlineCursor + 1) % report.nationalNews.length;
      nationalHeadline = report.nationalNews[serverHeadlineCursor];
    }

    const stocks = report.stocks.slice(0, 3);
    const crypto = report.crypto.slice(0, 2);
    if (stocks.length === 0 && crypto.length === 0 && !nationalHeadline) return null;

    return {
      stocks,
      crypto,
      nationalHeadline,
    };
  } catch {
    return null;
  }
}

