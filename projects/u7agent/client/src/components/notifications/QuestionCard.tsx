import { ToggleSwitch } from "../ToggleSwitch";
import { NotificationCard } from "./NotificationCard";

export type QuestionCardProps = {
  askUser: boolean;
  onChangeAskUser: (askUser: boolean) => void;
};

/** 質問・承認の通知。会話ごとの通知トグルとは独立に、待機が発生したことだけを送るかどうかを決める */
export function QuestionCard({ askUser, onChangeAskUser }: QuestionCardProps) {
  return (
    <NotificationCard
      title="質問・承認の通知"
      action={<ToggleSwitch checked={askUser} label={askUser ? "有効" : "無効"} onChange={onChangeAskUser} />}
    >
      <p className="text-2xs leading-relaxed text-ink-ghost">
        エージェントが質問したときや、外部通信・公開・PR 作成の承認を求めたときに 1 通だけ送ります。会話の通知が Off
        の会話でも、用件の種類と会話のリンクは届きます（会話のタイトル・質問文・接続先は載りません）。
      </p>
    </NotificationCard>
  );
}
