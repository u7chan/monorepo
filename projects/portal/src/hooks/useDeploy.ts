// イメージタグの取得とデプロイ起動を、カード/行の表示状態から分離する。
// タグ一覧は Deploy を開いたときだけ取り、30 秒の一覧更新では叩き直さない。

import { useCallback, useState } from "react";
import { readJsonBody, requestJson } from "../lib/apiClient";
import { initialDeployTag } from "../lib/deployPlan";
import type { TrackedDeploy } from "../lib/deployTracking";
import type {
  Container,
  DeployOptionsResponse,
  DeployResponse,
  ImageTagOption,
} from "../types/container";

export interface DeployController {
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
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const [tags, setTags] = useState<ImageTagOption[]>([]);
  const [currentTag, setCurrentTag] = useState("");
  const [selectedTag, setSelectedTag] = useState("");
  const [error, setError] = useState<string | null>(null);

  const close = useCallback(() => {
    setIsOpen(false);
    setError(null);
  }, []);

  const loadOptions = useCallback(async () => {
    setIsOpen(true);
    setLoading(true);
    setError(null);

    try {
      const body = await requestJson(
        `/api/containers/${encodeURIComponent(container.id)}/deploy-options`,
        (status) => `Failed to load image tags (${status})`,
        { parseOk: readJsonBody },
      );

      const data = body as Partial<DeployOptionsResponse> | null;
      const nextTags = Array.isArray(data?.tags) ? data.tags.filter(isTagOption) : [];
      const nextCurrent = typeof data?.currentTag === "string" ? data.currentTag : "";

      setTags(nextTags);
      setCurrentTag(nextCurrent);
      setSelectedTag(initialDeployTag(nextTags, nextCurrent));
    } catch (loadError) {
      setTags([]);
      setSelectedTag("");
      setError(loadError instanceof Error ? loadError.message : "Failed to load image tags");
    } finally {
      setLoading(false);
    }
  }, [container.id]);

  const chooseAnother = useCallback(() => {
    onDeployDismissed?.(container);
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

  const submit = useCallback(async () => {
    if (!selectedTag || pending) {
      return;
    }

    setPending(true);
    setError(null);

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
      setError(deployError instanceof Error ? deployError.message : "Deploy request failed");
    } finally {
      setPending(false);
    }
  }, [container, onDeployStarted, pending, selectedTag]);

  return {
    isOpen,
    loading,
    pending,
    tags,
    currentTag,
    selectedTag,
    error,
    tracked,
    toggle,
    close,
    selectTag: setSelectedTag,
    submit,
    chooseAnother,
  };
}
