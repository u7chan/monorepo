# 資料と適用範囲

## 公式用語

[BEMANI PRO LEAGUE 2021 用語集「譜面の傾向」](https://p.eagate.573.jp/game/bpl/bpl2021/about/term/page05.html)を階段、トリル、縦連、乱打、混フレの用語の基準とした。配置辞典での手の分担、4鍵の例、採用条件はこのプロジェクトでの解釈。特定の配置名だけで難易度は決まらない。

## 制作者・プレイヤーの見解

| 読んだ箇所 | 4鍵で試すこと |
| --- | --- |
| [譜面を作るとき意識していること](https://note.com/kurousa_shi/n/nc05c30661af0)の固定鍵盤と音取りの節 | 複雑な列を左右別に読み、片手を分かりやすい拍に保てるか試す。音を選び直したい場合はレーン変更と分けて記録する。 |
| [「良い譜面」ってどういう事？](https://vivace0319.hatenablog.com/entry/2023/04/19/215349)の配置の必然性と誘導の節 | 技法を選んだ音楽上の理由を説明し、直前の動きから次の指を予測できるか試す。 |
| [音ゲーの低難易度譜面に関する持論](https://note.com/yutaro_sin42/n/n6abde54f5853)の BASIC のリズムと同時押しの節 | 初めて遊ぶ人が表拍を見失わずに曲の特徴を感じられるか確かめる。記事固有の連打数や難易度区分は一律に適用しない。 |

## 海外の固定鍵盤向け資料

- [osu!mania mapping guide の Pattern](https://osu.ppy.sh/wiki/en/Guides/osu!mania_mapping_guide#pattern) は、反復音と縦連、交替する音とトリルを結び付ける。片手と両手のトリルでは同じリズムでも負荷が違う。音の対応を確認できるときの候補として使う。
- [osu!mania ranking criteria の Glossary と Difficulty-specific](https://osu.ppy.sh/wiki/en/Ranking_criteria/osu!mania) は同一列の2打を Minijack、3打以上を Jack と区別する。用語を揃えるときは打数も添える。難易度別の目安は約180 BPM を前提とするため、このプロジェクトの同名の難易度にそのまま移さない。
- [Etterna Wiki の Common Pattern Terminology](https://knowledge.etternaonline.com/en/etterna/terminology) の Anchor と Longjack は、特定の列が繰り返し使われるときの持久力に注目する。長い縦連の呼び方にも幅があるので、名称を合否判定には使わない。

## 手の偏りをどう評価するか

[osu!mania modding guide の Pattern modding](https://osu.ppy.sh/wiki/en/Guides/osu!mania_modding_guide) は片手への偏りを違和感の原因として点検する。一方、StepMania・Etterna 向けの個人論考 [Understanding pattern stress, pattern flow, and chart motifs](https://docs.google.com/document/d/1zdAM1O2seIhjRB48sjgqIlnwWdMrpVnCtgCoIQSUo3A/) では、手や指に負荷を寄せて反復を際立たせる使い方も示している。

- [Rhythm Simulation Guide の Flow and Texture](https://www.cosmovibe.com/ncguide/flow.html) と [Jack Theory](https://www.cosmovibe.com/ncguide/jack.html) は、手を替える頻度や縦連の直後に力を抜ける位置を表現に利用する作譜論。次の強拍を目立たせたいとき、短い反復から反対の手へ渡す案を試す。
- [BMS Charting 101 の Examples of poor charting](https://docs.google.com/document/d/1uWpmPIpV7q2JIvObaJJ0Q6kUOA4oBav7PvWlEd_uBzQ/) には、8分音符でも同じ鍵を長く打つと疲れるという指摘がある。7鍵とスクラッチを前提とするため、列ごとの推奨配置は移植しない。

4鍵では、狙いを説明できる偏りを試遊候補に残す。どの指に何打集まり、何拍続き、どこで休めるかを記録する。これらの資料だけでは縦連の許容間隔や最大打数を決められない。

## このプロジェクトの設定

[生成プリセット](../../../src/rhythm_chartgen/generate.py)と[レーン割り当て](../../../src/rhythm_chartgen/lanes.py)を参照。比較例の160 msは EXPERT の既定値。新規配置では短すぎる間隔にコストを加え、配置の再利用時には候補から外す。作譜スキルで下限として照合するのは再配置案のレビュー方針で、既存の全譜面について保証された値ではない。
