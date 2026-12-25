import { render } from "hono/jsx/dom"
import { listenKeys } from "./keys"
import { App } from "./ui/App"
import { listenFileDrop, loadSongs } from "./ui/Library"
import "./styles.css"

listenKeys()
listenFileDrop()
void loadSongs()
render(<App />, document.getElementById("app")!)
