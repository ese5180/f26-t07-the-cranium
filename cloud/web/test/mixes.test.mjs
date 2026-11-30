/**
 * The customer site's mixes (customer-mixes.js): what the figures and the transitions work out,
 * reading a session file, and writing one. The module makes no session up: the sessions here are
 * this file's own.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { scriptAddress } from './page.mjs';

const mixes = await import(
  scriptAddress('customer-mixes.js', {}, '', new URL('../src/customer/assets/', import.meta.url))
);
const {
  ImportProblem,
  LIMITS,
  cleanJournal,
  cleanSession,
  clock,
  deckSeconds,
  emptyJournal,
  figures,
  fileName,
  inRange,
  journalFile,
  libraryOf,
  matches,
  mergeJournal,
  momentOf,
  momentToRevisit,
  onDecks,
  readImport,
  sessionId,
  sessionsCsv,
  transitionsOf,
  withMoment,
  withoutMoment,
  withoutSession,
} = mixes;

const NOW = Date.parse('2026-11-06T12:00:00.000Z');
const CSV = [
  'session,started,title,artist,deck,start,end,bpm,key',
  'Friday warm-up,2026-11-05T20:30:00Z,Opening Track,Test Artist,A,0,5:10,120,8A',
  'Friday warm-up,2026-11-05T20:30:00Z,"Second, with ""quotes""",Other Artist,b,4:40,10:00,122,9A',
  'Friday warm-up,2026-11-05T20:30:00Z,=HYPERLINK("x"),Bad Actor,C,9:20,15:00,999,TOOLONGKEY',
  'Friday warm-up,2026-11-05T20:30:00Z,,No Name,A,15:00,16:00,,',
  'Late one,2026-11-01T23:00:00Z,Only Track,Someone,,,,,',
].join('\r\n');

// Three sets of this file's own, 1, 4 and 9 days before NOW: each track plays five minutes, the last
// 30 seconds of it with the next one. Five different tracks, nine plays.
const DAY = 86400000;
const TRACKS = [
  ['First Track', 'Artist One'],
  ['Second Track', 'Artist Two'],
  ['Third Track', 'Artist One'],
  ['Fourth Track', 'Artist Three'],
  ['Fifth Track', 'Artist Two'],
];
const SETS = [
  [1, 'Newest set', [0, 1, 2, 3]],
  [4, 'Middle set', [0, 1, 4]],
  [9, 'Oldest set', [0, 2]],
].map(([daysAgo, title, plays]) =>
  cleanSession({
    title,
    startedAt: new Date(NOW - daysAgo * DAY).toISOString(),
    tracks: plays.map((index, position) => ({
      title: TRACKS[index][0],
      artist: TRACKS[index][1],
      deck: position % 2 === 0 ? 'A' : 'B',
      start: position * 270,
      end: position * 270 + 300,
      bpm: 120 + index,
      key: '8A',
    })),
  })
);

test('no session is made up: the module has no demo and no sample file, and an empty journal is empty', () => {
  assert.equal(mixes.demoJournal, undefined);
  assert.equal(mixes.sampleFile, undefined);
  // Nothing the module exports gives a session without being given one.
  const made = Object.keys(mixes).filter((name) => /demo|sample|example|fake|mock/i.test(name));
  assert.deepEqual(made, []);
  assert.deepEqual(emptyJournal(), { sessions: [], moments: [] });
  assert.deepEqual(cleanJournal(null), { sessions: [], moments: [] });
  assert.deepEqual(figures([]), { seconds: 0, sessions: 0, plays: 0, unique: 0, overlaps: 0 });
  assert.deepEqual(libraryOf([]), []);
  assert.equal(momentToRevisit([]), null);
});

test('the figures and the ranges are worked out from the sessions given, and from nothing else', () => {
  assert.ok(SETS.every((session) => session.source === 'journal' && /^s[0-9a-f]{8}$/.test(session.id)));
  // 4, 3 and 2 tracks of 300 s, each next one 30 s in: 1110 + 840 + 570 seconds with music on a deck.
  assert.deepEqual(figures(SETS), { seconds: 2520, sessions: 3, plays: 9, unique: 5, overlaps: 6 });
  assert.equal(inRange(SETS, '7', NOW).length, 2);
  assert.equal(inRange(SETS, '30', NOW).length, 3);
  assert.equal(inRange(SETS, 'all', NOW).length, 3);
});

test('an import of the old sample or demo is left out of a journal: its session, and a moment between two of its tracks', () => {
  const track = (title, artist, start) => ({ title, artist, deck: 'A', start, end: start + 200, bpm: 122, key: '8A' });
  const journal = cleanJournal({
    sessions: [
      // The sample file of earlier versions, as somebody imported it: made-up tracks and nothing else.
      {
        title: 'My first session',
        startedAt: '2026-11-01T20:00:00Z',
        tracks: [track('Copper Light', 'Hollis Vane', 0), track('Low Tide Radio', 'Marigold Hours', 180)],
      },
      // A set with one track of the person's own is theirs, and is kept whole.
      {
        title: 'Real night',
        startedAt: '2026-11-02T20:00:00Z',
        tracks: [track('Copper Light', 'Hollis Vane', 0), track('Strobe', 'deadmau5', 180)],
      },
    ],
    moments: [
      {
        id: 'm1',
        from: { title: 'Copper Light', artist: 'Hollis Vane' },
        to: { title: 'Amber Line', artist: 'Noor Calder' },
        session: 'My first session',
        overlap: 20,
        note: '',
        savedAt: '2026-11-01T20:10:00Z',
      },
      {
        id: 'm2',
        from: { title: 'Strobe', artist: 'deadmau5' },
        to: { title: 'Copper Light', artist: 'Hollis Vane' },
        session: 'Real night',
        overlap: 20,
        note: '',
        savedAt: '2026-11-02T20:10:00Z',
      },
    ],
  });
  assert.deepEqual(
    journal.sessions.map((session) => session.title),
    ['Real night']
  );
  assert.deepEqual(
    journal.moments.map((moment) => moment.id),
    ['m2']
  );
  // Capitals do not bring it back, and a different artist is somebody's own track.
  const again = cleanJournal({
    sessions: [
      { title: 'Shouted', startedAt: '2026-11-03T20:00:00Z', tracks: [track('COPPER LIGHT', 'HOLLIS VANE', 0)] },
      { title: 'A cover', startedAt: '2026-11-04T20:00:00Z', tracks: [track('Copper Light', 'Someone Else', 0)] },
    ],
  });
  assert.deepEqual(
    again.sessions.map((session) => session.title),
    ['A cover']
  );
});

test('a moment kept from the demo of earlier versions is left out, of the kept journal and of a backup', () => {
  const [pair] = transitionsOf(SETS);
  const mine = momentOf(pair, 'Filter on B', NOW);
  // A moment says nothing of a demo any more.
  assert.deepEqual(Object.keys(mine).sort(), ['from', 'id', 'note', 'overlap', 'savedAt', 'session', 'to']);
  // As an earlier version kept them: each with its "demo", true for a pair of the made-up sessions.
  const kept = {
    sessions: SETS,
    moments: [
      { ...mine, demo: false },
      {
        id: 's0a1b2c3d:1',
        from: { title: 'Copper Light', artist: 'Hollis Vane' },
        to: { title: 'Low Tide Radio', artist: 'Marigold Hours' },
        session: 'Saturday, no plan',
        overlap: 39,
        note: 'Try this one',
        savedAt: new Date(NOW).toISOString(),
        demo: true,
      },
    ],
  };
  const journal = cleanJournal(kept);
  assert.deepEqual(journal.moments, [mine]);
  assert.equal(journal.sessions.length, 3);
  assert.doesNotMatch(JSON.stringify(journal), /Copper Light|Low Tide Radio|demo/);
  // The same from a backup an earlier version wrote, and into a journal that has moments of its own.
  const backup = JSON.stringify({ format: 'cranium-mixes', version: 1, ...kept });
  const imported = readImport(backup, 'backup.json');
  assert.deepEqual(imported.moments, [mine]);
  assert.deepEqual(mergeJournal(emptyJournal(), imported).moments, [mine]);
  assert.doesNotMatch(journalFile(mergeJournal(journal, imported), NOW), /Copper Light|"demo"/);
  // A backup of nothing but such moments has nothing to bring in.
  assert.throws(
    () => readImport(JSON.stringify({ format: 'cranium-mixes', version: 1, moments: [kept.moments[1]] }), 'x.json'),
    ImportProblem
  );
});

test('time on the decks counts two decks at once once, and a transition is the overlap of two tracks in start order', () => {
  const session = cleanSession({
    title: 'Two',
    startedAt: '2026-11-05T20:00:00Z',
    tracks: [
      { title: 'B', deck: 'B', start: 100, end: 200 },
      { title: 'A', deck: 'A', start: 0, end: 130 },
      { title: 'C', deck: 'A', start: 300, end: 400 },
      { title: 'D', deck: 'B' },
    ],
  });
  assert.equal(deckSeconds(session), 300);
  const pairs = transitionsOf([session]);
  assert.deepEqual(
    pairs.map((pair) => [pair.from.title, pair.to.title, pair.overlap]),
    [
      ['A', 'B', 30],
      ['B', 'C', 0],
      ['C', 'D', null],
    ]
  );
  assert.equal(pairs[0].id, `${session.id}:1`);
  assert.equal(momentToRevisit([session]).to.title, 'B');
  assert.equal(clock(2274), '37:54');
  assert.equal(clock(3725), '1:02:05');
  assert.equal(onDecks(5640), '1h 34m');
  assert.equal(onDecks(45), '45s');
});

test('a CSV of tracks becomes sessions: quotes, m:ss, decks; what does not fit is left out, not guessed', () => {
  const imported = readImport(CSV, 'set.csv');
  assert.equal(imported.sessions.length, 2);
  const [friday, late] = imported.sessions;
  assert.equal(friday.title, 'Friday warm-up');
  assert.equal(friday.tracks.length, 3, 'the line without a name is dropped');
  assert.deepEqual(friday.tracks[1], {
    title: 'Second, with "quotes"',
    artist: 'Other Artist',
    deck: 'B',
    start: 280,
    end: 600,
    bpm: 122,
    key: '9A',
  });
  // Deck C is no deck, 999 is no tempo, and a key is at most four characters.
  assert.deepEqual([friday.tracks[2].deck, friday.tracks[2].bpm, friday.tracks[2].key], [null, null, 'TOOL']);
  assert.deepEqual(late.tracks, [
    { title: 'Only Track', artist: 'Someone', deck: null, start: null, end: null, bpm: null, key: null },
  ]);
  assert.equal(late.startedAt, '2026-11-01T23:00:00.000Z');
});

test('a file the site cannot read says why', () => {
  const problem = (source, name, pattern) =>
    assert.throws(
      () => readImport(source, name),
      (error) => error instanceof ImportProblem && pattern.test(error.message)
    );
  problem('', 'x.csv', /empty/);
  problem('title,artist\nA,B\n', 'x.csv', /no "started" column/);
  problem('{ not json', 'x.json', /not JSON/);
  problem('{"format":"other","version":1}', 'x.json', /not a Cranium session file/);
  problem('{"format":"cranium-mixes","version":2,"sessions":[]}', 'x.json', /version 2/);
  problem(
    '{"format":"cranium-mixes","version":1,"sessions":[{"title":"no time","tracks":[{"title":"A"}]}]}',
    'x.json',
    /No session/
  );
  problem('x'.repeat(LIMITS.bytes + 1), 'big.csv', /larger than 1 MB/);
  const skipped = readImport(
    JSON.stringify({
      format: 'cranium-mixes',
      version: 1,
      sessions: [
        { title: 'kept', startedAt: '2026-11-05T20:00:00Z', tracks: [{ title: 'A' }] },
        { title: 'dropped', tracks: [] },
      ],
    }),
    'x.json'
  );
  assert.equal(skipped.skipped, 1);
});

test('names are text, cut to size, without control characters', () => {
  const session = cleanSession({
    title: `  <b>Set</b>\u0000 ${'x'.repeat(300)}`,
    startedAt: '2026-11-05T20:00:00Z',
    tracks: [{ title: 'Line\nbreak\ttab', artist: 42 }, { title: '   ' }, null, 'nope'],
  });
  assert.equal(session.title.length, LIMITS.text);
  assert.ok(session.title.startsWith('<b>Set</b> '), 'kept as text: the page sets it as text');
  assert.deepEqual(
    session.tracks.map((track) => [track.title, track.artist]),
    [['Line break tab', '42']]
  );
  assert.equal(cleanSession({ title: 'x', startedAt: 'never', tracks: [{ title: 'A' }] }), null);
  assert.equal(cleanSession([]), null);
});

test('a backup brings the journal back as it was, and an export to a spreadsheet cannot run a formula', () => {
  let journal = mergeJournal(emptyJournal(), readImport(CSV, 'set.csv'));
  const [pair] = transitionsOf(journal.sessions);
  journal = withMoment(journal, momentOf(pair, 'Filter on B', NOW));
  const back = readImport(journalFile(journal, NOW), 'backup.json');
  assert.deepEqual(back.sessions, journal.sessions);
  assert.deepEqual(back.moments, journal.moments);
  // Importing it again replaces, not doubles.
  assert.equal(mergeJournal(journal, back).sessions.length, 2);
  assert.equal(mergeJournal(journal, back).moments.length, 1);

  const csv = sessionsCsv(journal.sessions);
  assert.match(csv, /^session,started,title,artist,deck,start,end,bpm,key\r\n/);
  assert.match(csv, /"'=HYPERLINK\(""x""\)"/);
  assert.match(csv, /"Second, with ""quotes"""/);
  assert.equal(readImport(csv, 'again.csv').sessions[0].tracks[2].title, '\'=HYPERLINK("x")');

  assert.equal(withoutMoment(journal, pair.id).moments.length, 0);
  assert.equal(withoutSession(journal, journal.sessions[0].id).sessions.length, 1);
  assert.equal(fileName('Friday warm-up!', NOW, 'csv'), 'cranium-friday-warm-up-2026-11-06.csv');
  assert.equal(sessionId('2026-11-05T20:30:00.000Z', 'Friday warm-up'), journal.sessions[0].id);
});

test('the library ranks tracks by plays, and the search finds a track by its name or artist', () => {
  const library = libraryOf(SETS);
  assert.equal(library.length, 5);
  assert.ok(library.every((track, index) => index === 0 || library[index - 1].plays >= track.plays));
  assert.deepEqual(
    library.map((track) => [track.title, track.plays]),
    [
      ['First Track', 3],
      ['Second Track', 2],
      ['Third Track', 2],
      ['Fifth Track', 1],
      ['Fourth Track', 1],
    ]
  );
  assert.equal(
    library.reduce((sum, track) => sum + track.plays, 0),
    9
  );
  assert.ok(matches({ title: 'First Track', artist: 'Artist One' }, 'artist one'));
  assert.ok(matches({ title: 'First Track', artist: 'Artist One' }, ''));
  assert.equal(matches({ title: 'First Track', artist: 'Artist One' }, 'second'), false);
});
