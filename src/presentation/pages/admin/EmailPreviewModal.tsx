import { useEffect, useMemo, useRef, useState } from 'react'
import { Monitor, Smartphone, X } from 'lucide-react'
import { renderEmailPreview } from '../../../infrastructure/email/emailTemplates'
import type { EmailPreviewKind } from '../../../infrastructure/email/emailTemplates'

// Images in an email must come from this project's Storage; the same rule is
// applied here so the preview drops exactly the images a real send would.
const STORAGE_URL = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() ?? ''

const WIDTHS = { desktop: 660, phone: 375 } as const

const FOCUSABLE = 'button:not([disabled]), [href], iframe, input, select, textarea, [tabindex]:not([tabindex="-1"])'
type Width = keyof typeof WIDTHS

interface EmailPreviewModalProps {
  kind: EmailPreviewKind
  /** Heading for the window, e.g. "Reminder email". */
  title: string
  /** The Emails tab's current draft, unsaved edits included. */
  draft: Record<string, string>
  onClose: () => void
}

export function EmailPreviewModal({ kind, title, draft, onClose }: EmailPreviewModalProps) {
  const [width, setWidth] = useState<Width>('desktop')
  const { subject, html } = useMemo(() => renderEmailPreview(kind, draft, STORAGE_URL), [kind, draft])

  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      // Focus starts on the panel, which is outside the tab order, so Tab from
      // there would otherwise leave the dialog in either direction.
      if (e.key === 'Tab' && document.activeElement === panelRef.current) {
        e.preventDefault()
        focusEdge(e.shiftKey ? 'last' : 'first')
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  // Move focus into the dialog on open and give it back to whatever opened it
  // (the Preview button) on close.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    panelRef.current?.focus()
    return () => { opener?.focus() }
  }, [])

  // Keep Tab inside the dialog. Sentinels at each end catch focus leaving it,
  // including Tab out of the email iframe, whose key events the page never sees.
  function focusEdge(edge: 'first' | 'last') {
    const focusable = Array.from(panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
      .filter(el => el.dataset.focusSentinel === undefined)
    const target = edge === 'first' ? focusable[0] : focusable[focusable.length - 1]
    ;(target ?? panelRef.current)?.focus()
  }

  const toggleClass = (active: boolean) =>
    `flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
      active ? 'bg-[var(--color-primary)] text-white' : 'text-stone-600 hover:bg-stone-100'
    }`

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="email-preview-title">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} aria-hidden="true" />
      <div ref={panelRef} tabIndex={-1} className="relative z-10 flex w-full max-w-3xl max-h-[calc(100dvh-2rem)] flex-col rounded-lg bg-white shadow-2xl outline-none">
        <span tabIndex={0} data-focus-sentinel="" onFocus={() => focusEdge('last')} />
        <div className="flex items-start justify-between gap-3 border-b border-stone-200 px-5 py-4">
          <div className="min-w-0">
            <h2 id="email-preview-title" className="text-sm font-semibold text-stone-800">Preview — {title}</h2>
            <p className="mt-1 text-xs text-stone-500 break-words">
              <span className="font-semibold text-stone-600">Subject:</span> {subject}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <div className="flex rounded-md border border-stone-200 p-0.5">
              <button type="button" onClick={() => setWidth('desktop')} className={toggleClass(width === 'desktop')} aria-pressed={width === 'desktop'}>
                <Monitor size={13} /> Desktop
              </button>
              <button type="button" onClick={() => setWidth('phone')} className={toggleClass(width === 'phone')} aria-pressed={width === 'phone'}>
                <Smartphone size={13} /> Phone
              </button>
            </div>
            <button type="button" onClick={onClose} className="p-1.5 text-stone-400 hover:text-stone-700" aria-label="Close preview">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto bg-stone-100 px-4 py-4">
          {/* Empty sandbox: the email's HTML can neither run scripts nor reach this page. */}
          <iframe
            title="Email preview"
            sandbox=""
            srcDoc={html}
            className="mx-auto block rounded border border-stone-200 bg-white"
            style={{ width: WIDTHS[width], maxWidth: '100%', height: '70vh' }}
          />
        </div>

        <p className="border-t border-stone-200 px-5 py-2.5 text-[11px] text-stone-400">
          Sample recipient and prayer requests. Wording and images are your current edits, including unsaved changes.
        </p>
        <span tabIndex={0} data-focus-sentinel="" onFocus={() => focusEdge('first')} />
      </div>
    </div>
  )
}
