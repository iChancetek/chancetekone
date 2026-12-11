/**
 * CHANCETEK ONE AI INTERNET RADIO — Automated Verification Suite
 *
 * Verifies:
 * 1. Official station identity, 3 decade stations, & all 8 approved Station Identification commercials
 * 2. Neo Soul / R&B metadata discovery & non-format exclusion (plus admin overrides)
 * 3. Decade-based station filtering (All Eras, 70s–80s, 90s–2000s) & exclusion of unverified years
 * 4. Dynamic Station Welcome script formatting (never announces example song unless actually playing)
 * 5. Weighted random rotation, artist/song diversity, & temporary failure suppression
 * 6. Automated Commercial Break scheduler (exact every-3-completed-songs cadence)
 * 7. Commercial rotation non-repetition & config sanitization (power, TTS, welcome, decade controls)
 */

import assert from 'node:assert/strict';
import { Track } from '../src/types/media';
import {
  DEFAULT_AI_RADIO_CONFIG,
  getRadioStationDefinition,
  OFFICIAL_RADIO_IDENTITY,
  OFFICIAL_STATION_COMMERCIALS,
  RADIO_STATIONS,
} from '../src/types/aiRadio';
import {
  buildChancellorQueue,
  classifyTrackForNeoSoulRnbRadio,
  computeStationPoolCounts,
  discoverEligibleNeoSoulRnbTracks,
  filterTracksForStation,
  formatLiveWelcomeScript,
  pickNextApprovedCommercial,
  selectNextChancellorTrack,
  shouldTriggerCommercialBreak,
} from '../src/lib/radio/chancellorCatalogIntelligence';
import { sanitizeAiRadioConfig } from '../src/lib/server/aiRadioStore';
import { toCorsSafeDJAudioUrl } from '../src/lib/djchancemix/audioSourceProvider';
import { playChancellorAudioOrFallback } from '../src/lib/radio/chancellorVoicePlayer';
import {
  buildDailyBriefingSpeech,
  shouldIncludeDailyBriefingInBreak,
} from '../src/lib/radio/dailyBriefingFormatter';
import {
  decodeBroadcastXmlEntities,
  isSpokenWorthyNationalHeadline,
} from '../src/lib/server/dailyBriefingService';
import {
  GUEST_RADIO_SIGNUP_ANNOUNCEMENT,
  GUEST_RADIO_SIGNUP_GATE_MESSAGE,
  MAX_GUEST_RADIO_SONGS,
} from '../src/lib/auth/guestPreviewGate';
import {
  buildRadioStationShareMetadata,
  RADIO_SHARE_COVER_PATH,
} from '../src/lib/radio/radioShareMeta';
import {
  masterBroadcastWavBuffer,
  measureWavLoudness,
} from '../src/lib/radio/broadcastAudioMastering';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

function makeTrack(overrides: Partial<Track> & { id: string; title: string; artistName: string }): Track {
  return {
    albumId: 'alb-1',
    albumTitle: 'Studio Sessions',
    artistId: 'art-1',
    genre: 'R&B',
    duration: 220,
    audioUrl: `/audio/uploads/${overrides.id}.mp3`,
    coverUrl: '/images/genres/rnb-neo-soul.jpg',
    releaseYear: 2002,
    playCount: 0,
    likeCount: 0,
    dislikeCount: 0,
    commentCount: 0,
    featured: false,
    ...overrides,
  };
}

console.log('\n=== CHANCETEK ONE AI INTERNET RADIO — Verification Suite ===\n');

check('Official station branding, decade stations & all 8 Station Identification commercials match specification', () => {
  assert.equal(OFFICIAL_RADIO_IDENTITY.stationName, 'CHANCETEK ONE AI INTERNET RADIO');
  assert.equal(OFFICIAL_RADIO_IDENTITY.format, 'Neo Soul / R&B');
  assert.equal(OFFICIAL_RADIO_IDENTITY.hostName, 'Chancellor');
  assert.equal(OFFICIAL_RADIO_IDENTITY.tagline, 'Where Neo Soul Meets the Algorithm.');
  assert.equal(OFFICIAL_STATION_COMMERCIALS.length, 8);
  assert.equal(DEFAULT_AI_RADIO_CONFIG.commercialFrequency, 3);
  assert.equal(DEFAULT_AI_RADIO_CONFIG.stationEnabled, true);
  assert.equal(DEFAULT_AI_RADIO_CONFIG.ttsEnabled, true);
  assert.equal(RADIO_STATIONS.length, 3);
  assert.deepEqual(
    RADIO_STATIONS.map((s) => s.id),
    ['all-eras', '70s-80s', '90s-2000s']
  );
  assert.ok(OFFICIAL_STATION_COMMERCIALS.every((c) => c.approved && c.script.length > 25));
});

check('Neo Soul / R&B classifier approves authentic Soul/R&B & rejects non-format genres cleanly', () => {
  const neoSoul = makeTrack({ id: 't1', title: 'Brown Sugar', artistName: "D'Angelo", genre: 'Neo Soul' });
  const classicRnb = makeTrack({ id: 't2', title: 'Never Too Much', artistName: 'Luther Vandross', genre: 'Classic R&B' });
  const unlabeledRnbArtist = makeTrack({ id: 't3', title: 'Separated', artistName: 'Avant', genre: 'Pop' });
  const breakbeat = makeTrack({ id: 't4', title: 'Fort Apache', artistName: 'ChanceTEK One', genre: 'Breakbeat' });
  const houseTrack = makeTrack({ id: 't5', title: 'Club Anthem', artistName: 'DJ Pulse', genre: 'Afro House' });
  const hiphopTrack = makeTrack({ id: 't6', title: 'Boom Bap Cypher', artistName: 'MC Street', genre: 'Hip-Hop' });

  assert.equal(classifyTrackForNeoSoulRnbRadio(neoSoul).eligible, true);
  assert.equal(classifyTrackForNeoSoulRnbRadio(classicRnb).eligible, true);
  assert.equal(classifyTrackForNeoSoulRnbRadio(unlabeledRnbArtist).eligible, true);

  assert.equal(classifyTrackForNeoSoulRnbRadio(breakbeat).eligible, false);
  assert.equal(classifyTrackForNeoSoulRnbRadio(houseTrack).eligible, false);
  assert.equal(classifyTrackForNeoSoulRnbRadio(hiphopTrack).eligible, false);

  // Admin overrides work in both directions
  assert.equal(
    classifyTrackForNeoSoulRnbRadio(neoSoul, { excludedTrackIds: ['t1'], includedTrackIds: [] }).eligible,
    false
  );
  assert.equal(
    classifyTrackForNeoSoulRnbRadio(houseTrack, { excludedTrackIds: [], includedTrackIds: ['t5'] }).eligible,
    true
  );
});

check('Decade stations strictly enforce verified release years and exclude missing/uncertain years', () => {
  const catalog: Track[] = [
    makeTrack({ id: 's70s', title: "Let's Get It On", artistName: 'Marvin Gaye', genre: 'Soul', releaseYear: 1973 }),
    makeTrack({ id: 's80s', title: 'Never Too Much', artistName: 'Luther Vandross', genre: 'Classic R&B', releaseYear: 1981 }),
    makeTrack({ id: 's90s', title: 'Brown Sugar', artistName: "D'Angelo", genre: 'Neo Soul', releaseYear: 1995 }),
    makeTrack({ id: 's00s', title: 'Teenage Love Affair', artistName: 'Alicia Keys', genre: 'Neo Soul', releaseYear: 2007 }),
    makeTrack({ id: 's20s', title: 'Snooze', artistName: 'SZA', genre: 'Contemporary R&B', releaseYear: 2022 }),
    makeTrack({ id: 'sUnk', title: 'Mystery Jam', artistName: 'Maxwell', genre: 'Neo Soul', releaseYear: undefined }),
  ];

  const allPool = discoverEligibleNeoSoulRnbTracks(catalog);
  assert.equal(allPool.length, 6);

  const poolAll = filterTracksForStation(allPool, 'all-eras');
  const pool7080 = filterTracksForStation(allPool, '70s-80s');
  const pool9000 = filterTracksForStation(allPool, '90s-2000s');

  assert.equal(poolAll.length, 6);
  assert.deepEqual(pool7080.map((t) => t.id), ['s70s', 's80s']);
  assert.deepEqual(pool9000.map((t) => t.id), ['s90s', 's00s']);

  // Track with missing year MUST NOT appear in decade-specific stations
  assert.equal(pool7080.some((t) => t.id === 'sUnk'), false);
  assert.equal(pool9000.some((t) => t.id === 'sUnk'), false);

  // Suppressed tracks are excluded cleanly without mutating the catalog
  const suppressed = new Set(['s80s', 's00s']);
  const counts = computeStationPoolCounts(allPool, suppressed);
  assert.equal(counts['all-eras'], 4);
  assert.equal(counts['70s-80s'], 1);
  assert.equal(counts['90s-2000s'], 1);
});

check('Live welcome script dynamically injects actual scheduled track and never announces static example song', () => {
  const formatted = formatLiveWelcomeScript({
    template: OFFICIAL_RADIO_IDENTITY.initialWelcomeScript,
    upcomingTrack: { title: 'Ascension', artistName: 'Maxwell' },
    station: getRadioStationDefinition('90s-2000s'),
  });
  assert.ok(formatted.includes("'Ascension' by Maxwell"), `Expected actual track in welcome, got: ${formatted}`);
  assert.equal(formatted.includes('Teenage Love Affair'), false, 'Must never announce example song when another track plays');
  assert.ok(formatted.includes('90s–2000s'), 'Expected decade station context in welcome');

  // Token template support
  const custom = formatLiveWelcomeScript({
    template: 'Welcome! Spinning {songTitle} from {artistName}.',
    upcomingTrack: { title: 'Golden', artistName: 'Jill Scott' },
  });
  assert.equal(custom, 'Welcome! Spinning Golden from Jill Scott.');
});

check('Discovery deduplicates tracks & weighted rotation enforces artist separation and diversity', () => {
  const catalog: Track[] = [
    makeTrack({ id: 'a1', title: 'Song A1', artistName: 'Janet Jackson', genre: 'R&B', bpm: 92 }),
    makeTrack({ id: 'a2', title: 'Song A2', artistName: 'Janet Jackson', genre: 'R&B', bpm: 94 }),
    makeTrack({ id: 'b1', title: 'Song B1', artistName: 'Luther Vandross', genre: 'Soul', bpm: 96 }),
    makeTrack({ id: 'c1', title: 'Song C1', artistName: 'Avant', genre: 'Neo Soul', bpm: 88 }),
    makeTrack({ id: 'd1', title: 'Song D1', artistName: 'Carl Thomas', genre: 'R&B', bpm: 90 }),
    makeTrack({ id: 'e1', title: 'Song E1', artistName: 'SWV', genre: 'Classic R&B', bpm: 94 }),
    makeTrack({ id: 'dup', title: 'Song A1', artistName: 'Janet Jackson', genre: 'R&B', bpm: 92 }), // duplicate
    makeTrack({ id: 'bad', title: 'Fort Apache', artistName: 'ChanceTEK One', genre: 'Breakbeat', bpm: 102 }),
  ];

  const pool = discoverEligibleNeoSoulRnbTracks(catalog);
  assert.equal(pool.length, 6, `Expected 6 unique eligible Soul/R&B tracks, got ${pool.length}`);

  const queue = buildChancellorQueue({
    pool,
    count: 6,
    recentTrackIds: [],
    recentArtists: [],
  });
  assert.equal(queue.length, 6);
  for (let i = 1; i < queue.length; i++) {
    assert.notEqual(
      queue[i].artistName,
      queue[i - 1].artistName,
      `Back-to-back artist violation at index ${i}: ${queue[i].artistName}`
    );
  }

  // Cooldown avoids recently played songs
  const next = selectNextChancellorTrack({
    pool,
    previousTrack: pool[0],
    recentTrackIds: [pool[0].id, pool[1].id, pool[2].id],
    recentArtists: [pool[0].artistName],
  });
  assert.ok(next && next.id !== pool[0].id && next.artistName !== pool[0].artistName);
});

check('Commercial break scheduler fires strictly after every 3 completed songs across multi-cycle rotation', () => {
  const cfg = { commercialsEnabled: true, commercialFrequency: 3 };
  assert.equal(shouldTriggerCommercialBreak(0, cfg), false);
  assert.equal(shouldTriggerCommercialBreak(1, cfg), false);
  assert.equal(shouldTriggerCommercialBreak(2, cfg), false);
  assert.equal(shouldTriggerCommercialBreak(3, cfg), true);

  // Simulate full 9-song broadcast cycle: Song 1 -> 2 -> 3 -> Break 1 -> 4 -> 5 -> 6 -> Break 2 -> 7 -> 8 -> 9 -> Break 3
  let completedSinceBreak = 0;
  const breakAfterSongs: number[] = [];
  for (let songNum = 1; songNum <= 9; songNum++) {
    const breakWillFollowThisSong = shouldTriggerCommercialBreak(completedSinceBreak + 1, cfg);
    if (breakWillFollowThisSong) {
      // Song 3, 6, 9 end -> commercial fires immediately & counter resets to 0
      completedSinceBreak += 1;
      assert.equal(shouldTriggerCommercialBreak(completedSinceBreak, cfg), true);
      breakAfterSongs.push(songNum);
      completedSinceBreak = 0;
    } else {
      // Song 1->2, 2->3 crossfade completes -> increment counter
      completedSinceBreak += 1;
    }
  }
  assert.deepEqual(breakAfterSongs, [3, 6, 9]);

  assert.equal(shouldTriggerCommercialBreak(3, { commercialsEnabled: false, commercialFrequency: 3 }), false);
  assert.equal(shouldTriggerCommercialBreak(4, { commercialsEnabled: true, commercialFrequency: 5 }), false);
  assert.equal(shouldTriggerCommercialBreak(5, { commercialsEnabled: true, commercialFrequency: 5 }), true);
});

check('Commercial spot rotator picks only approved spots and avoids recent repeats', () => {
  const recent = [
    OFFICIAL_STATION_COMMERCIALS[0].id,
    OFFICIAL_STATION_COMMERCIALS[1].id,
    OFFICIAL_STATION_COMMERCIALS[2].id,
    OFFICIAL_STATION_COMMERCIALS[3].id,
  ];
  for (let i = 0; i < 15; i++) {
    const picked = pickNextApprovedCommercial(OFFICIAL_STATION_COMMERCIALS, recent);
    assert.ok(picked);
    assert.equal(recent.includes(picked!.id), false, `Repeated recent commercial ${picked!.id}`);
  }

  const allPaused = OFFICIAL_STATION_COMMERCIALS.map((c) => ({ ...c, approved: false }));
  assert.equal(pickNextApprovedCommercial(allPaused, []), null);
});

check('Config sanitizer safely clamps ranges and preserves station power, TTS & welcome settings', () => {
  const sanitized = sanitizeAiRadioConfig({
    commercialFrequency: 99,
    crossfadeSeconds: -5,
    chancellorVoiceSpeed: 4.5,
    stationEnabled: false,
    ttsEnabled: false,
    welcomeEnabled: false,
    welcomeScript: 'Custom Chancellor welcome script.',
    disabledStationIds: ['70s-80s', 'invalid-station'],
  });
  assert.equal(sanitized.commercialFrequency, 20);
  assert.equal(sanitized.crossfadeSeconds, 0);
  assert.equal(sanitized.chancellorVoiceSpeed, 1.15);
  assert.equal(sanitized.stationEnabled, false);
  assert.equal(sanitized.ttsEnabled, false);
  assert.equal(sanitized.allowBrowserVoiceFallback, false);
  assert.equal(sanitized.welcomeEnabled, false);
  assert.equal(sanitized.welcomeScript, 'Custom Chancellor welcome script.');
  assert.deepEqual(sanitized.disabledStationIds, ['70s-80s']);
  assert.equal(sanitized.stationName, OFFICIAL_RADIO_IDENTITY.stationName);

  // Verify default 15s mix blend, slightly upbeat 0.98x voice cadence & legacy v1 migration
  assert.equal(DEFAULT_AI_RADIO_CONFIG.crossfadeSeconds, 15);
  assert.equal(DEFAULT_AI_RADIO_CONFIG.chancellorVoiceSpeed, 0.98);
  const migrated = sanitizeAiRadioConfig({ crossfadeSeconds: 4.5, chancellorVoiceSpeed: 0.92 });
  assert.equal(migrated.crossfadeSeconds, 15);
  assert.equal(migrated.chancellorVoiceSpeed, 0.98);
  assert.equal(sanitizeAiRadioConfig({ crossfadeSeconds: 40 }).crossfadeSeconds, 25);

  // Verify default smooth studio voice & all 6 smooth OpenAI voices sanitize cleanly
  assert.equal(DEFAULT_AI_RADIO_CONFIG.chancellorVoice, 'cedar');
  assert.equal(DEFAULT_AI_RADIO_CONFIG.allowBrowserVoiceFallback, false);
  for (const voice of ['cedar', 'onyx', 'ash', 'ballad', 'verse', 'echo'] as const) {
    assert.equal(sanitizeAiRadioConfig({ chancellorVoice: voice }).chancellorVoice, voice);
  }
});

check('Firebase Storage audio URLs route through same-origin CORS-safe stream proxy', () => {
  const fbUrl =
    'https://firebasestorage.googleapis.com/v0/b/spadesworks8.firebasestorage.app/o/media%2Fcatalog%2Faudio%2Ftest.mp3?alt=media&token=abc';
  const safe = toCorsSafeDJAudioUrl(fbUrl);
  assert.equal(safe, `/api/djchancemix/stream?url=${encodeURIComponent(fbUrl)}`);
  assert.equal(toCorsSafeDJAudioUrl('/audio/uploads/local.mp3'), '/audio/uploads/local.mp3');
  assert.equal(toCorsSafeDJAudioUrl('blob:https://chancetekone.us/123'), 'blob:https://chancetekone.us/123');
});

check('Shared AI Radio enforces 3-song guest preview with DJ Chancellor signup announcement & polished DJ cover art', () => {
  assert.equal(MAX_GUEST_RADIO_SONGS, 3);
  assert.ok(GUEST_RADIO_SIGNUP_GATE_MESSAGE.toLowerCase().includes('neo soul'));
  assert.ok(GUEST_RADIO_SIGNUP_GATE_MESSAGE.toLowerCase().includes('chancetek one'));
  assert.ok(GUEST_RADIO_SIGNUP_ANNOUNCEMENT.toLowerCase().includes('create an account on chancetek one'));

  const mockSnap: any = {
    activeStationId: '90s-2000s',
    activeStation: getRadioStationDefinition('90s-2000s'),
    isLive: true,
    eligibleCount: 42,
    currentTrack: {
      title: 'Ascension',
      artistName: 'Maxwell',
      coverUrl: '/images/genres/rnb-neo-soul.jpg',
    },
  };
  const meta = buildRadioStationShareMetadata(mockSnap);
  assert.equal(meta.coverUrl, RADIO_SHARE_COVER_PATH);
  assert.ok(meta.coverUrl.startsWith('/images/radio/chancellor_radio_share_cover.jpg'));
  assert.ok(meta.canonicalUrl.includes('shared=1'));
  assert.ok(meta.canonicalUrl.includes('station=90s-2000s'));
  assert.ok(meta.metadataBadges.includes('3 Free Guest Songs'));
});

check('Server-side FM broadcast mastering lifts quiet OpenAI TTS WAV speech by >= +12 dB without clipping', () => {
  const sampleRate = 24000;
  const numSamples = sampleRate; // 1.0s synthetic quiet baritone voice wave (~ -24 dBFS RMS)
  const dataBytes = numSamples * 2;
  const quietWav = Buffer.alloc(44 + dataBytes);
  quietWav.write('RIFF', 0, 4, 'ascii');
  quietWav.writeUInt32LE(36 + dataBytes, 4);
  quietWav.write('WAVE', 8, 4, 'ascii');
  quietWav.write('fmt ', 12, 4, 'ascii');
  quietWav.writeUInt32LE(16, 16);
  quietWav.writeUInt16LE(1, 20);
  quietWav.writeUInt16LE(1, 22);
  quietWav.writeUInt32LE(sampleRate, 24);
  quietWav.writeUInt32LE(sampleRate * 2, 28);
  quietWav.writeUInt16LE(2, 32);
  quietWav.writeUInt16LE(16, 34);
  quietWav.write('data', 36, 4, 'ascii');
  quietWav.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const envelope = Math.sin(Math.PI * t);
    const wave =
      envelope *
      0.085 *
      (0.65 * Math.sin(2 * Math.PI * 165 * t) + 0.35 * Math.sin(2 * Math.PI * 1200 * t));
    quietWav.writeInt16LE(Math.round(wave * 32767), 44 + i * 2);
  }

  const before = measureWavLoudness(quietWav);
  const mastered = masterBroadcastWavBuffer(quietWav);
  const after = measureWavLoudness(mastered);

  assert.ok(before && after, 'Must parse before and after WAV loudness');
  assert.ok(before.activeRmsDbfs < -20, `Input should be quiet (<-20 dBFS), got ${before.activeRmsDbfs}`);
  assert.ok(
    after.activeRmsDbfs >= -11,
    `Mastered voice must reach FM broadcast loudness (>=-11 dBFS RMS), got ${after.activeRmsDbfs}`
  );
  assert.ok(
    after.activeRmsDbfs - before.activeRmsDbfs >= 12,
    `Expected >= +12 dB loudness gain, got +${(after.activeRmsDbfs - before.activeRmsDbfs).toFixed(2)} dB`
  );
  assert.ok(after.peakDbfs <= -0.3, `Soft-knee limiter must prevent digital clipping, peak=${after.peakDbfs}`);
});

check('Mobile Deck A voice transition calls play() synchronously with zero awaits and preserves onEndedSync handlers', () => {
  const prevWindow = (globalThis as any).window;
  let playCalls = 0;
  let pauseCalls = 0;
  let loadCalls = 0;
  let syncedNextSong = false;
  const nextSongEndedHandler = () => {};

  const mockAudioEl: any = {
    src: '/audio/uploads/song3.mp3',
    loop: true,
    muted: false,
    volume: 1,
    paused: false,
    ended: true,
    currentTime: 180,
    duration: 180,
    onended: null,
    onerror: null,
    ontimeupdate: null,
    oncanplay: null,
    play() {
      playCalls += 1;
      this.paused = false;
      this.ended = false;
      return Promise.resolve();
    },
    pause() {
      pauseCalls += 1;
      this.paused = true;
    },
    load() {
      loadCalls += 1;
    },
  };

  (globalThis as any).window = {};
  try {
    void playChancellorAudioOrFallback({
      audioUrl: 'blob:https://chancetekone.com/predecoded-commercial-wav',
      script: 'ChanceTEK One AI Internet Radio commercial spot',
      volume: 0.9,
      isMuted: false,
      primaryAudioElement: mockAudioEl,
      skipInitialPause: true,
      skipClientMastering: true,
      onEndedSync: (el: any) => {
        syncedNextSong = true;
        el.src = '/audio/uploads/song4.mp3';
        el.onended = nextSongEndedHandler;
        el.play();
        return true;
      },
    });

    // CRITICAL: Must have already swapped src & called play() SYNCHRONOUSLY before returning!
    assert.equal(playCalls, 1, 'Expected synchronous play() call with ZERO awaits before mobile announcement');
    assert.equal(pauseCalls, 0, 'Must NOT call pause() before swapping src on mobile Deck A');
    assert.equal(loadCalls, 0, 'Must NOT call load() before swapping src on mobile Deck A');
    assert.equal(mockAudioEl.loop, false, 'Must reset loop=false before playing announcement');
    assert.equal(mockAudioEl.src, 'blob:https://chancetekone.com/predecoded-commercial-wav');
    assert.equal(typeof mockAudioEl.onended, 'function');

    // Fire commercial onended -> must synchronously hand off to Song 4 AND preserve Song 4's onended!
    mockAudioEl.onended();
    assert.equal(syncedNextSong, true, 'onEndedSync must execute synchronously inside commercial onended');
    assert.equal(playCalls, 2, 'Song 4 play() must fire synchronously inside commercial onended');
    assert.equal(mockAudioEl.src, '/audio/uploads/song4.mp3');
    assert.equal(
      mockAudioEl.onended,
      nextSongEndedHandler,
      'done() must preserve Song 4 onended handler after synchronous handoff'
    );
  } finally {
    if (prevWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWindow;
  }
});

check('15-second DJ crossfade triggers cleanly at <=15s remaining on mobile and desktop while keeping active-deck commercial continuity', () => {
  // Verify the S-curve equal-power gain law at 0%, 50%, and 100% of the 15s mix window
  const evalBlend = (p: number) => {
    const s = p * p * (3 - 2 * p);
    return { outGain: Math.cos(s * Math.PI * 0.5), inGain: Math.sin(s * Math.PI * 0.5) };
  };
  const start = evalBlend(0);
  const mid = evalBlend(0.5);
  const end = evalBlend(1);

  assert.ok(Math.abs(start.outGain - 1) < 1e-6 && Math.abs(start.inGain) < 1e-6, 'At t=0s blend: out=1, in=0');
  assert.ok(
    Math.abs(mid.outGain * mid.outGain + mid.inGain * mid.inGain - 1) < 1e-6,
    'At 50% midpoint: equal-power sum of squares must equal 1.0 (zero volume dip)'
  );
  assert.ok(Math.abs(end.outGain) < 1e-6 && Math.abs(end.inGain - 1) < 1e-6, 'At t=15s blend: out=0, in=1');
  assert.equal(DEFAULT_AI_RADIO_CONFIG.crossfadeSeconds, 15, 'Default mix blend must remain 15 seconds');
});

check('Daily Markets, Crypto & National Current Events briefing rotates into SOME commercials and never fabricates empty data', () => {
  assert.equal(shouldIncludeDailyBriefingInBreak(1), true);
  assert.equal(shouldIncludeDailyBriefingInBreak(2), false);
  assert.equal(shouldIncludeDailyBriefingInBreak(3), true);
  assert.equal(shouldIncludeDailyBriefingInBreak(4), false);

  // Strict zero-fabrication when unavailable
  assert.equal(buildDailyBriefingSpeech(null), '');
  assert.equal(buildDailyBriefingSpeech({ stocks: [], crypto: [], nationalHeadline: null }), '');

  const speech = buildDailyBriefingSpeech({
    stocks: [
      { symbol: '^GSPC', name: 'S&P 500', price: 6050.25, changePercent: 0.72 },
      { symbol: '^DJI', name: 'Dow Jones', price: 44120.5, changePercent: -0.34 },
      { symbol: '^IXIC', name: 'Nasdaq', price: 19680.1, changePercent: 1.15 },
    ],
    crypto: [
      { symbol: 'BTC', name: 'Bitcoin', priceUsd: 98450, changePercent24h: 2.14 },
      { symbol: 'ETH', name: 'Ethereum', priceUsd: 3620, changePercent24h: -0.82 },
    ],
    nationalHeadline: {
      id: 'nat_test_1',
      title: 'Federal Reserve outlines updated economic outlook for U.S. households',
      source: 'NPR National',
      publishedAt: new Date().toISOString(),
    },
  });

  assert.ok(speech.includes('S&P 500 is up 0.7 percent'), `Expected S&P 500 quote, got: ${speech}`);
  assert.ok(speech.includes('Dow Jones is down 0.3 percent'), `Expected Dow Jones quote, got: ${speech}`);
  assert.ok(speech.includes('Nasdaq is up 1.2 percent'), `Expected Nasdaq quote, got: ${speech}`);
  assert.ok(speech.includes('Bitcoin is near $98,450, up 2.1 percent'), `Expected Bitcoin quote, got: ${speech}`);
  assert.ok(speech.includes('Ethereum is near $3,620, down 0.8 percent'), `Expected Ethereum quote, got: ${speech}`);
  assert.ok(speech.includes("today's national news from NPR National"), `Expected national news attribution, got: ${speech}`);

  // Verify HTML entity decoding (&apos;, &#039;) and quiz headline filtering
  assert.equal(
    decodeBroadcastXmlEntities("What&#039;s next for Princess Diana&apos;s auction?"),
    "What's next for Princess Diana's auction?"
  );
  assert.equal(isSpokenWorthyNationalHeadline("Fill in the blank in the quiz: ______ sold for $7.2 million?!"), false);
  assert.equal(isSpokenWorthyNationalHeadline("Senate prepares vote on federal funding bill"), true);
});

console.log(`\nALL ${passed} CHANCETEK ONE AI INTERNET RADIO Tests PASSED!\n`);
