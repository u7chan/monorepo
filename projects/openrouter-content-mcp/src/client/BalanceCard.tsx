import type { Balance } from "../shared/contract"
import { describeExpiry, formatUsd } from "./format"
import { Notice } from "./Notice"

export type BalanceState = { balance?: Balance; error?: string }

export function BalanceCard({ balance, error }: BalanceState) {
  if (error) {
    return <Notice tone="error" text={`残高を取得できませんでした: ${error}`} />
  }
  if (!balance) {
    return (
      <div class="panel balance" role="status">
        <span class="visually-hidden">残高を取得しています…</span>
        {["key", "account", "expiry"].map((item) => (
          <div key={item} class={`stat ${item}`}>
            <span class="skeleton" />
          </div>
        ))}
      </div>
    )
  }

  const { key, account } = balance
  const expiry = describeExpiry(key.expiresAt, Date.now())
  return (
    <dl class="panel balance">
      <div class="stat">
        <dt>API キーの残り</dt>
        <dd class="stat-value">
          {key.limitRemaining === null
            ? "上限なし"
            : formatUsd(key.limitRemaining)}
        </dd>
        {key.limit !== null && (
          <dd class="caption">
            <Meter value={key.limitRemaining ?? 0} max={key.limit} />
            上限 {formatUsd(key.limit)}
          </dd>
        )}
      </div>
      {account && (
        <div class="stat">
          <dt>口座の残高</dt>
          <dd class="stat-value">{formatUsd(account.remaining)}</dd>
          <dd class="caption">
            <Meter value={account.remaining} max={account.totalCredits} />
            購入額 {formatUsd(account.totalCredits)}
          </dd>
        </div>
      )}
      <div class="stat expiry">
        <dt>API キーの期限</dt>
        <dd class="stat-value">{expiry.date}</dd>
        {expiry.note && (
          <dd>
            <span class={expiry.soon ? "badge warn" : "badge"}>
              {expiry.note}
            </span>
          </dd>
        )}
      </div>
    </dl>
  )
}

function Meter({ value, max }: { value: number; max: number }) {
  const ratio = max > 0 ? Math.min(Math.max(value / max, 0), 1) : 0
  return (
    <span class="meter" aria-hidden="true">
      <span style={{ width: `${ratio * 100}%` }} />
    </span>
  )
}
