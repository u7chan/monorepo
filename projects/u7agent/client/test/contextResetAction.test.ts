// コンテキストのクリアの応答。成功の表示は SSE が担い、失敗と設定を反映できなかったことだけを伝える。
import assert from "node:assert/strict";
import test from "node:test";
import { resetContextChat } from "../src/hooks/sessionActions";
import type { ChatAction } from "../src/lib/chatState";
import type { SessionContextResetResponse } from "../src/types";

async function activities(
  reset: (ref: { current: string }) => Promise<Omit<SessionContextResetResponse, "sessionId" | "status">>,
): Promise<string[]> {
  const sessionIdRef = { current: "s" };
  const actions: ChatAction[] = [];
  await resetContextChat(
    {
      sessionIdRef,
      reset: async () => ({ sessionId: "s", status: "completed", ...(await reset(sessionIdRef)) }),
      dispatch: (action) => actions.push(action),
    },
    "tail",
  );
  return actions.flatMap((action) => (action.type === "setActivity" ? [action.text] : []));
}

test("クリアと設定の反映が両方済めば、応答では何も出さない", async () => {
  assert.deepEqual(await activities(async () => ({})), []);
});

test("設定だけ反映できなかったときは、クリアの成立とやり直し方を伝える", async () => {
  const [text] = await activities(async () => ({ agentRefreshFailed: true }));
  assert.match(text, /クリアしましたが/);
  assert.match(text, /エージェントを選び直す/);
});

test("待っている間に別の会話へ移ったら、前の会話の結果を出さない", async () => {
  const moved = await activities(async (ref) => {
    ref.current = "other";
    return { agentRefreshFailed: true };
  });
  assert.deepEqual(moved, []);
});
