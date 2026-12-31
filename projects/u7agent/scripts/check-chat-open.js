async function checkChatOpen(page) {
  // 有効コンテキスト (payload) を先に描き、遅れて届く全履歴へ差し替わる会話を再現する。
  const sessionId = "open-check";
  const now = Date.now();
  const turns = 25;
  const output = "check output line\n".repeat(30);
  const message = (index) => {
    const user = index % 2 === 0;
    return {
      entryId: `e${index}`,
      role: user ? "user" : "assistant",
      text: user ? `確認の依頼 ${index / 2 + 1}` : `確認の結果 ${(index + 1) / 2}\n\n${"本文の段落です。".repeat(12)}`,
      at: now - (turns * 2 - index) * 1000,
      skillLoads: [],
      tools: user
        ? []
        : Array.from({ length: 20 }, (_, tool) => ({
            id: `t${index}-${tool}`,
            name: "bash",
            args: `echo check-${tool}`,
            isError: false,
            done: true,
            output,
          })),
    };
  };
  const messages = Array.from({ length: turns * 2 }, (_, index) => message(index));
  const payload = {
    sessionId,
    piSessionId: sessionId,
    cwd: "",
    eventGeneration: "open-check-generation",
    historyGeneration: "",
    titleSummary: { origin: "auto" },
    pendingSends: [],
    networkAccess: { mode: "allow", approved: false },
    model: "mock/mock",
    supportsThinking: false,
    availableThinkingLevels: ["off"],
    status: "idle",
    title: "Open check",
    createdAt: now,
    lastUsedAt: now,
    serverNow: now,
    queueDepth: 0,
    lastSeq: 0,
    run: null,
    messages: messages.slice(-4),
    compactions: [],
    notify: false,
  };
  const history = {
    sessionId,
    items: messages.map((item) => ({ kind: "message", id: item.entryId, context: "active", ...item })),
    nextCursor: null,
    prevCursor: null,
    hasMore: false,
    activeContextStartId: null,
    messageCount: messages.length,
    summarizedMessageCount: 0,
  };
  const json = (route, body, status = 200) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  const apiPath = (path) => (url) => url.pathname === path;
  // 実サーバーの会話や設定を読み書きしないよう、個別に返さない API は 404 にする
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    (route) => json(route, { error: "check-chat-open stub" }, 404),
  );
  await page.route(apiPath("/api/health"), (route) =>
    json(route, {
      ready: true,
      cwd: "/workspace",
      model: "mock/mock",
      availableModels: ["mock/mock"],
      modelOptions: [{ provider: "mock", id: "mock", name: "Mock", supportsThinking: false, thinkingLevels: ["off"] }],
      defaultThinkingLevel: "off",
    }),
  );
  await page.route(apiPath("/api/spaces"), (route) =>
    json(route, { spaces: [{ id: "default", name: "Default", createdAt: now }], defaultSpaceId: "default" }),
  );
  await page.route(apiPath("/api/sessions"), (route) => json(route, { sessions: [{ ...payload, spaceId: "default" }] }));
  await page.route(apiPath(`/api/sessions/${sessionId}`), (route) => json(route, payload));
  await page.route(apiPath(`/api/sessions/${sessionId}/history`), async (route) => {
    await page.waitForTimeout(600);
    await json(route, history);
  });

  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSED = 2;
      readyState = 1;
      constructor() {
        super();
        window.__openCheckSource = this;
      }
      close() {
        this.readyState = 2;
      }
    };
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(new URL(`/s/${sessionId}`, page.url()).href);
  await page.waitForFunction(() => {
    const el = document.querySelector('section[aria-live="polite"]');
    return el && el.scrollHeight > 4500;
  });
  await page.waitForTimeout(1000);
  const opened = await page.locator('section[aria-live="polite"]').evaluate((el) => ({
    gap: el.scrollHeight - el.clientHeight - el.scrollTop,
    elements: el.querySelectorAll("*").length,
    toolBodies: el.querySelectorAll("details pre").length,
  }));
  if (opened.gap > 1) throw new Error(`最新の発言で開かない: 末尾まで ${opened.gap}px`);
  if (opened.toolBodies !== 0) throw new Error(`閉じたツール履歴の中身を描画: ${opened.toolBodies} 件`);

  const tools = page.locator("details", { hasText: "ツール履歴" }).last();
  await tools.locator("summary").first().click();
  await tools.locator("ol > li").nth(19).waitFor({ state: "attached" });
  const toolRowsAfterOpen = await tools.locator("ol > li").count();

  // 完了と実行中が混在するターンでは完了行だけを出し、停止後は終わらなかった行も出す。
  let seq = 1;
  const emit = (type, data) =>
    page.evaluate(
      ([type, data, seq]) =>
        window.__openCheckSource.dispatchEvent(
          new MessageEvent(type, { data: JSON.stringify(data), lastEventId: `open-check-generation:${seq}` }),
        ),
      [type, data, seq++],
    );
  const runId = "open-check-run";
  const assistantId = `${runId}:1`;
  const tool = (id) => ({ id, assistantId, name: "bash", args: `echo ${id}`, startedAt: Date.now() });
  await emit("run_start", { runId, prompt: "混在の確認", startedAt: Date.now() });
  await emit("tool_start", tool("live-done"));
  await emit("tool_end", { ...tool("live-done"), isError: false, output: "done", endedAt: Date.now() });
  await emit("tool_start", tool("live-running"));
  const live = page.locator("details", { hasText: "live-done" }).first();
  await live.locator("summary").first().click();
  const rows = live.locator("ol > li");
  await rows.first().waitFor({ state: "visible" });
  const liveRows = await rows.allInnerTexts();
  if (liveRows.length !== 1 || !liveRows[0].includes("live-done")) {
    throw new Error(`実行中のターンの行: ${JSON.stringify(liveRows)}`);
  }
  await emit("run_end", { runId, status: "stopped", queueDepth: 0, messageCount: messages.length + 1 });
  await rows.nth(1).waitFor({ state: "visible" });
  const stoppedRows = await rows.allInnerTexts();
  if (stoppedRows.length !== 2 || !stoppedRows[1].includes("live-running")) {
    throw new Error(`停止後の行: ${JSON.stringify(stoppedRows)}`);
  }
  return { ...opened, toolRowsAfterOpen, liveRows: liveRows.length, stoppedRows: stoppedRows.length };
}
