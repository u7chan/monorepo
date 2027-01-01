// チャットのスキル一覧の取得先・状態の写し・表示用導出 (グループ分け / 注意書き / 場所の表示 / 挿入するコマンド)
// を DOM なしで固定する。
import assert from "node:assert/strict";
import test from "node:test";
import { createRequestGate } from "../src/hooks/requestGate";
import {
  SESSION_SKILL_EMPTY_NOTE,
  SESSION_SKILL_ERROR_PREFIX,
  SESSION_SKILL_LOADING_NOTE,
  SESSION_SKILL_RELOAD_ERROR_PREFIX,
  SESSION_SKILL_SHADOWED_NOTE,
  SESSION_SKILL_UNAVAILABLE_NOTE,
  fetchSessionSkills,
  insertSkillCommand,
  knownSkillOf,
  reduceSessionSkills,
  sessionSkillLocation,
  sessionSkillsView,
  sessionSkillsNotice,
  sessionAgentSkillsKey,
  sessionSkillsSource,
  sessionSkillsSourceKey,
  sessionSkillWarning,
  skillCommandText,
  skillLocationLabel,
  startSessionSkillsReload,
  type SessionSkillsFetchers,
  type SessionSkillsState,
} from "../src/lib/sessionSkills";
import type { SessionSkillInfo, SessionSkillsPreview, SessionSkillsResponse } from "../src/types";

const ROOT = "/workspace";

function sessionSkill(overrides: Partial<SessionSkillInfo> = {}): SessionSkillInfo {
  return {
    name: "alpha",
    description: "アルファの説明",
    scope: "user",
    location: `${ROOT}/.agents/skills/alpha/SKILL.md`,
    relativePath: ".agents/skills/alpha/SKILL.md",
    disableModelInvocation: false,
    shadowed: false,
    shadowedBy: null,
    shadows: [],
    ...overrides,
  };
}

test("sessionSkillsView は使われない行を落とし、共通を手動と同期元に分ける", () => {
  const view = sessionSkillsView(
    [
      sessionSkill({ name: "common", scope: "user" }),
      sessionSkill({ name: "synced", scope: "user", source: { repoId: 2, owner: "u7chan", repo: "skills" } }),
      sessionSkill({ name: "other", scope: "user", source: { repoId: 1, owner: "acme", repo: "shared" } }),
      sessionSkill({ name: "builtin", scope: "builtin" }),
      sessionSkill({ name: "hidden", scope: "builtin", shadowed: true }),
    ],
    "",
  );
  assert.deepEqual(
    view.groups.map((group) => [group.label, group.github, group.skills.map((skill) => skill.name)]),
    [
      ["共通", false, ["common"]],
      ["acme/shared", true, ["other"]],
      ["u7chan/skills", true, ["synced"]],
      ["組み込み", false, ["builtin"]],
    ],
    "同期元は名前順で、shadowed は出さない",
  );
  assert.equal(view.total, 4);
  assert.deepEqual(sessionSkillsView([], ""), { groups: [], total: 0 }, "空の見出しは出さない");
});

test("sessionSkillsView は名前・説明・同期元で絞り、一致なしを 0 件にする", () => {
  const skills = [
    sessionSkill({ name: "writer", description: "文章を書く" }),
    sessionSkill({
      name: "synced",
      description: "同期の説明",
      source: { repoId: 7, owner: "u7chan", repo: "skills" },
    }),
  ];
  const names = (query: string) =>
    sessionSkillsView(skills, query).groups.flatMap((group) => group.skills.map((skill) => skill.name));
  assert.deepEqual(names("WRITER"), ["writer"]);
  assert.deepEqual(names("文章"), ["writer"]);
  assert.deepEqual(names("u7chan/skills"), ["synced"]);
  assert.equal(sessionSkillsView(skills, "missing").total, 0);
  assert.equal(sessionSkillsView(skills, "   ").total, 2, "空白だけの検索は絞らない");
});

test("sessionSkillsView は最近使ったスキルを新しい順に先頭へ出し、元の見出しにも残す", () => {
  const skills = ["a", "b", "c", "d"].map((name) => sessionSkill({ name }));
  const groups = (recent: string[], query = "") =>
    sessionSkillsView(skills, query, recent).groups.map((group) => [
      group.label,
      group.skills.map((skill) => skill.name),
    ]);
  const common = ["共通", ["a", "b", "c", "d"]];
  assert.deepEqual(groups(["d", "gone", "b", "a", "c"]), [["最近使った", ["d", "b", "a"]], common]);
  assert.equal(sessionSkillsView(skills, "", ["d"]).total, 4, "重ねて数えない");
  assert.deepEqual(groups([]), [common], "履歴が無ければ見出しも出さない");
  assert.deepEqual(groups(["gone"]), [common], "使えないスキルだけなら見出しも出さない");
  assert.deepEqual(groups(["d"], "d"), [["共通", ["d"]]], "絞り込み中は二重に出さない");
});

test("insertSkillCommand は書きかけの本文があっても、発動する先頭へ入れる", () => {
  const insert = (value: string, caret = value.length) => {
    const result = insertSkillCommand(value, "writer", caret, (name) => name === "a" || name === "writer");
    return `${result.value.slice(0, result.caret)}|${result.value.slice(result.caret)}`;
  };
  assert.equal(insert(""), "/skill:writer |");
  assert.equal(insert("3 行で書いて"), "/skill:writer 3 行で書いて|");
  assert.equal(insert("3 行で書いて", 3), "/skill:writer 3 行|で書いて", "書きかけの位置を保つ");
  assert.equal(insert("  \n本文"), "/skill:writer 本文|", "先頭の空白は発動を妨げるので落とす");
  assert.equal(insert("/skill:a 本文", 2), "/skill:a /skill:writer |本文", "選んだ順に並べる");
  assert.equal(insert("/skill:a"), "/skill:a /skill:writer |");
  assert.equal(insert("本文 /skill:writer"), "/skill:writer 本文 /skill:writer|", "本文中の表記は発動しない");
  assert.equal(insert("/skill:writer 本文"), "/skill:writer 本文|", "同じスキルを重ねない");
  assert.equal(insert("/skill:writer"), "/skill:writer |", "選び直した後の続きが名前に繋がらない");
  assert.equal(insert("/skill:old 本文"), "/skill:writer /skill:old 本文|", "未知の名前の後ろでは展開されない");
  assert.equal(insert("/skill:old /skill:writer 本文"), "/skill:writer /skill:old /skill:writer 本文|");
  assert.equal(insert("/skill:a /skill:old 本文"), "/skill:a /skill:writer /skill:old 本文|");
});

test("knownSkillOf は一覧にある名前だけを認め、一覧が無い間は決めつけない", () => {
  const ready = knownSkillOf({ status: "ready", skills: [sessionSkill({ name: "writer" })] });
  assert.equal(ready("writer"), true);
  assert.equal(ready("old"), false);
  assert.equal(knownSkillOf({ status: "loading" })("old"), true);
});

test("skillCommandText は引数を続けて書けるよう末尾に空白を入れる", () => {
  assert.equal(skillCommandText("writer"), "/skill:writer ");
  assert.equal(skillCommandText("writer").trim(), "/skill:writer");
});

test("skillLocationLabel は root 配下を root 相対へ落とし、root の外の値はそのまま返す", () => {
  assert.equal(skillLocationLabel(ROOT, `${ROOT}/.agents/skills/a/SKILL.md`), ".agents/skills/a/SKILL.md");
  assert.equal(skillLocationLabel(`${ROOT}/`, `${ROOT}/x/SKILL.md`), "x/SKILL.md", "root の末尾スラッシュは無視する");
  assert.equal(skillLocationLabel(ROOT, "/elsewhere/x/SKILL.md"), "/elsewhere/x/SKILL.md", "root の外は絶対パスのまま");
  // 組み込みの仮想パスも root 配下なので root 相対になる
  assert.equal(
    skillLocationLabel(ROOT, `${ROOT}/.u7agent/builtin-skills/alpha/SKILL.md`),
    ".u7agent/builtin-skills/alpha/SKILL.md",
  );
  assert.equal(skillLocationLabel("", `${ROOT}/x/SKILL.md`), `${ROOT}/x/SKILL.md`, "root 未取得でも壊れない");
});

test("sessionSkillWarning は使われない行と、隠している行をそれぞれ説明する", () => {
  // 同名の上位スコープがある行 (組み込み)
  assert.equal(
    sessionSkillWarning(
      sessionSkill({ scope: "builtin", shadowed: true, shadowedBy: `${ROOT}/.agents/skills/alpha/SKILL.md` }),
      ROOT,
    ),
    `${SESSION_SKILL_SHADOWED_NOTE}: .agents/skills/alpha/SKILL.md`,
  );
  // 優先される側 (採用された行) は隠した側を示す
  assert.equal(
    sessionSkillWarning(sessionSkill({ shadows: [`${ROOT}/.agents/skills/alpha/SKILL.md`] }), ROOT),
    "同名のスキルは読み込まれません: .agents/skills/alpha/SKILL.md",
  );
  assert.equal(sessionSkillWarning(sessionSkill(), ROOT), null);
  // shadowedBy が無い (スナップショット由来の情報が欠けた) 場合も文言は出す
  assert.equal(sessionSkillWarning(sessionSkill({ shadowed: true }), ROOT), SESSION_SKILL_SHADOWED_NOTE);
});

test("sessionSkillLocation は relativePath をそのまま示し、無ければ location を root 相対にする", () => {
  assert.equal(sessionSkillLocation(sessionSkill(), ROOT), ".agents/skills/alpha/SKILL.md");
  assert.equal(
    sessionSkillLocation(
      sessionSkill({
        scope: "builtin",
        location: `${ROOT}/.u7agent/builtin-skills/alpha/SKILL.md`,
        relativePath: null,
      }),
      ROOT,
    ),
    ".u7agent/builtin-skills/alpha/SKILL.md",
  );
});

test("sessionSkillsSource はセッションを優先し、新規チャットでは作成前の選択を使う", () => {
  assert.deepEqual(sessionSkillsSource("s1", "a1", "snap-1"), {
    kind: "session",
    sessionId: "s1",
    agentId: "snap-1",
  });
  assert.deepEqual(sessionSkillsSource("", "a1"), { kind: "preview", agentId: "a1" });
  // エージェント未選択もそのまま渡す (初期値の解決はサーバーが行う)
  assert.deepEqual(sessionSkillsSource("", ""), { kind: "preview", agentId: "" });
});

test("sessionSkillsSourceKey は取得先が変わるときだけ変わる", () => {
  const key = (sessionId: string, agentId: string, sessionAgentId = "") =>
    sessionSkillsSourceKey(sessionSkillsSource(sessionId, agentId, sessionAgentId));
  assert.equal(key("s1", "a1", "snap-1"), "session:s1:snap-1");
  // 同じセッションでも、エージェントの交代では一覧を取り直す
  assert.notEqual(key("s1", "a1", "snap-1"), key("s1", "a1", "snap-2"));
  assert.equal(key("", "a1"), "preview:a1");
  // セッションがある間の選択の切替では取り直さない (取得先がセッションに固定される)
  assert.equal(key("s1", "a1", "snap-1"), key("s1", "a2", "snap-1"));
  // 新規チャットはエージェントの切替で取り直す
  assert.notEqual(key("", "a1"), key("", "a2"));
  // セッションの確定 (新規チャット → 送信後) でセッション基準へ切り替える
  assert.notEqual(key("", "a1"), key("s1", "a1", "snap-1"));
});

test("同じエージェントでも、会話のスキルの許可が変われば一覧を取り直す", () => {
  const key = sessionAgentSkillsKey;
  assert.equal(key({ id: "a" }), key({ id: "a" }));
  assert.notEqual(key({ id: "a", commonSkillNames: ["x"] }), key({ id: "a", commonSkillNames: ["y"] }));
  assert.notEqual(key({ id: "a" }), key({ id: "a", builtinSkillNames: [] }), "未指定とすべてオフは別");
  assert.notEqual(key({ id: "a", commonSkillNames: ["x"] }), key({ id: "a", builtinSkillNames: ["x"] }));
});

/**
 * `fetchSessionSkills` が受ける functional な setState を、適用後の状態の列として集める。
 * 実際の `useState` と同じく、前の状態を引き継いで畳む (再取得の「一覧を残す」判断が効く)。
 */
function collector(initial: SessionSkillsState): {
  apply: (update: (previous: SessionSkillsState) => SessionSkillsState) => void;
  states: SessionSkillsState[];
} {
  let current = initial;
  const states: SessionSkillsState[] = [];
  return {
    apply: (update) => {
      current = update(current);
      states.push(current);
    },
    states,
  };
}

test("fetchSessionSkills は取得先に応じて API を呼び、応答を ready へ写す", async () => {
  const calls: string[] = [];
  const fetchers: SessionSkillsFetchers = {
    session: async (sessionId: string): Promise<SessionSkillsResponse> => {
      calls.push(`session:${sessionId}`);
      return { sessionId, cwd: "proj", skills: [sessionSkill({ name: "from-session" })] };
    },
    preview: async (input: { agentId: string }): Promise<SessionSkillsPreview> => {
      calls.push(`preview:${input.agentId}`);
      return { skills: [sessionSkill({ name: "from-preview" })] };
    },
  };
  const applied = collector({ status: "loading" });

  await fetchSessionSkills({ kind: "session", sessionId: "s1", agentId: "a1" }, fetchers, () => true, applied.apply);
  await fetchSessionSkills({ kind: "preview", agentId: "a1" }, fetchers, () => true, applied.apply);

  assert.deepEqual(calls, ["session:s1", "preview:a1"], "セッションがあれば既存 API だけを使う");
  assert.deepEqual(
    applied.states.map((state) => (state.status === "ready" ? state.skills[0]?.name : state.status)),
    ["from-session", "from-preview"],
  );
});

test("fetchSessionSkills は失敗を error にし、切替後に届いた古い応答は捨てる", async () => {
  // 503 (サンドボックス未設定) はポップアップへ理由を出す。ボタンは押せるままにする (unavailable にしない)
  const failure = Object.assign(new Error("サンドボックスが設定されていません (PI_SANDBOX_URL / PI_SANDBOX_TOKEN)"), {
    status: 503,
  });
  const failed = collector({ status: "loading" });
  await fetchSessionSkills(
    { kind: "preview", agentId: "" },
    {
      session: async () => {
        throw new Error("使わない");
      },
      preview: async () => {
        throw failure;
      },
    },
    () => true,
    failed.apply,
  );
  assert.deepEqual(failed.states, [{ status: "error", message: failure.message }]);
  assert.deepEqual(sessionSkillsNotice(failed.states[0] as SessionSkillsState), {
    text: `${SESSION_SKILL_ERROR_PREFIX}: ${failure.message}`,
    warn: true,
    retry: true,
  });

  // プレビュー取得中に取得先が変わる: 後から開始した方の応答だけを反映する
  const beginRequest = createRequestGate();
  let releaseOld!: () => void;
  const oldResponse = new Promise<SessionSkillsPreview>((resolve) => {
    releaseOld = () => resolve({ skills: [sessionSkill({ name: "old" })] });
  });
  const fetchers: SessionSkillsFetchers = {
    session: async () => {
      throw new Error("使わない");
    },
    preview: async ({ agentId }: { agentId: string }) =>
      agentId === "a1" ? oldResponse : { skills: [sessionSkill({ name: "new" })] },
  };
  const switched = collector({ status: "loading" });
  const oldRequest = fetchSessionSkills({ kind: "preview", agentId: "a1" }, fetchers, beginRequest(), switched.apply);
  const latest = fetchSessionSkills({ kind: "preview", agentId: "a2" }, fetchers, beginRequest(), switched.apply);
  await latest;
  releaseOld();
  await oldRequest;
  assert.deepEqual(
    switched.states.map((state) => (state.status === "ready" ? state.skills[0]?.name : state.status)),
    ["new"],
    "切替後に届いた古い一覧は反映しない",
  );
});

test("reduceSessionSkills は一覧を持っている間の失敗で一覧を捨てない", () => {
  const list: SessionSkillsState = { status: "ready", skills: [sessionSkill()] };
  // 再取得の失敗は reloadError として重ね、索引として使える一覧は残す
  assert.deepEqual(reduceSessionSkills(list, { ok: false, message: "503" }), { ...list, reloadError: "503" });
  // 一覧が無いときの失敗は error (理由を出すしかない)
  assert.deepEqual(reduceSessionSkills({ status: "loading" }, { ok: false, message: "503" }), {
    status: "error",
    message: "503",
  });
  // 再取得の成功は前の reloadError を消す (状態を ready で作り直す)
  assert.deepEqual(reduceSessionSkills({ ...list, reloadError: "503" }, { ok: true, skills: [] }), {
    status: "ready",
    skills: [],
  });
  assert.deepEqual(reduceSessionSkills({ status: "error", message: "503" }, { ok: true, skills: [] }), {
    status: "ready",
    skills: [],
  });
});

test("startSessionSkillsReload は持っている一覧を消さず、無いときだけ読込表示へ戻す", () => {
  const list: SessionSkillsState = { status: "ready", skills: [sessionSkill()] };
  assert.deepEqual(startSessionSkillsReload(list), list, "開き直しで一覧を消さない (高さを跳ねさせない)");
  assert.deepEqual(startSessionSkillsReload({ ...list, reloadError: "503" }), { ...list, reloadError: "503" });
  assert.deepEqual(startSessionSkillsReload({ status: "error", message: "503" }), { status: "loading" });
  assert.deepEqual(startSessionSkillsReload({ status: "unavailable" }), { status: "loading" });
});

test("sessionSkillsNotice は状態ごとの 1 行と再取得の要否を返す", () => {
  assert.deepEqual(sessionSkillsNotice({ status: "loading" }), {
    text: SESSION_SKILL_LOADING_NOTE,
    warn: false,
    retry: false,
  });
  // 取得先が判明していない間は理由を出し、ボタンは押せない (Composer の enabled が unavailable だけを弾く)
  assert.deepEqual(sessionSkillsNotice({ status: "unavailable" }), {
    text: SESSION_SKILL_UNAVAILABLE_NOTE,
    warn: false,
    retry: false,
  });
  assert.deepEqual(sessionSkillsNotice({ status: "error", message: "503" }), {
    text: `${SESSION_SKILL_ERROR_PREFIX}: 503`,
    warn: true,
    retry: true,
  });
  assert.deepEqual(sessionSkillsNotice({ status: "ready", skills: [] }), {
    text: SESSION_SKILL_EMPTY_NOTE,
    warn: false,
    retry: true,
  });
  assert.equal(sessionSkillsNotice({ status: "ready", skills: [sessionSkill()] }), null);
  // 一覧を持ったままの再取得失敗は、0 件の注意ではなく理由を見せる
  assert.deepEqual(sessionSkillsNotice({ status: "ready", skills: [sessionSkill()], reloadError: "503" }), {
    text: `${SESSION_SKILL_RELOAD_ERROR_PREFIX}: 503`,
    warn: true,
    retry: true,
  });
  assert.deepEqual(sessionSkillsNotice({ status: "ready", skills: [], reloadError: "503" }), {
    text: `${SESSION_SKILL_RELOAD_ERROR_PREFIX}: 503`,
    warn: true,
    retry: true,
  });
});
