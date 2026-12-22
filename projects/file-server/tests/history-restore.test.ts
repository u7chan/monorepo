import { describe, expect, it } from "bun:test"
import { openEditor } from "./helpers/historySimulator"

const EDITOR_URL = "/?path=public&open=public%2Fnote.txt"
const LIST_URL = "/?path=public"

describe("Back and Forward around an open editor", () => {
  it("should keep the edit, URL and position when discarding is refused", async () => {
    const browser = openEditor({ hasNavigationApi: true })
    await browser.type("draft")
    await browser.go(-2, "keep")

    expect(browser.requests).toHaveLength(0)
    expect(browser.state()).toEqual({
      screen: EDITOR_URL,
      url: EDITOR_URL,
      index: 2,
      draft: "draft",
      confirms: 1,
      reloads: 0,
    })
  })

  it("should show the previous page once discarding is accepted", async () => {
    const browser = openEditor({ hasNavigationApi: true })
    await browser.type("draft")
    await browser.go(-1, "discard")
    browser.respond()

    expect(browser.state()).toMatchObject({
      screen: LIST_URL,
      url: LIST_URL,
      index: 1,
    })
  })

  it("should leave an unchanged editor without asking", async () => {
    const browser = openEditor({ hasNavigationApi: true })
    await browser.go(-1)
    browser.respond()

    expect(browser.state()).toMatchObject({ screen: LIST_URL, confirms: 0 })
  })

  it("should keep an edit that begins while the previous page is loading", async () => {
    const browser = openEditor({ hasNavigationApi: true })
    await browser.go(-1)
    await browser.type("late draft")
    browser.respond()

    expect(browser.state()).toMatchObject({
      screen: EDITOR_URL,
      url: EDITOR_URL,
      index: 2,
      draft: "late draft",
    })
  })

  it("should not reload when Forward is refused after a failed Back", async () => {
    const browser = openEditor({ hasNavigationApi: true })
    await browser.type("draft")
    await browser.go(-1, "discard")
    browser.disconnect()
    expect(browser.state()).toMatchObject({ url: EDITOR_URL, index: 1 })

    await browser.go(1, "keep")
    expect(browser.state()).toMatchObject({
      url: EDITOR_URL,
      index: 1,
      draft: "draft",
      reloads: 0,
    })
  })

  it("should return the URL to the visible page when the directory is gone", async () => {
    const browser = openEditor({ hasNavigationApi: true })
    await browser.go(-1)
    browser.reject(400)

    expect(browser.state()).toMatchObject({
      screen: EDITOR_URL,
      url: EDITOR_URL,
    })
  })

  it("should show only the last page when Back is pressed twice quickly", async () => {
    const browser = openEditor({ hasNavigationApi: true })
    await browser.go(-1)
    await browser.go(-1)
    const [first, second] = browser.requests
    browser.respond(first)
    expect(browser.state().screen).toBe(EDITOR_URL)
    browser.respond(second)

    expect(browser.state()).toMatchObject({ screen: "/", url: "/", index: 0 })
  })

  it("should stay consistent when the history position is unknown", async () => {
    const browser = openEditor({ hasNavigationApi: false })
    await browser.type("draft")
    await browser.go(-1, "keep")
    expect(browser.state()).toMatchObject({
      url: EDITOR_URL,
      draft: "draft",
      reloads: 0,
    })

    await browser.go(-1, "discard")
    browser.respond()
    expect(browser.state()).toMatchObject({ screen: "/", url: "/" })
  })
})
