/**
 * 承認された内容の公開を中継に指示し、結果が分かるまで待つ。応答を失ったら記録を読んで確かめ、成否を
 * 決めつけない (docs/github-relay.md#公開した後)。
 */
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { messageFor } from "./errors";
import type { SecretMasker } from "./redact";

const POLL_MS = 1500;
/** 中継に続けて届かないとき、結果を「確認できていない」とするまでの回数 */
const UNREACHABLE_LIMIT = 10;

export interface ApprovedRun<T> {
  /** 始めたら取り消せない */
  execute: () => Promise<T>;
  read: () => Promise<T>;
  /** まだ始まっていない公開を、後から始まらないようにする */
  cancel: () => Promise<void>;
  phaseOf: (value: T) => "prepared" | "running" | "finished";
  onProgress: (value: T) => void;
  masker: SecretMasker;
  signal: AbortSignal | undefined;
  pollMs?: number | undefined;
}

export type ApprovedRunResult<T> =
  | { outcome: "finished"; value: T }
  /** 何も公開していない */
  | { outcome: "not_started"; reason: string }
  /** 中継に届かず、公開できたかが分からない */
  | { outcome: "unknown"; reason: string }
  /** 停止した。公開の処理は続いている */
  | { outcome: "detached"; value: T | undefined };

async function confirmRun<T>(run: ApprovedRun<T>, reason: string, pollMs: number): Promise<ApprovedRunResult<T>> {
  for (let failures = 0; failures < UNREACHABLE_LIMIT; await delay(pollMs)) {
    let value: T;
    try {
      value = await run.read();
    } catch (error) {
      // 未公開と言えるのは、公開の記録が無いときだけ
      if ((error as { statusCode?: unknown }).statusCode === 404) return { outcome: "not_started", reason };
      failures += 1;
      continue;
    }
    const phase = run.phaseOf(value);
    if (phase === "finished") return { outcome: "finished", value };
    if (phase === "running") {
      failures = 0;
      continue;
    }
    const cancelled = await run.cancel().then(
      () => true,
      () => false,
    );
    failures = cancelled ? 0 : failures + 1;
  }
  return { outcome: "unknown", reason };
}

export async function runApproved<T>(run: ApprovedRun<T>): Promise<ApprovedRunResult<T>> {
  const { signal } = run;
  const pollMs = run.pollMs ?? POLL_MS;
  let latest: T | undefined;
  let detach = (): void => {};
  const stopped = new Promise<"stopped">((resolve) => {
    detach = () => resolve("stopped");
    if (signal?.aborted) detach();
    else signal?.addEventListener("abort", detach, { once: true });
  });
  const finished = run.execute().then(
    (value): ApprovedRunResult<T> => ({ outcome: "finished", value }),
    // 中断や切断では、要求が届いていないことも、処理が続いていることもある
    (error: unknown) => confirmRun(run, run.masker.mask(messageFor(error)), pollMs),
  );
  try {
    while (true) {
      const next = await Promise.race([finished, stopped, delay(pollMs, "tick" as const)]);
      if (next === "stopped") return { outcome: "detached", value: latest };
      if (next !== "tick") return next;
      const value = await run.read().catch(() => undefined);
      // 指示を送った直後は、中継が書き始めるまで `prepared` のまま見える
      if (value === undefined || run.phaseOf(value) === "prepared") continue;
      const changed = !isDeepStrictEqual(value, latest);
      latest = value;
      if (changed) run.onProgress(value);
    }
  } finally {
    signal?.removeEventListener("abort", detach);
  }
}
