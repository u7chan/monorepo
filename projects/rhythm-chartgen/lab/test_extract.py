import numpy as np
from extract import KEYS, beat_grid, events, offsets, select

from rhythm_chartgen.contract import TempoChange, Timing
from rhythm_chartgen.timeline import Timeline


def test_silence_is_not_a_low_note():
    for path in select(np.zeros((20, 88))):
        assert not path.any()


def test_strong_bass_and_brief_high_note_do_not_replace_the_tracked_pitch():
    notes = np.zeros((50, 88))
    notes[:, KEYS == 36] = 0.9
    notes[:, KEYS == 64] = 0.6
    notes[20:30, KEYS == 84] = 0.4
    highest, melody, strongest = select(notes)
    assert highest[25] == 84
    assert (melody == 64).all()
    assert (strongest == 36).all()


def test_bass_only_is_silent_for_right_hand():
    notes = np.zeros((10, 88))
    notes[:, KEYS == 47] = 1
    assert not select(notes)[1].any()


def test_repeated_pitch_splits_on_attack_and_ends_at_silence():
    path = np.repeat([60, 0, 62], [20, 5, 10])
    onset = np.zeros((35, 88))
    onset[10, 60 - 21] = 1
    assert events(path, np.arange(35) / 100, onset, 0.35) == [
        [0, 0.1, 60],
        [0.1, 0.2, 60],
        [0.25, 0.35, 62],
    ]


def test_offsets_follow_early_then_late_attacks():
    peaks = np.arange(1, 20, 0.5)
    notes = [[t - (0.02 if t < 10 else -0.01), t + 0.2, 60] for t in peaks]
    shifts = offsets(notes, peaks)
    assert shifts[0] == 20
    assert shifts[18] == 5
    assert shifts[-1] == -10


def test_sparse_or_distant_attacks_do_not_move_notes():
    notes = [[t, t + 0.2, 60] for t in range(10)]
    assert offsets(notes, np.arange(7) + 0.02) == [0] * 10
    assert offsets(notes, np.arange(10) + 0.1) == [0] * 10


def test_fine_grids_follow_offset_and_tempo_change():
    timing = Timing(
        ppq=480,
        time_signature=(3, 4),
        tempo_map=[TempoChange(tick=0, bpm=120), TempoChange(tick=480, bpm=150)],
    )
    timeline = Timeline(timing, 25)
    triplets = beat_grid(timeline, 480, 960, 6)
    rapid = beat_grid(timeline, 480, 960, 8)
    assert triplets[::6] == rapid[::8] == [0.025, 0.525, 0.925]
    assert triplets[1] == 0.1083
    assert rapid[1] == 0.0875
    assert triplets[7] == 0.5917
    assert rapid[9] == 0.575
