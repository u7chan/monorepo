import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ConfirmRequest, ConfirmResult, DialogRequest, PromptRequest } from "../lib/confirmDialog";
import { createDialogQueue } from "../lib/dialogQueue";
import { ConfirmDialog } from "./ConfirmDialog";

export type ConfirmFn = (request: ConfirmRequest) => Promise<boolean>;
export type ConfirmChoiceFn = (request: ConfirmRequest) => Promise<ConfirmResult>;
type PromptFn = (request: PromptRequest) => Promise<string | null>;

type DialogApi = { confirm: ConfirmFn; confirmChoice: ConfirmChoiceFn; prompt: PromptFn };

type DialogOutcome = { value: string | null; checked: readonly string[] };
type Pending = { id: number; request: DialogRequest; resolve: (outcome: DialogOutcome) => void };

const DialogContext = createContext<DialogApi | null>(null);

/**
 * 共通の確認ダイアログをアプリ全体へ 1 つだけ置く。`confirm()` は Promise を返し (confirm / prompt で
 * 揃える)、モーダルは 1 つだけ出して開いている間の要求は待ち行列へ積む。
 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [queue] = useState(() => createDialogQueue<Pending>());
  const [pending, setPending] = useState<Pending | null>(null);
  const seq = useRef(0);
  useEffect(
    () => () => {
      let entry = queue.head();
      while (entry) {
        queue.settle(entry.id);
        entry.resolve({ value: null, checked: [] });
        entry = queue.head();
      }
    },
    [queue],
  );

  const open = useCallback(
    (request: DialogRequest): Promise<DialogOutcome> => {
      return new Promise((resolve) => {
        seq.current += 1;
        queue.push({ id: seq.current, request, resolve });
        setPending(queue.head() ?? null);
      });
    },
    [queue],
  );

  // 応答は先頭の要求にだけ対応付ける。画面を閉じてから resolve する (閉じた後に呼び出し側が次の操作を
  // 始めても、画面が残らない)
  const finish = useCallback(
    (id: number, outcome: DialogOutcome) => {
      const current = queue.head();
      if (!current || current.id !== id || !queue.settle(id)) return;
      setPending(queue.head() ?? null);
      current.resolve(outcome);
    },
    [queue],
  );

  const api = useMemo<DialogApi>(
    () => ({
      confirm: (request) => open(request).then((outcome) => outcome.value !== null),
      confirmChoice: (request) =>
        open(request).then((outcome) => ({ confirmed: outcome.value !== null, checked: outcome.checked })),
      prompt: (request) => open(request).then((outcome) => outcome.value),
    }),
    [open],
  );

  return (
    <DialogContext.Provider value={api}>
      {children}
      {pending ? (
        <ConfirmDialog
          key={pending.id}
          request={pending.request}
          onConfirm={(value, checked) => finish(pending.id, { value, checked })}
          onCancel={() => finish(pending.id, { value: null, checked: [] })}
        />
      ) : null}
    </DialogContext.Provider>
  );
}

function useDialogApi(): DialogApi {
  const api = useContext(DialogContext);
  if (!api) throw new Error("ConfirmProvider の外で確認ダイアログを呼びました");
  return api;
}

/** 確認して実行する。取り消したら false (呼び出し側は後続の処理を呼ばない) */
export function useConfirm(): ConfirmFn {
  return useDialogApi().confirm;
}

/** 確認とチェックボックスの結果を受け取る。選択を持たない確認は useConfirm を使う */
export function useConfirmChoice(): ConfirmChoiceFn {
  return useDialogApi().confirmChoice;
}

/** 入力を受け取る。取り消したら null */
export function usePrompt(): PromptFn {
  return useDialogApi().prompt;
}
