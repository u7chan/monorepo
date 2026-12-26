from dataclasses import dataclass
from pathlib import Path

import numpy as np
import soundfile as sf
from numpy.typing import NDArray

from .errors import ChartgenError

MIN_DURATION = 4.0
MIN_SAMPLE_RATE = 8_000
SILENCE_PEAK = 1e-3


@dataclass(frozen=True)
class Audio:
    samples: NDArray[np.float32]
    sample_rate: int

    @property
    def duration(self) -> float:
        return len(self.samples) / self.sample_rate


def load_audio(path: Path) -> Audio:
    if not path.is_file():
        raise ChartgenError(f"音源が見つかりません: {path}")
    try:
        channels, sample_rate = sf.read(path, dtype="float32", always_2d=True)
    except sf.LibsndfileError as error:
        raise ChartgenError(
            f"音源を読み込めません: {path}（WAV / FLAC / OGG / MP3 に対応）"
        ) from error

    audio = Audio(channels.mean(axis=1), sample_rate)
    if sample_rate < MIN_SAMPLE_RATE:
        raise ChartgenError(f"サンプリング周波数が低すぎます: {sample_rate} Hz")
    if audio.duration < MIN_DURATION:
        raise ChartgenError(f"音源が短すぎます: {audio.duration:.1f} 秒（{MIN_DURATION:g} 秒以上）")
    if np.abs(audio.samples).max() < SILENCE_PEAK:
        raise ChartgenError("音源が無音です")
    return audio
