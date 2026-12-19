// ============================================================================
// Personalisation hooks. Change names, colours and labels here; no game logic
// lives in this file. Point values and timings are game rules and live in
// worker/protocol.ts. The map layout itself is worker/map.json.
// ============================================================================

import { TIER_VALUE } from '../worker/protocol';

/** Shown on the menu and in the browser tab. */
export const GAME_TITLE = 'Steal Squad';

/** One colour per base (base 1 first). Players take the colour of their base. */
export const PLAYER_COLOURS = [
  '#ff4d6d', // base 1 (top-left)
  '#4dabff', // base 2 (top)
  '#ffd23f', // base 3 (top-right)
  '#3ddc97', // base 4 (right)
  '#b388ff', // base 5 (bottom-right)
  '#ff9f43', // base 6 (bottom)
  '#00d1d1', // base 7 (bottom-left)
  '#ff7ce5', // base 8 (left)
];

/** Item names by tier: [Common (1 pt), Rare (3 pts), Legendary (8 pts)]. */
export const ITEM_NAMES = ['Coin', 'Gem', 'Golden Star'] as const;

/** Item colours by tier: [main, highlight, outline]. Shapes stay coin / gem / star. */
export const ITEM_COLOURS = [
  ['#c9822f', '#f0b25a', '#7a4a14'],
  ['#3fa2ff', '#bfe2ff', '#0d4f99'],
  ['#ffd23f', '#ffe066', '#a66f00'],
] as const;

/**
 * Text for the label anchors placed in worker/map.json ("labels": [{ "id", "x", "y" }]).
 * An anchor with no entry here is not drawn.
 */
export const MAP_LABELS: Record<string, string> = {
  centre: 'THE VAULT',
  north: 'North Hall',
  south: 'South Hall',
  west: 'West Wing',
  east: 'East Wing',
};

/** Map colours. */
export const MAP_COLOURS = {
  floorA: '#23263a',
  floorB: '#25283d',
  wall: '#3b3f5e',
  wallTop: '#4c5178',
  label: 'rgba(255,255,255,0.10)',
};

/** Big announcement at the 60-second mark. */
export const LAST_ITEMS_TEXT = 'LAST ITEMS!';

/** Big announcement when the lights go out (last 30 seconds). */
export const LIGHTS_OUT_TEXT = 'LIGHTS OUT!';
export const LIGHTS_OUT_SUB = 'Stashes glow. Carried loot glows too!';

/**
 * "How to play" card on the opening screen and in the lobby.
 * Each entry is [icon, text]. Keep it short: players read it while waiting.
 */
export const HOW_TO_PLAY: [string, string][] = [
  ['🕹️', 'Move: drag your thumb anywhere on the screen (keyboard: WASD or arrow keys).'],
  ['🪙', `Walk over loot to pick it up: ${ITEM_NAMES[0]} ${TIER_VALUE[0]} pt, ${ITEM_NAMES[1]} ${TIER_VALUE[1]} pts. You carry one at a time.`],
  ['🏠', 'Walk into your own base to bank it in your stash.'],
  ['🦹', "In someone else's base, press STEAL and stand still 1.5 s to take their top item."],
  ['✋', 'Thief in your base? Touch them to freeze them for 3 s and make them drop it.'],
  ['⭐', `Last 60 s: ${ITEM_NAMES[2]}s (${TIER_VALUE[2]} pts) appear. Most points in your stash at the end wins the round.`],
  ['🔦', 'Last 30 s: lights out! You only see around you. Stashes and carried loot glow.'],
  ['🏆', 'Best of 3 rounds: first to win 2 rounds wins the match.'],
];
