import fs from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '../../../../../firebaseAdmin.js';
import { canUseFirebaseAdmin } from '@/lib/server/catalogStore';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
};

export interface ReplicationLogRecord {
  id: string;
  runId: string | null;
  date: string;
  time: string;
  timestamp: string;
  mediaType: string;
  targetArea: string;
  itemId: string;
  title: string;
  creator: string;
  albumTitle: string | null;
  triggerSource: string;
  outcome: 'overwritten' | 'replicated' | string;
  sourcePlatform: string;
}

function readLocalReplicationLogs(): ReplicationLogRecord[] {
  try {
    const file = path.join(process.cwd(), '.data', 'replication_logs.json');
    if (!fs.existsSync(file)) return [];
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function GET(req: NextRequest) {
  const limitParam = Number(req.nextUrl.searchParams.get('limit') || 100);
  const limit = Math.max(1, Math.min(500, Number.isFinite(limitParam) ? Math.floor(limitParam) : 100));
  const mediaTypeFilter = (req.nextUrl.searchParams.get('mediaType') || '').trim().toLowerCase();
  const runIdFilter = (req.nextUrl.searchParams.get('runId') || '').trim();

  let logs: ReplicationLogRecord[] = [];
  let source: 'firestore' | 'local' = 'local';

  if (canUseFirebaseAdmin()) {
    try {
      const { adminDb } = await getFirebaseAdmin();
      const snap = await adminDb
        .collection('replication_logs')
        .orderBy('timestamp', 'desc')
        .limit(limit)
        .get();

      logs = snap.docs.map((doc: any) => {
        const d = doc.data() || {};
        const ts = String(d.timestamp || '');
        return {
          id: doc.id,
          runId: d.runId ?? null,
          date: String(d.date || (ts ? ts.slice(0, 10) : '')),
          time: String(d.time || (ts ? `${ts.slice(11, 19)} UTC` : '')),
          timestamp: ts,
          mediaType: String(d.mediaType || 'music'),
          targetArea: String(d.targetArea || 'music'),
          itemId: String(d.itemId || ''),
          title: String(d.title || 'Untitled'),
          creator: String(d.creator || '8 Of Spades Works'),
          albumTitle: d.albumTitle ?? null,
          triggerSource: String(d.triggerSource || 'manual_agent'),
          outcome: String(d.outcome || 'replicated'),
          sourcePlatform: String(d.sourcePlatform || '8ofspadesworks'),
        };
      });
      source = 'firestore';
    } catch (err) {
      console.warn('[Replication Logs API] Firestore read fallback to local mirror:', err);
      logs = readLocalReplicationLogs();
      source = 'local';
    }
  } else {
    logs = readLocalReplicationLogs();
    source = 'local';
  }

  if (mediaTypeFilter) {
    logs = logs.filter(
      (l) =>
        l.mediaType.toLowerCase() === mediaTypeFilter ||
        l.targetArea.toLowerCase() === mediaTypeFilter
    );
  }
  if (runIdFilter) {
    logs = logs.filter((l) => l.runId === runIdFilter);
  }

  return NextResponse.json(
    {
      ok: true,
      source,
      count: logs.length,
      logs: logs.slice(0, limit),
    },
    { headers: NO_STORE_HEADERS }
  );
}

