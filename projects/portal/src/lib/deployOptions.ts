// デプロイ欄の候補と選択。候補は「どのコンテナに対して取ったか」と一体で扱う。
// 欄を開いたままコンテナが作り直されると、稼働中のタグが変わり、
// 同じ選択が Redeploy から Roll back に変わりうるため。

import type { ImageTagOption } from "../types/container";
import { initialDeployTag } from "./deployPlan";

export interface DeployOptions {
  /** 最後に始めた取得。これ以外の応答は古いので捨てる */
  request: { id: number; containerId: string } | null;
  /** 候補 (または取得の失敗) が、どのコンテナのものか */
  loadedFor: string | null;
  tags: ImageTagOption[];
  currentTag: string;
  selectedTag: string;
  error: string | null;
}

export type DeployOptionsEvent =
  | { type: "requested"; id: number; containerId: string }
  | { type: "loaded"; id: number; tags: ImageTagOption[]; currentTag: string }
  | { type: "failed"; id: number; error: string }
  | { type: "selected"; tag: string }
  | { type: "submit-failed"; error: string }
  | { type: "error-cleared" };

export const EMPTY_DEPLOY_OPTIONS: DeployOptions = {
  request: null,
  loadedFor: null,
  tags: [],
  currentTag: "",
  selectedTag: "",
  error: null,
};

export function reduceDeployOptions(
  state: DeployOptions,
  event: DeployOptionsEvent,
): DeployOptions {
  switch (event.type) {
    case "requested":
      return {
        ...EMPTY_DEPLOY_OPTIONS,
        request: { id: event.id, containerId: event.containerId },
      };
    case "loaded":
      if (state.request?.id !== event.id) {
        return state;
      }
      return {
        ...state,
        loadedFor: state.request.containerId,
        tags: event.tags,
        currentTag: event.currentTag,
        selectedTag: initialDeployTag(event.tags, event.currentTag),
      };
    case "failed":
      if (state.request?.id !== event.id) {
        return state;
      }
      return { ...state, loadedFor: state.request.containerId, error: event.error };
    case "selected":
      return { ...state, selectedTag: event.tag };
    case "submit-failed":
      return { ...state, error: event.error };
    case "error-cleared":
      return { ...state, error: null };
  }
}

/** 今のコンテナに対する候補が揃っているか。揃うまでは選択も送信もさせない */
export function hasOptionsFor(state: DeployOptions, containerId: string): boolean {
  return state.loadedFor === containerId;
}

/** 今のコンテナに対する取得をまだ始めていないか */
export function needsOptionsFor(state: DeployOptions, containerId: string): boolean {
  return state.request?.containerId !== containerId;
}
