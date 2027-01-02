/**
 * 会話からの GitHub への書き込みのうち、画面から呼ぶ操作。可否の判定、PIN での承認、公開した後の確認とやり直しを持つ。
 * 契約は docs/github-relay.md#会話からの利用 を正とする。
 */
import { httpError } from "./errors";
import type { GithubCandidateSandbox } from "./github-candidate";
import { commentStateOf, maskCommentState } from "./github-comment-card";
import { issueStateOf, maskIssueState } from "./github-issue-card";
import { maskReviewState, reviewStateOf } from "./github-review-card";
import { maskPublicationState, publicationStateOf } from "./github-pull-request-card";
import type { GithubPullRequestHost } from "./github-pull-request-tool";
import type { GithubSettingsService } from "./github-settings";
import type { GithubRelayClient } from "./github-relay/client";
import type { GithubCommentPost, GithubIssuePost, GithubPublication, GithubReviewPost } from "./github-relay/protocol";
import { networkAccessMode } from "./network-access";
import type { SecretMasker } from "./redact";
import type {
  ApproveGithubPullRequestBody,
  DeclineGithubPullRequestBody,
  GithubCommentPostState,
  GithubIssuePostState,
  GithubPublicationState,
  GithubRepositoriesResponse,
  GithubReviewPostState,
} from "./schema";
import type { SessionRecord } from "./session-record";
import type { SessionStore } from "./sessions";

export interface GithubPublishOptions {
  settings: GithubSettingsService;
  store: SessionStore;
  relay: GithubRelayClient | undefined;
  sandbox: GithubCandidateSandbox | undefined;
  gitIdentityConfigured: () => boolean;
  masker: SecretMasker | undefined;
  pollMs?: number | undefined;
}

function requireAnswered(result: "ok" | "missing" | "answered"): void {
  if (result === "answered") throw httpError(409, "この確認には回答済みです");
  if (result === "missing") throw httpError(404, "承認待ちの内容がないか、無効になっています");
}

export class GithubPublishService {
  readonly #options: GithubPublishOptions;

  constructor(options: GithubPublishOptions) {
    this.#options = options;
    options.settings.onRevoke(() => options.store.revokeGithubApprovals());
  }

  /** ツールの実体。中継・サンドボックス・マスカーのどれかが無い配備では undefined */
  toolHost(): GithubPullRequestHost | undefined {
    const { relay, sandbox, masker, settings, store, gitIdentityConfigured, pollMs } = this.#options;
    if (!relay || !sandbox || !masker) return undefined;
    return {
      configured: () => networkAccessMode() !== "deny",
      blockedReason: () => settings.publishBlockedReason(),
      gitIdentityConfigured,
      relay,
      sandbox,
      sessions: store.githubPullRequestSessions(),
      masker,
      ...(pollMs === undefined ? {} : { pollMs }),
    };
  }

  /** 会話ごとの切替を出してよいか */
  available(): boolean {
    return this.toolHost()?.configured() === true && this.#options.settings.publishBlockedReason() === undefined;
  }

  async repositories(signal?: AbortSignal): Promise<GithubRepositoriesResponse> {
    this.#requireAvailable();
    const repositories = await this.#relay().repositories(signal);
    return {
      repositories: repositories.map(({ owner, repo, defaultBranch }) => ({ name: `${owner}/${repo}`, defaultBranch })),
    };
  }

  async setEnabled(record: SessionRecord, enabled: boolean): Promise<void> {
    if (enabled) this.#requireAvailable();
    await this.#options.store.setGithubPublish(record, enabled);
  }

  async approve(
    record: SessionRecord,
    toolCallId: string,
    { publicationId, pin }: ApproveGithubPullRequestBody,
  ): Promise<void> {
    const result = await this.#options.store.approveGithub(record, { toolCallId, publicationId }, () =>
      this.#options.settings.requirePin(pin),
    );
    requireAnswered(result);
  }

  decline(record: SessionRecord, toolCallId: string, { publicationId }: DeclineGithubPullRequestBody): void {
    requireAnswered(this.#options.store.declineGithub(record, { toolCallId, publicationId }));
  }

  async state(id: string): Promise<GithubPublicationState> {
    return this.#masked(await this.#relay().publication(id));
  }

  /** GitHub と照合する。書き込みはしないので PIN を求めない */
  async check(id: string): Promise<GithubPublicationState> {
    return this.#masked(await this.#relay().checkPublication(id));
  }

  async commentState(id: string): Promise<GithubCommentPostState> {
    return this.#maskedComments(await this.#relay().commentPost(id));
  }

  async checkComments(id: string): Promise<GithubCommentPostState> {
    return this.#maskedComments(await this.#relay().checkComments(id));
  }

  async reviewState(id: string): Promise<GithubReviewPostState> {
    return this.#maskedReview(await this.#relay().reviewPost(id));
  }

  async checkReview(id: string): Promise<GithubReviewPostState> {
    return this.#maskedReview(await this.#relay().checkReview(id));
  }

  async issueState(id: string): Promise<GithubIssuePostState> {
    return this.#maskedIssue(await this.#relay().issuePost(id));
  }

  async checkIssue(id: string): Promise<GithubIssuePostState> {
    return this.#maskedIssue(await this.#relay().checkIssue(id));
  }

  /** ブランチだけが公開された状態から PR を作る。書き込むので、最初の承認と同じ条件を課す */
  async retry(record: SessionRecord, id: string, pin: string): Promise<GithubPublicationState> {
    const { githubGrant } = record;
    // 照合の間に一度でもオフにされていれば、オンに戻っていても進めない
    const requireOpen = () => {
      this.#requireAvailable();
      if (githubGrant === undefined || record.githubGrant !== githubGrant) {
        throw httpError(409, "この会話では「GitHub 連携」がオフです。オンにしてからやり直してください");
      }
    };
    requireOpen();
    if (!this.#options.store.ownsPublication(record, id)) {
      throw httpError(409, "PR の作成は、承認を求めた元の会話からだけやり直せます");
    }
    await this.#options.settings.requirePin(pin);
    requireOpen();
    return this.#masked(await this.#relay().createPullRequest(id));
  }

  #relay(): GithubRelayClient {
    if (!this.#options.relay) throw httpError(409, "GitHub 中継が設定されていません");
    return this.#options.relay;
  }

  #requireAvailable(): void {
    const reason = this.#options.settings.publishBlockedReason();
    if (reason !== undefined) throw httpError(409, reason);
    if (!this.available()) throw httpError(409, "この環境では、会話から GitHub を使えません");
  }

  #maskedComments(post: GithubCommentPost): GithubCommentPostState {
    const state = commentStateOf(post);
    return this.#options.masker ? maskCommentState(state, this.#options.masker) : state;
  }

  #maskedReview(post: GithubReviewPost): GithubReviewPostState {
    const state = reviewStateOf(post);
    return this.#options.masker ? maskReviewState(state, this.#options.masker) : state;
  }

  #maskedIssue(post: GithubIssuePost): GithubIssuePostState {
    const state = issueStateOf(post);
    return this.#options.masker ? maskIssueState(state, this.#options.masker) : state;
  }

  #masked(publication: GithubPublication): GithubPublicationState {
    const state = publicationStateOf(publication);
    return this.#options.masker ? maskPublicationState(state, this.#options.masker) : state;
  }
}
