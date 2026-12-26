from collections.abc import Callable
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
from numpy.typing import NDArray
from threadpoolctl import threadpool_limits

from rhythm_chartgen import MasterMap, analyze
from rhythm_chartgen.synth import SAMPLE_RATE, Hit, demo_song

type WriteWav = Callable[[NDArray], Path]

# 小さな行列計算でも全コア分のスレッドが待ち合い、並列に走らせたテストどうしが遅くなる
threadpool_limits(1)


@pytest.fixture
def write_wav(tmp_path: Path) -> WriteWav:
    def write(samples: NDArray) -> Path:
        path = tmp_path / "audio.wav"
        sf.write(path, samples, SAMPLE_RATE, subtype="PCM_16")
        return path

    return write


@pytest.fixture(scope="session")
def demo(tmp_path_factory: pytest.TempPathFactory) -> tuple[Path, list[Hit]]:
    samples, hits = demo_song()
    path = tmp_path_factory.mktemp("demo") / "demo.wav"
    sf.write(path, samples, SAMPLE_RATE, subtype="PCM_16")
    return path, hits


@pytest.fixture(scope="session")
def demo_master(demo: tuple[Path, list[Hit]]) -> MasterMap:
    return analyze(demo[0])


@pytest.fixture
def silence() -> NDArray:
    return np.zeros(SAMPLE_RATE * 8)
