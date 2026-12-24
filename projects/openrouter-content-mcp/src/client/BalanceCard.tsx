import type { Balance } from "../shared/contract"
import { describeExpiry, formatUsd } from "./format"

export type BalanceState = { balance?: Balance; error?: string }

export function BalanceCard({ balance, error }: BalanceState) {
  if (error) {
    return (
      <p class="notice error" role="alert">
        残高を取得できませんでした: {error}
      </p>
    )
  }
  if (!balance) return <p class="notice">残高を取得しています…</p>

  const { key, account } = balance
  const expiry = describeExpiry(key.expiresAt, Date.now())
  return (
    <dl class="group balance">
      <div>
        <dt>API キーの残り</dt>
        <dd>
          {key.limitRemaining === null
            ? "上限なし"
            : formatUsd(key.limitRemaining)}
        </dd>
        {key.limit !== null && (
          <dd class="caption">上限 {formatUsd(key.limit)}</dd>
        )}
      </div>
      {account && (
        <div>
          <dt>口座の残高</dt>
          <dd>{formatUsd(account.remaining)}</dd>
          <dd class="caption">購入額 {formatUsd(account.totalCredits)}</dd>
        </div>
      )}
      <div>
        <dt>API キーの期限</dt>
        <dd>{expiry.date}</dd>
        {expiry.note && (
          <dd class={expiry.soon ? "changed" : "caption"}>{expiry.note}</dd>
        )}
      </div>
    </dl>
  )
}
