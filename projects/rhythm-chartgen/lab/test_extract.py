import numpy as np
from extract import KEYS, events, select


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
