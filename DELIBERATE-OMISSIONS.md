# Deliberate omissions and deviations (v2)

Points where the v2 brief (bots, best of three, lights out, music) was not followed exactly, or could not be verified. Each one has the reason and the trade-off. Omissions from v1 are in the README, section "Deliberate omissions". Rule choices are in the README, section "Rule interpretations".

## Deviations from the brief

| Brief | Shipped | Reason and trade-off |
|---|---|---|
| Music loops: same bar count, about 100 / 120 / 140 BPM | 96 / 120 / 144 BPM with 4 / 5 / 6 bars. Every loop is exactly 10 s. | With the same bar count, loops at different tempos have different lengths. They drift apart, and a crossfade jumps the beat. With 10-second loops, all three stay in phase and every crossfade is on a shared bar line. Trade-off: the tempos are 4 BPM away from the brief's values, and the loops have different bar counts. Details: `assets/audio/README.md`. |
| Match phase named `round` | Named `playing` | `playing` was already the round phase in v1 and is used by the client, tests and snapshots. Renaming it gave no benefit. The phases are otherwise as in the brief: lobby, countdown, playing, intermission, seriesEnd. |
| Bots have three states: SEEK, BANK, RAID | Three states plus one reflex: a bot standing in its own base chases a thief who is stealing there. | Without it, bots never tag, and a human can empty a bot's stash with no risk. The reflex only runs while the bot is already inside its own base. It is not a separate "guard" state, so bots do not camp at home. |
| `difficulty` per bot | One difficulty per room (Easy / Normal), set by the host | Simpler lobby on a phone: one segmented control instead of one per bot. Trade-off: a mix of Easy and Normal bots in one room is not possible. `BotBrain` already takes a level per bot, so adding it needs changes in the lobby UI, the protocol and `BotSquad`, not in the bot logic. |

## Device testing

| Item | Status |
|---|---|
| Lights out on a real Android phone | Tested on 19-Dec-2026 with Chrome. The tester reported it as smooth. The frame rate was not measured with a counter, so 60 fps is not confirmed. In headless Chromium with a Pixel 7 profile and 4× CPU slowdown: 33 fps before and 24 fps during lights out. If a phone drops frames, cut the stash glow sprites first, then the 1.5-second fade-in (`src/render.ts`). |
| Music on a real Android phone | Tested on 19-Dec-2026 with Chrome. The music played and changed level during the round. Timing, gains, crossfades, ducking, mute, autoplay and background-tab behaviour were also checked by script. To replace the loops, see `assets/audio/README.md`. |
| Music and lights out on iOS Safari | Not tested. Safari gets the `.m4a` files. The unlock runs on `touchend` and `click` as well as `pointerup`, which is what iOS needs, but this was not checked on a device. |

## Left out on purpose

| Item | Trade-off |
|---|---|
| Away players leave the series | A player who drops stays in the series with their points, and their base stays in the next round. Losing a 2-point lead to a phone network blip would feel unfair. Trade-off: an idle base in later rounds, which others can steal from. |
| Late joiners play the current round | Not done. A mid-series joiner watches until the next round, as the brief says. Same reason as the v1 "no mid-round play" omission. |
| Bot difficulty beyond Easy and Normal | As in the brief. Measured balance: a scripted full-speed player beat 3 Easy bots in 55% of 60 simulated rounds. |
| Music during countdown, intermission and series end | Silent. The brief says the loops play from round start. Only sound effects play outside a round. |
| A separate music volume or music-only mute | One mute button for all sound, as in the brief. |
