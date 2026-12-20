import type { CSSProperties } from 'react'

export type Translate = (ru: string, en: string) => string

export interface OverviewCheckSummary {
  integrity: 'pass' | 'fail'
  revisionsChecked: number
  findingsCount: number
  conflictsCount: number
}

export interface OverviewStatusCounts {
  approved: number
  draft: number
  withdrawn: number
}

export interface OverviewGroupDef {
  id: string
  targetView: string
  label: [string, string]
  kinds: readonly string[]
}

export interface OverviewGroupItem {
  id: string
  label: [string, string]
  count: number
  href?: string
}

export interface OverviewVisualsProps {
  /** High-level health summary (no UUIDs or finding codes). */
  check: OverviewCheckSummary | null
  /** Optional loading state for the check endpoint. */
  checkState?: 'loading' | 'ready' | 'error'
  /** Proportional counts for the segmented registry status bar. */
  statuses: OverviewStatusCounts
  /** Registry composition grouped into human-readable sections. */
  groups: OverviewGroupItem[]
  /** Localization helper: t(ru, en). */
  t: Translate
  /** Destination URL for "Open checks". */
  checksHref?: string
  /** Destination URL for filtering by draft / pending approval. */
  draftFilterHref?: string
  /** Optional callback when user activates "Open checks". */
  onOpenChecks?: () => void
  /** Optional callback when user clicks "Pending approval (draft)". */
  onFilterDraft?: () => void
  /** Optional callback when user clicks a registry group row. */
  onOpenGroup?: (groupId: string) => void
}

export const OVERVIEW_GROUP_DEFS: readonly OverviewGroupDef[] = [
  {
    id: 'goals-tasks',
    targetView: 'intents',
    label: ['Цели и задачи', 'Goals & tasks'],
    kinds: ['intent', 'task', 'idea'],
  },
  {
    id: 'decisions-policies',
    targetView: 'decisions',
    label: ['Решения и политики', 'Decisions & policies'],
    kinds: ['decision', 'policy'],
  },
  {
    id: 'requirements-criteria',
    targetView: 'requirements',
    label: ['Требования и критерии', 'Requirements & criteria'],
    kinds: ['requirement', 'acceptance_criterion', 'evidence_obligation'],
  },
  {
    id: 'sources-glossary',
    targetView: 'sources',
    label: ['Источники и словарь', 'Sources & glossary'],
    kinds: ['source', 'term', 'evidence', 'evidence_ref', 'check_action', 'check_result'],
  },
] as const

const RING_SIZE = 72
const RING_STROKE = 8
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

function clampCount(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0
  return Math.round(value)
}

function computeHealthPercent(check: OverviewCheckSummary): number {
  const checked = clampCount(check.revisionsChecked)
  const issues = clampCount(check.findingsCount) + clampCount(check.conflictsCount)
  if (check.integrity === 'pass' && issues === 0) return 100
  if (checked === 0) return check.integrity === 'pass' ? 100 : 0
  const ratio = Math.max(0, checked - issues) / checked
  const pct = Math.round(ratio * 100)
  if (check.integrity === 'fail' && pct === 100) return 99
  return Math.min(100, Math.max(0, pct))
}

function formatPercent(count: number, total: number): string {
  if (total <= 0) return '0%'
  return `${Math.round((count / total) * 100)}%`
}

const styles: Record<string, CSSProperties> = {
  root: {
    display: 'grid',
    gap: '16px',
  },
  topGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
    gap: '16px',
  },
  panel: {
    background: 'var(--surface)',
    border: '1px solid var(--line)',
    borderRadius: '10px',
    padding: '18px 20px',
    display: 'grid',
    gap: '14px',
    minWidth: 0,
  },
  panelHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '10px',
    flexWrap: 'wrap',
  },
  heading: {
    margin: 0,
    fontSize: '1.05rem',
    fontWeight: 650,
    letterSpacing: '-0.01em',
    color: 'var(--ink)',
  },
  healthBody: {
    display: 'flex',
    alignItems: 'center',
    gap: '18px',
    flexWrap: 'wrap',
  },
  ringWrap: {
    position: 'relative',
    width: `${RING_SIZE}px`,
    height: `${RING_SIZE}px`,
    flexShrink: 0,
  },
  ringLabel: {
    position: 'absolute',
    inset: 0,
    display: 'grid',
    placeItems: 'center',
    fontSize: '0.88rem',
    fontWeight: 700,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--ink)',
  },
  healthDetails: {
    display: 'grid',
    gap: '8px',
    flex: 1,
    minWidth: '170px',
  },
  statusBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    width: 'fit-content',
    padding: '3px 9px',
    borderRadius: '999px',
    fontSize: '0.75rem',
    fontWeight: 600,
  },
  statsRow: {
    display: 'grid',
    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
    gap: '8px',
  },
  statCell: {
    display: 'grid',
    gap: '2px',
    padding: '8px 10px',
    borderRadius: '7px',
    background: 'var(--raised)',
  },
  statValue: {
    fontSize: '1.1rem',
    fontWeight: 650,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--ink)',
    lineHeight: 1.2,
  },
  statLabel: {
    fontSize: '0.74rem',
    color: 'var(--subtle)',
    lineHeight: 1.25,
  },
  ctaButton: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '6px',
    width: 'fit-content',
    padding: '7px 12px',
    borderRadius: '6px',
    border: '1px solid var(--line)',
    background: 'var(--raised)',
    color: 'var(--link)',
    fontSize: '0.82rem',
    fontWeight: 600,
    textDecoration: 'none',
    cursor: 'pointer',
  },
  barTrack: {
    display: 'flex',
    width: '100%',
    height: '14px',
    borderRadius: '999px',
    overflow: 'hidden',
    background: 'var(--raised)',
    border: '1px solid var(--line)',
    gap: '1px',
  },
  legend: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
    gap: '8px',
  },
  legendItem: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '8px',
    padding: '8px 10px',
    borderRadius: '7px',
    background: 'var(--raised)',
    color: 'var(--ink)',
    fontSize: '0.82rem',
    textDecoration: 'none',
    border: '1px solid transparent',
  },
  legendItemInteractive: {
    cursor: 'pointer',
    borderColor: 'var(--line)',
    background: 'var(--surface)',
  },
  legendLeft: {
    display: 'flex',
    alignItems: 'center',
    gap: '7px',
    minWidth: 0,
  },
  dot: {
    width: '9px',
    height: '9px',
    borderRadius: '999px',
    flexShrink: 0,
  },
  legendCount: {
    fontWeight: 650,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
    color: 'var(--ink)',
  },
  groupList: {
    display: 'grid',
    gap: '10px',
  },
  groupRow: {
    display: 'grid',
    gap: '6px',
    width: '100%',
    padding: '10px 12px',
    borderRadius: '8px',
    border: '1px solid var(--line)',
    background: 'var(--surface)',
    color: 'var(--ink)',
    textDecoration: 'none',
    textAlign: 'left',
  },
  groupRowHeader: {
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: '12px',
    fontSize: '0.88rem',
  },
  groupTrack: {
    width: '100%',
    height: '8px',
    borderRadius: '999px',
    overflow: 'hidden',
    background: 'var(--raised)',
  },
  groupFill: {
    height: '100%',
    borderRadius: '999px',
    background: 'var(--link)',
    transition: 'width 180ms ease',
  },
  muted: {
    margin: 0,
    fontSize: '0.84rem',
    color: 'var(--subtle)',
  },
}

export function OverviewVisuals({
  check,
  checkState = check ? 'ready' : 'loading',
  statuses,
  groups,
  t,
  checksHref,
  draftFilterHref,
  onOpenChecks,
  onFilterDraft,
  onOpenGroup,
}: OverviewVisualsProps) {
  const approved = clampCount(statuses.approved)
  const draft = clampCount(statuses.draft)
  const withdrawn = clampCount(statuses.withdrawn)
  const totalStatuses = approved + draft + withdrawn

  const maxGroupCount = groups.reduce((max, item) => Math.max(max, clampCount(item.count)), 0)

  const isPass = check?.integrity === 'pass'
  const isFail = check?.integrity === 'fail'
  const healthPercent = check ? computeHealthPercent(check) : 0
  const dashOffset = RING_CIRCUMFERENCE * (1 - healthPercent / 100)
  const strokeColor =
    checkState === 'ready' && isPass
      ? 'var(--good)'
      : checkState === 'ready' && isFail
        ? 'var(--bad)'
        : 'var(--subtle)'
  const trackColor =
    checkState === 'ready' && isPass
      ? 'var(--good-bg)'
      : checkState === 'ready' && isFail
        ? 'var(--bad-bg)'
        : 'var(--raised)'
  const badgeStyle: CSSProperties =
    checkState === 'ready' && isPass
      ? { ...styles.statusBadge, background: 'var(--good-bg)', color: 'var(--good)' }
      : checkState === 'ready' && isFail
        ? { ...styles.statusBadge, background: 'var(--bad-bg)', color: 'var(--bad)' }
        : { ...styles.statusBadge, background: 'var(--raised)', color: 'var(--subtle)' }

  const ringAriaLabel =
    checkState === 'loading'
      ? t('Загрузка состояния проверок', 'Loading health checks')
      : checkState === 'error' || !check
        ? t('Сводка проверок недоступна', 'Health check summary unavailable')
        : isPass
          ? t(
              `Целостность реестра: пройдено (${healthPercent}%), проверено ревизий: ${check.revisionsChecked}, замечаний: ${check.findingsCount}, конфликтов: ${check.conflictsCount}`,
              `Registry integrity: passed (${healthPercent}%), revisions checked: ${check.revisionsChecked}, findings: ${check.findingsCount}, conflicts: ${check.conflictsCount}`,
            )
          : t(
              `Целостность реестра: есть проблемы (${healthPercent}%), проверено ревизий: ${check.revisionsChecked}, замечаний: ${check.findingsCount}, конфликтов: ${check.conflictsCount}`,
              `Registry integrity: issues found (${healthPercent}%), revisions checked: ${check.revisionsChecked}, findings: ${check.findingsCount}, conflicts: ${check.conflictsCount}`,
            )

  const renderChecksCta = () => {
    const label = t('Открыть проверки', 'Open checks')
    if (checksHref) {
      return (
        <a
          className="ov-health-cta"
          href={checksHref}
          style={styles.ctaButton}
          onClick={onOpenChecks ? (e) => { e.preventDefault(); onOpenChecks() } : undefined}
        >
          {label} →
        </a>
      )
    }
    if (onOpenChecks) {
      return (
        <button type="button" className="ov-health-cta" style={styles.ctaButton} onClick={onOpenChecks}>
          {label} →
        </button>
      )
    }
    return null
  }

  const draftInteractive = Boolean(draftFilterHref || onFilterDraft)
  const renderDraftLegend = () => {
    const content = (
      <>
        <span style={styles.legendLeft}>
          <span style={{ ...styles.dot, background: 'var(--warn)' }} aria-hidden="true" />
          <span>{t('Ожидает утверждения', 'Pending approval')}</span>
        </span>
        <span style={styles.legendCount}>
          {draft} · {formatPercent(draft, totalStatuses)}
        </span>
      </>
    )

    if (draftFilterHref) {
      return (
        <a
          className="ov-status-legend-item ov-status-draft"
          href={draftFilterHref}
          style={{ ...styles.legendItem, ...styles.legendItemInteractive }}
          onClick={onFilterDraft ? (e) => { e.preventDefault(); onFilterDraft() } : undefined}
        >
          {content}
        </a>
      )
    }
    if (onFilterDraft) {
      return (
        <button
          type="button"
          className="ov-status-legend-item ov-status-draft"
          style={{ ...styles.legendItem, ...styles.legendItemInteractive, width: '100%' }}
          onClick={onFilterDraft}
        >
          {content}
        </button>
      )
    }
    return (
      <div className="ov-status-legend-item ov-status-draft" style={styles.legendItem}>
        {content}
      </div>
    )
  }

  return (
    <div className="ov-visuals" style={styles.root}>
      <div className="ov-top-grid" style={styles.topGrid}>
        <section className="ov-card ov-health" aria-labelledby="ov-health-title" style={styles.panel}>
          <div className="ov-panel-header" style={styles.panelHeader}>
            <h2 id="ov-health-title" style={styles.heading}>
              {t('Здоровье проверок', 'Check health')}
            </h2>
            <span className="ov-health-badge" style={badgeStyle}>
              {checkState === 'loading'
                ? t('Загрузка…', 'Loading…')
                : checkState === 'error' || !check
                  ? t('Недоступно', 'Unavailable')
                  : isPass
                    ? t('Целостность в норме', 'Integrity passed')
                    : t('Требуется внимание', 'Attention required')}
            </span>
          </div>

          <div className="ov-health-body" style={styles.healthBody}>
            <div className="ov-ring" style={styles.ringWrap}>
              <svg
                width={RING_SIZE}
                height={RING_SIZE}
                viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
                role="img"
                aria-label={ringAriaLabel}
              >
                <circle
                  cx={RING_SIZE / 2}
                  cy={RING_SIZE / 2}
                  r={RING_RADIUS}
                  fill="none"
                  stroke={trackColor}
                  strokeWidth={RING_STROKE}
                />
                {checkState === 'ready' && check && (
                  <circle
                    cx={RING_SIZE / 2}
                    cy={RING_SIZE / 2}
                    r={RING_RADIUS}
                    fill="none"
                    stroke={strokeColor}
                    strokeWidth={RING_STROKE}
                    strokeLinecap="round"
                    strokeDasharray={RING_CIRCUMFERENCE}
                    strokeDashoffset={dashOffset}
                    transform={`rotate(-90 ${RING_SIZE / 2} ${RING_SIZE / 2})`}
                  />
                )}
              </svg>
              <span className="ov-ring-value" aria-hidden="true" style={styles.ringLabel}>
                {checkState === 'ready' && check ? `${healthPercent}%` : '—'}
              </span>
            </div>

            <div className="ov-health-details" style={styles.healthDetails}>
              {checkState === 'ready' && check ? (
                <div className="ov-health-stats" style={styles.statsRow}>
                  <div className="ov-stat" style={styles.statCell}>
                    <strong style={styles.statValue}>{clampCount(check.revisionsChecked)}</strong>
                    <span style={styles.statLabel}>{t('Ревизий', 'Revisions')}</span>
                  </div>
                  <div className="ov-stat" style={styles.statCell}>
                    <strong
                      style={{
                        ...styles.statValue,
                        color: check.findingsCount > 0 ? 'var(--bad)' : 'var(--ink)',
                      }}
                    >
                      {clampCount(check.findingsCount)}
                    </strong>
                    <span style={styles.statLabel}>{t('Замечаний', 'Findings')}</span>
                  </div>
                  <div className="ov-stat" style={styles.statCell}>
                    <strong
                      style={{
                        ...styles.statValue,
                        color: check.conflictsCount > 0 ? 'var(--bad)' : 'var(--ink)',
                      }}
                    >
                      {clampCount(check.conflictsCount)}
                    </strong>
                    <span style={styles.statLabel}>{t('Конфликтов', 'Conflicts')}</span>
                  </div>
                </div>
              ) : (
                <p style={styles.muted}>
                  {checkState === 'loading'
                    ? t('Проверяем целостность и открытые конфликты…', 'Checking integrity and open conflicts…')
                    : t('Не удалось получить сводку проверок.', 'Could not load check summary.')}
                </p>
              )}
              {renderChecksCta()}
            </div>
          </div>
        </section>

        <section className="ov-card ov-status" aria-labelledby="ov-status-title" style={styles.panel}>
          <div className="ov-panel-header" style={styles.panelHeader}>
            <h2 id="ov-status-title" style={styles.heading}>
              {t('Статусы реестра', 'Registry status')}
            </h2>
            <span className="ov-status-total" style={{ fontSize: '0.82rem', color: 'var(--subtle)', fontVariantNumeric: 'tabular-nums' }}>
              {t('Всего', 'Total')}: {totalStatuses}
            </span>
          </div>

          <div
            className="ov-status-bar"
            role="img"
            aria-label={t(
              `Распределение статусов: утверждено ${approved}, ожидает утверждения ${draft}, отозвано ${withdrawn}`,
              `Status breakdown: approved ${approved}, pending approval ${draft}, withdrawn ${withdrawn}`,
            )}
            style={styles.barTrack}
          >
            {totalStatuses > 0 ? (
              <>
                {approved > 0 && (
                  <div
                    className="ov-status-seg ov-status-seg-approved"
                    title={`${t('Утверждено', 'Approved')}: ${approved}`}
                    style={{ width: `${(approved / totalStatuses) * 100}%`, background: 'var(--good)', height: '100%' }}
                  />
                )}
                {draft > 0 && (
                  draftInteractive ? (
                    <div
                      className="ov-status-seg ov-status-seg-draft"
                      title={`${t('Ожидает утверждения', 'Pending approval')}: ${draft}`}
                      onClick={onFilterDraft}
                      style={{
                        width: `${(draft / totalStatuses) * 100}%`,
                        background: 'var(--warn)',
                        height: '100%',
                        cursor: 'pointer',
                      }}
                    />
                  ) : (
                    <div
                      className="ov-status-seg ov-status-seg-draft"
                      title={`${t('Ожидает утверждения', 'Pending approval')}: ${draft}`}
                      style={{ width: `${(draft / totalStatuses) * 100}%`, background: 'var(--warn)', height: '100%' }}
                    />
                  )
                )}
                {withdrawn > 0 && (
                  <div
                    className="ov-status-seg ov-status-seg-withdrawn"
                    title={`${t('Отозвано', 'Withdrawn')}: ${withdrawn}`}
                    style={{ width: `${(withdrawn / totalStatuses) * 100}%`, background: 'var(--bad)', height: '100%' }}
                  />
                )}
              </>
            ) : null}
          </div>

          {totalStatuses === 0 ? (
            <p style={styles.muted}>{t('В реестре пока нет сущностей.', 'No entities in the registry yet.')}</p>
          ) : null}

          <div className="ov-status-legend" style={styles.legend}>
            <div className="ov-status-legend-item ov-status-approved" style={styles.legendItem}>
              <span style={styles.legendLeft}>
                <span style={{ ...styles.dot, background: 'var(--good)' }} aria-hidden="true" />
                <span>{t('Утверждено', 'Approved')}</span>
              </span>
              <span style={styles.legendCount}>
                {approved} · {formatPercent(approved, totalStatuses)}
              </span>
            </div>

            {renderDraftLegend()}

            <div className="ov-status-legend-item ov-status-withdrawn" style={styles.legendItem}>
              <span style={styles.legendLeft}>
                <span style={{ ...styles.dot, background: 'var(--bad)' }} aria-hidden="true" />
                <span>{t('Отозвано', 'Withdrawn')}</span>
              </span>
              <span style={styles.legendCount}>
                {withdrawn} · {formatPercent(withdrawn, totalStatuses)}
              </span>
            </div>
          </div>
        </section>
      </div>

      <section className="ov-card ov-groups" aria-labelledby="ov-groups-title" style={styles.panel}>
        <div className="ov-panel-header" style={styles.panelHeader}>
          <h2 id="ov-groups-title" style={styles.heading}>
            {t('Состав реестра', 'Registry breakdown')}
          </h2>
        </div>
        <div className="ov-group-list" style={styles.groupList}>
          {groups.map(group => {
            const count = clampCount(group.count)
            const widthPct = maxGroupCount > 0 ? Math.max(count > 0 ? 4 : 0, Math.round((count / maxGroupCount) * 100)) : 0
            const inner = (
              <>
                <div className="ov-group-row-header" style={styles.groupRowHeader}>
                  <span style={{ fontWeight: 600 }}>{t(group.label[0], group.label[1])}</span>
                  <span style={{ fontWeight: 650, fontVariantNumeric: 'tabular-nums', color: 'var(--subtle)' }}>
                    {count}
                  </span>
                </div>
                <div className="ov-group-track" aria-hidden="true" style={styles.groupTrack}>
                  <div className="ov-group-fill" style={{ ...styles.groupFill, width: `${widthPct}%` }} />
                </div>
              </>
            )

            if (group.href) {
              return (
                <a
                  key={group.id}
                  className="ov-group-row"
                  href={group.href}
                  style={styles.groupRow}
                  onClick={onOpenGroup ? (e) => { e.preventDefault(); onOpenGroup(group.id) } : undefined}
                >
                  {inner}
                </a>
              )
            }
            if (onOpenGroup) {
              return (
                <button
                  key={group.id}
                  type="button"
                  className="ov-group-row"
                  style={{ ...styles.groupRow, cursor: 'pointer' }}
                  onClick={() => onOpenGroup(group.id)}
                >
                  {inner}
                </button>
              )
            }
            return (
              <div key={group.id} className="ov-group-row" style={styles.groupRow}>
                {inner}
              </div>
            )
          })}
        </div>
      </section>
    </div>
  )
}
