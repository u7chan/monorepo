import { modalScript } from "../../src/components/pageShellScripts"

const EDITOR_URL = "/?path=public&open=public%2Fnote.txt"

interface PendingRequest extends EventTarget {
  aborted: boolean
  abort(): void
  getResponseHeader(name: string): string | null
  responseText: string
  status: number
}

function createRequest(): PendingRequest {
  return Object.assign(new EventTarget(), {
    aborted: false,
    abort(this: { aborted: boolean }) {
      this.aborted = true
    },
    getResponseHeader: () => null,
    responseText: "",
    status: 0,
  })
}

/**
 * Runs the real `modalScript` against a session history of "/" -> "/?path=public"
 * -> the editor, with the events htmx emits while it restores an entry.
 */
export function openEditor(options: { hasNavigationApi: boolean }) {
  const entries = ["/", "/?path=public", EDITOR_URL]
  const editor = { value: "saved", defaultValue: "saved" }
  const requests: PendingRequest[] = []
  const answers: boolean[] = []
  let index = entries.length - 1
  let screen = EDITOR_URL
  let reloads = 0
  let confirms = 0

  const isEditorOpen = () => screen === EDITOR_URL
  const viewer = {
    set innerHTML(_: string) {
      screen = "/?path=public"
    },
    querySelector(selector: string) {
      if (!isEditorOpen()) return null
      if (selector === "textarea[name=content]") return editor
      if (selector === "[data-viewer-href]") {
        return { dataset: { viewerHref: EDITOR_URL } }
      }
      return null
    },
  }
  const list = {
    get dataset() {
      return { browseHref: isEditorOpen() ? "/?path=public" : screen }
    },
  }

  const document = Object.assign(new EventTarget(), {
    activeElement: null,
    getElementById: (id: string) =>
      ({ "file-viewer-container": viewer, "file-list-container": list })[id] ??
      null,
    querySelectorAll: () => [],
  })
  const window = Object.assign(new EventTarget(), {
    fileServer: { notify: () => {}, readErrorMessage: () => null },
    navigation: options.hasNavigationApi
      ? {
          get currentEntry() {
            return { index }
          },
        }
      : undefined,
  })

  const emit = (name: string, detail: unknown = {}) =>
    document.dispatchEvent(new CustomEvent(name, { cancelable: true, detail }))

  const traverse = (steps: number) => {
    if (steps === 0) {
      reloads += 1
      return
    }
    if (!entries[index + steps]) return
    index += steps
    const xhr = createRequest()
    if (emit("htmx:historyCacheMiss", { xhr })) requests.push(xhr)
  }

  const history = {
    go: (steps: number) => queueMicrotask(() => traverse(steps)),
    replaceState: (_state: unknown, _title: string, url: string) => {
      entries[index] = url
    },
  }
  const confirm = () => {
    confirms += 1
    return answers.shift() ?? false
  }

  new Function(
    "window",
    "document",
    "history",
    "location",
    "confirm",
    modalScript,
  )(window, document, history, { search: "" }, confirm)
  emit("DOMContentLoaded")

  return {
    requests,
    async go(steps: number, answer?: "discard" | "keep") {
      if (answer) answers.push(answer === "discard")
      history.go(steps)
      await Bun.sleep(0)
    },
    async type(text: string) {
      editor.value = text
      emit("input")
      await Bun.sleep(0)
    },
    respond(request = requests.at(-1)) {
      if (!request || request.aborted) return
      screen = entries[index] ?? ""
      emit("htmx:historyRestore")
    },
    disconnect() {
      requests.at(-1)?.dispatchEvent(new Event("error"))
    },
    reject(status: number) {
      const xhr = Object.assign(createRequest(), { status })
      emit("htmx:historyCacheMissLoadError", { xhr })
    },
    state: () => ({
      screen,
      url: entries[index],
      index,
      draft: isEditorOpen() ? editor.value : null,
      confirms,
      reloads,
    }),
  }
}
