import { Button } from '../ui/button'
import { PlayIcon } from '../ui/play-icon'
import { address, check, checking, savingFlow } from './editor-store'

export function CheckButton({ look }: { look?: 'outline' }) {
  return (
    <Button
      look={look}
      disabled={checking.value || savingFlow.value || !address.value.trim()}
      onClick={() => void check()}
    >
      <PlayIcon />
      最初から確かめる
    </Button>
  )
}
