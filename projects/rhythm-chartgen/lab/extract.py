"""Extract melody candidates for one simulator song or the offline listening lab."""

import hashlib
import importlib
import json
import shutil
import sys
import urllib.request
from pathlib import Path

import librosa
import numpy as np
from scipy.ndimage import maximum_filter1d, median_filter
from scipy.signal import find_peaks

from rhythm_chartgen.analyze import analyze
from rhythm_chartgen.contract import MasterMap
from rhythm_chartgen.timeline import Timeline

LAB = Path(__file__).resolve().parent
OUTPUT = LAB / "dist"
MODEL = "https://raw.githubusercontent.com/spotify/basic-pitch/fa5997af0a8210982619003269994a1be25eddf3/basic_pitch/saved_models/icassp_2022/nmp.onnx"
DIGEST = "2c3c1d144bfa61ad236e92e169c13535c880469a12a047d4e73451f2c059a0ec"
RATE = 22050
WINDOW = 43844
MARGIN = 15
HOP = 256
STEP = WINDOW - 2 * MARGIN * HOP
KEYS = np.arange(21, 109)


def model():
    ort = importlib.import_module("onnxruntime")

    path = LAB / "nmp.onnx"
    data = path.read_bytes() if path.exists() else urllib.request.urlopen(MODEL, timeout=30).read()
    if hashlib.sha256(data).hexdigest() != DIGEST:
        raise ValueError("Basic Pitch モデルのハッシュが一致しません")
    if not path.exists():
        path.write_bytes(data)
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    return ort.InferenceSession(data, options, providers=["CPUExecutionProvider"])


def predict(session, samples):
    padded = np.pad(samples, (MARGIN * HOP, WINDOW))
    windows = []
    times = []
    for start in range(0, len(samples), STEP):
        block = padded[start : start + WINDOW]
        note, onset = session.run(
            ["StatefulPartitionedCall:1", "StatefulPartitionedCall:2"],
            {"serving_default_input_2:0": block[None, :, None]},
        )
        frames = np.stack([note[0], onset[0]])[:, MARGIN:-MARGIN, :]
        windows.append(frames)
        # 142 hops exceed STEP by 188 samples. A flat hop clock drifts across windows.
        times.extend(start + np.arange(frames.shape[1]) * HOP)
    valid = np.array(times) < len(samples)
    return np.array(times)[valid] / RATE, *np.concatenate(windows, axis=1)[:, valid]


def trace(scores):
    distance = np.abs(KEYS[:, None] - KEYS)
    cost = np.minimum(distance * 0.12, 1.8) + (distance > 0) * 0.65
    path = np.zeros(len(scores), dtype=int)
    active = scores.max(axis=1) > 0
    edges = np.flatnonzero(np.diff(active.astype(int), prepend=0, append=0))
    for start, end in edges.reshape(-1, 2):
        previous = np.zeros(len(KEYS))
        history = []
        for frame in scores[start:end]:
            transitions = previous[:, None] - cost
            history.append(transitions.argmax(axis=0))
            weight = frame + np.clip((KEYS - 48) / 90, 0, 0.4)
            previous = np.where(frame > 0, transitions.max(axis=0) + weight, -np.inf)
        key = previous.argmax()
        for index in range(end - 1, start - 1, -1):
            path[index] = KEYS[key]
            key = history[index - start][key]
    return path


def select(notes):
    smooth = median_filter(notes, size=(5, 1))
    scores = np.where(smooth >= 0.3, smooth, 0)
    highest = np.where(scores > 0, KEYS, 0).max(axis=1)
    strongest = np.where(highest, KEYS[scores.argmax(axis=1)], 0)
    right_hand = np.where(KEYS >= 48, scores, 0)
    return [highest, trace(right_hand), strongest]


def events(path, times, onset, duration):
    peaks = (onset >= 0.5) & (onset == maximum_filter1d(onset, 7, axis=0))
    result = []
    start = 0
    for i in range(1, len(path) + 1):
        key = path[start]
        end = times[i] if i < len(path) else duration
        if (
            i < len(path)
            and path[i] == key
            and (not key or not peaks[i, key - 21] or end - times[start] < 0.065)
        ):
            continue
        if key and end - times[start] >= 0.045:
            result.append([round(float(times[start]), 4), round(float(end), 4), int(key)])
        start = i
    return result


def attacks(samples):
    hop = 44
    spectrum = np.abs(librosa.stft(samples, n_fft=512, hop_length=hop))
    flux = np.maximum(0, np.diff(spectrum, axis=1)).sum(axis=0)
    width = round(10 * RATE / hop)
    result = []
    for start in range(0, len(flux), width):
        part = flux[start : start + width]
        peaks, _ = find_peaks(part, distance=35, prominence=np.percentile(part, 90))
        result.extend((start + peaks + 0.5) * hop / RATE)
    return np.array(result)


def offsets(notes, peaks):
    if not len(peaks):
        return [0] * len(notes)
    matches = {}
    for start, *_ in notes:
        i = int(np.argmin(np.abs(peaks - start)))
        delta = peaks[i] - start
        if abs(delta) <= 0.05 and abs(delta) < abs(matches.get(i, 1)):
            matches[i] = delta
    if len(matches) < 8:
        return [0] * len(notes)
    times = peaks[list(matches)]
    shifts = np.array(list(matches.values())) * 1000
    anchors = []
    for center in np.arange(5, notes[-1][0] + 5, 10):
        local = shifts[np.abs(times - center) < 5]
        if len(local) >= 8:
            anchors.append((center, np.median(local)))
    if not anchors:
        return [round(float(np.median(shifts)))] * len(notes)
    centers, medians = zip(*anchors, strict=True)
    return np.rint(np.interp([n[0] for n in notes], centers, medians)).astype(int).tolist()


def beat_grid(timeline, ppq, end_tick, divisions):
    return [
        round(timeline.to_ms(i * ppq / divisions) / 1000, 4)
        for i in range(end_tick * divisions // ppq + 1)
    ]


def extract(session, audio, master):
    samples, _ = librosa.load(audio, sr=RATE)
    times, notes, onset = predict(session, samples)
    paths = [events(p, times, onset, len(samples) / RATE) for p in select(notes)]
    timeline = Timeline.of(master)
    end_tick = int(timeline.to_tick(master.audio.duration_ms))
    ppq = master.timing.ppq

    peaks = attacks(samples)
    return {
        "bpm": master.timing.tempo_map[0].bpm,
        "paths": paths,
        "barSteps": master.timing.ticks_per_bar * 4 // ppq,
        "grid": beat_grid(timeline, ppq, end_tick, 4),
        "fineGrids": {str(n * 4): beat_grid(timeline, ppq, end_tick, n) for n in (6, 8)},
        "offsets": [offsets(path, peaks) for path in paths],
    }


def main():
    session = model()
    if len(sys.argv) == 2:
        audio = Path(sys.argv[1])
        master = MasterMap.model_validate_json(audio.with_name("master.json").read_bytes())
        print(json.dumps(extract(session, audio, master)))
        return
    OUTPUT.mkdir(exist_ok=True)
    tracks = []
    for audio in sorted((LAB.parent / "fixtures/audio").glob("*.mp3")):
        result = extract(session, audio, analyze(audio))
        print(audio.stem, [len(p) for p in result["paths"]], flush=True)
        tracks.append({"name": audio.stem, **result})
        shutil.copyfile(audio, OUTPUT / audio.name)
    (OUTPUT / "tracks.json").write_text(json.dumps(tracks))
    for file in ("index.html", "lab.js", "manual.js", "style.css"):
        shutil.copyfile(LAB / file, OUTPUT / file)


if __name__ == "__main__":
    main()
