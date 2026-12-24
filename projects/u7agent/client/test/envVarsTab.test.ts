import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { ENV_SHARED_NOTE } from "../src/lib/sessionEnv";
import { SpaceContext, type SpaceContextValue } from "../src/SpaceContext";

globalThis.location ??= { origin: "http://localhost" } as Location;

const { ConfirmProvider } = await import("../src/components/ConfirmProvider");
const { EnvVarsTab } = await import("../src/components/EnvVarsTab");

function render(shared: boolean): string {
  const tab = createElement(EnvVarsTab, { scope: { sessionId: "s1" }, shared, reloadToken: 0 });
  return renderToStaticMarkup(
    createElement(
      SpaceContext.Provider,
      { value: { api: {} } as SpaceContextValue },
      createElement(ConfirmProvider, { children: tab }),
    ),
  );
}

test("作業フォルダを共有する会話だけ、環境変数の変更が他の会話にも及ぶことを示す", () => {
  assert.ok(render(true).includes(ENV_SHARED_NOTE));
  assert.ok(!render(false).includes(ENV_SHARED_NOTE));
});
