import { Icon } from "./Icon"

export type NoticeProps = { tone: "ok" | "warn" | "error"; text: string }

export function Notice({ tone, text }: NoticeProps) {
  return (
    <p class={`notice ${tone}`} role={tone === "error" ? "alert" : "status"}>
      <Icon name={tone === "ok" ? "check" : "alert"} />
      <span>{text}</span>
    </p>
  )
}
