import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ALLOWED_CHANCETEK_HOSTS = new Set([
  'firebasestorage.googleapis.com',
  'storage.googleapis.com',
  'chancetekone.us',
  'www.chancetekone.us',
  'chancetekone.com',
  'www.chancetekone.com',
  '8ofspadesworks.us',
  'www.8ofspadesworks.us',
]);

function isAuthorizedStreamTarget(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;

    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_CHANCETEK_HOSTS.has(host)) return null;

    // Restrict Firebase / GCS buckets strictly to ChanceTEK One / SpadesWorks storage
    if (host === 'firebasestorage.googleapis.com') {
      const lowerPath = parsed.pathname.toLowerCase();
      if (
        !lowerPath.startsWith('/v0/b/spadesworks8.firebasestorage.app/') &&
        !lowerPath.startsWith('/v0/b/spadesworks8.appspot.com/') &&
        !lowerPath.startsWith('/v0/b/chancetek')
      ) {
        return null;
      }
    }

    if (host === 'storage.googleapis.com') {
      const lowerPath = parsed.pathname.toLowerCase();
      if (!lowerPath.includes('spadesworks8') && !lowerPath.includes('chancetek')) {
        return null;
      }
    }

    return parsed;
  } catch {
    return null;
  }
}

function buildCorsHeaders(extra?: Record<string, string>): Headers {
  const headers = new Headers({
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Range, Accept, Origin, Content-Type',
    'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges, Content-Type',
    'Cache-Control': 'public, max-age=86400',
    ...(extra || {}),
  });
  return headers;
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: buildCorsHeaders() });
}

async function proxyAudioRequest(req: NextRequest, method: 'GET' | 'HEAD') {
  const rawUrl = req.nextUrl.searchParams.get('url') || '';
  const target = isAuthorizedStreamTarget(rawUrl);
  if (!target) {
    return NextResponse.json(
      { error: 'Unauthorized or unsupported audio stream source' },
      { status: 403, headers: buildCorsHeaders() }
    );
  }

  const upstreamHeaders: Record<string, string> = {
    Accept: 'audio/*,*/*;q=0.9',
  };
  const rangeHeader = req.headers.get('range');
  if (rangeHeader) {
    upstreamHeaders.Range = rangeHeader;
  }

  try {
    const upstream = await fetch(target.toString(), {
      method,
      headers: upstreamHeaders,
      redirect: 'follow',
      cache: 'no-store',
    });

    if (!upstream.ok && upstream.status !== 206) {
      return NextResponse.json(
        { error: `Upstream audio fetch failed (${upstream.status})` },
        { status: upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502, headers: buildCorsHeaders() }
      );
    }

    const contentType = upstream.headers.get('content-type') || 'audio/mpeg';
    const contentLength = upstream.headers.get('content-length');
    const contentRange = upstream.headers.get('content-range');
    const acceptRanges = upstream.headers.get('accept-ranges') || 'bytes';
    const etag = upstream.headers.get('etag');

    const responseHeaders = buildCorsHeaders({
      'Content-Type': contentType.startsWith('application/octet-stream') ? 'audio/mpeg' : contentType,
      'Accept-Ranges': acceptRanges,
    });
    if (contentLength) responseHeaders.set('Content-Length', contentLength);
    if (contentRange) responseHeaders.set('Content-Range', contentRange);
    if (etag) responseHeaders.set('ETag', etag);

    return new NextResponse(method === 'HEAD' ? null : upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch (err: any) {
    console.warn('[DJChanceMix Stream Proxy] Upstream error:', err?.message || err);
    return NextResponse.json(
      { error: 'Unable to stream authorized audio resource' },
      { status: 502, headers: buildCorsHeaders() }
    );
  }
}

export async function GET(req: NextRequest) {
  return proxyAudioRequest(req, 'GET');
}

export async function HEAD(req: NextRequest) {
  return proxyAudioRequest(req, 'HEAD');
}

