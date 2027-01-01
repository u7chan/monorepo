// コンテキストのクリアの応答。成功の表示は SSE が担い、失敗と設定を反映できなかったことだけを伝える。
import assert from "node:assert/strict";
import test from "node:test";
import { resetContextChat } from "../src/hooks/sessionActions";
import { chatReducer } from "../src/hooks/chatReducer";
import { initialChatState, type ChatAction } from "../src/lib/chatState";
import type { SessionContextResetResponse, SessionPayload } from "../src/types";

async function shown(
  reset: (ref: { current: string }) => Promise<Omit<SessionContextResetResponse, "sessionId" | "status">>,
): Promise<string | undefined> {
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
  const resync = {
    type: "resync",
    payload: {
      sessionId: "s",
      messages: [],
      pendingSends: [],
      status: "completed",
      queueDepth: 0,
      run: null,
      lastSeq: 1,
    } as unknown as SessionPayload,
  };
  const state = [...actions, resync as ChatAction].reduce(chatReducer, { ...initialChatState, sessionId: "s" });
  return [state.activity, state.notice].filter(Boolean).join() || undefined;
}

test("クリアと設定の反映が両方済めば、応答では何も出さない", async () => {
  assert.equal(await shown(async () => ({})), undefined);
});

test("設定だけ反映できなかったときは、クリアの成立とやり直し方を、後から resync が届いても伝える", async () => {
  const text = (await shown(async () => ({ agentRefreshFailed: true }))) ?? "";
  assert.match(text, /クリアしましたが/);
  assert.match(text, /エージェントを選び直す/);
});

test("待っている間に別の会話へ移ったら、前の会話の結果を出さない", async () => {
  const moved = await shown(async (ref) => {
    ref.current = "other";
    return { agentRefreshFailed: true };
  });
  assert.equal(moved, undefined);
});
