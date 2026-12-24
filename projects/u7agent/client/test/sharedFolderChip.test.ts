import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { SingleColumnBar } from "../src/components/SingleColumnBar";
import { Topbar } from "../src/components/Topbar";
import { serveProps } from "./serve-fixture";

test("バーは、他の会話と共有している作業フォルダだけを表示する", () => {
  const props = {
    serve: serveProps(),
    runtimeStatus: { text: "", error: false },
    notify: { on: false, ring: 0, deliverable: true, onToggle: () => {} },
  };
  const topbar = (sharedFolder?: string) => renderToStaticMarkup(createElement(Topbar, { ...props, sharedFolder }));
  assert.ok(topbar("work/hello").includes("work/hello"));
  assert.ok(!topbar().includes("他の会話と共有"));
  const singleColumn = (sharedFolder?: string) =>
    renderToStaticMarkup(
      createElement(SingleColumnBar, {
        ...props,
        sharedFolder,
        mode: "portrait",
        title: "会話",
        agentName: "実装担当",
        onOpenNav: () => {},
      }),
    );
  assert.ok(singleColumn("work/hello").includes("work/hello · 実装担当"));
  assert.ok(!singleColumn().includes("· 実装担当"));
});
