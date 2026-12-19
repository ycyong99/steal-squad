# Steal Squad

A real-time multiplayer "steal from each other" party game for 4–8 players, played in a phone or laptop browser.

Players join a private room with a 4-letter code. They take loot from the map and from each other's bases, and carry it back to their own stash. The highest stash value when the timer reaches zero wins.

- No accounts, no database, no downloads. Identity is the room code and a display name.
- No public matchmaking and no chat. Rooms are private and code-only. The only in-game communication is six fixed emotes.
- One shareable URL. Runs on Cloudflare Workers and Durable Objects.

---

## Run locally

Requirements: Node.js 20 or later.

```bash
npm install
```

```bash
npm run dev
```

Open http://localhost:5173. Open a second browser tab (or a private window) to join as a second player.

`npm run dev` starts two processes:

| Process | Port | Purpose |
|---|---|---|
| `wrangler dev` | 8787 | Worker and Durable Objects (game server), run locally in `workerd` |
| `vite` | 5173 | Client with hot reload; forwards `/api` and `/room` (WebSocket) to port 8787 |

### Play on a phone on the same Wi-Fi

`vite` listens on all network interfaces. It prints a `Network:` URL, for example `http://192.168.1.20:5173`. Open that URL on the phone.

### Production-like local run

```bash
npm run preview
```

This builds the client into `dist/` and serves everything from `wrangler dev` on http://localhost:8787, the same way Cloudflare serves it.

### Shorter rounds for testing

```bash
npx wrangler dev --port 8787 --var ROUND_SECONDS:30
```

`ROUND_SECONDS` is a local test override only. It is not set in `wrangler.jsonc`, so deployed rounds are always 3 minutes. With a round shorter than 2 minutes, the "last items" moment moves to the half-way point.

---

## Deploy to Cloudflare

1. Sign in to Wrangler once:

   ```bash
   npx wrangler login
   ```

   On a machine with no browser, set an API token instead (Cloudflare dashboard → My Profile → API Tokens → template "Edit Cloudflare Workers"):

   ```bash
   export CLOUDFLARE_API_TOKEN=your-token
   ```

2. Deploy:

   ```bash
   npm run deploy
   ```

   This type-checks, builds the client and runs `wrangler deploy`. Wrangler prints the URL, for example `https://steal-squad.<your-subdomain>.workers.dev`. Share that URL.

### Deploy from a cloud sandbox or behind a rewriting proxy: `npm run deploy:inline`

`npm run deploy` uploads the page as Workers Static Assets. That upload step authenticates with a short-lived upload token. A network proxy that injects the Cloudflare API token into every request to `api.cloudflare.com` (for example a Claude Code cloud environment with a saved network secret) overwrites that upload token, and Cloudflare answers `401 Unauthorized`.

For that case use:

```bash
npm run deploy:inline
```

This builds the client, inlines the JavaScript and CSS into one HTML file (`scripts/inline-client.mjs` → `dist/inline.html`, about 41 KB), and deploys `wrangler.inline.jsonc`. That config uses `worker/inline.ts`, which serves the page and the six music files (bundled as `Data` modules, about 650 KB in total) from inside the Worker script, so there is no asset upload. Game behaviour is identical. Both configs deploy the same Worker name, Durable Object and migration, so you can switch between the two commands at any time.

Notes:

- The Durable Object uses the SQLite storage backend (`new_sqlite_classes` in `wrangler.jsonc`). This backend is available on the Workers Free plan.
- If the account has never used Workers, open the Workers page in the Cloudflare dashboard once to choose a `workers.dev` subdomain.

---

## How to play

| Step | What happens |
|---|---|
| Lobby | The host creates a room and shares the code or link. 2–8 players join (bots count). The host presses **Start match**. |
| Match | Best of 3 rounds (see "Series" below). |
| Countdown | 3 seconds before each round. |
| Round | 3 minutes. |
| Loot | Coins (1 pt) and Gems (3 pts) appear in the open areas. Walk over one to pick it up. You carry one item at a time. Everyone sees what you carry. |
| Deposit | Walk into your own base while carrying. The item goes onto your stash. |
| Steal | Stand inside another player's base with empty hands and press **STEAL** (Space / E on a keyboard). Stand still for 1.5 seconds. You take the top (most recently deposited) item of their stash. Moving cancels the steal. |
| Tag | Stand inside your own base and touch a thief. A thief who is mid-steal, or still inside with your item, drops the item and is frozen for 3 seconds. |
| Last 60 seconds | "LAST ITEMS!" flashes. Golden Stars (8 pts) appear. A second, smaller wave appears at 30 seconds. |
| Last 30 seconds | **Lights out** (see below). |
| End of a round | Score = value in your stash at zero. Items still carried count for nobody. The highest score wins the round; ties are shared. |

Controls:

| Device | Move | Steal |
|---|---|---|
| Keyboard | WASD or arrow keys | Space, E or Enter |
| Touch | Put a thumb anywhere on the screen and drag (floating thumbstick) | Round button at the bottom right |

### Lights out (last 30 seconds)

At 30 seconds left, "LIGHTS OUT!" flashes for 2 seconds with a power-down sound, and the map goes dark over 1.5 seconds. It stays dark until the buzzer.

- You see about 2.5 tiles around yourself. Everything else is near-black.
- Every stash glows in its owner's colour, so you can always find a target.
- Carried loot glows. A thief carrying loot can be seen from across the dark map.
- **Settings → Softer lights-out** (on the opening screen and in the lobby) keeps the last 30 seconds at about 40% brightness instead of near-black. It is saved on the device (`localStorage`).

The darkness is drawn by the client only. The server sends the same snapshots as before, so the dark cannot change any outcome. How it is drawn (`drawBlackout()` in `src/render.ts`):

1. A small offscreen canvas (¼ of the screen resolution) is filled dark. Soft round holes are punched into it with `globalCompositeOperation = 'destination-out'`: one for you, one per stash, one per carried item.
2. The rest of the screen gets a plain dark fill. The scaled-up mask is drawn only in the boxes around the holes.
3. Stash and loot glows are drawn on top from pre-rendered sprites.

Performance, measured in headless Chromium with a Pixel 7 profile, 1 human + 7 bots, CPU slowed 4×:

| Version | Frame rate before lights out | Frame rate during lights out |
|---|---|---|
| First version: whole mask scaled over the full screen, `shadowBlur` on loot | 35 fps | 19 fps |
| Shipped: plain fill + mask only around holes, sprite glows | 33 fps | 24 fps |

The mask resolution (`DARK_RES`) was tested from 1/16 to 1/2. It made no measurable difference: the cost was the number of screen pixels the scaled mask covers, so the fix was to cover fewer pixels.

Limits of this measurement: headless Chromium draws canvas on the CPU, while phone browsers draw it on the GPU, so the absolute numbers are pessimistic. On a real Android phone with Chrome (19-Dec-2026), a tester reported lights out as smooth. The frame rate was not measured with a counter, so 60 fps is not confirmed. If a phone drops frames during lights out, the next things to cut are the stash glow sprites, then the 1.5-second fade-in.

### Music

Background music changes with the clock. It uses three loops (files and how to replace them: [`assets/audio/README.md`](assets/audio/README.md)).

| Time left | Music |
|---|---|
| 3:00 → 1:00 | Calm (96 BPM) |
| 1:00 → 0:30 | Tense (120 BPM) |
| 0:30 → 0:10 | Frantic (144 BPM), together with lights out |
| 0:10 → 0:00 | Frantic plus a heartbeat on every beat |
| Buzzer | The music fades out over 0.8 s, then the end sting plays. |

How it works (`src/music.ts`):

- One `AudioContext` for music and sound effects. At round start, the three loops start together as looping `AudioBufferSourceNode`s, each through its own `GainNode`. Only the calm gain is up.
- A level change is a 1.5-second equal-power crossfade between two gains. `playbackRate` is never changed. All three loops are exactly 10 s long and the loop grid is counted back from the buzzer, so the 60 s and 30 s marks are on a bar line of every loop. The crossfades are scheduled in advance on the audio clock, not by timers.
- Steal, tag and deposit sounds duck the music by 4 dB for 200 ms.
- The music follows the server clock. If the music's idea of the buzzer time moves by more than 0.35 s (for example after the tab was in the background), it restarts in phase.

| Rule | Behaviour |
|---|---|
| Autoplay | The `AudioContext` is created or resumed only inside a tap, click or key press. Before that there is no audio and no error. |
| Mute | The 🔊 / 🔇 button is always on the game screen. The choice is saved on the device (`localStorage` key `steal-squad:muted`), so a player who mutes once stays muted. |
| Background tab | The audio is suspended when the page is hidden and resumed when it is shown again. |
| No audio | Missing files, a failed decode, a blocked context or mute: no music, and the game is not affected. |

Checked in headless Chromium against `wrangler dev` with 70-second rounds:

| Check | Result |
|---|---|
| Audio before any user gesture | No `AudioContext` |
| Gains at round start (calm, tense, frantic) | 1, 0, 0 |
| Tense crossfade | Started at 60 s left, complete at 58.4 s left |
| Frantic crossfade | Started at 30 s left, complete at 28.3 s left |
| `playbackRate` | 1 on all sources at all times |
| Duck | Music gain went down to 0.63 (−4 dB) on steal, tag, deposit |
| Tab hidden, then shown again | Suspended, then running; music buzzer time 46.59 s vs server 46.60 s |
| After the buzzer | Music stopped |
| Audio requests blocked | No music, round completed, no page errors |

On a real Android phone with Chrome (19-Dec-2026), a tester heard the music play and change level during the round. iOS Safari has not been tested.

### Series (best of 3)

| Item | Rule |
|---|---|
| Series point | 1 point for each round won. A tied round gives 1 point to each tied player. |
| Early finish | The series ends after round 2 if one player alone has 2 points (2–0). |
| Round 3 | Played if no one player has 2 points after round 2: 1–1, a three-way split, or two players tied on 2. |
| Series winner | Most series points after the last round played. A tie is a shared win. |
| Between rounds | 20-second intermission: last round's stash scores, the series tally (★ = round won) and a **READY** button. The next round starts when every connected human is ready (bots are always ready), or after 20 seconds. |
| Fresh start | Every round starts from the same state: stashes back to 2 Coins, new floor loot, everyone at their base. Only series points carry over. |
| Joining mid-series | A player who joins during a countdown, round or intermission watches (the camera follows the leader) and plays from the next round with 0 series points. |
| After the series | The final screen shows the series winner. The host presses **NEW MATCH** to go back to the lobby. |

A whole series takes about 10 minutes: 3 × (3 s + 3 min) plus up to 2 × 20 s.

### Bots

Not enough people online? The host fills the room with bots in the lobby.

| Control (host only, lobby) | Effect |
|---|---|
| **+ Add bot** | Adds one bot, up to 8 players in total. Bots are named ROBO, BLIP, NOVA, ZAP, BOLT, PIXEL, TURBO, GIZMO, in that order. |
| **− Bot** | Removes the most recently added bot. |
| **Easy / Normal** | Skill of all bots in the room. Default: Easy. |

- A bot looks like any other player, with a small `BOT` tag under its name (and in the lobby list).
- With 1 human, the host can start a round once 1 bot is in the room (minimum 2 players).
- If a human joins a full lobby, the newest bot leaves to make room.
- Bots play by the same rules as humans. You can steal from them, and they can steal from you and from each other. A bot caught in your base is frozen like anyone else.
- Bots emote at most once per round.

How bots play: they walk to the nearest loot item that no other bot is going for, carry it home, and sometimes go raiding. A raid targets the richest stash 70% of the time and a random one otherwise. A bot standing in its own base chases a thief who is stealing there.

| Setting | Easy | Normal | Human |
|---|---|---|---|
| Walking speed | 90 px/s | 135 px/s | 150 px/s |
| Wait in a target base before pressing STEAL | 0.4 s | 0.2 s | — |
| Chance to raid after each deposit | 20% | 40% | — |
| Pause after a deposit | 0.5–1.7 s | 0.2–0.8 s | — |

Tuning lives in `BOT_TUNING` in `worker/bots.ts`. Measured balance, from a headless simulation of 60 three-minute rounds: a scripted player who walks at full speed to the nearest loot, banks it and raids sometimes, against 3 Easy bots, won 55% of rounds. A bot won 40% (about 13% per bot), and 5% were ties. Re-run it after a tuning change with the "bots" tests in `npm test`, or adapt `test/rules.test.ts` → `botRound()`.

---

## Edit the map

The map is `worker/map.json`. The server and the client both read it. No code changes are necessary.

```json
{
  "tileSize": 32,
  "rows": ["#####...", "..."],
  "labels": [{ "id": "centre", "x": 23.5, "y": 23.5 }]
}
```

Tile legend for `rows` (one character per tile):

| Character | Meaning |
|---|---|
| `#` | Wall |
| `.` | Floor |
| `*` | Floor where neutral loot can appear |
| `1` … `8` | Base tiles of base 1 … 8. The player spawns, and the stash sits, at the centre of the base's tiles. |

Rules:

- All rows must have the same length.
- Surround the map with `#`.
- Bases must be numbered from `1` without gaps. The map needs at least 2 bases. The number of bases is the maximum number of players (up to 8).
- Make each base a rectangle with at least one opening 2 or more tiles wide. Players are 22 px wide; a 1-tile (32 px) gap is tight.
- Put enough `*` tiles in the open areas. The game spreads items out, so about 100 `*` tiles is a good number.
- `labels` are text anchors in tile coordinates (decimals allowed). The text for each `id` is in `src/config.ts` (`MAP_LABELS`).

The map loader checks the file at start-up and stops with an error message if a row length or a character is wrong.

---

## Change names, colours and labels: `src/config.ts`

All personalisation is in `src/config.ts`:

| Setting | What it changes |
|---|---|
| `GAME_TITLE` | Menu logo, browser tab title, share text |
| `PLAYER_COLOURS` | Colour of each base and of the player who owns it |
| `ITEM_NAMES` | Names of the three item tiers in announcements |
| `ITEM_COLOURS` | Colours of the coin, gem and star shapes |
| `MAP_LABELS` | Text for the label anchors in `map.json` |
| `MAP_COLOURS` | Floor, wall and label colours |
| `LAST_ITEMS_TEXT` | Text of the 60-second flash |
| `LIGHTS_OUT_TEXT`, `LIGHTS_OUT_SUB` | Text of the 30-second "lights out" flash |
| `HOW_TO_PLAY` | The short "How to play" card on the opening screen (open on a first visit, remembered when closed) and in the lobby (always open) |

Point values (1 / 3 / 8), timings and limits are game rules. They are in `worker/protocol.ts` and `worker/game.ts`, because the server must use the same values.

---

## Project layout

```
worker/
  index.ts       Worker entry: static assets, POST /api/rooms, /room/:code WebSocket upgrade
  inline.ts      Alternative entry for deploy:inline (page bundled in the script)
  GameRoom.ts    Durable Object: one per room code; sockets, lobby, phases, tick loop
  game.ts        Pure game rules for one round (movement, loot, steal, tag, scores)
  match.ts       Best-of-three series (MatchState): round count, series points, ready set; creates each round's GameSim
  bots.ts        Server-side bot players (SEEK / BANK / RAID), stepped in the room's tick
  path.ts        Grid pathfinding (BFS over the tilemap) for bots and test bots
  sim.ts         Shared map parsing, movement and wall collision (server AND client)
  protocol.ts    Shared message types and constants (server AND client)
  map.json       Tilemap
src/
  main.ts        Entry and screen routing (menu / lobby / game / scoreboard)
  net.ts         WebSocket client, keepalive, reconnect and rejoin
  game.ts        Client game state: snapshot buffer, interpolation, prediction
  render.ts      Canvas draw loop and camera
  input.ts       Keyboard and touch thumbstick
  ui.ts          Menus, HUD, scoreboard, emotes, timer, intermission and series screens
  audio.ts       Synthesised sound effects, the shared AudioContext, mute, ducking
  music.ts       Adaptive background music (three phase-locked loops, crossfades)
  config.ts      Personalisation
  settings.ts    Device settings in localStorage (softer lights-out)
assets/
  audio/         Music loops (.ogg + .m4a) and their spec (README.md); served at /audio/
scripts/
  inline-client.mjs  Inlines the built client into dist/inline.html (deploy:inline)
  make-music.py      Synthesises the music loops (numpy + ffmpeg)
wrangler.jsonc         Standard deploy config (Static Assets)
wrangler.inline.jsonc  deploy:inline config (no Static Assets)
test/
  rules.test.ts  Unit tests of the game rules (npm test)
  bot.ts         Headless bot client for end-to-end tests
  e2e-*.ts       End-to-end tests against a running wrangler dev (npm run test:e2e)
```

`worker/game.ts`, `src/game.ts`, `src/audio.ts` and `test/` are additions to the suggested layout. They keep the rules testable without sockets and keep `render.ts` to drawing only.

---

## Architecture

### Server authority

The client sends intents only: a movement direction, "interact", an emote id, "start", "ready", "new match", and (host, lobby) bot controls. The Durable Object decides every outcome: positions, pickups, steals, tags, scores and the timer. The server ignores client positions; there are none in the protocol.

Movement anti-cheat: each input message moves a player by at most one step. Each player gets one movement step per server tick, with a small reserve of 3 to absorb network jitter. A client that sends inputs faster does not move faster.

### Tick model

| Item | Value |
|---|---|
| Server simulation | 15 Hz (`setInterval` in the Durable Object, during countdown, round and intermission only; the intermission sends one snapshot per second) |
| Snapshots | 15 Hz, JSON, integer positions, player flags as a bitfield, short keys |
| Client render | `requestAnimationFrame` (60 fps on most devices) |
| Other players | Drawn 110 ms in the past, interpolated between the two snapshots around that time |
| Own player | Predicted with the same `step()` function the server uses; reconciled on each snapshot by replaying unacknowledged inputs; small corrections are smoothed |

Positions are integers and movement is integer maths, so client prediction and server simulation give the same result for the same inputs.

### Protocol

Defined in `worker/protocol.ts` as discriminated unions on the field `t`.

| Direction | Messages |
|---|---|
| Client → server | `join`, `input`, `interact`, `emote`, `startRound`, `ready`, `newMatch`, `addBot`, `removeBot`, `botLevel` |
| Server → client | `joined`, `roster`, `match`, `snapshot`, `event`, `error` |

Phases (`snapshot.phase`): `lobby` → `countdown` → `playing` → `intermission` → `countdown` → … → `seriesEnd` → `lobby`. The brief's `round` phase is `playing` here. The last round goes straight to `seriesEnd`. The `match` message carries the series state (round number, series points, last round's scores, who is ready, series winners). It is sent when that state changes.

The series logic is in `worker/match.ts` (`MatchState`). It wraps the round: it makes a new `GameSim` for each round and records the result. The per-round rules in `worker/game.ts` and the tick in `GameRoom.ts` know nothing about series.

Differences from the original brief:

- `roster` (names, bases, host, connected) is sent only when it changes, so names are not repeated 15 times a second.
- `newMatch` is a separate host message for "series over → lobby".
- `join` has an optional `rejoinToken`, so a player who drops can return to the same base during a round.
- `event` kinds also include `pickup`, `lastItems`, `roundStart` and `emote`.

### Room lifecycle

- `POST /api/rooms` makes a 4-letter code on the server from `BCDFGHJKLMNPQRSTVWXZ` (no vowels, so no O / I; no digits, so no 0 / 1). The Worker asks that code's Durable Object to claim it and retries if the code is in use.
- `idFromName(code)` maps the code to its Durable Object.
- A `join` for a code that was never created is refused, so a typing mistake does not make an empty room.
- WebSocket Hibernation API: the object accepts sockets with `ctx.acceptWebSocket`. In the lobby and on the series-end screen there is no timer, so an idle room can be evicted from memory and costs nothing. The roster is in Durable Object storage and on each socket's attachment, so it survives eviction. Keepalive pings are answered by `setWebSocketAutoResponse`, which does not wake the object.
- When the last socket closes, the object sets a storage alarm for 10 minutes. If no socket is connected when the alarm runs, it deletes all its storage. The code is then free again.

### Why plain Canvas 2D and not KAPLAY

The game draws a static tilemap, circles, three item shapes and some text. Plain canvas does this in about 400 lines. The difficult parts (server authority, prediction, interpolation, collision shared with the server) must be custom code in any case, and the collision code must run in the Worker, where a browser game library is not useful. KAPLAY would add a dependency and its own game loop and entity model without removing that work.

---

## Tests

```bash
npm test
```

Unit tests of the rules in `worker/game.ts`: loot spawning, pickup, deposit, one item at a time, input flood speed cap, the 1.5-second steal, steal cancel on movement, tag and freeze, drop and recovery, and who can tag.

Bot tests (`worker/bots.ts`): every bot banks loot; bots steal from each other; bots never move faster than a human; at most one emote per bot per round; a raiding bot is tagged by a defending human; and the tick cost of 1 human + 7 bots. Measured: about 0.02 ms per tick on a laptop, against a 66.7 ms tick budget.

```bash
npm run dev
```

```bash
npm run test:e2e
```

End-to-end tests with headless bots against the local server: loot and deposit, steal and tag, and a full round (countdown, legendary wave, round end, final scores equal stash values, carried items not counted). Set `BOTS=8` for an 8-player round.

`test/e2e-series.ts` plays a whole series. Start the server with 10-second rounds first: `npx wrangler dev --port 8787 --var ROUND_SECONDS:10`. Run it twice:

- Default: 2 humans + 2 bots. Usually ends 2–0 or goes to round 3.
- `BOTS=0`: idle humans tie every round. This forces round 3 and a shared win.

It checks:
- the stash reset and spawn positions at every round start;
- that a mid-series joiner spectates, then plays from 0 points;
- that the tally equals the round results;
- READY: the next round starts at once when all are ready, otherwise after 20 s;
- the series end;
- that only the host can start a new match.

`test/e2e-bots.ts`: 1 headless human + 3 server-side Easy bots play a full round. The test checks:
- only the host can add bots;
- the roster flags;
- every bot banks loot;
- bot-on-bot steals happen;
- the 15 Hz tick rate holds;
- results include bots;
- a human joining a full lobby replaces a bot.

Measured on `wrangler dev`: mean snapshot gap 67.4 ms, worst 69 ms.

To run the bots against a deployed site, set `SECURE=1` and `HOST` to the site's host name (behind an HTTPS proxy, also set `NODE_USE_ENV_PROXY=1`):

```bash
SECURE=1 HOST=steal-squad.<your-subdomain>.workers.dev BOTS=8 npx tsx test/e2e-round.ts
```

---

## Safety

- Rooms are private. There is no room list and no matchmaking. A room exists only after "Create new room", and you can join only with its code.
- The display name is the only free-text input. The room code is entered with an on-screen letter pad. The server keeps only letters, digits, spaces and `_ . -`, and cuts the name to 12 characters. There is no word filter (see "Deliberate omissions").
- No chat. Emotes are an index into a fixed list of six. The server rejects other values and limits each player to one emote per 1.2 seconds.
- No accounts, no personal data, no database. A room's storage is deleted 10 minutes after its last player leaves.

---

## Rule interpretations

Points where the brief was open, and the choice made:

| Topic | Choice | Reason |
|---|---|---|
| Who can be tagged | A thief inside your base who is mid-steal on your stash, **or** who is still inside your base carrying an item stolen from you. | The brief says a tagged thief "drops the carried item", but a mid-steal thief carries nothing yet. Allowing the tag until the thief leaves your base makes that rule meaningful. |
| Loot "inside player bases" | Each stash starts with 2 Coins. | There is something to steal from the first second. All players start equal. |
| Pickup | Automatic when you walk over an item with empty hands. | Fewer buttons for 10–12-year-olds on a phone. The interact button is used for stealing. |
| Deposit | Automatic when you enter your own base. Interact also deposits. | As in the brief. |
| After a tag | The thief cannot pick up the dropped item until 1.5 s after the freeze ends, and cannot be tagged again for 1.5 s after the freeze ends. | Stops tag-lock and instant re-grab. |
| Legendary items | 2–5 (depends on player count) at the 60-second mark, plus 1–3 more at 30 seconds. | Keeps the comeback mechanic alive until the end. |
| Late joiners | Can join at any time if a base is free. During a series they watch until the next round and start on 0 series points. | Required by the series brief. |
| Away players in a series | A player who drops stays in the series. Their base is in the next round (inert until they rejoin) and they keep their series points. | Dropping on a phone is common; losing a 2-point lead to a network blip would feel unfair. |
| Player leaves mid-round | Their base and stash stay (others can still steal from them). Their carried item drops. They can rejoin within the round from the same browser tab. | |

---

## Deliberate omissions

v2 deviations (music tempos, bot reflex, room-level bot difficulty) and items not verified on a real device: [`DELIBERATE-OMISSIONS.md`](DELIBERATE-OMISSIONS.md).

| Omission | Trade-off |
|---|---|
| No name word filter | Names can contain any letters. Rooms are private and invite-only, so exposure is limited to people who have the code. A word list can be added in `cleanName()` in `worker/protocol.ts`. |
| No rate limit on room creation | A script could create many rooms. Each one costs a little storage for 10 minutes. Cloudflare rate-limiting rules can be added in front of `/api/rooms` if necessary. |
| No mid-round play | A late joiner watches the rest of the current round. Putting them into a running round would mean a new base, stash and fairness rules in the middle of play. |
| Movement inputs are not "replayed" for remote players | Other players are drawn 110 ms in the past (standard entity interpolation). Tags are decided at the server's current positions. On slow mobile networks a tag can feel slightly late. Lag compensation was not added. |
| No player-player collision | Players pass through each other. Bodies blocking doorways would add a physics problem and make tags ambiguous. |
| JSON snapshots, not binary | Largest snapshot measured in an 8-player round: 1,381 bytes (about 21 KB/s per client at 15 Hz). Small enough; binary encoding was not worth the extra code. |
| No off-screen arrows to Golden Stars, no "thief in your base" alarm | Not in the brief. Both are possible small additions. |
| Fixed map | One hand-authored map, as in the brief. |
