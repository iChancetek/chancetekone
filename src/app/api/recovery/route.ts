import fs from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '../../../../firebaseAdmin.js';
import { canUseFirebaseAdmin } from '@/lib/server/catalogStore';
import { encodeDocId } from '@/lib/catalog/cloudShared';

export const dynamic = 'force-dynamic';

const COLLECTION = 'account_recovery_vault';
const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' };
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

function sanitizeAccountKey(raw: string | null | undefined): string {
  const clean = String(raw || '').trim().toLowerCase().slice(0, 160);
  return clean && clean !== 'guest' ? clean : '';
}

function getLocalFilePath(): string {
  return path.join(process.cwd(), '.data', 'account_recovery_vault.json');
}

function readLocalStore(): Record<string, any[]> {
  try {
    const file = getLocalFilePath();
    if (!fs.existsSync(file)) return {};
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalStore(store: Record<string, any[]>): void {
  try {
    const dir = path.join(process.cwd(), '.data');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(getLocalFilePath(), JSON.stringify(store, null, 2), 'utf-8');
  } catch {}
}

function filterActive30Days(items: any[]): any[] {
  const now = Date.now();
  return items.filter((it) => {
    if (!it || typeof it !== 'object') return false;
    const exp = Date.parse(it.expiresAt || '');
    if (Number.isFinite(exp)) return exp > now;
    const del = Date.parse(it.deletedAt || '');
    return Number.isFinite(del) ? del + THIRTY_DAYS_MS > now : true;
  });
}

export async function GET(req: NextRequest) {
  const accountKey = sanitizeAccountKey(req.nextUrl.searchParams.get('accountKey'));
  if (!accountKey) {
    return NextResponse.json({ ok: true, items: [] }, { headers: NO_STORE });
  }

  let items: any[] = [];
  if (canUseFirebaseAdmin()) {
    try {
      const { adminDb } = await getFirebaseAdmin();
      const doc = await adminDb.collection(COLLECTION).doc(encodeDocId(accountKey)).get();
      if (doc.exists) {
        const data = doc.data() || {};
        items = filterActive30Days(Array.isArray(data.items) ? data.items : []);
      }
      return NextResponse.json({ ok: true, source: 'firestore', items }, { headers: NO_STORE });
    } catch (err) {
      console.warn('[Recovery API] Firestore read fallback:', err);
    }
  }

  const store = readLocalStore();
  items = filterActive30Days(store[accountKey] || []);
  return NextResponse.json({ ok: true, source: 'local', items }, { headers: NO_STORE });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const accountKey = sanitizeAccountKey(body?.accountKey);
    const action = String(body?.action || '');

    if (!accountKey) {
      return NextResponse.json({ ok: false, error: 'Missing accountKey' }, { status: 400, headers: NO_STORE });
    }

    const updateItems = (existing: any[]): any[] => {
      let next = filterActive30Days(Array.isArray(existing) ? existing : []);
      if (action === 'archive' && body.item && body.item.id) {
        next = [body.item, ...next.filter((i) => i.id !== body.item.id)].slice(0, 200);
      } else if (action === 'purge' && body.recoveryId) {
        next = next.filter((i) => i.id !== body.recoveryId);
      }
      return next;
    };

    if (canUseFirebaseAdmin()) {
      try {
        const { adminDb } = await getFirebaseAdmin();
        const ref = adminDb.collection(COLLECTION).doc(encodeDocId(accountKey));
        const snap = await ref.get();
        const existing = snap.exists ? snap.data()?.items || [] : [];
        const updated = updateItems(existing);
        await ref.set(
          {
            accountKey,
            items: updated,
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );
        return NextResponse.json({ ok: true, count: updated.length }, { headers: NO_STORE });
      } catch (err) {
        console.warn('[Recovery API] Firestore write fallback:', err);
      }
    }

    const store = readLocalStore();
    store[accountKey] = updateItems(store[accountKey] || []);
    writeLocalStore(store);
    return NextResponse.json({ ok: true, count: store[accountKey].length }, { headers: NO_STORE });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || 'Failed to update recovery vault' },
      { status: 500, headers: NO_STORE }
    );
  }
}

