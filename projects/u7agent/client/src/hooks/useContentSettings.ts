import { useCallback } from "react";
import { isNotStoredError } from "../api/http";
import {
  deleteContentApiKey,
  getContentSettings,
  putContentApiKey,
  putContentCost,
  putContentEnabled,
  putContentImageProvider,
  putContentImageSettings,
  putContentSpeechSettings,
  refreshContentCatalog,
} from "../api/settings";
import { CONTENT_IMAGE_SAVED_NOTE, contentImageProviderNote } from "../lib/contentSettings/image";
import { CONTENT_SPEECH_SAVED_NOTE } from "../lib/contentSettings/speech";
import {
  CONTENT_COST_SAVED_NOTE,
  CONTENT_KEY_DELETED_NOTE,
  CONTENT_KEY_SAVED_NOTE,
  CONTENT_SETTINGS_NOTE,
  contentCatalogRefreshNote,
  contentEnabledNote,
  type ContentSavingAction,
} from "../lib/contentSettings/shared";
import { validateApiKey } from "../lib/modelSettings";
import { messageFor } from "../lib/errors";
import { mutationErrorNote } from "../lib/settingsResource";
import type {
  ContentSettingsResponse,
  ImageGenerationProvider,
  UpdateContentCostBody,
  UpdateContentImageBody,
  UpdateContentSpeechBody,
} from "../types";
import { useSettingsResource } from "./useSettingsResource";

export type ContentActionResult = { ok: true } | { ok: false; error: string };
export type ContentKeyActionResult = ContentActionResult;

/**
 * 設定 → コンテンツ生成の state と操作。GET はこの画面を開いたときだけ取り、変更系の応答は GET と
 * 同じ形なので注記を付けてそのまま次の状態にする (SDK への認証反映が無いため health は通さない)。
 */
export function useContentSettings() {
  const {
    settings,
    note,
    saving,
    reloading,
    reload,
    runMutation,
    setSettings,
    setNote,
    setSaving,
    invalidatePendingLoads,
  } = useSettingsResource<ContentSettingsResponse, ContentSavingAction>({
    defaultNote: CONTENT_SETTINGS_NOTE,
    loadErrorLabel: "コンテンツ生成の設定を読み込めませんでした。",
    load: getContentSettings,
  });

  /**
   * 有効 / 無効。保存するとツールの公開状態が変わるため、画面は成功後にエージェントのツール一覧を
   * 取り直す（エージェント編集のツール欄が取得時点のスナップショットを見るため）。
   */
  const setEnabled = useCallback(
    (enabled: boolean): Promise<boolean> =>
      runMutation("enabled", contentEnabledNote(enabled), () => putContentEnabled(enabled)),
    [runMutation],
  );

  const saveKey = useCallback(
    async (apiKey: string): Promise<ContentKeyActionResult> => {
      const invalid = validateApiKey(apiKey);
      if (invalid) {
        setNote({ text: invalid, error: true });
        return { ok: false, error: invalid };
      }
      setSaving("key");
      try {
        const response = await putContentApiKey(apiKey);
        invalidatePendingLoads();
        setSettings(response);
        setNote({ text: CONTENT_KEY_SAVED_NOTE, error: false });
        return { ok: true };
      } catch (error) {
        const message = mutationErrorNote(error, isNotStoredError(error));
        setNote({ text: message, error: true });
        return { ok: false, error: message };
      } finally {
        setSaving(null);
      }
    },
    [invalidatePendingLoads, setNote, setSaving, setSettings],
  );

  const removeKey = useCallback(async (): Promise<ContentKeyActionResult> => {
    setSaving("delete");
    try {
      const response = await deleteContentApiKey();
      invalidatePendingLoads();
      setSettings(response);
      setNote({ text: CONTENT_KEY_DELETED_NOTE, error: false });
      return { ok: true };
    } catch (error) {
      const message = mutationErrorNote(error, isNotStoredError(error));
      setNote({ text: message, error: true });
      return { ok: false, error: message };
    } finally {
      setSaving(null);
    }
  }, [invalidatePendingLoads, setNote, setSaving, setSettings]);

  /**
   * 画像の生成元。キーもモデルも伴わないが、ツール一覧の公開状態が変わるため、保存できたら
   * エージェントのツール一覧も取り直す（画面は保存後に呼ぶ）。
   */
  const saveImageProvider = useCallback(
    (provider: ImageGenerationProvider): Promise<boolean> =>
      runMutation("provider", contentImageProviderNote(provider), () => putContentImageProvider({ provider })),
    [runMutation],
  );

  const saveSelection = useCallback(
    (input: UpdateContentImageBody): Promise<boolean> =>
      runMutation("selection", CONTENT_IMAGE_SAVED_NOTE, () => putContentImageSettings(input)),
    [runMutation],
  );

  const saveSpeech = useCallback(
    (input: UpdateContentSpeechBody): Promise<boolean> =>
      runMutation("speech", CONTENT_SPEECH_SAVED_NOTE, () => putContentSpeechSettings(input)),
    [runMutation],
  );

  /**
   * モデル一覧と価格の再取得。応答は GET と同じ形なのでそのまま次の状態にし、別の読み込みに
   * 上書きされないよう invalidatePendingLoads で無効化する。注記は失敗した系統ごとに分ける。
   */
  const refreshCatalog = useCallback(async (): Promise<boolean> => {
    setSaving("catalog");
    try {
      const response = await refreshContentCatalog();
      const { errors, ...snapshot } = response;
      invalidatePendingLoads();
      setSettings(snapshot);
      const failed = [contentCatalogRefreshNote("image", errors), contentCatalogRefreshNote("speech", errors)].filter(
        (notice) => notice.error,
      );
      setNote({
        text: failed.length === 0 ? "モデル一覧を取得しました。" : failed.map((notice) => notice.text).join(" "),
        error: failed.length > 0,
      });
      return failed.length === 0;
    } catch (error) {
      setNote({ text: `モデル一覧を取得できませんでした。${messageFor(error)}`, error: true });
      return false;
    } finally {
      setSaving(null);
    }
  }, [invalidatePendingLoads, setNote, setSaving, setSettings]);

  /** コストマスタの接続先とトグル。取得しないため、保存後に [カタログ更新] を待つ */
  const saveCost = useCallback(
    async (input: UpdateContentCostBody): Promise<ContentActionResult> => {
      setSaving("cost");
      try {
        const response = await putContentCost(input);
        invalidatePendingLoads();
        setSettings(response);
        setNote({ text: CONTENT_COST_SAVED_NOTE, error: false });
        return { ok: true };
      } catch (error) {
        const message = mutationErrorNote(error, isNotStoredError(error));
        setNote({ text: message, error: true });
        return { ok: false, error: message };
      } finally {
        setSaving(null);
      }
    },
    [invalidatePendingLoads, setNote, setSaving, setSettings],
  );

  return {
    settings,
    note,
    saving,
    reloading,
    reload,
    setEnabled,
    saveKey,
    removeKey,
    saveImageProvider,
    saveSelection,
    saveSpeech,
    saveCost,
    refreshCatalog,
  };
}

export type ContentSettings = ReturnType<typeof useContentSettings>;
