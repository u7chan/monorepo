# rhythm-chartgen-agent

[rhythm-chartgen](../../rhythm-chartgen/README.md) が作った 4 鍵 EXPERT 譜面の 4〜8 小節を選び、配置や音の拾い方を比べる実験です。元の譜面と並べて、既存のシミュレーターで試奏できます。外部 API を使うのは `compare` と `balance`です。

| 方式 | 配置の決め方 |
| --- | --- |
| A | 元の譜面そのまま |
| B | 打鍵間隔と反復から、規則でパターンを選ぶ |
| C | モデルが各打鍵のキーを単発で指定する |
| D | C と同じ入力に既存の作譜スキルと参考資料を加える |
| E | D と同じ知識を使い、Pi SDK の専用ツールで試作・検査・再提出する |
| F | [ロールの追加実験](experiments/roll.md)。指定した16分8打だけ発音候補を拾い直し、両手または片手の固定2鍵に割り当てる |
| R | 同じリズムの偶数回目だけ初出の配置を左右反転する |
| G | [反復の比較](experiments/balance.md)。方式 B の維持・初出の反復・左右反転から LLM が選ぶ |
| M | 計画の JSON で、人がパターンやキーを指定する |

LLM を使う方式 C〜E は [#3087](https://github.com/u7chan/monorepo/issues/3087)、比較の全体像は [#3084](https://github.com/u7chan/monorepo/issues/3084) を参照してください。

保存済みの A〜E を[方式を伏せて試遊する手順](experiments/README.md#方式を伏せて試遊する)では、外部 API を使わずに比較用コピーと記入シートを作れます。

## 使い方

[Bun](https://bun.com/) 1.5 以降を使います。入力は `chartgen build` が書き出した曲フォルダ（`audio.*`、`master.json`、`expert.json`）です。

```sh
cd projects/_labs/rhythm-chartgen-agent
bun install

SONG=../../rhythm-chartgen/songs/Demo
bun src/cli.ts phrase $SONG --bars 5-8            # 区間の打鍵を番号付きで見る
bun src/cli.ts export $SONG --bars 5-8 -o out     # A と B を書き出す

cd ../../rhythm-chartgen/simulator
bun install
SONGS_DIR=../../_labs/rhythm-chartgen-agent/out/songs bun run start
```

シミュレーターで `Demo 5-8 A` と `Demo 5-8 B` を開き、EXPERT を選びます。小節番号の数え方はシミュレーターの「n 小節」と同じです。合成したデモ曲で手動の配置まで試す手順は [experiments/README.md](experiments/README.md) にあります。

| コマンド | 内容 |
| --- | --- |
| `phrase 曲フォルダ --bars 9-16` | 区間の打鍵と、前後の各鍵の打鍵を表示する |
| `suggest 曲フォルダ --bars 9-16` | B の計画を JSON で表示する。直して M の計画に使える |
| `check 曲フォルダ --plan plan.json` | 計画を展開して検査する |
| `check 曲フォルダ --bars 9-16 --chart 譜面.json` | 手で直した譜面などを、元の譜面と比べて検査する |
| `export 曲フォルダ --bars 9-16 -o 出力先` | A と B を書き出す。`--plan` で M を加え、`--name` で曲名を変える |
| `roll 曲フォルダ --bars 5-8 --roll 8:3 -o 出力先` | A・B・F をローカルで生成する。開始位置は小節:拍。`--keys JK+D` で右手トリルと左手の表拍を指定できる。[片手の比較6組](experiments/roll.md#片手と両手の比較)は `bun src/hands.ts` で生成する |
| `balance 曲フォルダ --bars 5-8 -o 出力先 [--effort 強度]` | A・B・R・G を比較する。G の推論強度は既定で none。外部送信の範囲は[反復の比較](experiments/balance.md)を参照 |
| `compare 曲フォルダ --bars 9-16 -o 出力先 [--effort 強度]` | A〜E を比較する。強度は none、low、high（既定）、max。外部送信の内容と上限は[比較手順](experiments/README.md#モデルを使う比較)を参照 |

- `phrase` と `check` は、`--json` を付けると JSON を返します。
- `check --chart` では、縦連の例外を `--exception F:4-6:100:3`（キー:番号の範囲:最短間隔 ms:最大打数）で渡せます。
- 終了コードは、成功が 0、候補に違反があれば 1、入力や指定の誤りが 2 です。

### 出力

```text
out/
├── songs/                    シミュレーターの SONGS_DIR に指定する
│   ├── Demo 5-8 A/           曲フォルダの音源と JSON をそのままコピー
│   ├── Demo 5-8 B/           expert.json だけを差し替え
│   └── Demo 5-8 M/           --plan を指定し、検査に合格したときだけ
└── records/
    └── Demo 5-8.json         入力の SHA-256、B の条件、計画、検査結果、負荷
```

- 元の曲フォルダには書き込みません。曲フォルダの中を出力先にした場合や、同じ名前の出力が既にある場合は中止します。区間が違えば、同じ出力先に追加できます。
- 記録にある計画を `--plan` に渡すと、同じ譜面を作り直せます。B は乱数を使いません。
- シミュレーターで比較用の曲を「再生成」すると、`expert.json` が上書きされて比較できなくなります。
- `out/` と音源は Git の対象から外しています。実際の曲の譜面、計画、記録は `out/` の下に置き、コミットしないでください。

## 計画の JSON

`slots` は `phrase` が表示する番号で、両端を含みます。どの `segments` にも入れなかった位置は元の配置のまま残ります。

```jsonc
{
  "version": 1,
  "bars": [5, 8],
  "segments": [
    { "slots": [0, 3], "pattern": "trill", "start": "F", "partner": "J", "reason": "任意のメモ" },
    { "slots": [4, 6], "pattern": "jack", "start": "K" },
    { "slots": [7, 8], "pattern": "lanes", "lanes": "DJ FK" }
  ],
  "jackExceptions": [{ "key": "K", "slots": [4, 6], "minGapMs": 100, "maxNotes": 3 }]
}
```

| `pattern` | 指定 | 展開の例 |
| --- | --- | --- |
| `alternate` 交互 | `start`、`direction`（既定は `right`） | D から right は `D J F K`、K から left は `K F J D` |
| `trill` トリル | `start`、`partner` | `F J F J` |
| `stairs` 階段 | `start`、`direction`、`turn`（既定は `loop`） | D から right で、`loop` は `D F J K D F`、`fold` は `D F J K J F` |
| `jack` 縦連 | `start` | `K K K` |
| `lanes` 直接指定 | `lanes`（打鍵位置を空白で区切る） | `D FJ K` |
| `keep` | なし | 元の配置 |

同時押しの位置では、パターンのキーに残りの鍵を足して元の打鍵数に合わせます。足す鍵は、前後の打鍵と詰まらないものを反対の手から順に選びます。組み合わせまで決めたいときは `lanes` を使います。

## 検査

次の違反が 1 つでもある候補は書き出しません。違反には、小節・拍・時刻・番号と理由が付きます。

| コード | 違反の内容 |
| --- | --- |
| `outside-changed` | 区間外の打鍵が変わった |
| `note-count` | 打鍵の欠落・追加・移動で、その位置の打鍵数が変わった |
| `source-events` | `sourceEventIds` が変わった |
| `metadata-changed` / `note-order` | `notes` 以外の項目が変わった / 並び順が崩れた |
| `lane-range` / `duplicate-lane` | レーンが範囲外 / 同じ位置で重複した |
| `same-key-gap` | 同じ鍵の間隔が、譜面の `jackGapMs` より短い |
| `jack-gap` / `jack-length` | 例外で許した間隔より短い / 打数を超えた |

- 間隔は、テンポの変化を含む実時間で測ります。間に別の鍵が入る場合も、区間の前後の打鍵とのあいだも対象です。区間の外との衝突には `boundary`（`entry` / `exit`）が付きます。
- `jackExceptions` が効くのは、範囲の中で隣り合う打鍵位置に同じ鍵が続くときだけです。範囲に入る打鍵と範囲から出る打鍵は、通常の下限で検査します。
- `maxNotes` は、通常の下限より短い間隔でつながった打数を数えます。下限以上の間隔で同じ鍵が続く分は、負荷の「反復」で確認してください。
- 元の譜面にもともとあった短い間隔は違反にせず、`existing` に分けて、解消したかどうか（`resolved`）と一緒に返します。同じ位置でも別の鍵に移した場合は、候補の違反です。
- 負荷（`load`）は合否に使いません。手ごとの打鍵数・片手同時押し・最長の連続と、鍵ごとの反復・最短間隔を、元の譜面と候補の両方について返します。

## B の選び方

区間を半小節（拍の数が奇数なら 1 小節）ずつに分け、その中に 4 か所以上の等間隔があれば切り出して、上から順に当てはまるものを選びます。

| 条件 | パターン |
| --- | --- |
| 同じ区間で前に出たリズムと同じ | 前と同じ動き。4 回続いたら左右を反転 |
| 単押しだけの等間隔 2〜3 か所で、間隔が `jackGapMs` の 1.25 倍以上 | 縦連 |
| 等間隔 4 か所以上で、1 つおきに同じ鍵へ戻ると `jackGapMs` を割る | 階段 |
| 等間隔 4 か所以上で、間隔が `jackGapMs` の 2 倍以上 | 階段 |
| 等間隔 4〜6 か所 | トリル |
| 等間隔 7 か所以上 | 交互 |
| 不揃いか 3 か所の、区間内で繰り返すリズム | トリル |
| そのほか | 交互 |

- 開始鍵と方向は、前後の打鍵との間隔、同じ手の連続、片手同時押しが少なくなるものを選びます。前後と詰まるなら別のパターンを試し、どれも成り立たなければ元の配置を残します。
- 同じ鍵の反復は、まとまりや区間の境界をまたいでも 3 打までに抑えます。同時押しが続くなど、ほかに成り立つ配置がないときは超えることがあります。
- 縦連の例外は使いません。
- 選んだ理由は、計画の `reason` に残ります。しきい値は [本体と共有する配置処理](../../rhythm-chartgen/simulator/src/server/arrange/patterns/auto.ts) の `DEFAULT_CONDITIONS` にあり、記録にも書き出します。

楽器や旋律は判別できないので、強度や帯域は選択に使っていません。しきい値は試奏で確かめる前の仮の値です。

## コードから使う

#3087 からも、CLI と同じ関数を呼べます。`exportComparison` 以外はファイルに書き込まず、渡した譜面も変更しません。

| 関数 | 入力 → 出力 |
| --- | --- |
| `loadSong`（`tools/song.ts`） | 曲フォルダ → `Song`（`master`、`chart`、入力の SHA-256） |
| `extractPhrase`（`tools/phrase.ts`） | `Song`、小節の範囲 → `Phrase`（打鍵ごとの位置・間隔・特徴、前後の鍵） |
| `parsePlan`（`patterns/plan.ts`） | JSON の値 → `Plan` |
| `planAutomatically`（`patterns/auto.ts`） | `Chart`、`Phrase` → B の `Plan` |
| `evaluatePlan`（`tools/evaluate.ts`） | `Chart`、`Phrase`、`Plan` → 展開した `chart` と検査結果の `report` |
| `validate`（`validator/validate.ts`） | 元の譜面、候補、`Phrase`、例外 → `Report` |
| `exportComparison`（`tools/song.ts`） | `Song`、`Phrase`、候補の一覧、出力先 → 譜面と記録のファイル |

- 計画や入力の誤りは `InputError` を投げます。メッセージに場所と理由が入ります。運指の違反は例外にせず、`report.violations` で返します。
- `Phrase` には曲名・パス・音源の情報が入りません。`formatJson`（`tools/json.ts`）を通すと、時刻を 0.001 ms に丸めた JSON になります。

## 開発

```sh
bun run ci
```

テストは自作のデータだけを使います。書き出した曲を既存のシミュレーターが読めることも確かめるため、`../../rhythm-chartgen/simulator/src` を参照します。
