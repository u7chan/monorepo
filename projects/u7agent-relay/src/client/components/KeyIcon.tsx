import { useEffect, useRef, useState } from "preact/hooks";
import { reuploadKeyIcon, updateKeyIcon, uploadErrorText, type KeyView } from "../api";
import { fileToIcon } from "../icon-file";
import { useAction } from "../use-action";
import { Dialog, FormError } from "./Dialog";
import { Icon } from "./Icon";

export function KeyAvatar(props: { src: string | null | undefined; large?: boolean }) {
  const [failed, setFailed] = useState(false);

  useEffect(() => setFailed(false), [props.src]);

  return (
    <span class={props.large ? "key-avatar large" : "key-avatar"} aria-hidden="true">
      {props.src && !failed ? (
        <img key={props.src} src={props.src} alt="" onError={() => setFailed(true)} />
      ) : (
        <Icon name="user" />
      )}
    </span>
  );
}

export function IconField(props: { value: string | null; disabled: boolean; onChange: (icon: string | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const { busy, error, run } = useAction(() => {});

  const pick = (event: Event) => {
    const target = event.currentTarget as HTMLInputElement;
    const file = target.files?.[0];
    // 同じファイルを選び直しても change が起きるようにする。
    target.value = "";

    if (file) {
      void run(async () => props.onChange(await fileToIcon(file)));
    }
  };

  return (
    <div class="field" role="group" aria-label="アイコン">
      <span>アイコン（任意）</span>
      <div class="icon-field">
        <KeyAvatar src={props.value} large />
        <input ref={input} type="file" accept="image/*" hidden onChange={pick} />
        <button class="button" type="button" disabled={busy || props.disabled} onClick={() => input.current?.click()}>
          {busy ? "変換中…" : props.value ? "画像を変える" : "画像を選ぶ"}
        </button>
        {props.value ? (
          <button
            class="button danger"
            type="button"
            disabled={busy || props.disabled}
            onClick={() => props.onChange(null)}
          >
            外す
          </button>
        ) : null}
      </div>
      <small>u7agent の会話で、このキーからの投稿に表示されます。画像は自動で縮小します。</small>
      <FormError message={error} />
    </div>
  );
}

export function IconDialog(props: {
  target: KeyView;
  onClose: () => void;
  onDone: (message: string) => Promise<void>;
  onError: (error: unknown) => void;
}) {
  const saved = props.target.iconUrl ?? null;
  const [icon, setIcon] = useState<string | null>(saved);
  const { busy, error, run } = useAction(props.onError);

  const save = (event: Event) => {
    event.preventDefault();
    void run(async () => {
      const { syncError } = await updateKeyIcon(props.target.id, icon);
      const done = icon === null ? "アイコンを外しました。" : "アイコンを保存しました。";
      const pending = icon === null ? "u7agent には前の画像が残っています。" : "u7agent にはまだ反映されていません。";

      await props.onDone(syncError === null ? done : done + pending);
    });
  };

  const resend = () =>
    void run(async () => {
      const { syncError } = await reuploadKeyIcon(props.target.id);

      if (syncError !== null) {
        throw new Error(uploadErrorText(syncError));
      }

      await props.onDone("アイコンを u7agent へ反映しました。");
    });

  return (
    <Dialog title={`「${props.target.name}」のアイコン`} dismissible={!busy} onClose={props.onClose}>
      <form class="form" onSubmit={save}>
        <IconField value={icon} disabled={busy} onChange={setIcon} />
        {saved !== null && icon === saved ? (
          <div class="icon-sync">
            {props.target.iconUploaded || error ? null : (
              <p class="icon-warning">{uploadErrorText(props.target.iconUploadError)}</p>
            )}
            <button class="button" type="button" disabled={busy} onClick={resend}>
              <Icon name="refresh" />
              u7agent へ送り直す
            </button>
          </div>
        ) : null}
        <FormError message={error} />
        <div class="dialog-actions">
          <button class="button" type="button" disabled={busy} onClick={props.onClose}>
            キャンセル
          </button>
          <button class="button primary" type="submit" disabled={busy || icon === saved}>
            {busy ? "処理中…" : "保存する"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
