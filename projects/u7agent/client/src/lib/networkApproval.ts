import type { NetworkApproval } from "../types";

/** 通信モードの選択肢。自動で開くのは通信だけなので、範囲 (外部通信) を必ず添えて見せる */
export const NETWORK_APPROVAL_OPTIONS: readonly { value: NetworkApproval; label: string; description: string }[] = [
  { value: "ask", label: "Ask", description: "外部に接続する前に確認します。許可するとこの会話で通信を開きます。" },
  {
    value: "auto",
    label: "Auto",
    description: "確認せずに、すべての接続先への HTTPS を許可します。Web への公開は引き続き確認します。",
  },
];

export const networkApprovalLabel = (value: NetworkApproval): string => (value === "auto" ? "Auto" : "Ask");
