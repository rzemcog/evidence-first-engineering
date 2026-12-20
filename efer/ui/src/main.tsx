import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { Tabs } from '@base-ui/react/tabs'
import {
  LayoutDashboard,
  List,
  Target,
  Lightbulb,
  ClipboardList,
  Scale,
  ListChecks,
  Shield,
  CheckSquare,
  BookOpen,
  Database,
  GitBranch,
  History,
  ShieldCheck,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Clock,
  ExternalLink,
  ArrowLeft,
  AlertTriangle,
} from 'lucide-react'
import { Input } from './components/ui/input'
import { OverviewVisuals, OVERVIEW_GROUP_DEFS } from './components/OverviewVisuals'
import { EntityGraph, type GraphNode } from './components/EntityGraph'
import { QuickSearch, type QuickSearchItem } from './components/QuickSearch'
import { TechnicalInspector, type TechnicalInspectorExtraField } from './components/TechnicalInspector'
import { PreferencesProvider, usePreferences } from './preferences'
import { DiffText } from './DiffText'
import { StructuredFields } from './StructuredFields'
import './index.css'
import './style.css'

type Project = { id: string; name: string }
type Entity = {
  id: string
  kind: string
  head_rev: number
  approved_rev: number | null
  normative_status: string | null
  normative_force?: string | null
}
type Link = { target_id: string; target_rev: number; rel_type: string; rationale?: string | null }
type Summary = { rev: number; digest: string; normative_status: string | null }
type Revision = Summary & {
  project_id: string
  entity_id: string
  kind: string
  base_rev: number
  content: Record<string, unknown>
  provenance: Record<string, unknown>
  links: Link[]
}
type ApprovalEvent = {
  event_id: string
  rev: number
  digest?: string
  approval_kind: string
  channel: string
  asserted_by: string
  reason: string | null
  revoked: boolean
  revokes_event_id: string | null
  created_at: string
}
type Detail = {
  latest: Revision
  approved: Revision | null
  approval: { rev: number; digest: string; asserted_by: string } | null
  approval_events?: ApprovalEvent[]
  has_unapproved_draft?: boolean
  normative_force?: string | null
}
type ReverseTraceEntry = {
  entity_id: string
  rev: number
  kind: string
  rel_type: string
  rationale: string | null
  depth: number
  pinned_target_rev: number
  is_stale: boolean
}
type ReverseTrace = {
  target: { entity_id: string; rev: number; kind: string }
  head_rev: number
  is_target_stale: boolean
  max_depth: number
  dependents: ReverseTraceEntry[]
}
type ImpactEntry = {
  entity_id: string
  rev: number
  kind: string
  rel_type: string
  rationale: string | null
  pinned_target_rev: number
}
type EntityImpact = {
  impact_kind: string
  entity_id: string
  kind: string
  head_rev: number
  stale_dependents: ImpactEntry[]
  current_dependents: ImpactEntry[]
}
type TaskAttempt = {
  attempt_no: number
  current_state: string
  task_rev: number
  event_count: number
  last_event_at: string
}
type TaskEventItem = {
  event_id: string
  task_rev: number
  attempt_no: number
  state: string
  reason: string | null
  created_at: string
}
type TaskEvents = {
  task_id: string
  head_rev: number
  current_state: string | null
  current_attempt_no: number | null
  attempts: TaskAttempt[]
  events: TaskEventItem[]
}
type TaskObligation = {
  obligation_id: string | null
  criterion_ref: string | null
  category: string
  status: string
  matched_entities: { entity_id: string; kind: string; rev: number; stale: boolean }[]
  basis: { policy_id: string; policy_rev: number }
}
type TaskObligations = {
  task_id: string
  task_rev: number
  categories: string[]
  policy: { entity_id: string; rev: number; approved_rev: number | null } | null
  task_state: string | null
  obligations: TaskObligation[]
}
type ChainNode = {
  entity_id: string
  kind: string
  rev: number
  head_rev: number
  stale: boolean
  normative_status: string | null
  criterion_ref: string | null
  title: string
}
type EvidenceChain = {
  task_id: string
  task_rev: number
  has_stale: boolean
  obligations: ChainNode[]
  check_actions: ChainNode[]
  check_results: ChainNode[]
  evidence: ChainNode[]
  nodes: ChainNode[]
}
type Resource<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'error'; error: string }
type Check = {
  integrity: 'pass' | 'fail'
  findings: { code: string; entity_id: string; rev?: number; target_id?: string }[]
  term_impacts: {
    entity_id: string
    rev: number
    term_id: string
    pinned_rev: number
    latest_term_rev: number
    is_latest: boolean
    is_approved: boolean
  }[]
  open_conflicts?: { entity_id: string; rev: number; title: string; resolution_status: string | null; links?: Link[] }[]
  revisions_checked: number
}
type Translate = (ru: string, en: string) => string

const kinds: Record<string, [string, string]> = {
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
  evidence_obligation: ['Обязательство по свидетельству', 'Evidence obligation'],
}

const relLabels: Record<string, [string, string]> = {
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

const approvalKinds: Record<string, [string, string]> = {
  normative_approval: ['Нормативное утверждение', 'Normative approval'],
  technical_verification: ['Техническая верификация', 'Technical verification'],
  semantic_check: ['Семантическая проверка', 'Semantic check'],
  user_acceptance: ['Пользовательская приёмка', 'User acceptance'],
  risk_acceptance: ['Принятие риска', 'Risk acceptance'],
  deferral: ['Отсрочка', 'Deferral'],
  conflict_resolution: ['Разрешение конфликта', 'Conflict resolution'],
  revocation: ['Отзыв', 'Revocation'],
  withdrawal: ['Прекращение нормативной силы', 'Withdrawal'],
}

const statuses: Record<string, [string, string]> = {
  approved: ['Утверждено', 'Approved'],
  draft: ['Черновик', 'Draft'],
  proposed: ['Предложено', 'Proposed'],
  rejected: ['Отклонено', 'Rejected'],
  superseded: ['Заменено', 'Superseded'],
  retired: ['Выведено из действия', 'Retired'],
  candidate: ['Кандидат', 'Candidate'],
  active: ['Действует', 'Active'],
  informational: ['Информационный', 'Informational'],
  withdrawn: ['Отозвано', 'Withdrawn'],
}

const obligationStatuses: Record<string, { label: [string, string]; tone: string }> = {
  satisfied: { label: ['Выполнено', 'Satisfied'], tone: 'approved' },
  missing: { label: ['Отсутствует', 'Missing'], tone: 'danger' },
  stale: { label: ['Устарело', 'Stale'], tone: 'warning' },
  paused_policy_change: { label: ['Пауза (политика)', 'Paused (policy)'], tone: 'warning' },
}

const kindLabel = (t: Translate, kind: string) => (kinds[kind] ? t(...kinds[kind]) : kind.replace(/_/g, ' '))
const relLabel = (t: Translate, rel: string) => (relLabels[rel] ? t(...relLabels[rel]) : rel.replace(/_/g, ' '))
const approvalKindLabel = (t: Translate, kind: string) => (approvalKinds[kind] ? t(...approvalKinds[kind]) : kind)
const statusLabel = (t: Translate, status: string | null) =>
  status === null ? t('Не задан', 'Unspecified') : statuses[status] ? t(...statuses[status]) : status
const isPendingApproval = (item: Entity) => item.approved_rev === null || item.head_rev > item.approved_rev
const entityPath = (project: string, entity?: string) =>
  '/projects/' + encodeURIComponent(project) + '/entities' + (entity ? '/' + encodeURIComponent(entity) : '')

type NavSectionDef = {
  readonly id: string
  readonly label: readonly [string, string]
  readonly icon: typeof LayoutDashboard
  readonly kinds?: readonly string[]
  readonly pendingOnly?: boolean
}

const navGroups = [
  {
    id: 'main',
    label: ['Главное', 'Main'] as const,
    collapsible: false,
    items: [
      { id: 'overview', label: ['Обзор', 'Overview'] as const, icon: LayoutDashboard },
      { id: 'goals', label: ['Цели и задачи', 'Goals & tasks'] as const, icon: Target, kinds: ['intent', 'task'] as const },
      { id: 'pending', label: ['Ожидают утверждения', 'Pending approval'] as const, icon: Clock, pendingOnly: true },
    ],
  },
  {
    id: 'decisions-rules',
    label: ['Решения и правила', 'Decisions & rules'] as const,
    collapsible: false,
    items: [
      { id: 'decisions', label: ['Решения', 'Decisions'] as const, icon: Scale, kinds: ['decision'] as const },
      { id: 'policies', label: ['Политики', 'Policies'] as const, icon: Shield, kinds: ['policy'] as const },
      { id: 'requirements', label: ['Требования', 'Requirements'] as const, icon: ClipboardList, kinds: ['requirement'] as const },
      { id: 'criteria', label: ['Критерии', 'Criteria'] as const, icon: CheckSquare, kinds: ['acceptance_criterion', 'evidence_obligation'] as const },
      { id: 'ideas', label: ['Идеи', 'Ideas'] as const, icon: Lightbulb, kinds: ['idea'] as const },
    ],
  },
  {
    id: 'audit',
    label: ['Справочник и аудит', 'Reference & audit'] as const,
    collapsible: true,
    items: [
      { id: 'glossary', label: ['Словарь', 'Glossary'] as const, icon: BookOpen, kinds: ['term'] as const },
      {
        id: 'sources',
        label: ['Источники и проверки', 'Sources & checks'] as const,
        icon: Database,
        kinds: ['source', 'evidence_ref', 'evidence', 'check_action', 'check_result'] as const,
      },
      { id: 'checks', label: ['Проверки', 'Checks'] as const, icon: ShieldCheck },
    ],
  },
] as const

const legacySections: readonly NavSectionDef[] = [
  { id: 'registry', label: ['Реестр', 'Registry'], icon: List },
  { id: 'intents', label: ['Намерения', 'Intents'], icon: Target, kinds: ['intent'] },
  { id: 'tasks', label: ['Задачи', 'Tasks'], icon: ListChecks, kinds: ['task'] },
  { id: 'traceability', label: ['Трассировка', 'Traceability'], icon: GitBranch },
  { id: 'history', label: ['История', 'History'], icon: History },
]

const primarySections: readonly NavSectionDef[] = navGroups.flatMap(g => g.items as readonly NavSectionDef[])
const allSections: readonly NavSectionDef[] = [...primarySections, ...legacySections]
const auditViewIds = new Set<string>(navGroups[2].items.map(item => item.id))

type Section = NavSectionDef
type View = string
type TraceContext = { from?: string; fromView?: View; rel?: string }
type ParsedFrom = { entity: string; rev: number }

function parseFrom(raw: string | undefined | null): ParsedFrom | null {
  if (!raw) return null
  const idx = raw.lastIndexOf('@')
  if (idx <= 0) return null
  const entity = raw.slice(0, idx)
  const rev = Number(raw.slice(idx + 1))
  if (!entity || !Number.isSafeInteger(rev) || rev <= 0) return null
  return { entity, rev }
}

const href = (project: string, entity?: string, rev?: number, view?: View, trace?: TraceContext) => {
  const base = '#/' + [project, entity, rev].filter(v => v !== undefined).map(v => encodeURIComponent(String(v))).join('/')
  const params = new URLSearchParams()
  if (view) params.set('view', view)
  if (trace?.from) params.set('from', trace.from)
  if (trace?.fromView) params.set('from_view', trace.fromView)
  if (trace?.rel) params.set('rel', trace.rel)
  const qs = params.toString()
  return qs ? base + '?' + qs : base
}

function useRoute() {
  const [hash, setHash] = useState(location.hash)
  useEffect(() => {
    const update = () => setHash(location.hash)
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])
  const [path, query] = hash.replace(/^#\/?/, '').split('?')
  const parts = path.split('/')
  const revision = Number(parts[2])
  const params = new URLSearchParams(query)
  const requested = params.get('view')
  const fromViewRaw = params.get('from_view')
  const view = allSections.find(s => s.id === requested)?.id ?? (parts[1] ? 'registry' : 'overview')
  const fromView = allSections.find(s => s.id === fromViewRaw)?.id
  const fromRaw = params.get('from') || ''
  const parsedFrom = parseFrom(fromRaw)
  const rel = params.get('rel') || ''
  return {
    project: parts[0] || '',
    entity: parts[1] || '',
    rev: Number.isSafeInteger(revision) && revision > 0 ? revision : undefined,
    view,
    trace: {
      from: parsedFrom ? `${parsedFrom.entity}@${parsedFrom.rev}` : undefined,
      fromView,
      rel: rel || undefined,
    } as TraceContext,
    parsedFrom,
  }
}

async function readJson<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal, headers: { Accept: 'application/json' } })
  if (!response.ok) throw new Error('HTTP ' + response.status)
  return (await response.json()) as T
}

function createProjectCache(project: string) {
  const controller = new AbortController()
  const entries = new Map<string, Promise<unknown>>()
  const prefix = entityPath(project) + '/'
  return {
    read<T>(path: string): Promise<T> {
      if (!path.startsWith(prefix)) return Promise.reject(new Error('Invalid project path'))
      let entry = entries.get(path)
      if (!entry) {
        entry = readJson(path, controller.signal).catch(error => {
          entries.delete(path)
          throw error
        })
        entries.set(path, entry)
      }
      return entry as Promise<T>
    },
    dispose() {
      controller.abort()
      entries.clear()
    },
  }
}

const ProjectCache = createContext<ReturnType<typeof createProjectCache> | null>(null)

function useResource<T>(path: string): Resource<T> {
  const cache = useContext(ProjectCache)
  const [result, setResult] = useState<{ path: string; data: Resource<T> }>({ path, data: { state: 'loading' } })
  useEffect(() => {
    const controller = new AbortController()
    setResult({ path, data: { state: 'loading' } })
    const shared = cache && /\/entities\/[^/]+(?:\/revisions(?:\/\d+)?)?$/.test(path)
    const pending = shared ? cache.read<T>(path) : readJson<T>(path, controller.signal)
    pending.then(
      value => {
        if (!controller.signal.aborted) setResult({ path, data: { state: 'ready', value } })
      },
      error => {
        if (!controller.signal.aborted) {
          setResult({ path, data: { state: 'error', error: error instanceof Error ? error.message : String(error) } })
        }
      },
    )
    return () => controller.abort()
  }, [path, cache])
  return result.path === path ? result.data : { state: 'loading' }
}

function State<T>({ resource, children }: { resource: Resource<T>; children: (value: T) => ReactNode }) {
  const { t } = usePreferences()
  if (resource.state === 'loading') return <p role="status" className="notice">{t('Загрузка…', 'Loading…')}</p>
  if (resource.state === 'error') {
    return (
      <p role="alert" className="notice error">
        {t('Не удалось загрузить данные', 'Could not load data')}: {resource.error}
      </p>
    )
  }
  return <>{children(resource.value)}</>
}

function Badge({ children, tone = '' }: { children: ReactNode; tone?: string }) {
  return <span className={'badge ' + tone}>{children}</span>
}

function titleOf(revision: Revision): string {
  for (const field of ['title', 'name', 'term', 'text', 'statement', 'description']) {
    const value = revision.content[field]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function keyOf(revision: Revision): string | null {
  const value = revision.content['key']
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function viewForKind(kind: string): View {
  for (const s of primarySections) {
    if (s.kinds && s.kinds.includes(kind)) return s.id
  }
  return 'registry'
}

function Settings() {
  const { t, language, theme, setLanguage, setTheme } = usePreferences()
  return (
    <div className="settings">
      <label className="sr-only" htmlFor="language">{t('Язык', 'Language')}</label>
      <select id="language" value={language} onChange={event => setLanguage(event.target.value === 'en' ? 'en' : 'ru')}>
        <option value="ru">Русский</option>
        <option value="en">English</option>
      </select>
      <label className="sr-only" htmlFor="theme">{t('Тема', 'Theme')}</label>
      <select
        id="theme"
        value={theme}
        onChange={event =>
          setTheme(event.target.value === 'light' ? 'light' : event.target.value === 'dark' ? 'dark' : 'system')
        }
      >
        <option value="system">{t('Системная', 'System')}</option>
        <option value="light">{t('Светлая', 'Light')}</option>
        <option value="dark">{t('Тёмная', 'Dark')}</option>
      </select>
    </div>
  )
}

type HeaderSearchState = {
  projectId: string
  items: QuickSearchItem[]
  pendingCount: number
  checksCount: number
}

const EMPTY_SEARCH_STATE: HeaderSearchState = {
  projectId: '',
  items: [],
  pendingCount: 0,
  checksCount: 0,
}

function App() {
  const { t } = usePreferences()
  const route = useRoute()
  const projects = useResource<Project[]>('/projects')
  const [searchState, setSearchState] = useState<HeaderSearchState>(EMPTY_SEARCH_STATE)

  const currentProjectId =
    projects.state === 'ready'
      ? (projects.value.find(p => p.id === route.project) ?? (!route.project ? projects.value[0] : undefined))?.id
      : undefined
  const ownerHref = currentProjectId ? '/owner?project_id=' + encodeURIComponent(currentProjectId) : '/owner'
  const activeSearch = searchState.projectId === (currentProjectId ?? '') ? searchState : EMPTY_SEARCH_STATE

  const handleSearchData = useCallback((next: HeaderSearchState) => {
    setSearchState(next)
  }, [])

  return (
    <>
      <header className="top">
        <div className="brand-group">
          <div className="brand-mark" aria-hidden="true">E</div>
          <div>
            <div className="brand">EFER <span>Registry</span></div>
            <div className="subtitle">Evidence-First Engineering</div>
          </div>
        </div>
        <div className="header-actions">
          <QuickSearch
            items={activeSearch.items}
            pendingCount={activeSearch.pendingCount}
            checksCount={activeSearch.checksCount}
            pendingHref={currentProjectId ? href(currentProjectId, undefined, undefined, 'pending') : '#'}
            checksHref={currentProjectId ? href(currentProjectId, undefined, undefined, 'checks') : '#'}
            ownerHref={ownerHref}
          />
          <a className="owner-link" href={ownerHref}>
            <ExternalLink size={14} aria-hidden="true" />
            <span>{t('Консоль владельца', 'Owner console')}</span>
          </a>
          <Badge tone="neutral">{t('Экспериментальный · чтение', 'Experimental · read only')}</Badge>
          <Settings />
        </div>
      </header>
      <main>
        <State resource={projects}>
          {items => {
            const current = items.find(p => p.id === route.project) ?? (!route.project ? items[0] : undefined)
            return (
              <>
                <div className="project-bar">
                  <label htmlFor="project">{t('Проект', 'Project')}</label>
                  <select
                    id="project"
                    value={current?.id ?? ''}
                    onChange={event => {
                      location.hash = href(event.target.value, undefined, undefined, route.view)
                    }}
                  >
                    {!current && <option value="">{t('Выберите проект', 'Select a project')}</option>}
                    {items.map(p => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </div>
                {!items.length ? (
                  <p className="notice">{t('В реестре ещё нет проектов.', 'No projects in the registry yet.')}</p>
                ) : !current ? (
                  <p role="alert" className="notice error">{t('Проект не найден.', 'Project not found.')}</p>
                ) : (
                  <ProjectWorkspace
                    key={current.id}
                    project={current}
                    view={route.view}
                    entity={route.project === current.id ? route.entity : ''}
                    rev={route.project === current.id ? route.rev : undefined}
                    trace={route.trace}
                    parsedFrom={route.parsedFrom}
                    onSearchData={handleSearchData}
                  />
                )}
              </>
            )
          }}
        </State>
      </main>
    </>
  )
}

function ProjectWorkspace({
  project,
  view,
  entity,
  rev,
  trace,
  parsedFrom,
  onSearchData,
}: {
  project: Project
  view: View
  entity: string
  rev?: number
  trace: TraceContext
  parsedFrom: ParsedFrom | null
  onSearchData: (next: HeaderSearchState) => void
}) {
  const cache = useMemo(() => createProjectCache(project.id), [project.id])
  useEffect(() => () => cache.dispose(), [cache])
  return (
    <ProjectCache.Provider value={cache}>
      <ProjectContent
        project={project}
        view={view}
        entity={entity}
        rev={rev}
        trace={trace}
        parsedFrom={parsedFrom}
        onSearchData={onSearchData}
      />
    </ProjectCache.Provider>
  )
}

function ProjectContent({
  project,
  view,
  entity,
  rev,
  trace,
  parsedFrom,
  onSearchData,
}: {
  project: Project
  view: View
  entity: string
  rev?: number
  trace: TraceContext
  parsedFrom: ParsedFrom | null
  onSearchData: (next: HeaderSearchState) => void
}) {
  const { t } = usePreferences()
  const cache = useContext(ProjectCache)
  const list = useResource<Entity[]>(entityPath(project.id))
  const checkRes = useResource<Check>('/projects/' + encodeURIComponent(project.id) + '/check')
  const section = allSections.find(s => s.id === view) ?? allSections[0]
  const [resolvedMeta, setResolvedMeta] = useState<Map<string, { title: string; key: string | null }>>(() => new Map())
  const [auditOpen, setAuditOpen] = useState(() => (typeof window === 'undefined' ? true : window.innerWidth > 960))

  useEffect(() => {
    if (auditViewIds.has(view)) setAuditOpen(true)
  }, [view])

  useEffect(() => {
    if (list.state !== 'ready' || !cache) return
    const entities = list.value
    const controller = new AbortController()
    let next = 0
    const updates = new Map<string, { title: string; key: string | null }>()

    async function worker() {
      while (!controller.signal.aborted && next < entities.length) {
        const item = entities[next++]
        try {
          const detail = await cache!.read<Detail>(entityPath(project.id, item.id))
          if (controller.signal.aborted) return
          updates.set(item.id, { title: titleOf(detail.latest), key: keyOf(detail.latest) })
        } catch {
          // Ignore individual failures; fallback label will be used.
        }
      }
    }

    void Promise.all(Array.from({ length: Math.min(6, entities.length) }, worker)).then(() => {
      if (!controller.signal.aborted && updates.size > 0) {
        setResolvedMeta(prev => {
          const merged = new Map(prev)
          for (const [id, meta] of updates) merged.set(id, meta)
          return merged
        })
      }
    })

    return () => controller.abort()
  }, [project.id, list, cache])

  useEffect(() => {
    const items: Entity[] = list.state === 'ready' ? list.value : []
    const pendingCount = items.filter(isPendingApproval).length
    const checksCount =
      checkRes.state === 'ready'
        ? checkRes.value.findings.length + (checkRes.value.open_conflicts?.length ?? 0)
        : 0

    const quickItems: QuickSearchItem[] = items.map(item => {
      const meta = resolvedMeta.get(item.id)
      const isWithdrawn = item.normative_force === 'withdrawn' || item.normative_status === 'withdrawn'
      const pending = isPendingApproval(item)
      const statusTone: QuickSearchItem['statusTone'] = isWithdrawn
        ? 'danger'
        : pending
          ? 'warning'
          : 'approved'
      return {
        id: item.id,
        kind: item.kind,
        kindLabel: kindLabel(t, item.kind),
        title: meta?.title || kindLabel(t, item.kind),
        key: meta?.key ?? null,
        status: item.normative_status,
        statusLabel: statusLabel(t, item.normative_status),
        statusTone,
        rev: item.head_rev,
        href: href(project.id, item.id, undefined, viewForKind(item.kind)),
        priority: pending || item.kind === 'intent' || item.kind === 'task',
      }
    })

    onSearchData({ projectId: project.id, items: quickItems, pendingCount, checksCount })
  }, [project.id, list, checkRes, resolvedMeta, t, onSearchData])

  const pendingTotal = list.state === 'ready' ? list.value.filter(isPendingApproval).length : 0

  return (
    <div className="app-shell">
      <nav className="navigation" aria-label={t('Разделы проекта', 'Project sections')}>
        <div className="nav-project">
          <small>{t('Рабочее пространство', 'Workspace')}</small>
          <strong>{project.name}</strong>
        </div>
        {navGroups.map(group => {
          if (group.collapsible) {
            return (
              <details
                key={group.id}
                className="nav-group nav-group-collapsible"
                open={auditOpen}
                onToggle={event => setAuditOpen((event.currentTarget as HTMLDetailsElement).open)}
              >
                <summary className="nav-group-summary">
                  <span>{t(group.label[0], group.label[1])}</span>
                  <ChevronDown size={14} className="nav-chevron" aria-hidden="true" />
                </summary>
                <div className="nav-group-items">
                  {group.items.map(s => (
                    <a
                      key={s.id}
                      href={href(project.id, undefined, undefined, s.id)}
                      aria-current={view === s.id ? 'page' : undefined}
                    >
                      <s.icon size={17} aria-hidden="true" />
                      <span>{t(s.label[0], s.label[1])}</span>
                    </a>
                  ))}
                </div>
              </details>
            )
          }
          return (
            <div key={group.id} className="nav-group">
              <div className="nav-group-label">{t(group.label[0], group.label[1])}</div>
              <div className="nav-group-items">
                {group.items.map(s => (
                  <a
                    key={s.id}
                    href={href(project.id, undefined, undefined, s.id)}
                    aria-current={view === s.id ? 'page' : undefined}
                  >
                    <s.icon size={17} aria-hidden="true" />
                    <span>{t(s.label[0], s.label[1])}</span>
                    {'pendingOnly' in s && s.pendingOnly && pendingTotal > 0 && (
                      <span className="nav-count" aria-label={t('Количество ожидающих', 'Pending count')}>
                        {pendingTotal}
                      </span>
                    )}
                  </a>
                ))}
              </div>
            </div>
          )
        })}
      </nav>
      <div className="section-body">
        <div className="section-heading">
          <h1>{t(section.label[0], section.label[1])}</h1>
          <p className="muted">{project.name}</p>
        </div>
        {view === 'checks' ? (
          <CheckPanel project={project.id} />
        ) : (
          <State resource={list}>
            {items =>
              view === 'overview' ? (
                <Overview project={project.id} items={items} checkRes={checkRes} />
              ) : (
                <Workspace
                  key={view}
                  project={project.id}
                  entity={entity}
                  rev={rev}
                  section={section}
                  items={items}
                  trace={trace}
                  parsedFrom={parsedFrom}
                />
              )
            }
          </State>
        )}
      </div>
    </div>
  )
}

function MiniEntityLink({ project, item, view }: { project: string; item: Entity; view: View }) {
  const { t } = usePreferences()
  const detail = useResource<Detail>(entityPath(project, item.id))
  const title = detail.state === 'ready' ? titleOf(detail.value.latest) : ''
  const isWithdrawn = item.normative_force === 'withdrawn' || item.normative_status === 'withdrawn'
  return (
    <a className="compact-item" href={href(project, item.id, undefined, view, { fromView: 'overview' })}>
      <div className="compact-item-main">
        <strong>{title || kindLabel(t, item.kind)}</strong>
        <small className="muted">
          {kindLabel(t, item.kind)} · v{item.head_rev}
          {item.approved_rev !== null ? ` · ${t('утв.', 'appr.')} v${item.approved_rev}` : ''}
        </small>
      </div>
      <div className="badges">
        <Badge tone={isWithdrawn ? 'danger' : item.approved_rev === null || item.head_rev > item.approved_rev ? 'warning' : 'approved'}>
          {isWithdrawn
            ? t('Отозвана', 'Withdrawn')
            : item.approved_rev === null
              ? t('Без утверждения', 'Unapproved')
              : item.head_rev > item.approved_rev
                ? t('Есть черновик', 'Draft ahead')
                : t('Утверждена', 'Approved')}
        </Badge>
      </div>
    </a>
  )
}

function Overview({
  project,
  items,
  checkRes,
}: {
  project: string
  items: Entity[]
  checkRes: Resource<Check>
}) {
  const { t } = usePreferences()
  const intents = items.filter(item => item.kind === 'intent')
  const tasks = items.filter(item => item.kind === 'task')
  const pending = items.filter(isPendingApproval)
  const ownerHref = '/owner?project_id=' + encodeURIComponent(project)

  const withdrawnCount = items.filter(
    item => item.normative_force === 'withdrawn' || item.normative_status === 'withdrawn',
  ).length
  const draftCount = items.filter(
    item => !(item.normative_force === 'withdrawn' || item.normative_status === 'withdrawn') && isPendingApproval(item),
  ).length
  const approvedCount = Math.max(0, items.length - withdrawnCount - draftCount)

  const checkSummary =
    checkRes.state === 'ready'
      ? {
          integrity: checkRes.value.integrity,
          revisionsChecked: checkRes.value.revisions_checked,
          findingsCount: checkRes.value.findings.length,
          conflictsCount: checkRes.value.open_conflicts?.length ?? 0,
        }
      : null

  const groups = OVERVIEW_GROUP_DEFS.map(def => ({
    id: def.id,
    label: [def.label[0], def.label[1]] as [string, string],
    count: items.filter(item => def.kinds.includes(item.kind)).length,
    href: href(project, undefined, undefined, def.targetView === 'intents' ? 'goals' : def.targetView),
  }))

  return (
    <div className="overview">
      <OverviewVisuals
        check={checkSummary}
        checkState={checkRes.state}
        statuses={{ approved: approvedCount, draft: draftCount, withdrawn: withdrawnCount }}
        groups={groups}
        t={t}
        checksHref={href(project, undefined, undefined, 'checks')}
        draftFilterHref={href(project, undefined, undefined, 'pending')}
      />

      <section className="card">
        <div className="detail-heading">
          <h2>{t('Актуальные цели и задачи', 'Current goals & tasks')}</h2>
          <div className="badges">
            <Badge tone="neutral">{intents.length} {t('цел.', 'int.')}</Badge>
            <Badge tone="neutral">{tasks.length} {t('зад.', 'tasks')}</Badge>
          </div>
        </div>
        <div className="overview-columns">
          <div>
            <div className="subhead">
              <h3>{t('Намерения', 'Intents')}</h3>
              <a href={href(project, undefined, undefined, 'goals')}>{t('Все', 'All')} →</a>
            </div>
            {intents.length ? (
              <div className="compact-list">
                {intents.slice(0, 6).map(item => (
                  <MiniEntityLink key={item.id} project={project} item={item} view="goals" />
                ))}
              </div>
            ) : (
              <p className="muted">{t('Намерения ещё не добавлены.', 'No intents yet.')}</p>
            )}
          </div>
          <div>
            <div className="subhead">
              <h3>{t('Задачи', 'Tasks')}</h3>
              <a href={href(project, undefined, undefined, 'goals')}>{t('Все', 'All')} →</a>
            </div>
            {tasks.length ? (
              <div className="compact-list">
                {tasks.slice(0, 6).map(item => (
                  <MiniEntityLink key={item.id} project={project} item={item} view="goals" />
                ))}
              </div>
            ) : (
              <p className="muted">{t('Задачи ещё не добавлены.', 'No tasks yet.')}</p>
            )}
          </div>
        </div>
      </section>

      <section className="card">
        <div className="detail-heading">
          <h2>{t('Ожидают утверждения', 'Pending approval')}</h2>
          <div className="badges">
            <Badge tone={pending.length ? 'warning' : 'approved'}>{pending.length}</Badge>
            <a className="owner-link" href={ownerHref}>
              <ExternalLink size={13} aria-hidden="true" />
              <span>{t('Открыть консоль владельца', 'Open owner console')}</span>
            </a>
          </div>
        </div>
        {pending.length ? (
          <>
            <div className="compact-list">
              {pending.slice(0, 8).map(item => (
                <MiniEntityLink key={item.id} project={project} item={item} view="pending" />
              ))}
            </div>
            {pending.length > 8 && (
              <p className="muted queue-more">
                {t('Показаны первые 8 из', 'Showing first 8 of')} {pending.length}.{' '}
                <a href={href(project, undefined, undefined, 'pending')}>
                  {t('Открыть все ожидающие', 'Open all pending')}
                </a>
              </p>
            )}
          </>
        ) : (
          <p className="muted">
            {t('Все сущности утверждены на актуальной редакции.', 'All entities are approved at head revision.')}
          </p>
        )}
      </section>
    </div>
  )
}

function CheckPanel({ project }: { project: string }) {
  const { t } = usePreferences()
  const result = useResource<Check>('/projects/' + encodeURIComponent(project) + '/check')
  return (
    <State resource={result}>
      {value => (
        <div className="checks">
          <section className="card">
            <div className="detail-heading">
              <h2>{t('Открытые конфликты', 'Open conflicts')}</h2>
              {value.open_conflicts !== undefined && (
                <Badge tone={value.open_conflicts.length ? 'danger' : 'approved'}>
                  {value.open_conflicts.length}
                </Badge>
              )}
            </div>
            {value.open_conflicts === undefined ? (
              <p>{t('Сведения о конфликтах недоступны.', 'Conflict information unavailable.')}</p>
            ) : value.open_conflicts.length ? (
              <div className="check-list">
                {value.open_conflicts.map(conflict => (
                  <div key={conflict.entity_id} className="impact">
                    <a
                      href={href(project, conflict.entity_id, conflict.rev, 'registry', {
                        fromView: 'checks',
                        rel: 'open_conflict',
                      })}
                    >
                      <strong>{conflict.title}</strong>
                      <code>{conflict.entity_id} · v{conflict.rev}</code>
                    </a>
                    {conflict.links?.map(link => (
                      <a
                        key={link.target_id + '@' + link.target_rev}
                        href={href(project, link.target_id, link.target_rev, 'registry', {
                          from: `${conflict.entity_id}@${conflict.rev}`,
                          fromView: 'checks',
                          rel: link.rel_type,
                        })}
                      >
                        {t('Связанная сущность', 'Related entity')} · v{link.target_rev}
                        <code>{link.target_id}</code>
                      </a>
                    ))}
                  </div>
                ))}
              </div>
            ) : (
              <p>{t('Открытых конфликтов не обнаружено.', 'No open conflicts found.')}</p>
            )}
          </section>

          <section className="card">
            <div className="detail-heading">
              <h2>{t('Целостность реестра', 'Registry integrity')}</h2>
              <Badge tone={value.integrity === 'pass' ? 'approved' : 'danger'}>
                {value.integrity === 'pass' ? t('Проверка пройдена', 'Passed') : t('Найдены проблемы', 'Issues found')}
              </Badge>
            </div>
            <p className="muted">
              {t('Проверено редакций', 'Revisions checked')}: {value.revisions_checked}
            </p>
            {value.findings.length ? (
              <div className="check-list">
                {value.findings.map((finding, i) => (
                  <a
                    key={i}
                    href={href(project, finding.entity_id, finding.rev, 'registry', {
                      fromView: 'checks',
                      rel: finding.code,
                    })}
                  >
                    <strong>{finding.code}</strong>
                    <code>{finding.entity_id}{finding.rev ? ' · v' + finding.rev : ''}</code>
                    {finding.target_id && <code>{finding.target_id}</code>}
                  </a>
                ))}
              </div>
            ) : (
              <p>{t('Нарушений целостности не обнаружено.', 'No integrity issues found.')}</p>
            )}
          </section>

          <section className="card">
            <div className="detail-heading">
              <h2>{t('Потенциальное влияние изменений терминов', 'Potential impact of term changes')}</h2>
              <Badge tone={value.term_impacts.length ? 'warning' : 'neutral'}>{value.term_impacts.length}</Badge>
            </div>
            <p className="muted">
              {t(
                'Новая редакция термина требует оценки влияния; сама по себе она не аннулирует утверждённую редакцию сущности.',
                'A new term revision calls for impact assessment; it does not by itself invalidate an approved entity revision.',
              )}
            </p>
            {value.term_impacts.length ? (
              <div className="check-list">
                {value.term_impacts.map((impact, i) => (
                  <div key={i} className="impact">
                    <a
                      href={href(project, impact.entity_id, impact.rev, 'registry', {
                        fromView: 'checks',
                        rel: 'term_impact',
                      })}
                    >
                      <strong>{t('Связанная сущность', 'Related entity')} · v{impact.rev}</strong>
                      <code>{impact.entity_id}</code>
                    </a>
                    <a
                      href={href(project, impact.term_id, impact.pinned_rev, 'glossary', {
                        from: `${impact.entity_id}@${impact.rev}`,
                        fromView: 'checks',
                        rel: 'pinned_term',
                      })}
                    >
                      {t('Закреплённый термин', 'Pinned term')} v{impact.pinned_rev}
                    </a>
                    <a
                      href={href(project, impact.term_id, impact.latest_term_rev, 'glossary', {
                        from: `${impact.entity_id}@${impact.rev}`,
                        fromView: 'checks',
                        rel: 'latest_term',
                      })}
                    >
                      {t('Новая редакция', 'New revision')} v{impact.latest_term_rev}
                    </a>
                    <div className="badges">
                      {impact.is_latest && <Badge>{t('Последняя', 'Latest')}</Badge>}
                      {impact.is_approved && <Badge tone="approved">{t('Утверждена', 'Approved')}</Badge>}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p>{t('Потенциальных влияний не обнаружено.', 'No potential impacts found.')}</p>
            )}
          </section>
        </div>
      )}
    </State>
  )
}

type SearchResult = { items: Entity[]; incomplete: boolean }

function useSearch(project: string, candidates: Entity[], query: string, language: string) {
  const cache = useContext(ProjectCache)
  const key = query.trim().toLowerCase()
  const [result, setResult] = useState<{ candidates: Entity[]; key: string; language: string; value: SearchResult } | null>(null)
  useEffect(() => {
    if (!key) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      const found = new Set<string>()
      let next = 0
      let incomplete = false
      const t: Translate = (ru, en) => (language === 'ru' ? ru : en)
      async function worker() {
        while (!controller.signal.aborted && next < candidates.length) {
          const item = candidates[next++]
          if ((item.id + ' ' + item.kind + ' ' + kindLabel(t, item.kind)).toLowerCase().includes(key)) {
            found.add(item.id)
            continue
          }
          try {
            const path = entityPath(project, item.id)
            const detail = await (cache ? cache.read<Detail>(path) : readJson<Detail>(path, controller.signal))
            if (titleOf(detail.latest).toLowerCase().includes(key)) found.add(item.id)
          } catch {
            if (!controller.signal.aborted) incomplete = true
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(6, candidates.length) }, worker))
      if (!controller.signal.aborted) {
        setResult({
          candidates,
          key,
          language,
          value: { items: candidates.filter(item => found.has(item.id)), incomplete },
        })
      }
    }, 250)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [project, candidates, key, language, cache])
  if (!key) return { items: candidates, incomplete: false }
  return result?.candidates === candidates && result.key === key && result.language === language ? result.value : null
}

function Workspace({
  project,
  entity,
  rev,
  section,
  items,
  trace,
  parsedFrom,
}: {
  project: string
  entity: string
  rev?: number
  section: Section
  items: Entity[]
  trace: TraceContext
  parsedFrom: ParsedFrom | null
}) {
  const { t, language } = usePreferences()
  const [kind, setKind] = useState('')
  const [normative, setNormative] = useState('')
  const [onlyDraft, setOnlyDraft] = useState(Boolean(section.pendingOnly))
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)

  const scoped = useMemo(() => {
    if (section.pendingOnly) return items.filter(isPendingApproval)
    if (section.kinds) return items.filter(item => section.kinds!.includes(item.kind))
    return items
  }, [items, section])

  const options = [...new Set(scoped.map(item => item.kind))].sort()
  const statusOptions = [...new Set(scoped.map(item => item.normative_status))].sort((a, b) =>
    statusLabel(t, a).localeCompare(statusLabel(t, b)),
  )
  const pendingCount = useMemo(() => scoped.filter(isPendingApproval).length, [scoped])
  const candidates = useMemo(
    () =>
      scoped.filter(
        item =>
          (!kind || item.kind === kind) &&
          (!normative || JSON.stringify(item.normative_status) === normative) &&
          (!onlyDraft || isPendingApproval(item)),
      ),
    [scoped, kind, normative, onlyDraft],
  )
  const search = useSearch(project, candidates, query, language)
  const pageSize = 16
  const pageCount = Math.max(1, Math.ceil((search?.items.length ?? 0) / pageSize))
  const currentPage = Math.min(page, pageCount - 1)
  const visible = search?.items.slice(currentPage * pageSize, (currentPage + 1) * pageSize) ?? []

  return (
    <div className="workspace">
      <aside className="sidebar">
        <div className="list-heading">
          <h2>{t('Сущности', 'Entities')}</h2>
          <Badge tone="neutral">{scoped.length}</Badge>
        </div>
        <label>
          {t('Поиск по названию или типу', 'Search by title or kind')}
          <Input
            value={query}
            onChange={e => {
              setQuery(e.target.value)
              setPage(0)
            }}
            placeholder={t('Найти сущность', 'Find an entity')}
          />
        </label>
        <div className="filters">
          <label>
            {t('Тип', 'Kind')}
            <select
              value={kind}
              onChange={e => {
                setKind(e.target.value)
                setPage(0)
              }}
            >
              <option value="">{t('Все типы', 'All kinds')}</option>
              {options.map(k => (
                <option key={k} value={k}>{kindLabel(t, k)}</option>
              ))}
            </select>
          </label>
          <label>
            {t('Статус', 'Status')}
            <select
              value={normative}
              onChange={e => {
                setNormative(e.target.value)
                setPage(0)
              }}
            >
              <option value="">{t('Все статусы', 'All statuses')}</option>
              {statusOptions.map(s => (
                <option key={JSON.stringify(s)} value={JSON.stringify(s)}>
                  {statusLabel(t, s)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {!section.pendingOnly && (
          <label className="filter-toggle">
            <input
              type="checkbox"
              checked={onlyDraft}
              onChange={e => {
                setOnlyDraft(e.target.checked)
                setPage(0)
              }}
            />
            <span>{t('Только ожидают утверждения', 'Pending approval only')}</span>
            <Badge tone={pendingCount ? 'warning' : 'neutral'}>{pendingCount}</Badge>
          </label>
        )}
        {search === null ? (
          <p className="notice" role="status">{t('Поиск…', 'Searching…')}</p>
        ) : (
          <>
            <div className="count">{search.items.length} {t('из', 'of')} {scoped.length}</div>
            {search.incomplete && (
              <p className="notice error" role="alert">
                {t(
                  'Часть названий не удалось проверить; результаты поиска неполные.',
                  'Some titles could not be checked; search results are incomplete.',
                )}
              </p>
            )}
            <nav aria-label={t('Сущности', 'Entities')}>
              {visible.map(item => (
                <EntityRow
                  key={item.id}
                  item={item}
                  project={project}
                  selected={entity === item.id}
                  view={section.id}
                />
              ))}
            </nav>
            {!visible.length && (
              <p className="notice">{scoped.length ? t('Нет совпадений', 'No matches') : t('Нет сущностей', 'No entities')}</p>
            )}
            {pageCount > 1 && (
              <div className="pagination">
                <button
                  type="button"
                  aria-label={t('Предыдущая страница', 'Previous page')}
                  disabled={currentPage === 0}
                  onClick={() => setPage(currentPage - 1)}
                >
                  <ChevronLeft size={17} />
                </button>
                <span>{currentPage + 1} / {pageCount}</span>
                <button
                  type="button"
                  aria-label={t('Следующая страница', 'Next page')}
                  disabled={currentPage + 1 === pageCount}
                  onClick={() => setPage(currentPage + 1)}
                >
                  <ChevronRight size={17} />
                </button>
              </div>
            )}
          </>
        )}
      </aside>
      <article className="detail">
        {entity ? (
          <EntityDetail
            key={project + '/' + entity}
            project={project}
            entity={entity}
            rev={rev}
            view={section.id}
            trace={trace}
            parsedFrom={parsedFrom}
          />
        ) : (
          <div className="empty">
            <h2>{t('Выберите сущность', 'Select an entity')}</h2>
            <p>{t('Здесь появятся содержимое, связи и история редакций.', 'Content, links and revision history will appear here.')}</p>
          </div>
        )}
      </article>
    </div>
  )
}

function EntityRow({ item, project, selected, view }: { item: Entity; project: string; selected: boolean; view: View }) {
  const { t } = usePreferences()
  const detail = useResource<Detail>(entityPath(project, item.id))
  const title = detail.state === 'ready' ? titleOf(detail.value.latest) : ''
  const isWithdrawn = item.normative_force === 'withdrawn' || item.normative_status === 'withdrawn'
  return (
    <a
      className={'entity ' + (selected ? 'selected' : '')}
      href={href(project, item.id, undefined, view)}
      aria-current={selected ? 'page' : undefined}
    >
      <div className="entity-meta">
        <span>{kindLabel(t, item.kind)}</span>
        <span>v{item.head_rev}</span>
      </div>
      <div className="entity-title" title={title || kindLabel(t, item.kind)}>
        {title || (detail.state === 'loading' ? t('Загрузка…', 'Loading…') : kindLabel(t, item.kind))}
      </div>
      <div className="badges">
        <Badge tone={isWithdrawn ? 'danger' : undefined}>{statusLabel(t, item.normative_status)}</Badge>
        <Badge
          tone={
            item.approved_rev === null
              ? 'neutral'
              : item.head_rev > item.approved_rev
                ? 'warning'
                : 'approved'
          }
        >
          {item.approved_rev === null
            ? t('Без утверждения', 'Not approved')
            : t('Утверждена v', 'Approved v') + item.approved_rev}
        </Badge>
      </div>
    </a>
  )
}

function forceTone(force: string | null | undefined): string {
  if (force === 'active') return 'approved'
  if (force === 'withdrawn') return 'danger'
  return 'warning'
}

function forceLabel(t: Translate, force: string | null | undefined): string {
  if (force === 'active') return t('Действует', 'Active')
  if (force === 'withdrawn') return t('Отозвана', 'Withdrawn')
  if (force === 'draft') return t('Черновик', 'Draft')
  return force ? force : t('Не задана', 'Unspecified')
}

function TraceBreadcrumbs({
  project,
  entity,
  currentRev,
  currentTitle,
  trace,
  parsedFrom,
}: {
  project: string
  entity: string
  currentRev: number
  currentTitle?: string
  trace: TraceContext
  parsedFrom: ParsedFrom | null
}) {
  const { t } = usePreferences()
  const originSection = trace.fromView ? allSections.find(s => s.id === trace.fromView) : undefined
  const backHref = parsedFrom
    ? href(project, parsedFrom.entity, parsedFrom.rev, trace.fromView ?? 'registry')
    : trace.fromView
      ? href(project, undefined, undefined, trace.fromView)
      : undefined
  const fromDetail = useResource<Revision>(
    parsedFrom ? entityPath(project, parsedFrom.entity) + '/revisions/' + parsedFrom.rev : '',
  )
  const fromTitle = parsedFrom && fromDetail.state === 'ready' ? titleOf(fromDetail.value) : ''

  if (!parsedFrom && !originSection && !trace.rel) return null
  return (
    <nav className="trace-breadcrumbs" aria-label={t('Контекст перехода', 'Navigation context')}>
      <ol className="trace-trail">
        {originSection && (
          <li>
            <a href={href(project, undefined, undefined, originSection.id)}>
              {t(originSection.label[0], originSection.label[1])}
            </a>
          </li>
        )}
        {parsedFrom && (
          <li>
            {originSection && <span className="trace-sep" aria-hidden="true">/</span>}
            <a href={href(project, parsedFrom.entity, parsedFrom.rev, trace.fromView ?? 'registry')}>
              {fromTitle ? `${fromTitle} (v${parsedFrom.rev})` : `${t('Источник', 'Source')} v${parsedFrom.rev}`}
            </a>
          </li>
        )}
        {trace.rel && (
          <li>
            <span className="trace-sep" aria-hidden="true">→</span>
            <Badge tone="neutral">{relLabel(t, trace.rel)}</Badge>
          </li>
        )}
        <li aria-current="page">
          <span className="trace-sep" aria-hidden="true">→</span>
          <span>{currentTitle ? `${currentTitle} (v${currentRev})` : `${t('Редакция', 'Revision')} v${currentRev}`}</span>
        </li>
      </ol>
      {backHref && (
        <a className="back-link" href={backHref}>
          <ArrowLeft size={14} aria-hidden="true" />
          <span>{t('Назад', 'Back')}</span>
        </a>
      )}
    </nav>
  )
}

function EntityDetail({
  project,
  entity,
  rev,
  view,
  trace,
  parsedFrom,
}: {
  project: string
  entity: string
  rev?: number
  view: View
  trace: TraceContext
  parsedFrom: ParsedFrom | null
}) {
  const { t } = usePreferences()
  const path = entityPath(project, entity)
  const detail = useResource<Detail>(path)
  const history = useResource<Summary[]>(path + '/revisions')
  const [activeTab, setActiveTab] = useState<'meaning' | 'links' | 'history' | 'inspector'>('meaning')

  return (
    <State resource={detail}>
      {value => {
        const activeRev = rev ?? value.latest.rev
        const force = value.normative_force ?? (value.approved ? 'active' : 'draft')
        const hasDraftAhead =
          value.has_unapproved_draft ?? (value.approved === null || value.latest.rev > value.approved.rev)
        const displayTitle = titleOf(value.latest) || kindLabel(t, value.latest.kind)

        return (
          <EntityDetailLoaded
            project={project}
            entity={entity}
            activeRev={activeRev}
            view={view}
            trace={trace}
            parsedFrom={parsedFrom}
            detail={value}
            history={history}
            force={force}
            hasDraftAhead={hasDraftAhead}
            displayTitle={displayTitle}
            activeTab={activeTab}
            onTabChange={tab => setActiveTab(tab)}
          />
        )
      }}
    </State>
  )
}

function EntityDetailLoaded({
  project,
  entity,
  activeRev,
  view,
  trace,
  parsedFrom,
  detail,
  history,
  force,
  hasDraftAhead,
  displayTitle,
  activeTab,
  onTabChange,
}: {
  project: string
  entity: string
  activeRev: number
  view: View
  trace: TraceContext
  parsedFrom: ParsedFrom | null
  detail: Detail
  history: Resource<Summary[]>
  force: string
  hasDraftAhead: boolean
  displayTitle: string
  activeTab: 'meaning' | 'links' | 'history' | 'inspector'
  onTabChange: (tab: 'meaning' | 'links' | 'history' | 'inspector') => void
}) {
  const { t } = usePreferences()
  const path = entityPath(project, entity)
  const activeRevision = useResource<Revision>(path + '/revisions/' + activeRev)

  const inspectorExtraFields = useMemo<TechnicalInspectorExtraField[]>(() => {
    const extras: TechnicalInspectorExtraField[] = []
    if (detail.approval?.asserted_by) {
      extras.push({ label: 'approval.asserted_by', value: detail.approval.asserted_by })
    }
    if (detail.approval?.digest) {
      extras.push({ label: 'approval.digest', value: detail.approval.digest, copyable: true })
    }
    for (const ev of detail.approval_events ?? []) {
      extras.push({
        label: `event v${ev.rev} (${ev.approval_kind})`,
        value: ev.event_id,
        copyable: true,
      })
      if (ev.revokes_event_id) {
        extras.push({
          label: `revokes_event_id (v${ev.rev})`,
          value: ev.revokes_event_id,
          copyable: true,
        })
      }
    }
    return extras
  }, [detail.approval, detail.approval_events])

  return (
    <>
      <TraceBreadcrumbs
        project={project}
        entity={entity}
        currentRev={activeRev}
        currentTitle={displayTitle}
        trace={trace}
        parsedFrom={parsedFrom}
      />

      <div className="detail-heading">
        <div>
          <div className="eyebrow">{kindLabel(t, detail.latest.kind)}</div>
          <h1>{displayTitle}</h1>
        </div>
        <div className="badges">
          <Badge tone={forceTone(force)}>{forceLabel(t, force)}</Badge>
          {hasDraftAhead && <Badge tone="warning">{t('Ожидает утверждения', 'Pending approval')}</Badge>}
          <Badge tone="neutral">v{detail.latest.rev}</Badge>
        </div>
      </div>

      <div className="status-grid">
        <div>
          <small>{t('Последняя редакция', 'Latest revision')}</small>
          <a href={href(project, entity, detail.latest.rev, view)}>v{detail.latest.rev}</a>
        </div>
        <div>
          <small>{t('Утверждённая редакция', 'Approved revision')}</small>
          {detail.approved ? (
            <a href={href(project, entity, detail.approved.rev, view)}>v{detail.approved.rev}</a>
          ) : (
            <strong>{t('Отсутствует', 'None')}</strong>
          )}
        </div>
        <div>
          <small>{t('Статус последней редакции', 'Latest revision status')}</small>
          <strong>{statusLabel(t, detail.latest.normative_status)}</strong>
        </div>
        <div>
          <small>{t('Нормативная сила', 'Normative force')}</small>
          <Badge tone={forceTone(force)}>{forceLabel(t, force)}</Badge>
        </div>
      </div>

      <Tabs.Root
        value={activeTab}
        onValueChange={val => {
          if (val === 'meaning' || val === 'links' || val === 'history' || val === 'inspector') {
            onTabChange(val)
          }
        }}
        className="entity-tabs"
      >
        <Tabs.List className="entity-tablist" aria-label={t('Разделы карточки сущности', 'Entity detail sections')}>
          <Tabs.Tab value="meaning" className="entity-tab">{t('Смысл', 'Meaning')}</Tabs.Tab>
          <Tabs.Tab value="links" className="entity-tab">{t('Связи', 'Links')}</Tabs.Tab>
          <Tabs.Tab value="history" className="entity-tab">{t('История и сверка', 'History & compare')}</Tabs.Tab>
          <Tabs.Tab value="inspector" className="entity-tab">{t('Инспектор', 'Inspector')}</Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="meaning" className="entity-tabpanel">
          {detail.approval && (
            <p className="muted approval-summary">
              {t('Утверждение v', 'Approval v')}
              {detail.approval.rev} · {t('кем', 'by')}: {detail.approval.asserted_by}
            </p>
          )}
          <State resource={activeRevision}>
            {value => (
              <section className="card">
                <div className="detail-heading">
                  <h2>
                    {t('Редакция', 'Revision')} v{value.rev}
                    {value.rev !== detail.latest.rev && titleOf(value) ? ': ' + titleOf(value) : ''}
                  </h2>
                  <Badge>{statusLabel(t, value.normative_status)}</Badge>
                </div>
                <h3>{t('Содержимое', 'Content')}</h3>
                <StructuredFields value={value.content} />
              </section>
            )}
          </State>
          {detail.latest.kind === 'task' && (
            <TaskExecutionEvidence project={project} taskId={entity} taskRev={activeRev} view={view} />
          )}
        </Tabs.Panel>

        <Tabs.Panel value="links" className="entity-tabpanel">
          <State resource={activeRevision}>
            {value => (
              <EntityLinksTab
                project={project}
                entity={entity}
                rev={activeRev}
                revision={value}
                view={view}
              />
            )}
          </State>
        </Tabs.Panel>

        <Tabs.Panel value="history" className="entity-tabpanel">
          <section className="card">
            <div className="detail-heading">
              <h2>{t('Переключатель редакций', 'Revision switcher')}</h2>
              <Badge tone="neutral">{t('Выбрана', 'Selected')} v{activeRev}</Badge>
            </div>
            <State resource={history}>
              {items => (
                <div className="history">
                  {items.map(item => {
                    const isHead = item.rev === detail.latest.rev
                    const isApproved = item.rev === detail.approved?.rev
                    const itemForce = isApproved
                      ? force === 'withdrawn'
                        ? 'withdrawn'
                        : 'active'
                      : item.normative_status === 'withdrawn'
                        ? 'withdrawn'
                        : 'draft'
                    return (
                      <a
                        key={item.rev}
                        className={activeRev === item.rev ? 'active' : ''}
                        href={href(project, entity, item.rev, view, trace)}
                      >
                        <strong>v{item.rev}</strong>
                        <span>{statusLabel(t, item.normative_status)}</span>
                        <div className="badges">
                          {isHead && <Badge>{t('актуальная', 'head')}</Badge>}
                          {isApproved && <Badge tone="approved">{t('утверждена', 'approved')}</Badge>}
                          <Badge tone={forceTone(itemForce)}>{forceLabel(t, itemForce)}</Badge>
                        </div>
                      </a>
                    )
                  })}
                  {!items.length && <p>{t('Нет редакций', 'No revisions')}</p>}
                </div>
              )}
            </State>
          </section>

          {detail.approval_events && detail.approval_events.length > 0 && (
            <ApprovalEvents project={project} entity={entity} view={view} events={detail.approval_events} />
          )}

          <State resource={history}>
            {items =>
              items.length > 1 ? (
                <Compare
                  key={entity + '/' + items.length}
                  path={path}
                  revisions={items}
                  approvalEvents={detail.approval_events ?? []}
                />
              ) : null
            }
          </State>
        </Tabs.Panel>

        <Tabs.Panel value="inspector" className="entity-tabpanel">
          <State resource={activeRevision}>
            {value => (
              <TechnicalInspector
                defaultOpen={true}
                entityId={value.entity_id}
                digest={value.digest}
                rev={value.rev}
                baseRev={value.base_rev}
                headRev={detail.latest.rev}
                approvedRev={detail.approved?.rev ?? null}
                normativeStatus={value.normative_status}
                normativeForce={force}
                provenance={value.provenance}
                content={value.content}
                links={value.links}
                extraFields={inspectorExtraFields}
              />
            )}
          </State>
        </Tabs.Panel>
      </Tabs.Root>
    </>
  )
}

function EntityLinksTab({
  project,
  entity,
  rev,
  revision,
  view,
}: {
  project: string
  entity: string
  rev: number
  revision: Revision
  view: View
}) {
  const { t } = usePreferences()
  const cache = useContext(ProjectCache)
  const base = entityPath(project, entity)
  const reverseTrace = useResource<ReverseTrace>(base + '/revisions/' + rev + '/reverse-trace')
  const impact = useResource<EntityImpact>(base + '/impact')
  const [nodeMeta, setNodeMeta] = useState<Map<string, { title: string; kind: string }>>(() => new Map())

  useEffect(() => {
    if (!cache) return
    const refs: { entityId: string; rev: number }[] = []
    for (const link of revision.links) {
      refs.push({ entityId: link.target_id, rev: link.target_rev })
    }
    if (reverseTrace.state === 'ready') {
      for (const dep of reverseTrace.value.dependents) {
        refs.push({ entityId: dep.entity_id, rev: dep.rev })
      }
    }
    const unique = new Map<string, { entityId: string; rev: number }>()
    for (const ref of refs) unique.set(`${ref.entityId}@${ref.rev}`, ref)
    if (unique.size === 0) return

    const controller = new AbortController()
    const updates = new Map<string, { title: string; kind: string }>()
    const queue = [...unique.values()]
    let next = 0

    async function worker() {
      while (!controller.signal.aborted && next < queue.length) {
        const ref = queue[next++]
        const key = `${ref.entityId}@${ref.rev}`
        try {
          const target = await cache!.read<Revision>(entityPath(project, ref.entityId) + '/revisions/' + ref.rev)
          if (controller.signal.aborted) return
          updates.set(key, { title: titleOf(target), kind: target.kind })
        } catch {
          // Ignore individual failures; fallback labels apply.
        }
      }
    }

    void Promise.all(Array.from({ length: Math.min(6, queue.length) }, worker)).then(() => {
      if (!controller.signal.aborted && updates.size > 0) {
        setNodeMeta(prev => {
          const merged = new Map(prev)
          for (const [key, meta] of updates) merged.set(key, meta)
          return merged
        })
      }
    })

    return () => controller.abort()
  }, [cache, project, revision.links, reverseTrace])

  const outgoingNodes = useMemo<GraphNode[]>(
    () =>
      revision.links.map(link => {
        const meta = nodeMeta.get(`${link.target_id}@${link.target_rev}`)
        return {
          entityId: link.target_id,
          rev: link.target_rev,
          kind: meta?.kind ?? 'entity',
          title: meta?.title || '',
          relType: link.rel_type,
          rationale: link.rationale,
        }
      }),
    [revision.links, nodeMeta],
  )

  const incomingNodes = useMemo<GraphNode[]>(() => {
    if (reverseTrace.state !== 'ready') return []
    return reverseTrace.value.dependents.map(dep => {
      const meta = nodeMeta.get(`${dep.entity_id}@${dep.rev}`)
      return {
        entityId: dep.entity_id,
        rev: dep.rev,
        kind: dep.kind,
        title: meta?.title || '',
        relType: dep.rel_type,
        isStale: dep.is_stale,
        rationale: dep.rationale,
      }
    })
  }, [reverseTrace, nodeMeta])

  const handleSelectNode = (targetId: string, targetRev: number, relType: string) => {
    location.hash = href(project, targetId, targetRev, view, {
      from: `${entity}@${rev}`,
      fromView: view,
      rel: relType,
    })
  }

  return (
    <div className="links-tab">
      <section className="card">
        <div className="detail-heading">
          <h2>{t('Карта связей', 'Relationship map')}</h2>
          <Badge tone="neutral">v{rev}</Badge>
        </div>
        <EntityGraph
          current={{
            entityId: entity,
            rev,
            kind: revision.kind,
            title: titleOf(revision) || kindLabel(t, revision.kind),
          }}
          incoming={incomingNodes}
          outgoing={outgoingNodes}
          onSelectNode={handleSelectNode}
          t={t}
        />
      </section>

      <section className="card">
        <div className="detail-heading">
          <h2>{t('Исходящие ссылки', 'Outgoing links')}</h2>
          <Badge tone="neutral">{revision.links.length}</Badge>
        </div>
        {revision.links.length ? (
          <div className="links">
            {revision.links.map(link => (
              <RevisionLink
                key={JSON.stringify(link)}
                project={project}
                fromEntity={entity}
                fromRev={revision.rev}
                fromView={view}
                link={link}
              />
            ))}
          </div>
        ) : (
          <p className="muted">{t('Исходящих связей нет.', 'No outgoing links.')}</p>
        )}
      </section>

      <section className="card">
        <div className="detail-heading">
          <h2>{t('Входящие ссылки и влияние', 'Incoming links & impact')}</h2>
          <Badge tone="neutral">v{rev}</Badge>
        </div>
        <State resource={reverseTrace}>
          {data => (
            <>
              {data.is_target_stale && (
                <p className="notice warning-banner">
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>
                    {t('Вы просматриваете не последнюю редакцию (актуальная', 'Viewing an older revision (latest')}: v{data.head_rev}).
                  </span>
                </p>
              )}
              {data.dependents.length ? (
                <div className="links">
                  {data.dependents.map((dep, i) => {
                    const meta = nodeMeta.get(`${dep.entity_id}@${dep.rev}`)
                    return (
                      <a
                        key={`${dep.entity_id}@${dep.rev}:${dep.rel_type}:${i}`}
                        href={href(project, dep.entity_id, dep.rev, view, {
                          from: `${entity}@${rev}`,
                          fromView: view,
                          rel: dep.rel_type,
                        })}
                      >
                        <div>
                          <strong>{meta?.title || kindLabel(t, dep.kind)}</strong>
                        </div>
                        <div className="badges">
                          <span>v{dep.rev}</span>
                          <Badge tone={dep.is_stale ? 'warning' : 'approved'}>
                            {dep.is_stale ? t('Устаревшая ссылка', 'Stale link') : t('Актуальна', 'Current')}
                          </Badge>
                          {dep.depth > 1 && <Badge tone="neutral">{t('Глубина', 'Depth')} {dep.depth}</Badge>}
                        </div>
                        <span className="link-type">
                          {kindLabel(t, dep.kind)} · {relLabel(t, dep.rel_type)} → v{dep.pinned_target_rev}
                        </span>
                        {dep.rationale && (
                          <span className="link-rationale">
                            {t('Основание', 'Rationale')}: {dep.rationale}
                          </span>
                        )}
                      </a>
                    )
                  })}
                </div>
              ) : (
                <p className="muted">{t('Входящих ссылок не найдено.', 'No incoming links found.')}</p>
              )}
            </>
          )}
        </State>

        <h3>{t('Устаревшие зависимые сущности', 'Stale dependent entities')}</h3>
        <State resource={impact}>
          {data =>
            data.stale_dependents.length ? (
              <div className="links">
                {data.stale_dependents.map((dep, i) => {
                  const meta = nodeMeta.get(`${dep.entity_id}@${dep.rev}`)
                  return (
                    <a
                      key={`${dep.entity_id}@${dep.rev}:${dep.rel_type}:${i}`}
                      href={href(project, dep.entity_id, dep.rev, view, {
                        from: `${entity}@${rev}`,
                        fromView: view,
                        rel: dep.rel_type,
                      })}
                    >
                      <div>
                        <strong>{meta?.title || kindLabel(t, dep.kind)}</strong>
                      </div>
                      <div className="badges">
                        <span>v{dep.rev}</span>
                        <Badge tone="warning">
                          {t('Закреплена', 'Pinned')} v{dep.pinned_target_rev} / v{data.head_rev}
                        </Badge>
                      </div>
                      <span className="link-type">
                        {kindLabel(t, dep.kind)} · {relLabel(t, dep.rel_type)}
                      </span>
                      {dep.rationale && (
                        <span className="link-rationale">
                          {t('Основание', 'Rationale')}: {dep.rationale}
                        </span>
                      )}
                    </a>
                  )
                })}
              </div>
            ) : (
              <p className="muted">{t('Устаревших зависимых не обнаружено.', 'No stale dependents found.')}</p>
            )
          }
        </State>
      </section>
    </div>
  )
}

function TaskExecutionEvidence({
  project,
  taskId,
  taskRev,
  view,
}: {
  project: string
  taskId: string
  taskRev: number
  view: View
}) {
  const { t } = usePreferences()
  const base = '/projects/' + encodeURIComponent(project) + '/tasks/' + encodeURIComponent(taskId)
  const events = useResource<TaskEvents>(base + '/events')
  const obligations = useResource<TaskObligations>(base + '/obligations')
  const chain = useResource<EvidenceChain>(base + '/evidence-chain')
  const traceCtx = (rel: string): TraceContext => ({ from: `${taskId}@${taskRev}`, fromView: view, rel })

  return (
    <section className="card">
      <div className="detail-heading">
        <h2>{t('Доказанность исполнения задачи', 'Execution evidence')}</h2>
        <Badge tone="neutral">{kindLabel(t, 'task')}</Badge>
      </div>
      <h3>{t('Состояние и попытки', 'State & attempts')}</h3>
      <State resource={events}>
        {data => (
          <>
            <div className="status-grid compact-grid">
              <div>
                <small>{t('Текущее состояние', 'Current state')}</small>
                <strong>{data.current_state ?? t('Нет событий', 'No events')}</strong>
              </div>
              <div>
                <small>{t('Попыток', 'Attempts')}</small>
                <strong>
                  {data.attempts.length}
                  {data.current_attempt_no !== null ? ` (#${data.current_attempt_no})` : ''}
                </strong>
              </div>
              <div>
                <small>{t('Всего событий', 'Total events')}</small>
                <strong>{data.events.length}</strong>
              </div>
            </div>
            {data.attempts.length > 0 && (
              <div className="badges">
                {data.attempts.map(att => (
                  <Badge key={att.attempt_no} tone={att.current_state === 'paused_policy_change' ? 'warning' : 'neutral'}>
                    #{att.attempt_no} · {att.current_state} · v{att.task_rev}
                  </Badge>
                ))}
              </div>
            )}
          </>
        )}
      </State>

      <h3>{t('Обязательства', 'Obligations')}</h3>
      <State resource={obligations}>
        {data => (
          <>
            {data.policy && (
              <p className="muted">
                {t('Политика', 'Policy')}:{' '}
                <a href={href(project, data.policy.entity_id, data.policy.rev, 'policies', traceCtx('governs'))}>
                  {t('Открыть политику', 'Open policy')} v{data.policy.rev}
                </a>
              </p>
            )}
            {data.obligations.length ? (
              <div className="obligation-list">
                {data.obligations.map((ob, i) => {
                  const meta = obligationStatuses[ob.status] ?? {
                    label: [ob.status, ob.status] as [string, string],
                    tone: 'neutral',
                  }
                  return (
                    <div key={i} className="obligation-item">
                      <div className="obligation-head">
                        <strong>{ob.obligation_id || ob.criterion_ref || ob.category}</strong>
                        <Badge tone={meta.tone}>{t(...meta.label)}</Badge>
                      </div>
                      <div className="muted obligation-meta">
                        {t('Категория', 'Category')}: {ob.category}
                        {ob.criterion_ref ? <> · {t('Критерий', 'Criterion')}: {ob.criterion_ref}</> : null}
                      </div>
                      {ob.matched_entities.length > 0 && (
                        <div className="badges">
                          {ob.matched_entities.map(m => (
                            <a
                              key={`${m.entity_id}@${m.rev}`}
                              href={href(project, m.entity_id, m.rev, viewForKind(m.kind), traceCtx('supports'))}
                            >
                              <Badge tone={m.stale ? 'warning' : 'neutral'}>
                                {kindLabel(t, m.kind)} · v{m.rev}
                                {m.stale ? ` (${t('устарело', 'stale')})` : ''}
                              </Badge>
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            ) : (
              <p className="muted">{t('Применимых обязательств не найдено.', 'No applicable obligations found.')}</p>
            )}
          </>
        )}
      </State>

      <h3>{t('Цепочка доказательств', 'Evidence chain')}</h3>
      <State resource={chain}>
        {data => (
          <>
            <div className="badges chain-summary">
              <Badge tone={data.has_stale ? 'warning' : 'approved'}>
                {data.has_stale ? t('Есть устаревшие связи', 'Stale links detected') : t('Свежая цепочка', 'Fresh chain')}
              </Badge>
              <Badge tone="neutral">{t('Обязательства', 'Obligations')}: {data.obligations.length}</Badge>
              <Badge tone="neutral">{t('Проверки', 'Checks')}: {data.check_actions.length}</Badge>
              <Badge tone="neutral">{t('Результаты', 'Results')}: {data.check_results.length}</Badge>
              <Badge tone="neutral">{t('Свидетельства', 'Evidence')}: {data.evidence.length}</Badge>
            </div>
            {data.nodes.length ? (
              <div className="links">
                {data.nodes.map(node => (
                  <a
                    key={`${node.entity_id}@${node.rev}`}
                    href={href(project, node.entity_id, node.rev, viewForKind(node.kind), traceCtx('evidences'))}
                  >
                    <strong>{node.title}</strong>
                    <div className="badges">
                      <span>v{node.rev}</span>
                      <Badge tone={node.stale ? 'warning' : 'approved'}>
                        {node.stale ? t('Устарело', 'Stale') : t('Актуально', 'Fresh')}
                      </Badge>
                    </div>
                    <span className="link-type">
                      {kindLabel(t, node.kind)}
                      {node.criterion_ref ? ` · ${node.criterion_ref}` : ''}
                    </span>
                  </a>
                ))}
              </div>
            ) : (
              <p className="muted">{t('Узлов в цепочке доказательств пока нет.', 'No nodes in the evidence chain yet.')}</p>
            )}
          </>
        )}
      </State>
    </section>
  )
}

function formatEventTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

function ApprovalEvents({
  project,
  entity,
  view,
  events,
}: {
  project: string
  entity: string
  view: View
  events: ApprovalEvent[]
}) {
  const { t } = usePreferences()
  return (
    <section className="card">
      <div className="detail-heading">
        <h2>{t('История утверждений и событий', 'Approval & event history')}</h2>
        <Badge tone="neutral">{events.length}</Badge>
      </div>
      <div className="approval-events">
        {events.map(event => (
          <div key={event.event_id} className={'approval-event' + (event.revoked ? ' is-revoked' : '')}>
            <div className="approval-event-head">
              <div className="badges">
                <Badge tone={event.approval_kind === 'revocation' ? 'danger' : event.revoked ? 'neutral' : 'approved'}>
                  {approvalKindLabel(t, event.approval_kind)}
                </Badge>
                {event.revoked && <Badge tone="danger">{t('Отозвано', 'Revoked')}</Badge>}
                <Badge tone="neutral">{event.channel}</Badge>
              </div>
              <a href={href(project, entity, event.rev, view)}>
                <strong>v{event.rev}</strong>
              </a>
            </div>
            <div className="approval-event-meta">
              <span><strong>{t('Кто', 'By')}:</strong> {event.asserted_by}</span>
              <span><strong>{t('Когда', 'At')}:</strong> {formatEventTime(event.created_at)}</span>
            </div>
            {event.reason && (
              <p className="approval-event-reason">
                <strong>{t('Причина', 'Reason')}:</strong> {event.reason}
              </p>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}

function RevisionLink({
  project,
  fromEntity,
  fromRev,
  fromView,
  link,
}: {
  project: string
  fromEntity: string
  fromRev: number
  fromView: View
  link: Link
}) {
  const { t } = usePreferences()
  const result = useResource<Revision>(entityPath(project, link.target_id) + '/revisions/' + link.target_rev)
  const title = result.state === 'ready' ? titleOf(result.value) : ''
  const targetKind = result.state === 'ready' ? result.value.kind : ''
  return (
    <a
      href={href(project, link.target_id, link.target_rev, fromView, {
        from: `${fromEntity}@${fromRev}`,
        fromView,
        rel: link.rel_type,
      })}
    >
      <strong>
        {title || (result.state === 'loading' ? t('Загрузка…', 'Loading…') : targetKind ? kindLabel(t, targetKind) : t('Связанная сущность', 'Related entity'))}
      </strong>
      <span>v{link.target_rev}</span>
      <span className="link-type">
        {relLabel(t, link.rel_type)}
        {targetKind ? ` · ${kindLabel(t, targetKind)}` : ''}
        {result.state === 'error' ? ' · ' + t('Название недоступно', 'Title unavailable') : ''}
      </span>
      {link.rationale && (
        <span className="link-rationale">
          {t('Основание', 'Rationale')}: {link.rationale}
        </span>
      )}
    </a>
  )
}

// Preserve 100% type distinction (C01-C10, M01, P61) with readable Russian/English type tags.
function formatDiffValue(value: unknown, t: Translate = ru => ru): string {
  if (value === null) return `(${t('пусто', 'null')}) null`
  if (typeof value === 'boolean') return `(${t('булево', 'boolean')}) ${String(value)}`
  if (typeof value === 'number') return `(${t('число', 'number')}) ${Object.is(value, -0) ? '-0' : String(value)}`
  if (typeof value === 'string') {
    if (value === '') return `(${t('строка', 'string')}) ""`
    if (!value.includes('\n')) return `(${t('строка', 'string')}) ${JSON.stringify(value)}`
    return `(${t('строка', 'string')})\n${value}`
  }
  if (Array.isArray(value)) {
    return value.length === 0
      ? `(${t('список', 'array')}) []`
      : `(${t('список', 'array')})\n${JSON.stringify(value, null, 2)}`
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>)
    return keys.length === 0
      ? `(${t('объект', 'object')}) {}`
      : `(${t('объект', 'object')})\n${JSON.stringify(value, null, 2)}`
  }
  return `(${typeof value}) ${String(value)}`
}

function formatDiffField(obj: Record<string, unknown>, key: string, t: Translate = ru => ru): string {
  if (!Object.hasOwn(obj, key)) return ''
  return `${key}:\n${formatDiffValue(obj[key], t)}`
}

const STABLE_ITEM_KEYS = ['id', 'key', 'target_id', 'criterion_ref', 'code', 'name'] as const

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isObjectArray(value: unknown): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.length > 0 && value.every(isPlainObject)
}

function itemStableBaseKey(item: Record<string, unknown>): string | null {
  if (
    Object.hasOwn(item, 'target_id') &&
    Object.hasOwn(item, 'rel_type') &&
    typeof item.target_id === 'string' &&
    typeof item.rel_type === 'string'
  ) {
    return `target_id=${item.target_id}|rel_type=${item.rel_type}`
  }
  for (const field of STABLE_ITEM_KEYS) {
    if (Object.hasOwn(item, field)) {
      const v = item[field]
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return `${field}=${String(v)}`
    }
  }
  return null
}

function alignObjectArrays(left: Record<string, unknown>[], right: Record<string, unknown>[]) {
  const indexWithKeys = (arr: Record<string, unknown>[]) => {
    const counts = new Map<string, number>()
    const map = new Map<string, Record<string, unknown>>()
    const order: string[] = []
    let allKeyed = true
    for (const item of arr) {
      const base = itemStableBaseKey(item)
      if (!base) {
        allKeyed = false
        break
      }
      const n = (counts.get(base) ?? 0) + 1
      counts.set(base, n)
      const k = n === 1 ? base : `${base}#${n}`
      map.set(k, item)
      order.push(k)
    }
    return { allKeyed, map, order }
  }
  const l = indexWithKeys(left)
  const r = indexWithKeys(right)
  if (!l.allKeyed || !r.allKeyed) return null
  const seen = new Set<string>()
  const keys: string[] = []
  for (const k of [...l.order, ...r.order]) {
    if (!seen.has(k)) {
      seen.add(k)
      keys.push(k)
    }
  }
  return keys.map(key => ({ key, before: l.map.get(key), after: r.map.get(key) }))
}

function Compare({
  path,
  revisions,
  approvalEvents,
}: {
  path: string
  revisions: Summary[]
  approvalEvents: ApprovalEvent[]
}) {
  const { t } = usePreferences()
  const [before, setBefore] = useState(revisions[revisions.length - 2].rev)
  const [after, setAfter] = useState(revisions[revisions.length - 1].rev)
  const left = useResource<Revision>(path + '/revisions/' + before)
  const right = useResource<Revision>(path + '/revisions/' + after)
  const options = revisions.map(r => (
    <option key={r.rev} value={r.rev}>
      v{r.rev} · {statusLabel(t, r.normative_status)}
    </option>
  ))
  return (
    <details className="card comparison" open>
      <summary>{t('Сравнение редакций', 'Compare revisions')}</summary>
      <div className="compare-select">
        <label>
          {t('Было', 'Before')}
          <select value={before} onChange={e => setBefore(Number(e.target.value))}>{options}</select>
        </label>
        <label>
          {t('Стало', 'After')}
          <select value={after} onChange={e => setAfter(Number(e.target.value))}>{options}</select>
        </label>
      </div>
      <State resource={left}>
        {a => (
          <State resource={right}>
            {b => <RevisionComparison before={a} after={b} approvalEvents={approvalEvents} />}
          </State>
        )}
      </State>
    </details>
  )
}

function RevisionComparison({
  before,
  after,
  approvalEvents = [],
}: {
  before: Revision
  after: Revision
  approvalEvents?: ApprovalEvent[]
}) {
  const { t } = usePreferences()
  const renderFieldDiff = (left: Record<string, unknown>, right: Record<string, unknown>, key: string) => {
    const hasA = Object.hasOwn(left, key)
    const hasB = Object.hasOwn(right, key)
    const a = hasA ? left[key] : undefined
    const b = hasB ? right[key] : undefined
    if (hasA && hasB && isObjectArray(a) && isObjectArray(b)) {
      const aligned = alignObjectArrays(a, b)
      if (aligned) {
        return (
          <div className="diff-field" key={key}>
            <div className="diff-key-title">
              <code>{key}</code>
              <Badge tone="neutral">{t('Выравнено по ключу', 'Key-aligned')}</Badge>
            </div>
            {aligned.map(row => {
              const beforeStr = row.before === undefined ? '' : `[${row.key}]\n${formatDiffValue(row.before, t)}`
              const afterStr = row.after === undefined ? '' : `[${row.key}]\n${formatDiffValue(row.after, t)}`
              return (
                <div className="diff-aligned-item" key={row.key}>
                  <DiffText
                    before={beforeStr}
                    after={afterStr}
                    beforeLabel={t('Было', 'Before')}
                    afterLabel={t('Стало', 'After')}
                  />
                </div>
              )
            })}
          </div>
        )
      }
    }
    return (
      <div className="diff-field" key={key}>
        <DiffText
          before={formatDiffField(left, key, t)}
          after={formatDiffField(right, key, t)}
          beforeLabel={t('Было', 'Before')}
          afterLabel={t('Стало', 'After')}
        />
      </div>
    )
  }

  const fields = (left: Record<string, unknown>, right: Record<string, unknown>) =>
    [...new Set([...Object.keys(left), ...Object.keys(right)])]
      .sort()
      .map(key => renderFieldDiff(left, right, key))

  const { content: ac, provenance: ap, ...am } = before
  const { content: bc, provenance: bp, ...bm } = after
  const reasonA = Object.hasOwn(ap, 'change_reason') ? ap.change_reason : undefined
  const reasonB = Object.hasOwn(bp, 'change_reason') ? bp.change_reason : undefined
  const eventsA = approvalEvents.filter(e => e.rev === before.rev)
  const eventsB = approvalEvents.filter(e => e.rev === after.rev)
  const alignedLinks = alignObjectArrays(
    (before.links ?? []) as unknown as Record<string, unknown>[],
    (after.links ?? []) as unknown as Record<string, unknown>[],
  )
  const rationaleRows = (alignedLinks ?? []).filter(row => {
    const ra = row.before && Object.hasOwn(row.before, 'rationale') ? row.before.rationale : undefined
    const rb = row.after && Object.hasOwn(row.after, 'rationale') ? row.after.rationale : undefined
    return ra !== undefined || rb !== undefined
  })

  return (
    <>
      <section className="compare-rationale-box">
        <h3>{t('Основания и история решений', 'Rationale & decision history')}</h3>
        <div className="compare-meta-grid">
          <div>
            <div className="muted"><strong>v{before.rev} · {t('Причина изменения', 'Change reason')}</strong></div>
            <div>
              {reasonA !== undefined ? formatDiffValue(reasonA, t) : <span className="muted">{t('Не указано', 'Not specified')}</span>}
            </div>
          </div>
          <div>
            <div className="muted"><strong>v{after.rev} · {t('Причина изменения', 'Change reason')}</strong></div>
            <div>
              {reasonB !== undefined ? formatDiffValue(reasonB, t) : <span className="muted">{t('Не указано', 'Not specified')}</span>}
            </div>
          </div>
        </div>
        {rationaleRows.length > 0 && (
          <>
            <h4>{t('Основания ссылок', 'Link rationales')}</h4>
            {rationaleRows.map(row => (
              <div className="compare-meta-grid" key={row.key}>
                <div>
                  <code>{row.key}</code> · v{before.rev}:{' '}
                  {row.before && Object.hasOwn(row.before, 'rationale') ? String(row.before.rationale ?? '—') : '—'}
                </div>
                <div>
                  <code>{row.key}</code> · v{after.rev}:{' '}
                  {row.after && Object.hasOwn(row.after, 'rationale') ? String(row.after.rationale ?? '—') : '—'}
                </div>
              </div>
            ))}
          </>
        )}
        <div className="compare-meta-grid">
          <div>
            <h4>{t('События утверждения', 'Approval events')} · v{before.rev}</h4>
            {eventsA.length ? (
              <div className="compact-list">
                {eventsA.map(ev => (
                  <div key={ev.event_id} className="mini-event">
                    <Badge tone={ev.revoked ? 'danger' : 'approved'}>
                      {approvalKindLabel(t, ev.approval_kind)}
                      {ev.revoked ? ` (${t('Отозвано', 'Revoked')})` : ''}
                    </Badge>
                    <small className="muted">{ev.asserted_by}</small>
                    {ev.reason && <span>{ev.reason}</span>}
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted">{t('Нет событий утверждения для', 'No approval events for')} v{before.rev}.</p>
            )}
          </div>
          <div>
            <h4>{t('События утверждения', 'Approval events')} · v{after.rev}</h4>
            {eventsB.length ? (
              <div className="compact-list">
                {eventsB.map(ev => (
                  <div key={ev.event_id} className="mini-event">
                    <Badge tone={ev.revoked ? 'danger' : 'approved'}>
                      {approvalKindLabel(t, ev.approval_kind)}
                      {ev.revoked ? ` (${t('Отозвано', 'Revoked')})` : ''}
                    </Badge>
                    <small className="muted">{ev.asserted_by}</small>
                    {ev.reason && <span>{ev.reason}</span>}
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted">{t('Нет событий утверждения для', 'No approval events for')} v{after.rev}.</p>
            )}
          </div>
        </div>
      </section>
      <h3>{t('Содержимое', 'Content')}</h3>
      {fields(ac, bc)}
      <h3>{t('Происхождение', 'Provenance')}</h3>
      {fields(ap, bp)}
      <h3>{t('Метаданные и связи', 'Metadata & links')}</h3>
      {fields(am, bm)}
    </>
  )
}

createRoot(document.getElementById('root')!).render(
  <PreferencesProvider>
    <App />
  </PreferencesProvider>,
)
