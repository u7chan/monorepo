import { useCallback, useEffect, useState } from "preact/hooks";
import {
  ApiError,
  describeError,
  fetchSession,
  fetchState,
  logout as logoutRequest,
  type SessionState,
  type StatePayload,
} from "./api";
import { Icon, type IconName } from "./components/Icon";
import { ConnectionsPanel } from "./components/ConnectionsPanel";
import { KeysPanel } from "./components/KeysPanel";
import { LoginScreen } from "./components/LoginScreen";
import { RunsPanel } from "./components/RunsPanel";

type Tab = "connections" | "keys" | "runs";

const TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: "connections", label: "接続先", icon: "connection" },
  { id: "keys", label: "API キー", icon: "key" },
  { id: "runs", label: "実行履歴", icon: "history" },
];

const TOAST_MS = 4000;

function readTab(): Tab {
  return TABS.find((tab) => tab.id === location.hash.slice(1))?.id ?? "connections";
}

export function App() {
  const [session, setSession] = useState<SessionState | null>(null);
  const [payload, setPayload] = useState<StatePayload | null>(null);
  const [tab, setTab] = useState<Tab>(readTab);
  const [message, setMessage] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const onFailure = useCallback((error: unknown) => {
    setMessage(describeError(error));

    if (error instanceof ApiError && error.status === 401) {
      setSession({ state: "unauthenticated", version: "" });
      setPayload(null);
    }
  }, []);

  const notify = useCallback((text: string) => setToast({ text }), []);

  const reload = useCallback(async () => {
    try {
      setPayload(await fetchState());
      setMessage(null);
    } catch (error) {
      onFailure(error);
    }
  }, [onFailure]);

  const bootstrap = useCallback(async () => {
    setMessage(null);

    try {
      const next = await fetchSession();
      setSession(next);

      if (next.state === "authenticated") {
        setPayload(await fetchState());
      }
    } catch (error) {
      setMessage(describeError(error));
    }
  }, []);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    const handleHashChange = () => {
      setTab(readTab());
      window.scrollTo(0, 0);
    };

    window.addEventListener("hashchange", handleHashChange);

    return () => window.removeEventListener("hashchange", handleHashChange);
  }, []);

  useEffect(() => {
    if (!toast) {
      return;
    }

    const timer = setTimeout(() => setToast(null), TOAST_MS);

    return () => clearTimeout(timer);
  }, [toast]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await reload();
    setRefreshing(false);
  };

  const handleLogout = async () => {
    setBusy(true);

    try {
      await logoutRequest();
    } catch {
      // 失敗しても画面はログインへ戻す。cookie の破棄はサーバー側でも行う。
    } finally {
      setBusy(false);
      setSession({ state: "unauthenticated", version: session?.version ?? "" });
      setPayload(null);
      setToast(null);
      location.hash = "";
    }
  };

  if (!session) {
    return (
      <main class="login">
        {message ? <LoadError message={message} onRetry={bootstrap} /> : <p class="muted">読み込み中…</p>}
      </main>
    );
  }

  if (session.state === "misconfigured") {
    return (
      <main class="login">
        <section class="card login-card">
          <h1 class="login-title">設定を確認してください</h1>
          <p class="muted">
            PIN ハッシュ（<span class="mono">pin-hash</span>）またはセッション鍵（
            <span class="mono">session-key</span>）を読めません。データディレクトリを確認してください。
          </p>
          <p class="muted">
            {
              "PIN を再設定する場合は、この 2 ファイルを退避してから再読み込みしてください。状態が変わらない場合は中継サーバーを再起動してください。接続先と API キーは "
            }
            <span class="mono">relay.sqlite</span>
            {" に残ります。"}
          </p>
        </section>
      </main>
    );
  }

  if (session.state !== "authenticated") {
    return (
      <LoginScreen
        mode={session.state === "setup_required" ? "setup" : "login"}
        notice={message}
        onSuccess={bootstrap}
      />
    );
  }

  const counts: Partial<Record<Tab, number>> = payload
    ? { connections: payload.connections.length, keys: payload.keys.length }
    : {};

  return (
    <div class="app">
      <header class="topbar">
        <div class="brand">
          <span class="brand-mark">
            <Icon name="connection" />
          </span>
          <span>
            <strong>u7agent Relay</strong>
            <span class="sub mono">{payload?.version ?? session.version}</span>
          </span>
        </div>
        <div class="topbar-actions">
          <button
            class="icon-button"
            type="button"
            aria-label="更新"
            title="更新"
            aria-busy={refreshing}
            disabled={refreshing}
            onClick={() => void handleRefresh()}
          >
            <Icon name="refresh" />
          </button>
          <button
            class="icon-button"
            type="button"
            aria-label="ログアウト"
            title="ログアウト"
            disabled={busy}
            onClick={() => void handleLogout()}
          >
            <Icon name="logout" />
          </button>
        </div>
      </header>

      <nav class="nav" aria-label="メイン">
        {TABS.map(({ id, label, icon }) => (
          <a key={id} href={`#${id}`} aria-current={tab === id ? "page" : undefined}>
            <Icon name={icon} />
            <span>{label}</span>
            {counts[id] === undefined ? null : <span class="nav-count">{counts[id]}</span>}
          </a>
        ))}
      </nav>

      <main class="content">
        {message && payload ? (
          <div class="banner" role="alert">
            <span>{message}</span>
            <button class="icon-button" type="button" aria-label="閉じる" onClick={() => setMessage(null)}>
              <Icon name="close" />
            </button>
          </div>
        ) : null}

        {!payload ? (
          message ? (
            <LoadError message={message} onRetry={bootstrap} />
          ) : (
            <p class="muted">読み込み中…</p>
          )
        ) : tab === "connections" ? (
          <ConnectionsPanel connections={payload.connections} reload={reload} notify={notify} onError={onFailure} />
        ) : tab === "keys" ? (
          <KeysPanel
            connections={payload.connections}
            keys={payload.keys}
            reload={reload}
            notify={notify}
            onError={onFailure}
          />
        ) : (
          <RunsPanel connections={payload.connections} runs={payload.runs} />
        )}
      </main>

      <div class="toast-region" role="status">
        {toast ? (
          <p class="toast">
            <Icon name="check" />
            {toast.text}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function LoadError(props: { message: string; onRetry: () => Promise<void> }) {
  return (
    <div class="empty" role="alert">
      <h2>読み込めませんでした</h2>
      <p class="muted">{props.message}</p>
      <button class="button" type="button" onClick={() => void props.onRetry()}>
        再読み込み
      </button>
    </div>
  );
}
