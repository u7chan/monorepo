import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import {
  COST_KINDS,
  type CostKind,
  type CostMasterPayload,
  type CostModelPrice,
  type CostUnit,
  type JudgmentChange,
  type MissingJudgment,
} from "../shared/contract";
import { formatAmount, formatCost, formatFetchedAt, unitSuffix } from "../shared/format";
import { fetchChanges, fetchModels, masterDownloadUrl, updateJudgment, uploadMaster } from "./api";
import { Icon, type IconName } from "./Icon";
import {
  buildSections,
  countByKind,
  filterGroups,
  filterMissingJudgments,
  groupByModel,
  judgmentsMarkdown,
  KIND_LABEL,
  priceKey,
  sideOf,
  splitModelId,
  withJudgment,
  withMissingJudgment,
  type ListFilter,
  type ModelEntry,
  type ModelSort,
  type PriceLine,
} from "./models";

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | {
      status: "ok";
      payload: CostMasterPayload;
      addedModelIds: string[];
      missingJudgments: MissingJudgment[];
    };

type ListView = ListFilter & { sort: ModelSort };

export function App() {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [view, setView] = useState<ListView>({ kind: "image", sort: "cost", query: "", onlyHidden: false });
  const [nonce, setNonce] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  const [toggleError, setToggleError] = useState<string | null>(null);
  // null は未操作。読めないときはアップロードが復旧の手段なので、操作されるまで開いておく
  const [panel, setPanel] = useState<boolean | null>(null);
  const panelOpen = panel ?? state.status === "error";
  const onSettled = useCallback((applied: boolean) => {
    // 反映中に閉じられていても、結果の通知を見落とさせない
    setPanel(true);

    if (!applied) {
      return;
    }

    // アップロードで直した直後に、前回のトグル失敗の案内を残さない
    setToggleError(null);
    setNonce((value) => value + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    setState({ status: "loading" });

    Promise.all([fetchModels(controller.signal), fetchChanges(controller.signal)])
      .then(([payload, changes]) =>
        setState({
          status: "ok",
          payload,
          addedModelIds: changes.addedModelIds,
          missingJudgments: changes.missingJudgments,
        }),
      )
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }

        setState({ status: "error", message: error instanceof Error ? error.message : "マスタを取得できませんでした" });
      });

    return () => controller.abort();
  }, [nonce]);

  // 一覧を読み込み中へ戻すと選択位置も失うので、成功時は取得し直さず確定した値だけを差し替える
  const applyJudgment = useCallback(async (modelId: string, change: JudgmentChange): Promise<string | null> => {
    const result = await updateJudgment(modelId, change);

    if (!result.ok) {
      return result.message;
    }

    setState((current) =>
      current.status === "ok"
        ? {
            status: "ok",
            payload: withJudgment(current.payload, modelId, change),
            addedModelIds: current.addedModelIds,
            missingJudgments: withMissingJudgment(current.missingJudgments, modelId, change),
          }
        : current,
    );

    return null;
  }, []);

  const toggle = useCallback(
    async (modelId: string, enabled: boolean) => {
      setPending(modelId);
      setToggleError(null);

      try {
        setToggleError(await applyJudgment(modelId, { enabled }));
      } finally {
        setPending(null);
      }
    },
    [applyJudgment],
  );
  const saveNote = useCallback((modelId: string, note: string) => applyJudgment(modelId, { note }), [applyJudgment]);

  return (
    <main class="page">
      <header class="head">
        <img class="brand-mark" src="/icons/icon-192.png" alt="" width="40" height="40" />
        <div class="head-text">
          <h1>
            Cost Master
            {state.status === "ok" ? <span class="badge">v{state.payload.version}</span> : null}
          </h1>
          {state.status === "ok" ? <p class="caption">価格の取得 {formatFetchedAt(state.payload.fetchedAt)}</p> : null}
        </div>
        <button
          class="button"
          type="button"
          aria-expanded={panelOpen}
          aria-controls="master-panel"
          onClick={() => setPanel(!panelOpen)}
        >
          <Icon name={panelOpen ? "close" : "upload"} />
          {panelOpen ? "閉じる" : "マスタを更新"}
        </button>
      </header>

      {/* 閉じるたびに外すと、反映中の状態が消えて同じファイルを二重に送れてしまう */}
      <div id="master-panel" hidden={!panelOpen}>
        <MasterPanel
          payload={state.status === "ok" ? state.payload : null}
          missingJudgments={state.status === "ok" ? state.missingJudgments : []}
          onSettled={onSettled}
        />
      </div>

      {state.status === "loading" ? <ModelListSkeleton /> : null}
      {state.status === "error" ? <ErrorNotice text={state.message} /> : null}
      {state.status === "ok" ? (
        <ModelList
          payload={state.payload}
          addedModelIds={state.addedModelIds}
          missingJudgments={state.missingJudgments}
          view={view}
          onViewChange={(change) => setView((current) => ({ ...current, ...change }))}
          pending={pending}
          onToggle={toggle}
          onSaveNote={saveNote}
        />
      ) : null}
      {toggleError === null ? null : (
        <div class="toast">
          <ErrorNotice text={toggleError} />
        </div>
      )}
    </main>
  );
}

function ErrorNotice({ text }: { text: string }) {
  return (
    <p class="notice error" role="alert">
      <Icon name="alert" />
      <span>{text}</span>
    </p>
  );
}

function ModelListSkeleton() {
  return (
    <div class="panel" role="status">
      <span class="visually-hidden">読み込み中…</span>
      <div class="toolbar">
        <span class="skeleton" />
      </div>
      {Array.from({ length: 8 }, (_, index) => (
        <div key={index} class="skeleton-row">
          <span class="skeleton" />
        </div>
      ))}
    </div>
  );
}

type SegmentOption<T extends string> = { value: T; label: string; icon?: IconName; count?: number };

function Segmented<T extends string>({
  name,
  label,
  options,
  value,
  onChange,
}: {
  name: string;
  label: string;
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  const index = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );

  return (
    <div
      class="segmented"
      role="radiogroup"
      aria-label={label}
      style={{ "--cm-seg-count": options.length, "--cm-seg-index": index }}
    >
      <span class="segmented-thumb" aria-hidden="true" />
      {options.map((option) => (
        <label key={option.value}>
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            onChange={() => onChange(option.value)}
          />
          {option.icon === undefined ? null : <Icon name={option.icon} />}
          {option.label}
          {option.count === undefined ? null : <span class="seg-count">{option.count}</span>}
        </label>
      ))}
    </div>
  );
}

const SORT_OPTIONS = [
  { value: "cost", label: "安い順" },
  { value: "name", label: "名前順" },
] as const satisfies readonly SegmentOption<ModelSort>[];

const UNIT_HEADING: Record<CostUnit, { title: string; caption: string }> = {
  image: { title: "1 枚あたり", caption: "最安の設定で安い順" },
  megapixel: { title: "1 メガピクセルあたり", caption: "1024×1024 でおよそ 1 枚ぶん" },
  token: { title: "100 万トークンあたり", caption: "1 枚の額はサイズと品質で変わるため、ほかの単位とは比べられません" },
  character: { title: "100 万文字あたり", caption: "入力した文字数で課金" },
  byte: { title: "100 万バイトあたり", caption: "日本語は 1 文字およそ 3 バイト" },
  minute: { title: "1 分あたり", caption: "生成した音声の長さで課金" },
  request: { title: "1 回あたり", caption: "" },
};

function headingOf(unit: CostUnit | null, kind: CostKind): { title: string; caption: string } {
  if (unit === null) {
    return { title: "名前順", caption: "単価は最安の設定" };
  }

  return unit === "token" && kind === "speech"
    ? { title: UNIT_HEADING.token.title, caption: "音声の出力単価で安い順" }
    : UNIT_HEADING[unit];
}

function emptyMessage(view: ListView, hasPrices: boolean): string {
  if (view.query.trim() !== "") {
    return "条件に合うモデルがありません。";
  }

  if (view.onlyHidden) {
    return `一覧に出さない${KIND_LABEL[view.kind]}のモデルはありません。`;
  }

  return hasPrices
    ? `${KIND_LABEL[view.kind]}のモデルがありません。`
    : "価格が宣言されているモデルがありません。prices.json をアップロードしてください。";
}

function ModelList({
  payload,
  addedModelIds,
  missingJudgments,
  view,
  onViewChange,
  pending,
  onToggle,
  onSaveNote,
}: {
  payload: CostMasterPayload;
  addedModelIds: readonly string[];
  missingJudgments: readonly MissingJudgment[];
  view: ListView;
  onViewChange: (change: Partial<ListView>) => void;
  pending: string | null;
  onToggle: (modelId: string, enabled: boolean) => void;
  onSaveNote: SaveNote;
}) {
  const groups = groupByModel(payload.models);
  const hiddenMissingCount = missingJudgments.filter((row) => !row.enabled).length;

  // prices.json が空でも、非表示のマスタ外モデルが残っている間は操作できるようにツールバーを残す
  if (groups.length === 0 && hiddenMissingCount === 0) {
    return <p class="panel empty">価格が宣言されているモデルがありません。prices.json をアップロードしてください。</p>;
  }

  const counts = countByKind(groups);
  const addedSet = new Set(addedModelIds);
  const hiddenCount = groups.filter((group) => group.kind === view.kind && !group.enabled).length + hiddenMissingCount;
  const sections = buildSections(filterGroups(groups, view), view.sort);
  const missing = view.onlyHidden ? filterMissingJudgments(missingJudgments, view.query) : [];

  return (
    <div class="panel">
      <div class="toolbar">
        <Segmented
          name="category"
          label="モデルの種類"
          options={COST_KINDS.map((kind) => ({
            value: kind,
            label: KIND_LABEL[kind],
            icon: kind,
            count: counts[kind],
          }))}
          value={view.kind}
          onChange={(kind) => onViewChange({ kind })}
        />
        <Segmented
          name="sort"
          label="並び順"
          options={SORT_OPTIONS}
          value={view.sort}
          onChange={(sort) => onViewChange({ sort })}
        />
        <div class="search">
          <Icon name="search" />
          <input
            type="search"
            aria-label="モデル名・提供元で絞り込む"
            placeholder="モデル名・提供元"
            value={view.query}
            onInput={(event) => onViewChange({ query: event.currentTarget.value })}
          />
        </div>
        <button
          class="button filter"
          type="button"
          aria-pressed={view.onlyHidden}
          onClick={() => onViewChange({ onlyHidden: !view.onlyHidden })}
        >
          <Icon name="hidden" />
          出さない {hiddenCount}
        </button>
      </div>
      {sections.length === 0 && missing.length === 0 ? (
        <p class="empty">{emptyMessage(view, groups.length > 0)}</p>
      ) : null}
      {sections.map(({ unit, entries }) => {
        const heading = headingOf(unit, view.kind);
        const id = `section-${unit ?? "name"}`;

        return (
          <section key={id} class="section" aria-labelledby={id}>
            <div class="section-head">
              <h2 id={id}>{heading.title}</h2>
              <span class="caption">{heading.caption}</span>
              <span class="switch-label" aria-hidden="true">
                一覧に出す
              </span>
            </div>
            <ul class="group">
              {entries.map((entry) => (
                <ModelRow
                  key={entry.group.modelId}
                  entry={entry}
                  isNew={addedSet.has(entry.group.modelId)}
                  showUnit={unit === null}
                  busy={pending === entry.group.modelId}
                  onToggle={onToggle}
                  onSaveNote={onSaveNote}
                />
              ))}
            </ul>
          </section>
        );
      })}
      {missing.length === 0 ? null : (
        <section class="section" aria-labelledby="section-missing">
          <div class="section-head">
            <h2 id="section-missing">価格マスタに無いモデル（{missing.length} 件）</h2>
            <span class="caption">現在の prices.json に無く、enabled.json にのみ残存（画像・音声共通）</span>
            <span class="switch-label" aria-hidden="true">
              一覧に出す
            </span>
          </div>
          <ul class="group">
            {missing.map((row) => (
              <MissingModelRow
                key={row.modelId}
                row={row}
                busy={pending === row.modelId}
                onToggle={onToggle}
                onSaveNote={onSaveNote}
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** 失敗したときの文言を返す。成功は null */
type SaveNote = (modelId: string, note: string) => Promise<string | null>;

function ModelRow({
  entry: { group, summary },
  isNew,
  showUnit,
  busy,
  onToggle,
  onSaveNote,
}: {
  entry: ModelEntry;
  isNew: boolean;
  showUnit: boolean;
  busy: boolean;
  onToggle: (modelId: string, enabled: boolean) => void;
  onSaveNote: SaveNote;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const noteButton = useRef<HTMLButtonElement>(null);
  const closeNote = () => {
    setEditing(false);
    noteButton.current?.focus();
  };
  const { provider, name } = splitModelId(group.modelId);
  const { unit, lowest, highestUsd, input, count, lines } = summary;
  const inputOnlyToken = unit === "token" && sideOf(lowest) === "input";

  return (
    <li class={group.enabled ? "model" : "model is-off"}>
      <div class="model-name">
        <span class="model-title">{name}</span>
        {isNew ? (
          <span class="badge new">
            <Icon name="sparkle" />
            NEW
          </span>
        ) : null}
        {group.enabled ? null : <span class="badge warn">出さない</span>}
        <button
          class="more note-button"
          type="button"
          ref={noteButton}
          aria-expanded={editing}
          // disabled だと、保存後にフォーカスを戻せない
          aria-disabled={saving}
          aria-label={`${group.modelId} のメモを${group.note === null ? "書く" : "直す"}`}
          onClick={() => {
            if (!saving) {
              setEditing(!editing);
            }
          }}
        >
          <Icon name="note" />
          メモ
        </button>
        {group.note === null || editing ? null : <p class="caption model-note">{group.note}</p>}
      </div>
      <div class="model-facts">
        <span class="model-provider">{provider}</span>
        {input === null ? null : <span class="model-input">入力 {priceText(input, unit)}</span>}
        {inputOnlyToken ? <span class="model-input">入力のみ</span> : null}
        {count > 1 ? (
          <button
            class="more"
            type="button"
            aria-expanded={open}
            aria-label={`${group.modelId} の単価の内訳 ${count} 種類`}
            onClick={() => setOpen(!open)}
          >
            {count} 種類{highestUsd > lowest.costUsd ? ` 〜${formatAmount(highestUsd, unit)}` : ""}
            <Icon name="chevron" />
          </button>
        ) : null}
      </div>
      <Price amount={formatAmount(lowest.costUsd, unit)} suffix={showUnit ? unitSuffix(unit) : ""} />
      <label class="toggle">
        <input
          class="switch"
          type="checkbox"
          role="switch"
          checked={group.enabled}
          disabled={busy}
          aria-label={`${group.modelId} を一覧に出す`}
          onChange={(event) => onToggle(group.modelId, event.currentTarget.checked)}
        />
      </label>
      {editing ? (
        <NoteEditor
          modelId={group.modelId}
          note={group.note ?? ""}
          busy={saving}
          onBusyChange={setSaving}
          onSave={onSaveNote}
          onClose={closeNote}
        />
      ) : null}
      {open && count > 1 ? <PriceDetail lines={lines} lowest={lowest} /> : null}
    </li>
  );
}

function MissingModelRow({
  row,
  busy,
  onToggle,
  onSaveNote,
}: {
  row: MissingJudgment;
  busy: boolean;
  onToggle: (modelId: string, enabled: boolean) => void;
  onSaveNote: SaveNote;
}) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const noteButton = useRef<HTMLButtonElement>(null);
  const closeNote = () => {
    setEditing(false);
    noteButton.current?.focus();
  };
  const { provider, name } = splitModelId(row.modelId);

  return (
    <li class="model is-off is-missing">
      <div class="model-name">
        <span class="model-title">{name}</span>
        <span class="badge warn">出さない</span>
        <span class="badge">マスタ外</span>
        <button
          class="more note-button"
          type="button"
          ref={noteButton}
          aria-expanded={editing}
          aria-disabled={saving}
          aria-label={`${row.modelId} のメモを${row.note === null ? "書く" : "直す"}`}
          onClick={() => {
            if (!saving) {
              setEditing(!editing);
            }
          }}
        >
          <Icon name="note" />
          メモ
        </button>
        {row.note === null || editing ? null : <p class="caption model-note">{row.note}</p>}
      </div>
      <div class="model-facts">
        <span class="model-provider">{provider}</span>
      </div>
      <span class="price" aria-hidden="true">
        <span class="price-integer" />
        <span class="price-fraction" />
      </span>
      <label class="toggle">
        <input
          class="switch"
          type="checkbox"
          role="switch"
          checked={row.enabled}
          disabled={busy}
          aria-label={`${row.modelId} を一覧に出す`}
          onChange={(event) => onToggle(row.modelId, event.currentTarget.checked)}
        />
      </label>
      {editing ? (
        <NoteEditor
          modelId={row.modelId}
          note={row.note ?? ""}
          busy={saving}
          onBusyChange={setSaving}
          onSave={onSaveNote}
          onClose={closeNote}
        />
      ) : null}
    </li>
  );
}

function NoteEditor({
  modelId,
  note,
  busy,
  onBusyChange,
  onSave,
  onClose,
}: {
  modelId: string;
  note: string;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onSave: SaveNote;
  onClose: () => void;
}) {
  const [text, setText] = useState(note);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  // useEffect だと描画後に当たり、開いた直後の打鍵を取りこぼす
  useLayoutEffect(() => input.current?.focus(), []);

  const save = async () => {
    onBusyChange(true);
    setError(null);

    const message = await onSave(modelId, text.trim());

    onBusyChange(false);

    if (message === null) {
      onClose();
    } else {
      setError(message);
    }
  };

  return (
    <form
      class="note-form"
      onSubmit={(event) => {
        event.preventDefault();

        if (!busy) {
          void save();
        }
      }}
      onKeyDown={(event) => {
        // 変換の確定・取り消しのキーでは動かさない（Safari は確定の Enter を isComposing: false・229 で送る）
        if (event.isComposing || event.keyCode === 229) {
          return;
        }

        if (event.key === "Escape" && !busy) {
          onClose();
        }

        if (event.key === "Enter" && !event.shiftKey && event.target === input.current) {
          event.preventDefault();
          event.currentTarget.requestSubmit();
        }
      }}
    >
      <textarea
        class="note-input"
        rows={text.split("\n").length}
        ref={input}
        aria-label={`${modelId} のメモ`}
        placeholder="出さない理由など。空にすると消えます"
        maxLength={500}
        value={text}
        readOnly={busy}
        onInput={(event) => setText(event.currentTarget.value)}
      />
      <button class="button primary" type="submit" disabled={busy}>
        {busy ? "保存中" : "保存"}
      </button>
      <button class="button" type="button" disabled={busy} onClick={onClose}>
        やめる
      </button>
      {error === null ? null : <ErrorNotice text={error} />}
    </form>
  );
}

/** 桁の違う単価を縦に見比べられるよう、小数点の位置で整数部と小数部に分けて揃える */
function Price({ amount, suffix }: { amount: string; suffix: string }) {
  const [integer, fraction] = amount.split(".");

  return (
    <span class="price">
      <span class="price-integer">{integer}</span>
      <span class="price-fraction">{fraction === undefined ? "" : `.${fraction}`}</span>
      {suffix === "" ? null : <span class="price-unit">{suffix}</span>}
    </span>
  );
}

/** 見出しと違う単位の単価だけ、単位を付けて区別する */
function priceText(price: CostModelPrice, headingUnit: CostUnit): string {
  return price.unit === headingUnit ? formatAmount(price.costUsd, price.unit) : formatCost(price.costUsd, price.unit);
}

function PriceDetail({ lines, lowest }: { lines: readonly PriceLine[]; lowest: CostModelPrice }) {
  return (
    <div class="detail">
      {lines.map((line) => (
        <div key={line.quality} class="detail-line">
          {line.quality === "" ? null : <span class="detail-quality">{line.quality}</span>}
          <ul class="detail-prices">
            {line.prices.map(({ size, price }) => (
              <li key={priceKey(price)}>
                <span class="variant">
                  {sideOf(price) === sideOf(lowest) ? "" : "入力 "}
                  {size === "" ? "基本" : size}
                </span>
                <span class="detail-price">{priceText(price, lowest.unit)}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function MasterPanel({
  payload,
  missingJudgments,
  onSettled,
}: {
  payload: CostMasterPayload | null;
  missingJudgments: readonly MissingJudgment[];
  onSettled: (applied: boolean) => void;
}) {
  return (
    <section class="panel" aria-label="マスタの更新">
      <PricesRow onSettled={onSettled} />
      <div class="master-row">
        <span class="master-icon">
          <Icon name="hidden" />
        </span>
        <div class="master-text">
          <span class="master-name">出さないモデルとメモ</span>
          <span class="caption">読むための Markdown。変更は一覧のスイッチとメモで行う</span>
        </div>
        <div class="master-actions">
          <button
            class="button"
            type="button"
            disabled={payload === null}
            onClick={() => {
              if (payload !== null) {
                downloadText("cost-master-judgments.md", judgmentsMarkdown(payload, missingJudgments));
              }
            }}
          >
            <Icon name="download" />
            Markdown で書き出す
          </button>
        </div>
      </div>
      <p class="caption master-foot">
        直前の prices.json は <code>.bak</code> に 1 世代だけ残ります。戻す用のファイルは先にダウンロードしてください。
      </p>
    </section>
  );
}

function downloadText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");

  link.href = url;
  link.download = name;
  link.click();
  // 直後に破棄すると、保存を始める前に URL が無効になるブラウザがある
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function PricesRow({ onSettled }: { onSettled: (applied: boolean) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);

  const submit = async (selected: File) => {
    setBusy(true);

    try {
      const result = await uploadMaster("prices", await selected.text());

      if (!result.ok) {
        setNote({ text: result.message, error: true });
        onSettled(false);
        return;
      }

      setNote({ text: `反映しました${result.version === null ? "" : `（v${result.version}）`}`, error: false });
      setFile(null);
      onSettled(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="master-row">
      <span class="master-icon">
        <Icon name="file" />
      </span>
      <div class="master-text">
        <span class="master-name">prices.json</span>
        <span class="caption">価格。手元で生成したファイルに置き換える</span>
      </div>
      <div class="master-actions">
        <a class="button" href={masterDownloadUrl("prices")} aria-label="現在の prices.json をダウンロード">
          <Icon name="download" />
          ダウンロード
        </a>
        <label class={busy ? "button is-disabled" : "button"}>
          <Icon name="upload" />
          ファイルを選ぶ
          <input
            class="file"
            type="file"
            accept="application/json,.json"
            aria-label="アップロードする prices.json を選ぶ"
            disabled={busy}
            onChange={(event) => {
              const selected = event.currentTarget.files?.[0];

              // 同じファイルを直して選び直しても change が起きるように、選択は state に移して input を空へ戻す
              event.currentTarget.value = "";

              if (selected !== undefined) {
                setFile(selected);
                setNote(null);
              }
            }}
          />
        </label>
      </div>
      {file === null ? null : (
        <div class="master-selected">
          <span class="master-file">選択中: {file.name}</span>
          <button
            class="button primary"
            type="button"
            aria-label={`選択した ${file.name} を prices.json に反映する`}
            onClick={() => void submit(file)}
            disabled={busy}
          >
            {busy ? "反映中" : "反映する"}
          </button>
        </div>
      )}
      {note === null ? null : (
        <p class={note.error ? "notice error" : "notice ok"} role={note.error ? "alert" : "status"}>
          <Icon name={note.error ? "alert" : "check"} />
          <span>{note.text}</span>
        </p>
      )}
    </div>
  );
}
