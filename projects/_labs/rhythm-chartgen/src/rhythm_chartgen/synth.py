from collections.abc import Iterable
from dataclasses import dataclass
from functools import lru_cache

import numpy as np
from numpy.typing import NDArray
from scipy.signal import butter, sosfilt

SAMPLE_RATE = 44_100
DEMO_BPM = 150
DEMO_OFFSET = 0.25

type Samples = NDArray[np.float64]


@dataclass(frozen=True)
class Hit:
    time: float
    voice: str
    velocity: float = 1.0
    pitch: float = 0.0


def render(hits: Iterable[Hit], duration: float) -> Samples:
    mix = np.zeros(round(duration * SAMPLE_RATE))
    for hit in hits:
        start = round(hit.time * SAMPLE_RATE)
        tone = _voice(hit.voice, hit.pitch)[: max(len(mix) - start, 0)]
        mix[start : start + len(tone)] += tone * hit.velocity
    return np.tanh(mix) / np.tanh(max(np.abs(mix).max(), 1.0)) * 0.9


def pattern(steps: str, voice: str, bar: int, bpm: float, offset: float = 0.0) -> list[Hit]:
    """steps は 1 文字 = 16 分音符。`X` は強く、`x` は弱く鳴らす。"""
    step = 15 / bpm
    return [
        Hit(offset + (bar * 16 + index) * step, voice, 1.0 if mark == "X" else 0.55)
        for index, mark in enumerate(steps)
        if mark in "Xx"
    ]


def demo_song() -> tuple[Samples, list[Hit]]:
    step = 15 / DEMO_BPM
    chords = [(57, 60, 64), (53, 57, 60), (48, 52, 55), (55, 59, 62)]
    hook = [(0, 0), (3, 1), (6, 2), (8, 1), (11, 2), (14, 0)]
    run = [(index, index % 3) for index in range(0, 16, 2)]

    hits: list[Hit] = []

    def drums(bar: int, kick: str = "", snare: str = "", hat: str = "") -> None:
        for steps, voice in ((kick, "kick"), (snare, "snare"), (hat, "hat")):
            hits.extend(pattern(steps, voice, bar, DEMO_BPM, DEMO_OFFSET))

    def tones(bar: int, voice: str, notes: Iterable[tuple[int, float]], velocity: float) -> None:
        for index, pitch in notes:
            time = DEMO_OFFSET + (bar * 16 + index) * step
            hits.append(Hit(time, voice, velocity, pitch))

    for bar in range(28):
        chord = chords[bar % 4]
        intro, build, breakdown = bar < 4, 4 <= bar < 8, 16 <= bar < 20
        lift = 12 if bar >= 20 else 0
        melody = run if intro or breakdown else hook
        tones(bar, "pluck", [(i, chord[n] + 12 + lift) for i, n in melody], 0.42)
        tones(
            bar,
            "pad",
            [(0, pitch) for pitch in chord],
            0.3 if breakdown or intro else 0.16,
        )
        if intro:
            drums(bar, hat="..x...x...x...x.")
        elif build:
            snare = "X.x.X.x.XxxxXxxx" if bar == 7 else "....X.......X..."
            drums(bar, "X...X...X...X...", snare, "..x...x...x...x.")
        elif not breakdown:
            fill = bar % 4 == 3
            snare = "....X.......XxXx" if fill else "....X.......X..."
            drums(bar, "X...X...X...X...", snare, "x.X.x.X.x.X.x.X.")
            tones(bar, "bass", [(i, chord[0] - 24) for i in (2, 6, 7, 10, 14)], 0.55)
        if bar in (8, 20):
            tones(bar, "crash", [(0, 0)], 0.5)

    hits.sort(key=lambda hit: hit.time)
    return render(hits, DEMO_OFFSET + 28 * 16 * step + 1.5), hits


@lru_cache(maxsize=256)
def _voice(name: str, pitch: float) -> Samples:
    frequency = 440 * 2 ** ((pitch - 69) / 12)
    match name:
        case "kick":
            t = _time(0.3)
            sweep = 48 * t + 130 / 34 * (1 - np.exp(-34 * t))
            return (
                np.sin(2 * np.pi * sweep) * np.exp(-11 * t) + _noise(0.3) * np.exp(-900 * t) * 0.5
            )
        case "snare":
            t = _time(0.22)
            body = np.sin(2 * np.pi * 195 * t) * np.exp(-32 * t) * 0.5
            return body + _filter(_noise(0.22), 1_200) * np.exp(-24 * t) * 0.7
        case "hat":
            return _filter(_noise(0.08), 7_000) * np.exp(-75 * _time(0.08)) * 0.6
        case "crash":
            return _filter(_noise(1.6), 4_000) * np.exp(-3.2 * _time(1.6)) * 0.6
        case "pluck":
            return _partials(frequency, 0.5, 14, decay=5, damping=1.6) * 0.6
        case "bass":
            return _partials(frequency, 0.28, 7, decay=9, damping=2.0) * 0.9
        case "pad":
            t = _time(1.7)
            tone = _partials(frequency, 1.7, 5, decay=0.8, damping=0.2)
            return tone * np.minimum(t / 0.12, 1) * np.minimum((1.7 - t) / 0.3, 1) * 0.4
        case _:
            raise ValueError(f"unknown voice: {name}")


def _time(duration: float) -> Samples:
    return np.arange(round(duration * SAMPLE_RATE)) / SAMPLE_RATE


def _noise(duration: float) -> Samples:
    return np.random.default_rng(0).uniform(-1, 1, round(duration * SAMPLE_RATE))


def _filter(samples: Samples, cutoff: float) -> Samples:
    return sosfilt(butter(4, cutoff, "highpass", fs=SAMPLE_RATE, output="sos"), samples)


def _partials(
    frequency: float, duration: float, count: int, *, decay: float, damping: float
) -> Samples:
    t = _time(duration)
    order = np.arange(1, count + 1)[:, None]
    envelope = np.exp(-(decay + damping * order) * t) / order
    return (np.sin(2 * np.pi * frequency * order * t) * envelope).sum(axis=0)
