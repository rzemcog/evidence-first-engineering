import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Collapsible } from '@base-ui/react/collapsible'
import { Check, ChevronDown, Code2, Copy } from 'lucide-react'
import { usePreferences } from '../preferences'

export type TechnicalInspectorExtraField = {
  label: string
  value: string
  copyable?: boolean
}

export type TechnicalInspectorProps = {
  entityId?: string | null
  digest?: string | null
  rev?: number | null
  baseRev?: number | null
  headRev?: number | null
  approvedRev?: number | null
  normativeStatus?: string | null
  normativeForce?: string | null
  provenance?: unknown
  content?: unknown
  links?: unknown
  title?: string
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string
  extraFields?: TechnicalInspectorExtraField[]
  children?: ReactNode
}

function formatJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? 'null'
  } catch {
    return String(value)
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fallback below.
  }
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(textarea)
    return ok
  } catch {
    return false
  }
}

function CopyButton({ value, label }: { value: string; label?: string }) {
  const { t } = usePreferences()
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(value)
    if (!ok) return
    setCopied(true)
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => setCopied(false), 1800)
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--line)] bg-[var(--surface)] px-2 py-1 text-[0.72rem] font-semibold text-[var(--subtle)] transition-colors hover:bg-[var(--selection)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
      aria-label={label ?? t('Скопировать значение', 'Copy value')}
    >
      {copied ? (
        <>
          <Check className="size-3 text-[var(--good)]" aria-hidden="true" />
          <span className="text-[var(--good)]">{t('Скопировано', 'Copied')}</span>
        </>
      ) : (
        <>
          <Copy className="size-3" aria-hidden="true" />
          <span>{label ?? t('Скопировать', 'Copy')}</span>
        </>
      )}
    </button>
  )
}

function KeyValueRow({
  label,
  value,
  copyable = false,
}: {
  label: string
  value: string
  copyable?: boolean
}) {
  const { t } = usePreferences()
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] py-2 last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="text-[0.72rem] font-semibold text-[var(--subtle)]">{label}</div>
        <code className="mt-0.5 block break-all font-mono text-[0.76rem] text-[var(--ink)]">
          {value}
        </code>
      </div>
      {copyable && <CopyButton value={value} label={t('Скопировать', 'Copy')} />}
    </div>
  )
}

function JsonBlock({ label, data }: { label: string; data: unknown }) {
  const { t } = usePreferences()
  const jsonText = formatJson(data)
  return (
    <div className="overflow-hidden rounded-lg border border-[var(--line)] bg-[var(--surface)]">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--raised)] px-3 py-1.5">
        <span className="text-[0.74rem] font-semibold text-[var(--subtle)]">{label}</span>
        <CopyButton value={jsonText} label={t('Скопировать JSON', 'Copy JSON')} />
      </div>
      <pre className="max-h-72 overflow-auto p-3 font-mono text-[0.75rem] leading-relaxed text-[var(--ink)]">
        <code>{jsonText}</code>
      </pre>
    </div>
  )
}

export function TechnicalInspector({
  entityId,
  digest,
  rev,
  baseRev,
  headRev,
  approvedRev,
  normativeStatus,
  normativeForce,
  provenance,
  content,
  links,
  title,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  className,
  extraFields,
  children,
}: TechnicalInspectorProps) {
  const { t } = usePreferences()
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen)
  const panelId = useId()

  const isOpen = controlledOpen ?? uncontrolledOpen
  const handleOpenChange = (next: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }

  const hasRevisions =
    rev !== undefined ||
    baseRev !== undefined ||
    headRev !== undefined ||
    approvedRev !== undefined

  const hasNormative =
    normativeStatus !== undefined || normativeForce !== undefined

  const hasJsonBlocks =
    provenance !== undefined || content !== undefined || links !== undefined

  const hasIdentity = Boolean(entityId) || Boolean(digest)

  return (
    <Collapsible.Root
      open={isOpen}
      onOpenChange={handleOpenChange}
      className={
        className ??
        'mt-4 rounded-xl border border-[var(--line)] bg-[var(--raised)]/60 text-[var(--ink)]'
      }
    >
      <Collapsible.Trigger
        aria-expanded={isOpen}
        aria-controls={panelId}
        className="flex w-full items-center justify-between gap-3 rounded-xl px-4 py-3 text-left text-[0.86rem] font-semibold text-[var(--subtle)] transition-colors hover:bg-[var(--selection)]/60 hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
      >
        <span className="inline-flex min-w-0 items-center gap-2">
          <Code2 className="size-4 shrink-0 text-[var(--link)]" aria-hidden="true" />
          <span className="truncate">
            {title ?? t('Технический инспектор', 'Technical inspector')}
          </span>
          <span className="hidden text-[0.74rem] font-normal text-[var(--subtle)] sm:inline">
            {t('ID, хэш, ревизии, JSON', 'ID, digest, revisions, JSON')}
          </span>
        </span>
        <ChevronDown
          className={`size-4 shrink-0 transition-transform duration-150 ${isOpen ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </Collapsible.Trigger>

      <Collapsible.Panel
        id={panelId}
        className="space-y-3 border-t border-[var(--line)] p-4"
      >
        {hasIdentity && (
          <div className="rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-1">
            {entityId && (
              <KeyValueRow label="entity_id (UUID)" value={entityId} copyable />
            )}
            {digest && (
              <KeyValueRow label="SHA-256 digest" value={digest} copyable />
            )}
          </div>
        )}

        {hasRevisions && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2">
              <div className="text-[0.7rem] font-semibold text-[var(--subtle)]">rev</div>
              <code className="mt-0.5 block font-mono text-[0.84rem] font-semibold text-[var(--ink)]">
                {rev !== null && rev !== undefined ? `v${rev}` : '—'}
              </code>
            </div>
            <div className="rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2">
              <div className="text-[0.7rem] font-semibold text-[var(--subtle)]">base_rev</div>
              <code className="mt-0.5 block font-mono text-[0.84rem] font-semibold text-[var(--ink)]">
                {baseRev !== null && baseRev !== undefined ? `v${baseRev}` : '—'}
              </code>
            </div>
            <div className="rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2">
              <div className="text-[0.7rem] font-semibold text-[var(--subtle)]">head_rev</div>
              <code className="mt-0.5 block font-mono text-[0.84rem] font-semibold text-[var(--ink)]">
                {headRev !== null && headRev !== undefined ? `v${headRev}` : '—'}
              </code>
            </div>
            <div className="rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2">
              <div className="text-[0.7rem] font-semibold text-[var(--subtle)]">approved_rev</div>
              <code className="mt-0.5 block font-mono text-[0.84rem] font-semibold text-[var(--ink)]">
                {approvedRev !== null && approvedRev !== undefined ? `v${approvedRev}` : '—'}
              </code>
            </div>
          </div>
        )}

        {hasNormative && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2">
              <div className="text-[0.7rem] font-semibold text-[var(--subtle)]">normative_status</div>
              <code className="mt-0.5 block break-all font-mono text-[0.8rem] text-[var(--ink)]">
                {normativeStatus ?? 'null'}
              </code>
            </div>
            <div className="rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2">
              <div className="text-[0.7rem] font-semibold text-[var(--subtle)]">normative_force</div>
              <code className="mt-0.5 block break-all font-mono text-[0.8rem] text-[var(--ink)]">
                {normativeForce ?? 'null'}
              </code>
            </div>
          </div>
        )}

        {extraFields && extraFields.length > 0 && (
          <div className="rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-1">
            {extraFields.map((field) => (
              <KeyValueRow
                key={`${field.label}:${field.value}`}
                label={field.label}
                value={field.value}
                copyable={field.copyable}
              />
            ))}
          </div>
        )}

        {hasJsonBlocks && (
          <div className="space-y-2.5">
            {provenance !== undefined && (
              <JsonBlock label="provenance (JSON)" data={provenance} />
            )}
            {content !== undefined && (
              <JsonBlock label="content (JSON)" data={content} />
            )}
            {links !== undefined && (
              <JsonBlock label="links (JSON)" data={links} />
            )}
          </div>
        )}

        {children}
      </Collapsible.Panel>
    </Collapsible.Root>
  )
}
