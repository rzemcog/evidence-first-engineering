import { usePreferences } from './preferences'

const labels: Record<string, [string, string]> = {
  title: ['Название', 'Title'], name: ['Название', 'Name'], term: ['Термин', 'Term'],
  key: ['Код', 'Key'], category: ['Категория', 'Category'], categories: ['Категории', 'Categories'],
  reason: ['Причина', 'Reason'], basis_intent: ['Основание', 'Basis intent'],
  decided_without_human: ['Принято автономно', 'Decided autonomously'],
  idea_status: ['Статус идеи', 'Idea status'],
  text: ['Текст', 'Text'], statement: ['Формулировка', 'Statement'], description: ['Описание', 'Description'],
  definition: ['Определение', 'Definition'], rationale: ['Обоснование', 'Rationale'],
  criteria: ['Критерии', 'Criteria'], acceptance_criteria: ['Критерии приёмки', 'Acceptance criteria'],
  constraints: ['Ограничения', 'Constraints'], requirements: ['Требования', 'Requirements'],
  source: ['Источник', 'Source'], evidence: ['Свидетельства', 'Evidence'],
  status: ['Статус', 'Status'], result: ['Результат', 'Result'], notes: ['Примечания', 'Notes'],
  alternatives: ['Альтернативы', 'Alternatives'], consequences: ['Последствия', 'Consequences'],
  scope: ['Область действия', 'Scope'], value: ['Значение', 'Value'],
  checks: ['Проверки', 'Checks'], claim: ['Утверждение', 'Claim'], enforcement: ['Механизм обеспечения', 'Enforcement'],
  failure: ['Сбой', 'Failure'], response: ['Реакция', 'Response'],
}
const HIDDEN_SERVICE_KEYS = new Set([
  'record_type',
  'normative_status',
  'public_key',
  'key',
  'work_status',
  'source_status',
  'source_acceptance',
  'bootstrap_variant',
  'pending_g2_owner_approval',
  'pending_owner_approval',
  'efe_commits',
  'verified_suites',
  'authority_model_two_axis_audit',
  'owner_chat_confirmed_items',
  'schema_split_justification',
  'packages_implemented',
  'remaining_human_gates',
  'decided_without_human',
])
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function isScalar(value: unknown) {
  return value === null || typeof value !== 'object'
}
function FieldLabel({ name }: { name: string }) {
  const { t } = usePreferences()
  const label = Object.hasOwn(labels, name) ? labels[name] : undefined
  return <>{label ? t(...label) : name}</>
}
function ContentValue({ value }: { value: unknown }) {
  const { t } = usePreferences()
  if (value === null) return <span className="muted">—</span>
  if (typeof value === 'string') return value === '' ? <span className="muted">{t('Пустая строка', 'Empty string')}</span> : <div className="content-text">{value}</div>
  if (typeof value === 'boolean') return <span>{value ? t('Да', 'Yes') : t('Нет', 'No')}</span>
  if (typeof value === 'number') return <span>{String(value)}</span>
  if (Array.isArray(value)) {
    if (!value.length) return <span className="muted">{t('Пустой список', 'Empty list')}</span>
    if (value.every(isRecord)) {
      const keys = Object.keys(value[0])
      const table = keys.length > 0 && keys.length <= 4 && value.every(row => Object.keys(row).length === keys.length && keys.every(key => Object.hasOwn(row, key) && isScalar(row[key])))
      if (table) return <div className="content-table-scroll" tabIndex={0} role="region" aria-label={t('Таблица данных', 'Data table')}><table className="content-table"><thead><tr>{keys.map(key => <th key={key} scope="col"><FieldLabel name={key} /></th>)}</tr></thead><tbody>{value.map((row, i) => <tr key={i}>{keys.map(key => <td key={key}><ContentValue value={row[key]} /></td>)}</tr>)}</tbody></table></div>
      return <ol className="content-cards">{value.map((row, i) => <li key={i}><StructuredFields value={row} /></li>)}</ol>
    }
    return <ul className="content-list">{value.map((item, i) => <li key={i}><ContentValue value={item} /></li>)}</ul>
  }
  if (isRecord(value)) return <StructuredFields value={value} />
  return <span className="muted">{t('Нет значения', 'No value')}</span>
}
export function hasVisibleStructuredFields(
  value: Record<string, unknown>,
  hideServiceKeys = true,
  excludeKeys?: readonly string[],
): boolean {
  const excluded = excludeKeys ? new Set(excludeKeys) : null
  return Object.keys(value).some(
    key => (!hideServiceKeys || !HIDDEN_SERVICE_KEYS.has(key)) && (!excluded || !excluded.has(key)),
  )
}
export function StructuredFields({
  value,
  hideServiceKeys = true,
  excludeKeys,
}: {
  value: Record<string, unknown>
  hideServiceKeys?: boolean
  excludeKeys?: readonly string[]
}) {
  const { t } = usePreferences()
  const excluded = excludeKeys ? new Set(excludeKeys) : null
  const entries = Object.entries(value).filter(
    ([key]) => (!hideServiceKeys || !HIDDEN_SERVICE_KEYS.has(key)) && (!excluded || !excluded.has(key)),
  )
  return entries.length ? <dl className="fields structured-fields">{entries.map(([key, data]) =>
    <div key={key}><dt><FieldLabel name={key} /></dt><dd><ContentValue value={data} /></dd></div>)}</dl> : <p className="muted">{t('Нет данных', 'No data')}</p>
}
