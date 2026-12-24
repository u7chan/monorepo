import { homedir } from 'node:os'
import { join } from 'node:path'

const { env } = process

export const flowsDir = env.BROWSER_FLOW_FLOWS_DIR || join(homedir(), '.config/browser-flow/flows')
export const dataDir = env.BROWSER_FLOW_DATA_DIR || join(homedir(), '.local/state/browser-flow')
// dataDir の中に置かない: 結果のフォルダーだけが渡ったときに、シークレットまで復号できてしまう
export const keysDir = env.BROWSER_FLOW_KEYS_DIR || join(homedir(), '.config/browser-flow/keys')
