import type { ReactNode } from 'react'


type Edit = { before?: string; after?: string }

// LCS over complete tokens; bound memory and preserve every token on large inputs.
export function alignTokens(before: string[], after: string[]): Edit[] {
  const result: Edit[] = []
  let prefix = 0, suffix = 0
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) {
    result.push({ before: before[prefix], after: after[prefix] }); prefix++
  }
  while (suffix < before.length - prefix && suffix < after.length - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++
  const a = before.slice(prefix, before.length - suffix), b = after.slice(prefix, after.length - suffix)
  if ((a.length + 1) * (b.length + 1) > 2_000_000) {
    // Unique common anchors preserve unchanged blocks in large revisions.
    const counts = new Map<string, number>(), positions = new Map<string, number>()
    for (const token of a) counts.set(token, (counts.get(token) ?? 0) + 1)
    b.forEach((token, i) => positions.set(token, positions.has(token) ? -1 : i))
    let ai = 0, bi = 0
    for (let i = 0; i < a.length; i++) {
      const j = positions.get(a[i]) ?? -1
      if (counts.get(a[i]) !== 1 || j < bi) continue
      for (const edit of alignTokens(a.slice(ai, i), b.slice(bi, j))) result.push(edit)
      result.push({ before: a[i], after: b[j] })
      ai = i + 1; bi = j + 1
    }
    // No remaining anchor: retain the entire unmatched range in each column.
    for (const token of a.slice(ai)) result.push({ before: token })
    for (const token of b.slice(bi)) result.push({ after: token })
  } else {
    const width = b.length + 1, dp = new Uint32Array((a.length + 1) * width)
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
      dp[i * width + j] = a[i] === b[j] ? 1 + dp[(i + 1) * width + j + 1] : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1])
    }
    let i = 0, j = 0
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) { result.push({ before: a[i], after: b[j] }); i++; j++ }
      else if (i < a.length && (j === b.length || dp[(i + 1) * width + j] >= dp[i * width + j + 1])) result.push({ before: a[i++] })
      else result.push({ after: b[j++] })
    }
  }
  for (let i = before.length - suffix; i < before.length; i++) result.push({ before: before[i], after: before[i] })
  return result
}

const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []
const words = (text: string) => text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? []

function alignChangedLines(before: string[], after: string[]): Edit[] {
  if (!before.length) return after.map(line => ({ after: line }))
  if (!after.length) return before.map(line => ({ before: line }))
  if (before.length === 1 && after.length === 1) return [{ before: before[0], after: after[0] }]
  if (before.length * after.length > 100_000) return [...before.map(line => ({ before: line })), ...after.map(line => ({ after: line }))]
  const vocabulary = (line: string) => new Set(line.toLocaleLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])
  const a = before.map(vocabulary), b = after.map(vocabulary)
  const width = after.length + 1
  const scores = new Float64Array((before.length + 1) * width)
  const matches = new Float64Array(before.length * after.length)
  for (let i = before.length - 1; i >= 0; i--) for (let j = after.length - 1; j >= 0; j--) {
    const shared = [...a[i]].filter(word => b[j].has(word)).length
    const similarity = 2 * shared / Math.max(1, a[i].size + b[j].size)
    const score = similarity >= 0.3 ? similarity : 0
    matches[i * after.length + j] = score
    scores[i * width + j] = Math.max(scores[(i + 1) * width + j], scores[i * width + j + 1], score ? score + scores[(i + 1) * width + j + 1] : 0)
  }
  const result: Edit[] = []
  let i = 0, j = 0
  while (i < before.length || j < after.length) {
    const score = i < before.length && j < after.length ? matches[i * after.length + j] : 0
    if (score && scores[i * width + j] === score + scores[(i + 1) * width + j + 1]) {
      result.push({ before: before[i++], after: after[j++] })
    } else if (i < before.length && (j === after.length || scores[(i + 1) * width + j] >= scores[i * width + j + 1])) {
      result.push({ before: before[i++] })
    } else result.push({ after: after[j++] })
  }
  return result
}

export function DiffText({ before, after, beforeLabel = 'Было', afterLabel = 'Стало' }: { before: string; after: string; beforeLabel?: string; afterLabel?: string }) {
  const rows: { before: ReactNode; after: ReactNode }[] = []
  let removed: string[] = [], added: string[] = []
  function flush() {
    for (const row of alignChangedLines(removed, added)) {
      const changes = alignTokens(words(row.before ?? ''), words(row.after ?? ''))
      rows.push({
        before: changes.map((e, k) => e.before === undefined ? null : <span key={k} className={e.after === undefined ? 'ir-deleted' : undefined}>{e.before}</span>),
        after: changes.map((e, k) => e.after === undefined ? null : <span key={k} className={e.before === undefined ? 'ir-added' : undefined}>{e.after}</span>),
      })
    }
    removed = []; added = []
  }
  for (const edit of alignTokens(lines(before), lines(after))) {
    if (edit.before !== undefined && edit.after !== undefined) { flush(); rows.push({ before: edit.before, after: edit.after }) }
    else if (edit.before !== undefined) removed.push(edit.before)
    else if (edit.after !== undefined) added.push(edit.after)
  }
  flush()
  return <div className="ir-diff"><strong>{beforeLabel}</strong><strong>{afterLabel}</strong>{rows.map((row, i) => <div className="ir-diff-row" key={i}><div className="ir-diff-before">{row.before}</div><div className="ir-diff-after">{row.after}</div></div>)}</div>
}
