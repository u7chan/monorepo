/**
 * チャット設定変更の応答適用。設定変更 API は非同期で返るため、待機中に別のチャットへ切替わっていることがある。
 * 各 await の後に選択中かを確かめ、古い応答で切替後の表示 (履歴 / Model / Effort / lastSeq / 活動表示) を上書きしない。
 */
import type { ModelRef, SessionPayload, ThinkingLevel } from "../types";

export type SettingsSelection = {
  model?: ModelRef;
  thinkingLevel?: ThinkingLevel;
};

/** 応答待ちの間に別の会話へ切り替わった古い応答を捨てる、設定変更とエージェント交代の共通部分 */
interface PayloadChangeDeps {
  isCurrentSession: () => boolean;
  recover: (sessionId: string) => Promise<SessionPayload>;
  applyPayload: (payload: SessionPayload) => void;
  /**
   * 応答を適用してよいか。待機中に別タブの新しい resync を適用済みなら、遅れて届いた応答で
   * 表示とカーソルを巻き戻さない (省略 = 常に適用)
   */
  shouldApplyPayload?: (payload: SessionPayload) => boolean;
  onSuccess: () => void;
  onError: (error: unknown) => void;
}

/** 応答が、いま適用済みの payload と同じ世代で、カーソルを巻き戻さないか */
export function isNewerPayload(payload: SessionPayload, appliedLastSeq: number, appliedGeneration: string): boolean {
  return payload.eventGeneration === appliedGeneration && payload.lastSeq >= appliedLastSeq;
}

async function applyPayloadChange(
  sessionId: string,
  request: () => Promise<SessionPayload>,
  deps: PayloadChangeDeps,
): Promise<void> {
  try {
    const payload = await request();
    if (!deps.isCurrentSession() || deps.shouldApplyPayload?.(payload) === false) return;
    deps.applyPayload(payload);
    deps.onSuccess();
  } catch (error) {
    // 失敗時はサーバーの実効状態へ戻す。回復 GET の待機中にも切替があり得る。
    if (deps.isCurrentSession()) {
      try {
        const payload = await deps.recover(sessionId);
        if (deps.isCurrentSession() && deps.shouldApplyPayload?.(payload) !== false) deps.applyPayload(payload);
      } catch {
        // セッションが消えている場合は onClosed 側の再選択に任せる
      }
    }
    if (!deps.isCurrentSession()) return; // 切替済みの応答では活動表示や runtimeStatus も触らない
    deps.onError(error);
  }
}

export interface SettingsChangeDeps extends PayloadChangeDeps {
  request: (sessionId: string, selection: SettingsSelection) => Promise<SessionPayload>;
}

export async function applySettingsChange(
  sessionId: string,
  selection: SettingsSelection,
  deps: SettingsChangeDeps,
): Promise<void> {
  return applyPayloadChange(sessionId, () => deps.request(sessionId, selection), deps);
}

export interface AgentChangeDeps extends PayloadChangeDeps {
  request: (sessionId: string, agentId: string) => Promise<SessionPayload>;
}

/** エージェントの交代。文脈が空の間だけサーバーが受け付け、履歴とモデル / Effort は変えない */
export async function applyAgentChange(sessionId: string, agentId: string, deps: AgentChangeDeps): Promise<void> {
  return applyPayloadChange(sessionId, () => deps.request(sessionId, agentId), deps);
}
