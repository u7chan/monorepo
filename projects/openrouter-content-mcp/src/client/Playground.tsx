import { useEffect, useRef, useState } from "preact/hooks"
import {
  BGM_PROMPT_MAX_LENGTH,
  type CatalogModel,
  IMAGE_QUALITIES,
  KINDS,
  type Kind,
  type Settings,
  SPEECH_TEXT_MAX_LENGTH,
} from "../shared/contract"
import { formatAmount, KIND_LABELS, unitSuffix } from "./format"
import {
  type GenerationInput,
  type GenerationResult,
  generate,
} from "./generate"
import { Icon } from "./Icon"
import { buildSections, type PriceSummary, summarizePrices } from "./models"
import { Notice } from "./Notice"
import { PriceText, SECTION_HEADINGS } from "./PriceText"
import {
  addPrompt,
  clearPrompts,
  type History,
  loadHistory,
  removePrompt,
  SAMPLES,
  saveHistory,
} from "./prompts"
import { VoiceInput } from "./VoiceInput"

const FREE = "free"
const SAMPLE = "sample"

const ASPECT_RATIOS = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"]

const QUALITY_LABELS: Record<(typeof IMAGE_QUALITIES)[number], string> = {
  low: "低（low）",
  medium: "中（medium）",
  high: "高（high）",
}

const MAX_LENGTHS: Partial<Record<Kind, number>> = {
  speech: SPEECH_TEXT_MAX_LENGTH,
  bgm: BGM_PROMPT_MAX_LENGTH,
}

type Run = { kind: Kind; controller: AbortController }
type Outcome = GenerationResult | { aborted: true }

type PlaygroundProps = {
  kind: Kind
  settings: Settings
  models: CatalogModel[]
  unsaved: boolean
  onSettled: () => void
}

export function Playground({
  kind,
  settings,
  models,
  unsaved,
  onSettled,
}: PlaygroundProps) {
  const [texts, setTexts] = useState(SAMPLES)
  const [testModels, setTestModels] = useState<Partial<Record<Kind, string>>>(
    {},
  )
  const [aspectRatio, setAspectRatio] = useState<string>()
  const [quality, setQuality] = useState<GenerationInput["quality"]>()
  const [chosenVoice, setVoice] = useState<string>()
  const [history, setHistory] = useState(loadHistory)
  const [managing, setManaging] = useState(false)
  const [run, setRun] = useState<Run>()
  const [outcome, setOutcome] = useState<Outcome>()
  const textarea = useRef<HTMLTextAreaElement>(null)

  const text = texts[kind]
  const prompt = text.trim()
  const maxLength = MAX_LENGTHS[kind]
  const noun = kind === "speech" ? "文章" : "プロンプト"
  const defaultModel =
    kind === "speech" ? settings.speech.model : settings[kind]
  const model = testModels[kind] ?? defaultModel
  const isDefault = model === defaultModel
  const activeModel = models.find(({ id }) => id === model)
  const voices = activeModel?.voices ?? []
  const selectedPrice = summarizePrices(activeModel?.prices ?? [])
  const modelSections = buildModelSections(models, defaultModel, model)
  // モデルを変えると、前のモデルで選んだ話者は使えないことがある
  const voice =
    chosenVoice && voices.length > 0 && !voices.includes(chosenVoice)
      ? undefined
      : chosenVoice
  const picked =
    prompt === SAMPLES[kind]
      ? SAMPLE
      : history[kind].includes(prompt)
        ? `${history[kind].indexOf(prompt)}`
        : FREE

  const setText = (value: string) =>
    setTexts((current) => ({ ...current, [kind]: value }))

  const updateHistory = (update: (current: History) => History) => {
    // 別のタブで変えた履歴を、このタブの古い内容で上書きしない
    const next = update(loadHistory(history))
    setHistory(next)
    saveHistory(next)
  }

  const pick = (value: string) => {
    if (value === FREE) {
      setText("")
      textarea.current?.focus()
      return
    }
    setText(
      value === SAMPLE ? SAMPLES[kind] : (history[kind][Number(value)] ?? ""),
    )
  }

  const start = async () => {
    const controller = new AbortController()
    updateHistory((current) => addPrompt(current, kind, prompt))
    setOutcome(undefined)
    setRun({ kind, controller })
    try {
      const requestVoice =
        kind === "speech"
          ? (voice ?? (isDefault ? settings.speech.voice : undefined))
          : undefined
      const input = {
        model,
        text: prompt,
        aspectRatio,
        quality,
        voice: requestVoice,
      }
      setOutcome(
        await generate(kind, input, {
          signal: controller.signal,
          url: new URL("/api/playground/generate", location.href),
        }),
      )
    } catch (error) {
      setOutcome(
        controller.signal.aborted
          ? { aborted: true }
          : {
              ok: false,
              text: `サーバーを呼び出せませんでした: ${error instanceof Error ? error.message : String(error)}`,
            },
      )
    } finally {
      setRun(undefined)
      onSettled()
    }
  }

  return (
    <section class="panel play" aria-labelledby="play-title">
      <div class="panel-head">
        <h2 id="play-title">{KIND_LABELS[kind]}を試す</h2>
        <span class={`badge${isDefault ? "" : " warn"}`}>
          {isDefault ? "既定" : "既定とは別"}
        </span>
      </div>
      {unsaved && (
        <Notice
          tone="warn"
          text="モデル一覧の未保存の変更は反映されません。ここで選んだモデルで生成します。"
        />
      )}

      <div class="play-model">
        <label class="field-label" for="play-model">
          試すモデル
        </label>
        <select
          id="play-model"
          class="input"
          value={model}
          disabled={run !== undefined}
          onChange={(event) => {
            const next = event.currentTarget.value
            setTestModels((current) => ({
              ...current,
              [kind]: next === defaultModel ? undefined : next,
            }))
            if (kind === "speech") setVoice(undefined)
          }}
        >
          {modelSections.map(({ group, entries }) => (
            <optgroup key={group} label={SECTION_HEADINGS[group].title}>
              {entries.map(({ model: entry, price }) => (
                <option key={entry.id} value={entry.id}>
                  {formatOptionLabel(
                    entry.name,
                    price,
                    entry.id === defaultModel,
                  )}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <div class="play-model-meta">
          <span class="model-id">{model}</span>
          <PriceText price={selectedPrice} />
        </div>
      </div>

      <label class="field-label" for="play-pick">
        使う{noun}
      </label>
      <div class="field-line play-pick">
        <select
          id="play-pick"
          class="input"
          value={picked}
          disabled={run !== undefined}
          onChange={(event) => pick(event.currentTarget.value)}
        >
          <option value={FREE}>自由入力</option>
          <optgroup label="固定サンプル">
            <option value={SAMPLE}>{shorten(SAMPLES[kind])}</option>
          </optgroup>
          {history[kind].length > 0 && (
            <optgroup label="履歴（新しい順）">
              {history[kind].map((item, index) => (
                <option key={item} value={`${index}`}>
                  {shorten(item)}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        <button
          class="button"
          type="button"
          onClick={() => {
            setHistory(loadHistory(history))
            setManaging(true)
          }}
        >
          <Icon name="history" />
          履歴を管理
        </button>
      </div>

      <div class="play-label">
        <label class="field-label" for="play-text">
          {noun}
        </label>
        {maxLength && (
          <span class="caption">
            {text.length.toLocaleString()} / {maxLength.toLocaleString()} 文字
          </span>
        )}
      </div>
      {/* 使い回すと、上限の無い種類に戻したとき Preact が maxlength を 0 にして入力できなくなる */}
      <textarea
        key={kind}
        id="play-text"
        ref={textarea}
        class="input textarea"
        rows={3}
        value={text}
        maxLength={maxLength}
        disabled={run !== undefined}
        onInput={(event) => setText(event.currentTarget.value)}
      />

      {kind === "image" && (
        <div class="play-options">
          <div>
            <label class="field-label" for="play-aspect-ratio">
              縦横比
            </label>
            <select
              id="play-aspect-ratio"
              class="input"
              value={aspectRatio ?? ""}
              disabled={run !== undefined}
              onChange={(event) =>
                setAspectRatio(event.currentTarget.value || undefined)
              }
            >
              <option value="">指定しない</option>
              {ASPECT_RATIOS.map((ratio) => (
                <option key={ratio} value={ratio}>
                  {ratio}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label class="field-label" for="play-quality">
              品質
            </label>
            <select
              id="play-quality"
              class="input"
              value={quality ?? ""}
              disabled={run !== undefined}
              onChange={({ currentTarget }) =>
                setQuality(
                  IMAGE_QUALITIES.find((item) => item === currentTarget.value),
                )
              }
            >
              <option value="">指定しない</option>
              {IMAGE_QUALITIES.map((item) => (
                <option key={item} value={item}>
                  {QUALITY_LABELS[item]}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
      {kind === "speech" && (
        <div class="play-options">
          <div>
            <label class="field-label" for="play-voice">
              話者
            </label>
            <VoiceInput
              id="play-voice"
              voices={voices}
              voice={voice}
              emptyLabel={
                isDefault && settings.speech.voice
                  ? `既定（${settings.speech.voice}）`
                  : "指定しない"
              }
              disabled={run !== undefined}
              onChange={setVoice}
            />
          </div>
        </div>
      )}

      <div class="play-foot">
        <div class="play-status">
          {run && <Elapsed label={KIND_LABELS[run.kind]} />}
          <p class="caption">
            {run
              ? "最長 180 秒。中断しても料金が発生している場合があります。"
              : "生成するたびに OpenRouter の料金がかかります。自由入力は履歴に残ります。"}
          </p>
        </div>
        {/* 1 つのボタンに入れ替えると、連打や完了直後の [中断] が次の生成になり、意図せず課金される */}
        <button
          class="button"
          type="button"
          disabled={!run}
          onClick={() => run?.controller.abort()}
        >
          <Icon name="stop" />
          中断
        </button>
        <button
          class="button run"
          type="button"
          disabled={run !== undefined || prompt === ""}
          onClick={start}
        >
          <Icon name="play" />
          生成
        </button>
      </div>

      {run && (
        <div class="play-result" aria-hidden="true">
          <span
            class={`skeleton ${run.kind === "image" ? "image" : "audio"}`}
            style={{ "--ratio": aspectRatio?.replace(":", " / ") ?? 1 }}
          />
        </div>
      )}
      {outcome && <OutcomeView outcome={outcome} />}
      {managing && (
        <HistoryDialog
          history={history}
          onRemove={(kind, prompt) =>
            updateHistory((current) => removePrompt(current, kind, prompt))
          }
          onClear={(kind) =>
            updateHistory((current) => clearPrompts(current, kind))
          }
          onClose={() => setManaging(false)}
        />
      )}
    </section>
  )
}

function buildModelSections(
  models: CatalogModel[],
  defaultModel: string,
  selectedModel: string,
) {
  const visible = models.filter(
    ({ hidden, id }) => !hidden || id === defaultModel || id === selectedModel,
  )
  const known = new Set(visible.map(({ id }) => id))
  const missing = [defaultModel, selectedModel]
    .filter((id, index, all) => !known.has(id) && all.indexOf(id) === index)
    .map((id): CatalogModel => ({
      id,
      name: id,
      voices: [],
      prices: [],
      hidden: false,
    }))
  // buildSections が hidden の既定モデルを落とさないよう、抽出後に hidden を外す
  const candidates = [...missing, ...visible].map((item) => ({
    ...item,
    hidden: false,
  }))
  return buildSections(candidates, {
    sort: "cost",
    query: "",
    selected: selectedModel,
  })
}

function formatOptionLabel(
  name: string,
  price: PriceSummary | undefined,
  isDefault: boolean,
) {
  const cost = price
    ? `${formatAmount(price.minUsd, price.unit)}${price.maxUsd > price.minUsd ? `〜${formatAmount(price.maxUsd, price.unit)}` : ""}${unitSuffix(price.unit)}${price.side === "input" && price.unit === "token" ? "（入力のみ）" : ""}`
    : "価格不明"
  return `${cost} ・ ${name}${isDefault ? "（既定）" : ""}`
}

function shorten(text: string) {
  const line = text.replace(/\s+/g, " ")
  return line.length > 40 ? `${line.slice(0, 40)}…` : line
}

function Elapsed({ label }: { label: string }) {
  const [seconds, setSeconds] = useState(0)

  useEffect(() => {
    const startedAt = performance.now()
    const timer = setInterval(
      () => setSeconds(Math.floor((performance.now() - startedAt) / 1000)),
      250,
    )
    return () => clearInterval(timer)
  }, [])

  return (
    <p class="play-running">
      <span role="status">{label}を生成中…</span> {seconds} 秒
    </p>
  )
}

function OutcomeView({ outcome }: { outcome: Outcome }) {
  if ("aborted" in outcome) {
    return (
      <div class="play-result">
        <Notice
          tone="warn"
          text="中断しました。料金が発生している場合があります。"
        />
      </div>
    )
  }

  const { ok, text, media } = outcome
  return (
    <div class="play-result">
      {media?.type === "image" && <img src={media.src} alt="生成した画像" />}
      {media?.type === "audio" && <audio controls src={media.src} />}
      {ok ? (
        <p class="caption" role="status">
          {text}
        </p>
      ) : (
        <Notice tone="error" text={text} />
      )}
    </div>
  )
}

type HistoryDialogProps = {
  history: History
  onRemove: (kind: Kind, prompt: string) => void
  onClear: (kind: Kind) => void
  onClose: () => void
}

function HistoryDialog({
  history,
  onRemove,
  onClear,
  onClose,
}: HistoryDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const [confirming, setConfirming] = useState<Kind>()

  useEffect(() => dialog.current?.showModal(), [])

  // 押したボタンが消えると、フォーカスがダイアログの先頭を外れて迷子になる
  const settle = () => {
    setConfirming(undefined)
    closeButton.current?.focus()
  }

  return (
    <dialog
      ref={dialog}
      class="dialog"
      aria-labelledby="history-title"
      onClose={onClose}
    >
      <div class="dialog-head">
        <h2 id="history-title">プロンプトの履歴</h2>
        <button
          ref={closeButton}
          class="button"
          type="button"
          onClick={() => dialog.current?.close()}
        >
          <Icon name="close" />
          閉じる
        </button>
      </div>
      {KINDS.map((kind) => (
        <section key={kind}>
          <div class="section-head">
            <h3>{KIND_LABELS[kind]}</h3>
            {history[kind].length > 0 &&
              (confirming === kind ? (
                <span class="confirm">
                  <button class="button" type="button" onClick={settle}>
                    やめる
                  </button>
                  <button
                    class="button danger"
                    type="button"
                    onClick={() => {
                      onClear(kind)
                      settle()
                    }}
                  >
                    {history[kind].length} 件を消す
                  </button>
                </span>
              ) : (
                <button
                  class="button danger"
                  type="button"
                  aria-label={`${KIND_LABELS[kind]}の履歴をすべて消す`}
                  onClick={() => setConfirming(kind)}
                >
                  すべて消す
                </button>
              ))}
          </div>
          <div class="history">
            {history[kind].map((prompt) => (
              <div key={prompt} class="history-row">
                <span>{prompt}</span>
                <button
                  class="icon-button"
                  type="button"
                  aria-label={`「${shorten(prompt)}」を消す`}
                  onClick={() => {
                    onRemove(kind, prompt)
                    settle()
                  }}
                >
                  <Icon name="trash" />
                </button>
              </div>
            ))}
            {history[kind].length === 0 && (
              <p class="empty">履歴はありません。</p>
            )}
          </div>
        </section>
      ))}
    </dialog>
  )
}
