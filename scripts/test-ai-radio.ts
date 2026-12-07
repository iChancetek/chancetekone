/**
 * CHANCETEK ONE AI INTERNET RADIO — Automated Verification Suite
 *
 * Verifies:
 * 1. Official station identity & all 8 approved Station Identification commercials
 * 2. Neo Soul / R&B metadata discovery & non-format exclusion (plus admin overrides)
 * 3. Weighted random rotation & artist/song diversity controls
 * 4. Automated Commercial Break scheduler (exact every-3-completed-songs cadence)
 * 5. Commercial rotation non-repetition & config sanitization
 */

import assert from 'node:assert/strict';
import { Track } from '../src/types/media';
import {
  DEFAULT_AI_RADIO_CONFIG,
  OFFICIAL_RADIO_IDENTITY,
  OFFICIAL_STATION_COMMERCIALS,
} from '../src/types/aiRadio';
import {
  buildChancellorQueue,
  classifyTrackForNeoSoulRnbRadio,
  discoverEligibleNeoSoulRnbTracks,
  pickNextApprovedCommercial,
  selectNextChancellorTrack,
  shouldTriggerCommercialBreak,
} from '../src/lib/radio/chancellorCatalogIntelligence';
import { sanitizeAiRadioConfig } from '../src/lib/server/aiRadioStore';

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

check('Official station branding & all 8 Station Identification commercials match specification', () => {
  assert.equal(OFFICIAL_RADIO_IDENTITY.stationName, 'CHANCETEK ONE AI INTERNET RADIO');
  assert.equal(OFFICIAL_RADIO_IDENTITY.format, 'Neo Soul / R&B');
  assert.equal(OFFICIAL_RADIO_IDENTITY.hostName, 'Chancellor');
  assert.equal(OFFICIAL_RADIO_IDENTITY.tagline, 'Where Neo Soul Meets the Algorithm.');
  assert.equal(OFFICIAL_STATION_COMMERCIALS.length, 8);
  assert.equal(DEFAULT_AI_RADIO_CONFIG.commercialFrequency, 3);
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

check('Commercial break scheduler fires strictly after every 3 completed songs (and respects admin settings)', () => {
  // Sequence: SONG 1 -> SONG 2 -> SONG 3 -> BREAK -> SONG 4 -> SONG 5 -> SONG 6 -> BREAK
  const cfg = { commercialsEnabled: true, commercialFrequency: 3 };
  assert.equal(shouldTriggerCommercialBreak(0, cfg), false);
  assert.equal(shouldTriggerCommercialBreak(1, cfg), false);
  assert.equal(shouldTriggerCommercialBreak(2, cfg), false);
  assert.equal(shouldTriggerCommercialBreak(3, cfg), true);

  // Disabled commercials never trigger
  assert.equal(shouldTriggerCommercialBreak(3, { commercialsEnabled: false, commercialFrequency: 3 }), false);

  // Custom frequency (e.g. every 5 completed songs)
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

check('Config sanitizer clamps out-of-range frequency, crossfade, and voice speed safely', () => {
  const sanitized = sanitizeAiRadioConfig({
    commercialFrequency: 99,
    crossfadeSeconds: -5,
    chancellorVoiceSpeed: 4.5,
  });
  assert.equal(sanitized.commercialFrequency, 20);
  assert.equal(sanitized.crossfadeSeconds, 0);
  assert.equal(sanitized.chancellorVoiceSpeed, 1.12);
  assert.equal(sanitized.stationName, OFFICIAL_RADIO_IDENTITY.stationName);
});

console.log(`\nALL ${passed} CHANCETEK ONE AI INTERNET RADIO Tests PASSED!\n`);

