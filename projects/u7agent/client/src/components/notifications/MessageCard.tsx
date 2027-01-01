import type { NotificationPreview } from "../../lib/notifications";
import { NotificationCard } from "./NotificationCard";

export type MessageCardProps = {
  previews: NotificationPreview[];
};

/** 通知のプレビュー。本文はサーバーが組み立てるため、ここは形の確認だけ */
export function MessageCard({ previews }: MessageCardProps) {
  return (
    <NotificationCard title="通知のプレビュー">
      <p className="text-2xs leading-relaxed text-ink-ghost">
        会話の通知が On の会話で届く内容の見本です。リンクは Discord にだけ載ります。
      </p>
      <ul className="grid gap-2">
        {previews.map(({ id, title, meta, body, link }) => (
          <li
            key={id}
            className="grid min-w-0 gap-1 rounded-lg border border-l-4 border-line border-l-line-strong bg-raised px-3 py-2.5 text-xs leading-relaxed"
          >
            <p className="font-semibold break-words text-ink-strong">{title}</p>
            <p className="text-2xs break-words text-ink-muted">{meta}</p>
            <p className="break-words whitespace-pre-line text-ink-soft">{body}</p>
            {link ? <p className="text-2xs break-all text-accent-text">{link}</p> : null}
          </li>
        ))}
      </ul>
    </NotificationCard>
  );
}
