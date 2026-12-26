"""合成音源で推定誤差を測り、README に載せる表を出力する。"""

from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
from itertools import batched, product
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import soundfile as sf
from threadpoolctl import threadpool_limits

from rhythm_chartgen import MasterMap, analyze
from rhythm_chartgen.synth import SAMPLE_RATE, Hit, pattern, render
from rhythm_chartgen.timeline import Timeline

OFFSET = 0.237
BARS = 16
SWING = 1 / 3
BPMS = (60, 75, 90, 110, 128, 150, 174, 200, 230)
NOISES = (0.0, 0.02)
STYLES = {
    "四つ打ち": {
        "kick": "X...X...X...X...",
        "snare": "....X.......X...",
        "hat": "..x...x...x...x.",
    },
    "ブレイクビーツ": {
        "kick": "X.....X...X.....",
        "snare": "....X..x.x..X..x",
        "hat": "x.x.x.x.x.x.x.x.",
    },
    "16分ハネ": {
        "kick": "X......X..X.....",
        "snare": "....X.......X...",
        "hat": "xxxxxxxxxxxxxxxx",
    },
    "クリックのみ": {"hat": "X...x...x...x..."},
}


def performance(style: str, bpm: float, noise: float) -> tuple[np.ndarray, list[Hit]]:
    swing = SWING * 15 / bpm if style == "16分ハネ" else 0.0
    hits = []
    for bar in range(BARS):
        for voice, steps in STYLES[style].items():
            for hit in pattern(steps, voice, bar, bpm, OFFSET):
                step = round((hit.time - OFFSET) * bpm / 15)
                hits.append(Hit(hit.time + swing * (step % 2), hit.voice, hit.velocity))
    samples = render(hits, OFFSET + BARS * 240 / bpm + 0.5)
    hiss = np.random.default_rng(1).normal(0, noise, len(samples))
    return samples + hiss, hits


@dataclass(frozen=True)
class Result:
    tempo: float
    """正しい BPM に対する、推定した BPM の倍率"""
    recall: float
    onset_error: float
    grid_error: float


def measure(master: MasterMap, hits: list[Hit], bpm: float) -> Result:
    truth = np.unique([round(hit.time * 1_000, 3) for hit in hits])
    found = np.array([event.time_ms for event in master.events])
    nearest = np.abs(found[:, None] - truth).min(axis=0)
    timeline = Timeline.of(master)
    placed = np.array([timeline.to_ms(event.tick) for event in master.events])
    return Result(
        tempo=master.timing.tempo_map[0].bpm / bpm,
        recall=float((nearest < 20).mean()),
        onset_error=float(np.median(nearest[nearest < 20])),
        grid_error=float(np.percentile(np.abs(placed[:, None] - truth).min(axis=0), 95)),
    )


def evaluate(case: tuple[str, float, float]) -> Result:
    style, noise, bpm = case
    samples, hits = performance(style, bpm, noise)
    with TemporaryDirectory() as folder:
        path = Path(folder) / "audio.wav"
        sf.write(path, np.clip(samples, -1, 1), SAMPLE_RATE)
        return measure(analyze(path), hits, bpm)


def tempo_label(tempo: float) -> str:
    for factor, label in ((1, ""), (2, "2倍 "), (0.5, "½ ")):
        if abs(tempo / factor - 1) < 0.005:
            return label
    return "✕ "


def use_one_thread() -> None:
    threadpool_limits(1)


def main() -> None:
    # 行列計算のスレッドをケースごとに立てると、互いに待ち合って直列より遅くなる
    with ProcessPoolExecutor(8, initializer=use_one_thread) as pool:
        results = list(pool.map(evaluate, product(STYLES, NOISES, BPMS)))

    print("| 音源 | 雑音 | BPM", " | ".join(map(str, BPMS)), "|")
    print("| --- | --- |", " | ".join("---" for _ in BPMS), "|")
    for (style, noise), row in zip(
        product(STYLES, NOISES), batched(results, len(BPMS), strict=True), strict=True
    ):
        cells = [f"{tempo_label(result.tempo)}{result.recall:.0%}" for result in row]
        print(f"| {style} | {'あり' if noise else 'なし'} |", " | ".join(cells), "|")

    correct = [result for result in results if not tempo_label(result.tempo)]
    print()
    print(f"- 発音時刻の誤差（中央値）: 最大 {max(r.onset_error for r in results):.1f} ms")
    print(
        f"- 1 倍で合ったときの、格子に乗せた位置の誤差（95%）:"
        f" 最大 {max(r.grid_error for r in correct):.1f} ms"
    )


if __name__ == "__main__":
    main()
