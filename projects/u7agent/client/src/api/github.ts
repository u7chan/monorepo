import type {
  GithubCommentPostState,
  GithubIssuePostState,
  GithubPublicationState,
  GithubRepositoriesResponse,
  GithubReviewPostState,
} from "../types";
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

const commentPost = client.api.github["comment-posts"][":publicationId"];

/** コメント投稿の記録。読み方と照合は PR と同じ */
export const getGithubCommentPost = (publicationId: string) =>
  read<GithubCommentPostState>(commentPost.$get({ param: { publicationId } }));

export const checkGithubCommentPost = (publicationId: string) =>
  read<GithubCommentPostState>(commentPost.check.$post({ param: { publicationId } }));

const reviewPost = client.api.github["review-posts"][":publicationId"];

export const getGithubReviewPost = (publicationId: string) =>
  read<GithubReviewPostState>(reviewPost.$get({ param: { publicationId } }));

export const checkGithubReviewPost = (publicationId: string) =>
  read<GithubReviewPostState>(reviewPost.check.$post({ param: { publicationId } }));

const issuePost = client.api.github["issue-posts"][":publicationId"];

export const getGithubIssuePost = (publicationId: string) =>
  read<GithubIssuePostState>(issuePost.$get({ param: { publicationId } }));

export const checkGithubIssuePost = (publicationId: string) =>
  read<GithubIssuePostState>(issuePost.check.$post({ param: { publicationId } }));
