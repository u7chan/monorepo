import { useCallback, useEffect, useState } from "react";
import {
  checkGithubApp,
  completeGithubManifest,
  deleteGithubApp,
  getGithubSettings,
  putGithubApp,
  putGithubPin,
  putGithubPublish,
  startGithubManifest,
} from "../api/settings";
import { messageFor } from "../lib/errors";
import {
  GITHUB_APP_DELETED_NOTE,
  GITHUB_APP_SAVED_NOTE,
  GITHUB_PIN_SAVED_NOTE,
  GITHUB_PUBLISH_DISABLED_NOTE,
  GITHUB_PUBLISH_ENABLED_NOTE,
  GITHUB_SETTINGS_LOAD_ERROR,
  GITHUB_SETTINGS_NOTE,
  manifestReturn,
} from "../lib/githubSettings";
import type { GithubAppCheckResponse, GithubSettingsResponse } from "../types";
import { createRequestGate } from "./requestGate";
import { useSettingsResource } from "./useSettingsResource";

export type GithubSettingsAction = "pin" | "app" | "delete" | "create" | "publish";

/** 応答の CSP に触れず、この画面ごと GitHub の作成画面へ移る */
function submitManifest(action: string, manifest: string): void {
  const form = document.createElement("form");
  form.method = "post";
  form.action = action;
  const input = document.createElement("input");
  input.type = "hidden";
  input.name = "manifest";
  input.value = manifest;
  form.append(input);
  document.body.append(form);
  form.submit();
}

/** 設定 → GitHub の state と操作 */
export function useGithubSettings() {
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<GithubAppCheckResponse | null>(null);
  const [beginCheck] = useState(createRequestGate);
  // 登録が変わったら、前の App で確かめた結果も、確かめている途中の応答も使わない
  const clearChecked = useCallback(() => {
    beginCheck();
    setChecked(null);
    setChecking(false);
  }, [beginCheck]);
  const { settings, note, saving, reloading, reload, runMutation, setNote, setSaving, setSettings } =
    useSettingsResource<GithubSettingsResponse, GithubSettingsAction>({
      defaultNote: GITHUB_SETTINGS_NOTE,
      loadErrorLabel: GITHUB_SETTINGS_LOAD_ERROR,
      load: getGithubSettings,
      onApply: clearChecked,
    });

  useEffect(() => {
    const returned = manifestReturn(window.location.search);
    if (!returned) return;
    const { pathname, hash } = window.location;
    window.history.replaceState(window.history.state, "", `${pathname}${returned.rest}${hash}`);
    void runMutation("create", GITHUB_APP_SAVED_NOTE, () => completeGithubManifest(returned.code, returned.state));
  }, [runMutation]);

  const savePin = useCallback(
    (newPin: string, currentPin?: string) =>
      runMutation("pin", GITHUB_PIN_SAVED_NOTE, () => putGithubPin(newPin, currentPin)),
    [runMutation],
  );
  const saveApp = useCallback(
    (pin: string, appId: string, privateKey: string) =>
      runMutation("app", GITHUB_APP_SAVED_NOTE, () => putGithubApp(pin, appId, privateKey)),
    [runMutation],
  );
  const removeApp = useCallback(
    (pin: string) => runMutation("delete", GITHUB_APP_DELETED_NOTE, () => deleteGithubApp(pin)),
    [runMutation],
  );

  const setPublish = useCallback(
    (enabled: boolean, pin?: string) =>
      runMutation("publish", enabled ? GITHUB_PUBLISH_ENABLED_NOTE : GITHUB_PUBLISH_DISABLED_NOTE, () =>
        putGithubPublish(enabled, pin),
      ),
    [runMutation],
  );

  const createApp = useCallback(
    async (pin: string): Promise<void> => {
      setSaving("create");
      try {
        const { action, manifest } = await startGithubManifest(pin);
        submitManifest(action, manifest);
      } catch (error) {
        setNote({ text: messageFor(error), error: true });
        setSaving(null);
      }
    },
    [setNote, setSaving],
  );

  const check = useCallback(async (): Promise<void> => {
    const canApply = beginCheck();
    setChecking(true);
    try {
      const result = await checkGithubApp();
      if (!canApply()) return;
      setChecked(result);
      setSettings((current) => (current?.app ? { ...current, app: { ...current.app, slug: result.slug } } : current));
      setNote({ text: GITHUB_SETTINGS_NOTE, error: false });
    } catch (error) {
      if (!canApply()) return;
      setChecked(null);
      setNote({ text: messageFor(error), error: true });
    } finally {
      if (canApply()) setChecking(false);
    }
  }, [beginCheck, setNote, setSettings]);

  return {
    settings,
    note,
    saving,
    reloading,
    reload,
    savePin,
    saveApp,
    removeApp,
    setPublish,
    createApp,
    checking,
    checked,
    check,
  };
}

export type GithubSettings = ReturnType<typeof useGithubSettings>;
