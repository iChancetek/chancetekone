import { NextRequest, NextResponse } from 'next/server';
import { VerifiedWeatherReport } from '@/types/aiRadio';
import { getServerAiRadioConfig } from '@/lib/server/aiRadioStore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store, no-cache, must-revalidate' };
const CACHE_TTL_MS = 10 * 60 * 1000; // 10-minute cache per location

const weatherCache = new Map<string, { report: VerifiedWeatherReport; ts: number }>();

function describeWmoCode(code: number): { condition: string; precipitationText: string | null } {
  if (code === 0) return { condition: 'clear skies', precipitationText: null };
  if (code === 1) return { condition: 'mostly clear skies', precipitationText: null };
  if (code === 2) return { condition: 'partly cloudy skies', precipitationText: null };
  if (code === 3) return { condition: 'overcast skies', precipitationText: null };
  if (code === 45 || code === 48) return { condition: 'foggy conditions', precipitationText: null };
  if (code >= 51 && code <= 55) return { condition: 'light drizzle', precipitationText: 'light drizzle in the area' };
  if (code >= 56 && code <= 57) return { condition: 'freezing drizzle', precipitationText: 'freezing drizzle' };
  if (code === 61) return { condition: 'light rain', precipitationText: 'light rain showers' };
  if (code === 63) return { condition: 'moderate rain', precipitationText: 'steady rain' };
  if (code === 65) return { condition: 'heavy rain', precipitationText: 'heavy rainfall' };
  if (code >= 66 && code <= 67) return { condition: 'freezing rain', precipitationText: 'freezing rain' };
  if (code >= 71 && code <= 77) return { condition: 'snowfall', precipitationText: 'snow in the area' };
  if (code >= 80 && code <= 82) return { condition: 'passing rain showers', precipitationText: 'scattered rain showers' };
  if (code >= 85 && code <= 86) return { condition: 'snow showers', precipitationText: 'scattered snow showers' };
  if (code >= 95) return { condition: 'thunderstorms', precipitationText: 'thunderstorm activity nearby' };
  return { condition: 'mild skies', precipitationText: null };
}

function getLocalTimeMeta(timezone: string): {
  localTimeFormatted: string;
  timeOfDay: 'morning' | 'afternoon' | 'evening' | 'night';
} {
  try {
    const now = new Date();
    const localTimeFormatted = now.toLocaleTimeString('en-US', {
      timeZone: timezone,
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });
    const hourStr = now.toLocaleTimeString('en-US', {
      timeZone: timezone,
      hour: 'numeric',
      hour12: false,
    });
    const hour = parseInt(hourStr, 10);
    const timeOfDay: 'morning' | 'afternoon' | 'evening' | 'night' =
      hour >= 5 && hour < 12
        ? 'morning'
        : hour >= 12 && hour < 17
          ? 'afternoon'
          : hour >= 17 && hour < 21
            ? 'evening'
            : 'night';
    return { localTimeFormatted, timeOfDay };
  } catch {
    return { localTimeFormatted: '', timeOfDay: 'evening' };
  }
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 5_000): Promise<any | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * GET /api/ai-radio/weather?location=Atlanta,%20GA
 * Returns verified live weather from Open-Meteo.
 * STRICT ZERO-FABRICATION POLICY: if live data cannot be fetched, returns `{ ok: false, available: false }`.
 */
export async function GET(request: NextRequest) {
  try {
    const cfg = await getServerAiRadioConfig();
    if (!cfg.weatherEnabled) {
      return NextResponse.json(
        { ok: false, available: false, reason: 'Weather updates disabled by station administrator.' },
        { headers: NO_STORE }
      );
    }

    const latParam = request.nextUrl.searchParams.get('lat');
    const lonParam = request.nextUrl.searchParams.get('lon');
    const rawLocation = (request.nextUrl.searchParams.get('location') || cfg.defaultWeatherLocation || '').trim();

    let latitude: number | null = latParam !== null ? Number(latParam) : null;
    let longitude: number | null = lonParam !== null ? Number(lonParam) : null;
    let resolvedLabel = rawLocation;

    const cacheKey =
      latitude !== null && longitude !== null && Number.isFinite(latitude) && Number.isFinite(longitude)
        ? `geo:${latitude.toFixed(2)},${longitude.toFixed(2)}`
        : `loc:${rawLocation.toLowerCase()}`;

    const cached = weatherCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return NextResponse.json({ ok: true, available: true, weather: cached.report }, { headers: NO_STORE });
    }

    if (latitude === null || longitude === null || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      if (!rawLocation) {
        return NextResponse.json(
          { ok: false, available: false, reason: 'No broadcast location configured.' },
          { headers: NO_STORE }
        );
      }

      // Parse optional state/country qualifier (e.g., "Atlanta, GA" -> search "Atlanta")
      const primaryQuery = rawLocation.split(',')[0].trim();
      const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(primaryQuery)}&count=5&language=en&format=json`;
      const geoData = await fetchJsonWithTimeout(geoUrl, 5_000);
      const results: any[] = Array.isArray(geoData?.results) ? geoData.results : [];
      if (results.length === 0) {
        return NextResponse.json(
          { ok: false, available: false, reason: `Could not locate "${rawLocation}".` },
          { headers: NO_STORE }
        );
      }

      const qualifier = rawLocation.includes(',')
        ? rawLocation.split(',').slice(1).join(',').trim().toLowerCase()
        : '';
      const matched =
        (qualifier
          ? results.find(
              (r) =>
                String(r.admin1 || '').toLowerCase().includes(qualifier) ||
                String(r.country_code || '').toLowerCase() === qualifier ||
                String(r.country || '').toLowerCase().includes(qualifier)
            )
          : null) || results[0];

      latitude = Number(matched.latitude);
      longitude = Number(matched.longitude);
      const parts = [matched.name, matched.admin1 || matched.country].filter(Boolean);
      resolvedLabel = parts.join(', ');
    }

    const forecastUrl =
      `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}` +
      `&current=temperature_2m,weather_code,precipitation,is_day` +
      `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
      `&temperature_unit=fahrenheit&timezone=auto&forecast_days=1`;

    const forecast = await fetchJsonWithTimeout(forecastUrl, 5_000);
    if (!forecast?.current || typeof forecast.current.temperature_2m !== 'number') {
      return NextResponse.json(
        { ok: false, available: false, reason: 'Live weather provider temporarily unavailable.' },
        { headers: NO_STORE }
      );
    }

    const timezone = typeof forecast.timezone === 'string' ? forecast.timezone : 'America/New_York';
    const { condition, precipitationText } = describeWmoCode(Number(forecast.current.weather_code ?? 0));
    const { localTimeFormatted, timeOfDay } = getLocalTimeMeta(timezone);
    const highF =
      Array.isArray(forecast.daily?.temperature_2m_max) &&
      typeof forecast.daily.temperature_2m_max[0] === 'number'
        ? Math.round(forecast.daily.temperature_2m_max[0])
        : null;
    const lowF =
      Array.isArray(forecast.daily?.temperature_2m_min) &&
      typeof forecast.daily.temperature_2m_min[0] === 'number'
        ? Math.round(forecast.daily.temperature_2m_min[0])
        : null;
    const precipChance =
      Array.isArray(forecast.daily?.precipitation_probability_max) &&
      typeof forecast.daily.precipitation_probability_max[0] === 'number'
        ? Math.round(forecast.daily.precipitation_probability_max[0])
        : null;

    const report: VerifiedWeatherReport = {
      available: true,
      locationLabel: resolvedLabel || cfg.defaultWeatherLocation,
      temperatureF: Math.round(forecast.current.temperature_2m),
      condition,
      precipitationText:
        precipitationText ||
        (precipChance !== null && precipChance >= 40
          ? `a ${precipChance}% chance of precipitation today`
          : null),
      highF,
      lowF,
      precipitationChancePct: precipChance,
      localTimeFormatted,
      timeOfDay,
      timezone,
      fetchedAt: new Date().toISOString(),
      provider: 'open-meteo',
    };

    weatherCache.set(cacheKey, { report, ts: Date.now() });
    return NextResponse.json({ ok: true, available: true, weather: report }, { headers: NO_STORE });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, available: false, reason: err?.message || 'Weather lookup failed.' },
      { headers: NO_STORE }
    );
  }
}

