// containerState.ts の仕様: どの状態で何が押せて、どの色で示すか、どれを先に並べるか

import { describe, expect, test } from "bun:test";
import {
  filterContainers,
  getContainerAction,
  formatStatus,
  getStatusTone,
  groupContainersByLinks,
  hasContainerLinks,
  isPortReachable,
  matchesContainerFilter,
} from "./containerState";
import type { Container, ContainerFilter } from "../types/container";

function container(overrides: Partial<Container> = {}): Container {
  return {
    id: "1",
    name: "app",
    image: "nginx",
    state: "running",
    status: "Up",
    ports: [],
    ...overrides,
  };
}

const PORT = { host: "0.0.0.0", publicPort: 3000, privatePort: 80, protocol: "tcp" };

const states: Container["state"][] = [
  "running",
  "exited",
  "dead",
  "paused",
  "restarting",
  "removing",
];

describe("isPortReachable", () => {
  test("running のときだけポートを点灯させる", () => {
    expect(states.filter((state) => isPortReachable(state))).toEqual(["running"]);
  });
});

describe("getContainerAction", () => {
  test("running は stop、exited は start を返す", () => {
    expect(getContainerAction("running")).toBe("stop");
    expect(getContainerAction("exited")).toBe("start");
  });

  test("サーバー側が拒否する状態では操作を出さない", () => {
    // validateContainerAction は paused / restarting / dead を 409 で弾くため、
    // 押しても失敗するボタンを画面に出さない
    expect(getContainerAction("paused")).toBeNull();
    expect(getContainerAction("restarting")).toBeNull();
    expect(getContainerAction("dead")).toBeNull();
    expect(getContainerAction("removing")).toBeNull();
  });
});

describe("getStatusTone", () => {
  test("状態ごとに 1 つの色の役割を返す", () => {
    expect(getStatusTone("running")).toBe("live");
    expect(getStatusTone("exited", "Exited (0) 32 hours ago")).toBe("idle");
    expect(getStatusTone("exited", "Exited (143) 32 hours ago")).toBe("dead");
    expect(getStatusTone("dead")).toBe("dead");
    expect(getStatusTone("paused")).toBe("warn");
    expect(getStatusTone("restarting")).toBe("info");
    expect(getStatusTone("removing")).toBe("idle");
  });
});

describe("matchesContainerFilter", () => {
  function withState(state: Container["state"]): Container {
    return {
      id: "1",
      name: state,
      image: "nginx",
      state,
      status: "",
      ports: [],
    };
  }

  test("running は running のときだけ true", () => {
    expect(matchesContainerFilter(withState("running"), "running")).toBe(true);
    expect(matchesContainerFilter(withState("exited"), "running")).toBe(false);
  });

  test("stopped は exited と dead だけ true", () => {
    expect(matchesContainerFilter(withState("exited"), "stopped")).toBe(true);
    expect(matchesContainerFilter(withState("dead"), "stopped")).toBe(true);
    expect(matchesContainerFilter(withState("paused"), "stopped")).toBe(false);
    expect(matchesContainerFilter(withState("running"), "stopped")).toBe(false);
  });

  test("all と未知の filter はどの状態でも true", () => {
    for (const state of states) {
      expect(matchesContainerFilter(withState(state), "all")).toBe(true);
      expect(matchesContainerFilter(withState(state), "unknown" as ContainerFilter)).toBe(true);
    }
  });
});

describe("filterContainers", () => {
  const containers: Container[] = [
    {
      id: "1",
      name: "running-app",
      image: "nginx",
      state: "running",
      status: "Up",
      ports: [],
    },
    {
      id: "2",
      name: "stopped-app",
      image: "redis",
      state: "exited",
      status: "Exited",
      ports: [],
    },
    {
      id: "3",
      name: "dead-app",
      image: "postgres",
      state: "dead",
      status: "Dead",
      ports: [],
    },
    {
      id: "4",
      name: "paused-app",
      image: "mysql",
      state: "paused",
      status: "Paused",
      ports: [],
    },
  ];

  test("allフィルターは全てのコンテナを返す", () => {
    const result = filterContainers(containers, "all");
    expect(result).toHaveLength(4);
  });

  test("runningフィルターは実行中のコンテナのみ", () => {
    const result = filterContainers(containers, "running");
    expect(result).toHaveLength(1);
    expect(result[0]!.name).toBe("running-app");
  });

  test("stoppedフィルターは停止中のコンテナ（exited, dead）", () => {
    const result = filterContainers(containers, "stopped");
    expect(result).toHaveLength(2);
    expect(result.map((c) => c.name)).toContain("stopped-app");
    expect(result.map((c) => c.name)).toContain("dead-app");
  });

  test("paused は stopped フィルターに含めない", () => {
    const result = filterContainers(containers, "stopped");
    expect(result.map((c) => c.name)).not.toContain("paused-app");
  });

  test("未知のフィルターは all として返す", () => {
    const result = filterContainers(containers, "unknown" as ContainerFilter);
    expect(result).toHaveLength(4);
  });

  test("空の配列に対しても動作する", () => {
    const result = filterContainers([], "all");
    expect(result).toEqual([]);
  });
});

describe("hasContainerLinks", () => {
  test("公開ポートがあればリンクを出す", () => {
    expect(hasContainerLinks(container({ ports: [PORT] }))).toBe(true);
  });

  test("portal.url は公開ポートが無くてもリンクを出す", () => {
    expect(hasContainerLinks(container({ url: "https://app.example" }))).toBe(true);
  });

  test("portal.url.<ポート> は publish をやめてもリンクを出す", () => {
    expect(hasContainerLinks(container({ urls: { 3000: "https://app.example" } }))).toBe(true);
  });

  test("portal.hidden は公開ポートがあってもリンクを出さない", () => {
    expect(hasContainerLinks(container({ hidden: true, ports: [PORT] }))).toBe(false);
  });

  test("ポートも上書きも無ければリンクを出さない", () => {
    expect(hasContainerLinks(container())).toBe(false);
  });
});

describe("groupContainersByLinks", () => {
  test("リンクの有無で分け、グループ内は元の順を保つ", () => {
    const containers = [
      container({ id: "1", name: "worker" }),
      container({ id: "2", name: "db", ports: [PORT] }),
      container({ id: "3", name: "caddy", hidden: true, ports: [PORT] }),
      container({ id: "4", name: "app", url: "https://app.example" }),
      container({ id: "5", name: "exited", state: "exited", ports: [PORT] }),
    ];

    const groups = groupContainersByLinks(containers);

    expect(groups.linked.map((item) => item.name)).toEqual(["db", "app"]);
    expect(groups.linkless.map((item) => item.name)).toEqual(["worker", "caddy"]);
    expect(groups.stopped.map((item) => item.name)).toEqual(["exited"]);
  });

  test("元の配列は書き換えない", () => {
    const containers = [
      container({ id: "1", name: "worker" }),
      container({ id: "2", name: "db", ports: [PORT] }),
    ];

    groupContainersByLinks(containers);

    expect(containers.map((item) => item.name)).toEqual(["worker", "db"]);
  });

  test("デプロイ中は一時停止や公開ポートの消失でグループを移動しない", () => {
    const item = container({ state: "exited", ports: [] });
    expect(groupContainersByLinks([item], () => "linked").linked).toEqual([item]);
    expect(groupContainersByLinks([item]).stopped).toEqual([item]);
  });
  test("空の配列はすべてのグループを空で返す", () => {
    expect(groupContainersByLinks([])).toEqual({ linked: [], linkless: [], stopped: [] });
  });
});
test("24時間以上を日と残り時間で表示し、ヘルス情報を維持する", () => {
  expect(formatStatus("Exited (0) 32 hours ago")).toBe("Exited (0) · 1d 8h ago");
  expect(formatStatus("Up 48 hours (healthy)")).toBe("Up 2d (healthy)");
  expect(formatStatus("Up 23 hours")).toBe("Up 23h");
});
