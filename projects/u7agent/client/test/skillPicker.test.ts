import assert from "node:assert/strict";

import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  SKILL_PICKER_MAX_HEIGHT,
  SKILL_PICKER_WIDTH,
  skillPickerLayout,
  skillPickerLeft,
  skillPickerTop,
  skillPickerWidth,
} from "../src/lib/skillPicker";
import type { SessionSkillsState } from "../src/lib/sessionSkills";

globalThis.location ??= { origin: "http://localhost" } as Location;
const { SkillPicker } = await import("../src/components/composer/SkillPicker");

const DESKTOP = { width: 1440, height: 900 };
const SINGLE_COLUMN = { width: 390, height: 844 };

test("skillPickerWidth は viewport が狭いときだけ余白を残して縮める", () => {
  assert.equal(skillPickerWidth(DESKTOP.width), SKILL_PICKER_WIDTH);
  assert.equal(skillPickerWidth(SKILL_PICKER_WIDTH + 16), SKILL_PICKER_WIDTH, "余白 8px を残しても収まる幅はそのまま");
  assert.equal(skillPickerWidth(390), 374);
  assert.equal(skillPickerWidth(300), 284);
  assert.equal(skillPickerWidth(12), 0, "余白すら取れない幅でも負にしない");
});

test("skillPickerLayout はコンポーザーの上に開き、上限をそちら側の空きに合わせる", () => {
  // desktop: 入力欄の上に十分な空きがある → 上に開き、高さの上限まで使う
  assert.deepEqual(skillPickerLayout({ top: 700, bottom: 728 }, DESKTOP), {
    above: true,
    maxHeight: SKILL_PICKER_MAX_HEIGHT,
  });
});

test("skillPickerLayout は上に入らないときだけ下へ倒し、空きで高さを詰める", () => {
  // 画面の上端近くの欄 (ツールバーなど) では下へ倒す
  assert.deepEqual(skillPickerLayout({ top: 10, bottom: 38 }, DESKTOP), {
    above: false,
    maxHeight: SKILL_PICKER_MAX_HEIGHT,
  });
  // どちらも 160px 未満しか無いときは広い方 (上の 88px) を選び、そこに合わせて縮める
  assert.deepEqual(skillPickerLayout({ top: 100, bottom: 128 }, { width: 390, height: 200 }), {
    above: true,
    maxHeight: 88,
  });
  // 空きが 0 でも負にしない (高さ 0 の枠を出し、viewport の外へは出さない)
  assert.equal(skillPickerLayout({ top: 10, bottom: 14 }, { width: 390, height: 20 }).maxHeight, 0);
});

test("skillPickerLeft は「＋」の右端にそろえ、左端ではみ出す分だけ右へ寄せる", () => {
  assert.equal(skillPickerLeft({ right: 1100 }, SKILL_PICKER_WIDTH, DESKTOP.width), 1100 - SKILL_PICKER_WIDTH);
  assert.equal(skillPickerLeft({ right: 300 }, SKILL_PICKER_WIDTH, DESKTOP.width), 8, "左端は余白の内側へ寄せる");
  assert.equal(
    skillPickerLeft({ right: DESKTOP.width }, SKILL_PICKER_WIDTH, DESKTOP.width),
    DESKTOP.width - SKILL_PICKER_WIDTH - 8,
    "右端も余白を残す",
  );
  assert.equal(skillPickerLeft({ right: 340 }, skillPickerWidth(SINGLE_COLUMN.width), SINGLE_COLUMN.width), 8);
});

test("skillPickerTop は上に開くとき欄の上端から高さぶん戻し、viewport の内側へ clamp する", () => {
  assert.equal(skillPickerTop({ top: 700, bottom: 728 }, 400, true, DESKTOP.height), 296);
  assert.equal(skillPickerTop({ top: 700, bottom: 728 }, 150, false, DESKTOP.height), 732);
  // 高さが空きを超えても上端は余白の内側に残す (見切れる分は内部スクロールで出す)
  assert.equal(skillPickerTop({ top: 700, bottom: 728 }, 900, true, DESKTOP.height), 8);
});

test("popover は常時 mount し、閉じていても dialog として一覧を持つ", () => {
  const states: SessionSkillsState[] = [
    { status: "loading" },
    { status: "unavailable" },
    { status: "error", message: "503" },
    { status: "ready", skills: [] },
    {
      status: "ready",
      skills: [
        {
          name: "writer",
          description: "文章を書く",
          scope: "user",
          location: "/workspace/.agents/skills/writer/SKILL.md",
          relativePath: ".agents/skills/writer/SKILL.md",
          disableModelInvocation: false,
          shadowed: false,
          shadowedBy: null,
          shadows: [],
        },
      ],
    },
  ];
  for (const state of states) {
    const closed = renderToStaticMarkup(
      createElement(SkillPicker, {
        state,
        recentSkills: [],
        rootCwd: "/workspace",
        singleColumn: false,
        open: false,
        anchorRef: { current: null },
        onOpenChange: () => {},
        onSelect: () => {},
        onReload: () => {},
      }),
    );
    // 本体は閉じていても DOM に居る (React の条件付き mount と native の開閉を二重管理しない)
    assert.ok(closed.includes('popover="auto"'), "popover を常時 mount していない");
    assert.ok(closed.includes('role="dialog"'), "ポップアップが dialog でない");
    // 一覧があるときだけ、選択で入るコマンドと場所 (title) を出す
    const hasList = state.status === "ready" && state.skills.length > 0;
    assert.equal(
      closed.includes("を /skill: として入力"),
      hasList,
      hasList ? "選択の行が出ていない" : "一覧が無いのに選択の行を出している",
    );
    if (hasList) {
      assert.ok(closed.includes(".agents/skills/writer/SKILL.md"), "置き場が title に無い");
      assert.ok(closed.includes('aria-label="スキルを絞り込む"'), "絞り込みの入力欄が出ていない");
      assert.ok(closed.includes('placeholder="スキルを絞り込む"'), "絞り込みの案内が出ていない");
    } else {
      assert.ok(!closed.includes('aria-label="スキルを絞り込む"'), "一覧が無いのに絞り込みを出している");
    }
  }
  // 失敗と 0 件はどちらも 1 行 + 再取得 (行は出さない)
  for (const state of [
    { status: "error", message: "503" } as SessionSkillsState,
    { status: "ready", skills: [] } as SessionSkillsState,
  ]) {
    const markup = renderToStaticMarkup(
      createElement(SkillPicker, {
        state,
        recentSkills: [],
        rootCwd: "/workspace",
        singleColumn: false,
        open: true,
        anchorRef: { current: null },
        onOpenChange: () => {},
        onSelect: () => {},
        onReload: () => {},
      }),
    );
    assert.ok(markup.includes("再取得"), "状態の行に再取得が無い");
  }
  // 一覧があるときの再取得は出さない (成功時に常設ボタンを置かない)
  const ok = renderToStaticMarkup(
    createElement(SkillPicker, {
      state: {
        status: "ready",
        skills: [
          {
            name: "writer",
            description: "文章を書く",
            scope: "user",
            location: "/workspace/.agents/skills/writer/SKILL.md",
            relativePath: ".agents/skills/writer/SKILL.md",
            disableModelInvocation: false,
            shadowed: false,
            shadowedBy: null,
            shadows: [],
          },
        ],
      },
      recentSkills: [],
      rootCwd: "/workspace",
      singleColumn: false,
      open: true,
      anchorRef: { current: null },
      onOpenChange: () => {},
      onSelect: () => {},
      onReload: () => {},
    }),
  );
  assert.ok(!ok.includes("再取得"), "一覧が出ているのに再取得を常設している");
});

test("GitHub 同期のスキルも、リポジトリ名の見出しで最初から選べる", () => {
  const markup = renderToStaticMarkup(
    createElement(SkillPicker, {
      state: {
        status: "ready",
        skills: [
          {
            name: "html-slides",
            description: "スライドを作る",
            scope: "user",
            location: "/workspace/.agents/skills/html-slides/SKILL.md",
            relativePath: ".agents/skills/html-slides/SKILL.md",
            disableModelInvocation: false,
            shadowed: false,
            shadowedBy: null,
            shadows: [],
            source: { repoId: 1, owner: "u7chan", repo: "html-slides" },
          },
          {
            name: "local-skill",
            description: "手元のスキル",
            scope: "user",
            location: "/workspace/.agents/skills/local-skill/SKILL.md",
            relativePath: ".agents/skills/local-skill/SKILL.md",
            disableModelInvocation: false,
            shadowed: false,
            shadowedBy: null,
            shadows: [],
          },
        ],
      },
      recentSkills: [],
      rootCwd: "/workspace",
      singleColumn: false,
      open: true,
      anchorRef: { current: null },
      onOpenChange: () => {},
      onSelect: () => {},
      onReload: () => {},
    }),
  );
  assert.ok(markup.includes("html-slides（u7chan/html-slides）を /skill: として入力"), "同期元の行が選べない");
  assert.ok(markup.includes("local-skill（共通）を /skill: として入力"), "手元のスキルが出ていない");
});

test("使われない行は出さず、優先される行の注意書きだけを残す", () => {
  const markup = renderToStaticMarkup(
    createElement(SkillPicker, {
      state: {
        status: "ready",
        skills: [
          {
            name: "pdf",
            description: "PDF を読む",
            scope: "user",
            location: "/workspace/.agents/skills/pdf/SKILL.md",
            relativePath: ".agents/skills/pdf/SKILL.md",
            disableModelInvocation: false,
            shadowed: false,
            shadowedBy: null,
            shadows: ["/workspace/.u7agent/builtin-skills/pdf/SKILL.md"],
          },
          {
            name: "pdf",
            description: "同梱の PDF",
            scope: "builtin",
            location: "/workspace/.u7agent/builtin-skills/pdf/SKILL.md",
            relativePath: null,
            disableModelInvocation: false,
            shadowed: true,
            shadowedBy: "/workspace/.agents/skills/pdf/SKILL.md",
            shadows: [],
          },
        ],
      },
      recentSkills: [],
      rootCwd: "/workspace",
      singleColumn: false,
      open: true,
      anchorRef: { current: null },
      onOpenChange: () => {},
      onSelect: () => {},
      onReload: () => {},
    }),
  );
  assert.equal(markup.split("を /skill: として入力").length - 1, 1, "使われない同名の行を出している");
  assert.ok(markup.includes("同名のスキルは読み込まれません"), "優先される行の注意書きが無い");
  assert.ok(!markup.includes("組み込み）を /skill: として入力"), "影になった組み込みの行を出している");
});

test("singleColumn は開いたときだけ全画面の dialog を出し、焦点が先に入る位置に閉じるを置く", () => {
  const render = (open: boolean) =>
    renderToStaticMarkup(
      createElement(SkillPicker, {
        state: {
          status: "ready",
          skills: [
            {
              name: "peerjs-room-multiplayer",
              description: "P2P",
              scope: "user",
              location: "/workspace/.agents/skills/peerjs-room-multiplayer/SKILL.md",
              relativePath: ".agents/skills/peerjs-room-multiplayer/SKILL.md",
              disableModelInvocation: true,
              shadowed: false,
              shadowedBy: null,
              shadows: [],
            },
          ],
        },
        recentSkills: [],
        rootCwd: "/workspace",
        singleColumn: true,
        open,
        anchorRef: { current: null },
        onOpenChange: () => {},
        onSelect: () => {},
        onReload: () => {},
      }),
    );
  assert.ok(!render(false).includes("<dialog"), "閉じているのに dialog を出している");
  const opened = render(true);
  assert.ok(opened.includes('aria-label="スキルを選択"'), "全画面の dialog が無い");
  assert.ok(!opened.includes("popover="), "singleColumn で popover も出している");
  assert.ok(opened.includes("peerjs-room-multiplayer（共通）を /skill: として入力"), "選択の行が無い");
  assert.ok(
    opened.indexOf('aria-label="閉じる"') < opened.indexOf('type="search"'),
    "検索欄へ先に焦点が入り、ソフトキーボードが開く",
  );
});
