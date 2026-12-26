import { render } from "hono/jsx/dom"
import { listenKeys } from "./keys"
import { App } from "./ui/App"
import { listenFileDrop, loadSongs } from "./ui/Library"
import { listenUnload } from "./unsaved"
import "./styles.css"

listenKeys()
listenFileDrop()
listenUnload()
void loadSongs()
render(<App />, document.getElementById("app")!)
