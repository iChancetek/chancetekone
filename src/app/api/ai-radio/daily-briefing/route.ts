import { NextResponse } from 'next/server';
import { getVerifiedDailyBriefing } from '@/lib/server/dailyBriefingService';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store, no-cache, must-revalidate' };

/**
 * GET /api/ai-radio/daily-briefing
 * Fetches verified live Stock Market indices (S&P 500, Dow Jones, Nasdaq),
 * Crypto quotes (Bitcoin, Ethereum, Solana), and today's U.S. National Current Events News.
 * STRICT ZERO-FABRICATION POLICY: never invents numbers or headlines if feeds are unreachable.
 */
export async function GET() {
  try {
    const report = await getVerifiedDailyBriefing();
    return NextResponse.json(
      { ok: report.available, available: report.available, briefing: report },
      { headers: NO_STORE }
    );
  } catch (err: any) {
    return NextResponse.json(
      {
        ok: false,
        available: false,
        briefing: null,
        reason: err?.message || 'Daily briefing lookup failed.',
      },
      { headers: NO_STORE }
    );
  }
}
