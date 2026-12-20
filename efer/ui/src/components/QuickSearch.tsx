import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import {
  ArrowRight,
  Clock,
  CornerDownLeft,
  FileText,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react'
import { usePreferences } from '../preferences'

export type QuickSearchItem = {
  id: string
  kind: string
  kindLabel?: string
  title: string
  key?: string | null
  status?: string | null
  statusLabel?: string | null
  statusTone?: 'approved' | 'warning' | 'danger' | 'neutral'
  rev?: number
  href?: string
  priority?: boolean
}

export type QuickSearchAction = {
  id: string
  label: string
  description?: string
  href?: string
  onSelect?: () => void
  icon?: ReactNode
  badge?: string | number
}

export type QuickSearchProps = {
  items: QuickSearchItem[]
  onSelectItem?: (item: QuickSearchItem) => void
  actions?: QuickSearchAction[]
  onNavigatePending?: () => void
  onNavigateChecks?: () => void
  onNavigateOwner?: () => void
  pendingHref?: string
  checksHref?: string
  ownerHref?: string
  pendingCount?: number
  checksCount?: number
  open?: boolean
  onOpenChange?: (open: boolean) => void
  hideTrigger?: boolean
  triggerClassName?: string
  placeholder?: string
  emptyLabel?: string
}

const KIND_LABELS: Record<string, { ru: string; en: string }> = {
  intent: { ru: 'Намерение', en: 'Intent' },
  idea: { ru: 'Идея', en: 'Idea' },
  requirement: { ru: 'Требование', en: 'Requirement' },
  decision: { ru: 'Решение', en: 'Decision' },
  task: { ru: 'Задача', en: 'Task' },
  policy: { ru: 'Политика', en: 'Policy' },
  criterion: { ru: 'Критерий', en: 'Criterion' },
  glossary: { ru: 'Термин', en: 'Term' },
  source: { ru: 'Источник', en: 'Source' },
  evidence: { ru: 'Свидетельство', en: 'Evidence' },
  obligation: { ru: 'Обязательство', en: 'Obligation' },
}

const STATUS_LABELS: Record<string, { ru: string; en: string; tone: 'approved' | 'warning' | 'danger' | 'neutral' }> = {
  approved: { ru: 'Утверждено', en: 'Approved', tone: 'approved' },
  active: { ru: 'Действует', en: 'Active', tone: 'approved' },
  accepted: { ru: 'Принято', en: 'Accepted', tone: 'approved' },
  draft: { ru: 'Черновик', en: 'Draft', tone: 'warning' },
  proposed: { ru: 'Предложено', en: 'Proposed', tone: 'warning' },
  pending: { ru: 'Ожидает', en: 'Pending', tone: 'warning' },
  stale: { ru: 'Устарело', en: 'Stale', tone: 'warning' },
  deferred: { ru: 'Отложено', en: 'Deferred', tone: 'neutral' },
  rejected: { ru: 'Отклонено', en: 'Rejected', tone: 'danger' },
  revoked: { ru: 'Отозвано', en: 'Revoked', tone: 'danger' },
  deprecated: { ru: 'Устарело', en: 'Deprecated', tone: 'neutral' },
  superseded: { ru: 'Заменено', en: 'Superseded', tone: 'neutral' },
  open: { ru: 'Открыто', en: 'Open', tone: 'warning' },
  closed: { ru: 'Закрыто', en: 'Closed', tone: 'neutral' },
  done: { ru: 'Выполнено', en: 'Done', tone: 'approved' },
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName.toLowerCase()
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true
  if (target.isContentEditable) return true
  return target.closest('[contenteditable="true"]') !== null
}

function navigateToHref(href: string) {
  if (href.startsWith('#')) {
    window.location.hash = href
  } else {
    window.location.assign(href)
  }
}

function badgeToneClass(tone?: 'approved' | 'warning' | 'danger' | 'neutral'): string {
  switch (tone) {
    case 'approved':
      return 'bg-[var(--good-bg)] text-[var(--good)]'
    case 'warning':
      return 'bg-[var(--warn-bg)] text-[var(--warn)]'
    case 'danger':
      return 'bg-[var(--bad-bg)] text-[var(--bad)]'
    default:
      return 'bg-[var(--raised)] text-[var(--subtle)]'
  }
}

type SearchEntry =
  | { type: 'action'; action: QuickSearchAction }
  | { type: 'item'; item: QuickSearchItem }

export function QuickSearch({
  items,
  onSelectItem,
  actions,
  onNavigatePending,
  onNavigateChecks,
  onNavigateOwner,
  pendingHref = '#registry?filter=pending',
  checksHref = '#checks',
  ownerHref = '/owner',
  pendingCount,
  checksCount,
  open: controlledOpen,
  onOpenChange,
  hideTrigger = false,
  triggerClassName,
  placeholder,
  emptyLabel,
}: QuickSearchProps) {
  const { language, t } = usePreferences()
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const listboxId = useId()

  const isOpen = controlledOpen ?? uncontrolledOpen
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }

  const defaultActions = useMemo<QuickSearchAction[]>(() => {
    if (actions && actions.length > 0) return actions
    return [
      {
        id: 'action-pending',
        label: t('Ожидают утверждения', 'Pending approval'),
        description: t('Сущности с черновиками или без утверждения', 'Entities with drafts or awaiting approval'),
        href: onNavigatePending ? undefined : pendingHref,
        onSelect: onNavigatePending,
        icon: <Clock className="size-4 shrink-0 text-[var(--warn)]" aria-hidden="true" />,
        badge: pendingCount !== undefined && pendingCount > 0 ? pendingCount : undefined,
      },
      {
        id: 'action-checks',
        label: t('Проверки', 'Checks'),
        description: t('Конфликты, устаревшие ссылки и замечания', 'Conflicts, stale links, and findings'),
        href: onNavigateChecks ? undefined : checksHref,
        onSelect: onNavigateChecks,
        icon: <ShieldAlert className="size-4 shrink-0 text-[var(--link)]" aria-hidden="true" />,
        badge: checksCount !== undefined && checksCount > 0 ? checksCount : undefined,
      },
      {
        id: 'action-owner',
        label: t('Консоль владельца', 'Owner console'),
        description: t('Утверждение редакций и отзыв решений', 'Approve revisions and manage revocations'),
        href: onNavigateOwner ? undefined : ownerHref,
        onSelect: onNavigateOwner,
        icon: <ShieldCheck className="size-4 shrink-0 text-[var(--good)]" aria-hidden="true" />,
      },
    ]
  }, [actions, checksCount, checksHref, onNavigateChecks, onNavigateOwner, onNavigatePending, ownerHref, pendingCount, pendingHref, t])

  const normalizedQuery = query.trim().toLowerCase()

  const getKindLabel = (item: QuickSearchItem) => {
    if (item.kindLabel) return item.kindLabel
    const known = KIND_LABELS[item.kind.toLowerCase()]
    return known ? (language === 'ru' ? known.ru : known.en) : item.kind
  }

  const getStatusMeta = (item: QuickSearchItem) => {
    const raw = item.status?.toLowerCase()
    const known = raw ? STATUS_LABELS[raw] : undefined
    const label = item.statusLabel ?? (known ? (language === 'ru' ? known.ru : known.en) : item.status ?? null)
    const tone = item.statusTone ?? known?.tone ?? 'neutral'
    return { label, tone }
  }

  const visibleActions = useMemo<QuickSearchAction[]>(() => {
    if (!normalizedQuery) return defaultActions
    return defaultActions.filter((action) => {
      const hay = `${action.label} ${action.description ?? ''}`.toLowerCase()
      return hay.includes(normalizedQuery)
    })
  }, [defaultActions, normalizedQuery])

  const visibleItems = useMemo<QuickSearchItem[]>(() => {
    if (!normalizedQuery) {
      const prioritized = items.filter((item) => item.priority)
      const rest = items.filter((item) => !item.priority)
      return [...prioritized, ...rest].slice(0, 8)
    }
    return items.filter((item) => {
      const kindLabel = getKindLabel(item)
      const haystack = [
        item.title,
        item.key ?? '',
        item.kind,
        kindLabel,
        item.id,
        item.statusLabel ?? '',
        item.status ?? '',
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(normalizedQuery)
    })
  }, [items, language, normalizedQuery])

  const entries = useMemo<SearchEntry[]>(() => {
    return [
      ...visibleActions.map((action) => ({ type: 'action' as const, action })),
      ...visibleItems.map((item) => ({ type: 'item' as const, item })),
    ]
  }, [visibleActions, visibleItems])

  useEffect(() => {
    setActiveIndex(0)
  }, [normalizedQuery, isOpen])

  useEffect(() => {
    if (!isOpen) {
      setQuery('')
      return
    }
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus()
    })
    return () => cancelAnimationFrame(raf)
  }, [isOpen])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setOpen(!isOpen)
        return
      }
      if (
        event.key === '/' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !isOpen &&
        !isEditableTarget(event.target)
      ) {
        event.preventDefault()
        setOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return
    const activeEl = listRef.current?.querySelector<HTMLElement>(`[data-search-index="${activeIndex}"]`)
    activeEl?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, isOpen])

  const executeEntry = (entry: SearchEntry) => {
    setOpen(false)
    if (entry.type === 'action') {
      if (entry.action.onSelect) {
        entry.action.onSelect()
      } else if (entry.action.href) {
        navigateToHref(entry.action.href)
      }
      return
    }
    if (onSelectItem) {
      onSelectItem(entry.item)
    } else if (entry.item.href) {
      navigateToHref(entry.item.href)
    }
  }

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (entries.length === 0) return
      setActiveIndex((prev) => (prev + 1) % entries.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (entries.length === 0) return
      setActiveIndex((prev) => (prev - 1 + entries.length) % entries.length)
    } else if (event.key === 'Enter') {
      const active = entries[activeIndex]
      if (active) {
        event.preventDefault()
        executeEntry(active)
      }
    } else if (event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
    }
  }

  const activeOptionId = entries[activeIndex] ? `${listboxId}-opt-${activeIndex}` : undefined

  return (
    <Dialog.Root open={isOpen} onOpenChange={setOpen}>
      {!hideTrigger && (
        <Dialog.Trigger
          className={
            triggerClassName ??
            'inline-flex h-9 items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--raised)] px-3 text-[0.82rem] font-medium text-[var(--subtle)] transition-colors hover:bg-[var(--selection)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]'
          }
          aria-label={t('Быстрый поиск (Ctrl+K)', 'Quick search (Ctrl+K)')}
        >
          <Search className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="hidden sm:inline">{t('Поиск…', 'Search…')}</span>
          <kbd className="hidden rounded border border-[var(--line)] bg-[var(--surface)] px-1.5 py-0.5 font-sans text-[0.68rem] font-semibold text-[var(--subtle)] sm:inline">
            Ctrl K
          </kbd>
        </Dialog.Trigger>
      )}

      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] transition-opacity duration-150" />
        <Dialog.Viewport className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-[12vh] sm:p-6 sm:pt-[14vh]">
          <Dialog.Popup
            aria-label={t('Быстрый поиск', 'Quick search')}
            className="flex w-full max-w-[600px] flex-col overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface)] text-[var(--ink)] shadow-2xl outline-none"
          >
            <Dialog.Title className="sr-only">
              {t('Быстрый поиск по проекту', 'Project quick search')}
            </Dialog.Title>
            <Dialog.Description className="sr-only">
              {t(
                'Используйте стрелки вверх и вниз для выбора, Enter для перехода и Escape для закрытия.',
                'Use arrow keys to navigate, Enter to open, and Escape to close.'
              )}
            </Dialog.Description>

            <div className="flex items-center gap-2.5 border-b border-[var(--line)] px-4 py-3">
              <Search className="size-4 shrink-0 text-[var(--subtle)]" aria-hidden="true" />
              <input
                ref={inputRef}
                type="text"
                role="combobox"
                aria-expanded={true}
                aria-controls={listboxId}
                aria-activedescendant={activeOptionId}
                aria-autocomplete="list"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={handleInputKeyDown}
                placeholder={
                  placeholder ??
                  t(
                    'Найти по названию, ключу, типу или ID…',
                    'Search by title, key, type, or ID…'
                  )
                }
                className="w-full min-w-0 border-0 bg-transparent p-0 text-[0.95rem] text-[var(--ink)] placeholder:text-[var(--subtle)] focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('')
                    inputRef.current?.focus()
                  }}
                  aria-label={t('Очистить запрос', 'Clear query')}
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-[var(--subtle)] hover:bg-[var(--raised)] hover:text-[var(--ink)]"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              )}
              <Dialog.Close
                aria-label={t('Закрыть поиск', 'Close search')}
                className="inline-flex shrink-0 items-center rounded border border-[var(--line)] bg-[var(--raised)] px-1.5 py-0.5 text-[0.7rem] font-semibold text-[var(--subtle)] hover:bg-[var(--selection)] hover:text-[var(--ink)]"
              >
                Esc
              </Dialog.Close>
            </div>

            <div
              id={listboxId}
              ref={listRef}
              role="listbox"
              aria-label={t('Результаты поиска', 'Search results')}
              className="max-h-[min(60vh,420px)] overflow-y-auto p-2"
            >
              {entries.length === 0 ? (
                <div className="px-4 py-10 text-center text-[0.88rem] text-[var(--subtle)]">
                  {emptyLabel ??
                    t(
                      'Ничего не найдено. Попробуйте другой запрос.',
                      'No matches found. Try a different query.'
                    )}
                </div>
              ) : (
                <>
                  {visibleActions.length > 0 && (
                    <div className="mb-2">
                      <div className="px-2.5 py-1.5 text-[0.7rem] font-semibold uppercase tracking-[0.06em] text-[var(--subtle)]">
                        {t('Быстрые действия', 'Quick actions')}
                      </div>
                      {visibleActions.map((action, idx) => {
                        const isActive = idx === activeIndex
                        return (
                          <button
                            key={action.id}
                            id={`${listboxId}-opt-${idx}`}
                            data-search-index={idx}
                            role="option"
                            aria-selected={isActive}
                            type="button"
                            onMouseEnter={() => setActiveIndex(idx)}
                            onClick={() => executeEntry({ type: 'action', action })}
                            className={`flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
                              isActive
                                ? 'bg-[var(--selection)] text-[var(--ink)]'
                                : 'text-[var(--ink)] hover:bg-[var(--raised)]'
                            }`}
                          >
                            <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-[var(--line)] bg-[var(--surface)]">
                              {action.icon ?? <ArrowRight className="size-4 text-[var(--link)]" aria-hidden="true" />}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[0.88rem] font-semibold">
                                {action.label}
                              </span>
                              {action.description && (
                                <span className="block truncate text-[0.76rem] text-[var(--subtle)]">
                                  {action.description}
                                </span>
                              )}
                            </span>
                            {action.badge !== undefined && (
                              <span className="shrink-0 rounded-md bg-[var(--warn-bg)] px-2 py-0.5 text-[0.72rem] font-semibold text-[var(--warn)]">
                                {action.badge}
                              </span>
                            )}
                            <ArrowRight
                              className={`size-3.5 shrink-0 transition-opacity ${
                                isActive ? 'text-[var(--link)] opacity-100' : 'opacity-0'
                              }`}
                              aria-hidden="true"
                            />
                          </button>
                        )
                      })}
                    </div>
                  )}

                  {visibleItems.length > 0 && (
                    <div>
                      <div className="px-2.5 py-1.5 text-[0.7rem] font-semibold uppercase tracking-[0.06em] text-[var(--subtle)]">
                        {normalizedQuery
                          ? t(
                              `Сущности (${visibleItems.length})`,
                              `Entities (${visibleItems.length})`
                            )
                          : t('Недавние и приоритетные', 'Recent and priority')}
                      </div>
                      {visibleItems.map((item, itemIdx) => {
                        const globalIdx = visibleActions.length + itemIdx
                        const isActive = globalIdx === activeIndex
                        const kindLabel = getKindLabel(item)
                        const statusMeta = getStatusMeta(item)
                        return (
                          <button
                            key={item.id}
                            id={`${listboxId}-opt-${globalIdx}`}
                            data-search-index={globalIdx}
                            role="option"
                            aria-selected={isActive}
                            type="button"
                            onMouseEnter={() => setActiveIndex(globalIdx)}
                            onClick={() => executeEntry({ type: 'item', item })}
                            className={`flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
                              isActive
                                ? 'bg-[var(--selection)] text-[var(--ink)]'
                                : 'text-[var(--ink)] hover:bg-[var(--raised)]'
                            }`}
                          >
                            <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-[var(--line)] bg-[var(--surface)] text-[var(--subtle)]">
                              <FileText className="size-4" aria-hidden="true" />
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center gap-2">
                                <span className="truncate text-[0.88rem] font-semibold">
                                  {item.title}
                                </span>
                                {item.key && (
                                  <span className="shrink-0 rounded bg-[var(--raised)] px-1.5 py-0.5 text-[0.7rem] font-semibold text-[var(--subtle)]">
                                    {item.key}
                                  </span>
                                )}
                              </span>
                              <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
                                <span className="inline-flex items-center rounded bg-[var(--selection)] px-1.5 py-0.5 text-[0.68rem] font-semibold text-[var(--link)]">
                                  {kindLabel}
                                </span>
                                {statusMeta.label && (
                                  <span
                                    className={`inline-flex items-center rounded px-1.5 py-0.5 text-[0.68rem] font-semibold ${badgeToneClass(statusMeta.tone)}`}
                                  >
                                    {statusMeta.label}
                                  </span>
                                )}
                                {item.rev !== undefined && (
                                  <span className="text-[0.7rem] font-medium text-[var(--subtle)]">
                                    v{item.rev}
                                  </span>
                                )}
                              </span>
                            </span>
                            <CornerDownLeft
                              className={`size-3.5 shrink-0 transition-opacity ${
                                isActive ? 'text-[var(--link)] opacity-100' : 'opacity-0'
                              }`}
                              aria-hidden="true"
                            />
                          </button>
                        )
                      })}
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] bg-[var(--raised)] px-4 py-2 text-[0.72rem] text-[var(--subtle)]">
              <div className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1">
                  <kbd className="rounded border border-[var(--line)] bg-[var(--surface)] px-1 py-0.5 font-sans text-[0.66rem] font-semibold">
                    ↑↓
                  </kbd>
                  {t('выбор', 'navigate')}
                </span>
                <span className="inline-flex items-center gap-1">
                  <kbd className="rounded border border-[var(--line)] bg-[var(--surface)] px-1 py-0.5 font-sans text-[0.66rem] font-semibold">
                    Enter
                  </kbd>
                  {t('открыть', 'open')}
                </span>
                <span className="inline-flex items-center gap-1">
                  <kbd className="rounded border border-[var(--line)] bg-[var(--surface)] px-1 py-0.5 font-sans text-[0.66rem] font-semibold">
                    Esc
                  </kbd>
                  {t('закрыть', 'close')}
                </span>
              </div>
              <span className="hidden sm:inline">
                {t('Также открывается клавишей /', 'Also opens with /')}
              </span>
            </div>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
