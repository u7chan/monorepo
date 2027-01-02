/**
 * GitHub 同期の画面の流れと文言。確認は何も変更せず、反映するのは確認で固定した内容だけ。
 * 通信は注入された deps だけを触る (画面は購読した状態を描画するだけ)。
 */
import type { FileSkillInfo, PreviewSkillSourceBody, SkillSource, SkillSourcePreview } from "../types";
import { messageFor } from "./errors";
import { META_GAP } from "./metaText";

export const SKILL_SOURCE_DIALOG_TITLE = "スキルをインポート";
export const SKILL_SOURCE_SYNC_TITLE = "GitHub と同期";
export const SKILL_SOURCE_METHODS = [
  { value: "github", label: "GitHub" },
  { value: "zip", label: "ZIP" },
] as const;
export type SkillSourceMethod = (typeof SKILL_SOURCE_METHODS)[number]["value"];
export const SKILL_SOURCE_METHODS_ARIA_LABEL = "インポートの方法";
export const SKILL_SOURCE_URL_LABEL = "公開リポジトリの URL";
export const SKILL_SOURCE_URL_NOTE =
  "既定ブランチの最新を取り込みます。取り込んだスキルは /skill: などの明示起動だけで使い、スクリプトは実行しません。";
export const SKILL_SOURCE_ZIP_NOTE = "手元の ZIP を選び、同名のスキルを置き換えるかを確認してからインポートします。";
export const SKILL_SOURCE_ZIP_LABEL = "ファイルを選択";
export const SKILL_SOURCE_CHECK_LABEL = "取り込み内容を確認";
export const SKILL_SOURCE_RETRY_LABEL = "もう一度確認";
export const SKILL_SOURCE_CHECKING_NOTE = "GitHub から取得して内容を確認しています…";
export const SKILL_SOURCE_IMPORT_LABEL = "取り込む";
export const SKILL_SOURCE_APPLY_LABEL = "同期する";
export const SKILL_SOURCE_APPLYING_LABEL = "反映しています…";
export const SKILL_SOURCE_REGISTERED_NOTE = "登録済みのリポジトリです。同期の内容を表示しています。";
export const SKILL_SOURCE_REMOVE_ALL_NOTE = "すべてのスキルを削除します。同期元の登録は残ります。";
export const SKILL_SOURCE_NO_CHANGE_NOTE = "内容の変更はありません。確定すると最終同期日時を更新します。";
export const SKILL_SOURCE_ERROR_PREFIX = "同期元を取得できませんでした";
export const SKILL_SOURCE_SYNC_LABEL = "Sync";
export const SKILL_SOURCE_UNSYNC_LABEL = "UnSync";
export const SKILL_SOURCE_READONLY_NOTE =
  "GitHub 同期のスキルは読み取り専用です。更新 / 削除はリポジトリ見出しの ⋯ から行います。";

export const SKILL_SOURCE_CHANGE_LABEL: Record<SkillSourcePreview["skills"][number]["change"], string> = {
  added: "追加",
  updated: "更新",
  unchanged: "変更なし",
  removed: "削除",
};

export const skillSourceName = (source: { owner: string; repo: string }): string => `${source.owner}/${source.repo}`;

/** 一覧のリポジトリ見出し。`source` は同期元の一覧を取得できていないとき undefined になる */
export type SkillRepoGroup = {
  /** 改名や再作成で同じ名前の同期元が並び得るので、識別は name ではなくこちらで行う */
  repoId: number;
  owner: string;
  repo: string;
  name: string;
  source: SkillSource | undefined;
  /** 見出しに出す件数。source があれば同期元の一覧、無ければ一覧に並んだ行数 */
  count: number;
  skills: FileSkillInfo[];
};

/** 同期元の順にスキルをまとめ、同期元が取れていないスキルも行を落とさず後ろに置く */
export function groupSkillsBySource(
  skills: readonly FileSkillInfo[],
  sources: readonly SkillSource[],
): SkillRepoGroup[] {
  const byRepo = new Map<number, FileSkillInfo[]>();
  for (const skill of skills) {
    if (!skill.source) continue;
    const rows = byRepo.get(skill.source.repoId);
    if (rows) rows.push(skill);
    else byRepo.set(skill.source.repoId, [skill]);
  }
  const groups: SkillRepoGroup[] = [];
  const seen = new Set<number>();
  for (const source of sources) {
    seen.add(source.repoId);
    groups.push({
      repoId: source.repoId,
      owner: source.owner,
      repo: source.repo,
      name: skillSourceName(source),
      source,
      count: source.skillNames.length,
      skills: byRepo.get(source.repoId) ?? [],
    });
  }
  for (const skill of skills) {
    const source = skill.source;
    if (!source || seen.has(source.repoId)) continue;
    seen.add(source.repoId);
    const rows = byRepo.get(source.repoId) ?? [];
    groups.push({
      repoId: source.repoId,
      owner: source.owner,
      repo: source.repo,
      name: skillSourceName(source),
      source: undefined,
      count: rows.length,
      skills: rows,
    });
  }
  return groups;
}

/** 手動の共通スキルと、リポジトリ名順の同期スキルに分ける (並びはチャットのスキル一覧と同じ) */
export function splitSkillsBySource(skills: readonly FileSkillInfo[]): {
  manual: FileSkillInfo[];
  repos: SkillRepoGroup[];
} {
  return {
    manual: skills.filter((skill) => !skill.source),
    repos: groupSkillsBySource(skills, []).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  };
}

export const shortCommit = (commit: string): string => commit.slice(0, 7);

export function skillSourceSummary(preview: SkillSourcePreview): string {
  const count = (change: SkillSourcePreview["skills"][number]["change"]) =>
    preview.skills.filter((skill) => skill.change === change).length;
  return (["added", "updated", "removed", "unchanged"] as const)
    .map((change) => `${SKILL_SOURCE_CHANGE_LABEL[change]} ${count(change)}`)
    .join(META_GAP);
}

export type SkillSourceTarget = { kind: "url"; url: string } | { kind: "sync"; repoId: number; name: string };

export type SkillSourceFlow =
  | { status: "idle" }
  | { status: "input"; url: string; error?: string }
  | { status: "checking"; target: SkillSourceTarget }
  /** URL の入力が無い同期の失敗。同じ同期元の確認をやり直す */
  | { status: "failed"; target: SkillSourceTarget; error: string }
  | { status: "review"; target: SkillSourceTarget; preview: SkillSourcePreview }
  | { status: "applying"; target: SkillSourceTarget; preview: SkillSourcePreview };

export type SkillSourceDeps = {
  preview: (body: PreviewSkillSourceBody) => Promise<SkillSourcePreview>;
  apply: (token: string) => Promise<SkillSource>;
  /** 同期元とスキルの一覧の取り直し */
  reload: () => void;
  note: (text: string, error: boolean) => void;
};

export type SkillSourceController = ReturnType<typeof createSkillSourceFlow>;

export function createSkillSourceFlow(deps: SkillSourceDeps) {
  let state: SkillSourceFlow = { status: "idle" };
  // 閉じた後や次の確認を始めた後に届いた応答は捨てる
  let generation = 0;
  const listeners = new Set<() => void>();
  const set = (next: SkillSourceFlow) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const fail = (target: SkillSourceTarget, error: string) =>
    set(target.kind === "url" ? { status: "input", url: target.url, error } : { status: "failed", target, error });

  const check = async (target: SkillSourceTarget): Promise<void> => {
    const current = ++generation;
    set({ status: "checking", target });
    try {
      const body = target.kind === "url" ? { url: target.url } : { repoId: target.repoId };
      const preview = await deps.preview(body);
      if (current === generation) set({ status: "review", target, preview });
    } catch (error) {
      if (current === generation) fail(target, messageFor(error));
    }
  };

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    state: (): SkillSourceFlow => state,
    openImport: () => {
      generation += 1;
      set({ status: "input", url: "" });
    },
    setUrl: (url: string) => {
      if (state.status === "input") set({ status: "input", url });
    },
    checkUrl: (): Promise<void> =>
      state.status === "input" ? check({ kind: "url", url: state.url.trim() }) : Promise.resolve(),
    sync: (source: Pick<SkillSource, "repoId" | "owner" | "repo">): Promise<void> =>
      check({ kind: "sync", repoId: source.repoId, name: skillSourceName(source) }),
    retry: (): Promise<void> => (state.status === "failed" ? check(state.target) : Promise.resolve()),
    apply: async (): Promise<void> => {
      if (state.status !== "review") return;
      const { target, preview } = state;
      set({ status: "applying", target, preview });
      try {
        const source = await deps.apply(preview.token);
        generation += 1;
        set({ status: "idle" });
        const done = preview.mode === "new" ? "取り込みました" : "同期しました";
        deps.note(`${skillSourceName(source)} を${done}（スキル ${source.skillNames.length} 件）。`, false);
      } catch (error) {
        // 確認は 1 回で使い切られるので、失敗したら確認からやり直す
        fail(target, messageFor(error));
      }
      // 結果が分からない失敗もあるので、成否によらず取り直す
      deps.reload();
    },
    close: () => {
      if (state.status === "applying") return;
      generation += 1;
      set({ status: "idle" });
    },
  };
}
