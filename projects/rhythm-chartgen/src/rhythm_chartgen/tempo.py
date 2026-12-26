from dataclasses import dataclass, replace

import librosa
import numpy as np
from numpy.typing import NDArray
from scipy.ndimage import gaussian_filter1d, maximum_filter1d

from .audio import Audio
from .contract import PPQ, TempoChange, Timing
from .onsets import Curve, Envelopes, Onset

BPM_RANGE = (70.0, 210.0)
TYPICAL_BPM = 120.0
WINDOW_SECONDS = 8.0
JUMP_COST = 6.0
ROUNDING_DRIFT_SECONDS = 0.006
CHROMA_HOP = 4_096


@dataclass(frozen=True)
class Section:
    """拍の間隔も位相も変わらない区間。"""

    start: float
    anchor: float
    """区間内のどれか 1 拍の時刻"""


@dataclass(frozen=True)
class BeatGrid:
    bpm: float
    sections: list[Section]

    @property
    def beat(self) -> float:
        return 60 / self.bpm


def estimate_bpm(envelopes: Envelopes) -> float:
    envelope = envelopes.combined
    centered = envelope - envelope.mean()
    window = min(round(WINDOW_SECONDS * envelopes.rate), len(envelope))
    taper = np.hanning(window)
    size = 2**17
    # 全体を 1 回で変換すると、途中で拍がずれる曲のテンポが両側に引っ張られる
    spectrum = sum(
        np.abs(np.fft.rfft(centered[start : start + window] * taper, size))
        for start in range(0, len(envelope) - window + 1, window // 2)
    )

    bpms = np.arange(*BPM_RANGE, 0.05)
    frequencies = np.arange(size // 2 + 1) * envelopes.rate / size
    score = sum(np.interp(bpms / 60 * harmonic, frequencies, spectrum) for harmonic in (1, 2, 4))
    preference = np.exp(-0.5 * np.log2(bpms / TYPICAL_BPM) ** 2)
    return float(bpms[np.argmax(score * preference)])


def track_beats(envelopes: Envelopes, bpm: float) -> BeatGrid:
    # 1 組の BPM とオフセットだけで表すと、編集や生成の継ぎ目で拍が飛ぶ曲の後半が丸ごとずれる
    beat = 60 / bpm
    phases = np.arange(max(round(beat * envelopes.rate), 1)) / envelopes.rate
    count = max(int(envelopes.bands.shape[1] / envelopes.rate / beat), 1)
    fit = _beat_fit(envelopes, beat, phases, count)

    total = fit[0].copy()
    origins = np.zeros(fit.shape, dtype=np.intp)
    stay = np.arange(len(phases))
    for index in range(1, count):
        best = int(np.argmax(total))
        jump = total[best] - JUMP_COST > total
        origins[index] = np.where(jump, best, stay)
        total = np.where(jump, total[best] - JUMP_COST, total) + fit[index]

    path = [int(np.argmax(total))]
    for index in range(count - 1, 0, -1):
        path.append(int(origins[index, path[-1]]))
    path.reverse()

    sections = [Section(0.0, float(phases[path[0]]))]
    for index in range(1, count):
        if path[index] != path[index - 1]:
            anchor = index * beat + float(phases[path[index]])
            sections.append(Section(anchor - beat / 8, anchor))
    return BeatGrid(bpm, sections)


def _beat_fit(envelopes: Envelopes, beat: float, phases: Curve, count: int) -> NDArray[np.floating]:
    accent = gaussian_filter1d(envelopes.combined + envelopes.bands[0] / 2, 1.5)
    # 曲全体の最大値で割ると、静かな区間の拍が無視される
    ceiling = maximum_filter1d(accent, round(2 * envelopes.rate))
    level = np.minimum(accent / np.maximum(ceiling, accent.max() * 0.15), 1)
    frames = np.arange(len(level)) / envelopes.rate
    beats = np.arange(count)[:, None] * beat + phases
    fit = sum(
        weight * np.interp(beats + beat * quarter / 4, frames, level, right=0)
        for quarter, weight in enumerate((1.0, 0.35, 0.6, 0.35))
    )
    return fit - fit.mean(axis=1, keepdims=True)


def refine_grid(grid: BeatGrid, onsets: list[Onset], *, keep_bpm: bool = False) -> BeatGrid:
    times = np.array([onset.time for onset in onsets])
    strengths = np.array([onset.strength for onset in onsets])
    starts = np.array([section.start for section in grid.sections])
    owner = np.maximum(np.searchsorted(starts, times, side="right") - 1, 0)

    def fit(half: float, anchors: Curve, tolerance: float, *, keep: bool) -> tuple[float, Curve]:
        # 16 分まで合わせると、ハネた曲では遅れた裏拍に全体が引っ張られる
        steps = np.round((times - anchors[owner]) / half)
        error = times - anchors[owner] - steps * half
        weight = strengths * np.exp(-((error / tolerance) ** 2)) + 1e-9
        if keep:
            total = np.bincount(owner, weight, len(anchors))
            return half, anchors + np.bincount(owner, weight * error, len(anchors)) / total
        matrix = np.column_stack([steps, owner[:, None] == np.arange(len(anchors))])
        root = np.sqrt(weight)
        solution = np.linalg.lstsq(matrix * root[:, None], times * root, rcond=None)[0]
        return float(solution[0]), solution[1:]

    half = grid.beat / 2
    anchors = np.array([section.anchor for section in grid.sections])
    for tolerance in (0.020, 0.015, 0.010, 0.008, 0.008):
        half, anchors = fit(half, anchors, tolerance, keep=keep_bpm)

    if not keep_bpm:
        rounded = 30 / round(30 / half)
        longest = np.diff(np.append(starts, times.max())).max()
        if abs(rounded / half - 1) * longest / 2 < ROUNDING_DRIFT_SECONDS:
            # 基準の拍は区間の端にあるので、間隔だけを差し替えると反対の端でずれが倍になる
            middle = np.append(starts, times.max())
            middle = (middle[:-1] + middle[1:]) / 2
            anchors += np.round((middle - anchors) / half) * (half - rounded)
            half, anchors = fit(rounded, anchors, 0.008, keep=True)

    sections = [
        replace(section, anchor=float(anchor))
        for section, anchor in zip(grid.sections, anchors, strict=True)
    ]
    return BeatGrid(30 / half, sections)


def find_downbeats(audio: Audio, envelopes: Envelopes, grid: BeatGrid, per_bar: int) -> list[float]:
    chroma = librosa.feature.chroma_cqt(
        y=audio.samples,
        sr=audio.sample_rate,
        hop_length=CHROMA_HOP,
        fmin=librosa.note_to_hz("C2"),
        n_octaves=5,
        tuning=0.0,
    )
    ends = [section.start for section in grid.sections[1:]] + [audio.duration]
    downbeats: list[float] = []
    for section, end in zip(grid.sections, ends, strict=True):
        skipped = np.floor((section.anchor - section.start) / grid.beat)
        beats = np.arange(section.anchor - skipped * grid.beat, end - grid.beat / 2, grid.beat)
        if len(beats) <= per_bar:
            downbeats.append(section.anchor)
            continue
        chords = np.stack(
            [
                _between(chroma, beat, grid.beat, audio.sample_rate / CHROMA_HOP).mean(axis=1)
                for beat in beats
            ]
        )
        score = _downbeat_score(envelopes, beats, chords, per_bar)
        if downbeats:
            # 区間ごとに独立に選ぶと、位置が少し飛んだだけの継ぎ目で小節の数え方まで変わる
            carried = round((downbeats[-1] - beats[0]) / grid.beat) % per_bar
            score[carried] += 0.25
        downbeats.append(float(beats[int(np.argmax(score))]))
    return downbeats


def _downbeat_score(
    envelopes: Envelopes, beats: Curve, chords: NDArray[np.floating], per_bar: int
) -> Curve:
    position = np.arange(len(beats)) % per_bar

    def average(values: Curve) -> Curve:
        return np.bincount(position, values) / np.bincount(position)

    rate = envelopes.rate
    chords = chords / (np.linalg.norm(chords, axis=1, keepdims=True) + 1e-9)
    change = average(np.append(0, 1 - (chords[1:] * chords[:-1]).sum(axis=1)))
    bass = average(
        np.array([_between(envelopes.bands[0], beat - 0.02, 0.05, rate).max() for beat in beats])
    )
    score = change / max(change.mean(), 0.03) * 0.75 + bass
    if per_bar == 4:
        # コードと低音だけに頼ると、同じコードが続く四つ打ちで決め手がなくなる
        snare = average(np.array([_between(envelopes.treble, b, 0.1, rate).mean() for b in beats]))
        backbeat = (np.roll(snare, -1) + np.roll(snare, -3) - snare - np.roll(snare, -2)) / 2
        score += np.clip(backbeat / 12, -0.5, 0.5)
    return score


def lay_out_bars(
    grid: BeatGrid, downbeats: list[float], first_onset: float, per_bar: int
) -> tuple[Timing, float]:
    """すべての発音が tick 0 以降に入る小節割りと、tick 0 の時刻を返す。"""
    beat = grid.beat
    bar = beat * per_bar
    origin = downbeats[0] - max(np.ceil((downbeats[0] - first_onset) / bar - 1 / 64), 0) * bar

    changes = [TempoChange(tick=0, bpm=_round(grid.bpm))]
    time, count = origin, 0
    for section, downbeat in zip(grid.sections[1:], downbeats[1:], strict=True):
        whole = int((section.anchor - time) / beat - 0.25)
        time, count = time + whole * beat, count + whole
        # 継ぎ目を 1 拍と決めつけると、後ろの区間の小節線が小節頭に乗らない
        target = round((section.anchor - downbeat) / beat)
        inserted = (target - count) % per_bar or per_bar
        gap = section.anchor - time
        changes.append(TempoChange(tick=count * PPQ, bpm=_round(60 * inserted / gap)))
        time, count = section.anchor, count + inserted
        changes.append(TempoChange(tick=count * PPQ, bpm=_round(grid.bpm)))

    return Timing(ppq=PPQ, tempo_map=changes, time_signature=(per_bar, 4)), float(origin)


def _between(
    frames: NDArray[np.floating], start: float, length: float, rate: float
) -> NDArray[np.floating]:
    first = min(max(round(start * rate), 0), frames.shape[-1] - 1)
    return frames[..., first : max(round((start + length) * rate), first + 1)]


def _round(bpm: float) -> float:
    return round(bpm, 4)
