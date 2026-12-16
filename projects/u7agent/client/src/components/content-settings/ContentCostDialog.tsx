import { useId, useRef, useState, type FormEvent } from "react";
import type { ContentActionResult } from "../../hooks/useContentSettings";
import { cn } from "../../lib/cn";
import type { ContentSettingsResponse, UpdateContentCostBody } from "../../types";
import type { ModalDialogHandle } from "../ModalDialog";
import { ToggleSwitch } from "../ToggleSwitch";
import { WorkDialog } from "../WorkDialog";

export type ContentCostDialogProps = {
  settings: ContentSettingsResponse;
  busy: boolean;
  singleColumn?: boolean;
  onSave: (input: UpdateContentCostBody) => Promise<ContentActionResult>;
  onClose: () => void;
};

/** コストマスタの接続先と ON/OFF 設定モーダル。OFF の間は URL を残したまま入力欄を非活性にする */
export function ContentCostDialog({ settings, busy, singleColumn = false, onSave, onClose }: ContentCostDialogProps) {
  const inputId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const shellRef = useRef<ModalDialogHandle | null>(null);
  const [draft, setDraft] = useState<{ enabled: boolean; url: string } | null>(null);
  // 遅れて届くページ再読み込みの応答で消されないよう、保存失敗の理由はモーダル自身が持つ
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const savedUrl = settings.cost.url ?? "";
  const current = draft ?? { enabled: settings.cost.enabled, url: savedUrl };
  const dirty = draft !== null && (draft.enabled !== settings.cost.enabled || draft.url !== savedUrl);
  const dialogBusy = busy || saving;
  const footerNote = error ? { text: error, danger: true } : undefined;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (dialogBusy || !dirty) return;
    setError(null);
    void (async () => {
      setSaving(true);
      try {
        const result = await onSave(current);
        if (result.ok) shellRef.current?.requestClose();
        else setError(result.error);
      } finally {
        setSaving(false);
      }
    })();
  };

  return (
    <WorkDialog
      eyebrow="CONTENT"
      title="コスト表示"
      busy={dialogBusy}
      handleRef={shellRef}
      onClose={onClose}
      onSubmit={handleSubmit}
      initialFocusRef={cancelRef}
      note={footerNote}
      submit={{ label: "保存", tone: "primary", disabled: dialogBusy || !dirty, busy: saving }}
      width="wide"
      body="fields"
      singleColumn={singleColumn}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 text-xs leading-relaxed text-ink">
          モデルの価格と「一覧に出すか」を任意のコストマスタから写します。
        </p>
        <ToggleSwitch
          checked={current.enabled}
          label={current.enabled ? "ON" : "OFF"}
          disabled={dialogBusy}
          onChange={(enabled) => {
            setError(null);
            setDraft({ ...current, enabled });
          }}
        />
      </div>
      <div className="grid gap-1.5">
        <label htmlFor={inputId} className="text-2xs font-semibold tracking-widest text-ink-faint uppercase">
          コストマスタのURL
        </label>
        <input
          id={inputId}
          className={cn("field", singleColumn ? "text-md" : "text-xs")}
          type="url"
          inputMode="url"
          value={current.url}
          placeholder="https://cost-master.example.com/api/models"
          aria-label="コストマスタのURL"
          autoComplete="off"
          spellCheck={false}
          disabled={dialogBusy || !current.enabled}
          onChange={(event) => {
            setError(null);
            setDraft({ ...current, url: event.currentTarget.value });
          }}
        />
        <p className="text-1xs leading-relaxed break-words text-ink-muted">
          {current.enabled
            ? "手動の [カタログ更新] のときだけ取得します（起動時・定期・再読み込みでは取りに行きません）。"
            : "OFF の間は取得も価格表示もしません。URL は保存したまま残ります。"}{" "}
          未設定なら価格は表示されず、モデルの選択・保存・試行は今までどおり動きます。
        </p>
      </div>
    </WorkDialog>
  );
}
