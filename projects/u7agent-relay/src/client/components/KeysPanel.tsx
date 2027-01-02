import { useState } from "preact/hooks";
import { createKey, deleteKey, revokeKey, type ConnectionView, type KeyView } from "../api";
import { formatDateTime, formatRelative } from "../format";
import { useAction } from "../use-action";
import { ConfirmDialog, Dialog, FormError } from "./Dialog";
import { Icon } from "./Icon";
import { IconDialog, IconField, KeyAvatar } from "./KeyIcon";
import { PanelHead } from "./PanelHead";

type OpenDialog =
  | { type: "create" }
  | { type: "token"; name: string; token: string }
  | { type: "revoke" | "delete" | "icon"; key: KeyView };

export function KeysPanel(props: {
  connections: ConnectionView[];
  keys: KeyView[];
  reload: () => Promise<void>;
  notify: (message: string) => void;
  onError: (error: unknown) => void;
}) {
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const close = () => setDialog(null);

  const connectionName = (id: string): string =>
    props.connections.find((connection) => connection.id === id)?.name ?? "削除済みの接続先";

  const finish = async (message: string) => {
    await props.reload();
    close();
    props.notify(message);
  };

  return (
    <section class="panel">
      <PanelHead
        title="API キー"
        description="外部クライアントは Bearer トークンとして送ります。"
        {...(props.connections.length > 0
          ? { action: { label: "キーを発行", onClick: () => setDialog({ type: "create" }) } }
          : {})}
      />

      {props.keys.length === 0 ? (
        <div class="empty">
          <Icon name="key" />
          <h2>API キーはまだありません</h2>
          {props.connections.length === 0 ? (
            <>
              <p class="muted">キーは接続先に紐づきます。先に接続先を登録してください。</p>
              <a class="button" href="#connections">
                接続先を開く
              </a>
            </>
          ) : (
            <p class="muted">キーを発行すると、外部クライアントから投稿できます。</p>
          )}
        </div>
      ) : (
        <ul class="list">
          {props.keys.map((key) => (
            <li key={key.id} class={key.revokedAt === null ? "item" : "item inactive"}>
              <div class="item-main with-avatar">
                <KeyAvatar src={key.iconUrl} />
                <div>
                  <h2>{key.name}</h2>
                  <p class="sub">{formatDateTime(key.createdAt)} に発行</p>
                </div>
              </div>
              <dl class="facts">
                <div>
                  <dt>接続先</dt>
                  <dd>{connectionName(key.connectionId)}</dd>
                </div>
                <div>
                  <dt>先頭</dt>
                  <dd class="mono">{key.prefix}…</dd>
                </div>
                <div>
                  <dt>最終使用</dt>
                  <dd>{key.lastUsedAt === null ? "未使用" : formatRelative(key.lastUsedAt)}</dd>
                </div>
              </dl>
              <div class="item-status">
                {key.revokedAt === null ? <span class="badge ok">有効</span> : <span class="badge neutral">失効</span>}
                {key.iconUploaded ? null : <span class="badge warn">アイコン未反映</span>}
              </div>
              <div class="item-actions">
                <button class="button" type="button" onClick={() => setDialog({ type: "icon", key })}>
                  <Icon name="image" />
                  アイコン
                </button>
                {key.revokedAt === null ? (
                  <button class="button" type="button" onClick={() => setDialog({ type: "revoke", key })}>
                    <Icon name="block" />
                    失効
                  </button>
                ) : null}
                <button class="button danger" type="button" onClick={() => setDialog({ type: "delete", key })}>
                  <Icon name="trash" />
                  削除
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {dialog?.type === "create" ? (
        <CreateDialog
          key="create"
          connections={props.connections}
          onClose={close}
          onError={props.onError}
          onCreated={(name, token) => {
            setDialog({ type: "token", name, token });
            void props.reload();
          }}
        />
      ) : null}
      {dialog?.type === "token" ? (
        <TokenDialog key="token" name={dialog.name} token={dialog.token} onClose={close} />
      ) : null}
      {dialog?.type === "icon" ? (
        <IconDialog key="icon" target={dialog.key} onClose={close} onDone={finish} onError={props.onError} />
      ) : null}
      {dialog?.type === "revoke" ? (
        <ConfirmDialog
          key="revoke"
          title={`「${dialog.key.name}」を失効させますか？`}
          description="このキーを使う外部クライアントは即座に 401 になります。元に戻せません。"
          confirmLabel="失効させる"
          onClose={close}
          onError={props.onError}
          onConfirm={async () => {
            await revokeKey(dialog.key.id);
            await finish("キーを失効させました。");
          }}
        />
      ) : null}
      {dialog?.type === "delete" ? (
        <ConfirmDialog
          key="delete"
          title={`「${dialog.key.name}」を削除しますか？`}
          description="このキーは使えなくなり、実行履歴のキー名は「削除済み」になります。元に戻せません。"
          confirmLabel="削除する"
          onClose={close}
          onError={props.onError}
          onConfirm={async () => {
            await deleteKey(dialog.key.id);
            await finish("キーを削除しました。");
          }}
        />
      ) : null}
    </section>
  );
}

function CreateDialog(props: {
  connections: ConnectionView[];
  onClose: () => void;
  onCreated: (name: string, token: string) => void;
  onError: (error: unknown) => void;
}) {
  const [name, setName] = useState("");
  const [icon, setIcon] = useState<string | null>(null);
  const [connectionId, setConnectionId] = useState(props.connections[0]?.id ?? "");
  const { busy, error, run } = useAction(props.onError);

  const submit = (event: Event) => {
    event.preventDefault();
    void run(async () => {
      const result = await createKey(name, connectionId, icon);
      props.onCreated(result.key.name, result.token);
    });
  };

  return (
    <Dialog title="API キーを発行" dismissible={!busy} onClose={props.onClose}>
      <form class="form" onSubmit={submit}>
        <label class="field">
          <span>名前</span>
          <input
            value={name}
            maxLength={64}
            required
            placeholder="例: Muse"
            onInput={(event) => setName(event.currentTarget.value)}
          />
        </label>
        <label class="field">
          <span>接続先</span>
          <select value={connectionId} onChange={(event) => setConnectionId(event.currentTarget.value)}>
            {props.connections.map((connection) => (
              <option key={connection.id} value={connection.id}>
                {connection.name}
              </option>
            ))}
          </select>
          <small>発行したキーの接続先は後から変えられません。</small>
        </label>
        <IconField value={icon} disabled={busy} onChange={setIcon} />
        <FormError message={error} />
        <div class="dialog-actions">
          <button class="button" type="button" disabled={busy} onClick={props.onClose}>
            キャンセル
          </button>
          <button class="button primary" type="submit" disabled={busy}>
            {busy ? "発行中…" : "発行する"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function TokenDialog(props: { name: string; token: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.token);
      setCopied(true);
      setError(null);
    } catch {
      setError("コピーできませんでした。キーを長押しまたは選択してコピーしてください。");
    }
  };

  return (
    <Dialog title="キーを発行しました" dismissible={false} onClose={props.onClose}>
      <p>
        「{props.name}」のキーです。<strong>閉じると再表示できません。</strong>
        先にクライアントへ設定してください。
      </p>
      <code class="token">{props.token}</code>
      <button class="button primary block" type="button" onClick={() => void copy()}>
        <Icon name={copied ? "check" : "copy"} />
        <span aria-live="polite">{copied ? "コピーしました" : "キーをコピー"}</span>
      </button>
      <FormError message={error} />
      <button class="button block" type="button" onClick={props.onClose}>
        控えたので閉じる
      </button>
    </Dialog>
  );
}
