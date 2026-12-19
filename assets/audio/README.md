# Music loops

Three background loops for `src/music.ts`. All three play at the same time from the start of a round. Only one can be heard at a time; the game changes level with a gain crossfade. `playbackRate` is never changed.

| File | Level | Starts at (time left) | Tempo | Bars (4/4) | Loop length | Chords (A minor) |
|---|---|---|---|---|---|---|
| `calm.ogg` / `calm.m4a` | Calm | Round start | 96 BPM | 4 | 10.0 s | Am F C G |
| `tense.ogg` / `tense.m4a` | Tense | 60 s | 120 BPM | 5 | 10.0 s | Am F C G E |
| `frantic.ogg` / `frantic.m4a` | Frantic | 30 s (lights out) | 144 BPM | 6 | 10.0 s | Am F C G Am E |

## File format

| Property | Value |
|---|---|
| Channels | Mono |
| Sample rate | 44.1 kHz |
| File length | 11.0 s = 0.5 s padding + 10.0 s loop + 0.5 s padding |
| Loop points | `loopStart = 0.5 s`, `loopEnd = 10.5 s` |
| Padding | The 0.5 s before the loop is a copy of the loop's last 0.5 s. The 0.5 s after it is a copy of the loop's first 0.5 s. Encoders add or trim a few milliseconds at the start and end of a file; the padding keeps those changes out of the loop. |
| Formats | `.ogg` (Ogg Vorbis, `-q:a 3`) for Chrome, Firefox and Android. `.m4a` (AAC, 80 kb/s) for Safari and iOS. The client picks `.ogg` if `canPlayType('audio/ogg; codecs="vorbis"')` is not empty. |
| Size | 86–114 KB per file (limit: 400 KB). |

## Why 96 / 120 / 144 BPM with 4 / 5 / 6 bars

The brief asked for the same bar count at about 100 / 120 / 140 BPM. Loops with the same bar count but different tempos have different lengths, so they drift apart after the first pass. A crossfade then joins two loops that are at different points in the bar, and the beat jumps.

With 4 / 5 / 6 bars at 96 / 120 / 144 BPM, every loop is exactly 10 s. All three stay in phase for the whole round, and every crossfade is on a bar line of both loops. The loop grid is counted back from the buzzer. 60 s and 30 s are multiples of 10 s, so each level change starts at a bar line of all three loops (bar lengths 2.5 s, 2.0 s and 1.67 s).

## Regenerate

The loops are synthesised (simple chiptune: square lead, triangle bass, noise drums). The generator needs Python 3 with numpy, and ffmpeg with libvorbis and aac:

```bash
python3 scripts/make-music.py
```

It writes the six files to this folder.

## Replace the loops with your own music

1. Write three loops in the same key. Each loop must be **exactly 10.000 s**. Keep 96 / 120 / 144 BPM with 4 / 5 / 6 bars, or use any tempo and bar count that gives exactly 10 s (for example 72 BPM × 3 bars, 120 BPM × 5 bars, 168 BPM × 7 bars).
2. Add 0.5 s of padding to each end, as described in "File format". In a DAW: render 3 passes of the loop, then cut from 9.5 s to 20.5 s.
3. Export each loop as `.ogg` (Vorbis) and `.m4a` (AAC) with the same names. Keep each file under 400 KB. Mono at 80–96 kb/s is enough.
4. If you change the loop length or the padding, change `LOOP_SECONDS` and `PAD_SECONDS` in `src/music.ts`. The level-change times (`TENSE_AT`, `FRANTIC_AT`) should be multiples of the loop length, or of a bar length shared by all three loops.
5. Check: start a short round (`npx wrangler dev --var ROUND_SECONDS:70`) and listen at 60 s and 30 s left. The beat must not jump.

## Without the files

The music is optional. If the files are missing or cannot be decoded, there is no music and the game plays as before. To ship without music, delete the `.ogg` and `.m4a` files. For the `deploy:inline` build, also remove the six audio imports from `worker/inline.ts`.
