# mesh-preview-mcp

3D モデリングを行う AI エージェント向けの、視覚プレビュー・幾何デバッグ用 Streamable HTTP MCP サーバです。

GLB / glTF / OBJ / STL・インライン頂点メッシュ・プリミティブ配列・差分パッチを受け取り、柔軟なカメラ（プリセット・極座標 Orbit・明示座標・自動フレーミング）でレンダリングした画像と幾何メタデータを返します。

## 主な機能

- **Streamable HTTP MCP (`ALL /mcp`)**: 4 ツール構成
  - `scene_load`: モデル読み込み、ノード一覧・BBox・簡易異常サマリを返却し `sceneId` を発行
  - `scene_patch`: ノード追加/削除、Transform 変更、頂点インデックス更新、マテリアル変更、全体置換（直近 10 リビジョン保持）
  - `render_preview`: 単視点 / マルチビューシート（`sheet_4`, `ortho_6`, `turnaround_4`, `single_iso` ほか最大 9 視点）、描画モード（`pbr`, `clay`, `wireframe`, `backface`, `normals`, `xray`）、HUD（床グリッド＋スケール凡例・XYZ 軸ギズモ・カメララベル）、差分可視化（`ghost_overlay`, `side_by_side` + 変化ピクセル率）
  - `inspect_geometry`: 数値ベースの幾何検査（BBox、スケール異常、退化三角形、法線・裏向き推定、ノード階層、AABB パーツ干渉）
- **バイナリアップロード API (`POST /api/assets`, `DELETE /api/assets/:assetId`)**: 大きい `.glb` 等を HTTP でアップロードして `assetId` を受け取り、MCP ツールへ低トークンで渡せる
- **ヘルスチェック (`GET /healthz`)**

## 起動方法

```bash
bun install
bun run start
# MCP endpoint: http://127.0.0.1:3000/mcp
# Asset upload: http://127.0.0.1:3000/api/assets
```

初回に Chromium が未導入の環境では以下を実行します:

```bash
bun node_modules/playwright/cli.js install --only-shell chromium
```

## GLB アップロードとプレビュー例

```bash
# 1. GLB をアップロードして assetId を取得
curl -s -X POST -F "file=@model.glb" http://127.0.0.1:3000/api/assets
# => {"assetId":"ast_...","format":"glb","bytes":...,"expiresAt":"..."}
```

2. 取得した `assetId` を `scene_load` や `render_preview` の `source` に渡します:

```json
{
  "source": { "kind": "asset", "assetId": "ast_..." },
  "viewBundle": "sheet_4",
  "renderMode": "pbr",
  "image": {
    "format": "webp",
    "width": 512,
    "height": 512,
    "maxDimension": 1024
  }
}
```

## 環境変数

| 変数名                | 既定値      | 説明                                                 |
| --------------------- | ----------- | ---------------------------------------------------- |
| `HOST`                | `127.0.0.1` | バインドホスト                                       |
| `PORT`                | `3000`      | 待受ポート                                           |
| `ALLOWED_HOSTS`       | (空)        | 追加許可ホスト（カンマ区切り）                       |
| `API_TOKEN`           | (未設定)    | 設定時は `/mcp` と `/api/*` で Bearer 認証を要求     |
| `ALLOWED_ASSET_ROOTS` | (空)        | 設定時のみ `local_file` ソースを許可（カンマ区切り） |
| `MAX_ASSET_BYTES`     | `20971520`  | 1 アセットの上限バイト数（20MB）                     |
| `ASSET_TTL_MS`        | `1800000`   | アセット保持期限（30分）                             |
| `SCENE_TTL_MS`        | `1800000`   | シーン保持期限（30分）                               |
| `MAX_REVISIONS`       | `10`        | シーンあたりの保持リビジョン数                       |
| `RENDER_CONCURRENCY`  | `1`         | 常駐 Chromium ページワーカー数                       |
| `RENDER_TIMEOUT_MS`   | `15000`     | 1 描画のタイムアウト（ms）                           |

## 検証コマンド

```bash
bun run ci
```
