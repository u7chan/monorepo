from itertools import pairwise
from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic.alias_generators import to_camel

CONTRACT_VERSION = 1
PPQ = 480

type Difficulty = Literal["easy", "normal", "expert"]
type Ratio = Annotated[float, Field(ge=0, le=1)]
type Tick = Annotated[int, Field(ge=0)]


class Contract(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        extra="forbid",
        frozen=True,
    )

    def to_json(self) -> str:
        return self.model_dump_json(by_alias=True, indent=2) + "\n"


class TempoChange(Contract):
    tick: Tick
    bpm: float = Field(gt=0)


class Timing(Contract):
    ppq: int = Field(gt=0)
    tempo_map: list[TempoChange] = Field(min_length=1)
    time_signature: tuple[
        Annotated[int, Field(gt=0)],
        Annotated[int, Field(gt=0)],
    ]

    @model_validator(mode="after")
    def check_tempo_map(self) -> Self:
        ticks = [change.tick for change in self.tempo_map]
        if ticks[0] != 0:
            raise ValueError("tempoMap は tick 0 から始めてください")
        if any(after <= before for before, after in pairwise(ticks)):
            raise ValueError("tempoMap は tick の昇順に並べてください")
        return self

    @property
    def ticks_per_bar(self) -> int:
        beats, unit = self.time_signature
        return self.ppq * 4 * beats // unit


class AudioInfo(Contract):
    duration_ms: float = Field(gt=0)
    offset_ms: float = Field(description="tick 0 の音源上の時刻。負なら音源の開始より前")


class Bands(Contract):
    low: Ratio
    mid: Ratio
    high: Ratio


class Event(Contract):
    id: str = Field(min_length=1)
    time_ms: float = Field(ge=0, description="検出した発音時刻。量子化の影響を受けない")
    tick: Tick = Field(description="拍グリッド上で最も近い位置")
    type: Literal["unknown"] = "unknown"
    strength: Ratio = Field(description="前後数秒の中で正規化した発音の強さ")
    importance: Ratio = Field(description="周囲と比べた強さと拍の位置から求めた優先度")
    confidence: Ratio | None = None
    bands: Bands = Field(description="帯域別の発音の強さ（実測値）")


class AnalysisSettings(Contract):
    bpm: float | None = Field(description="手動で指定した BPM。null は自動推定")
    offset_ms: float | None = Field(description="手動で指定した小節頭の時刻。null は自動推定")


class Analysis(Contract):
    engine_version: str
    librosa_version: str
    settings: AnalysisSettings


class MasterMap(Contract):
    version: Literal[1] = CONTRACT_VERSION
    audio: AudioInfo
    timing: Timing
    events: list[Event]
    analysis: Analysis

    @model_validator(mode="after")
    def check_events(self) -> Self:
        if len({event.id for event in self.events}) != len(self.events):
            raise ValueError("events の id が重複しています")
        times = [event.time_ms for event in self.events]
        if any(after < before for before, after in pairwise(times)):
            raise ValueError("events は timeMs の昇順に並べてください")
        return self


class Note(Contract):
    tick: Tick
    lane: int = Field(ge=0)
    type: Literal["tap"] = "tap"
    source_event_ids: list[str] = Field(min_length=1)


class GenerationSettings(Contract):
    seed: int
    density: float = Field(gt=0, description="1 秒あたりの平均ノーツ数の上限")
    peak_density: float = Field(gt=0, description="どの 2 秒間でも超えない 1 秒あたりのノーツ数")
    min_gap_ms: float = Field(gt=0, description="異なる時刻のノーツを空ける最短の間隔")
    jack_gap_ms: float = Field(gt=0, description="同じレーンを続けて使える最短の間隔")
    max_chord: int = Field(ge=1, description="同時押しの最大数")


class Generation(Contract):
    engine_version: str
    settings: GenerationSettings


class Chart(Contract):
    version: Literal[1] = CONTRACT_VERSION
    difficulty: Difficulty
    lane_count: int = Field(ge=1)
    audio: AudioInfo
    timing: Timing
    notes: list[Note]
    generation: Generation

    @model_validator(mode="after")
    def check_notes(self) -> Self:
        positions = [(note.tick, note.lane) for note in self.notes]
        if any(lane >= self.lane_count for _, lane in positions):
            raise ValueError("notes の lane が laneCount の範囲を超えています")
        if any(after <= before for before, after in pairwise(positions)):
            raise ValueError("notes は tick、lane の昇順に、重複なく並べてください")
        return self
