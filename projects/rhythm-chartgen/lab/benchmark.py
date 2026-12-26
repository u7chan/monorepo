"""Compare pitch selection on isolated tones with known fundamentals."""

import numpy as np
from extract import RATE, model, predict, select


def tone(key):
    t = np.arange(RATE // 2) / RATE
    phase = 2 * np.pi * 440 * 2 ** ((key - 69) / 12) * t
    wave = np.sin(phase) + 0.25 * np.sin(2 * phase)
    return wave * np.minimum(1, 200 * t) * np.exp(-4 * t)


def main():
    session = model()
    keys = np.arange(60, 72)
    for label, bass, upper in [
        ("単音", 0, 0),
        ("低音付き", 0.4, 0),
        ("上下に伴奏", 0.4, 0.08),
    ]:
        audio = np.concatenate([0.25 * tone(k) + bass * tone(40) + upper * tone(79) for k in keys])
        times, notes, _ = predict(session, audio.astype(np.float32))
        valid = (times % 0.5 >= 0.05) & (times % 0.5 < 0.4)
        target = keys[(times[valid] * 2).astype(int)]
        print(label, [round(100 * float(np.mean(p[valid] == target)), 1) for p in select(notes)])


if __name__ == "__main__":
    main()
