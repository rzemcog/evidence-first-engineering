import { useId, useState, type KeyboardEvent } from 'react'

export type GraphNode = {
  entityId: string
  rev: number
  kind: string
  title: string
  relType: string
  isStale?: boolean
  rationale?: string | null
}

export type EntityGraphProps = {
  current: {
    entityId: string
    rev: number
    kind: string
    title: string
  }
  incoming: GraphNode[]
  outgoing: GraphNode[]
  onSelectNode: (entityId: string, rev: number, relType: string) => void
  t: (ru: string, en: string) => string
}

const MAX_VISIBLE = 6

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const KIND_LABELS: Record<string, [string, string]> = {
  source: ['Источник', 'Source'],
  intent: ['Намерение', 'Intent'],
  idea: ['Идея', 'Idea'],
  term: ['Термин', 'Term'],
  requirement: ['Требование', 'Requirement'],
  evidence_ref: ['Ссылка на свидетельство', 'Evidence reference'],
  check_action: ['Действие проверки', 'Check action'],
  check_result: ['Результат проверки', 'Check result'],
  evidence: ['Свидетельство', 'Evidence'],
  decision: ['Решение', 'Decision'],
  task: ['Задача', 'Task'],
  policy: ['Политика', 'Policy'],
  acceptance_criterion: ['Критерий приёмки', 'Acceptance criterion'],
  evidence_obligation: ['Обязательство', 'Obligation'],
}

const REL_LABELS: Record<string, [string, string]> = {
  derives_from: ['опирается на', 'derives from'],
  derived_from: ['опирается на', 'derives from'],
  refines: ['уточняет', 'refines'],
  clarifies: ['уточняет', 'clarifies'],
  verifies: ['проверяет', 'verifies'],
  verified_by: ['проверяется', 'verified by'],
  checks: ['проверяет', 'checks'],
  requires: ['требует', 'requires'],
  depends_on: ['зависит от', 'depends on'],
  follows_from: ['вытекает из', 'follows from'],
  results_from: ['вытекает из', 'results from'],
  supports: ['подтверждает', 'supports'],
  evidences: ['подтверждает', 'evidences'],
  backed_by: ['подтверждается', 'backed by'],
  supersedes: ['заменяет', 'supersedes'],
  implements: ['реализует', 'implements'],
  satisfies: ['выполняет', 'satisfies'],
  fulfills: ['выполняет', 'fulfills'],
  conflicts_with: ['конфликтует с', 'conflicts with'],
  open_conflict: ['конфликт', 'conflict'],
  governs: ['регулирует', 'governs'],
  constrains: ['ограничивает', 'constrains'],
  references: ['ссылается на', 'references'],
  pinned_term: ['термин', 'term'],
  term_impact: ['влияние термина', 'term impact'],
  relates_to: ['связано с', 'relates to'],
}

function humanKind(kind: string, t: (ru: string, en: string) => string): string {
  const pair = KIND_LABELS[kind]
  return pair ? t(pair[0], pair[1]) : kind.replace(/_/g, ' ')
}

function humanRel(relType: string, t: (ru: string, en: string) => string): string {
  const pair = REL_LABELS[relType]
  return pair ? t(pair[0], pair[1]) : relType.replace(/_/g, ' ')
}

function safeTitle(title: string, kind: string, t: (ru: string, en: string) => string): string {
  const trimmed = title.trim()
  if (!trimmed || UUID_RE.test(trimmed)) return humanKind(kind, t)
  return trimmed
}

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return text.slice(0, maxChars - 1).trimEnd() + '…'
}

function attachY(centerY: number, cardHeight: number, index: number, total: number): number {
  if (total <= 1) return centerY
  const usable = Math.max(0, cardHeight - 36)
  const start = centerY - usable / 2
  return start + (usable * index) / (total - 1)
}

function bezierPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.abs(x2 - x1) * 0.52
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
}

function nodeKey(side: 'in' | 'out', node: GraphNode, index: number): string {
  return `${side}:${node.entityId}@${node.rev}:${node.relType}:${index}`
}

export function EntityGraph({ current, incoming, outgoing, onSelectNode, t }: EntityGraphProps) {
  const [expandedIn, setExpandedIn] = useState(false)
  const [expandedOut, setExpandedOut] = useState(false)
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)
  const [focusedKey, setFocusedKey] = useState<string | null>(null)
  const uid = useId().replace(/:/g, '')

  if (incoming.length === 0 && outgoing.length === 0) {
    return (
      <div
        role="status"
        style={{
          padding: '28px 20px',
          textAlign: 'center',
          color: 'var(--subtle)',
          background: 'var(--raised)',
          border: '1px dashed var(--line)',
          borderRadius: 10,
          fontSize: '0.9rem',
        }}
      >
        {t('Связей пока нет', 'No links yet')}
      </div>
    )
  }

  const visibleIn = expandedIn ? incoming : incoming.slice(0, MAX_VISIBLE)
  const visibleOut = expandedOut ? outgoing : outgoing.slice(0, MAX_VISIBLE)
  const hiddenIn = Math.max(0, incoming.length - visibleIn.length)
  const hiddenOut = Math.max(0, outgoing.length - visibleOut.length)
  const canCollapseIn = expandedIn && incoming.length > MAX_VISIBLE
  const canCollapseOut = expandedOut && outgoing.length > MAX_VISIBLE

  const W = 940
  const nodeW = 224
  const centerW = 228
  const inX = 14
  const centerX = (W - centerW) / 2
  const outX = W - 14 - nodeW

  const nodeH = 58
  const nodeGap = 12
  const stepY = nodeH + nodeGap
  const centerH = 92
  const topPad = 40
  const moreRowH = hiddenIn > 0 || hiddenOut > 0 || canCollapseIn || canCollapseOut ? 36 : 0

  const inStackH = visibleIn.length > 0 ? visibleIn.length * nodeH + (visibleIn.length - 1) * nodeGap : 0
  const outStackH = visibleOut.length > 0 ? visibleOut.length * nodeH + (visibleOut.length - 1) * nodeGap : 0
  const bodyH = Math.max(inStackH, outStackH, centerH)
  const H = topPad + bodyH + moreRowH + 18

  const inStartY = topPad + (bodyH - inStackH) / 2
  const outStartY = topPad + (bodyH - outStackH) / 2
  const centerY = topPad + (bodyH - centerH) / 2
  const centerMidY = centerY + centerH / 2

  const markerDefault = `efer-arrow-${uid}`
  const markerStale = `efer-arrow-stale-${uid}`
  const markerActive = `efer-arrow-active-${uid}`

  const currentDisplayTitle = safeTitle(current.title, current.kind, t)
  const currentKindLabel = humanKind(current.kind, t)

  const handleNodeKey = (e: KeyboardEvent<SVGGElement>, node: GraphNode) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onSelectNode(node.entityId, node.rev, node.relType)
    }
  }

  const handleToggleKey = (e: KeyboardEvent<SVGGElement>, toggle: () => void) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      toggle()
    }
  }

  return (
    <div style={{ width: '100%', overflowX: 'auto' }}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="group"
        aria-label={t('Карта связей сущности', 'Entity relationship map')}
        style={{
          display: 'block',
          width: '100%',
          minWidth: 680,
          height: 'auto',
          fontFamily: "'Geist Variable', system-ui, sans-serif",
        }}
      >
        <defs>
          <marker id={markerDefault} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1 L 7 4 L 0 7 z" fill="var(--link)" />
          </marker>
          <marker id={markerStale} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1 L 7 4 L 0 7 z" fill="var(--warn)" />
          </marker>
          <marker id={markerActive} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1 L 7 4 L 0 7 z" fill="var(--focus)" />
          </marker>
        </defs>

        {/* Column headings */}
        <text x={inX + 2} y={24} fontSize={11} fontWeight={650} fill="var(--subtle)">
          {t('ВХОДЯЩИЕ', 'INCOMING')} ({incoming.length})
        </text>
        <text x={centerX + centerW / 2} y={24} textAnchor="middle" fontSize={11} fontWeight={650} fill="var(--subtle)">
          {t('ТЕКУЩАЯ СУЩНОСТЬ', 'CURRENT ENTITY')}
        </text>
        <text x={outX + 2} y={24} fontSize={11} fontWeight={650} fill="var(--subtle)">
          {t('ИСХОДЯЩИЕ', 'OUTGOING')} ({outgoing.length})
        </text>

        {/* Incoming edges */}
        {visibleIn.map((node, idx) => {
          const key = nodeKey('in', node, idx)
          const active = hoveredKey === key || focusedKey === key
          const y1 = inStartY + idx * stepY + nodeH / 2
          const y2 = attachY(centerMidY, centerH, idx, visibleIn.length)
          const x1 = inX + nodeW
          const x2 = centerX - 2
          const midX = (x1 + x2) / 2
          const midY = (y1 + y2) / 2
          const rel = humanRel(node.relType, t)
          const pillText = truncate(node.isStale ? `${rel} · ${t('устар.', 'stale')}` : rel, 20)
          const pillW = Math.min(106, Math.max(58, pillText.length * 6 + 14))
          const stroke = node.isStale ? 'var(--warn)' : active ? 'var(--focus)' : 'var(--link)'
          const marker = node.isStale ? markerStale : active ? markerActive : markerDefault

          return (
            <g key={`edge-${key}`}>
              <path
                d={bezierPath(x1, y1, x2, y2)}
                fill="none"
                stroke={stroke}
                strokeWidth={active ? 2.2 : 1.5}
                strokeDasharray={node.isStale ? '5 4' : undefined}
                markerEnd={`url(#${marker})`}
                opacity={active ? 1 : 0.85}
              >
                <title>
                  {node.isStale
                    ? `${rel} — ${t('ссылка устарела (есть более новая редакция)', 'stale link (newer revision exists)')}`
                    : rel}
                </title>
              </path>
              <g pointerEvents="none">
                <rect
                  x={midX - pillW / 2}
                  y={midY - 9}
                  width={pillW}
                  height={18}
                  rx={9}
                  fill={node.isStale ? 'var(--warn-bg)' : 'var(--surface)'}
                  stroke={node.isStale ? 'var(--warn)' : active ? 'var(--focus)' : 'var(--line)'}
                  strokeWidth={1}
                />
                <text
                  x={midX}
                  y={midY + 3.5}
                  textAnchor="middle"
                  fontSize={9.5}
                  fontWeight={600}
                  fill={node.isStale ? 'var(--warn)' : active ? 'var(--link)' : 'var(--subtle)'}
                >
                  {pillText}
                </text>
              </g>
            </g>
          )
        })}

        {/* Outgoing edges */}
        {visibleOut.map((node, idx) => {
          const key = nodeKey('out', node, idx)
          const active = hoveredKey === key || focusedKey === key
          const y1 = attachY(centerMidY, centerH, idx, visibleOut.length)
          const y2 = outStartY + idx * stepY + nodeH / 2
          const x1 = centerX + centerW
          const x2 = outX - 2
          const midX = (x1 + x2) / 2
          const midY = (y1 + y2) / 2
          const rel = humanRel(node.relType, t)
          const pillText = truncate(node.isStale ? `${rel} · ${t('устар.', 'stale')}` : rel, 20)
          const pillW = Math.min(106, Math.max(58, pillText.length * 6 + 14))
          const stroke = node.isStale ? 'var(--warn)' : active ? 'var(--focus)' : 'var(--link)'
          const marker = node.isStale ? markerStale : active ? markerActive : markerDefault

          return (
            <g key={`edge-${key}`}>
              <path
                d={bezierPath(x1, y1, x2, y2)}
                fill="none"
                stroke={stroke}
                strokeWidth={active ? 2.2 : 1.5}
                strokeDasharray={node.isStale ? '5 4' : undefined}
                markerEnd={`url(#${marker})`}
                opacity={active ? 1 : 0.85}
              >
                <title>
                  {node.isStale
                    ? `${rel} — ${t('ссылка устарела (есть более новая редакция)', 'stale link (newer revision exists)')}`
                    : rel}
                </title>
              </path>
              <g pointerEvents="none">
                <rect
                  x={midX - pillW / 2}
                  y={midY - 9}
                  width={pillW}
                  height={18}
                  rx={9}
                  fill={node.isStale ? 'var(--warn-bg)' : 'var(--surface)'}
                  stroke={node.isStale ? 'var(--warn)' : active ? 'var(--focus)' : 'var(--line)'}
                  strokeWidth={1}
                />
                <text
                  x={midX}
                  y={midY + 3.5}
                  textAnchor="middle"
                  fontSize={9.5}
                  fontWeight={600}
                  fill={node.isStale ? 'var(--warn)' : active ? 'var(--link)' : 'var(--subtle)'}
                >
                  {pillText}
                </text>
              </g>
            </g>
          )
        })}

        {/* Empty side hint */}
        {incoming.length === 0 && (
          <text
            x={inX + nodeW / 2}
            y={centerMidY + 4}
            textAnchor="middle"
            fontSize={11.5}
            fill="var(--subtle)"
          >
            {t('Нет входящих', 'No incoming links')}
          </text>
        )}
        {outgoing.length === 0 && (
          <text
            x={outX + nodeW / 2}
            y={centerMidY + 4}
            textAnchor="middle"
            fontSize={11.5}
            fill="var(--subtle)"
          >
            {t('Нет исходящих', 'No outgoing links')}
          </text>
        )}

        {/* Incoming nodes */}
        {visibleIn.map((node, idx) => {
          const key = nodeKey('in', node, idx)
          const active = hoveredKey === key || focusedKey === key
          const focused = focusedKey === key
          const y = inStartY + idx * stepY
          const title = safeTitle(node.title, node.kind, t)
          const kindLabel = humanKind(node.kind, t)
          const rel = humanRel(node.relType, t)
          const tooltip = [
            title,
            `${kindLabel} · v${node.rev}`,
            `${t('Связь', 'Relation')}: ${rel}`,
            node.isStale ? t('Устаревшая ссылка', 'Stale link') : null,
            node.rationale || null,
          ].filter(Boolean).join('\n')

          return (
            <g
              key={key}
              role="button"
              tabIndex={0}
              aria-label={`${title} (${kindLabel}, v${node.rev}, ${rel}${node.isStale ? `, ${t('устарело', 'stale')}` : ''})`}
              transform={`translate(${inX}, ${y})`}
              style={{ cursor: 'pointer', outline: 'none' }}
              onClick={() => onSelectNode(node.entityId, node.rev, node.relType)}
              onKeyDown={e => handleNodeKey(e, node)}
              onMouseEnter={() => setHoveredKey(key)}
              onMouseLeave={() => setHoveredKey(prev => (prev === key ? null : prev))}
              onFocus={() => setFocusedKey(key)}
              onBlur={() => setFocusedKey(prev => (prev === key ? null : prev))}
            >
              <title>{tooltip}</title>
              {focused && (
                <rect x={-3} y={-3} width={nodeW + 6} height={nodeH + 6} rx={11} fill="none" stroke="var(--focus)" strokeWidth={2} />
              )}
              <rect
                width={nodeW}
                height={nodeH}
                rx={8}
                fill={active ? 'var(--selection)' : 'var(--surface)'}
                stroke={node.isStale ? 'var(--warn)' : active ? 'var(--focus)' : 'var(--line)'}
                strokeWidth={node.isStale ? 1.5 : 1}
              />
              <text x={12} y={21} fontSize={12.5} fontWeight={650} fill="var(--ink)">
                {truncate(title, 26)}
              </text>
              <text x={12} y={42} fontSize={10.5} fontWeight={500} fill="var(--subtle)">
                {truncate(kindLabel, 20)}
              </text>
              <text
                x={nodeW - 12}
                y={42}
                textAnchor="end"
                fontSize={10.5}
                fontWeight={650}
                fill={node.isStale ? 'var(--warn)' : 'var(--link)'}
              >
                v{node.rev}
              </text>
            </g>
          )
        })}

        {/* Current entity node */}
        <g transform={`translate(${centerX}, ${centerY})`} aria-label={`${t('Текущая сущность', 'Current entity')}: ${currentDisplayTitle} (${currentKindLabel}, v${current.rev})`}>
          <title>{`${currentDisplayTitle}\n${currentKindLabel} · v${current.rev}`}</title>
          <rect
            width={centerW}
            height={centerH}
            rx={10}
            fill="var(--selection)"
            stroke="var(--focus)"
            strokeWidth={2}
          />
          <text x={14} y={24} fontSize={10.5} fontWeight={650} fill="var(--link)">
            {truncate(currentKindLabel.toUpperCase(), 24)}
          </text>
          <text x={centerW - 14} y={24} textAnchor="end" fontSize={11} fontWeight={700} fill="var(--link)">
            v{current.rev}
          </text>
          <text x={14} y={50} fontSize={13.5} fontWeight={700} fill="var(--ink)">
            {truncate(currentDisplayTitle, 24)}
          </text>
          {currentDisplayTitle.length > 24 && (
            <text x={14} y={69} fontSize={12} fontWeight={600} fill="var(--ink)">
              {truncate(currentDisplayTitle.slice(24).trimStart(), 27)}
            </text>
          )}
        </g>

        {/* Outgoing nodes */}
        {visibleOut.map((node, idx) => {
          const key = nodeKey('out', node, idx)
          const active = hoveredKey === key || focusedKey === key
          const focused = focusedKey === key
          const y = outStartY + idx * stepY
          const title = safeTitle(node.title, node.kind, t)
          const kindLabel = humanKind(node.kind, t)
          const rel = humanRel(node.relType, t)
          const tooltip = [
            title,
            `${kindLabel} · v${node.rev}`,
            `${t('Связь', 'Relation')}: ${rel}`,
            node.isStale ? t('Устаревшая ссылка', 'Stale link') : null,
            node.rationale || null,
          ].filter(Boolean).join('\n')

          return (
            <g
              key={key}
              role="button"
              tabIndex={0}
              aria-label={`${title} (${kindLabel}, v${node.rev}, ${rel}${node.isStale ? `, ${t('устарело', 'stale')}` : ''})`}
              transform={`translate(${outX}, ${y})`}
              style={{ cursor: 'pointer', outline: 'none' }}
              onClick={() => onSelectNode(node.entityId, node.rev, node.relType)}
              onKeyDown={e => handleNodeKey(e, node)}
              onMouseEnter={() => setHoveredKey(key)}
              onMouseLeave={() => setHoveredKey(prev => (prev === key ? null : prev))}
              onFocus={() => setFocusedKey(key)}
              onBlur={() => setFocusedKey(prev => (prev === key ? null : prev))}
            >
              <title>{tooltip}</title>
              {focused && (
                <rect x={-3} y={-3} width={nodeW + 6} height={nodeH + 6} rx={11} fill="none" stroke="var(--focus)" strokeWidth={2} />
              )}
              <rect
                width={nodeW}
                height={nodeH}
                rx={8}
                fill={active ? 'var(--selection)' : 'var(--surface)'}
                stroke={node.isStale ? 'var(--warn)' : active ? 'var(--focus)' : 'var(--line)'}
                strokeWidth={node.isStale ? 1.5 : 1}
              />
              <text x={12} y={21} fontSize={12.5} fontWeight={650} fill="var(--ink)">
                {truncate(title, 26)}
              </text>
              <text x={12} y={42} fontSize={10.5} fontWeight={500} fill="var(--subtle)">
                {truncate(kindLabel, 20)}
              </text>
              <text
                x={nodeW - 12}
                y={42}
                textAnchor="end"
                fontSize={10.5}
                fontWeight={650}
                fill={node.isStale ? 'var(--warn)' : 'var(--link)'}
              >
                v{node.rev}
              </text>
            </g>
          )
        })}

        {/* Overflow toggles */}
        {(hiddenIn > 0 || canCollapseIn) && (
          <g
            role="button"
            tabIndex={0}
            aria-label={hiddenIn > 0 ? t(`Показать ещё ${hiddenIn} входящих`, `Show ${hiddenIn} more incoming`) : t('Свернуть входящие', 'Collapse incoming')}
            transform={`translate(${inX}, ${topPad + bodyH + 8})`}
            style={{ cursor: 'pointer', outline: 'none' }}
            onClick={() => setExpandedIn(v => !v)}
            onKeyDown={e => handleToggleKey(e, () => setExpandedIn(v => !v))}
            onFocus={() => setFocusedKey('toggle-in')}
            onBlur={() => setFocusedKey(prev => (prev === 'toggle-in' ? null : prev))}
          >
            {focusedKey === 'toggle-in' && (
              <rect x={-3} y={-3} width={nodeW + 6} height={32} rx={9} fill="none" stroke="var(--focus)" strokeWidth={2} />
            )}
            <rect width={nodeW} height={26} rx={6} fill="var(--raised)" stroke={focusedKey === 'toggle-in' ? 'var(--focus)' : 'var(--line)'} strokeWidth={1} />
            <text x={nodeW / 2} y={17} textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--link)">
              {hiddenIn > 0 ? t(`+${hiddenIn} ещё`, `+${hiddenIn} more`) : t('Свернуть', 'Collapse')}
            </text>
          </g>
        )}

        {(hiddenOut > 0 || canCollapseOut) && (
          <g
            role="button"
            tabIndex={0}
            aria-label={hiddenOut > 0 ? t(`Показать ещё ${hiddenOut} исходящих`, `Show ${hiddenOut} more outgoing`) : t('Свернуть исходящие', 'Collapse outgoing')}
            transform={`translate(${outX}, ${topPad + bodyH + 8})`}
            style={{ cursor: 'pointer', outline: 'none' }}
            onClick={() => setExpandedOut(v => !v)}
            onKeyDown={e => handleToggleKey(e, () => setExpandedOut(v => !v))}
            onFocus={() => setFocusedKey('toggle-out')}
            onBlur={() => setFocusedKey(prev => (prev === 'toggle-out' ? null : prev))}
          >
            {focusedKey === 'toggle-out' && (
              <rect x={-3} y={-3} width={nodeW + 6} height={32} rx={9} fill="none" stroke="var(--focus)" strokeWidth={2} />
            )}
            <rect width={nodeW} height={26} rx={6} fill="var(--raised)" stroke={focusedKey === 'toggle-out' ? 'var(--focus)' : 'var(--line)'} strokeWidth={1} />
            <text x={nodeW / 2} y={17} textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--link)">
              {hiddenOut > 0 ? t(`+${hiddenOut} ещё`, `+${hiddenOut} more`) : t('Свернуть', 'Collapse')}
            </text>
          </g>
        )}
      </svg>
    </div>
  )
}
