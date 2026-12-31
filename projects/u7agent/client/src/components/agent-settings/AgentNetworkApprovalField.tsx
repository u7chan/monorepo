import { NETWORK_APPROVAL_OPTIONS } from "../../lib/networkApproval";
import type { Health, NetworkApproval } from "../../types";
import { SegmentedControl } from "../SegmentedControl";

export function AgentNetworkApprovalField({
  policy,
  value,
  onChange,
}: {
  /** 環境のポリシー。`ask` 以外は固定で、ここで選んでも効かない */
  policy: Health["networkPolicy"];
  value: NetworkApproval;
  onChange: (value: NetworkApproval) => void;
}) {
  if (policy === undefined) return <p className="text-2xs text-ink-faint">環境の設定を確認しています…</p>;
  if (policy !== "ask") {
    return (
      <p className="text-xs leading-relaxed text-ink-muted">
        {policy === "allow" ? "常に許可" : "常に遮断"}
        （環境の設定で固定されています。エージェントや会話では変更できません）
      </p>
    );
  }
  return (
    <div className="grid gap-2">
      <SegmentedControl
        items={NETWORK_APPROVAL_OPTIONS}
        value={value}
        onChange={onChange}
        ariaLabel="外部通信の初期値"
        size="comfortable"
      />
      <p className="text-2xs leading-relaxed text-ink-faint">
        {NETWORK_APPROVAL_OPTIONS.find((option) => option.value === value)?.description}
        新しい会話の初期値で、会話ごとに入力欄の上で切り替えられます。
      </p>
    </div>
  );
}
