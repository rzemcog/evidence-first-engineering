import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { LayoutDashboard, List, Target, ClipboardList, Scale, ListChecks, Shield, CheckSquare, BookOpen, Database, GitBranch, History, ShieldCheck, ChevronLeft, ChevronRight, ExternalLink } from 'lucide-react'
import { Input } from './components/ui/input'
import { PreferencesProvider, usePreferences } from './preferences'
import { DiffText } from './DiffText'
import { StructuredFields } from './StructuredFields'
import './index.css'
import './style.css'

type Project = { id: string; name: string }
type Entity = { id: string; kind: string; head_rev: number; approved_rev: number | null; normative_status: string | null }
type Link = { target_id: string; target_rev: number; rel_type: string }
type Summary = { rev: number; digest: string; normative_status: string | null }
type Revision = Summary & { project_id: string; entity_id: string; kind: string; base_rev: number; content: Record<string, unknown>; provenance: Record<string, unknown>; links: Link[] }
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
}
type Resource<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'error'; error: string }
type Check = {
  integrity: 'pass' | 'fail'
  findings: { code: string; entity_id: string; rev?: number; target_id?: string }[]
  term_impacts: { entity_id: string; rev: number; term_id: string; pinned_rev: number; latest_term_rev: number; is_latest: boolean; is_approved: boolean }[]
  open_conflicts?: { entity_id: string; rev: number; title: string; resolution_status: string | null; links?: Link[] }[]
  revisions_checked: number
}
type Translate = (ru: string, en: string) => string
const kinds: Record<string, [string, string]> = {
  source: ['Источник', 'Source'], intent: ['Намерение', 'Intent'], term: ['Термин', 'Term'],
  requirement: ['Требование', 'Requirement'], evidence_ref: ['Ссылка на свидетельство', 'Evidence reference'],
  check_action: ['Действие проверки', 'Check action'], check_result: ['Результат проверки', 'Check result'],
  evidence: ['Свидетельство', 'Evidence'], decision: ['Решение', 'Decision'], task: ['Задача', 'Task'],
  policy: ['Политика', 'Policy'], acceptance_criterion: ['Критерий приёмки', 'Acceptance criterion'],
  evidence_obligation: ['Обязательство по свидетельству', 'Evidence obligation'],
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
}
const approvalKindLabel = (t: Translate, kind: string) => approvalKinds[kind] ? t(...approvalKinds[kind]) : kind
const statuses: Record<string, [string, string]> = {
  approved: ['Утверждено', 'Approved'], draft: ['Черновик', 'Draft'], proposed: ['Предложено', 'Proposed'],
  rejected: ['Отклонено', 'Rejected'], superseded: ['Заменено', 'Superseded'], retired: ['Выведено из действия', 'Retired'],
  candidate: ['Кандидат', 'Candidate'], active: ['Действует', 'Active'], informational: ['Информационный', 'Informational'],
}
const kindLabel = (t: Translate, kind: string) => kinds[kind] ? t(...kinds[kind]) : kind
const statusLabel = (t: Translate, status: string | null) => status === null ? t('Не задан', 'Unspecified') : statuses[status] ? t(...statuses[status]) : status
const entityPath = (project: string, entity?: string) =>
  '/projects/' + encodeURIComponent(project) + '/entities' + (entity ? '/' + encodeURIComponent(entity) : '')

const sections = [
  { id: 'overview', label: ['Обзор', 'Overview'], icon: LayoutDashboard },
  { id: 'registry', label: ['Реестр', 'Registry'], icon: List },
  { id: 'intents', label: ['Намерения', 'Intents'], icon: Target, kinds: ['intent'] },
  { id: 'requirements', label: ['Требования', 'Requirements'], icon: ClipboardList, kinds: ['requirement'] },
  { id: 'decisions', label: ['Решения', 'Decisions'], icon: Scale, kinds: ['decision'] },
  { id: 'tasks', label: ['Задачи', 'Tasks'], icon: ListChecks, kinds: ['task'] },
  { id: 'policies', label: ['Политики', 'Policies'], icon: Shield, kinds: ['policy'] },
  { id: 'criteria', label: ['Критерии и обязательства', 'Criteria & obligations'], icon: CheckSquare, kinds: ['acceptance_criterion', 'evidence_obligation'] },
  { id: 'glossary', label: ['Словарь', 'Glossary'], icon: BookOpen, kinds: ['term'] },
  { id: 'sources', label: ['Источники и свидетельства', 'Sources & evidence'], icon: Database, kinds: ['source', 'evidence_ref', 'evidence', 'check_action', 'check_result'] },
  { id: 'traceability', label: ['Трассировка', 'Traceability'], icon: GitBranch },
  { id: 'history', label: ['История', 'History'], icon: History },
  { id: 'checks', label: ['Проверки', 'Checks'], icon: ShieldCheck },
] as const
type Section = typeof sections[number]
type View = Section['id']
const href = (project: string, entity?: string, rev?: number, view?: View) =>
  '#/' + [project, entity, rev].filter(v => v !== undefined).map(v => encodeURIComponent(String(v))).join('/') + (view ? '?view=' + view : '')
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
  const requested = new URLSearchParams(query).get('view')
  const view = sections.find(s => s.id === requested)?.id ?? (parts[1] ? 'registry' : 'overview')
  return { project: parts[0] || '', entity: parts[1] || '', rev: Number.isSafeInteger(revision) && revision > 0 ? revision : undefined, view }
}

async function readJson<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal, headers: { Accept: 'application/json' } })
  if (!response.ok) throw new Error('HTTP ' + response.status)
  return await response.json() as T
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
        entry = readJson(path, controller.signal).catch(error => { entries.delete(path); throw error })
        entries.set(path, entry)
      }
      return entry as Promise<T>
    },
    dispose() { controller.abort(); entries.clear() },
  }
}
const ProjectCache = createContext<ReturnType<typeof createProjectCache> | null>(null)

// Every result is keyed by its full project and revision path. Ignore obsolete consumers.
function useResource<T>(path: string): Resource<T> {
  const cache = useContext(ProjectCache)
  const [result, setResult] = useState<{ path: string; data: Resource<T> }>({ path, data: { state: 'loading' } })
  useEffect(() => {
    const controller = new AbortController()
    setResult({ path, data: { state: 'loading' } })
    const shared = cache && /\/entities\/[^/]+(?:\/revisions(?:\/\d+)?)?$/.test(path)
    const pending = shared ? cache.read<T>(path) : readJson<T>(path, controller.signal)
    pending
      .then(value => {
        if (!controller.signal.aborted) setResult({ path, data: { state: 'ready', value } })
      }, error => {
        if (!controller.signal.aborted) setResult({ path, data: { state: 'error', error: error instanceof Error ? error.message : String(error) } })
      })
    return () => controller.abort()
  }, [path, cache])
  return result.path === path ? result.data : { state: 'loading' }
}
function State<T>({ resource, children }: { resource: Resource<T>; children: (value: T) => ReactNode }) {
  const { t } = usePreferences()
  if (resource.state === 'loading') return <p role="status" className="notice">{t('Загрузка…', 'Loading…')}</p>
  if (resource.state === 'error') return <p role="alert" className="notice error">{t('Не удалось загрузить данные', 'Could not load data')}: {resource.error}</p>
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
function JsonValue({ value }: { value: unknown }) {
  return <pre>{typeof value === 'string' && value !== '' ? value : JSON.stringify(value, null, 2)}</pre>
}
function Settings() {
  const { t, language, theme, setLanguage, setTheme } = usePreferences()
  return <div className="settings">
    <label className="sr-only" htmlFor="language">{t('Язык', 'Language')}</label>
    <select id="language" value={language} onChange={event => setLanguage(event.target.value === 'en' ? 'en' : 'ru')}>
      <option value="ru">Русский</option><option value="en">English</option>
    </select>
    <label className="sr-only" htmlFor="theme">{t('Тема', 'Theme')}</label>
    <select id="theme" value={theme} onChange={event => setTheme(event.target.value === 'light' ? 'light' : event.target.value === 'dark' ? 'dark' : 'system')}>
      <option value="system">{t('Системная', 'System')}</option><option value="light">{t('Светлая', 'Light')}</option><option value="dark">{t('Тёмная', 'Dark')}</option>
    </select>
  </div>
}
function App() {
  const { t } = usePreferences()
  const route = useRoute()
  const projects = useResource<Project[]>('/projects')
  const currentProjectId = projects.state === 'ready'
    ? (projects.value.find(p => p.id === route.project) ?? (!route.project ? projects.value[0] : undefined))?.id
    : undefined
  const ownerHref = currentProjectId ? '/owner?project_id=' + encodeURIComponent(currentProjectId) : '/owner'
  return <>
    <header className="top"><div className="brand-group"><div className="brand-mark" aria-hidden="true">E</div><div><div className="brand">EFER <span>Registry</span></div><div className="subtitle">Evidence-First Engineering</div></div></div>
      <div className="header-actions">
        <a className="owner-link" href={ownerHref}><ExternalLink size={14} aria-hidden="true" /><span>{t('Консоль владельца (/owner)', 'Owner console (/owner)')}</span></a>
        <Badge tone="neutral">{t('Экспериментальный · чтение', 'Experimental · read only')}</Badge>
        <Settings />
      </div>
    </header>
    <main><State resource={projects}>{items => {
      const current = items.find(p => p.id === route.project) ?? (!route.project ? items[0] : undefined)
      return <>
        <div className="project-bar"><label htmlFor="project">{t('Проект', 'Project')}</label><select id="project" value={current?.id ?? ''} onChange={event => { location.hash = href(event.target.value, undefined, undefined, route.view) }}>
          {!current && <option value="">{t('Выберите проект', 'Select a project')}</option>}
          {items.map(p => <option key={p.id} value={p.id}>{p.name} · {p.id.slice(0, 8)}</option>)}
        </select>{current && <small className="muted project-id">{current.id}</small>}</div>
        {!items.length ? <p className="notice">{t('В реестре ещё нет проектов.', 'No projects in the registry yet.')}</p> : !current ? <p role="alert" className="notice error">{t('Проект не найден.', 'Project not found.')}</p> :
          <ProjectWorkspace key={current.id} project={current} view={route.view} entity={route.project === current.id ? route.entity : ''} rev={route.project === current.id ? route.rev : undefined} />}
      </>
    }}</State></main>
  </>
}
function ProjectWorkspace({ project, view, entity, rev }: { project: Project; view: View; entity: string; rev?: number }) {
  const cache = useMemo(() => createProjectCache(project.id), [project.id])
  useEffect(() => () => cache.dispose(), [cache])
  return <ProjectCache.Provider value={cache}><ProjectContent project={project} view={view} entity={entity} rev={rev} /></ProjectCache.Provider>
}
function ProjectContent({ project, view, entity, rev }: { project: Project; view: View; entity: string; rev?: number }) {
  const { t } = usePreferences()
  const list = useResource<Entity[]>(entityPath(project.id))
  const section = sections.find(s => s.id === view)!
  return <div className="app-shell">
    <nav className="navigation" aria-label={t('Разделы проекта', 'Project sections')}>
      <div className="nav-project"><small>{t('Рабочее пространство', 'Workspace')}</small><strong>{project.name}</strong></div>
      {sections.map(s => <a key={s.id} href={href(project.id, undefined, undefined, s.id)} aria-current={view === s.id ? 'page' : undefined}>
        <s.icon size={17} aria-hidden="true" /><span>{t(s.label[0], s.label[1])}</span>
      </a>)}
    </nav>
    <div className="section-body"><div className="section-heading"><h1>{t(section.label[0], section.label[1])}</h1><p className="muted">{project.name}</p></div>
      {view === 'checks' ? <CheckPanel project={project.id} /> : <State resource={list}>{items =>
        view === 'overview' ? <Overview project={project.id} items={items} /> :
          <Workspace key={view} project={project.id} entity={entity} rev={rev} section={section} items={items} />
      }</State>}
    </div>
  </div>
}
function Overview({ project, items }: { project: string; items: Entity[] }) {
  const { t } = usePreferences()
  const groups = sections.filter((s): s is Extract<Section, { kinds: readonly string[] }> => 'kinds' in s)
  const approved = items.filter(item => item.approved_rev !== null).length
  return <div className="overview">
    <div className="overview-metrics">
      <a className="metric card" href={href(project, undefined, undefined, 'registry')}><small>{t('Всего сущностей', 'Total entities')}</small><strong>{items.length}</strong></a>
      <div className="metric card"><small>{t('Имеют утверждённую редакцию', 'With an approved revision')}</small><strong>{approved}</strong></div>
      <div className="metric card"><small>{t('Новые редакции после утверждения', 'Revisions newer than approval')}</small><strong>{items.filter(item => item.approved_rev !== null && item.head_rev !== item.approved_rev).length}</strong></div>
    </div>
    <section className="card"><h2>{t('Состав реестра', 'Registry contents')}</h2><div className="overview-groups">{groups.map(s => <a key={s.id} href={href(project, undefined, undefined, s.id)}><s.icon size={20} aria-hidden="true" /><span>{t(s.label[0], s.label[1])}</span><strong>{items.filter(item => (s.kinds as readonly string[]).includes(item.kind)).length}</strong><ChevronRight size={16} aria-hidden="true" /></a>)}</div></section>
    <CheckPanel project={project} />
  </div>
}
function CheckPanel({ project }: { project: string }) {
  const { t } = usePreferences()
  const result = useResource<Check>('/projects/' + encodeURIComponent(project) + '/check')
  return <State resource={result}>{value => <div className="checks">
    <section className="card">
      <div className="detail-heading"><h2>{t('Открытые конфликты', 'Open conflicts')}</h2>{value.open_conflicts !== undefined && <Badge tone={value.open_conflicts.length ? 'danger' : 'approved'}>{value.open_conflicts.length}</Badge>}</div>
      {value.open_conflicts === undefined ? <p>{t('Сведения о конфликтах недоступны.', 'Conflict information unavailable.')}</p> : value.open_conflicts.length ?
        <div className="check-list">{value.open_conflicts.map(conflict => <div key={conflict.entity_id} className="impact"><a href={href(project, conflict.entity_id, conflict.rev, 'registry')}><strong>{conflict.title}</strong><code>{conflict.entity_id} · v{conflict.rev}</code></a>{conflict.links?.map(link => <a key={link.target_id + '@' + link.target_rev} href={href(project, link.target_id, link.target_rev, 'registry')}>{t('Связанная сущность', 'Related entity')} · v{link.target_rev}<code>{link.target_id}</code></a>)}</div>)}</div> :
        <p>{t('Открытых конфликтов не обнаружено.', 'No open conflicts found.')}</p>}
    </section>
    <section className="card"><div className="detail-heading"><h2>{t('Целостность реестра', 'Registry integrity')}</h2><Badge tone={value.integrity === 'pass' ? 'approved' : 'danger'}>{value.integrity === 'pass' ? t('Проверка пройдена', 'Passed') : t('Найдены проблемы', 'Issues found')}</Badge></div><p className="muted">{t('Проверено редакций', 'Revisions checked')}: {value.revisions_checked}</p>
      {value.findings.length ? <div className="check-list">{value.findings.map((finding, i) => <a key={i} href={href(project, finding.entity_id, finding.rev, 'registry')}><strong>{finding.code}</strong><code>{finding.entity_id}{finding.rev ? ' · v' + finding.rev : ''}</code>{finding.target_id && <code>{finding.target_id}</code>}</a>)}</div> : <p>{t('Нарушений целостности не обнаружено.', 'No integrity issues found.')}</p>}
    </section>
    <section className="card"><div className="detail-heading"><h2>{t('Потенциальное влияние изменений терминов', 'Potential impact of term changes')}</h2><Badge tone={value.term_impacts.length ? 'warning' : 'neutral'}>{value.term_impacts.length}</Badge></div>
      <p className="muted">{t('Новая редакция термина требует оценки влияния; сама по себе она не аннулирует утверждённую редакцию сущности.', 'A new term revision calls for impact assessment; it does not by itself invalidate an approved entity revision.')}</p>
      {value.term_impacts.length ? <div className="check-list">{value.term_impacts.map((impact, i) => <div key={i} className="impact"><a href={href(project, impact.entity_id, impact.rev, 'registry')}><strong>{t('Связанная сущность', 'Related entity')} · v{impact.rev}</strong><code>{impact.entity_id}</code></a><a href={href(project, impact.term_id, impact.pinned_rev, 'glossary')}>{t('Закреплённый термин', 'Pinned term')} v{impact.pinned_rev}</a><a href={href(project, impact.term_id, impact.latest_term_rev, 'glossary')}>{t('Новая редакция', 'New revision')} v{impact.latest_term_rev}</a><div className="badges">{impact.is_latest && <Badge>{t('Последняя', 'Latest')}</Badge>}{impact.is_approved && <Badge tone="approved">{t('Утверждена', 'Approved')}</Badge>}</div></div>)}</div> : <p>{t('Потенциальных влияний не обнаружено.', 'No potential impacts found.')}</p>}
    </section>
  </div>}</State>
}
type SearchResult = { items: Entity[]; incomplete: boolean }
// The API list has no titles. Search titles only when a query is entered, with bounded parallel requests.
function useSearch(project: string, candidates: Entity[], query: string, language: string) {
  const cache = useContext(ProjectCache)
  const key = query.trim().toLowerCase()
  const [result, setResult] = useState<{ candidates: Entity[]; key: string; language: string; value: SearchResult } | null>(null)
  useEffect(() => {
    if (!key) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      const found = new Set<string>()
      let next = 0, incomplete = false
      const t: Translate = (ru, en) => language === 'ru' ? ru : en
      async function worker() {
        while (!controller.signal.aborted && next < candidates.length) {
          const item = candidates[next++]
          if ((item.id + ' ' + item.kind + ' ' + kindLabel(t, item.kind)).toLowerCase().includes(key)) { found.add(item.id); continue }
          try {
            const path = entityPath(project, item.id)
            const detail = await (cache ? cache.read<Detail>(path) : readJson<Detail>(path, controller.signal))
            if (titleOf(detail.latest).toLowerCase().includes(key)) found.add(item.id)
          } catch { if (!controller.signal.aborted) incomplete = true }
        }
      }
      await Promise.all(Array.from({ length: Math.min(6, candidates.length) }, worker))
      if (!controller.signal.aborted) setResult({ candidates, key, language, value: { items: candidates.filter(item => found.has(item.id)), incomplete } })
    }, 250)
    return () => { clearTimeout(timer); controller.abort() }
  }, [project, candidates, key, language, cache])
  if (!key) return { items: candidates, incomplete: false }
  return result?.candidates === candidates && result.key === key && result.language === language ? result.value : null
}
function Workspace({ project, entity, rev, section, items }: { project: string; entity: string; rev?: number; section: Section; items: Entity[] }) {
  const { t, language } = usePreferences()
  const [kind, setKind] = useState('')
  const [normative, setNormative] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const scoped = useMemo(() => 'kinds' in section ? items.filter(item => (section.kinds as readonly string[]).includes(item.kind)) : items, [items, section])
  const options = [...new Set(scoped.map(item => item.kind))].sort()
  const statusOptions = [...new Set(scoped.map(item => item.normative_status))].sort((a,b) => statusLabel(t,a).localeCompare(statusLabel(t,b)))
  const candidates = useMemo(() => scoped.filter(item => (!kind || item.kind === kind) && (!normative || JSON.stringify(item.normative_status) === normative)), [scoped, kind, normative])
  const search = useSearch(project, candidates, query, language)
  const pageSize = 16
  const pageCount = Math.max(1, Math.ceil((search?.items.length ?? 0) / pageSize))
  const currentPage = Math.min(page, pageCount - 1)
  const visible = search?.items.slice(currentPage * pageSize, (currentPage + 1) * pageSize) ?? []
  return <div className="workspace"><aside className="sidebar">
    <div className="list-heading"><h2>{t('Сущности', 'Entities')}</h2><Badge tone="neutral">{scoped.length}</Badge></div>
    <label>{t('Поиск по названию, типу или ID', 'Search by title, kind or ID')}<Input value={query} onChange={e => { setQuery(e.target.value); setPage(0) }} placeholder={t('Найти сущность', 'Find an entity')} /></label>
    <div className="filters"><label>{t('Тип', 'Kind')}<select value={kind} onChange={e => { setKind(e.target.value); setPage(0) }}><option value="">{t('Все типы', 'All kinds')}</option>{options.map(k => <option key={k} value={k}>{kindLabel(t,k)}</option>)}</select></label>
      <label>{t('Статус', 'Status')}<select value={normative} onChange={e => { setNormative(e.target.value); setPage(0) }}><option value="">{t('Все статусы', 'All statuses')}</option>{statusOptions.map(s => <option key={JSON.stringify(s)} value={JSON.stringify(s)}>{statusLabel(t,s)}</option>)}</select></label></div>
    {search === null ? <p className="notice" role="status">{t('Поиск…', 'Searching…')}</p> : <>
      <div className="count">{search.items.length} {t('из', 'of')} {scoped.length}</div>
      {search.incomplete && <p className="notice error" role="alert">{t('Часть названий не удалось проверить; результаты поиска неполные.', 'Some titles could not be checked; search results are incomplete.')}</p>}
      <nav aria-label={t('Сущности', 'Entities')}>{visible.map(item => <EntityRow key={item.id} item={item} project={project} selected={entity === item.id} view={section.id} />)}</nav>
      {!visible.length && <p className="notice">{scoped.length ? t('Нет совпадений', 'No matches') : t('Нет сущностей', 'No entities')}</p>}
      {pageCount > 1 && <div className="pagination"><button aria-label={t('Предыдущая страница', 'Previous page')} disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={17} /></button><span>{currentPage + 1} / {pageCount}</span><button aria-label={t('Следующая страница', 'Next page')} disabled={currentPage + 1 === pageCount} onClick={() => setPage(currentPage + 1)}><ChevronRight size={17} /></button></div>}
    </>}
  </aside><article className="detail">{entity ? <EntityDetail key={project + '/' + entity} project={project} entity={entity} rev={rev} view={section.id} /> : <div className="empty"><h2>{t('Выберите сущность', 'Select an entity')}</h2><p>{t('Здесь появятся содержимое, связи и история редакций.', 'Content, links and revision history will appear here.')}</p></div>}</article></div>
}
function EntityRow({ item, project, selected, view }: { item: Entity; project: string; selected: boolean; view: View }) {
  const { t } = usePreferences()
  const detail = useResource<Detail>(entityPath(project, item.id))
  const title = detail.state === 'ready' ? titleOf(detail.value.latest) : ''
  return <a className={'entity ' + (selected ? 'selected' : '')} href={href(project, item.id, undefined, view)} aria-current={selected ? 'page' : undefined}>
    <div className="entity-meta"><span>{kindLabel(t,item.kind)}</span><span>v{item.head_rev}</span></div>
    <div className="entity-title" title={title || item.id}>{title || (detail.state === 'loading' ? t('Загрузка названия…', 'Loading title…') : item.id)}</div>
    {title && <div className="entity-id" title={item.id}>{item.id.length > 8 ? item.id.slice(0, 8) + '…' : item.id}</div>}
    <div className="badges"><Badge>{statusLabel(t,item.normative_status)}</Badge><Badge tone={item.approved_rev === null ? 'neutral' : 'approved'}>{item.approved_rev === null ? t('Без утверждения', 'Not approved') : t('Утверждена v', 'Approved v') + item.approved_rev}</Badge></div>
  </a>
}
function EntityDetail({ project, entity, rev, view }: { project: string; entity: string; rev?: number; view: View }) {
  const { t } = usePreferences()
  const path = entityPath(project, entity)
  const detail = useResource<Detail>(path)
  const history = useResource<Summary[]>(path + '/revisions')
  return <State resource={detail}>{value => <>
    <div className="detail-heading"><div><div className="eyebrow">{kindLabel(t,value.latest.kind)}</div><h1>{titleOf(value.latest) || entity}</h1></div><Badge tone="neutral">{t('Последняя v', 'Latest v')}{value.latest.rev}</Badge></div>
    <div className="status-grid"><div><small>{t('Последняя редакция', 'Latest revision')}</small><a href={href(project,entity,value.latest.rev,view)}>v{value.latest.rev}</a></div>
      <div><small>{t('Утверждённая редакция', 'Approved revision')}</small>{value.approved ? <a href={href(project,entity,value.approved.rev,view)}>v{value.approved.rev}</a> : <strong>{t('Отсутствует', 'None')}</strong>}</div>
      <div><small>{t('Статус последней редакции', 'Latest revision status')}</small><strong>{statusLabel(t,value.latest.normative_status)}</strong></div></div>
    {value.approval && <p className="muted">{t('Утверждение v', 'Approval v')}{value.approval.rev} · {t('заявлено', 'asserted by')}: {value.approval.asserted_by}</p>}
    {value.approval_events && value.approval_events.length > 0 && <ApprovalEvents project={project} entity={entity} view={view} events={value.approval_events} />}
    <RevisionCard project={project} entity={entity} rev={rev ?? value.latest.rev} latestRev={value.latest.rev} />
    <section className="card"><h2>{t('Редакции', 'Revisions')}</h2><State resource={history}>{items => <div className="history">{items.map(item => <a key={item.rev} className={(rev ?? value.latest.rev) === item.rev ? 'active' : ''} href={href(project,entity,item.rev,view)}>
      <strong>v{item.rev}</strong><span>{statusLabel(t,item.normative_status)}</span>
      {item.rev === value.latest.rev && <Badge>{t('Последняя', 'Latest')}</Badge>}{item.rev === value.approved?.rev && <Badge tone="approved">{t('Утверждена', 'Approved')}</Badge>}
    </a>)}{!items.length && <p>{t('Нет редакций', 'No revisions')}</p>}</div>}</State></section>
    <State resource={history}>{items => items.length > 1 ? <Compare key={entity + '/' + items.length} path={path} revisions={items} /> : null}</State>
  </>}</State>
}
function formatEventTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}
function ApprovalEvents({ project, entity, view, events }: { project: string; entity: string; view: View; events: ApprovalEvent[] }) {
  const { t } = usePreferences()
  return <section className="card">
    <div className="detail-heading"><h2>{t('История утверждений и событий', 'Approval & event history')}</h2><Badge tone="neutral">{events.length}</Badge></div>
    <div className="approval-events">{events.map(event => <div key={event.event_id} className={'approval-event' + (event.revoked ? ' is-revoked' : '')}>
      <div className="approval-event-head">
        <div className="badges">
          <Badge tone={event.approval_kind === 'revocation' ? 'danger' : event.revoked ? 'neutral' : 'approved'}>{approvalKindLabel(t, event.approval_kind)}</Badge>
          {event.revoked && <Badge tone="danger">REVOKED</Badge>}
          <Badge tone="neutral">{event.channel}</Badge>
        </div>
        <a href={href(project, entity, event.rev, view)}><strong>v{event.rev}</strong></a>
      </div>
      <div className="approval-event-meta">
        <span><strong>{t('Кто', 'By')}:</strong> {event.asserted_by}</span>
        <span><strong>{t('Когда', 'At')}:</strong> {formatEventTime(event.created_at)}</span>
        <span className="muted"><code>{event.approval_kind}</code></span>
      </div>
      {event.reason && <p className="approval-event-reason"><strong>{t('Причина', 'Reason')}:</strong> {event.reason}</p>}
      {event.revokes_event_id && <div className="approval-event-ref muted">{t('Отзывает событие', 'Revokes event')}: <code>{event.revokes_event_id}</code></div>}
      <div className="approval-event-ref muted"><code>{event.event_id}</code></div>
    </div>)}</div>
  </section>
}
function RevisionCard({ project, entity, rev, latestRev }: { project: string; entity: string; rev: number; latestRev: number }) {
  const { t } = usePreferences()
  const result = useResource<Revision>(entityPath(project, entity) + '/revisions/' + rev)
  return <State resource={result}>{value => <section className="card">
    <h2>{t('Редакция', 'Revision')} v{value.rev}{value.rev !== latestRev && titleOf(value) ? ': ' + titleOf(value) : ''}</h2><div className="badges"><Badge>{t('Нормативный статус', 'Normative status')}: {statusLabel(t,value.normative_status)}</Badge></div>
    <h3>{t('Содержимое', 'Content')}</h3><StructuredFields value={value.content} />
    <h3>{t('Связи с точными редакциями', 'Revision-pinned links')}</h3>{value.links.length ? <div className="links">{value.links.map(link => <RevisionLink key={JSON.stringify(link)} project={project} link={link} />)}</div> : <p className="muted">{t('Нет связей', 'No links')}</p>}
    <details className="technical"><summary>{t('Технические данные и целостность', 'Technical data & integrity')}</summary>
      <dl className="fields"><div><dt>UUID</dt><dd><code>{value.entity_id}</code></dd></div><div><dt>SHA-256</dt><dd><code>{value.digest}</code></dd></div><div><dt>base_rev</dt><dd>{value.base_rev}</dd></div></dl>
      <h3>{t('Происхождение', 'Provenance')}</h3><JsonValue value={value.provenance} />
      <h3>JSON</h3><JsonValue value={value} />
    </details>
  </section>}</State>
}
function RevisionLink({ project, link }: { project: string; link: Link }) {
  const { t } = usePreferences()
  const result = useResource<Revision>(entityPath(project, link.target_id) + '/revisions/' + link.target_rev)
  const title = result.state === 'ready' ? titleOf(result.value) : ''
  return <a href={href(project, link.target_id, link.target_rev, 'traceability')}>
    <strong>{title || (result.state === 'loading' ? t('Загрузка названия…', 'Loading title…') : link.target_id)}</strong><span>v{link.target_rev}</span>
    <span className="link-type">{link.rel_type}{result.state === 'error' && ' · ' + t('Название недоступно', 'Title unavailable')}</span>
    {title && <code title={link.target_id}>{link.target_id}</code>}
  </a>
}
function Compare({ path, revisions }: { path: string; revisions: Summary[] }) {
  const { t } = usePreferences()
  const [before, setBefore] = useState(revisions[revisions.length-2].rev)
  const [after, setAfter] = useState(revisions[revisions.length-1].rev)
  const left = useResource<Revision>(path + '/revisions/' + before)
  const right = useResource<Revision>(path + '/revisions/' + after)
  const options = revisions.map(r => <option key={r.rev} value={r.rev}>v{r.rev} · {statusLabel(t,r.normative_status)}</option>)
  return <details className="card comparison"><summary>{t('Сравнение редакций', 'Compare revisions')}</summary><div className="compare-select">
    <label>{t('Было', 'Before')}<select value={before} onChange={e => setBefore(Number(e.target.value))}>{options}</select></label>
    <label>{t('Стало', 'After')}<select value={after} onChange={e => setAfter(Number(e.target.value))}>{options}</select></label></div>
    <State resource={left}>{a => <State resource={right}>{b => <RevisionComparison before={a} after={b} />}</State>}</State>
  </details>
}
function RevisionComparison({ before, after }: { before: Revision; after: Revision }) {
  const { t } = usePreferences()
  const fields = (left: Record<string,unknown>, right: Record<string,unknown>) =>
    [...new Set([...Object.keys(left),...Object.keys(right)])].sort().map(key => {
      const a = left[key], b = right[key]
      const fieldText = (value: unknown) => value === undefined ? '' : key + ':\n' + (typeof value === 'string' && value !== '' ? value : JSON.stringify(value, null, 2))
      return <div className="diff-field" key={key}>
        <DiffText before={fieldText(a)} after={fieldText(b)} beforeLabel={t('Было', 'Before')} afterLabel={t('Стало', 'After')} /></div>
    })
  const {content: ac, provenance: ap, ...am} = before
  const {content: bc, provenance: bp, ...bm} = after
  return <><h3>{t('Содержимое', 'Content')}</h3>{fields(ac,bc)}<h3>{t('Происхождение', 'Provenance')}</h3>{fields(ap,bp)}<h3>{t('Метаданные и связи', 'Metadata & links')}</h3>{fields(am,bm)}</>
}
createRoot(document.getElementById('root')!).render(<PreferencesProvider><App /></PreferencesProvider>)
