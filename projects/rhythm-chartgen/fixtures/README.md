# 譜面生成の比較用音源

解析や譜面生成を変更したときは、同じ曲の同じ区間を変更前後で比較する。以下は Gemini で生成し、提供者が公開を許可した検証用の楽曲。収録時に生成元情報（C2PA）を含む ID3 タグを除去し、デコード後の音声が一致することを確認した。音源に追加のライセンスは設定していない。

| ファイル | 長さ |
| --- | ---: |
| morning-velocity.mp3 | 70.30 秒 |
| the-ivory-ascent.mp3 | 82.99 秒 |
| the-final-threshold.mp3 | 75.81 秒 |
| arcade-gravity.mp3 | 79.60 秒 |
| the-sharpest-turn.mp3 | 71.73 秒 |
| sovereign-of-the-gales.mp3 | 90.85 秒 |
| clutching-the-apex.mp3 | 87.75 秒 |
| the-last-train.mp3 | 74.84 秒 |

全曲 44.1 kHz、ステレオ。生成時に指定した楽器構成や BPM は未検証のため、正解データとして扱わない。

## 8曲の譜面を生成する

`projects/rhythm-chartgen` で実行する。出力先に同名の譜面がある場合は上書きされる。

```sh
for audio in fixtures/audio/*.mp3; do
  name=$(basename "$audio" .mp3)
  uv run chartgen build "$audio" -o "songs/fixture-$name" || break
done
```

比較結果にはコミット、ファイル名、開始・終了秒、生成オプションを記録する。主旋律の評価では、解析時に検出できなかった音と、検出後に譜面から落ちた音を区別する。

入力を固定するため、別の生成結果は別名で追加する。公開許可とメタデータを確認したファイルだけを個別に Git に追加する。普段の試奏用音源と生成した譜面は引き続き `songs/` に置く。
