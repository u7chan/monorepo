import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { DEFAULT_FETCH_INTERVAL_MINUTES, FETCH_INTERVAL_PROVIDERS } from "../shared/fetch-interval";
import { MAX_OPENCODE_ACCOUNTS } from "../shared/opencode-account";
import logo from "./assets/logo.png";
import {
  type ClaudeRefreshMode,
  type ClaudeRefreshOutcome,
  type CodexAuthState,
  type CodexProbeConfig,
  type GeminiLogoutOutcome,
  type GeminiRefreshMode,
  type GeminiRefreshOutcome,
  type OpenCodeAccount,
  type OpenCodeAccountInput,
  type OpenCodeAccountPatch,
  type FetchIntervals,
  type ProbeCatalog,
  type ProbeCheckOutcome,
  type UsagePayload,
  type UsageSource,
  cancelCodexLogin,
  checkCodex,
  checkOpenCodeAccount,
  clearCodexProbe,
  createOpenCodeAccount,
  deleteOpenCodeAccount,
  fetchCodexAuth,
  fetchCodexProbe,
  fetchFetchIntervals,
  fetchOpenCodeAccounts,
  fetchProbeModels,
  fetchSession,
  fetchUsage,
  logout,
  logoutClaude,
  logoutCodex,
  logoutGemini,
  refreshClaudeUsage,
  refreshCodexUsage,
  refreshGeminiUsage,
  refreshOpenCodeAccount,
  respondCodexLogin,
  saveCodexProbe,
  saveFetchInterval,
  startCodexLogin,
  updateOpenCodeAccount,
} from "./api";
import { ClaudeCard } from "./components/ClaudeCard";
import { ClaudeSettingsPanel } from "./components/ClaudeSettingsPanel";
import { CodexCard } from "./components/CodexCard";
import { FetchIntervalForm } from "./components/FetchIntervalForm";
import { GeminiCard } from "./components/GeminiCard";
import { GeminiSettingsPanel } from "./components/GeminiSettingsPanel";
import { LoginScreen } from "./components/LoginScreen";
import { Modal } from "./components/Modal";
import { OpenCodeAccountCard } from "./components/OpenCodeAccountCard";
import { OpenCodeAccountForm, type OpenCodeAccountActions } from "./components/OpenCodeAccountForm";
import { OverflowMenu, type MenuItem } from "./components/OverflowMenu";
import { ProbeSettingsForm } from "./components/ProbeSettingsForm";
import { ProviderGlyph } from "./components/ProviderIcon";
import { SessionExpiryBanner } from "./components/SessionExpiryBanner";
import { ViewModeToggle } from "./components/ViewModeToggle";
import { showsClaudeCard } from "./lib/claude";
import { showsGeminiCard } from "./lib/gemini";
import { orderSources } from "./lib/order";
import { readProbeLoad } from "./lib/probe";
import { type ViewMode, browserStorage, readViewMode, writeViewMode } from "./lib/view-mode";
import { CLOCK_TICK_MS, expiryNotice } from "./time";

type View =
  | { kind: "loading" }
  | { kind: "unreachable" }
  | { kind: "login"; mode: "setup" | "login"; notice: string | null }
  | { kind: "dashboard"; expiresAt: number };

type AccountsState = { status: "loading" | "ok" | "unavailable"; accounts: OpenCodeAccount[] };

export function App() {
  const [view, setView] = useState<View>({ kind: "loading" });

  const load = useCallback(async () => {
    try {
      const session = await fetchSession();

      if (session.state === "authenticated") {
        setView({ kind: "dashboard", expiresAt: session.expiresAt });

        return;
      }

      setView({
        kind: "login",
        mode: session.state === "setup_required" ? "setup" : "login",
        notice: null,
      });
    } catch {
      setView({ kind: "unreachable" });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const showLogin = useCallback((notice: string | null) => {
    setView({ kind: "login", mode: "login", notice });
  }, []);
  const handleUnauthorized = useCallback(
    () => showLogin("セッションが切れました。もう一度 PIN を入力してください。"),
    [showLogin],
  );
  const handleRelogin = useCallback(() => showLogin("PIN を再入力すると 30 日間延長されます。"), [showLogin]);

  // ダッシュボードはヘッダーにメニューを持つため、レイアウトごと自分で描く。
  if (view.kind === "dashboard") {
    return (
      <Dashboard
        expiresAt={view.expiresAt}
        onUnauthorized={handleUnauthorized}
        onRelogin={handleRelogin}
        onLoggedOut={load}
      />
    );
  }

  let content;

  switch (view.kind) {
    case "loading":
      content = <p class="up-caption">読み込み中…</p>;
      break;
    case "unreachable":
      content = (
        <section class="up-card">
          <h1 class="up-heading">接続できません</h1>
          <p class="up-caption">サーバーに到達できませんでした。ページを再読み込みしてください。</p>
        </section>
      );
      break;
    case "login":
      content = <LoginScreen mode={view.mode} notice={view.notice} onSuccess={load} />;
      break;
  }

  return <Layout>{content}</Layout>;
}

function Layout(props: { children: ComponentChildren; tools?: ComponentChildren; menu?: ComponentChildren }) {
  return (
    <>
      <header class="up-header">
        <span class="up-brand">
          <img class="up-brand-logo" src={logo} width={32} height={32} alt="" />
          <span>Usage</span>
        </span>
        <span class="up-caption">Codex / Claude / Gemini / OpenCode Go</span>
        {props.tools || props.menu ? (
          <div class="up-header-actions">
            {props.tools}
            {props.menu}
          </div>
        ) : null}
      </header>
      <main class="up-main">{props.children}</main>
      <footer class="up-footer">
        <span class="up-caption">利用枠の確認と最小プロンプトの送信</span>
      </footer>
    </>
  );
}

function Dashboard(props: {
  expiresAt: number;
  onUnauthorized: () => void;
  onRelogin: () => void;
  onLoggedOut: () => void | Promise<void>;
}) {
  const [usage, setUsage] = useState<UsagePayload | null>(null);
  // 初回取得の開始前に、保存済みの値を一瞬「更新停止」と出さない。
  const [geminiRefreshing, setGeminiRefreshing] = useState(true);
  const [codex, setCodex] = useState<CodexAuthState | null>(null);
  const [accounts, setAccounts] = useState<AccountsState>({ status: "loading", accounts: [] });
  const [probe, setProbe] = useState<CodexProbeConfig | null>(null);
  const [catalog, setCatalog] = useState<ProbeCatalog | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  const [adding, setAdding] = useState(false);
  const [configuring, setConfiguring] = useState(false);
  const [configuringIntervals, setConfiguringIntervals] = useState(false);
  const [fetchIntervals, setFetchIntervals] = useState<FetchIntervals | null>(null);
  const [fetchIntervalsFailed, setFetchIntervalsFailed] = useState(false);
  // Claude のカードが無いときだけ、全体メニューから同じ操作を開く。
  const [configuringClaude, setConfiguringClaude] = useState(false);
  const [configuringGemini, setConfiguringGemini] = useState(false);
  // カードが消える操作の結果は、カードの中に出せない。
  const [pageNotice, setPageNotice] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>(() => readViewMode(browserStorage()));
  const changeViewMode = useCallback((mode: ViewMode) => {
    setViewMode(mode);
    writeViewMode(browserStorage(), mode);
  }, []);
  // 保存・削除より前に始まった GET の応答で、確定済みの一覧・カードを巻き戻さないための世代。
  const accountsGeneration = useRef(0);
  const usageGeneration = useRef(0);
  const intervalsGeneration = useRef(0);
  const geminiRefreshCount = useRef(0);

  // 「あと N 日」と期限バナーを操作なしでも進める。
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), CLOCK_TICK_MS);

    return () => clearInterval(timer);
  }, []);

  const { onLoggedOut, onUnauthorized } = props;

  const loadUsage = useCallback(async () => {
    usageGeneration.current += 1;

    const generation = usageGeneration.current;
    const result = await fetchUsage();

    // 一覧と同じく、操作より前の応答は捨てる。後着で削除済みのカードが戻らないようにする。
    if (generation !== usageGeneration.current) {
      return;
    }

    if (result && "unauthorized" in result) {
      onUnauthorized();

      return;
    }

    if (result) {
      setUsage(result);
    }
  }, [onUnauthorized]);

  const loadCodex = useCallback(async () => {
    const result = await fetchCodexAuth();

    if (result && "unauthorized" in result) {
      onUnauthorized();

      return;
    }

    if (result) {
      setCodex(result);
    }
  }, [onUnauthorized]);

  const loadAccounts = useCallback(async () => {
    accountsGeneration.current += 1;

    const generation = accountsGeneration.current;

    try {
      const result = await fetchOpenCodeAccounts();

      if (generation !== accountsGeneration.current) {
        return;
      }

      if (result && "unauthorized" in result) {
        onUnauthorized();

        return;
      }

      // 一度でも一覧を読めていれば、再取得の失敗で「未登録」に戻さない。
      setAccounts((current) =>
        result
          ? { status: "ok", accounts: result }
          : { status: current.status === "ok" ? "ok" : "unavailable", accounts: current.accounts },
      );
    } catch {
      if (generation !== accountsGeneration.current) {
        return;
      }

      setAccounts((current) => ({
        status: current.status === "ok" ? "ok" : "unavailable",
        accounts: current.accounts,
      }));
    }
  }, [onUnauthorized]);

  useEffect(() => {
    void loadUsage();

    const timer = setInterval(() => void loadUsage(), 60_000);

    return () => clearInterval(timer);
  }, [loadUsage]);

  const loadProbe = useCallback(async () => {
    try {
      const [config, models] = await Promise.all([fetchCodexProbe(), fetchProbeModels()]);
      const outcome = readProbeLoad(config, models);

      if (outcome.kind === "unauthorized") {
        onUnauthorized();

        return;
      }

      if (outcome.kind === "failed") {
        return;
      }

      setProbe(outcome.codex);
      setCatalog(outcome.catalog);
    } catch {
      // 取得できないあいだは入口を出さない。設定そのものは server に残る。
    }
  }, [onUnauthorized]);

  const loadFetchIntervals = useCallback(async () => {
    intervalsGeneration.current += 1;

    const generation = intervalsGeneration.current;
    const result = await fetchFetchIntervals();

    // 開き直しで先に発行した要求が後から返っても、新しい応答を古い値で上書きしない。
    if (generation !== intervalsGeneration.current) {
      return;
    }

    if (result && "unauthorized" in result) {
      onUnauthorized();

      return;
    }

    setFetchIntervalsFailed(result === null);

    if (result) {
      setFetchIntervals(result);
    }
  }, [onUnauthorized]);

  useEffect(() => {
    void loadCodex();
    void loadProbe();
    void loadFetchIntervals();
  }, [loadCodex, loadProbe, loadFetchIntervals]);

  // アカウントの一覧は初回だけ取る。追加・削除・名前の変更のあとにだけ取り直す。
  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  /** 保存・削除のあとは一覧と利用枠を取り直す。片方が失敗しても操作の成否は変えない。 */
  const refreshAfterChange = useCallback(async () => {
    await Promise.allSettled([loadAccounts(), loadUsage()]);
  }, [loadAccounts, loadUsage]);

  const loginStatus = codex?.login?.status ?? null;

  // 進行中だけ 2 秒ごとに取り直す。終端に届いたら止める。
  useEffect(() => {
    if (loginStatus !== "running") {
      return;
    }

    const timer = setInterval(() => void loadCodex(), 2_000);

    return () => clearInterval(timer);
  }, [loginStatus, loadCodex]);

  // サインイン成功時は sampler が 1 回走っているので、カードをすぐ取り直す。
  useEffect(() => {
    if (loginStatus === "succeeded") {
      void loadUsage();
    }
  }, [loginStatus, loadUsage]);

  const startCodex = useCallback(async (): Promise<string | null> => {
    const outcome = await startCodexLogin();

    if (!outcome.ok) {
      return outcome.error;
    }

    setCodex(outcome.state);

    return null;
  }, []);

  const respondCodex = useCallback(
    async (value: string): Promise<string | null> => {
      const error = await respondCodexLogin(value);

      await loadCodex();

      return error;
    },
    [loadCodex],
  );

  const cancelCodex = useCallback(async (): Promise<void> => {
    await cancelCodexLogin();
    await loadCodex();
  }, [loadCodex]);

  const signOutCodex = useCallback(async (): Promise<boolean> => {
    const ok = await logoutCodex();

    await Promise.all([loadCodex(), loadUsage()]);

    return ok;
  }, [loadCodex, loadUsage]);

  const refreshCodex = useCallback(async (): Promise<boolean | null> => {
    const ok = await refreshCodexUsage();

    if (ok !== null && typeof ok === "object") {
      onUnauthorized();

      return null;
    }

    // 失敗しても、保存された error をカードへ出すために取り直す。
    await loadUsage();

    return ok;
  }, [loadUsage, onUnauthorized]);

  const refreshAccountUsage = useCallback(
    async (id: string): Promise<boolean | null> => {
      const ok = await refreshOpenCodeAccount(id);

      // 失敗しても、保存された error をカードへ出すために取り直す。
      await loadUsage();

      return ok;
    },
    [loadUsage],
  );

  // 取得を試したときだけ取り直す。15 分以内の自動要求は何も変えないので、通信を増やさない。
  const refreshClaude = useCallback(
    async (mode: ClaudeRefreshMode): Promise<ClaudeRefreshOutcome | null> => {
      setPageNotice(null);

      let outcome: Awaited<ReturnType<typeof refreshClaudeUsage>>;

      try {
        outcome = await refreshClaudeUsage(mode);
      } catch {
        return null;
      }

      if (outcome === null) {
        return null;
      }

      if ("unauthorized" in outcome) {
        onUnauthorized();

        return null;
      }

      if (outcome.state !== "skipped") {
        await loadUsage();
      }

      return outcome;
    },
    [loadUsage, onUnauthorized],
  );

  const refreshGemini = useCallback(
    async (mode: GeminiRefreshMode): Promise<GeminiRefreshOutcome | null> => {
      setPageNotice(null);
      geminiRefreshCount.current += 1;
      setGeminiRefreshing(true);

      try {
        const outcome = await refreshGeminiUsage(mode);

        if (outcome === null) {
          return null;
        }

        if ("unauthorized" in outcome) {
          onUnauthorized();

          return null;
        }

        if (outcome.state !== "skipped") {
          await loadUsage();
        }

        return outcome;
      } catch {
        return null;
      } finally {
        geminiRefreshCount.current -= 1;

        if (geminiRefreshCount.current === 0) {
          setGeminiRefreshing(false);
        }
      }
    },
    [loadUsage, onUnauthorized],
  );

  // 画面を開いたときと、タブが見える状態に戻ったときだけ取りに行く。開きっぱなしでは周期取得しない。
  useEffect(() => {
    void refreshClaude("auto");
    void refreshGemini("auto");

    const onVisibilityChange = (): void => {
      if (document.visibilityState === "visible") {
        void refreshClaude("auto");
        void refreshGemini("auto");
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [refreshClaude, refreshGemini]);

  // 資格情報はサーバーの CLI が破棄する。カードは /api/usage の読み直しで消える。
  const signOutClaude = useCallback(async (): Promise<boolean> => {
    let ok = false;

    try {
      ok = await logoutClaude();
    } catch {
      ok = false;
    }

    if (!ok) {
      return false;
    }

    setPageNotice("Claude からログアウトしました。");
    await loadUsage();

    return true;
  }, [loadUsage]);

  // token の削除は進行中の取得を待つため時間がかかる。完了したときだけカードが消える。
  const signOutGemini = useCallback(async (): Promise<GeminiLogoutOutcome> => {
    let outcome: GeminiLogoutOutcome;

    try {
      outcome = await logoutGemini();
    } catch {
      outcome = "failed";
    }

    if (outcome === "done") {
      setPageNotice("Gemini からログアウトしました。");
      await loadUsage();
    }

    return outcome;
  }, [loadUsage]);

  const createAccount = useCallback(
    async (input: OpenCodeAccountInput): Promise<string | null> => {
      let outcome: Awaited<ReturnType<typeof createOpenCodeAccount>>;

      try {
        outcome = await createOpenCodeAccount(input);
      } catch {
        return "unavailable";
      }

      if (!outcome.ok) {
        if (outcome.error === "unauthorized") {
          onUnauthorized();
        }

        return outcome.error;
      }

      await refreshAfterChange();

      return null;
    },
    [onUnauthorized, refreshAfterChange],
  );

  const updateAccount = useCallback(
    async (id: string, patch: OpenCodeAccountPatch): Promise<string | null> => {
      let outcome: Awaited<ReturnType<typeof updateOpenCodeAccount>>;

      try {
        outcome = await updateOpenCodeAccount(id, patch);
      } catch {
        return "unavailable";
      }

      if (!outcome.ok) {
        if (outcome.error === "unauthorized") {
          onUnauthorized();
        }

        return outcome.error;
      }

      await refreshAfterChange();

      return null;
    },
    [onUnauthorized, refreshAfterChange],
  );

  const removeAccount = useCallback(
    async (id: string): Promise<boolean> => {
      let ok = false;

      try {
        ok = await deleteOpenCodeAccount(id);
      } catch {
        ok = false;
      }

      await refreshAfterChange();

      return ok;
    },
    [refreshAfterChange],
  );

  // 変更した provider だけを順に保存する。どれかが失敗したらそこで止め、画面に理由を出す。
  const saveFetchIntervals = useCallback(
    async (next: FetchIntervals): Promise<string | null> => {
      if (fetchIntervals === null) {
        return "取得間隔を読み込めていません。メニューを開き直してください。";
      }

      let current = fetchIntervals;
      let error: string | null = null;

      for (const provider of FETCH_INTERVAL_PROVIDERS) {
        if (current[provider] === next[provider]) {
          continue;
        }

        const outcome = await saveFetchInterval(provider, Math.round(next[provider] / 60_000));

        if (!outcome.ok) {
          if (outcome.error === "unauthorized") {
            onUnauthorized();

            return "セッションが切れました。もう一度 PIN を入力してください。";
          }

          error =
            outcome.error === "invalid"
              ? "選べない間隔です。画面を読み直してください。"
              : "保存できませんでした。もう一度試してください。";

          break;
        }

        current = outcome.intervals;
        setFetchIntervals(outcome.intervals);
      }

      // 途中で失敗しても、保存できた provider の次回予定は変わっている。カードのバーと文言を取り直す。
      await loadUsage();

      return error;
    },
    [fetchIntervals, loadUsage, onUnauthorized],
  );

  const saveProbe = useCallback(
    async (config: CodexProbeConfig): Promise<string | null> => {
      const outcome = await saveCodexProbe(config);

      if (!outcome.ok) {
        if (outcome.error === "unauthorized") {
          onUnauthorized();
        }

        return outcome.error;
      }

      setProbe(outcome.value);

      return null;
    },
    [onUnauthorized],
  );

  const clearProbe = useCallback(async (): Promise<string | null> => {
    const outcome = await clearCodexProbe();

    if (!outcome.ok) {
      if (outcome.error === "unauthorized") {
        onUnauthorized();
      }

      return outcome.error;
    }

    setProbe(null);

    return null;
  }, [onUnauthorized]);

  const startCodexWindow = useCallback(async (): Promise<ProbeCheckOutcome> => {
    const outcome = await checkCodex();

    if (!outcome.ok && outcome.error === "unauthorized") {
      onUnauthorized();

      return outcome;
    }

    // 送信で窓が動いたかは分からない。取得できたときだけリセット時刻が出る。
    void loadUsage();
    void loadCodex();

    return outcome;
  }, [loadCodex, loadUsage, onUnauthorized]);

  const checkAccount = useCallback(
    async (id: string): Promise<ProbeCheckOutcome> => {
      const outcome = await checkOpenCodeAccount(id);

      if (!outcome.ok && outcome.error === "unauthorized") {
        onUnauthorized();
      }

      return outcome;
    },
    [onUnauthorized],
  );

  const signOut = useCallback(async (): Promise<void> => {
    await logout();
    await onLoggedOut();
  }, [onLoggedOut]);

  const expiry = expiryNotice(props.expiresAt, clock);
  const claudeSource = usage?.sources.find((source) => source.provider === "claude") ?? null;
  const claudeCardHidden = claudeSource !== null && !showsClaudeCard(claudeSource);
  const geminiSource = usage?.sources.find((source) => source.provider === "gemini") ?? null;
  const geminiCardHidden = geminiSource !== null && !showsGeminiCard(geminiSource);
  // カードが無いあいだは、同じ操作の入口を全体メニューに出す。
  const sources = orderSources(usage?.sources ?? placeholderSources(accounts.accounts)).filter(
    (source) =>
      (source.provider !== "claude" || showsClaudeCard(source)) &&
      (source.provider !== "gemini" || showsGeminiCard(source)),
  );
  const codexActions = {
    onStart: startCodex,
    onRespond: respondCodex,
    onCancel: cancelCodex,
    onLogout: signOutCodex,
  };
  const openCodeActions: OpenCodeAccountActions = {
    onCreate: createAccount,
    onUpdate: updateAccount,
    onDelete: removeAccount,
  };
  const atLimit = accounts.accounts.length >= MAX_OPENCODE_ACCOUNTS;
  const menu: MenuItem[] = [
    {
      label: atLimit ? `アカウントを追加（上限 ${MAX_OPENCODE_ACCOUNTS} 件）` : "アカウントを追加",
      onSelect: () => setAdding(true),
      disabled: atLimit,
    },
    {
      label: "取得間隔",
      onSelect: () => {
        setConfiguringIntervals(true);
        // 開いた時点の値を必ず読み直す。古い値のまま保存して、他の端末の設定を上書きしないため。
        setFetchIntervals(null);
        setFetchIntervalsFailed(false);
        void loadFetchIntervals();
      },
    },
    // カードが出ている間はメニューと役割が重複するので出さない。
    ...(claudeCardHidden
      ? [
          {
            label: "Claude",
            onSelect: () => {
              setPageNotice(null);
              setConfiguringClaude(true);
            },
          },
        ]
      : []),
    ...(geminiCardHidden
      ? [
          {
            label: "Gemini",
            onSelect: () => {
              setPageNotice(null);
              setConfiguringGemini(true);
            },
          },
        ]
      : []),
    {
      label: "ステータス",
      items: [
        {
          label: "Codex",
          href: "https://status.openai.com/",
          icon: <ProviderGlyph class="up-menu-item-icon" provider="codex" />,
        },
        {
          label: "Claude",
          href: "https://status.claude.com/",
          icon: <ProviderGlyph class="up-menu-item-icon" provider="claude" />,
        },
        {
          label: "OpenCode",
          href: "https://opencode.ai/status/",
          icon: <ProviderGlyph class="up-menu-item-icon" provider="opencode-go" />,
        },
      ],
    },
    { label: "ログアウト", onSelect: () => void signOut(), danger: true },
  ];

  // 接続を確認してカードが出せる状態になったら、モーダルからカードへ切り替える。
  useEffect(() => {
    if (configuringClaude && claudeSource !== null && showsClaudeCard(claudeSource)) {
      setConfiguringClaude(false);
    }
  }, [claudeSource, configuringClaude]);

  useEffect(() => {
    if (configuringGemini && geminiSource !== null && showsGeminiCard(geminiSource)) {
      setConfiguringGemini(false);
    }
  }, [geminiSource, configuringGemini]);

  const compact = viewMode === "compact";

  return (
    <Layout
      tools={<ViewModeToggle mode={viewMode} onChange={changeViewMode} />}
      menu={<OverflowMenu label="メニュー" items={menu} />}
    >
      {expiry ? <SessionExpiryBanner remaining={expiry} onRelogin={props.onRelogin} /> : null}
      {pageNotice ? (
        <p class="up-page-status" role="status">
          {pageNotice}
        </p>
      ) : null}
      <div class="up-providers" data-density={viewMode}>
        {sources.map((source) => {
          if (source.provider === "codex") {
            return (
              <CodexCard
                key={source.id}
                source={source}
                now={clock}
                generatedAt={usage?.generatedAt ?? null}
                compact={compact}
                auth={codex}
                actions={codexActions}
                probe={probe}
                catalog={catalog}
                onConfigure={() => setConfiguring(true)}
                onCheck={startCodexWindow}
                onRefreshUsage={refreshCodex}
              />
            );
          }

          if (source.provider === "claude") {
            return (
              <ClaudeCard
                key={source.id}
                source={source}
                now={clock}
                generatedAt={usage?.generatedAt ?? null}
                compact={compact}
                onRefresh={() => refreshClaude("manual")}
                onLogout={signOutClaude}
                onUsageChanged={loadUsage}
                onUnauthorized={onUnauthorized}
              />
            );
          }

          if (source.provider === "gemini") {
            return (
              <GeminiCard
                key={source.id}
                source={source}
                now={clock}
                generatedAt={usage?.generatedAt ?? null}
                compact={compact}
                refreshing={geminiRefreshing}
                onRefresh={() => refreshGemini("manual")}
                onLogout={signOutGemini}
              />
            );
          }

          return (
            <OpenCodeAccountCard
              key={source.id}
              source={source}
              now={clock}
              generatedAt={usage?.generatedAt ?? null}
              compact={compact}
              actions={openCodeActions}
              account={accounts.accounts.find((candidate) => candidate.id === source.id) ?? null}
              models={catalog?.opencodeGo ?? []}
              onCheck={checkAccount}
              onRefreshUsage={refreshAccountUsage}
            />
          );
        })}
        {accounts.status === "ok" && accounts.accounts.length === 0 ? (
          <section class="up-card up-empty-provider">
            <h2 class="up-subheading">OpenCode Go</h2>
            <p class="up-caption">アカウントが未登録です。API キーを登録するとカードが増えます。</p>
            <button class="up-button" type="button" disabled={atLimit} onClick={() => setAdding(true)}>
              アカウントを追加
            </button>
          </section>
        ) : null}
      </div>
      {accounts.status === "unavailable" ? (
        <p class="up-caption">アカウントの一覧を取得できませんでした。ページを再読み込みしてください。</p>
      ) : null}
      {adding ? (
        <Modal title="OpenCode Go のアカウントを追加" onClose={() => setAdding(false)}>
          {(close) => (
            <OpenCodeAccountForm
              mode="create"
              models={catalog?.opencodeGo ?? []}
              onSubmit={createAccount}
              onClose={close}
            />
          )}
        </Modal>
      ) : null}
      {configuringIntervals ? (
        <Modal title="取得間隔" onClose={() => setConfiguringIntervals(false)}>
          {(close) =>
            fetchIntervals === null ? (
              <div class="up-form">
                <p
                  class={fetchIntervalsFailed ? "up-error" : "up-caption"}
                  role={fetchIntervalsFailed ? "alert" : undefined}
                >
                  {fetchIntervalsFailed ? "取得間隔を読み込めませんでした。" : "取得間隔を読み込んでいます。"}
                </p>
                <div class="up-form-actions">
                  <button
                    type="button"
                    class="up-button up-button-secondary"
                    onClick={() => void loadFetchIntervals()}
                    disabled={!fetchIntervalsFailed}
                  >
                    再読み込み
                  </button>
                  <button type="button" class="up-button up-button-secondary" onClick={close}>
                    閉じる
                  </button>
                </div>
              </div>
            ) : (
              <FetchIntervalForm intervals={fetchIntervals} onSave={saveFetchIntervals} onClose={close} />
            )
          }
        </Modal>
      ) : null}
      {configuringClaude && claudeSource !== null ? (
        <Modal title="Claude" onClose={() => setConfiguringClaude(false)}>
          {(close) => (
            <ClaudeSettingsPanel source={claudeSource} onRefresh={() => refreshClaude("manual")} onClose={close} />
          )}
        </Modal>
      ) : null}
      {configuringGemini && geminiSource !== null ? (
        <Modal title="Gemini" onClose={() => setConfiguringGemini(false)}>
          {(close) => (
            <GeminiSettingsPanel source={geminiSource} onRefresh={() => refreshGemini("manual")} onClose={close} />
          )}
        </Modal>
      ) : null}
      {configuring ? (
        <Modal title="Codex の開始設定" onClose={() => setConfiguring(false)}>
          {(close) => (
            <ProbeSettingsForm
              models={catalog?.codex ?? []}
              config={probe}
              onSave={saveProbe}
              onClear={clearProbe}
              onClose={close}
            />
          )}
        </Modal>
      ) : null}
    </Layout>
  );
}

/** `/api/usage` がまだ返っていない間の骨格。アカウントは登録済みの数だけ並べる。 */
function placeholderSources(accounts: readonly OpenCodeAccount[]): UsageSource[] {
  const placeholder = {
    state: "loading" as const,
    capturedAt: null,
    fetchIntervalMs: DEFAULT_FETCH_INTERVAL_MINUTES * 60_000,
    nextFetchAt: null,
    error: null,
    limitReached: false,
    windows: [],
    notes: [],
    resetCredits: null,
    claudeResetCredits: null,
    trends: [],
  };

  return [
    { id: "codex", provider: "codex", name: "Codex", plan: null, account: null, ...placeholder },
    { id: "claude", provider: "claude", name: "Claude", plan: null, account: null, ...placeholder },
    { id: "gemini", provider: "gemini", name: "Gemini", plan: null, account: null, ...placeholder },
    ...accounts.map((account) => ({
      id: account.id,
      provider: "opencode-go" as const,
      name: account.name,
      plan: null,
      account: { id: account.id, name: account.name, icon: account.icon },
      ...placeholder,
    })),
  ];
}
