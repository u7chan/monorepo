import { render } from "hono/jsx/dom"
import { App } from "./ui/App"
import { listenKeys } from "./keys"
import { loadSongs } from "./ui/Library"
import "./styles.css"

listenKeys()
void loadSongs()
render(<App />, document.getElementById("app")!)
