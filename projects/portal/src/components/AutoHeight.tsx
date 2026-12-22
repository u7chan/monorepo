// AutoHeight - 中身が入れ替わったとき、高さを滑らかに追従させる領域
//
// Collapsible は 0 と全体の行き来だけを扱う。読み込み中 → 一覧 → 経過のように、
// 開いたまま高さが変わる場面では、grid の行の切り替えでは遷移しない。

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

export function AutoHeight({ children }: { children: ReactNode }) {
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [height, setHeight] = useState<number>();

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) {
      return;
    }

    const measure = () => setHeight(content.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  return (
    // hidden だと、中の要素への focus() でこの領域自体がスクロールしてしまうため clip を使う
    <div
      style={{ height }}
      className="-m-1 overflow-clip transition-[height] duration-300 ease-ios"
    >
      {/* フォーカスリングが欠けないよう、余白を内側に取る */}
      <div ref={contentRef} className="p-1">
        {children}
      </div>
    </div>
  );
}

export default AutoHeight;
