import json
from pathlib import Path

import pytest

from rhythm_chartgen import Chart, MasterMap
from rhythm_chartgen.cli import main
from rhythm_chartgen.synth import Hit


def test_analyze_then_generate_each_difficulty(
    demo: tuple[Path, list[Hit]], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    master = tmp_path / "master.json"
    assert main(["analyze", str(demo[0]), "-o", str(master)]) == 0
    assert "BPM 150" in capsys.readouterr().out
    MasterMap.model_validate_json(master.read_bytes())

    for difficulty in ("expert", "normal", "easy"):
        output = tmp_path / f"{difficulty}.json"
        assert main(["generate", str(master), "--difficulty", difficulty, "-o", str(output)]) == 0
        assert Chart.model_validate_json(output.read_bytes()).difficulty == difficulty


def test_build_writes_a_folder_for_the_simulator(
    demo: tuple[Path, list[Hit]], tmp_path: Path
) -> None:
    folder = tmp_path / "songs" / "Demo"
    command = ["build", str(demo[0]), "-o", str(folder)]
    assert main(command) == 0
    assert main(command) == 0
    assert {path.name for path in folder.iterdir()} == {
        "audio.wav",
        "master.json",
        "easy.json",
        "normal.json",
        "expert.json",
    }
    assert (folder / "audio.wav").read_bytes() == demo[0].read_bytes()


def test_build_keeps_an_existing_song_with_another_format(
    demo: tuple[Path, list[Hit]], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    (tmp_path / "audio.mp3").write_bytes(b"another song")
    assert main(["build", str(demo[0]), "-o", str(tmp_path)]) == 1
    assert "別の形式の音源" in capsys.readouterr().err
    assert [path.name for path in tmp_path.iterdir()] == ["audio.mp3"]


def test_demo_song_can_be_analyzed(tmp_path: Path) -> None:
    song = tmp_path / "demo.wav"
    assert main(["demo", "-o", str(song)]) == 0
    assert main(["analyze", str(song), "-o", str(tmp_path / "master.json")]) == 0


@pytest.mark.parametrize("contract", ["master", "chart"])
def test_schema_prints_json_schema(contract: str, capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["schema", contract]) == 0
    schema = json.loads(capsys.readouterr().out)
    assert {"version", "audio", "timing"} <= set(schema["properties"])


def test_reports_problems_with_a_message_and_exit_code(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    missing, broken, output = (tmp_path / name for name in ("missing", "broken.json", "out.json"))
    broken.write_text("{}")

    for command, message in (
        (["analyze", str(missing)], "音源が見つかりません"),
        (["generate", str(missing), "--difficulty", "easy"], "ファイルが見つかりません"),
        (["generate", str(broken), "--difficulty", "easy"], "形式が違います"),
    ):
        assert main([*command, "-o", str(output)]) == 1
        assert message in capsys.readouterr().err
    assert not output.exists()


@pytest.mark.parametrize(
    "options",
    [
        ["-o", "master.json", "--bpm", "0"],
        ["-o", "master.json", "--bpm", "abc"],
        ["-o", "master.json", "--time-signature", "6/8"],
        [],
    ],
)
def test_rejects_invalid_arguments(options: list[str]) -> None:
    with pytest.raises(SystemExit) as error:
        main(["analyze", "song.wav", *options])
    assert error.value.code == 2
