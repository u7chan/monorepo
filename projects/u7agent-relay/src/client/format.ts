const formatter = new Intl.DateTimeFormat("ja-JP", {
  dateStyle: "short",
  timeStyle: "short",
});

export function formatDateTime(value: number | null): string {
  return value === null ? "—" : formatter.format(new Date(value));
}

export function formatRelative(value: number | null, now = Date.now()): string {
  if (value === null) {
    return "—";
  }

  const seconds = Math.max(0, Math.round((now - value) / 1000));

  if (seconds < 60) {
    return `${seconds} 秒前`;
  }

  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)} 分前`;
  }

  if (seconds < 86_400) {
    return `${Math.floor(seconds / 3600)} 時間前`;
  }

  return `${Math.floor(seconds / 86_400)} 日前`;
}

const STATUS_LABELS: Record<string, string> = {
  idle: "待機中",
  running: "実行中",
  awaiting_answer: "回答待ち",
  completed: "完了",
  stopped: "停止",
  error: "エラー",
};

export function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status;
}

export type Tone = "ok" | "warn" | "error" | "neutral";

export function statusTone(status: string): Tone {
  switch (status) {
    case "idle":
    case "completed":
      return "ok";
    case "running":
    case "awaiting_answer":
      return "warn";
    case "stopped":
      return "neutral";
    default:
      return "error";
  }
}
