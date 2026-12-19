// Shared wire protocol. Imported by BOTH the client (src/) and the server (worker/).
// Keep this file free of DOM and Workers-specific types.

// ---------------------------------------------------------------- constants

export const TICK_HZ = 15;
export const TICK_MS = 1000 / TICK_HZ;
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 8;
export const NAME_MAX = 12;

/** Room codes: 4 letters, no vowels, no ambiguous characters (O/0/I/1 excluded with the vowels). */
export const CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';
export const CODE_LENGTH = 4;
export const CODE_RE = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);

/** Fixed emote set. Index on the wire, glyph on screen. No free text, ever. */
export const EMOTES = ['😂', '😮', '😡', '👋', '🏃', '💎'] as const;

/** Item tiers. Point values are game rules and live here, not in config.ts. */
export const Tier = { Common: 0, Rare: 1, Legendary: 2 } as const;
export type Tier = (typeof Tier)[keyof typeof Tier];
export const TIER_VALUE = [1, 3, 8] as const;

/** Player state flags (bitfield in snapshots). */
export const PF = { Frozen: 1, Stealing: 2, Connected: 4, Immune: 8 } as const;

/**
 * Room phase. A match is a best-of-three series:
 * lobby -> (countdown -> playing -> intermission) x up to 3 -> seriesEnd -> lobby.
 * 'playing' is a round in progress. The last round goes straight to 'seriesEnd'.
 */
export type Phase = 'lobby' | 'countdown' | 'playing' | 'intermission' | 'seriesEnd';

/** Bot skill, set by the host for all bots in the room. */
export type BotLevel = 'easy' | 'normal';
export const BOT_LEVELS: readonly BotLevel[] = ['easy', 'normal'];

// ---------------------------------------------------------------- client -> server

export type ClientMsg =
  | { t: 'join'; roomCode: string; displayName: string; rejoinToken?: string }
  | { t: 'input'; seq: number; dx: number; dy: number } // dx, dy: integers -100..100
  | { t: 'interact' }
  | { t: 'emote'; id: number }
  | { t: 'startRound' } // host only
  | { t: 'addBot' } // host only, lobby
  | { t: 'removeBot' } // host only, lobby: removes the most recently added bot
  | { t: 'botLevel'; level: BotLevel } // host only, lobby
  | { t: 'ready' } // intermission: ready for the next round
  | { t: 'newMatch' }; // host only, seriesEnd -> lobby

// ---------------------------------------------------------------- server -> client

/** One player in a snapshot. Short keys keep snapshots small. */
export interface SnapPlayer {
  i: number; // player id
  x: number; // integer world px
  y: number;
  f: number; // PF bitfield
  c: number; // carried item tier, or -1
  s: number; // steal progress 0..100 (0 when not stealing)
  a: number; // last input seq the server applied for this player
}

/** A loot item lying on the floor. */
export interface SnapItem {
  i: number; // item id
  x: number;
  y: number;
  t: Tier;
}

/** A base's stash: tiers bottom -> top. The top item is the one a thief takes. */
export interface SnapStash {
  o: number; // owner player id
  b: number; // base index on the map
  t: Tier[];
}

export interface Snapshot {
  tick: number;
  phase: Phase;
  timeLeft: number; // ticks remaining in the current phase (countdown or round)
  players: SnapPlayer[];
  items: SnapItem[];
  stashes: SnapStash[];
}

/** Slow-changing player info, sent when it changes (not every tick). */
export interface RosterEntry {
  id: number;
  name: string;
  base: number; // base index on the map; also the player's colour index
  host: boolean;
  connected: boolean;
  isBot: boolean;
  spectating: boolean; // joined mid-series; plays from the next round
}

/** Series state. Sent on join and whenever it changes (round end, ready, new round). */
export interface MatchInfo {
  round: number; // current or last round, 1..of; 0 before the first round
  of: number; // rounds in a series
  points: Score[]; // series points (score = points)
  last: Score[] | null; // final stash scores of the round that just ended
  ready: number[]; // players who pressed READY during the intermission
  winners: number[]; // series winner(s); set in 'seriesEnd'
}

export type GameEvent =
  | { kind: 'steal'; thief: number; victim: number; tier: Tier }
  | { kind: 'deposit'; player: number; tier: Tier }
  | { kind: 'tag'; defender: number; thief: number }
  | { kind: 'pickup'; player: number; tier: Tier }
  | { kind: 'legendarySpawn'; count: number }
  | { kind: 'lastItems' }
  | { kind: 'roundStart' }
  | { kind: 'roundEnd'; scores: Score[] }
  | { kind: 'emote'; player: number; id: number };

export type ErrorCode =
  | 'bad_request'
  | 'no_room'
  | 'room_full'
  | 'in_progress'
  | 'bad_name'
  | 'not_host'
  | 'too_few_players';

export interface Score {
  id: number;
  score: number;
}

export const COUNTDOWN_SECONDS = 3;
export const ROUND_SECONDS = 180;
export const LAST_ITEMS_SECONDS = 60;
/** Lights out for the last 30 s. A client-side render effect only: the server sends the same state. */
export const BLACKOUT_SECONDS = 30;
export const SERIES_ROUNDS = 3;
export const SERIES_WIN_POINTS = 2;
export const INTERMISSION_SECONDS = 20;

export type ServerMsg =
  | {
      t: 'joined';
      playerId: number;
      isHost: boolean;
      rejoinToken: string;
      roster: RosterEntry[];
      botLevel: BotLevel;
      snapshot: Snapshot;
      match: MatchInfo;
    }
  | { t: 'match'; match: MatchInfo }
  | { t: 'roster'; roster: RosterEntry[]; botLevel: BotLevel }
  | ({ t: 'snapshot' } & Snapshot)
  | { t: 'event'; ev: GameEvent }
  | { t: 'error'; code: ErrorCode; message: string };

// ---------------------------------------------------------------- helpers

/** Normalise a display name. Returns null if nothing usable is left. */
export function cleanName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // Letters, numbers, spaces and a few safe symbols only. No URLs, no emoji spam.
  const s = raw
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N} _.\-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NAME_MAX);
  return s.length > 0 ? s : null;
}

export function stashValue(tiers: readonly Tier[]): number {
  let v = 0;
  for (const t of tiers) v += TIER_VALUE[t];
  return v;
}
