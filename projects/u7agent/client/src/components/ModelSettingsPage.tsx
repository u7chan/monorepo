import { useRef, useState } from "react";
import { useModelSettings, type ModelSettings } from "../hooks/useModelSettings";
import {
  availabilityDraftState,
  pruneAvailabilityDraft,
  providerDraftBase,
  withProviderDraft,
  type AvailabilityDraft,
  type AvailabilityDraftState,
  type ProviderDraft,
} from "../lib/modelSettings";
import { DEFAULT_MODELS_SUBSECTION, MODELS_SUBSECTIONS, type ModelsSubsection } from "../lib/settingsNav";
import type { Health, ModelOption, SessionSummary } from "../types";
import { ReloadButton } from "./ReloadButton";
import { ModelsTab } from "./model-settings/ModelsTab";
import { ProvidersTab } from "./model-settings/ProvidersTab";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsPageLayout";
import { SettingsPlaceholder } from "./SettingsPlaceholder";
import { SettingsTabs } from "./SettingsTabs";
import { TabToolbar } from "./TabToolbar";

export type ModelSettingsPageProps = SettingsPageProps & {
  /** キーの変更後に composer のモデル候補を更新する (画面を開いている間だけ使う) */
  onRefreshHealth: (isCurrent?: () => boolean) => Promise<Health | null>;
  /** 最終使用の導出元。facade が持つセッション一覧を渡す (この画面では取得しない) */
  sessions: SessionSummary[];
  /** 既定 Effort の候補に使う実効モデル能力 (health の modelOptions) */
  modelOptions: ModelOption[];
  /** 一覧の初回取得に成功したか。false の間は最終使用の行を出さない */
  sessionsLoaded: boolean;
  /** URL が決めるタブ。既定は「モデルを選ぶ」 */
  modelsSubsection: ModelsSubsection;
  onSelectModelsSubsection: (subsection: ModelsSubsection) => void;
};

/**
 * 設定 → モデル。「モデルを選ぶ / プロバイダー」の 2 タブを持ち、表示の正は URL
 * (`/settings/models`、`/settings/models/providers`) に置く。カタログ全件は起動のたびに読まない。
 */
export function ModelSettingsPage({
  onRefreshHealth,
  modelsSubsection,
  onSelectModelsSubsection,
  singleColumn,
  onBack,
  onOpenNav,
  sessions,
  sessionsLoaded,
  modelOptions,
}: ModelSettingsPageProps) {
  const modelSettings = useModelSettings({ onRefreshHealth });
  return (
    <ModelSettingsView
      modelSettings={modelSettings}
      modelsSubsection={modelsSubsection}
      onSelectModelsSubsection={onSelectModelsSubsection}
      sessions={sessions}
      sessionsLoaded={sessionsLoaded}
      modelOptions={modelOptions}
      singleColumn={singleColumn}
      onBack={onBack}
      onOpenNav={onOpenNav}
    />
  );
}

/** 取得前の下書きの置き場。settings が届くと同じ render で保存値から作り直す */
const EMPTY_DRAFT: AvailabilityDraft = { allowed: [], defaultModel: null, defaultThinkingLevel: null };

export function ModelSettingsView({
  modelSettings,
  sessions = [],
  sessionsLoaded = false,
  modelOptions = [],
  singleColumn = false,
  modelsSubsection = DEFAULT_MODELS_SUBSECTION,
  onSelectModelsSubsection,
  onBack,
  onOpenNav,
}: SettingsPageProps & {
  modelSettings: ModelSettings;
  sessions?: SessionSummary[];
  sessionsLoaded?: boolean;
  modelOptions?: ModelOption[];
  modelsSubsection?: ModelsSubsection;
  onSelectModelsSubsection?: (subsection: ModelsSubsection) => void;
}) {
  const {
    settings,
    catalog,
    catalogError,
    note,
    saving,
    savingAvailability,
    reloading,
    refreshing,
    reload,
    refreshCatalog,
    save,
    saveMemo,
    saveAvailability,
    remove,
    resync,
    createCustom,
    updateCustom,
    removeCustom,
    probeCustom,
    startLogin,
    submitLoginCode,
    selectLoginMethod,
    cancelLogin,
    signOut,
  } = modelSettings;
  // モデルの下書きは両タブの親が持つ。タブを切り替えて片方が unmount しても、未保存の選択と既定モデルを失わない
  const [draft, setDraft] = useState<AvailabilityDraft>(EMPTY_DRAFT);
  // provider 詳細の入力下書き (apiKey / memo) も同じ親が持つ。タブ切替・provider 切替・検索で失わない
  const [providerDrafts, setProviderDrafts] = useState<Record<string, ProviderDraft>>({});
  // 更新はフィールド単位にする。保存 Promise の待機中に入力された他方の値を、古いスナップショットで上書きしない
  const updateProviderDraft = (provider: string, patch: Partial<ProviderDraft>) => {
    const setting = settings?.providers.find((entry) => entry.provider === provider);
    setProviderDrafts((current) =>
      withProviderDraft(current, provider, setting ? providerDraftBase(setting) : { apiKey: "", memo: "" }, patch),
    );
  };
  const appliedDraft = useRef<AvailabilityDraftState | null>(null);
  // 比較基準は保存値が変わったときと、カタログ無しで作った初期値をまだカタログつきで作り直して
  // いないときだけ作り直す。カタログの更新 (キー操作での再取得・取得失敗) だけでは、編集中の下書きを置換しない
  const nextDraftState = settings ? availabilityDraftState(appliedDraft.current, settings, catalog) : null;
  if (nextDraftState && nextDraftState !== appliedDraft.current) {
    appliedDraft.current = nextDraftState;
    setDraft(nextDraftState.initial);
  } else if (nextDraftState) {
    // カタログの更新で認証が外れた provider の選択は、表示と同じ判定で下書きと比較基準から落とす
    const prunedDraft = pruneAvailabilityDraft(draft, catalog);
    const prunedInitial = pruneAvailabilityDraft(nextDraftState.initial, catalog);
    if (prunedDraft !== draft || prunedInitial !== nextDraftState.initial) {
      appliedDraft.current = { ...nextDraftState, initial: prunedInitial };
      setDraft(prunedDraft);
    }
  }
  const draftState = appliedDraft.current;

  return (
    <SettingsPageLayout
      eyebrow="MODELS"
      title="モデル"
      caption="使うモデルと、プロバイダーごとのAPIキーを設定します。"
      toolbar={
        <TabToolbar
          actions={
            <>
              <ReloadButton
                onClick={() => void refreshCatalog()}
                disabled={refreshing || settings?.runtimeAvailable === false || catalogError !== null}
              >
                {refreshing ? "更新中" : "カタログ更新"}
              </ReloadButton>
              <ReloadButton onClick={() => void reload()} disabled={reloading}>
                再読み込み
              </ReloadButton>
            </>
          }
        />
      }
      tabs={
        <SettingsTabs
          items={MODELS_SUBSECTIONS}
          active={modelsSubsection}
          onSelect={onSelectModelsSubsection}
          ariaLabel="モデルの設定"
          singleColumn={singleColumn}
        />
      }
      note={note}
      singleColumn={singleColumn}
      onOpenNav={onOpenNav}
      onBack={onBack}
    >
      {settings ? (
        modelsSubsection === "providers" ? (
          <ProvidersTab
            settings={settings}
            catalog={catalog}
            catalogError={catalogError}
            saving={saving}
            sessions={sessions}
            sessionsLoaded={sessionsLoaded}
            singleColumn={singleColumn}
            onSave={save}
            onSaveMemo={saveMemo}
            onDelete={remove}
            onResync={resync}
            onLogin={startLogin}
            onSubmitLoginCode={submitLoginCode}
            onSelectLoginMethod={selectLoginMethod}
            onCancelLogin={cancelLogin}
            onSignOut={signOut}
            onCreateCustom={createCustom}
            onUpdateCustom={updateCustom}
            onDeleteCustom={removeCustom}
            onProbeCustom={probeCustom}
            drafts={providerDrafts}
            onChangeDraft={updateProviderDraft}
            onOpenModels={() => onSelectModelsSubsection?.(DEFAULT_MODELS_SUBSECTION)}
          />
        ) : (
          <ModelsTab
            settings={settings}
            catalog={catalog}
            catalogError={catalogError}
            modelOptions={modelOptions}
            saving={savingAvailability}
            draft={draft}
            initialDraft={draftState?.initial ?? draft}
            setDraft={setDraft}
            onSave={saveAvailability}
            singleColumn={singleColumn}
          />
        )
      ) : (
        <SettingsPlaceholder label="プロバイダーの認証状態" note={note} />
      )}
    </SettingsPageLayout>
  );
}
