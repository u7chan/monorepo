import { dataDir } from '../paths'
import { clearPin } from './credentials'

clearPin(dataDir)
console.log('PINを消しました。画面を開いて新しいPINを登録してください')
