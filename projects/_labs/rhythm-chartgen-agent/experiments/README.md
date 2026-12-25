# 比較の手順

## そろえる条件

| 項目 | 条件 |
| --- | --- |
| 譜面 | 4 鍵の EXPERT。A・B・M で同じ `master.json` と `expert.json` を使う |
| 区間 | 4〜8 小節。反復するリズムと細かい連打の両方を含む場所を選ぶ |
| 固定するもの | 打鍵の位置と数、元イベントへの参照、区間外の配置 |
| 同じ鍵の間隔 | 譜面の `jackGapMs`。B は例外を使わず、M は計画に書いた範囲だけ |
| 試奏 | ハイスピード、再生速度、判定調整、繰り返す範囲を方式の間で変えない |

入力の SHA-256、B の条件、計画、検査結果は `out/records/` に残ります。

## デモ曲で再現する

[rhythm-chartgen](../../rhythm-chartgen/README.md) で合成したデモ曲の 5〜8 小節を使います。半小節のリズムが 6 回繰り返し、最後の 1 小節に 100 ms 間隔の 3 打が 2 回あります。

```sh
cd projects/_labs/rhythm-chartgen
uv run chartgen demo -o demo.wav
uv run chartgen build demo.wav -o songs/Demo

cd ../rhythm-chartgen-agent
bun install
bun src/cli.ts phrase ../rhythm-chartgen/songs/Demo --bars 5-8
bun src/cli.ts check ../rhythm-chartgen/songs/Demo --plan experiments/demo-5-8.json
bun src/cli.ts export ../rhythm-chartgen/songs/Demo --bars 5-8 -o out --plan experiments/demo-5-8.json

cd ../rhythm-chartgen/simulator
bun install
SONGS_DIR=../../rhythm-chartgen-agent/out/songs bun run start
```

[demo-5-8.json](demo-5-8.json) は手動の計画の例です。反復をトリルでそろえ、25〜27 番だけ 100 ms 間隔の縦連を許しています。`maxNotes` を 2 にすると、27 番が `jack-length` の違反になり、M は書き出されません。

## 実際の曲で試す

1. シミュレーターで試したい場所を探し、小節番号を控える。
2. `phrase` で打鍵の間隔と番号を確かめる。
3. `suggest` の結果を `out/` の下に保存し、[作譜スキル](../../rhythm-chartgen/skills/chart-mapping/SKILL.md)の観点で直す。
4. `check` で違反がなくなったら、`export` で A・B・M を書き出す。
5. 同じ条件で試奏し、アクセントとの一致、覚えやすさ、入りと抜け、片手の疲れを比べる。

```sh
mkdir -p out/plans
bun src/cli.ts suggest $SONG --bars 9-16 > out/plans/9-16.json
bun src/cli.ts check $SONG --plan out/plans/9-16.json
bun src/cli.ts export $SONG --bars 9-16 -o out --plan out/plans/9-16.json
```

曲の譜面、計画、記録、試奏のメモは `out/` に置き、コミットしないでください。
