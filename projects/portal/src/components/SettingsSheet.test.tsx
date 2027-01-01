// AppHeader / SettingsSheet のセルフ更新表示契約テスト

import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { SelfUpdateController } from "../hooks/useSelfUpdate";
import { AppHeader } from "./AppHeader";
import { SettingsSheet } from "./SettingsSheet";

function makeController(overrides: Partial<SelfUpdateController> = {}): SelfUpdateController {
  return {
    status: {
      canDeploy: true,
      containerId: "000portal123456",
      currentTag: "sha-0ff5c111",
      update: null,
      timestamp: "2026-11-13T13:10:00Z",
    },
    deploy: null,
    phase: null,
    pending: false,
    error: null,
    hasNewUpdate: false,
    isUpdating: false,
    startUpdate: async () => {},
    dismissDeploy: () => {},
    reloadNow: () => {},
    ...overrides,
  };
}

function renderSettings(selfUpdate?: SelfUpdateController): string {
  return renderToStaticMarkup(
    <SettingsSheet
      open={true}
      onClose={() => {}}
      host="192.0.2.10"
      httpsUrl="https://portal.home.arpa"
      isMockMode={false}
      preference="system"
      onPreferenceChange={() => {}}
      selfUpdate={selfUpdate}
    />,
  );
}

describe("AppHeader セルフ更新インジケータ", () => {
  test("新着も更新も無ければ通知ドットを出さない", () => {
    const markup = renderToStaticMarkup(
      <AppHeader compact={false} settingsOpen={false} onOpenSettings={() => {}} />,
    );

    expect(markup).toContain('aria-label="Settings"');
    expect(markup).not.toContain("bg-info");
  });

  test("新着があれば Settings アイコンにドットと aria-label を付ける", () => {
    const markup = renderToStaticMarkup(
      <AppHeader
        compact={false}
        settingsOpen={false}
        onOpenSettings={() => {}}
        hasSelfUpdate={true}
      />,
    );

    expect(markup).toContain('aria-label="Settings (update available)"');
    expect(markup).toContain("bg-info");
  });

  test("更新中は updating の aria-label とパルスドットを出す", () => {
    const markup = renderToStaticMarkup(
      <AppHeader
        compact={false}
        settingsOpen={false}
        onOpenSettings={() => {}}
        selfUpdating={true}
      />,
    );

    expect(markup).toContain('aria-label="Settings (updating portal)"');
    expect(markup).toContain("animate-pulse");
  });
});

describe("SettingsSheet セルフ更新 UI", () => {
  test("最新稼働中はバージョンだけを表示し、Update カードを出さない", () => {
    const markup = renderSettings(makeController());

    expect(markup).toContain("Version");
    expect(markup).toContain("sha-0ff5c111");
    expect(markup).not.toContain("Update available");
    expect(markup).not.toContain(">Update<");
  });

  test("新着があるときは New バッジとワンタップ Update ボタンを出す", () => {
    const markup = renderSettings(
      makeController({
        hasNewUpdate: true,
        status: {
          canDeploy: true,
          containerId: "000portal123456",
          currentTag: "sha-0ff5c111",
          update: {
            latestTag: "sha-0ff5c144",
            createdAt: "2026-11-13T13:06:22Z",
            isNewer: true,
          },
          timestamp: "2026-11-13T13:10:00Z",
        },
      }),
    );

    expect(markup).toContain(">New<");
    expect(markup).toContain("Update available");
    expect(markup).toContain("sha-0ff5c144");
    expect(markup).toContain("Update");
  });

  test("latest タグ稼働時は New バッジを出さず Pin to latest build を出す", () => {
    const markup = renderSettings(
      makeController({
        hasNewUpdate: false,
        status: {
          canDeploy: true,
          containerId: "000portal123456",
          currentTag: "latest",
          update: {
            latestTag: "sha-0ff5c144",
            createdAt: "2026-11-13T13:06:22Z",
            isNewer: false,
          },
          timestamp: "2026-11-13T13:10:00Z",
        },
      }),
    );

    expect(markup).not.toContain(">New<");
    expect(markup).toContain("Pin to latest build");
    expect(markup).toContain("sha-0ff5c144");
  });

  test("更新中は進行状態と Actions リンクを出す", () => {
    const markup = renderSettings(
      makeController({
        isUpdating: true,
        phase: "running",
        deploy: {
          tag: "sha-0ff5c144",
          workflowUrl: "https://github.com/u7chan/self-hosted-runner/actions",
          previousContainerId: "000portal123456",
          startedAt: Date.now(),
        },
      }),
    );

    expect(markup).toContain("Updating to");
    expect(markup).toContain("sha-0ff5c144");
    expect(markup).toContain("Open Actions");
  });

  test("更新完了時は Updated と Reload now ボタンを出す", () => {
    const markup = renderSettings(
      makeController({
        phase: "done",
        deploy: {
          tag: "sha-0ff5c144",
          workflowUrl: "https://github.com/u7chan/self-hosted-runner/actions",
          previousContainerId: "000portal123456",
          startedAt: 1000,
          finishedAt: 2000,
        },
      }),
    );

    expect(markup).toContain("Updated to");
    expect(markup).toContain("Reloading page…");
    expect(markup).toContain("Reload now");
  });

  test("タイムアウト時は Still waiting と Dismiss を出す", () => {
    const markup = renderSettings(
      makeController({
        phase: "stalled",
        deploy: {
          tag: "sha-0ff5c144",
          workflowUrl: "https://github.com/u7chan/self-hosted-runner/actions",
          previousContainerId: "000portal123456",
          startedAt: 0,
        },
      }),
    );

    expect(markup).toContain("Still waiting for");
    expect(markup).toContain("Dismiss");
    expect(markup).toContain("Open Actions");
  });

  test("コンテナ外実行（currentTag なし・canDeploy false）では Version も Update も出さない", () => {
    const markup = renderSettings(
      makeController({
        status: {
          canDeploy: false,
          containerId: null,
          currentTag: null,
          update: null,
          timestamp: "",
        },
      }),
    );

    expect(markup).not.toContain("Version");
    expect(markup).not.toContain("Update available");
  });
});
