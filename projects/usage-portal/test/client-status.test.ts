// 状態ラベルの優先順位と、色に頼らない記号、マークの色を固定する。
import { describe, expect, test } from "bun:test";
import { deriveProviderStatus, showsStatusLabel, type StatusInput } from "../src/client/lib/status";

function status(overrides: Partial<StatusInput> = {}) {
  return deriveProviderStatus({
    provider: "codex",
    state: "ok",
    errorCode: null,
    limitReached: false,
    usedPercents: [10],
    ...overrides,
  });
}

describe("deriveProviderStatus", () => {
  test("80% 未満は利用可能", () => {
    expect(status({ usedPercents: [0, 79] })).toEqual({
      label: "利用可能",
      tone: "success",
      symbol: "●",
      mark: "brand",
    });
  });

  test("80% 以上は残りわずか（注意の記号付き）", () => {
    expect(status({ usedPercents: [10, 80] })).toEqual({
      label: "残りわずか",
      tone: "attention",
      symbol: "▲",
      mark: "brand",
    });
  });

  test("上限到達は 100% でも limitReached でも同じラベル", () => {
    expect(status({ usedPercents: [100] }).label).toBe("上限到達");
    expect(status({ usedPercents: [10], limitReached: true }).label).toBe("上限到達");
  });

  test("取得中・更新停止・取得エラーを区別する", () => {
    expect(status({ state: "loading", usedPercents: [] }).label).toBe("取得中");
    expect(status({ state: "loading", usedPercents: [] }).tone).toBe("neutral");
    expect(status({ state: "stale" }).label).toBe("更新停止");
    expect(status({ state: "stale" }).symbol).toBe("▲");
    expect(status({ state: "error", usedPercents: [] }).label).toBe("取得エラー");
    expect(status({ state: "error", usedPercents: [] }).symbol).toBe("■");
  });

  test("古い値の更新中は中立の表示にし、失敗や更新終了後の警告は残す", () => {
    expect(status({ provider: "gemini", state: "stale", refreshing: true })).toEqual({
      label: "更新中",
      tone: "neutral",
      symbol: "○",
      mark: "brand",
    });
    expect(status({ provider: "gemini", state: "stale", refreshing: false }).label).toBe("更新停止");
    expect(status({ provider: "gemini", state: "stale", refreshing: true, errorCode: "upstream" }).label).toBe(
      "更新停止",
    );
    expect(status({ provider: "gemini", state: "error", refreshing: true }).label).toBe("取得エラー");
    expect(status({ provider: "gemini", state: "ok", refreshing: true }).label).toBe("利用可能");
  });

  test("未接続は provider を問わず state より先に見る", () => {
    expect(status({ state: "error", errorCode: "not_connected", usedPercents: [] })).toEqual({
      label: "未接続",
      tone: "neutral",
      symbol: "○",
      mark: "muted",
    });
    expect(status({ provider: "opencode-go", state: "error", errorCode: "not_connected", usedPercents: [] })).toEqual({
      label: "未接続",
      tone: "neutral",
      symbol: "○",
      mark: "muted",
    });
    expect(status({ state: "error", errorCode: "reauth_required", usedPercents: [] })).toEqual({
      label: "再サインイン",
      tone: "attention",
      symbol: "▲",
      mark: "brand",
    });
  });

  test("OpenCode Go の config エラーは取得エラーとして出す", () => {
    expect(status({ provider: "opencode-go", state: "error", errorCode: "config", usedPercents: [] }).label).toBe(
      "取得エラー",
    );
  });

  test("OpenCode Go の契約なしは更新停止ではなく契約エラーにする", () => {
    expect(
      status({ provider: "opencode-go", state: "stale", errorCode: "subscription_required", usedPercents: [12] }),
    ).toEqual({ label: "契約エラー", tone: "attention", symbol: "■", mark: "muted" });
  });

  test("Claude の契約なし・再サインインも provider ごとのラベルにする", () => {
    expect(
      status({ provider: "claude", state: "error", errorCode: "subscription_required", usedPercents: [] }),
    ).toEqual({ label: "契約エラー", tone: "attention", symbol: "■", mark: "muted" });
    expect(status({ provider: "claude", state: "error", errorCode: "reauth_required", usedPercents: [] })).toEqual({
      label: "再サインイン",
      tone: "attention",
      symbol: "▲",
      mark: "brand",
    });
    expect(status({ provider: "claude", state: "error", errorCode: "not_connected", usedPercents: [] }).label).toBe(
      "未接続",
    );
  });

  test("マークの色は契約が無い・切れた・枠を使い切ったときだけ落とす", () => {
    expect(status({ usedPercents: [100] }).mark).toBe("muted");
    expect(status({ usedPercents: [10], limitReached: true }).mark).toBe("muted");
    expect(status({ state: "stale", errorCode: "subscription_required", provider: "claude" }).mark).toBe("muted");
    expect(status({ state: "loading", usedPercents: [] }).mark).toBe("brand");
    expect(status({ state: "error", usedPercents: [] }).mark).toBe("brand");
    expect(status({ state: "stale" }).mark).toBe("brand");
    expect(status({ usedPercents: [90] }).mark).toBe("brand");
  });
});

describe("showsStatusLabel", () => {
  const shows = (overrides: Partial<StatusInput> = {}) =>
    showsStatusLabel({
      provider: "codex",
      state: "ok",
      errorCode: null,
      limitReached: false,
      usedPercents: [10],
      ...overrides,
    });

  test("平常時と、メーターから読める残りわずか・上限到達では出さない", () => {
    expect(shows()).toBe(false);
    expect(shows({ usedPercents: [10, 80] })).toBe(false);
    expect(shows({ usedPercents: [100], limitReached: true })).toBe(false);
  });

  test("メーターが 100% に達していない上限到達は出す", () => {
    expect(shows({ usedPercents: [90], limitReached: true })).toBe(true);
  });

  test("更新停止・取得エラー・未接続は出し、本文で伝える取得中は出さない", () => {
    expect(shows({ state: "stale" })).toBe(true);
    expect(shows({ state: "error", usedPercents: [] })).toBe(true);
    expect(shows({ state: "error", errorCode: "not_connected", usedPercents: [] })).toBe(true);
    expect(shows({ state: "loading", usedPercents: [] })).toBe(false);
  });
});
