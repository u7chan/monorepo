import { useState } from "preact/hooks";
import {
  addConnection,
  checkConnection,
  createConnection,
  deleteConnection,
  describeError,
  updateConnection,
  type CheckResult,
  type ConnectionView,
} from "../api";
import { formatDateTime, statusLabel, statusTone } from "../format";
import { useAction } from "../use-action";
import { ConfirmDialog, Dialog, FormError } from "./Dialog";
import { Icon } from "./Icon";
import { PanelHead } from "./PanelHead";

type CheckState = CheckResult | { error: string } | "checking";
type OpenDialog = { type: "add" } | { type: "edit" | "delete"; connection: ConnectionView };

export function ConnectionsPanel(props: {
  connections: ConnectionView[];
  reload: () => Promise<void>;
  notify: (message: string) => void;
  onError: (error: unknown) => void;
}) {
  const [checks, setChecks] = useState<Record<string, CheckState>>({});
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const close = () => setDialog(null);

  const finish = async (message: string) => {
    await props.reload();
    close();
    props.notify(message);
  };

  const check = async (id: string) => {
    setChecks((current) => ({ ...current, [id]: "checking" }));

    try {
      const result = await checkConnection(id);
      setChecks((current) => ({ ...current, [id]: result }));
    } catch (error) {
      setChecks((current) => ({ ...current, [id]: { error: describeError(error) } }));
    }
  };

  return (
    <section class="panel">
      <PanelHead
        title="接続先"
        description="1 つの接続先が u7agent の 1 会話に対応します。"
        action={{ label: "接続先を追加", onClick: () => setDialog({ type: "add" }) }}
      />

      {props.connections.length === 0 ? (
        <div class="empty">
          <Icon name="connection" />
          <h2>接続先はまだありません</h2>
          <p class="muted">u7agent の会話を登録すると、API キーを発行できます。</p>
        </div>
      ) : (
        <ul class="list">
          {props.connections.map((connection) => (
            <li key={connection.id} class="item">
              <div class="item-main">
                <h2>{connection.name}</h2>
                <p class="sub">{formatDateTime(connection.createdAt)} に登録</p>
              </div>
              <dl class="facts">
                <div>
                  <dt>会話</dt>
                  <dd class="mono">{connection.sessionId}</dd>
                </div>
                <div>
                  <dt>スペース</dt>
                  <dd class="mono">{connection.spaceId}</dd>
                </div>
                <div>
                  <dt>キー</dt>
                  <dd>{connection.keyCount} 件</dd>
                </div>
              </dl>
              <div class="item-status" aria-live="polite">
                <CheckSummary state={checks[connection.id]} />
              </div>
              <div class="item-actions">
                <button
                  class="button"
                  type="button"
                  disabled={checks[connection.id] === "checking"}
                  onClick={() => void check(connection.id)}
                >
                  <Icon name="pulse" />
                  疎通確認
                </button>
                <button class="button" type="button" onClick={() => setDialog({ type: "edit", connection })}>
                  <Icon name="edit" />
                  編集
                </button>
                <button class="button danger" type="button" onClick={() => setDialog({ type: "delete", connection })}>
                  <Icon name="trash" />
                  削除
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {dialog?.type === "add" ? (
        <AddDialog key="add" onClose={close} onDone={() => finish("接続先を登録しました。")} onError={props.onError} />
      ) : null}
      {dialog?.type === "edit" ? (
        <EditDialog
          key="edit"
          connection={dialog.connection}
          onClose={close}
          onDone={() => finish("名前を変更しました。")}
          onError={props.onError}
        />
      ) : null}
      {dialog?.type === "delete" ? (
        <ConfirmDialog
          key="delete"
          title={`「${dialog.connection.name}」を削除しますか？`}
          description="紐づく API キーと実行履歴も削除されます。元に戻せません。"
          confirmLabel="削除する"
          onClose={close}
          onError={props.onError}
          onConfirm={async () => {
            await deleteConnection(dialog.connection.id);
            await finish("接続先を削除しました。");
          }}
        />
      ) : null}
    </section>
  );
}

function CheckSummary(props: { state: CheckState | undefined }) {
  const { state } = props;

  if (state === undefined) {
    return <span class="sub">疎通は未確認</span>;
  }

  if (state === "checking") {
    return <span class="sub">確認中…</span>;
  }

  if ("error" in state) {
    return (
      <>
        <span class="badge error">接続エラー</span>
        <p class="sub">{state.error}</p>
      </>
    );
  }

  return (
    <>
      <span class={`badge ${statusTone(state.status)}`}>{statusLabel(state.status)}</span>
      <p class="sub">
        {state.title ?? "無題"}（待ち {state.queueDepth} 件）
      </p>
    </>
  );
}

function AddDialog(props: { onClose: () => void; onDone: () => Promise<void>; onError: (error: unknown) => void }) {
  const [mode, setMode] = useState<"url" | "create">("url");
  const [name, setName] = useState("");
  const [sessionUrl, setSessionUrl] = useState("");
  const [origin, setOrigin] = useState("");
  const [spaceId, setSpaceId] = useState("default");
  const { busy, error, run } = useAction(props.onError);

  const submit = (event: Event) => {
    event.preventDefault();
    void run(async () => {
      if (mode === "url") {
        await addConnection(name, sessionUrl);
      } else {
        await createConnection(name, origin, spaceId);
      }

      await props.onDone();
    });
  };

  return (
    <Dialog title="接続先を追加" dismissible={!busy} onClose={props.onClose}>
      <form class="form" onSubmit={submit}>
        <fieldset class="segmented">
          <legend class="visually-hidden">登録方法</legend>
          <label>
            <input type="radio" name="mode" checked={mode === "url"} onChange={() => setMode("url")} />
            <span>会話 URL を貼る</span>
          </label>
          <label>
            <input type="radio" name="mode" checked={mode === "create"} onChange={() => setMode("create")} />
            <span>新しい会話を作る</span>
          </label>
        </fieldset>
        <label class="field">
          <span>名前</span>
          <input
            value={name}
            maxLength={64}
            required
            placeholder="例: 開発機の調査用"
            onInput={(event) => setName(event.currentTarget.value)}
          />
        </label>
        {mode === "url" ? (
          <label key="url" class="field">
            <span>会話 URL</span>
            <input
              type="url"
              value={sessionUrl}
              required
              placeholder="https://agent.example.com/s/…"
              onInput={(event) => setSessionUrl(event.currentTarget.value)}
            />
            <small>u7agent で会話を開いたときの URL をそのまま貼り付けます。</small>
          </label>
        ) : (
          <>
            <label key="origin" class="field">
              <span>u7agent の origin</span>
              <input
                type="url"
                value={origin}
                required
                placeholder="https://agent.example.com"
                onInput={(event) => setOrigin(event.currentTarget.value)}
              />
            </label>
            <label key="space" class="field">
              <span>スペース ID</span>
              <input
                value={spaceId}
                placeholder="default"
                autocapitalize="none"
                spellcheck={false}
                onInput={(event) => setSpaceId(event.currentTarget.value)}
              />
            </label>
          </>
        )}
        <FormError message={error} />
        <div class="dialog-actions">
          <button class="button" type="button" disabled={busy} onClick={props.onClose}>
            キャンセル
          </button>
          <button class="button primary" type="submit" disabled={busy}>
            {busy ? "処理中…" : mode === "url" ? "登録する" : "作成して登録する"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function EditDialog(props: {
  connection: ConnectionView;
  onClose: () => void;
  onDone: () => Promise<void>;
  onError: (error: unknown) => void;
}) {
  const [name, setName] = useState(props.connection.name);
  const { busy, error, run } = useAction(props.onError);

  const submit = (event: Event) => {
    event.preventDefault();
    void run(async () => {
      await updateConnection(props.connection.id, name);
      await props.onDone();
    });
  };

  return (
    <Dialog title="接続先の名前を変更" dismissible={!busy} onClose={props.onClose}>
      <form class="form" onSubmit={submit}>
        <label class="field">
          <span>名前</span>
          <input value={name} maxLength={64} required onInput={(event) => setName(event.currentTarget.value)} />
          <small>会話を変えるときは、新しい接続先を登録してキーを発行し直してください。</small>
        </label>
        <FormError message={error} />
        <div class="dialog-actions">
          <button class="button" type="button" disabled={busy} onClick={props.onClose}>
            キャンセル
          </button>
          <button class="button primary" type="submit" disabled={busy}>
            {busy ? "保存中…" : "保存"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
