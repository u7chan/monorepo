import { MAX_UPLOAD_FILES } from "../utils/uploadLimits"

/**
 * Why not attach the handlers in this file from the components they serve:
 * htmx swaps the list without re-rendering PageShell, so the document-level
 * listeners are installed once per page instead of once per swapped fragment.
 *
 * `window.fileServer` is the one global: inline `hx-on:*` handlers can only
 * reach functions through it.
 */
export const notificationScript = `
(() => {
  let hideTimer = null;

  const notify = (message, { tone = "info", sticky = false } = {}) => {
    const node = document.getElementById("notification");
    if (!node) {
      return;
    }
    clearTimeout(hideTimer);
    node.dataset.tone = tone;
    node.textContent = message;
    if (!sticky) {
      hideTimer = setTimeout(() => {
        node.textContent = "";
      }, tone === "error" ? 8000 : 3000);
    }
  };

  const readErrorMessage = (xhr) => {
    try {
      const message = JSON.parse(xhr.responseText)?.error?.message;
      return typeof message === "string" ? message : null;
    } catch {
      return null;
    }
  };

  window.fileServer = { ...window.fileServer, notify, readErrorMessage };

  const isUploadForm = (event) => event.detail?.elt?.id === "drop-upload-form";
  const getUploadInput = () => document.getElementById("drop-upload-input");

  document.addEventListener("htmx:beforeRequest", (event) => {
    if (!isUploadForm(event)) {
      return;
    }
    const input = getUploadInput();
    if (input && input.files.length > ${MAX_UPLOAD_FILES}) {
      event.preventDefault();
      input.value = "";
      notify("You can upload up to ${MAX_UPLOAD_FILES} files at once.", { tone: "error" });
      return;
    }
    notify("Uploading…", { sticky: true });
    // Why not htmx:xhr:progress: it also fires for the response body, which
    // would make the percentage drop after the upload has finished.
    event.detail.xhr.upload.addEventListener("progress", ({ lengthComputable, loaded, total }) => {
      if (lengthComputable) {
        notify("Uploading… " + Math.floor((loaded / total) * 100) + "%", { sticky: true });
      }
    });
  });

  document.addEventListener("htmx:afterRequest", (event) => {
    const input = getUploadInput();
    if (isUploadForm(event) && input) {
      input.value = "";
    }
  });

  document.addEventListener("file-server:uploaded", (event) => {
    const { uploaded, failed } = event.detail;
    const files = (count) => count + (count === 1 ? " file" : " files");
    if (failed > 0) {
      notify("Uploaded " + files(uploaded) + ", " + files(failed) + " failed.", { tone: "error" });
      return;
    }
    notify("Uploaded " + files(uploaded) + ".");
  });

  document.addEventListener("htmx:sendError", () => {
    notify("Could not reach the server.", { tone: "error" });
  });
})();
`

export const modalScript = `
(() => {
  let opener = null;
  // On Back / Forward the browser changes the entry and the URL first, and htmx
  // fetches the page afterwards. These two tell whether the screen has caught up.
  let visibleEntryIndex = null;
  let restoreRequest = null;

  const getViewer = () => document.getElementById("file-viewer-container");
  const getPicker = () => document.getElementById("move-picker-container");
  const getDialog = () =>
    getPicker()?.querySelector("[role=dialog]") ??
    getViewer()?.querySelector("[role=dialog]") ??
    null;

  // Not in every browser: null means the position is unknown.
  const getEntryIndex = () => window.navigation?.currentEntry?.index ?? null;

  const syncPageBehindModal = () => {
    const dialog = getDialog();
    const shell = document.getElementById("app-shell");
    if (shell) {
      shell.inert = Boolean(dialog);
    }
    if (dialog && !dialog.contains(document.activeElement)) {
      dialog.focus();
    }
  };

  const releaseModal = () => {
    syncPageBehindModal();
    if (opener?.isConnected) {
      opener.focus();
    }
    opener = null;
  };

  const normalizeNewlines = (text) => text.replace(/\\r\\n?/g, "\\n");

  const hasUnsavedEdit = () => {
    const editor = getViewer()?.querySelector("textarea[name=content]");
    return Boolean(
      editor &&
        normalizeNewlines(editor.value) !== normalizeNewlines(editor.defaultValue),
    );
  };

  const canDiscardEdit = () => !hasUnsavedEdit() || confirm("Discard unsaved changes?");

  const stopRestore = () => {
    restoreRequest?.abort();
    restoreRequest = null;
  };

  const markEntryAsVisible = () => {
    stopRestore();
    visibleEntryIndex = getEntryIndex();
  };

  // The current entry takes over the page on screen, whatever it stood for before.
  const keepVisiblePage = () => {
    markEntryAsVisible();
    const viewer = getViewer()?.querySelector("[data-viewer-href]");
    const list = document.getElementById("file-list-container");
    const href = viewer?.dataset.viewerHref ?? list?.dataset.browseHref ?? "/";
    history.replaceState({ htmx: true }, "", href);
  };

  const returnToVisiblePage = () => {
    stopRestore();
    const steps = visibleEntryIndex - getEntryIndex();
    // Why not guess a step when the position is unknown: go() past the end does
    // nothing and go(0) reloads the page, which would lose the edit.
    if (steps === 0) {
      keepVisiblePage();
      return;
    }
    history.go(steps);
  };

  const closeViewer = () => {
    const viewer = getViewer();
    if (!viewer || !canDiscardEdit()) {
      return;
    }
    viewer.innerHTML = "";
    keepVisiblePage();
    releaseModal();
  };

  const closePicker = () => {
    const picker = getPicker();
    if (picker) {
      picker.innerHTML = "";
    }
    releaseModal();
  };

  window.fileServer = { ...window.fileServer, closeViewer, closePicker };

  document.addEventListener("htmx:beforeRequest", (event) => {
    const targetId = event.detail?.target?.id;
    // Saving posts the edit; any GET into the viewer replaces it.
    const replacesViewer =
      targetId === "file-viewer-container" && event.detail.requestConfig.verb === "get";
    if (replacesViewer && !canDiscardEdit()) {
      event.preventDefault();
      return;
    }
    const opensModal =
      targetId === "file-viewer-container" || targetId === "move-picker-container";
    if (opensModal && !getDialog()) {
      opener = event.detail.elt;
    }
  });

  document.addEventListener("htmx:afterSettle", syncPageBehindModal);

  const openViewerFromUrl = async () => {
    const path = new URLSearchParams(location.search).get("open");
    const link = [...document.querySelectorAll("[data-file-row] a[hx-get^='/file?']")].find(
      (candidate) => new URL(candidate.href).searchParams.get("open") === path,
    );
    if (!path || !link) {
      return;
    }
    await htmx.ajax("GET", link.getAttribute("hx-get"), {
      target: "#file-viewer-container",
      swap: "outerHTML",
    });
    opener = link;
  };

  document.addEventListener("DOMContentLoaded", () => {
    markEntryAsVisible();
    openViewerFromUrl();
  });

  document.addEventListener("htmx:pushedIntoHistory", markEntryAsVisible);

  document.addEventListener("htmx:historyCacheMiss", (event) => {
    stopRestore();
    const isBackOnVisiblePage =
      visibleEntryIndex !== null && visibleEntryIndex === getEntryIndex();
    if (isBackOnVisiblePage) {
      event.preventDefault();
      return;
    }
    if (!canDiscardEdit()) {
      event.preventDefault();
      returnToVisiblePage();
      return;
    }

    restoreRequest = event.detail.xhr;
    restoreRequest.addEventListener("error", () => {
      keepVisiblePage();
      window.fileServer.notify("Could not reach the server.", { tone: "error" });
    });
  });

  // The editor stays usable while the restore loads, so an edit can begin after
  // the check above.
  document.addEventListener("input", () => {
    if (restoreRequest && hasUnsavedEdit()) {
      returnToVisiblePage();
    }
  });

  document.addEventListener("htmx:historyRestore", () => {
    restoreRequest = null;
    markEntryAsVisible();
    openViewerFromUrl();
  });

  document.addEventListener("htmx:historyCacheMissLoadError", (event) => {
    const { xhr } = event.detail;
    const loginUrl = xhr.getResponseHeader("HX-Redirect");
    const message =
      window.fileServer.readErrorMessage(xhr) ?? "Something went wrong (" + xhr.status + ").";
    restoreRequest = null;
    keepVisiblePage();
    if (loginUrl) {
      location.assign(loginUrl);
      return;
    }
    window.fileServer.notify(message, { tone: "error" });
  });

  window.addEventListener("beforeunload", (event) => {
    if (hasUnsavedEdit()) {
      event.preventDefault();
    }
  });

  document.addEventListener("keydown", (event) => {
    // Why check isComposing: Escape also cancels an IME conversion, and that
    // keystroke must not close the editor around it.
    if (event.key !== "Escape" || event.isComposing) {
      return;
    }
    if (getPicker()?.firstElementChild) {
      closePicker();
      return;
    }
    if (getViewer()?.firstElementChild) {
      closeViewer();
      return;
    }
    event.target
      .closest?.("[data-rename-form]")
      ?.querySelector("[data-rename-cancel]")
      ?.click();
  });
})();
`

export const inlineFormErrorScript = `
(() => {
  const formEndpoints = new Set(["/api/file", "/api/mkdir", "/api/rename", "/api/move"]);

  const getForm = (detail) => {
    const source = detail?.elt instanceof Element ? detail.elt : null;
    if (!source) {
      return null;
    }
    return source.closest("form");
  };

  const getErrorNode = (form) => form?.querySelector("[data-form-error]") ?? null;

  const clearFormError = (form) => {
    const errorNode = getErrorNode(form);
    if (!errorNode) {
      return;
    }
    errorNode.textContent = "";
    errorNode.classList.add("hidden");
  };

  const showFormError = (form, message) => {
    const errorNode = getErrorNode(form);
    if (!errorNode) {
      return;
    }
    errorNode.textContent = message;
    errorNode.classList.remove("hidden");
  };

  document.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const form = target.closest("form[data-inline-error-form]");
    if (form) {
      clearFormError(form);
    }
  });

  document.addEventListener("htmx:beforeRequest", (event) => {
    const form = getForm(event.detail);
    if (form?.matches("[data-inline-error-form]")) {
      clearFormError(form);
    }
  });

  document.addEventListener("htmx:afterRequest", (event) => {
    const form = getForm(event.detail);
    if (!form?.matches("[data-move-form]")) {
      return;
    }
    if (!event.detail?.successful) {
      return;
    }
    window.fileServer.closePicker();
  });

  const isInlineErrorForm = (form) =>
    Boolean(form?.matches("[data-inline-error-form]")) &&
    formEndpoints.has(form.getAttribute("hx-post") || form.getAttribute("action") || "");

  document.addEventListener("htmx:responseError", (event) => {
    const xhr = event.detail?.xhr;
    if (!xhr) {
      return;
    }

    const form = getForm(event.detail);
    const message = window.fileServer.readErrorMessage(xhr);
    if (message && xhr.status === 400 && isInlineErrorForm(form)) {
      showFormError(form, message);
      return;
    }

    window.fileServer.notify(message ?? "Something went wrong (" + xhr.status + ").", { tone: "error" });
  });
})();
`
