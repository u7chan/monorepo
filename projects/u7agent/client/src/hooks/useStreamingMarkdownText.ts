import { useEffect, useRef, useState } from "react";
import { streamingMarkdownPlan } from "../lib/streamingMarkdown";

/** 表示用の Markdown 本文。ストリーミング中だけ更新をまとめ、確定後は渡された全文を返す */
export function useStreamingMarkdownText(text: string, streaming: boolean): string {
  const [shown, setShown] = useState(text);
  const latest = useRef(text);
  const timer = useRef<number | null>(null);
  const lastShownAt = useRef(0);
  latest.current = text;

  useEffect(() => {
    const clearTimer = () => {
      if (timer.current === null) return;
      window.clearTimeout(timer.current);
      timer.current = null;
    };
    if (!streaming) lastShownAt.current = 0;
    // 既に表示している本文があれば、そこを間隔の起点にして次の delta を待たせる
    if (streaming && text === shown && lastShownAt.current === 0 && text !== "") {
      lastShownAt.current = Date.now();
      return;
    }
    const plan = streamingMarkdownPlan({
      text,
      shown,
      streaming,
      pending: timer.current !== null,
      lastShownAt: lastShownAt.current,
      now: Date.now(),
    });
    if (plan.type === "show") {
      clearTimer();
      lastShownAt.current = streaming ? Date.now() : 0;
      setShown(text);
      return;
    }
    if (plan.type === "cancel") {
      clearTimer();
      return;
    }
    if (plan.type === "schedule" && timer.current === null) {
      timer.current = window.setTimeout(() => {
        timer.current = null;
        lastShownAt.current = Date.now();
        setShown(latest.current);
      }, plan.delayMs);
    }
  }, [text, streaming, shown]);

  useEffect(
    () => () => {
      if (timer.current === null) return;
      window.clearTimeout(timer.current);
      timer.current = null;
    },
    [],
  );

  return streaming ? shown : text;
}
