import { useEffect, useRef, type ComponentProps, type ReactNode } from "react"
import { X } from "lucide-react"

export function Icon({ label, children, className = "", ...rest }: ComponentProps<"button"> & { label: string }) {
  return <button type="button" className={"icon " + className} aria-label={label} title={label} {...rest}>{children}</button>
}

export function Modal({ title, children, close, wide = false }: {
  title: string; children: ReactNode; close: () => void; wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} aria-label={title} className={wide ? "wide" : undefined} onCancel={e => {
        // A nested file input also emits "cancel" when the native picker closes.
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        close()
      }}
      onClick={e => { if (e.target === ref.current) {
        const box = ref.current!.getBoundingClientRect()
        if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) close()
      } }}>
    <div className="dialog-head"><h2>{title}</h2><Icon label="关闭" onClick={close}><X /></Icon></div>
    {children}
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
