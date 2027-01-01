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
      <ul className="grid divide-y divide-line rounded-lg border border-line bg-raised">
        {previews.map(({ id, title, meta, body, link }) => (
          <li key={id} className="grid min-w-0 gap-0.5 px-3 py-3 text-xs leading-relaxed">
            <p className="font-semibold break-words text-ink-strong">{title}</p>
            <p className="text-2xs break-words text-ink-muted">{meta}</p>
            <p className="break-words whitespace-pre-line text-ink-soft">{body}</p>
            {link ? <p className="text-2xs break-all text-ink-muted">{link}</p> : null}
          </li>
        ))}
      </ul>
    </NotificationCard>
  );
}
