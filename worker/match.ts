// Best-of-three series. Wraps the per-round state: a match owns the series
// tally and creates a fresh GameSim for every round. The per-round rules
// (worker/game.ts) know nothing about series.
//
// Rules:
//   - 1 series point per round won. A tie gives a point to each tied player.
//   - The series ends early when one player alone has WIN_POINTS (2-0 after round 2).
//   - Otherwise the last round is played (1-1, a three-way split, or two players on 2).
//   - After the last round the most series points wins; a tie is a shared win.
//   - Players who join mid-series start the next round with 0 points.

import { GameSim } from './game';
import { BotSquad } from './bots';
import type { BotLevel, MatchInfo, Score } from './protocol';
import { SERIES_ROUNDS, SERIES_WIN_POINTS } from './protocol';

/** Plain-data form, persisted with the room so a finished series survives hibernation. */
export interface MatchRecord {
  round: number; // rounds started, 1..SERIES_ROUNDS
  points: Score[]; // series points (score = points)
  last: Score[] | null; // stash scores of the round that just ended
  ready: number[];
  winners: number[];
}

/** Ids with the top score (all of them on a tie). Empty if nobody scored anything to compare. */
export function topIds(scores: Score[]): number[] {
  if (scores.length === 0) return [];
  const top = Math.max(...scores.map((s) => s.score));
  return scores.filter((s) => s.score === top).map((s) => s.id);
}

export class MatchState {
  round = 0;
  points = new Map<number, number>();
  last: Score[] | null = null;
  ready = new Set<number>();
  winners: number[] = [];
  /** The current round. Replaced, not reset, between rounds: nothing carries over. */
  game: GameSim | null = null;
  squad: BotSquad | null = null;

  static fromRecord(r: MatchRecord): MatchState {
    const m = new MatchState();
    m.round = r.round;
    for (const p of r.points) m.points.set(p.id, p.score);
    m.last = r.last;
    m.ready = new Set(r.ready);
    m.winners = r.winners;
    return m;
  }

  toRecord(): MatchRecord {
    return { round: this.round, points: this.pointList(), last: this.last, ready: [...this.ready], winners: this.winners };
  }

  info(): MatchInfo {
    return {
      round: this.round,
      of: SERIES_ROUNDS,
      points: this.pointList(),
      last: this.last,
      ready: [...this.ready],
      winners: this.winners,
    };
  }

  private pointList(): Score[] {
    return [...this.points].map(([id, score]) => ({ id, score }));
  }

  /** Start the next round with these players. New players join the series on 0 points. */
  startRound(players: { id: number; base: number; bot: boolean }[], level: BotLevel): GameSim {
    this.round++;
    this.ready.clear();
    this.last = null;
    for (const p of players) if (!this.points.has(p.id)) this.points.set(p.id, 0);
    this.game = new GameSim(players.map((p) => ({ id: p.id, base: p.base })));
    this.squad = new BotSquad(players.filter((p) => p.bot).map((p) => p.id), level);
    return this.game;
  }

  /** Record the final stash scores of the round. Returns true if the series is over. */
  endRound(scores: Score[]): boolean {
    this.last = scores;
    for (const id of topIds(scores)) this.points.set(id, (this.points.get(id) ?? 0) + 1);
    this.squad = null;
    const over = this.isOver();
    if (over) this.winners = topIds(this.pointList());
    return over;
  }

  isOver(): boolean {
    if (this.round >= SERIES_ROUNDS) return true;
    const leaders = topIds(this.pointList());
    return leaders.length === 1 && (this.points.get(leaders[0]) ?? 0) >= SERIES_WIN_POINTS;
  }
}
