import { useEffect, useId, useRef, type ComponentProps, type ReactNode } from "react"
import { X } from "lucide-react"

export function Icon({ label, children, className = "", ...rest }: ComponentProps<"button"> & { label: string }) {
  return <button type="button" className={"icon " + className} aria-label={label} title={label} {...rest}>{children}</button>
}

function outsideDialog(dialog: HTMLDialogElement, x: number, y: number) {
  const box = dialog.getBoundingClientRect()
  return x < box.left || x > box.right || y < box.top || y > box.bottom
}

export function Modal({ title, children, close, wide = false, busy = false, dismissible = true }: {
  title: string; children: ReactNode; close: () => void; wide?: boolean; busy?: boolean; dismissible?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const backdropDownRef = useRef(false)
  const titleId = useId()
  const canClose = !busy && dismissible
  useEffect(() => {
    const dialog = ref.current!
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialog.showModal()
    const auto = dialog.querySelector<HTMLElement>("[autofocus]:not(:disabled)")
    if (auto) auto.focus()
    else dialog.focus({ preventScroll: true })
    return () => {
      dialog.close()
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])
  return <dialog ref={ref} tabIndex={-1} aria-labelledby={titleId} className={wide ? "wide" : undefined} onCancel={e => {
        // A nested file input also emits "cancel" when the native picker closes.
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        if (canClose) close()
      }}
      onPointerDown={e => {
        backdropDownRef.current = e.target === ref.current && outsideDialog(ref.current, e.clientX, e.clientY)
      }}
      onClick={e => {
        const startedOutside = backdropDownRef.current
        backdropDownRef.current = false
        if (canClose && startedOutside && e.target === ref.current && outsideDialog(ref.current, e.clientX, e.clientY)) close()
      }}>
    <div className="dialog-head"><h2 id={titleId}>{title}</h2><Icon label="关闭" disabled={!canClose} onClick={() => { if (canClose) close() }}><X /></Icon></div>
    <div className="dialog-body">{children}</div>
  </dialog>
}

export function Buttons({ close, children }: { close: () => void; children: ReactNode }) {
  return <div className="buttons"><button type="button" className="quiet" onClick={close}>取消</button>{children}</div>
}

export function AssistantMark() {
  return <svg className="assist-mark" viewBox="0 0 28 28" fill="none" aria-hidden>
    <path d="M13 3C12 10 10 13 3 14C10 15 12 18 13 25C14 18 16 15 23 14C16 13 14 10 13 3Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round"/>
    <path d="M22 1L23.4 4.6L27 6L23.4 7.4L22 11L20.6 7.4L17 6L20.6 4.6Z" fill="currentColor"/>
  </svg>
}
