import type { ComponentChildren } from "preact"
import { useEffect, useState } from "preact/hooks"
import {
  type Catalog,
  type CatalogModel,
  KINDS,
  type Kind,
  type Settings,
} from "../shared/contract"
import { fetchBalance, fetchCatalog, fetchSettings, saveSettings } from "./api"
import { BalanceCard, type BalanceState } from "./BalanceCard"
import { formatAmount, KIND_LABELS, unitSuffix } from "./format"
import { Icon } from "./Icon"
import { createLatest } from "./latest"
import {
  buildSections,
  type Models,
  nextDraft,
  type PriceSummary,
  type Section,
  type Sort,
  speechFor,
  summarizePrices,
} from "./models"
import { Notice, type NoticeProps } from "./Notice"
import { Playground } from "./Playground"
import { VoiceInput } from "./VoiceInput"

type Task = "loading" | "saving"

const SORT_LABELS: Record<Sort, string> = { cost: "安い順", name: "名前順" }

const HEADINGS: Record<Section["group"], { title: string; caption: string }> = {
  image: { title: "1 枚あたり", caption: "最安の設定で安い順" },
  megapixel: {
    title: "1 メガピクセルあたり",
    caption: "1024×1024 でおよそ 1 枚ぶん",
  },
  character: { title: "100 万文字あたり", caption: "入力した文字数で課金" },
  byte: {
    title: "100 万バイトあたり",
    caption: "日本語は 1 文字およそ 3 バイト",
  },
  token: {
    title: "100 万トークンあたり",
    caption: "1 回の額は長さやサイズで変わる",
  },
  minute: { title: "1 分あたり", caption: "生成した音声の長さで課金" },
  request: { title: "1 回あたり", caption: "" },
  unknown: { title: "価格不明", caption: "" },
  name: { title: "名前順", caption: "単価は最安の設定" },
}

const modelIdOf = (models: Models, kind: Kind) =>
  kind === "speech" ? models.speech.model : models[kind]

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

export function App() {
  const [settings, setSettings] = useState<Settings>()
  const [catalog, setCatalog] = useState<Catalog>()
  const [balance, setBalance] = useState<BalanceState>({})
  const [applyLatest] = useState(createLatest)
  const [draft, setDraft] = useState<Partial<Models>>({})
  const [kind, setKind] = useState<Kind>("image")
  const [task, setTask] = useState<Task>()
  const [notice, setNotice] = useState<NoticeProps>()

  const busy = task !== undefined

  const run = async (
    task: Task,
    action: () => Promise<NoticeProps | undefined>,
  ) => {
    setTask(task)
    setNotice(undefined)
    try {
      setNotice(await action())
    } catch (error) {
      setNotice({ tone: "error", text: messageOf(error) })
    } finally {
      setTask(undefined)
    }
  }

  const loadBalance = () =>
    applyLatest(
      fetchBalance(),
      (balance) => setBalance({ balance }),
      (error) => setBalance({ error: messageOf(error) }),
    )

  const load = () => {
    void loadBalance()
    return run("loading", async () => {
      setSettings(await fetchSettings())
      setCatalog(await fetchCatalog())
      return undefined
    })
  }

  useEffect(() => {
    void load()
  }, [])

  const saveCostMasterUrl = (costMasterUrl: string) =>
    run("loading", async () => {
      setSettings(await saveSettings({ costMasterUrl }))
      setCatalog(await fetchCatalog())
      return undefined
    })

  const saveModels = () =>
    run("saving", async () => {
      setSettings(await saveSettings(draft))
      setDraft({})
      return {
        tone: "ok",
        text: "保存しました。次のツール呼び出しから使います。",
      }
    })

  const header = (
    <header class="head">
      <span class="brand-mark">
        <Icon name="brand" />
      </span>
      <h1>OpenRouter Content MCP</h1>
      <button
        class={`button refresh${task === "loading" ? " loading" : ""}`}
        type="button"
        disabled={busy}
        onClick={load}
      >
        <Icon name="refresh" />
        <span class="refresh-label">
          {busy && !catalog ? "読み込み中…" : "残高と一覧を更新"}
        </span>
      </button>
    </header>
  )

  if (!settings) {
    return (
      <main class="page">
        {header}
        {notice && <Notice {...notice} />}
      </main>
    )
  }

  const models: Models = { ...settings, ...draft }
  const dirty = Object.keys(draft).length > 0
  const list = catalog?.models[kind] ?? []
  const listError = catalog?.errors[kind]

  const change = (patch: Partial<Models>) => {
    setNotice(undefined)
    setDraft((current) => nextDraft(settings, current, patch))
  }

  const select = (model: CatalogModel) => {
    if (kind !== "speech") return change({ [kind]: model.id })
    change({
      speech:
        model.id === settings.speech.model
          ? settings.speech
          : speechFor(model, models.speech.voice),
    })
  }

  return (
    <main class="page">
      {header}

      <BalanceCard {...balance} />

      <fieldset class="kinds">
        <legend class="visually-hidden">設定する種類</legend>
        {KINDS.map((item) => {
          const id = modelIdOf(models, item)
          const model = catalog?.models[item].find((model) => model.id === id)
          return (
            <label key={item} class="kind">
              <span class="kind-icon">
                <Icon name={item} />
              </span>
              <span class="kind-main">
                <span class="kind-label">
                  {KIND_LABELS[item]}
                  {item in draft && <span class="badge warn">未保存</span>}
                </span>
                <span class="title">{model?.name ?? id}</span>
                <span class="kind-facts">
                  <PriceText price={summarizePrices(model?.prices ?? [])} />
                  {item === "speech" && models.speech.voice && (
                    <span class="caption">話者 {models.speech.voice}</span>
                  )}
                </span>
              </span>
              <input
                type="radio"
                name="kind"
                checked={item === kind}
                onChange={() => setKind(item)}
              />
            </label>
          )
        })}
      </fieldset>

      <div class="studio">
        <Playground
          kind={kind}
          settings={settings}
          voices={
            catalog?.models.speech.find(
              ({ id }) => id === settings.speech.model,
            )?.voices ?? []
          }
          unsaved={kind in draft}
          onSettled={loadBalance}
        />

        <section class="panel models" aria-labelledby="models-title">
          <div class="panel-head">
            <h2 id="models-title">{KIND_LABELS[kind]}のモデル</h2>
            <p class="caption">MCP のツールが使う既定のモデルを選びます。</p>
          </div>

          {kind === "speech" && (
            <VoiceField
              voices={
                list.find(({ id }) => id === models.speech.model)?.voices ?? []
              }
              voice={models.speech.voice}
              disabled={task === "saving"}
              onChange={(voice) =>
                change({ speech: { model: models.speech.model, voice } })
              }
            />
          )}

          <CostMasterForm
            key={settings.costMasterUrl}
            url={settings.costMasterUrl}
            fetchedAt={catalog?.costFetchedAt}
            error={catalog?.errors.cost}
            busy={busy}
            onSave={saveCostMasterUrl}
          />

          {listError && (
            <Notice
              tone="error"
              text={`${KIND_LABELS[kind]}のモデル一覧を取得できませんでした: ${listError}`}
            />
          )}
          {!catalog && busy && <ModelListSkeleton />}
          {catalog && !listError && list.length === 0 && (
            <p class="empty">選べるモデルがありません。</p>
          )}
          {list.length > 0 && (
            <ModelList
              key={kind}
              kind={kind}
              models={list}
              selected={modelIdOf(models, kind)}
              disabled={task === "saving"}
              onSelect={select}
            />
          )}
        </section>
      </div>

      {(dirty || notice) && (
        <div class="save-bar">
          {notice ? (
            <Notice {...notice} />
          ) : (
            <span class="save-text">未保存の変更があります</span>
          )}
          {dirty && (
            <>
              <button
                class="button"
                type="button"
                disabled={busy}
                onClick={() => {
                  setDraft({})
                  setNotice(undefined)
                }}
              >
                取り消す
              </button>
              <button
                class="button primary"
                type="button"
                disabled={busy}
                onClick={saveModels}
              >
                既定として保存
              </button>
            </>
          )}
        </div>
      )}
    </main>
  )
}

type CostMasterFormProps = {
  url: string
  fetchedAt?: number
  error?: string
  busy: boolean
  onSave: (url: string) => void
}

function CostMasterForm({
  url,
  fetchedAt,
  error,
  busy,
  onSave,
}: CostMasterFormProps) {
  const [value, setValue] = useState(url)

  return (
    <details class="source" open={error !== undefined}>
      <summary>
        <span class="field-label">価格の取得元</span>
        {error ? (
          <span class="badge error">取得できません</span>
        ) : (
          <span class="caption">{describeSource(url, fetchedAt)}</span>
        )}
        <Icon name="chevron" />
      </summary>
      <form
        class="source-body"
        onSubmit={(event) => {
          event.preventDefault()
          onSave(value.trim())
        }}
      >
        <label class="field-label" for="cost-master-url">
          cost-master の URL
        </label>
        <div class="field-line">
          <input
            id="cost-master-url"
            class="input"
            type="url"
            value={value}
            placeholder="https://cost-master.example.com/api/models"
            autocomplete="off"
            spellcheck={false}
            onInput={(event) => setValue(event.currentTarget.value)}
          />
          <button
            class="button"
            type="submit"
            disabled={busy || value.trim() === url}
          >
            保存して取得
          </button>
        </div>
        {error && (
          <Notice tone="error" text={`価格を取得できませんでした: ${error}`} />
        )}
        <p class="caption">
          指定すると、画像と読み上げの価格を表示して安い順に並べます。BGM
          の価格は OpenRouter の一覧から取ります。
        </p>
      </form>
    </details>
  )
}

function describeSource(url: string, fetchedAt?: number) {
  if (url === "") return "未設定"
  if (fetchedAt === undefined) return ""
  const at = new Date(fetchedAt).toLocaleString("ja-JP", {
    dateStyle: "medium",
    timeStyle: "short",
  })
  return `${at} 更新`
}

type VoiceFieldProps = {
  voices: string[]
  voice?: string
  disabled: boolean
  onChange: (voice?: string) => void
}

function VoiceField({ voices, voice, disabled, onChange }: VoiceFieldProps) {
  return (
    <div class="voice">
      <label class="field-label" for="voice">
        既定の話者
      </label>
      <VoiceInput
        id="voice"
        voices={voices}
        voice={voice}
        emptyLabel="指定しない"
        disabled={disabled}
        onChange={onChange}
      />
      <p class="caption">
        ツールで話者を省略したときに使います。話者の指定が必須のモデルでは、「指定しない」にすると生成に失敗します。
      </p>
    </div>
  )
}

type ModelListProps = {
  kind: Kind
  models: CatalogModel[]
  selected: string
  disabled: boolean
  onSelect: (model: CatalogModel) => void
}

function ModelList({
  kind,
  models,
  selected,
  disabled,
  onSelect,
}: ModelListProps) {
  const [sort, setSort] = useState<Sort>("cost")
  const [query, setQuery] = useState("")
  const sections = buildSections(models, { sort, query, selected })
  const hiddenCount = models.filter(
    ({ hidden, id }) => hidden && id !== selected,
  ).length

  return (
    <>
      <div class="toolbar">
        <fieldset class="segmented">
          <legend class="visually-hidden">並び順</legend>
          {(["cost", "name"] as const).map((item) => (
            <label key={item}>
              <input
                type="radio"
                name="sort"
                checked={item === sort}
                onChange={() => setSort(item)}
              />
              {SORT_LABELS[item]}
            </label>
          ))}
        </fieldset>
        <div class="search">
          <Icon name="search" />
          <input
            class="input"
            type="search"
            aria-label="モデル名・提供元で絞り込む"
            placeholder="モデル・提供元"
            value={query}
            onInput={(event) => setQuery(event.currentTarget.value)}
          />
        </div>
      </div>

      {sections.length === 0 && (
        <p class="empty">条件に合うモデルがありません。</p>
      )}
      {sections.map(({ group, entries }) => (
        <section key={group}>
          <div class="section-head">
            <h3>{HEADINGS[group].title}</h3>
            <span class="caption">{HEADINGS[group].caption}</span>
          </div>
          <div>
            {entries.map(({ model, price }) => (
              <label key={model.id} class="row">
                <input
                  type="radio"
                  name={`${kind}-model`}
                  checked={model.id === selected}
                  disabled={disabled}
                  onChange={() => onSelect(model)}
                />
                <span class="row-main">
                  <span class="title">{model.name}</span>
                  <span class="model-id">{model.id}</span>
                  {model.hidden && (
                    <span class="badge warn">cost-master では「出さない」</span>
                  )}
                </span>
                <PriceText price={price} />
              </label>
            ))}
          </div>
        </section>
      ))}
      {hiddenCount > 0 && (
        <p class="empty">
          cost-master で「出さない」にした {hiddenCount} 件を除いています。
        </p>
      )}
    </>
  )
}

function ModelListSkeleton() {
  return (
    <div role="status">
      <span class="visually-hidden">モデル一覧を取得しています…</span>
      <div class="toolbar">
        <span class="skeleton" />
      </div>
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} class="row">
          <span class="skeleton" />
        </div>
      ))}
    </div>
  )
}

function PriceText({ price }: { price?: PriceSummary }): ComponentChildren {
  if (!price) return <span class="price caption">--</span>

  const { unit, side, minUsd, maxUsd, input } = price
  return (
    <span class="price">
      <span>
        <strong>{formatAmount(minUsd, unit)}</strong>
        {maxUsd > minUsd && `〜${formatAmount(maxUsd, unit)}`}
        <span class="caption">{unitSuffix(unit)}</span>
      </span>
      {side === "input" && unit === "token" && (
        <span class="caption">入力のみ</span>
      )}
      {input && (
        <span class="caption">
          入力 {formatAmount(input.costUsd, input.unit)}
          {input.unit !== unit && unitSuffix(input.unit)}
        </span>
      )}
    </span>
  )
}
