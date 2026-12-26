from dataclasses import dataclass

import librosa
import numpy as np
from numpy.lib.stride_tricks import sliding_window_view
from numpy.typing import NDArray
from scipy.ndimage import (
    gaussian_filter1d,
    maximum_filter1d,
    median_filter,
    percentile_filter,
)
from scipy.signal import find_peaks

from .audio import Audio

ENVELOPE_RATE = 200
CHUNK_FRAMES = 1_024
MIN_STRENGTH = 0.08
MIN_INTERVAL = 0.035
COMPRESSION = 100

type Curve = NDArray[np.floating]


@dataclass(frozen=True)
class _Band:
    low: float
    high: float
    window: float
    lag: int
    mels: int


# 低音を短い窓で見ると、持続音の波形の 1 周期ごとに発音したように見えてしまう
_BANDS = (
    _Band(30, 200, window=0.093, lag=8, mels=6),
    _Band(200, 2_500, window=0.023, lag=5, mels=20),
    _Band(2_500, 16_000, window=0.023, lag=5, mels=16),
)


@dataclass(frozen=True)
class Envelopes:
    rate: float
    """1 秒あたりの標本数"""
    bands: NDArray[np.floating]
    """低音・中音・高音の順に並べた、発音の強さ"""
    treble: Curve
    """高い音の音量（dB）"""

    @property
    def combined(self) -> Curve:
        return (self.bands.max(axis=0) + self.bands.mean(axis=0)) / 2


@dataclass(frozen=True)
class Onset:
    time: float
    strength: float
    bands: tuple[float, float, float]


def onset_envelopes(audio: Audio) -> Envelopes:
    hop = round(audio.sample_rate / ENVELOPE_RATE)
    rate = audio.sample_rate / hop
    energies = [_mel_energy(audio, band, hop) for band in _BANDS]
    bands = [
        _normalize(_rise(energy, band.lag), rate)
        for energy, band in zip(energies, _BANDS, strict=True)
    ]
    highest = energies[-1][_BANDS[-1].mels // 2 :]
    return Envelopes(rate, np.stack(bands), 10 * np.log10(highest.sum(axis=0) + 1e-9))


def detect_onsets(audio: Audio, envelopes: Envelopes) -> list[Onset]:
    combined = envelopes.combined
    peaks, _ = find_peaks(
        combined,
        height=MIN_STRENGTH,
        prominence=MIN_STRENGTH / 2,
        distance=round(MIN_INTERVAL * envelopes.rate),
    )
    emphasized = np.diff(audio.samples, prepend=audio.samples[:1])
    onsets = []
    for peak in peaks:
        low, mid, high = np.minimum(envelopes.bands[:, peak], 1).tolist()
        onsets.append(
            Onset(
                time=_attack_time(emphasized, audio.sample_rate, peak / envelopes.rate),
                strength=min(float(combined[peak]), 1.0),
                bands=(low, mid, high),
            )
        )
    return sorted(onsets, key=lambda onset: onset.time)


def _mel_energy(audio: Audio, band: _Band, hop: int) -> NDArray[np.floating]:
    size = 2 ** round(np.log2(audio.sample_rate * band.window))
    mel = librosa.filters.mel(
        sr=audio.sample_rate,
        n_fft=size,
        n_mels=band.mels,
        fmin=band.low,
        fmax=min(band.high, audio.sample_rate / 2),
    )
    window = np.hanning(size).astype(np.float32)
    frames = sliding_window_view(np.pad(audio.samples, size // 2), size)[::hop]
    # librosa.stft で曲全体を一度に変換すると、5 分の曲で 1GB を超える
    return np.concatenate(
        [
            mel @ (np.abs(np.fft.rfft(frames[start : start + CHUNK_FRAMES] * window)) ** 2).T
            for start in range(0, len(frames), CHUNK_FRAMES)
        ],
        axis=1,
    )


def _rise(energy: NDArray[np.floating], lag: int) -> Curve:
    scaled = energy / max(float(np.percentile(energy.max(axis=0), 99.5)), 1e-12)
    loudness = np.log1p(COMPRESSION * scaled) / np.log1p(COMPRESSION)
    # 直前の同じ高さだけと比べると、ビブラートや音程の揺れまで発音に見えてしまう
    reference = maximum_filter1d(loudness, 3, axis=0)
    rise = np.maximum(loudness[:, lag:] - reference[:, :-lag], 0).mean(axis=0)
    return np.pad(rise, (lag // 2, lag - lag // 2))


def _normalize(rise: Curve, rate: float) -> Curve:
    peaks, _ = find_peaks(rise, height=max(float(rise.max()) * 0.1, 1e-3))
    if len(peaks) == 0:
        return np.zeros_like(rise)
    overall = float(np.percentile(rise[peaks], 90))
    # 引かずに割ると、雑音しかない帯域まで発音のある帯域と同じ大きさになる
    cleaned = np.maximum(rise - median_filter(rise, size=round(rate)) * 3, 0)
    # 曲全体の強さだけで割ると、低音や弦が鳴り続ける区間の打音が弱く見える
    peaks_nearby = maximum_filter1d(cleaned, round(rate / 2))
    nearby = gaussian_filter1d(percentile_filter(peaks_nearby, 60, size=round(rate * 6)), rate / 2)
    return np.minimum(cleaned / np.maximum(nearby, overall / 2), 1.5)


def _attack_time(samples: Curve, sample_rate: int, near: float) -> float:
    step = max(round(sample_rate / 1_000), 1)
    reach = 4
    start = max(round((near - 0.02) * sample_rate), 0)
    count = (min(round((near + 0.025) * sample_rate), len(samples)) - start) // step
    if count < reach * 2 + 1:
        return near
    blocks = samples[start : start + count * step].reshape(count, step)
    level = np.concatenate([[0.0], np.cumsum(np.sqrt((blocks**2).mean(axis=1)))])
    centers = np.arange(reach, count - reach + 1)
    rise = level[centers + reach] - 2 * level[centers] + level[centers - reach]
    return (start + int(centers[np.argmax(rise)]) * step) / sample_rate
