import { describe, expect, test } from "bun:test";
import type { Container } from "../types/container";
import {
  parseIconLinks,
  parseManifestIconCandidates,
  resolveContainerIconTarget,
  resolveSameOriginHttpsUrl,
} from "./containerIcon";

function makeContainer(overrides: Partial<Container> = {}): Container {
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

describe("resolveContainerIconTarget", () => {
  test("HTTPS の portal.url を取得先として返す", () => {
    const result = makeContainer({ url: "https://app.example" });
    expect(resolveContainerIconTarget(result)).toBe("https://app.example");
  });

  test("HTTP の portal.url や公開ポートのみは対象外として null を返す", () => {
    expect(
      resolveContainerIconTarget(makeContainer({ url: "http://app.example:8004" })),
    ).toBeNull();
    expect(
      resolveContainerIconTarget(
        makeContainer({
          ports: [{ host: "0.0.0.0", publicPort: 3000, privatePort: 80, protocol: "tcp" }],
        }),
      ),
    ).toBeNull();
  });

  test("portal.hidden は HTTPS URL があっても対象外にする", () => {
    expect(
      resolveContainerIconTarget(makeContainer({ hidden: true, url: "https://app.example" })),
    ).toBeNull();
  });

  test("portal.url が HTTP なら portal.url.<port> にフォールバックしない", () => {
    expect(
      resolveContainerIconTarget(
        makeContainer({
          url: "http://app.example:8004",
          urls: { 4317: "https://fallback.example" },
        }),
      ),
    ).toBeNull();
  });

  test("複数の portal.url.<port> がある場合はポート昇順で最初の HTTPS URL を選ぶ", () => {
    const result = makeContainer({
      ports: [
        { host: "0.0.0.0", publicPort: 4319, privatePort: 4319, protocol: "tcp" },
        { host: "0.0.0.0", publicPort: 4318, privatePort: 4318, protocol: "tcp" },
        { host: "0.0.0.0", publicPort: 4317, privatePort: 4317, protocol: "tcp" },
      ],
      urls: {
        4317: "https://agent.example",
        4318: "https://preview.agent.example",
        4319: "https://service.agent.example",
      },
    });
    expect(resolveContainerIconTarget(result)).toBe("https://agent.example");
  });

  test("先頭ポートが HTTP でも後続に HTTPS URL があればそれを返す", () => {
    const result = makeContainer({
      urls: {
        3000: "http://plain.example:3000",
        3001: "https://secure.example",
      },
    });
    expect(resolveContainerIconTarget(result)).toBe("https://secure.example");
  });
});

describe("resolveSameOriginHttpsUrl", () => {
  test("同一オリジンの相対 HTTPS URL を解決する", () => {
    expect(
      resolveSameOriginHttpsUrl(
        "/icons/icon-192.png",
        "https://app.example/sub/",
        "https://app.example",
      ),
    ).toBe("https://app.example/icons/icon-192.png");
  });

  test("別オリジン・http・data URL を拒否する", () => {
    expect(
      resolveSameOriginHttpsUrl(
        "https://other.example/icon.png",
        "https://app.example/",
        "https://app.example",
      ),
    ).toBeNull();
    expect(
      resolveSameOriginHttpsUrl(
        "http://app.example/icon.png",
        "https://app.example/",
        "https://app.example",
      ),
    ).toBeNull();
    expect(
      resolveSameOriginHttpsUrl(
        "data:image/png;base64,AAAA",
        "https://app.example/",
        "https://app.example",
      ),
    ).toBeNull();
  });
});

describe("parseIconLinks", () => {
  test("コメント内の link を無視し、manifest / apple-touch-icon / icon を分類する", () => {
    const html = `
      <!doctype html>
      <html><head>
        <!-- <link rel="icon" href="/ignored.png"> -->
        <link rel="manifest" href="./manifest.webmanifest?v=1&amp;a=2" />
        <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
        <link rel="shortcut icon" href="/favicon.ico" sizes="32x32">
        <link rel="icon" type="image/svg+xml" href="/favicon.svg">
        <link rel="icon" href="https://evil.example/icon.png">
      </head></html>
    `;

    const parsed = parseIconLinks(html, "https://app.example/", "https://app.example");

    expect(parsed.manifestUrls).toEqual(["https://app.example/manifest.webmanifest?v=1&a=2"]);
    expect(parsed.appleTouchIcons.map((item) => item.url)).toEqual([
      "https://app.example/apple-touch-icon.png",
    ]);
    expect(parsed.favicons.map((item) => item.url)).toEqual([
      "https://app.example/favicon.svg",
      "https://app.example/favicon.ico",
    ]);
  });
});

describe("parseManifestIconCandidates", () => {
  test("maskable 専用より any（未指定含む）を優先し、192px 前後を先頭にする", () => {
    const manifest = {
      icons: [
        { src: "/maskable-512.png", sizes: "512x512", purpose: "maskable" },
        { src: "/icon-512.png", sizes: "512x512", purpose: "any" },
        { src: "/icon-48.png", sizes: "48x48" },
        { src: "/icon-192.png", sizes: "192x192", purpose: "any" },
        { src: "/icon-mono.png", sizes: "192x192", purpose: "monochrome" },
        { src: "https://evil.example/icon-192.png", sizes: "192x192", purpose: "any" },
      ],
    };

    expect(
      parseManifestIconCandidates(
        manifest,
        "https://app.example/sub/manifest.webmanifest",
        "https://app.example",
      ),
    ).toEqual([
      "https://app.example/icon-192.png",
      "https://app.example/icon-512.png",
      "https://app.example/icon-48.png",
      "https://app.example/maskable-512.png",
      "https://app.example/icon-mono.png",
    ]);
  });
});
