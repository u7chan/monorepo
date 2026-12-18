import { cn } from "../../lib/cn";
import { fileTreeFetchPath } from "../../lib/fileTree";
import { resolveFileRef } from "../../lib/fileRef";
import { type GenerationBadge, type GenerationInfo } from "../../lib/generationInfo";
import { GenerationCaption } from "../GenerationCaption";
import { ZoomableImage } from "../ImageZoom";

type GenerationPreview = { key: string; info: GenerationInfo; src: string; fetchPath: string };

function previewsOf(
  previews: readonly GenerationBadge[],
  { rootCwd, cwd, rawUrl }: { rootCwd: string; cwd: string; rawUrl: (rootRelativePath: string) => string },
): GenerationPreview[] {
  // 絶対パスの参照は rootCwd が要る。相対パスだけを先に出すと、同じターンで行の有無が混ざる
  if (rootCwd === "" || cwd === "") return [];
  const items: GenerationPreview[] = [];
  for (const preview of previews) {
    const { info } = preview;
    if (info.path === undefined) continue;
    const resolved = resolveFileRef(info.path, rootCwd, cwd);
    if (resolved === null) continue;
    const fetchPath = fileTreeFetchPath(cwd, resolved);
    items.push({ key: preview.key, info, src: rawUrl(fetchPath), fetchPath });
  }
  return items;
}

/** 生成物（画像・音声・BGM）を本文の直後にプレビューする。位置と出さない条件は docs/image-generation.md#ツールとプレビュー */
export function GenerationPreviewList({
  previews,
  rootCwd,
  cwd,
  rawUrl,
  singleColumn,
}: {
  previews: readonly GenerationBadge[];
  /** ワークスペース root の絶対パス (health.cwd)。未取得 ("") のときは出さない (絶対パスの参照に要る) */
  rootCwd: string;
  /** 選択中セッションの作業フォルダ (payload.cwd)。未確定 ("") は何も解決しない */
  cwd: string;
  /** 解決した root 相対パスから配信 URL を組む。App が版付きの関数を注入する */
  rawUrl: (rootRelativePath: string) => string;
  singleColumn: boolean;
}) {
  const items = previewsOf(previews, { rootCwd, cwd, rawUrl });
  if (items.length === 0) return null;
  return (
    <div className={cn("grid", singleColumn ? "mt-2 gap-2" : "mt-2.5 gap-2.5")}>
      {items.map((item) => (
        <div key={item.key} className="min-w-0">
          {item.info.kind === "image" ? (
            <ZoomableImage src={item.src} alt="生成した画像" variant="markdown" hideOnError />
          ) : (
            <audio controls src={item.src} aria-label={`${item.fetchPath} のプレビュー`} className="w-full" />
          )}
          <GenerationCaption info={item.info} />
        </div>
      ))}
    </div>
  );
}
