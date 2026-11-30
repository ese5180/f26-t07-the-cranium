/**
 * The mixes of the customer site (docs/customer-site.md, "Mixes"): sessions, the transitions between
 * their tracks, the track library and saved moments, worked out from sessions.
 *
 * A session is what one set played: when it started, and for each track its name, its artist, the
 * deck it played on and when it started and stopped, in seconds from the start of the set. Sessions
 * come from two places only, and nothing here makes one up:
 *
 *   - the board, which sends what it played (`boardSession`, from firmware 1.20.1);
 *   - the customer's own journal: session files they import, kept in their browser (customer.js).
 *
 * Everything here is pure: no page, no storage, no clock but the `now` it is given. What a file
 * brings in is checked field by field and cut to size, and nothing of it is ever markup: the views
 * set it as text.
 */

export const MIX_FORMAT = 'cranium-mixes';
export const MIX_FORMAT_VERSION = 1;

/** The ranges a page can show, as [value, label]. */
export const RANGES = Object.freeze([
  ['all', 'All time'],
  ['7', 'Last 7 days'],
  ['30', 'Last 30 days'],
]);
const RANGE_DAYS = { 7: 7, 30: 30 };
const DAY_MS = 86400000;

// How much a journal holds, so that a file cannot fill the browser's storage or the page.
export const LIMITS = Object.freeze({
  bytes: 1_000_000,
  sessions: 200,
  tracks: 400,
  moments: 500,
  text: 120,
  note: 500,
  key: 4,
  seconds: 86400,
});
const CSV_COLUMNS = ['session', 'started', 'title', 'artist', 'deck', 'start', 'end', 'bpm', 'key'];

// Text: trimmed, without control characters, at most `max` characters.
function text(value, max = LIMITS.text) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  // eslint-disable-next-line no-control-regex
  return String(value)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function seconds(value) {
  if (typeof value === 'string' && /^\d{1,3}:\d{2}(?::\d{2})?$/.test(value.trim())) {
    return value
      .trim()
      .split(':')
      .reduce((total, part) => total * 60 + Number(part), 0);
  }
  const number =
    typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isFinite(number) && number >= 0 && number <= LIMITS.seconds ? Math.round(number * 10) / 10 : null;
}

function bpmOf(value) {
  const number =
    typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isFinite(number) && number >= 40 && number <= 250 ? Math.round(number * 10) / 10 : null;
}

function isoOf(value) {
  const time = typeof value === 'string' || typeof value === 'number' ? Date.parse(String(value)) : NaN;
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

/** A short, stable id for what identifies a session: the same file imported twice is one session. */
export function sessionId(startedAt, title) {
  let hash = 0x811c9dc5;
  for (const char of `${startedAt}\u0000${title}`) {
    hash ^= char.codePointAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `s${hash.toString(16).padStart(8, '0')}`;
}

/**
 * A session as this site keeps it, from anything: a field that does not hold what it should is left
 * out, a track without a name is dropped, and a session without a start time or a track is null.
 */
export function cleanSession(raw, source = 'journal') {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const startedAt = isoOf(raw.startedAt);
  const title = text(raw.title) || 'A session';
  if (startedAt === null || !Array.isArray(raw.tracks)) return null;
  const tracks = [];
  for (const item of raw.tracks.slice(0, LIMITS.tracks)) {
    if (item === null || typeof item !== 'object') continue;
    const name = text(item.title);
    if (name === '') continue;
    const start = seconds(item.start);
    let end = seconds(item.end);
    if (start === null || (end !== null && end <= start)) end = null;
    const deck =
      typeof item.deck === 'string' && /^[ab]$/i.test(item.deck.trim()) ? item.deck.trim().toUpperCase() : null;
    tracks.push({
      title: name,
      artist: text(item.artist),
      deck,
      start,
      end,
      bpm: bpmOf(item.bpm),
      key: text(item.key, LIMITS.key) || null,
    });
  }
  if (tracks.length === 0) return null;
  return { id: sessionId(startedAt, title), title, startedAt, source, tracks };
}

function cleanMoment(raw) {
  if (raw === null || typeof raw !== 'object') return null;
  // A moment kept from the demo the site had before console 2.31.23, which no board played: left out.
  if (raw.demo === true) return null;
  const from = text(raw.from?.title);
  const to = text(raw.to?.title);
  const id = text(raw.id, 40);
  if (!from || !to || !/^[a-z0-9:_-]{1,40}$/i.test(id)) return null;
  return {
    id,
    from: { title: from, artist: text(raw.from?.artist) },
    to: { title: to, artist: text(raw.to?.artist) },
    session: text(raw.session),
    overlap: seconds(raw.overlap),
    note: text(raw.note, LIMITS.note),
    savedAt: isoOf(raw.savedAt) ?? new Date(0).toISOString(),
  };
}

/**
 * The nine tracks of the demo and of the sample file the site had before console 2.31.23, each as a hash
 * (FNV-1a, 32 bits) of its title and artist, so that no file here holds a made-up name. A journal can
 * still hold an import of them, which nobody played: a session made of nothing else is left out, and so
 * is a moment between two of them.
 */
const OLD_MADE_UP = new Set([
  0xfa1dc0cf, 0x7d6518de, 0xa6beeb03, 0x6a617e55, 0x27239991, 0x8e6cd07c, 0xac33d47e, 0x82babc50, 0xe407ca9b,
]);

function wasMadeUp(track) {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(`${track?.title ?? ''}\u0000${track?.artist ?? ''}`.toLowerCase())) {
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  }
  return OLD_MADE_UP.has(hash);
}

/** A journal as kept in the browser or in a backup: its sessions newest first, and its moments. */
export function cleanJournal(raw) {
  const sessions = new Map();
  for (const item of Array.isArray(raw?.sessions) ? raw.sessions : []) {
    const session = cleanSession(item, 'journal');
    if (session && !session.tracks.every(wasMadeUp)) sessions.set(session.id, session);
  }
  const moments = new Map();
  for (const item of Array.isArray(raw?.moments) ? raw.moments : []) {
    const moment = cleanMoment(item);
    if (moment && !(wasMadeUp(moment.from) && wasMadeUp(moment.to))) moments.set(moment.id, moment);
  }
  return {
    sessions: newestFirst([...sessions.values()]).slice(0, LIMITS.sessions),
    moments: [...moments.values()].sort((a, b) => (a.savedAt < b.savedAt ? 1 : -1)).slice(0, LIMITS.moments),
  };
}

export const emptyJournal = () => ({ sessions: [], moments: [] });

function newestFirst(sessions) {
  return [...sessions].sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0));
}

// Reading a file.

/** One CSV line into its cells: commas, and quotes around a cell that holds one, as RFC 4180 has it. */
function csvRows(source) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += char;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((value) => value.trim() !== ''));
}

function fromCsv(source) {
  const [header, ...rows] = csvRows(source);
  const columns = (header ?? []).map((name) => name.trim().toLowerCase());
  for (const required of ['started', 'title']) {
    if (!columns.includes(required))
      throw new ImportProblem(
        `The file has no "${required}" column. Its first line names the columns: ${CSV_COLUMNS.join(', ')}.`
      );
  }
  const sessions = new Map();
  for (const cells of rows) {
    const value = (name) => cells[columns.indexOf(name)] ?? '';
    const started = value('started');
    const title = value('session') || 'A session';
    const key = `${started}\u0000${title}`;
    if (!sessions.has(key)) sessions.set(key, { title, startedAt: started, tracks: [] });
    sessions.get(key).tracks.push({
      title: value('title'),
      artist: value('artist'),
      deck: value('deck'),
      start: value('start'),
      end: value('end'),
      bpm: value('bpm'),
      key: value('key'),
    });
  }
  return { sessions: [...sessions.values()], moments: [] };
}

export class ImportProblem extends Error {}

/**
 * What a file brings: its sessions and moments, cleaned. A file of this site (JSON, a backup or one
 * session) or a CSV of tracks, one line each. Throws ImportProblem with words for the person.
 */
export function readImport(source, name = '') {
  if (typeof source !== 'string' || source.trim() === '') throw new ImportProblem('The file is empty.');
  if (source.length > LIMITS.bytes)
    throw new ImportProblem('The file is larger than 1 MB. Import fewer sessions at a time.');
  let raw;
  const looksJson = /^\s*[[{]/.test(source) || /\.json$/i.test(name);
  if (looksJson) {
    try {
      raw = JSON.parse(source);
    } catch {
      throw new ImportProblem('The file is not JSON this site can read.');
    }
    if (raw?.format !== MIX_FORMAT)
      throw new ImportProblem(`The file is not a Cranium session file: it has no "format": "${MIX_FORMAT}".`);
    if (raw.version !== MIX_FORMAT_VERSION)
      throw new ImportProblem(
        `The file is version ${String(raw.version).slice(0, 10)} of the format; this site reads version ${MIX_FORMAT_VERSION}.`
      );
    if (raw.session && !raw.sessions) raw = { ...raw, sessions: [raw.session] };
  } else {
    raw = fromCsv(source);
  }
  const offered = Array.isArray(raw.sessions) ? raw.sessions.length : 0;
  const journal = cleanJournal(raw);
  if (journal.sessions.length === 0 && journal.moments.length === 0) {
    throw new ImportProblem('No session in the file has a start time and a track with a name.');
  }
  return { ...journal, skipped: Math.max(0, offered - journal.sessions.length) };
}

/** The journal with what was imported added: a session already there is replaced by the file's. */
export function mergeJournal(journal, imported) {
  return cleanJournal({
    sessions: [
      ...imported.sessions,
      ...journal.sessions.filter((session) => !imported.sessions.some((other) => other.id === session.id)),
    ],
    moments: [
      ...imported.moments,
      ...journal.moments.filter((moment) => !imported.moments.some((other) => other.id === moment.id)),
    ],
  });
}

// Writing a file.

export function journalFile(journal, now) {
  return JSON.stringify(
    {
      format: MIX_FORMAT,
      version: MIX_FORMAT_VERSION,
      exportedAt: new Date(now).toISOString(),
      sessions: journal.sessions.map(({ source, id, ...session }) => session),
      moments: journal.moments,
    },
    null,
    2
  );
}

// A cell that a spreadsheet would read as a formula starts with a quote instead.
function csvCell(value) {
  let cell = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(cell)) cell = `'${cell}`;
  return /[",\n\r]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

export function sessionsCsv(sessions) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const session of sessions) {
    for (const track of session.tracks) {
      lines.push(
        [
          session.title,
          session.startedAt,
          track.title,
          track.artist,
          track.deck,
          track.start,
          track.end,
          track.bpm,
          track.key,
        ]
          .map(csvCell)
          .join(',')
      );
    }
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** A file name for a download: the site's name, what it is, and the day. */
export function fileName(what, now, extension) {
  const day = new Date(now).toISOString().slice(0, 10);
  const slug =
    text(what)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'mixes';
  return `cranium-${slug}-${day}.${extension}`;
}

/**
 * A session the board sent, as the API serves it (cloud/api/src/customer/sessions.mjs), checked again: its
 * own id and board kept, its source always "board", a track without a name or a time dropped. Null for a
 * session with nothing left.
 */
export function boardSession(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const startedAt = isoOf(raw.startedAt);
  if (startedAt === null || typeof raw.id !== 'string' || !/^s[0-9a-f]{8}$/.test(raw.id)) return null;
  if (!Array.isArray(raw.tracks)) return null;
  const tracks = [];
  for (const item of raw.tracks.slice(0, LIMITS.tracks)) {
    if (item === null || typeof item !== 'object') continue;
    const name = text(item.title);
    const start = seconds(item.start);
    const playedAt = isoOf(item.playedAt);
    if (name === '' || start === null || playedAt === null) continue;
    const end = seconds(item.end);
    tracks.push({
      title: name,
      artist: text(item.artist),
      deck: null,
      start,
      end: end !== null && end > start ? end : null,
      bpm: bpmOf(item.bpm),
      key: text(item.key, LIMITS.key) || null,
      playedAt,
    });
  }
  if (tracks.length === 0) return null;
  const session = { id: raw.id, title: text(raw.title) || 'A session', startedAt, source: 'board', tracks };
  const endedAt = isoOf(raw.endedAt);
  if (endedAt !== null) session.endedAt = endedAt;
  return session;
}

/** What is on a deck now, from the API: { title, artist, playedAt }, or null. */
export function nowPlayingOf(raw) {
  if (raw === null || typeof raw !== 'object') return null;
  const title = text(raw.title);
  const playedAt = isoOf(raw.playedAt);
  return title === '' || playedAt === null ? null : { title, artist: text(raw.artist), playedAt };
}

// Working things out.

export function inRange(sessions, range, now) {
  const days = RANGE_DAYS[range];
  if (!days) return sessions;
  const from = now - days * DAY_MS;
  return sessions.filter((session) => Date.parse(session.startedAt) >= from);
}

/** The seconds a session had music on a deck: two decks playing at once count once. */
export function deckSeconds(session) {
  const spans = session.tracks
    .filter((track) => track.start !== null && track.end !== null)
    .map((track) => [track.start, track.end])
    .sort((a, b) => a[0] - b[0]);
  let total = 0;
  let current = null;
  for (const [start, end] of spans) {
    if (current && start <= current[1]) current[1] = Math.max(current[1], end);
    else {
      if (current) total += current[1] - current[0];
      current = [start, end];
    }
  }
  if (current) total += current[1] - current[0];
  return total;
}

/** How long the set ran, from its first track's start to its last one's end. */
export function elapsedSeconds(session) {
  const known = session.tracks.filter((track) => track.start !== null);
  if (known.length === 0) return 0;
  const first = Math.min(...known.map((track) => track.start));
  const last = Math.max(...known.map((track) => track.end ?? track.start));
  return last - first;
}

const trackKey = (track) => `${track.title.toLowerCase()}\u0000${track.artist.toLowerCase()}`;

/**
 * From one track to the next, in the order they started. The overlap is how long both played;
 * it is known only when both tracks' times are.
 */
export function transitionsOf(sessions) {
  const pairs = [];
  for (const session of sessions) {
    const order = session.tracks
      .map((track, index) => ({ track, index }))
      .sort((a, b) => (a.track.start ?? Infinity) - (b.track.start ?? Infinity) || a.index - b.index);
    for (let position = 1; position < order.length; position += 1) {
      const from = order[position - 1].track;
      const to = order[position].track;
      const known = [from.start, from.end, to.start, to.end].every((value) => value !== null);
      const overlap = known ? Math.max(0, Math.min(from.end, to.end) - Math.max(from.start, to.start)) : null;
      pairs.push({ id: `${session.id}:${position}`, session, from, to, overlap });
    }
  }
  return pairs;
}

export function figures(sessions) {
  const plays = sessions.reduce((sum, session) => sum + session.tracks.length, 0);
  const unique = new Set(sessions.flatMap((session) => session.tracks.map(trackKey))).size;
  return {
    seconds: sessions.reduce((sum, session) => sum + deckSeconds(session), 0),
    sessions: sessions.length,
    plays,
    unique,
    overlaps: transitionsOf(sessions).filter((pair) => pair.overlap > 0).length,
  };
}

/** Every track across the sessions, the most played first: how often, and for how long in all. */
export function libraryOf(sessions) {
  const tracks = new Map();
  for (const session of sessions) {
    for (const track of session.tracks) {
      const key = trackKey(track);
      const entry = tracks.get(key) ?? {
        title: track.title,
        artist: track.artist,
        plays: 0,
        seconds: 0,
        bpm: null,
        key: null,
        last: '',
      };
      entry.plays += 1;
      if (track.start !== null && track.end !== null) entry.seconds += track.end - track.start;
      if (session.startedAt >= entry.last) {
        entry.last = session.startedAt;
        entry.bpm = track.bpm ?? entry.bpm;
        entry.key = track.key ?? entry.key;
      }
      tracks.set(key, entry);
    }
  }
  return [...tracks.values()].sort(
    (a, b) => b.plays - a.plays || b.seconds - a.seconds || a.title.localeCompare(b.title)
  );
}

/** The pair of the newest session that played together the longest: one to come back to. */
export function momentToRevisit(sessions) {
  const [last] = newestFirst(sessions);
  if (!last) return null;
  return (
    transitionsOf([last])
      .filter((pair) => pair.overlap > 0)
      .sort((a, b) => b.overlap - a.overlap)[0] ?? null
  );
}

export function latest(sessions) {
  return newestFirst(sessions)[0] ?? null;
}

export function matches(track, query) {
  const words = text(query).toLowerCase();
  if (words === '') return true;
  return `${track.title} ${track.artist}`.toLowerCase().includes(words);
}

/** A saved moment of a transition, with the note the person wrote. */
export function momentOf(pair, note, now) {
  return cleanMoment({
    id: pair.id,
    from: pair.from,
    to: pair.to,
    session: pair.session.title,
    overlap: pair.overlap,
    note,
    savedAt: new Date(now).toISOString(),
  });
}

export function withMoment(journal, moment) {
  return cleanJournal({
    sessions: journal.sessions,
    moments: [moment, ...journal.moments.filter((other) => other.id !== moment.id)],
  });
}

export function withoutMoment(journal, id) {
  return { ...journal, moments: journal.moments.filter((moment) => moment.id !== id) };
}

export function withoutSession(journal, id) {
  return { ...journal, sessions: journal.sessions.filter((session) => session.id !== id) };
}

// Words.

/** "37:54", or "1:02:05" past an hour. */
export function clock(total) {
  if (!Number.isFinite(total) || total < 0) return '—';
  const whole = Math.round(total);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

/** "1h 34m", "37m", or "45s". */
export function onDecks(total) {
  if (!Number.isFinite(total) || total <= 0) return '0m';
  if (total < 60) return `${Math.round(total)}s`;
  const minutes = Math.round(total / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
}

/** The first letters of a track's name, for its square. */
export function trackInitials(title) {
  const letters = text(title)
    .replace(/[^\p{L}\p{N} ]/gu, '')
    .trim();
  return (letters.slice(0, 2) || '♪').toUpperCase();
}

/** One of four shades for a track's square, the same for the same track wherever it shows. */
export function trackShade(track) {
  let sum = 0;
  for (const char of trackKey(track)) sum = (sum + char.codePointAt(0)) % 997;
  return sum % 4;
}

export function sessionDay(iso) {
  const then = new Date(Date.parse(iso));
  return Number.isNaN(then.getTime()) ? '' : then.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
