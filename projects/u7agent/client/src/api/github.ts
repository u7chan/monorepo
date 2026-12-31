import type { GithubPublicationState, GithubRepositoriesResponse } from "../types";
import { client, read } from "./http";

/** 会話からの PR 作成のうち、会話を指定しない操作。会話ごとの操作は api/sessions.ts が持つ */
export const getGithubRepositories = () => read<GithubRepositoriesResponse>(client.api.github.repositories.$get());

const publication = client.api.github.publications[":publicationId"];

/** 中継の記録を読むだけで、GitHub へは問い合わせない */
export const getGithubPublication = (publicationId: string) =>
  read<GithubPublicationState>(publication.$get({ param: { publicationId } }));

/** GitHub の状態と照合する。書き込みはしない */
export const checkGithubPublication = (publicationId: string) =>
  read<GithubPublicationState>(publication.check.$post({ param: { publicationId } }));
