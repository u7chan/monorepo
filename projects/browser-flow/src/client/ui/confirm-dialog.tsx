import type { Child } from 'hono/jsx'
import { useEffect, useRef } from 'hono/jsx/dom'
import { Button } from './button'
import './confirm-dialog.css'

type ConfirmDialogProps = {
  isOpen: boolean
  message: string
  onClose: () => void
  children: Child
}

export function ConfirmDialog({ isOpen, message, onClose, children }: ConfirmDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (isOpen) dialog.current?.showModal()
    else dialog.current?.close()
  }, [isOpen])
  return (
    <dialog ref={dialog} class="confirm-dialog" onClose={onClose}>
      <p>{message}</p>
      <div>
        <Button look="quiet" onClick={() => dialog.current?.close()}>
          やめる
        </Button>
        {children}
      </div>
    </dialog>
  )
}
