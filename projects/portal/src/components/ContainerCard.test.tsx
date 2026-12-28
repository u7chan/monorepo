// ContainerCard の表示契約テスト。DOM は使わず、SSR のマークアップだけを見る。

import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Container } from "../types/container";
import { ContainerCard, ContainerListItem } from "./ContainerCard";

function container(overrides: Partial<Container> = {}): Container {
  return {
    id: "abc123",
    name: "app",
    image: "ghcr.io/u7chan/monorepo/app:sha-1234567",
    state: "running",
    status: "Up 3 days",
    ports: [],
    ...overrides,
  };
}

const PORT = { host: "0.0.0.0", publicPort: 3000, privatePort: 80, protocol: "tcp" };
const UPDATE = {
  containerId: "abc123",
  latestTag: "sha-7654321",
  createdAt: "2026-11-13T13:06:22Z",
};

function renderCard(overrides: Partial<Container> = {}): string {
  return renderToStaticMarkup(<ContainerCard container={container(overrides)} />);
}

function renderListItem(overrides: Partial<Container> = {}): string {
  return renderToStaticMarkup(<ContainerListItem container={container(overrides)} />);
}

describe("ContainerCard", () => {
  test("コンテナ名と status を描画する", () => {
    const markup = renderCard();

    expect(markup).toContain('title="app">app</h3>');
    expect(markup).toContain("Up 3d");
  });

  test("status が空なら state を描画する", () => {
    const markup = renderCard({ state: "exited", status: "" });

    expect(markup).toContain(">exited</span>");
  });

  test("running の公開ポートは http://<host>:<port> のリンクにする", () => {
    const markup = renderCard({ ports: [PORT] });

    expect(markup).toContain('href="http://localhost:3000"');
    expect(markup).toContain('title="http://localhost:3000"');
  });

  test("exited のポートはリンクにせず offline の title を持つ", () => {
    const markup = renderCard({ state: "exited", ports: [PORT] });

    expect(markup).not.toContain('href="http://localhost:3000"');
    expect(markup).toContain('title="localhost:3000 is offline until the container starts"');
  });

  test("hidden は公開ポートがあっても Links hidden を出す", () => {
    const markup = renderCard({ hidden: true, ports: [PORT] });

    expect(markup).toContain("Links hidden");
    expect(markup).not.toContain("No published ports");
    expect(markup).not.toContain('href="http://localhost:3000"');
  });

  test("url 指定はポートではなくホスト名のタイルにする", () => {
    const markup = renderCard({ url: "https://portal.example", ports: [PORT] });

    expect(markup).toContain('href="https://portal.example"');
    expect(markup).toContain("portal.<wbr/>example");
    expect(markup).not.toContain(">3000</span>");
  });

  test.each([
    ["https の url は HTTPS", { url: "https://portal.example" }, ">HTTPS</span>"],
    ["http の url は HTTP", { url: "http://portal.example:8004" }, ">HTTP</span>"],
    ["公開ポートは HTTP", { ports: [PORT] }, ">HTTP</span>"],
    [
      "停止中の https の url も HTTPS",
      { state: "exited" as const, url: "https://portal.example" },
      ">HTTPS</span>",
    ],
  ])("%s と書く", (_, overrides, expected) => {
    expect(renderCard(overrides)).toContain(expected);
    expect(renderListItem(overrides)).toContain(expected);
  });

  test.each([
    ["公開ポート", { ports: [PORT] }, "http://localhost:3000"],
    ["url 指定", { url: "https://portal.example" }, "https://portal.example"],
    ["ポートごとの url 指定", { urls: { "3000": "https://api.example" } }, "https://api.example"],
  ])("%s の URL をコピーできる", (_, overrides, url) => {
    expect(renderCard(overrides)).toContain(`aria-label="Copy ${url}"`);
    expect(renderListItem(overrides)).toContain(`aria-label="Copy ${url}"`);
  });

  test("停止中のコンテナに URL のコピーボタンを出さない", () => {
    const markup = renderCard({ state: "exited", url: "https://portal.example" });

    expect(markup).not.toContain('aria-label="Copy https://portal.example"');
  });

  test("canDeploy でないコンテナに Deploy ボタンを出さない", () => {
    const markup = renderCard();

    expect(markup).not.toContain("<span>Deploy</span>");
  });

  test("canDeploy のコンテナに Deploy ボタンを出す", () => {
    const markup = renderCard({ canDeploy: true, deployTarget: "app" });

    expect(markup).toContain("<span>Deploy</span>");
  });

  test("canDeploy のコンテナで新着があれば New を出す", () => {
    const markup = renderToStaticMarkup(
      <ContainerCard
        container={container({ canDeploy: true, deployTarget: "app" })}
        update={UPDATE}
      />,
    );

    expect(markup).toContain("New");
    expect(markup).toContain(
      'title="A newer image (sha-7654321) was built at 2026-11-13 22:06:22 (JST)."',
    );
  });

  test("新着があっても canDeploy でなければ New を出さない", () => {
    const markup = renderToStaticMarkup(<ContainerCard container={container()} update={UPDATE} />);

    expect(markup).not.toContain("image available");
  });

  test("新着が無ければ New を出さない", () => {
    const markup = renderCard({ canDeploy: true, deployTarget: "app" });

    expect(markup).not.toContain("image available");
  });

  test("HTTPS の入口があればアイコン API の img を描画する", () => {
    const markup = renderCard({ url: "https://portal.example" });

    expect(markup).toContain('data-icon-kind="remote"');
    expect(markup).toContain('src="/api/containers/abc123/icon"');
  });

  test("HTTP やリンク無し・hidden はデフォルトアイコンを描画し img を出さない", () => {
    for (const overrides of [
      { url: "http://portal.example:8004" },
      { ports: [PORT] },
      { hidden: true, url: "https://portal.example" },
    ]) {
      const markup = renderCard(overrides);
      expect(markup).toContain('data-icon-kind="default"');
      expect(markup).not.toContain("<img");
    }
  });

  test("停止中の HTTPS コンテナはアイコン枠を薄くして描画する", () => {
    const markup = renderCard({ state: "exited", url: "https://portal.example" });

    expect(markup).toContain("opacity-55");
    expect(markup).toContain('src="/api/containers/abc123/icon"');
  });
});

describe("起動したデプロイの表示", () => {
  const app = container({ canDeploy: true, deployTarget: "app" });
  const deploy = { tag: "sha-7654321", workflowUrl: null, containerId: "abc123" };

  test("反映を待つ間は Deploying にし、New を出さない", () => {
    const markup = renderToStaticMarkup(
      <ContainerListItem
        container={app}
        update={UPDATE}
        deploy={{ ...deploy, startedAt: Date.now() }}
      />,
    );

    expect(markup).toContain("<span>Deploying</span>");
    expect(markup).not.toContain("image available");
  });

  test("反映されたら Deployed にする", () => {
    const now = Date.now();
    const markup = renderToStaticMarkup(
      <ContainerListItem container={app} deploy={{ ...deploy, startedAt: now, finishedAt: now }} />,
    );

    expect(markup).toContain("<span>Deployed</span>");
  });

  test("いつまでも反映されなければ Check deploy にする", () => {
    const markup = renderToStaticMarkup(
      <ContainerListItem container={app} deploy={{ ...deploy, startedAt: 0 }} />,
    );

    expect(markup).toContain("<span>Check deploy</span>");
  });
});

describe("ContainerListItem", () => {
  test("コンテナ名と status を描画する", () => {
    const markup = renderListItem();

    expect(markup).toContain('title="app">app</h3>');
    expect(markup).toContain("Up 3d");
  });

  test("running の公開ポートをリンクにする", () => {
    const markup = renderListItem({ ports: [PORT] });

    expect(markup).toContain('href="http://localhost:3000"');
  });

  test("canDeploy の行だけ data-can-deploy を持つ", () => {
    expect(renderListItem()).not.toContain("data-can-deploy");
    expect(renderListItem({ canDeploy: true, deployTarget: "app" })).toContain(
      'data-can-deploy="true"',
    );
  });

  test("新着があれば Deploy の隣に New を出す", () => {
    const markup = renderToStaticMarkup(
      <ContainerListItem
        container={container({ canDeploy: true, deployTarget: "app" })}
        update={UPDATE}
      />,
    );

    expect(markup).toContain("New");
    expect(markup).toContain("image available");
  });
});
