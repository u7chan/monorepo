# rhythm-chartgen

音源から 4 レーン音ゲーの譜面を半自動で作る実験です。Python のコアと CLI が譜面を JSON で書き出し、ブラウザの譜面シミュレーターで再生・試奏できます。

```text
音源 ──analyze──▶ master.json ──generate──▶ easy / normal / expert.json ──▶ simulator
                  拍と発音の候補              候補から選んだノーツ
```

どの難易度も `master.json` だけから作ります。解析の間違いを直したいときは、音源を解析し直さずに `master.json` を編集して作り直せます。

ブラウザのシミュレーター上からも音源（WAV / FLAC / OGG / MP3）のドラッグ＆ドロップやファイル選択で譜面を生成・再生成・削除できます。手元の CLI だけで作りたい場合もそのまま使えます。

4 鍵の配置を考えるときは[作譜スキル](skills/chart-mapping/SKILL.md)を参照してください。現在の CLI はこの資料を読み込みません。

## 使い方

[uv](https://docs.astral.sh/uv/) と [Bun](https://bun.com/) 1.5 以降を使います。

```sh
cd projects/_labs/rhythm-chartgen
uv run chartgen demo -o demo.wav              # 試聴用の曲を合成する（手持ちの音源があれば不要）
uv run chartgen build demo.wav -o songs/Demo  # 解析と 3 難易度の生成をまとめて行う

cd simulator
bun install
bun run start                                 # http://localhost:3000
```

`songs/` の下のフォルダ名が曲名になります。音源と譜面をコミットしないよう、`songs/` は Git の対象から外しています。

### CLI

| コマンド | 内容 |
| --- | --- |
| `chartgen build 音源 -o フォルダ` | 音源のコピー、`master.json`、3 難易度の譜面をまとめて書き出す |
| `chartgen analyze 音源 -o master.json` | 解析だけを行う |
| `chartgen generate master.json --difficulty expert -o expert.json` | 譜面を 1 つ作る |
| `chartgen schema master` / `chart` | JSON Schema を表示する |

- 対応する音源は WAV / FLAC / OGG / MP3 です。
- `--seed`: レーンの割り振りを変えます。同じ `master.json`・設定・seed からは、いつも同じ譜面ができます。
- `--density`（`generate`）: 1 秒あたりの平均ノーツ数の上限です。最大密度も同じ割合で変わります。
- `--lanes`（`generate`）: 2〜8 レーン。シミュレーターは 4 レーンだけに対応しています。
- `--time-signature`（`build` / `analyze`）: `3/4` など。拍子は推定せず、既定は `4/4` です。

テンポや小節線がずれたら、手で指定します。`--offset` には、どこか 1 つの小節頭の時刻を渡します。

```sh
uv run chartgen build song.mp3 -o songs/Song --bpm 200 --offset 1240
```

## JSON の形式

位置は tick（4 分音符 = `ppq` = 480）、時刻は音源の先頭からの ms です。両方の JSON が同じ `audio` と `timing` を持つので、譜面だけでも再生できます。`version` が違う JSON は受け付けません。`chartgen` は、知らない項目が入った JSON も拒みます。

```jsonc
// master.json
{
  "version": 1,
  "audio": { "durationMs": 46550.0, "offsetMs": 249.7 }, // offsetMs は tick 0 の時刻。負のこともある
  "timing": { "ppq": 480, "tempoMap": [{ "tick": 0, "bpm": 150.0 }], "timeSignature": [4, 4] },
  "events": [
    {
      "id": "e0001",
      "timeMs": 249.4, // 検出した時刻
      "tick": 0, // 拍の格子でいちばん近い位置
      "type": "unknown", // 楽器の種類は判別していない
      "strength": 1.0, // 前後数秒の中での発音の強さ
      "importance": 1.0, // 強さと拍の位置から求めた、譜面に採用する優先度
      "confidence": null, // 根拠のある値を出せないため、いまは常に null
      "bands": { "low": 0.02, "mid": 1.0, "high": 0.49 }
    }
  ],
  "analysis": { "engineVersion": "0.1.0", "librosaVersion": "1.1.0", "settings": { "bpm": null, "offsetMs": null } }
}
```

```jsonc
// easy.json / normal.json / expert.json（audio と timing は master.json と同じ）
{
  "version": 1,
  "difficulty": "easy",
  "laneCount": 4,
  "notes": [{ "tick": 0, "lane": 3, "type": "tap", "sourceEventIds": ["e0001"] }],
  "generation": {
    "engineVersion": "0.1.0",
    "settings": { "seed": 0, "density": 1.8, "peakDensity": 3.0, "minGapMs": 320, "jackGapMs": 640, "maxChord": 1 }
  }
}
```

`sourceEventIds` で、どの発音から作ったノーツかをたどれます。ノーツの時刻は、`offsetMs` に tick までの長さ（`tick 数 × 60000 ÷ (bpm × ppq)`、途中で BPM が変わるなら区間ごとに計算した和）を足して求めます。

| | EASY | NORMAL | EXPERT |
| --- | --- | --- | --- |
| 平均密度の上限（ノーツ/秒） | 1.8 | 3.6 | 7.0 |
| どの 2 秒間でも超えない密度 | 3.0 | 5.5 | 11.0 |
| ノーツの最短の間隔 | 320 ms | 160 ms | 70 ms |
| 同じレーンの最短の間隔 | 640 ms | 320 ms | 160 ms |
| 同時押し | なし | 2 つまで | 3 つまで |

NORMAL と EASY も `master.json` の候補から選び直しています。EXPERT を間引くと、EXPERT で密度の都合により落ちた主要な音を拾えないためです。

## 精度と限界

### 合成した音源

正解のわかる 16 小節の音源で測りました。`uv run python scripts/evaluate.py` で再計測できます。数字は 20ms 以内に見つかった発音の割合、「2倍」「½」は推定した BPM が正しい値の 2 倍・半分になったこと、✕ はどちらでもないことを表します。

| 音源 | 雑音 | BPM 60 | 75 | 90 | 110 | 128 | 150 | 174 | 200 | 230 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 四つ打ち | なし | 2倍 100% | 2倍 100% | 100% | 100% | 100% | 100% | 100% | ½ 100% | ½ 100% |
| 四つ打ち | あり | 2倍 100% | 2倍 100% | 100% | 100% | 100% | 100% | 100% | ½ 100% | ½ 100% |
| ブレイクビーツ | なし | 2倍 100% | 2倍 100% | 2倍 100% | 100% | 100% | 100% | 100% | 100% | ✕ 91% |
| ブレイクビーツ | あり | 2倍 100% | 2倍 100% | 2倍 100% | 100% | 100% | 100% | 100% | 100% | ✕ 91% |
| 16分ハネ | なし | 2倍 100% | 2倍 100% | 100% | 100% | 100% | 100% | 100% | ½ 96% | ½ 84% |
| 16分ハネ | あり | 2倍 100% | 2倍 100% | 100% | 100% | 100% | 100% | 100% | ½ 91% | ½ 82% |
| クリックのみ | なし | 2倍 100% | 2倍 100% | 100% | 100% | 100% | 100% | 100% | ½ 100% | ½ 100% |
| クリックのみ | あり | 2倍 98% | 2倍 100% | 95% | 97% | 100% | 98% | 98% | ½ 100% | ½ 98% |

- 発音時刻の誤差（中央値）: 最大 0.3 ms
- 1 倍で合ったときの、格子に乗せた位置の誤差（95%）: 最大 0.4 ms

2 倍や半分でも拍には乗りますが、小節の数え方と、拍の位置で決まる優先度が変わります。曲の BPM がわかっているなら `--bpm` で指定するのが確実です。

### 曲で試した結果

このリポジトリの openrouter-content-mcp で生成した、約 30 秒の 3 曲を使いました。正解データがないので検出率は測っていません。密度は「平均 / 最大」（ノーツ/秒）です。

| 曲 | 推定 BPM | 候補 | EASY | NORMAL | EXPERT |
| --- | --- | --- | --- | --- | --- |
| Neon Night Drive（ハウス） | 128 | 188 | 55（1.8 / 2.5） | 110（3.6 / 5.5） | 213（6.9 / 8.5） |
| Glass Tempest（ドラムンベース） | 172 | 267 | 55（1.8 / 3.0） | 110（3.6 / 5.5） | 205（6.7 / 10.5） |
| City Slap（ファンク） | 105 | 171 | 53（1.7 / 2.0） | 92（3.0 / 5.0） | 145（4.7 / 6.5） |

EXPERT のノーツと元の発音のずれは、中央値で 0.7〜1.7 ms、95% で 5.6〜18.1 ms でした。手元の PC での処理時間は、30 秒の曲で約 2 秒、5 分の曲で約 6 秒（最大メモリ 385 MB）でした。

うまくいかなかった点:

- **途中で拍が飛ぶ**: Glass Tempest は 17.5 秒付近で 1 拍だけ約 45 ms 短く、BPM 1 つで並べると後半が丸ごとずれます。飛んだ場所を見つけて、その 1 拍だけ `tempoMap` で縮めています。生演奏のように少しずつ揺れるテンポには追従できません。
- **格子に乗らない発音**: Glass Tempest と City Slap では、速いフィルやハネの深さの違いで候補の 12% が格子から 20 ms を超えて離れました。譜面に採用したのは合わせて 3 か所で、最大 37 ms ずれています。
- **小節頭が決めにくい**: コードの変化・低音・スネアの位置から推測するので、Neon Night Drive と City Slap では 1 位と 2 位の候補がほぼ同点でした。小節線が拍の単位でずれて見えたら `--offset` で直します。
- **候補が足りない**: City Slap の EXPERT は、上限 7.0 に対して平均 4.7 です。検出した発音にないノーツは足さないので、音の少ない曲では難しくなりません。

### そのほかの限界

- 35 ms より近い発音は 1 つにまとまります。
- 低音だけの発音は苦手です。デモ曲では 16 個のうち 2 個を見落とし、見つけた分も最大 23 ms ずれました。
- メロディとドラムを区別しません。「歌に合わせた譜面」のような指定はできません。
- ノーツは TAP だけです。拍子は `N/4` だけで、途中で変わる曲には対応していません。
- 4 秒より短い音源、無音の音源、発音が 8 個に満たない音源はエラーにします。

## シミュレーター

自動演奏で譜面を眺めるか、自動演奏を切って自分で叩けます。タイムラインをドラッグすると、止めたままその位置の音を聞きながら探せます。

| 操作 | 内容 |
| --- | --- |
| <kbd>D</kbd> <kbd>F</kbd> <kbd>J</kbd> <kbd>K</kbd>、画面のタッチ | 叩く |
| <kbd>A</kbd> | 自動演奏の切り替え |
| <kbd>Space</kbd> | 再生 / 停止 |
| <kbd>←</kbd> <kbd>→</kbd> | 1 拍ずつ移動（<kbd>Shift</kbd> で 4 拍） |
| 譜面の上でホイール | 前後に送る |
| <kbd>[</kbd> <kbd>]</kbd> | 繰り返す区間の始めと終わり（<kbd>Esc</kbd> で解除） |
| <kbd>↑</kbd> <kbd>↓</kbd> | ハイスピード（<kbd>Shift</kbd> で 0.1 ずつ） |
| <kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> | 難易度 |
| <kbd>Home</kbd> | 先頭へ |

- ハイスピードは 1.0〜20.0 で、譜面の左上のボタンでも変えられます。ノーツが現れてから判定ラインに届くまでの時間（8.0 で 500 ms）を決めるので、同じ値なら曲の BPM が違っても同じ速さで流れます。
- 判定は ±40 ms で PERFECT、±80 ms で GREAT、±120 ms で GOOD です。10 回以上叩くと、平均のずれを判定調整に反映できます。
- 「クラップ音」を入れると、ノーツの位置で音が鳴ります。音は拍手・クリック・ウッド・ハットから選べ、音量は曲と別に変えられます。
- 再生を始めると、選んだ拍数（既定は 4 拍）だけ譜面が先に流れてから音が出ます。途中から再生するときも同じです。
- 「検出した発音」を入れると、譜面に採用しなかった候補も並びます。解析の間違いを探すときに使います。
- 再生速度を変えると音程も変わります。
- 画面へのドラッグ＆ドロップや「曲を追加」ボタンから音源を取り込めます。曲ごとのスライダーアイコンから BPM・小節頭オフセット・拍子・Seed を変えて再生成、ゴミ箱アイコンから削除できます。
- 環境変数: `SONGS_DIR`（既定は `../songs`）、`CHARTGEN_BIN`（既定は `../.venv/bin/chartgen` または PATH 上の `chartgen`）、`PORT`（3000）、`HOST`（`localhost` からだけ開ける）。

描画は WebGL2 の 1 回の描画命令にまとめ、位置は音声の時計から求めます。GPU のない Chromium（1440×900）で 60 fps を保ち、1 フレームあたりの JavaScript の処理は 0.3 ms でした。動作を確かめたのは Chromium だけで、Safari・Firefox・スマートフォンの実機では試していません。

## デプロイ

`Dockerfile` の `final` ステージは、シミュレーターと `chartgen`（Python 本番環境）の両方を同梱しています。起動後にブラウザから音源をアップロードしたり、デモ曲を作成したりしてそのまま試せます。

```sh
docker build --target final -t rhythm-chartgen .
docker run --rm -p 3000:3000 -v "$PWD/songs:/app/songs" rhythm-chartgen
```

- `/app/songs` を永続ボリュームとしてマウントすると、GUI から取り込んだ曲や譜面がコンテナ再起動後も残ります（マウントなしでも一時的に動作します）。
- 手元で `chartgen build` した曲フォルダを `/app/songs` に直接置いた場合も、ページを再読み込みすれば反映されます。
- コンテナは uid 1000 で動きます。`/app/songs` にマウントするディレクトリは uid 1000 が読み書きできるようにしてください。
- ルートファイルシステムを読み取り専用（`--read-only` / `readOnlyRootFilesystem: true`）で起動する場合は、`/app/songs`（および一時領域 `/tmp`）を書き込み可能なボリュームとしてマウントするか、`SONGS_DIR` に書き込み可能なパスを指定してください。
- 認証はありません。開ける人は誰でも音源の取得・追加・削除ができるので、インターネットには公開しないでください。

## 開発

```sh
uv run ruff format --check . && uv run ruff check . && uv run ty check .
uv run pytest -n auto

cd simulator
bun run ci
SONGS_DIR=../songs bun test  # chartgen が書き出した JSON も読ませる
```

`docker build --target test .` で、CI と同じテストをまとめて実行できます。

### 次の段階への入口

- **Web API**: `rhythm_chartgen` の `analyze(path) -> MasterMap` と `generate(master, difficulty) -> Chart` を呼びます。どちらも状態を持たず、入力に問題があれば `ChartgenError` を投げます。CPU を数秒使うので、リクエストの処理とは別のプロセスに分けてください。
- **Agent Skill**: `build` → 譜面を確認 → `--bpm` / `--offset` の指定か `master.json` の編集 → `generate`、という流れを CLI だけで回せます。形式は `chartgen schema` で渡せます。
- **HOLD / SLIDE や音源分離**: `events[].type` と `notes[].type` に値を足し、`version` を上げます。
