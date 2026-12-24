import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { ALL_THINKING_LEVELS, effortChoices, effortLabel } from "../../lib/composerSettings";
import { cn } from "../../lib/cn";
import {
  AVAILABILITY_SAVE_INITIAL,
  availabilityCounts,
  catalogModelEntries,
  availabilityDraftIsDirty,
  availabilityNotice,
  availabilitySaveConfirmMessage,
  availabilitySaveOnSubmit,
  candidateGroups,
  defaultModelOptions,
  filterCandidateGroups,
  normalizeAllowedModels,
  setAvailabilityProviderModels,
  type AvailabilityDraft,
  type AvailabilitySaveState,
  type CandidateGroup,
} from "../../lib/modelSettings";
import type {
  ModelsSettingsResponse,
  RuntimeModelsResponse,
  ThinkingLevel,
  UpdateModelAvailabilityBody,
} from "../../types";
import { Fold } from "../Fold";
import { CheckIcon, DisclosureChevronIcon } from "../icons";
import { ProviderIcon } from "../ProviderIcon";
import { SelectField } from "../SelectField";
import { ModelDefaultPicker } from "./ModelDefaultPicker";
import { ProviderBadgeTag } from "./ProviderBadgeTag";
import { META_GAP } from "../../lib/metaText";

export type ModelsTabProps = {
  settings: ModelsSettingsResponse;
  catalog: RuntimeModelsResponse | null;
  catalogError: string | null;
  saving: boolean;
  draft: AvailabilityDraft;
  initialDraft: AvailabilityDraft;
  setDraft: Dispatch<SetStateAction<AvailabilityDraft>>;
  onSave: (input: UpdateModelAvailabilityBody) => Promise<ModelsSettingsResponse | null>;
  singleColumn: boolean;
};

/**
 * 「モデルを選ぶ」タブ。選択（allowedModels）とアプリ既定モデルを下書きとして編集する。
 * 下書きは親が持つため、タブを切り替えても未保存の選択は失われない。
 */
export function ModelsTab({
  settings,
  catalog,
  catalogError,
  saving,
  draft,
  initialDraft,
  setDraft,
  onSave,
  singleColumn,
}: ModelsTabProps) {
  const [query, setQuery] = useState("");
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [closedProviders, setClosedProviders] = useState<Set<string>>(new Set());
  const [openedProviders, setOpenedProviders] = useState<Set<string>>(new Set());
  const [saveState, setSaveState] = useState<AvailabilitySaveState>(AVAILABILITY_SAVE_INITIAL);

  // 編集不可は取得失敗 (catalogError) だけで判定する。catalog === null は初期ロード中も真になる
  const blocked = catalogError !== null;
  const loading = catalog === null;
  const groups = candidateGroups(draft, catalog, settings);
  const counts = availabilityCounts(groups);
  const notice = availabilityNotice(draft, catalog);
  const dirty = availabilityDraftIsDirty(draft, initialDraft);
  const filtered = filterCandidateGroups(groups, query, selectedOnly);
  const searching = query.trim() !== "";
  // 選択 0 件は保存不可。空配列を送ると API が制限なしへ正規化し、意図と逆になるため
  const noSelection = counts.selected === 0;
  const canSave = dirty && !saving && !loading && !blocked && !noSelection;
  const confirmMessage = dirty ? availabilitySaveConfirmMessage(saveState, notice) : undefined;
  const authenticatedProviders = groups.filter((group) => group.authenticated).length;
  // 能力は許可リスト適用前のカタログから引く (health の modelOptions は保存済みの許可リストで絞られる)
  const effortModel = draft.defaultModel
    ? catalogModelEntries(catalog).find((entry) => entry.key === draft.defaultModel)
    : undefined;
  const effortLevels = effortModel
    ? effortChoices(effortModel.thinkingLevels ?? ALL_THINKING_LEVELS, draft.defaultThinkingLevel ?? undefined)
    : ALL_THINKING_LEVELS;
  const effortLevelSupported = (level: ThinkingLevel) =>
    !effortModel ||
    (effortModel.supportsThinking !== false &&
      (effortModel.thinkingLevels === undefined || effortModel.thinkingLevels.includes(level)));
  const effortCurrentUnsupported =
    draft.defaultThinkingLevel !== null &&
    effortModel?.thinkingLevels !== undefined &&
    !effortModel.thinkingLevels.includes(draft.defaultThinkingLevel);
  const effortDisabled = saving || loading || blocked || !draft.defaultModel;

  // 下書きが変わったら確認をやり直す (前の内容への同意を、違う内容の保存へ流用しない)
  useEffect(() => {
    setSaveState(AVAILABILITY_SAVE_INITIAL);
  }, [draft]);

  // 折りたたみは既定で閉じる。検索中は当たった provider を、警告のある provider は対処が必要な
  // 状態を見せるため開く。以降の開閉は利用者が持つ
  const isGroupOpen = (provider: string, hasWarning: boolean) =>
    searching || (!closedProviders.has(provider) && (openedProviders.has(provider) || hasWarning));
  const toggleGroup = (provider: string, next: boolean) => {
    setClosedProviders((current) => {
      const updated = new Set(current);
      if (next) updated.delete(provider);
      else updated.add(provider);
      return updated;
    });
    setOpenedProviders((current) => {
      const updated = new Set(current);
      if (next) updated.add(provider);
      else updated.delete(provider);
      return updated;
    });
  };

  const submit = async () => {
    if (!canSave) return;
    // 確認の文言は純関数が組み立てる。send が false の押下では PUT を送らない
    const next = availabilitySaveOnSubmit(saveState, notice);
    setSaveState(next.state);
    if (!next.send) return;
    await onSave({
      allowedModels: normalizeAllowedModels(draft.allowed),
      defaultModel: draft.defaultModel,
      defaultThinkingLevel: draft.defaultThinkingLevel,
    });
  };

  const statusText = saving
    ? "保存中…"
    : blocked
      ? "モデル一覧を取得できないため保存できません。"
      : loading
        ? "モデル一覧を読み込んでいます。"
        : noSelection
          ? "選択したモデルが 0 件のため保存できません。空の選択は API で「制限なし（全モデル）」へ正規化されるため、この画面からは送りません。"
          : confirmMessage
            ? confirmMessage
            : dirty
              ? "モデル候補に未保存の変更があります"
              : "未保存の変更はありません";

  return (
    <div className="flex min-h-0 min-w-0 flex-col">
      <div className="min-h-0 min-w-0 flex-1 scrollbar-thin overflow-x-hidden overflow-y-auto px-4 py-4">
        <div className="mx-auto grid max-w-3xl gap-5">
          <section className="grid gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h3 className="text-2xs font-semibold tracking-label text-ink-faint uppercase">既定の設定</h3>
              {catalog ? <span className="text-2xs text-ink-muted">{counts.available} モデルが利用可能</span> : null}
            </div>
            <div className="grid gap-2 wide:grid-cols-5">
              <div className="grid gap-1 wide:col-span-3">
                <span className="text-2xs text-ink-soft">既定モデル</span>
                <ModelDefaultPicker
                  options={defaultModelOptions(draft, catalog)}
                  value={draft.defaultModel}
                  disabled={saving || loading}
                  onChange={(key) =>
                    setDraft((current) => ({
                      ...current,
                      defaultModel: key,
                      // 既定モデルを外したら Effort の相手が居ないため、下書きでも未設定へ戻す
                      defaultThinkingLevel: key === null ? null : current.defaultThinkingLevel,
                    }))
                  }
                />
              </div>
              <label className="grid gap-1 wide:col-span-2">
                <span className="text-2xs text-ink-soft">既定 Effort</span>
                <SelectField
                  wrapperClassName="w-full"
                  density={singleColumn ? "lg" : "md"}
                  aria-label="既定 Effort"
                  value={draft.defaultThinkingLevel ?? ""}
                  disabled={effortDisabled}
                  onChange={(event) => {
                    const level = (event.currentTarget.value || null) as ThinkingLevel | null;
                    setDraft((current) => ({ ...current, defaultThinkingLevel: level }));
                  }}
                >
                  <option value="">未設定（PI_THINKING）</option>
                  {effortLevels.map((level) => (
                    <option key={level} value={level} disabled={!effortLevelSupported(level)}>
                      {effortLabel(level)}
                    </option>
                  ))}
                </SelectField>
              </label>
            </div>
            {!draft.defaultModel ? (
              <p className="text-2xs leading-relaxed text-ink-muted">
                既定モデルを選ぶと、そのモデルで扱える Effort を選べます。
              </p>
            ) : effortModel?.supportsThinking === false ? (
              <p className="text-2xs leading-relaxed text-ink-muted">
                このモデルは推論に対応していないため、既定 Effort は選べません。
              </p>
            ) : effortCurrentUnsupported && draft.defaultThinkingLevel ? (
              <p className="text-2xs leading-relaxed text-ink-muted">
                保存中の Effort（{effortLabel(draft.defaultThinkingLevel)}
                ）はこのモデルで扱えません。選び直すか未設定にしてください。
              </p>
            ) : (
              <p className="text-2xs leading-relaxed text-ink-muted">
                未設定のときは PI_THINKING、無ければ Medium を使います。
              </p>
            )}
            {noSelection && !loading && !blocked ? (
              <p className="text-2xs leading-relaxed text-ink-muted">
                選択したモデルがありません。「モデル候補」から 1 つ以上選ぶと既定モデルを選べます。
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs">
              <span className="text-ink-soft">新しい会話で選べるモデル</span>
              <span className="text-ink">
                選択 {counts.selected} / 利用可能 {counts.available}
              </span>
              <span className="text-ink-muted">チェックしたモデルだけが候補になります</span>
            </div>
            {notice.warning ? (
              <p role="alert" className="rounded-md border border-warn/40 bg-raised px-2.5 py-1.5 text-2xs text-warn">
                {notice.warning}
              </p>
            ) : null}
          </section>

          <section className="grid gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-line pb-1.5">
              <h3 className="text-2xs font-semibold tracking-label text-ink-faint uppercase">モデル候補</h3>
              {catalog ? (
                <span className="text-2xs text-ink-muted">
                  認証済みの provider {authenticatedProviders}
                  {META_GAP}モデル {counts.available}
                </span>
              ) : null}
            </div>

            {blocked ? (
              <p role="alert" className="rounded-md border border-warn/40 bg-raised px-2.5 py-2 text-2xs text-warn">
                モデル一覧を取得できないため、モデル候補は編集できません。（{catalogError}）
              </p>
            ) : loading ? (
              <p role="status" className="text-2xs text-ink-muted">
                モデル一覧を読み込んでいます。
              </p>
            ) : (
              <>
                <p className="text-2xs leading-relaxed text-ink-soft">
                  新しい会話で使えるモデルを選びます。保存した内容は新しい会話のモデル候補とアプリ既定モデルに効き、開いている会話のモデルは切り替えません。
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="search"
                    className="field min-w-0 flex-1 text-xs"
                    value={query}
                    placeholder="provider / モデル名 / ID で絞り込み"
                    aria-label="モデル候補を絞り込む"
                    onChange={(event) => setQuery(event.currentTarget.value)}
                  />
                  <label className="flex min-h-11 cursor-pointer items-center gap-1.5 text-2xs text-ink-soft">
                    <input
                      type="checkbox"
                      className="size-4 shrink-0 accent-focus"
                      checked={selectedOnly}
                      onChange={(event) => setSelectedOnly(event.currentTarget.checked)}
                    />
                    選択済みのみ
                  </label>
                </div>

                {filtered.length === 0 ? (
                  <p className="rounded-lg border border-line bg-soft px-2.5 py-2 text-xs text-ink-muted">
                    条件に合うモデルがありません。
                  </p>
                ) : (
                  <div className="grid gap-2">
                    {filtered.map((group) => (
                      <CandidateGroupSection
                        key={group.provider}
                        group={group}
                        singleColumn={singleColumn}
                        saving={saving}
                        forceOpen={searching}
                        open={isGroupOpen(group.provider, Boolean(group.warning))}
                        onToggle={toggleGroup}
                        onSelectAll={(selected) =>
                          setDraft((current) =>
                            setAvailabilityProviderModels(current, group.provider, selected, catalog),
                          )
                        }
                        onToggleModel={(key) =>
                          setDraft((current) => {
                            const allowed = current.allowed.includes(key)
                              ? current.allowed.filter((entry) => entry !== key)
                              : [...current.allowed, key];
                            // 外したモデルが既定のまま残ると保存が 400 になるため、同時に未設定へ戻す
                            const defaultModel = current.defaultModel === key ? null : current.defaultModel;
                            return { ...current, allowed, defaultModel };
                          })
                        }
                      />
                    ))}
                  </div>
                )}

                <p className="text-2xs leading-relaxed text-ink-muted">
                  APIキーや認証が設定済みのプロバイダーだけを表示しています。追加するには「プロバイダー」タブで登録します。登録が無いプロバイダーに残った選択は候補に出さず、次に保存したときに外れます。
                </p>
              </>
            )}
          </section>

          {settings.ignoredEnvironmentVariables.length > 0 ? (
            <p className="border-t border-line pt-3 text-2xs leading-relaxed text-warn">
              環境変数{" "}
              {settings.ignoredEnvironmentVariables.map((name) => (
                <code key={name} className="mr-1">
                  {name}
                </code>
              ))}
              は無視されます。設定 → モデル の内容だけが使われるため、デプロイ設定からは削除してください。
            </p>
          ) : null}

          <section className="grid gap-1.5">
            <h3 className="text-2xs font-semibold tracking-label text-ink-faint uppercase">保存について</h3>
            <p className="text-2xs leading-relaxed text-ink-muted">
              登録したキーは暗号化してアプリのデータベース（SQLite）へ保存され、「プロバイダー」タブからのみ変更できます。保存したキーは再表示しません。master
              key（U7AGENT_SECRET_MASTER_KEY）が未設定の間は、保存済みのキーを使えません。保存しても開いている会話のモデルは切り替わりません。
            </p>
          </section>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-line bg-soft px-4 py-2.5">
        <div className="min-w-0 flex-1">
          {saving ? (
            <p role="status" className="text-2xs text-ink-muted">
              保存中…
            </p>
          ) : confirmMessage ? (
            <p role="alert" className="text-2xs leading-relaxed text-warn">
              {confirmMessage}
            </p>
          ) : (
            <p role="status" className={cn("text-2xs leading-relaxed", noSelection ? "text-warn" : "text-ink-muted")}>
              {statusText}
            </p>
          )}
        </div>
        <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">
          {confirmMessage ? (
            <>
              <button
                type="button"
                className="btn-quiet"
                disabled={saving}
                onClick={() => setSaveState(AVAILABILITY_SAVE_INITIAL)}
              >
                キャンセル
              </button>
              <button type="button" className="btn-primary" disabled={!canSave} onClick={() => void submit()}>
                <CheckIcon />
                保存する
              </button>
            </>
          ) : (
            <>
              {dirty ? (
                <button type="button" className="btn-quiet" disabled={saving} onClick={() => setDraft(initialDraft)}>
                  変更を破棄
                </button>
              ) : null}
              <button type="button" className="btn-primary" disabled={!canSave} onClick={() => void submit()}>
                <CheckIcon />
                {saving ? "保存中…" : "モデル候補を保存"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** モデル候補の provider 1 件。折りたたみ中は行を描画しない (開いたときだけ children を組む) */
function CandidateGroupSection({
  group,
  singleColumn,
  saving,
  forceOpen,
  open,
  onToggle,
  onSelectAll,
  onToggleModel,
}: {
  group: CandidateGroup;
  singleColumn: boolean;
  saving: boolean;
  forceOpen: boolean;
  open: boolean;
  onToggle: (provider: string, next: boolean) => void;
  onSelectAll: (selected: boolean) => void;
  onToggleModel: (key: string) => void;
}) {
  const expanded = forceOpen || open;
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-soft">
      {/* 開閉は高さの遷移 (Fold) で見せる。details ではなく aria-expanded のボタンと .tree-fold を使う
          (details::details-content の遷移は Safari で効かない)。折りたたみ中の行は描画しない (数百行になる) */}
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => onToggle(group.provider, !expanded)}
        className="tree-fold-toggle flex w-full cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-2.5 py-2 text-left transition-colors outline-none hover:bg-raised/60 focus-visible:ring-1 focus-visible:ring-focus focus-visible:ring-inset"
      >
        <DisclosureChevronIcon />
        <ProviderIcon provider={group.provider} name={group.name} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-medium text-ink">{group.name}</span>
          <code className="block truncate text-2xs text-ink-ghost">{group.provider}</code>
        </span>
        {singleColumn ? null : (
          <>
            <ProviderBadgeTag badge={group.badge} />
            <span className="min-w-40 shrink-0 text-right text-2xs whitespace-nowrap text-ink-muted tabular-nums">
              利用可能 {group.availableCount}/{group.catalogCount}
              {META_GAP}選択 {group.selectedCount}
            </span>
          </>
        )}
      </button>
      <Fold open={expanded}>
        <div className="grid gap-1 border-t border-line p-2">
          {group.warning ? (
            <p className="rounded-md border border-warn/40 bg-raised px-2.5 py-1.5 text-2xs leading-relaxed text-warn">
              {group.warning}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span className="text-2xs text-ink-muted">APIキーやメモの管理は「プロバイダー」タブで行います</span>
            <span className="flex flex-wrap items-center gap-1.5">
              {group.authenticated ? (
                <button type="button" className="btn-quiet" disabled={saving} onClick={() => onSelectAll(true)}>
                  すべて選択
                </button>
              ) : null}
              <button
                type="button"
                className="btn-quiet"
                disabled={saving || group.selectedCount === 0}
                onClick={() => onSelectAll(false)}
              >
                すべて解除
              </button>
            </span>
          </div>
          {group.rows.length === 0 ? (
            <p className="px-1 py-1 text-2xs text-ink-muted">この provider のモデルはありません。</p>
          ) : (
            <>
              <div className="flex items-center gap-x-3 px-1 text-3xs text-ink-muted">
                <span aria-hidden className="size-4 shrink-0" />
                <span className="min-w-0 flex-1">モデル</span>
                {singleColumn ? null : <span className="min-w-0 flex-1">ID</span>}
              </div>
              {group.rows.map((row) => (
                <label
                  key={row.key}
                  title={row.key}
                  className="flex min-h-9 cursor-pointer items-center gap-x-3 rounded px-1 text-xs transition-colors hover:bg-raised/60"
                >
                  <input
                    type="checkbox"
                    className="size-4 shrink-0 accent-focus"
                    checked={row.checked}
                    disabled={saving}
                    onChange={() => onToggleModel(row.key)}
                  />
                  <span className="min-w-0 flex-1 truncate text-xs text-ink">{row.name}</span>
                  {singleColumn ? null : (
                    <code className="min-w-0 flex-1 truncate text-2xs text-ink-muted" title={row.key}>
                      {row.id}
                    </code>
                  )}
                </label>
              ))}
            </>
          )}
        </div>
      </Fold>
    </div>
  );
}
