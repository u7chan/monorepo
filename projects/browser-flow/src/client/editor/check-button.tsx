import { Button } from '../ui/button'
import { PlayIcon } from '../ui/icons'
import { address, savingFlow } from './steps-store'
import { cancelCheck, check, checking } from './check-store'

export function CheckButton({ look, fresh = false }: { look?: 'outline'; fresh?: boolean }) {
  return (
    <Button
      look={look}
      disabled={checking.value || savingFlow.value || !address.value.trim()}
      onClick={() => void check({ fresh })}
    >
      <PlayIcon />
      {fresh ? 'ログインからやり直す' : '最初から確かめる'}
    </Button>
  )
}

export function CancelButton() {
  return (
    <Button look="outline" onClick={cancelCheck}>
      中止
    </Button>
  )
}
