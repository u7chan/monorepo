// CopyIcon Component - コピーの前面の四角が、そのままチェックマークへ変形するアイコン

import { useLayoutEffect, useRef } from "react";

// 2 つのパスはコマンドの種類と数を揃える。揃っていないと d を補間できず、変形せずに切り替わる
const COPY_PATH = "M8 10 Q8 8 10 8 L19 8 Q21 8 21 10 L21 19 Q21 21 19 21 L10 21 Q8 21 8 19 L8 10";
const CHECK_PATH = "M4 12 Q4 12 4 12 L9 17 Q9 17 9 17 L20 6 Q20 6 20 6 L9 17 Q9 17 9 17 L4 12";

export function CopyIcon({ copied, className }: { copied: boolean; className?: string }) {
  const animationRef = useRef<SVGAnimateElement>(null);
  const previousCopiedRef = useRef(copied);

  useLayoutEffect(() => {
    if (previousCopiedRef.current === copied) {
      return;
    }
    previousCopiedRef.current = copied;
    // SMIL は index.css の「動きを減らす」ルールでは止まらない
    if (window.matchMedia("(prefers-reduced-motion: no-preference)").matches) {
      animationRef.current?.beginElement();
    }
  }, [copied]);

  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className ?? "size-5"}
    >
      <path
        d="M15 5V4Q15 3 14 3H4Q3 3 3 4V14Q3 15 4 15H5"
        className={[
          "origin-center [transition:scale_220ms_cubic-bezier(0.2,1.6,0.4,1),opacity_140ms]",
          copied ? "scale-40 opacity-0" : "",
        ].join(" ")}
      />
      <path d={copied ? CHECK_PATH : COPY_PATH}>
        <animate
          ref={animationRef}
          attributeName="d"
          from={copied ? COPY_PATH : CHECK_PATH}
          to={copied ? CHECK_PATH : COPY_PATH}
          dur="220ms"
          begin="indefinite"
        />
      </path>
    </svg>
  );
}

export default CopyIcon;
