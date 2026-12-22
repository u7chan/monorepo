// イメージタグの取得とデプロイ起動を、カード/行の表示状態から分離する。
// タグ一覧は Deploy を開いたときだけ取り、30 秒の一覧更新では叩き直さない。

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { readJsonBody, requestJson } from "../lib/apiClient";
import {
  EMPTY_DEPLOY_OPTIONS,
  hasOptionsFor,
  needsOptionsFor,
  reduceDeployOptions,
} from "../lib/deployOptions";
import type { TrackedDeploy } from "../lib/deployTracking";
import type {
  Container,
  DeployOptionsResponse,
  DeployResponse,
  ImageTagOption,
} from "../types/container";

export interface DeployController {
  containerId: string;
  isOpen: boolean;
  loading: boolean;
  pending: boolean;
  tags: ImageTagOption[];
  currentTag: string;
  selectedTag: string;
  error: string | null;
  /** 起動済みのデプロイ。欄はビルドの選択ではなく経過を出す */
  tracked: TrackedDeploy | undefined;
  toggle: () => void;
  close: () => void;
  selectTag: (tag: string) => void;
  submit: () => Promise<void>;
  chooseAnother: () => void;
}

function isTagOption(value: unknown): value is ImageTagOption {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Record<string, unknown>).tag === "string"
  );
}

export interface DeployTrackingProps {
  deploy?: TrackedDeploy;
  onDeployStarted?: (container: Container, tag: string, workflowUrl: string | null) => void;
  onDeployDismissed?: (container: Container) => void;
}

export function useDeploy(
  container: Container,
  { deploy: tracked, onDeployStarted, onDeployDismissed }: DeployTrackingProps,
): DeployController {
  const [isOpen, setIsOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [options, dispatch] = useReducer(reduceDeployOptions, EMPTY_DEPLOY_OPTIONS);
  const requestCount = useRef(0);
  const { selectedTag } = options;
  const ready = hasOptionsFor(options, container.id);

  const close = useCallback(() => {
    setIsOpen(false);
    dispatch({ type: "error-cleared" });
  }, []);

  const loadOptions = useCallback(async () => {
    const id = requestCount.current + 1;
    requestCount.current = id;
    dispatch({ type: "requested", id, containerId: container.id });

    try {
      const body = await requestJson(
        `/api/containers/${encodeURIComponent(container.id)}/deploy-options`,
        (status) => `Failed to load image tags (${status})`,
        { parseOk: readJsonBody },
      );

      const data = body as Partial<DeployOptionsResponse> | null;
      dispatch({
        type: "loaded",
        id,
        tags: Array.isArray(data?.tags) ? data.tags.filter(isTagOption) : [],
        currentTag: typeof data?.currentTag === "string" ? data.currentTag : "",
      });
    } catch (loadError) {
      dispatch({
        type: "failed",
        id,
        error: loadError instanceof Error ? loadError.message : "Failed to load image tags",
      });
    }
  }, [container.id]);

  // 選択欄を開いたままコンテナが作り直されたら、稼働中のタグから取り直す。
  const outdated = isOpen && !tracked && !pending && needsOptionsFor(options, container.id);
  useEffect(() => {
    if (outdated) {
      void loadOptions();
    }
  }, [loadOptions, outdated]);

  const chooseAnother = useCallback(() => {
    onDeployDismissed?.(container);
    setIsOpen(true);
    void loadOptions();
  }, [container, loadOptions, onDeployDismissed]);

  const toggle = useCallback(() => {
    if (isOpen) {
      close();
      return;
    }
    if (tracked && tracked.finishedAt === undefined) {
      setIsOpen(true);
      return;
    }
    chooseAnother();
  }, [chooseAnother, close, isOpen, tracked]);

  const selectTag = useCallback((tag: string) => dispatch({ type: "selected", tag }), []);

  const submit = useCallback(async () => {
    if (!ready || !selectedTag || pending) {
      return;
    }

    setPending(true);
    dispatch({ type: "error-cleared" });

    try {
      const body = await requestJson(
        "/api/deployments",
        (status) => `Deploy request failed (${status})`,
        {
          init: {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ containerId: container.id, tag: selectedTag }),
          },
          parseOk: readJsonBody,
        },
      );

      const data = body as Partial<DeployResponse> | null;
      onDeployStarted?.(
        container,
        selectedTag,
        typeof data?.workflowUrl === "string" ? data.workflowUrl : null,
      );
    } catch (deployError) {
      dispatch({
        type: "submit-failed",
        error: deployError instanceof Error ? deployError.message : "Deploy request failed",
      });
    } finally {
      setPending(false);
    }
  }, [container, onDeployStarted, pending, ready, selectedTag]);

  return {
    containerId: container.id,
    isOpen,
    loading: !ready,
    pending,
    tags: options.tags,
    currentTag: options.currentTag,
    selectedTag,
    error: options.error,
    tracked,
    toggle,
    close,
    selectTag,
    submit,
    chooseAnother,
  };
}
