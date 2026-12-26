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

[rhythm-chartgen](../../../rhythm-chartgen/README.md) で合成したデモ曲の 5〜8 小節を使います。半小節のリズムが 6 回繰り返し、最後の 1 小節に 100 ms 間隔の 3 打が 2 回あります。

```sh
cd projects/rhythm-chartgen
uv run chartgen demo -o demo.wav
uv run chartgen build demo.wav -o songs/Demo

cd ../_labs/rhythm-chartgen-agent
bun install
bun src/cli.ts phrase ../../rhythm-chartgen/songs/Demo --bars 5-8
bun src/cli.ts check ../../rhythm-chartgen/songs/Demo --plan experiments/demo-5-8.json
bun src/cli.ts export ../../rhythm-chartgen/songs/Demo --bars 5-8 -o out --plan experiments/demo-5-8.json

cd ../../rhythm-chartgen/simulator
bun install
SONGS_DIR=../../_labs/rhythm-chartgen-agent/out/songs bun run start
```

[demo-5-8.json](demo-5-8.json) は手動の計画の例です。反復をトリルでそろえ、25〜27 番だけ 100 ms 間隔の縦連を許しています。`maxNotes` を 2 にすると、27 番が `jack-length` の違反になり、M は書き出されません。

## 実際の曲で試す

1. シミュレーターで試したい場所を探し、小節番号を控える。
2. `phrase` で打鍵の間隔と番号を確かめる。
3. `suggest` の結果を `out/` の下に保存し、[作譜スキル](../../../rhythm-chartgen/skills/chart-mapping/SKILL.md)の観点で直す。
4. `check` で違反がなくなったら、`export` で A・B・M を書き出す。
5. 同じ条件で試奏し、アクセントとの一致、覚えやすさ、入りと抜け、片手の疲れを比べる。

```sh
mkdir -p out/plans
bun src/cli.ts suggest $SONG --bars 9-16 > out/plans/9-16.json
bun src/cli.ts check $SONG --plan out/plans/9-16.json
bun src/cli.ts export $SONG --bars 9-16 -o out --plan out/plans/9-16.json
```

曲の譜面、計画、記録、試奏のメモは `out/` に置き、コミットしないでください。

## モデルを使う比較

OpenCode Go のキーをこのプロジェクトの `.env` に `.env.example` と同じ名前で設定する。上のデモ曲を生成した後、`rhythm-chartgen-agent` で実行する。

```sh
bun src/cli.ts compare ../../rhythm-chartgen/songs/Demo --bars 5-8 -o out/comparison --effort none
```

- C〜E は `opencode-go/deepseek-v4.1-flash` を使う。各方式の上限は120秒、1回の出力は最大8,192トークン。C・D は1回、E は最大10回。自動リトライを無効にし、推論の強度は C〜E で統一する。
- `--effort` は `none`（推論無効、上の初回実験の条件）、`low`、`high`（既定）、`max` から選ぶ。大文字小文字を区別せず、`off` も `none` として扱う。強度を比較する場合は同じ区間で出力先を分ける。
- 楽曲から送るのは区間内の番号、相対 tick、間隔、拍子、打鍵数、元のレーン番号、強度、重要度、帯域、前後の同鍵間隔などの数値だけ。音源、曲名、パス、元イベント ID は送らない。
- D・E は既存の作譜スキル本体と配置・片手負荷の資料を読み込む。E のツールは `phrase`（区間取得）、`trial`（パターンまたは直接指定の試作と検査）、`submit`（最新の合格案の提出）。各方式で同じ検査を通し、縦連の例外は認めない。
- `records` の `runs` に方式別の設定（`effort` と `thinking` を含む）、スキルの SHA-256、所要時間、呼び出し回数、入出力トークン数、修正回数を記録する。入力はキャッシュ分を含む SDK の報告値。未報告の合計とサブスクの実費は `null`。推計は行わない。`attempts` の先頭と末尾で意図・違反を比較できる。
- `accepted` の候補を保存する。`invalid`（不成立）、`limit`（回数上限）、`output-limit`（出力トークン上限）、`timeout`、`unconfigured`（キー未設定）、`interrupted`（Ctrl+C）、`failed`（実行失敗）は記録だけ残す。1方式でも成立しなければ終了コードは1。再実行時は出力先か `--name` を変える。

保存済みの候補は再推論せずに開ける。以下は方式名を表示する場合の起動方法。匿名で評価するときは[試遊用コピー](#方式を伏せて試遊する)を使う。

```sh
cd ../../rhythm-chartgen/simulator
SONGS_DIR=../../_labs/rhythm-chartgen-agent/out/comparison/songs bun run start
```

- `failed` のときはエラー本文を保存せず、`failureCode` に `model-unavailable`（モデル未検出）、`auth`（401・403）、`provider`（その他の HTTP エラー）、`inference`（推論失敗）、`unexpected`（その他）を記録する。
- C・D は JSON 全体を囲む言語指定なし、または json 指定のコードフェンスも受け付ける。解析できない場合は `invalid-json` として記録する。

## 方式を伏せて試遊する

[方式 F の比較](roll.md)には `roll` の記録を使う。A〜E は保存済みの `compare` の記録を区間ごとに渡す。次の例で 9〜12 小節が未生成の場合だけ、前節の `compare` で `--bars 9-12` を指定して生成する。外部 API を使うのは生成時だけ。

```sh
trial=$(bun src/blind.ts "out/comparison/records/Demo 5-8.json" "out/comparison/records/Demo 9-12.json") || exit 1
cat "$trial/notes.md"
export TRIAL_DIR="$PWD/$trial"
cd ../../rhythm-chartgen/simulator
bun install
bun run trial
```

![同じ時刻の2譜面を横に並べて比較する合成デモ](trial.png)

### 比較画面の操作

- 一覧からペアを選び、Space で再生・停止する。初期難易度は EXPERT。対象の前後 1 小節を含めて繰り返す。音源は 1 本だけ再生し、速度、ハイスピード、シーク、難易度を左右で共有する。
- 「次の差へ」で位置・打数・配置のいずれかが違う打鍵の手前に移動して停止する。末尾の次は最初の差に戻る。EASY と NORMAL は元譜面を複製しているため「配置差なし」と表示する。
- A キーで左を手動に切り替える。右は自動演奏を続ける。成績とクラップ音は左の譜面に合わせる。「左右入替」は再生位置を保って成績をリセットする。もう一方を最初から試すときは「比較区間に戻る」を押す。
- 比較専用サーバーは `pairs.json` の番号と小節からペアを読み、同じ音源か確認する。`notes.md` と `key.json` は配信しない。旧形式の試遊フォルダは保存済みの記録から `blind.ts` で新しく作り直せる。番号は再抽選されるので、以前のメモと混ぜない。
- 通常版で 1 譜面ずつ開く場合は `SONGS_DIR="$TRIAL_DIR/songs" bun run start` を使う。

### 区間全体を見比べる

「譜面俯瞰」を押すと、左右の同じ拍を同じ高さに表示する。既定は下から上。設定の「俯瞰譜面の向き」か譜面左下のボタンで上下を切り替えられる。選択はブラウザに保存する。中央の ◆ は打数が同じで配置が違う位置、■ は両方に打鍵があり打数が違う位置。◀ と ▶ はその側にだけ打鍵がある位置。同時押しはまとめて 1 か所と数える。上は左右の手、下は D・F・J・K それぞれの打数。初期表示にはループの前後 1 小節も薄く表示する。「前後1小節」をオフにすると対象区間だけに絞れる。集計には対象区間だけを含める。

再生中は横線が現在位置を示す。譜面を押すとその位置に移動し、「演奏画面」で同じ位置から試遊に戻れる。起動 URL の末尾に `?overview=2-1` を付けると、その番号を含むペアを直接開ける。

![合成デモの9〜12小節の配置と鍵ごとの打数](overview.png)

### 試遊の記録

- 毎回新しい `out/trial-*` に、保存済みの候補を「組番号-候補番号」で複製する。原本のハッシュ、計画から復元した配置と検査結果、共通ファイルを確認する。記録と候補のフォルダ構成は変えない。
- `notes.md` の各行を上から試す。比較行の順と左右を無作為に決める。同じ方式でも行ごとに別の番号で複製し、5 方式がそろえば 1 組に 4 行・8 番号を用意する。欠けた候補を別の方式で代用しない。記録の `runs` で失敗数も数える。
- 難易度は 3 キーで EXPERT、A キーで自動演奏をオフにする。HS 8.0、等速、判定調整 0 ms、再生前の待ち 4 拍を基準にする。デモの既定範囲は 5〜8 小節で約 5.05〜14.65 秒、9〜12 小節で約 11.45〜21.05 秒。曲を替えるたびに開始位置と設定を確認する。必要なら `[` と `]` で始点と終点を設定する。
- D・F・J・K で各候補を同じ回数叩く。前後のつながりも含めて記入し、迷った組は順を逆にして再確認する。全組を記入してから `key.json` で方式と元の記録を確認する。
- 試遊用コピーの破棄は全ペアの記入後に行う。比較サーバーを止めて対象の試遊フォルダ内の `songs/` だけを削除する。評価と対応表は手元に残し、外部に送らない。

[合成デモの集計と判断](trial.md) は試遊後に参照する。
