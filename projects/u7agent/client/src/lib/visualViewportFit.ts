export type VisualViewportBox = { height: number; offsetTop: number; scale: number };

export type VisualViewportFit = { height: number; offsetTop: number };

const SCALE_TOLERANCE = 0.01;

// `dvh` を使わないのは、iOS Safari / Android Chrome の既定ではキーボードで縮まず、一覧の末尾がキーボードの下に残るため。
// 拡大中は visual viewport の寸法が縮尺で変わるので当てはめない
export function visualViewportFit(viewport: VisualViewportBox, layoutHeight: number): VisualViewportFit | null {
  if (Math.abs(viewport.scale - 1) > SCALE_TOLERANCE) return null;
  const shrunk = layoutHeight - viewport.height >= 1;
  const scrolled = viewport.offsetTop >= 1;
  if (!shrunk && !scrolled) return null;
  return { height: Math.round(viewport.height), offsetTop: Math.round(viewport.offsetTop) };
}
