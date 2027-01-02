import { client, ensureOk, read } from "./http";
import type {
  CreateSharedContentBody,
  PreviewSharedContentBody,
  SharedContentExclusionsResponse,
  SharedContentMutationResponse,
  SharedContentPreviewResponse,
  SharedContentResponse,
  SharedContentsResponse,
  SharedContentStopResponse,
  SharedContentThumbnailResponse,
} from "../types";

/** 公開は非同期なので、`publishing` の間は状態を読み直す。管理一覧は `getAllSharedContents` を使う */
export const getSharedContents = async (sessionId: string, signal?: AbortSignal): Promise<SharedContentsResponse> => {
  const res = await ensureOk(client.api["shared-contents"].$get({ query: { sessionId } }, { init: { signal } }));
  return res.json();
};

/** 全共有物の一覧。設定 → 共有 の管理一覧が使う（会話では絞らない） */
export const getAllSharedContents = async (signal?: AbortSignal): Promise<SharedContentsResponse> => {
  const res = await ensureOk(client.api["shared-contents"].$get({}, { init: { signal } }));
  return res.json();
};

/** 1 件の共有物。`publishing` の間のポーリングに使う */
export const getSharedContent = async (id: string, signal?: AbortSignal): Promise<SharedContentResponse> => {
  const res = await ensureOk(client.api["shared-contents"][":id"].$get({ param: { id } }, { init: { signal } }));
  return res.json();
};

/**
 * 公開前のプレビュー。応答の型は hc が AppType から推論するので、ここで DTO を書き起こさない。
 * 補助情報なので、取得できなくても公開の受付はそのまま行う。
 */
export const getSharedContentPreview = async (
  input: PreviewSharedContentBody,
  signal?: AbortSignal,
): Promise<SharedContentPreviewResponse> => {
  const res = await ensureOk(client.api["shared-contents"].preview.$post({ json: input }, { init: { signal } }));
  return res.json();
};

/** 受付の失敗（資格情報の未登録など）は BFF の固定文言を `ApiError.message` で返す */
export const createSharedContent = async (input: CreateSharedContentBody): Promise<SharedContentMutationResponse> => {
  const res = await ensureOk(client.api["shared-contents"].$post({ json: input }));
  return res.json();
};

/**
 * 状態は応答ではなく GET で読み直す。失敗の固定文言は BFF の `error` をそのまま使う。
 * 追加除外と検出の解除は、省略すると保存値を維持し、配列なら置き換える
 */
export const publishSharedContent = async (
  id: string,
  scope: { extraExcludeNames?: readonly string[]; releasedPaths?: readonly string[] } = {},
): Promise<SharedContentMutationResponse> => {
  const json = {
    ...(scope.extraExcludeNames === undefined ? {} : { extraExcludeNames: [...scope.extraExcludeNames] }),
    ...(scope.releasedPaths === undefined ? {} : { releasedPaths: [...scope.releasedPaths] }),
  };
  const res = await ensureOk(client.api["shared-contents"][":id"].publish.$post({ param: { id }, json }));
  return res.json();
};

export const stopSharedContent = async (id: string): Promise<SharedContentStopResponse> => {
  const res = await ensureOk(client.api["shared-contents"][":id"].stop.$post({ param: { id } }));
  return res.json();
};

export const resumeSharedContent = async (id: string): Promise<SharedContentMutationResponse> => {
  const res = await ensureOk(client.api["shared-contents"][":id"].resume.$post({ param: { id } }));
  return res.json();
};

export const deleteSharedContent = async (id: string): Promise<void> => {
  await ensureOk(client.api["shared-contents"][":id"].$delete({ param: { id } }));
};

/** provider を呼ばないので公開中でも送れるが、画面の導線は状態が確定してから出す */
export const renameSharedContent = async (id: string, name: string): Promise<SharedContentResponse> => {
  const res = await ensureOk(client.api["shared-contents"][":id"].$patch({ param: { id }, json: { name } }));
  return res.json();
};

/**
 * サムネイルの保存 (差し替え)。本文は PNG の実バイトを raw で送るため、JSON 前提の `hc` ではなく
 * fetch を使う (公開状態を見ないので公開処理中でも送れる)。
 */
export const putSharedContentThumbnail = (id: string, bytes: Uint8Array) =>
  read<SharedContentThumbnailResponse>(
    fetch(`/api/shared-contents/${encodeURIComponent(id)}/thumbnail`, {
      method: "PUT",
      headers: { "Content-Type": "image/png" },
      body: bytes as unknown as BodyInit,
    }),
  );

/** 公開元の今の内容を撮る。保存はされないので、切り抜いてから `putSharedContentThumbnail` で送る */
export const captureSharedContentThumbnail = async (
  id: string,
  signal: AbortSignal,
): Promise<{ file: File; externalBlocked: boolean }> => {
  const res = await ensureOk(
    fetch(`/api/shared-contents/${encodeURIComponent(id)}/thumbnail/capture`, { method: "POST", signal }),
  );
  return {
    file: new File([await res.blob()], "capture.png", { type: "image/png" }),
    externalBlocked: res.headers.get("X-U7agent-External-Blocked") === "true",
  };
};

/** サムネイルだけを外す。未設定でも成功する（204） */
export const deleteSharedContentThumbnail = async (id: string): Promise<void> => {
  await ensureOk(client.api["shared-contents"][":id"].thumbnail.$delete({ param: { id } }));
};

/** アーカイブの設定とは別の行で、プレビューと公開の両方に効く実効値 */
export const getSharedContentExclusions = async (): Promise<SharedContentExclusionsResponse> => {
  const res = await ensureOk(client.api.settings["shared-content-exclusions"].$get());
  return res.json();
};

export const updateSharedContentExclusions = async (
  excludeNames: string[],
): Promise<SharedContentExclusionsResponse> => {
  const res = await ensureOk(client.api.settings["shared-content-exclusions"].$put({ json: { excludeNames } }));
  return res.json();
};

/** 保存行を消して未設定へ戻す（既定名を保存し直さないので、将来の既定の追加に追随する） */
export const resetSharedContentExclusions = async (): Promise<SharedContentExclusionsResponse> => {
  const res = await ensureOk(client.api.settings["shared-content-exclusions"].$delete());
  return res.json();
};
