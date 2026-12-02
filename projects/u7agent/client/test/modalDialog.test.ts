// ModalDialog のフォーカス復帰先解決。ConfirmProvider のような別ツリーの重ね表示でも
// 起点要素の親モーダルを復帰先として拾えることを純関数テストで固定する。

import assert from "node:assert/strict";
import test from "node:test";
import { resolveFallbackFocus } from "../src/components/ModalDialog";

function fakeElement(options: { closest?: Record<string, HTMLElement | null>; parent?: HTMLElement | null } = {}) {
  return {
    parentElement: options.parent ?? null,
    closest(selector: string) {
      return options.closest?.[selector] ?? null;
    },
  } as unknown as HTMLElement;
}

test("別ツリーの重ね表示でも起点要素の親モーダルを復帰先にする", () => {
  const parentDialog = fakeElement();
  const confirmDialog = fakeElement({ parent: null });
  const triggerButton = fakeElement({ closest: { "dialog[open]": parentDialog } });

  assert.equal(resolveFallbackFocus(confirmDialog, triggerButton), parentDialog);
});

test("起点要素に親モーダルが無いときは DOM ツリー上の親モーダルへフォールバックする", () => {
  const parentDialog = fakeElement();
  const wrapper = fakeElement({ closest: { dialog: parentDialog } });
  const nestedDialog = fakeElement({ parent: wrapper });
  const body = fakeElement({ closest: { "dialog[open]": null } });

  assert.equal(resolveFallbackFocus(nestedDialog, body), parentDialog);
});

test("自分自身は復帰先にしない", () => {
  const self = fakeElement();
  const insideSelf = fakeElement({ closest: { "dialog[open]": self } });

  assert.equal(resolveFallbackFocus(self, insideSelf), null);
});
