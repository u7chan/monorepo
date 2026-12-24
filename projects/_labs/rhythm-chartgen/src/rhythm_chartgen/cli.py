import argparse
import json
import shutil
import sys
from collections.abc import Sequence
from pathlib import Path

import soundfile as sf
from pydantic import ValidationError

from .analyze import analyze
from .contract import Chart, Contract, MasterMap
from .errors import ChartgenError
from .generate import PRESETS, generate, peak_density
from .synth import SAMPLE_RATE, demo_song

BPM_LIMITS = (20.0, 400.0)
CONTRACTS: dict[str, type[Contract]] = {"master": MasterMap, "chart": Chart}


def main(argv: Sequence[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        args.run(args)
    except ChartgenError as error:
        print(f"エラー: {error}", file=sys.stderr)
        return 1
    except OSError as error:
        print(f"エラー: ファイルを扱えません: {error}", file=sys.stderr)
        return 1
    return 0


def _run_analyze(args: argparse.Namespace) -> None:
    master = _analyze(args)
    _write(args.output, master)
    print(f"{_describe_master(master)} → {args.output}")


def _run_generate(args: argparse.Namespace) -> None:
    chart = generate(
        _read_master(args.master),
        args.difficulty,
        seed=args.seed,
        density=args.density,
        lane_count=args.lanes,
    )
    _write(args.output, chart)
    print(f"{_describe_chart(chart)} → {args.output}")


def _run_build(args: argparse.Namespace) -> None:
    folder: Path = args.output
    audio = folder / f"audio{args.audio.suffix.lower()}"
    if any(other != audio for other in folder.glob("audio.*")):
        raise ChartgenError(f"別の形式の音源が入っています: {folder}")

    master = _analyze(args)
    charts = [generate(master, difficulty, seed=args.seed) for difficulty in PRESETS]
    folder.mkdir(parents=True, exist_ok=True)
    if not (audio.exists() and audio.samefile(args.audio)):
        shutil.copyfile(args.audio, audio)
    _write(folder / "master.json", master)
    print(_describe_master(master))
    for chart in charts:
        _write(folder / f"{chart.difficulty}.json", chart)
        print(_describe_chart(chart))
    print(f"→ {folder}")


def _run_demo(args: argparse.Namespace) -> None:
    samples, _ = demo_song()
    sf.write(args.output, samples, SAMPLE_RATE, format="WAV", subtype="PCM_16")
    print(f"デモ曲 {len(samples) / SAMPLE_RATE:.1f} 秒 → {args.output}")


def _run_schema(args: argparse.Namespace) -> None:
    schema = CONTRACTS[args.contract].model_json_schema(by_alias=True)
    print(json.dumps(schema, ensure_ascii=False, indent=2))


def _analyze(args: argparse.Namespace) -> MasterMap:
    return analyze(
        args.audio,
        bpm=args.bpm,
        offset_ms=args.offset,
        beats_per_bar=args.time_signature,
    )


def _read_master(path: Path) -> MasterMap:
    try:
        return MasterMap.model_validate_json(path.read_bytes())
    except FileNotFoundError as error:
        raise ChartgenError(f"ファイルが見つかりません: {path}") from error
    except ValidationError as error:
        first = error.errors()[0]
        place = ".".join(str(part) for part in first["loc"]) or "全体"
        raise ChartgenError(
            f"master.json の形式が違います: {path}（{place}: {first['msg']}）"
        ) from error


def _write(path: Path, contract: Contract) -> None:
    path.write_text(contract.to_json(), encoding="utf-8")


def _describe_master(master: MasterMap) -> str:
    bpm = f"BPM {master.timing.tempo_map[0].bpm:g}"
    jumps = len(master.timing.tempo_map) // 2
    if jumps:
        bpm += f"（途中で拍がずれる場所 {jumps} か所を補正）"
    return f"{bpm} / 小節頭 {master.audio.offset_ms:g} ms / 候補 {len(master.events)} 個"


def _describe_chart(chart: Chart) -> str:
    average = len(chart.notes) / (chart.audio.duration_ms / 1_000)
    return (
        f"{chart.difficulty.upper()} {len(chart.notes)} ノーツ"
        f"（平均 {average:.1f} / 最大 {peak_density(chart):.1f} ノーツ/秒）"
    )


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="chartgen", description="音源から 4 レーン音ゲーの譜面を半自動生成する"
    )
    commands = parser.add_subparsers(required=True, metavar="command")

    timing = argparse.ArgumentParser(add_help=False)
    timing.add_argument("audio", type=Path, help="音源（WAV / FLAC / OGG / MP3）")
    timing.add_argument("--bpm", type=_bpm, help="BPM を手動で指定する")
    timing.add_argument("--offset", type=float, metavar="MS", help="小節頭の時刻を手動で指定する")
    timing.add_argument(
        "--time-signature",
        type=_beats,
        default="4/4",
        metavar="N/4",
        help="拍子（既定: 4/4）",
    )
    seed = argparse.ArgumentParser(add_help=False)
    seed.add_argument("--seed", type=int, default=0, help="配置を変える乱数の種（既定: 0）")

    command = commands.add_parser(
        "analyze", parents=[timing], help="音源を解析して master.json を作る"
    )
    command.add_argument("-o", "--output", type=Path, required=True)
    command.set_defaults(run=_run_analyze)

    command = commands.add_parser("generate", parents=[seed], help="master.json から譜面を作る")
    command.add_argument("master", type=Path)
    command.add_argument("--difficulty", choices=tuple(PRESETS), required=True)
    command.add_argument(
        "--density", type=float, metavar="NPS", help="1 秒あたりの平均ノーツ数の上限"
    )
    command.add_argument("--lanes", type=int, default=4, help="レーン数（既定: 4）")
    command.add_argument("-o", "--output", type=Path, required=True)
    command.set_defaults(run=_run_generate)

    command = commands.add_parser(
        "build",
        parents=[timing, seed],
        help="解析と 3 難易度の生成をまとめて行い、フォルダに書き出す",
    )
    command.add_argument("-o", "--output", type=Path, required=True, metavar="DIR")
    command.set_defaults(run=_run_build)

    command = commands.add_parser("demo", help="試聴用のデモ曲（WAV）を合成する")
    command.add_argument("-o", "--output", type=Path, required=True)
    command.set_defaults(run=_run_demo)

    command = commands.add_parser("schema", help="JSON Schema を表示する")
    command.add_argument("contract", choices=tuple(CONTRACTS))
    command.set_defaults(run=_run_schema)
    return parser


def _bpm(text: str) -> float:
    low, high = BPM_LIMITS
    if not low <= (value := float(text)) <= high:
        raise argparse.ArgumentTypeError(f"{low:g}〜{high:g} で指定してください")
    return value


def _beats(text: str) -> int:
    beats, separator, unit = text.partition("/")
    if not separator or unit != "4" or not beats.isdecimal() or not 2 <= int(beats) <= 7:
        raise argparse.ArgumentTypeError("2/4〜7/4 の形で指定してください")
    return int(beats)


if __name__ == "__main__":
    sys.exit(main())
