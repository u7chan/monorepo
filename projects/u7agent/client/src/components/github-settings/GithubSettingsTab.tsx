import { useState, type ReactNode } from "react";
import type { GithubSettings } from "../../hooks/useGithubSettings";
import {
  GITHUB_APP_DELETE_CONFIRM,
  GITHUB_NOT_REGISTRABLE_NOTE,
  GITHUB_PIN_LENGTH,
  GITHUB_RELAY_MISSING_NOTE,
  githubPublishBlocked,
  githubInstallUrl,
  githubPermissionsUrl,
  githubStatusBadge,
  isCompletePin,
  newPinProblem,
} from "../../lib/githubSettings";
import type { GithubSettingsResponse } from "../../types";
import { useConfirm } from "../ConfirmProvider";
import { CheckIcon, DisclosureChevronIcon, ExternalLinkIcon, GitHubIcon, TrashIcon } from "../icons";
import { PinInput } from "../PinInput";
import { MetaChip } from "../model-settings/MetaChip";

type Props = { settings: GithubSettingsResponse; github: GithubSettings };

function Section({ title, badge, children }: { title: string; badge?: ReactNode; children: ReactNode }) {
  return (
    <section className="grid gap-3 rounded-lg border border-line bg-soft p-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h3 className="text-2xs font-semibold text-ink-soft">{title}</h3>
        {badge}
      </div>
      {children}
    </section>
  );
}

function Fold({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="border-t border-line pt-2">
      <summary className="disclosure-summary flex min-h-8 cursor-pointer items-center gap-1.5 rounded text-xs text-ink outline-none focus-visible:ring-1 focus-visible:ring-focus">
        <DisclosureChevronIcon />
        {summary}
      </summary>
      <div className="grid gap-3 pt-2">{children}</div>
    </details>
  );
}

/** PIN の設定と変更。最初の 1 回だけ、今の PIN を聞かない */
function PinForm({ settings, github }: Props) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeated, setRepeated] = useState("");
  const problem = newPinProblem(next, repeated);
  const busy = github.saving !== null;
  const submit = async () => {
    const saved = await github.savePin(next, settings.pinSet ? current : undefined);
    // 間違えた 6 桁が残ると、続けて打った数字が入らない
    setCurrent("");
    if (!saved) return;
    setNext("");
    setRepeated("");
  };
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {settings.pinSet ? <PinInput label="今の PIN" value={current} onChange={setCurrent} /> : null}
      <PinInput label={`新しい PIN（数字 ${GITHUB_PIN_LENGTH} 桁）`} value={next} onChange={setNext} />
      <PinInput label="新しい PIN（確認）" value={repeated} onChange={setRepeated} />
      {problem && isCompletePin(next) && isCompletePin(repeated) ? (
        <p role="alert" className="text-2xs text-danger-text">
          {problem}
        </p>
      ) : null}
      <button
        type="submit"
        className="btn-primary justify-self-start text-xs"
        disabled={busy || problem !== undefined || (settings.pinSet && !isCompletePin(current))}
      >
        <CheckIcon />
        {settings.pinSet ? "PIN を変更" : "PIN を設定"}
      </button>
    </form>
  );
}

/** App の作成・手入力・削除。どれも同じ PIN の欄を使う */
function AppForms({ settings, github }: Props) {
  const confirm = useConfirm();
  const [pin, setPin] = useState("");
  const [appId, setAppId] = useState("");
  const [privateKey, setPrivateKey] = useState("");
  const locked = github.saving !== null || !isCompletePin(pin);
  const blocked = locked || !settings.registrable;

  const saveApp = async () => {
    const saved = await github.saveApp(pin, appId.trim(), privateKey);
    setPin("");
    if (!saved) return;
    setAppId("");
    setPrivateKey("");
  };
  const remove = async () => {
    if (!(await confirm(GITHUB_APP_DELETE_CONFIRM))) return;
    await github.removeApp(pin);
    setPin("");
  };
  const createApp = async () => {
    await github.createApp(pin);
    setPin("");
  };

  return (
    <>
      <PinInput label="承認用の PIN" value={pin} onChange={setPin} />
      <div className="grid gap-1.5">
        <button
          type="button"
          className="btn-primary justify-self-start text-xs"
          disabled={blocked}
          onClick={() => void createApp()}
        >
          <GitHubIcon />
          {settings.app ? "GitHub App を作り直す" : "GitHub App を作成"}
        </button>
        <p className="text-2xs leading-relaxed text-ink-muted">
          GitHub の画面へ移ります。必要な権限は入力済みなので、名前を確かめて作成すると、ここへ戻って登録まで済みます。
          戻り先として、この画面の URL を GitHub へ渡します。
        </p>
      </div>
      <Fold summary="作成済みの App を手で登録する">
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void saveApp();
          }}
        >
          <label className="grid gap-1">
            <span className="text-2xs text-ink-faint">App ID</span>
            <input
              className="field text-xs"
              type="text"
              value={appId}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setAppId(event.currentTarget.value)}
            />
          </label>
          <label className="grid gap-1">
            <span className="text-2xs text-ink-faint">秘密鍵（PEM の BEGIN から END の行まで）</span>
            <textarea
              className="field min-h-24 resize-y font-mono text-xs"
              value={privateKey}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setPrivateKey(event.currentTarget.value)}
            />
          </label>
          <button
            type="submit"
            className="btn-primary justify-self-start text-xs"
            disabled={blocked || appId.trim() === "" || privateKey.trim() === ""}
          >
            <CheckIcon />
            {settings.app ? "上書き保存" : "保存"}
          </button>
        </form>
      </Fold>
      {settings.app ? (
        <button
          type="button"
          className="btn-quiet justify-self-start text-xs"
          disabled={locked}
          onClick={() => void remove()}
        >
          <TrashIcon />
          登録を消す
        </button>
      ) : null}
    </>
  );
}

/** 使うリポジトリの選択と、GitHub へ届くかの確認 */
function Connection({ settings, github }: Props) {
  const { checked, checking, check } = github;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <a className="btn-quiet text-xs" href={githubInstallUrl(settings.app?.slug)} target="_blank" rel="noreferrer">
          リポジトリを選ぶ
          <ExternalLinkIcon />
        </a>
        <button
          type="button"
          className="btn-quiet text-xs"
          disabled={checking || !settings.keyAvailable || !settings.relayConfigured}
          onClick={() => void check()}
        >
          {checking ? "確認中…" : "接続を確認"}
        </button>
      </div>
      <div role="status" className="grid gap-1 text-2xs leading-relaxed text-ink-muted">
        {checked?.problem ? <p className="break-words text-warn-text">{checked.problem}</p> : null}
        {checked && !checked.problem ? (
          checked.repositories.length === 0 ? (
            <p>使える公開リポジトリがありません。「リポジトリを選ぶ」から選んでください。</p>
          ) : (
            <>
              <p className="text-ok">使えるリポジトリ（{checked.repositories.length} 件）</p>
              <ul className="grid gap-0.5 font-mono text-ink">
                {checked.repositories.map((name) => (
                  <li key={name} className="break-words">
                    {name}
                  </li>
                ))}
              </ul>
            </>
          )
        ) : null}
        {checked && !checked.problem && !checked.issues ? (
          <div className="grid gap-1.5 border-t border-line pt-2">
            <p className="text-warn-text">
              Issue を操作する権限がありません。PR の機能はこのまま使えます。Issue も使うには、次の 2 つが必要です。
            </p>
            <ol className="grid list-decimal gap-0.5 pl-4">
              <li>「権限を開く」の Repository permissions で、Issues を Read and write にして保存する</li>
              <li>「リポジトリを選ぶ」で使うアカウントを開き、権限の変更（Review request）を承認する</li>
            </ol>
            <a
              className="btn-quiet justify-self-start text-xs"
              href={githubPermissionsUrl(checked.slug)}
              target="_blank"
              rel="noreferrer"
            >
              権限を開く
              <ExternalLinkIcon />
            </a>
          </div>
        ) : null}
        {checked ? null : <p>使えるのは、GitHub の画面で選んだ公開リポジトリだけです。</p>}
      </div>
    </>
  );
}

/** 全会話に効く元栓。有効にするときだけ PIN を求め、止めるのはすぐできる */
function PublishSwitch({ settings, github }: Props) {
  const [pin, setPin] = useState("");
  const blocked = githubPublishBlocked(settings);
  const busy = github.saving !== null;
  const enable = async () => {
    await github.setPublish(true, pin);
    setPin("");
  };
  return (
    <>
      <p className="text-2xs leading-relaxed text-ink-muted">
        有効にすると、会話の入力欄の上に「GitHub 連携」の切替が出ます。会話ごとの既定はオフで、公開の前には毎回 PIN
        を求めます。u7agent の API には、サンドボックスから届かない配備で使ってください。
      </p>
      {settings.publishEnabled ? (
        <button
          type="button"
          className="btn-quiet justify-self-start text-xs"
          disabled={busy}
          onClick={() => void github.setPublish(false)}
        >
          止める
        </button>
      ) : blocked ? (
        <p className="text-xs text-ink">{blocked}</p>
      ) : (
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void enable();
          }}
        >
          <PinInput label="承認用の PIN" value={pin} onChange={setPin} />
          <button
            type="submit"
            className="btn-primary justify-self-start text-xs"
            disabled={busy || !isCompletePin(pin)}
          >
            <CheckIcon />
            有効にする
          </button>
        </form>
      )}
    </>
  );
}

export function GithubSettingsTab({ settings, github }: Props) {
  const badge = githubStatusBadge(settings);
  const { app } = settings;
  return (
    <div className="min-h-0 min-w-0 scrollbar-thin overflow-x-hidden overflow-y-auto px-4 py-4">
      <div className="mx-auto grid max-w-3xl gap-3">
        <Section title="GitHub App" badge={<MetaChip tone={badge.tone}>{badge.label}</MetaChip>}>
          {settings.registrable ? null : (
            <p role="alert" className="text-2xs leading-relaxed text-warn-text">
              {GITHUB_NOT_REGISTRABLE_NOTE}
            </p>
          )}
          {settings.relayConfigured ? null : (
            <p role="status" className="text-2xs leading-relaxed text-warn-text">
              {GITHUB_RELAY_MISSING_NOTE}
            </p>
          )}
          {settings.keyErrorMessage ? (
            <p role="alert" className="text-2xs leading-relaxed break-words text-warn-text">
              {settings.keyErrorMessage}
            </p>
          ) : null}
          {app ? (
            <>
              <p className="text-xs break-words text-ink">
                {app.slug ? <span className="font-semibold text-ink-strong">{app.slug} </span> : null}
                <span className="text-ink-muted">App ID {app.appId}</span>
              </p>
              <Connection settings={settings} github={github} />
              <Fold summary="登録を変更する・消す">
                <AppForms settings={settings} github={github} />
              </Fold>
            </>
          ) : settings.pinSet ? (
            <AppForms settings={settings} github={github} />
          ) : (
            <p className="text-xs text-ink">先に、下で承認用の PIN を設定してください。</p>
          )}
        </Section>

        <Section
          title="承認用の PIN"
          badge={<MetaChip tone={settings.pinSet ? "ok" : "muted"}>{settings.pinSet ? "設定済み" : "未設定"}</MetaChip>}
        >
          <p className="text-2xs leading-relaxed text-ink-muted">
            GitHub App の変更と、PR を作る前の承認で入力します。エージェントが代わりに承認できないようにするための PIN
            なので、会話には書かず、123456
            や誕生日のような推測しやすい番号は避けてください。忘れると、この画面からは解除できません。
          </p>
          {settings.pinSet ? (
            <Fold summary="PIN を変更する">
              <PinForm settings={settings} github={github} />
            </Fold>
          ) : (
            <PinForm settings={settings} github={github} />
          )}
        </Section>

        <Section
          title="会話からの GitHub 利用"
          badge={
            <MetaChip tone={settings.publishEnabled ? "ok" : "muted"}>
              {settings.publishEnabled ? "有効" : "無効"}
            </MetaChip>
          }
        >
          <PublishSwitch settings={settings} github={github} />
        </Section>
      </div>
    </div>
  );
}
