import type { ConnectionView, RunView } from "../api";
import { formatDateTime, statusLabel, statusTone } from "../format";
import { Icon } from "./Icon";
import { PanelHead } from "./PanelHead";

export function RunsPanel(props: { connections: ConnectionView[]; runs: RunView[] }) {
  const connectionName = (id: string): string =>
    props.connections.find((connection) => connection.id === id)?.name ?? "削除済みの接続先";

  return (
    <section class="panel">
      <PanelHead title="実行履歴" description="直近 50 件です。開くと応答の全文を読めます。" />

      {props.runs.length === 0 ? (
        <div class="empty">
          <Icon name="history" />
          <h2>まだ実行はありません</h2>
          <p class="muted">外部クライアントが投稿すると、ここに並びます。</p>
        </div>
      ) : (
        <ul class="list">
          {props.runs.map((run) => (
            <li key={run.runId}>
              <details class="run">
                <summary>
                  <span class={`badge ${statusTone(run.status)}`}>{statusLabel(run.status)}</span>
                  <time class="sub" dateTime={new Date(run.createdAt).toISOString()}>
                    {formatDateTime(run.createdAt)}
                  </time>
                  <span class="run-title">
                    <strong>{connectionName(run.connectionId)}</strong>
                    <span class="sub">{run.keyName ?? "削除済み"}</span>
                  </span>
                  <span class="run-preview">{run.text ? run.text.replace(/\s+/g, " ").slice(0, 120) : null}</span>
                  <Icon name="chevron" />
                </summary>
                <div class="run-body">
                  <dl class="facts">
                    <div>
                      <dt>実行 ID</dt>
                      <dd class="mono">{run.runId}</dd>
                    </div>
                    <div>
                      <dt>更新</dt>
                      <dd>{formatDateTime(run.updatedAt)}</dd>
                    </div>
                  </dl>
                  <p class={run.text ? "run-text" : "muted"}>{run.text ?? "保存された応答はありません。"}</p>
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
