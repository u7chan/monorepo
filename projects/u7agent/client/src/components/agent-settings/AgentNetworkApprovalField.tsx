import { NETWORK_APPROVAL_OPTIONS } from "../../lib/networkApproval";
import type { NetworkApproval } from "../../types";
import { SegmentedControl } from "../SegmentedControl";

export function AgentNetworkApprovalField({
  value,
  onChange,
}: {
  value: NetworkApproval;
  onChange: (value: NetworkApproval) => void;
}) {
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
