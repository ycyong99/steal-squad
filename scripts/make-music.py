#!/usr/bin/env python3
"""Generate the three background-music loops (calm / tense / frantic).

Simple chiptune: square / triangle / sine voices, synthesised drums. Needs
numpy and ffmpeg (with libvorbis and aac). Output goes to assets/audio/:

    calm.ogg  calm.m4a  tense.ogg  tense.m4a  frantic.ogg  frantic.m4a

Run:  python3 scripts/make-music.py

Design (see assets/audio/README.md for the full spec):
  - Key A minor. Every loop is exactly LOOP_SECONDS long.
  - Tempos 96 / 120 / 144 BPM with 4 / 5 / 6 bars of 4/4, so all three loops
    are 10.000 s and share a bar boundary every 10 s. Played together from
    the same start time they stay phase-locked, and a crossfade on a 10 s
    boundary is on a bar line in all three.
  - Notes that ring past the end of the loop wrap round to its start, so the
    loop is seamless.
  - Each file holds PAD seconds of wrapped audio before and after the loop
    (the file is LOOP + 2*PAD long). The player loops between PAD and
    PAD+LOOP, so a decoder that adds or trims a few milliseconds at the file
    edges (AAC priming) cannot cause a click or a gap.
"""

import os
import subprocess
import sys
import wave

import numpy as np

SR = 44100
LOOP_SECONDS = 10.0
PAD = 0.5
N = int(SR * LOOP_SECONDS)
OUT = os.path.join(os.path.dirname(__file__), '..', 'assets', 'audio')

A4 = 440.0


def hz(note: int) -> float:
    """MIDI note number -> Hz."""
    return A4 * 2 ** ((note - 69) / 12)


# Chords as MIDI roots + minor/major triads (A minor key).
CHORDS = {
    'Am': (57, [0, 3, 7]),
    'F': (53, [0, 4, 7]),
    'C': (48, [0, 4, 7]),
    'G': (55, [0, 4, 7]),
    'E': (52, [0, 4, 7]),
}


class Track:
    def __init__(self, bpm: float, bars: int):
        self.buf = np.zeros(N)
        self.beat = 60.0 / bpm
        self.bar = 4 * self.beat
        assert abs(bars * self.bar - LOOP_SECONDS) < 1e-6, (bpm, bars)

    def add(self, start: float, sig: np.ndarray) -> None:
        """Mix a signal in at a time (s), wrapping past the loop end to the start."""
        i0 = int(round(start * SR)) % N
        idx = (np.arange(len(sig)) + i0) % N
        np.add.at(self.buf, idx, sig)


def env(n: int, attack: float, decay: float) -> np.ndarray:
    t = np.arange(n) / SR
    a = np.minimum(1.0, t / max(attack, 1e-4))
    return a * np.exp(-t / decay)


def osc(kind: str, f: float, dur: float) -> np.ndarray:
    t = np.arange(int(dur * SR)) / SR
    ph = (f * t) % 1.0
    if kind == 'square':
        return np.where(ph < 0.5, 1.0, -1.0) * 0.6
    if kind == 'pulse':
        return np.where(ph < 0.25, 1.0, -1.0) * 0.5
    if kind == 'tri':
        return 4 * np.abs(ph - 0.5) - 1
    return np.sin(2 * np.pi * ph)


def note(tr: Track, kind: str, midi: int, start: float, dur: float, amp: float, attack=0.005, decay=0.25):
    sig = osc(kind, hz(midi), dur + 0.3)
    sig *= env(len(sig), attack, decay)
    # Short release so notes never end on a click.
    rel = int(0.02 * SR)
    cut = int(dur * SR)
    if cut + rel < len(sig):
        sig[cut:cut + rel] *= np.linspace(1, 0, rel)
        sig[cut + rel:] = 0
    tr.add(start, amp * sig)


RNG = np.random.default_rng(7)


def kick(tr: Track, start: float, amp=0.9):
    n = int(0.18 * SR)
    t = np.arange(n) / SR
    f = 50 + 110 * np.exp(-t / 0.03)
    sig = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.07)
    tr.add(start, amp * sig)


def snare(tr: Track, start: float, amp=0.45):
    n = int(0.15 * SR)
    t = np.arange(n) / SR
    noise = RNG.uniform(-1, 1, n) * np.exp(-t / 0.045)
    tone = np.sin(2 * np.pi * 185 * t) * np.exp(-t / 0.03)
    tr.add(start, amp * (0.8 * noise + 0.5 * tone))


def hat(tr: Track, start: float, amp=0.18):
    n = int(0.04 * SR)
    noise = RNG.uniform(-1, 1, n + 1)
    sig = np.diff(noise) * np.exp(-np.arange(n) / SR / 0.012)
    tr.add(start, amp * sig)


def make_calm() -> Track:
    tr = Track(96, 4)
    prog = ['Am', 'F', 'C', 'G']
    for b, name in enumerate(prog):
        root, iv = CHORDS[name]
        t0 = b * tr.bar
        for i in iv:  # soft pad
            note(tr, 'sine', root + 12 + i, t0, tr.bar * 0.98, 0.10, attack=0.25, decay=3.0)
        note(tr, 'tri', root - 12, t0, tr.beat * 1.8, 0.35, decay=1.0)
        note(tr, 'tri', root - 12, t0 + 2 * tr.beat, tr.beat * 1.8, 0.28, decay=1.0)
        arp = [root + 12 + iv[k % 3] + (12 if k >= 3 else 0) for k in range(6)] + [root + 24 + iv[1], root + 24]
        for k in range(8):  # gentle plucked 8ths
            note(tr, 'tri', arp[k], t0 + k * tr.beat / 2, tr.beat / 2, 0.12, decay=0.18)
        for k in range(4):
            hat(tr, t0 + k * tr.beat + tr.beat / 2, 0.07)
    return tr


def make_tense() -> Track:
    tr = Track(120, 5)
    prog = ['Am', 'F', 'C', 'G', 'E']
    for b, name in enumerate(prog):
        root, iv = CHORDS[name]
        t0 = b * tr.bar
        for k in range(4):
            if k in (0, 2):
                kick(tr, t0 + k * tr.beat, 0.8)
            else:
                snare(tr, t0 + k * tr.beat, 0.38)
        for k in range(8):
            hat(tr, t0 + k * tr.beat / 2, 0.12)
            note(tr, 'tri', root - 12 + (12 if k % 2 else 0), t0 + k * tr.beat / 2, tr.beat / 2 * 0.9, 0.32, decay=0.2)
            note(tr, 'pulse', root + 12 + iv[k % 3] + (12 if k >= 4 else 0), t0 + k * tr.beat / 2, tr.beat / 2 * 0.8, 0.10, decay=0.12)
        for i in iv:
            note(tr, 'sine', root + 12 + i, t0, tr.bar * 0.98, 0.06, attack=0.1, decay=2.0)
    return tr


def make_frantic() -> Track:
    tr = Track(144, 6)
    prog = ['Am', 'F', 'C', 'G', 'Am', 'E']
    for b, name in enumerate(prog):
        root, iv = CHORDS[name]
        t0 = b * tr.bar
        for k in range(4):
            kick(tr, t0 + k * tr.beat, 0.85)
            if k in (1, 3):
                snare(tr, t0 + k * tr.beat, 0.42)
        for k in range(16):
            hat(tr, t0 + k * tr.beat / 4, 0.10 if k % 2 else 0.15)
            arp = root + 12 + iv[k % 3] + (12 if (k // 3) % 2 else 0)
            note(tr, 'square', arp, t0 + k * tr.beat / 4, tr.beat / 4 * 0.8, 0.07, decay=0.09)
        for k in range(8):
            note(tr, 'square', root - 12 + (12 if k % 2 else 0), t0 + k * tr.beat / 2, tr.beat / 2 * 0.85, 0.16, decay=0.15)
    return tr


def write(name: str, tr: Track) -> None:
    loop = tr.buf / max(1e-9, np.max(np.abs(tr.buf))) * 0.8
    p = int(PAD * SR)
    full = np.concatenate([loop[-p:], loop, loop[:p]])
    pcm = (np.clip(full, -1, 1) * 32767).astype('<i2')
    os.makedirs(OUT, exist_ok=True)
    wav = os.path.join(OUT, f'{name}.wav')
    with wave.open(wav, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())
    for ext, args in (('ogg', ['-c:a', 'libvorbis', '-q:a', '3']), ('m4a', ['-c:a', 'aac', '-b:a', '80k'])):
        dst = os.path.join(OUT, f'{name}.{ext}')
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', wav, *args, dst], check=True)
        print(f'{dst}: {os.path.getsize(dst) // 1024} KB')
    os.remove(wav)


if __name__ == '__main__':
    for name, fn in (('calm', make_calm), ('tense', make_tense), ('frantic', make_frantic)):
        write(name, fn())
    sys.exit(0)
