import { useEffect, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { DiffText } from './DiffText'
import './style.css'

type Project = { id: string; name: string }
type Entity = { id: string; kind: string; head_rev: number; approved_rev: number | null; normative_status: string | null }
type Link = { target_id: string; target_rev: number; rel_type: string }
type Summary = { rev: number; digest: string; normative_status: string | null }
type Revision = Summary & { project_id: string; entity_id: string; kind: string; base_rev: number; content: Record<string, unknown>; provenance: Record<string, unknown>; links: Link[] }
type Detail = { latest: Revision; approved: Revision | null; approval: { rev: number; digest: string; asserted_by: string } | null }
type Resource<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'error'; error: string }
const kindLabels: Record<string, string> = {
  source: 'Источник', intent: 'Намерение', term: 'Термин', requirement: 'Требование',
  evidence_ref: 'Ссылка на свидетельство', check_action: 'Действие проверки', check_result: 'Результат проверки', evidence: 'Свидетельство',
}
const kindLabel = (kind: string) => kindLabels[kind] ?? kind
const statusLabel = (status: string | null) => status ?? 'Не задан'
const entityPath = (project: string, entity?: string) =>
  '/projects/' + encodeURIComponent(project) + '/entities' + (entity ? '/' + encodeURIComponent(entity) : '')
const href = (project: string, entity?: string, rev?: number) =>
  '#/' + [project, entity, rev].filter(v => v !== undefined).map(v => encodeURIComponent(String(v))).join('/')
function useRoute() {
  const [hash, setHash] = useState(location.hash)
  useEffect(() => {
    const update = () => setHash(location.hash)
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])
  const parts = hash.replace(/^#\/?/, '').split('/')
  const revision = Number(parts[2])
  return { project: parts[0] || '', entity: parts[1] || '', rev: Number.isSafeInteger(revision) && revision > 0 ? revision : undefined }
}

// Adapted from the existing registry resource pattern: scope is part of the key,
// and aborting an obsolete request prevents project or revision data from leaking into the next view.
function useResource<T>(path: string): Resource<T> {
  const [result, setResult] = useState<{ path: string; data: Resource<T> }>({ path, data: { state: 'loading' } })
  useEffect(() => {
    const controller = new AbortController()
    setResult({ path, data: { state: 'loading' } })
    fetch(path, { signal: controller.signal, headers: { Accept: 'application/json' } })
      .then(async response => {
        if (!response.ok) throw new Error('Не удалось загрузить данные (HTTP ' + response.status + ')')
        return await response.json() as T
      })
      .then(value => {
        if (!controller.signal.aborted) setResult({ path, data: { state: 'ready', value } })
      }, error => {
        if (!controller.signal.aborted) setResult({ path, data: { state: 'error', error: error instanceof Error ? error.message : 'Ошибка загрузки' } })
      })
    return () => controller.abort()
  }, [path])
  return result.path === path ? result.data : { state: 'loading' }
}
function State<T>({ resource, children }: { resource: Resource<T>; children: (value: T) => ReactNode }) {
  if (resource.state === 'loading') return <p role="status" className="notice">Загрузка…</p>
  if (resource.state === 'error') return <p role="alert" className="notice error">{resource.error}</p>
  return <>{children(resource.value)}</>
}
function Badge({ children, tone = '' }: { children: ReactNode; tone?: string }) {
  return <span className={'badge ' + tone}>{children}</span>
}
function JsonValue({ value }: { value: unknown }) {
  return <pre>{typeof value === 'string' && value !== '' ? value : JSON.stringify(value, null, 2)}</pre>
}
function ObjectFields({ value }: { value: Record<string, unknown> }) {
  return Object.keys(value).length ? <dl className="fields">{Object.entries(value).map(([key, data]) =>
    <div key={key}><dt>{key}</dt><dd><JsonValue value={data} /></dd></div>)}</dl> : <p className="muted">Нет данных</p>
}
function App() {
  const route = useRoute()
  const projects = useResource<Project[]>('/projects')
  return <>
    <header className="top"><div><div className="brand">EFER <span>Registry</span></div><div className="subtitle">Evidence-First Engineering</div></div><Badge tone="neutral">Экспериментальный · чтение</Badge></header>
    <main><State resource={projects}>{items => {
      const current = items.find(p => p.id === route.project) ?? (!route.project ? items[0] : undefined)
      return <>
        <div className="project-bar"><label htmlFor="project">Проект</label><select id="project" value={current?.id ?? ''} onChange={event => { location.hash = href(event.target.value) }}>
          {!current && <option value="">Выберите проект</option>}
          {items.map(p => <option key={p.id} value={p.id}>{p.name} · {p.id.slice(0, 8)}</option>)}
        </select>{current && <small className="muted project-id">{current.id}</small>}</div>
        {!items.length ? <p className="notice">В реестре ещё нет проектов.</p> : !current ? <p role="alert" className="notice error">Проект не найден.</p> :
          <Workspace key={current.id} project={current.id} entity={route.project === current.id ? route.entity : ''} rev={route.project === current.id ? route.rev : undefined} />}
      </>
    }}</State></main>
  </>
}
function Workspace({ project, entity, rev }: { project: string; entity: string; rev?: number }) {
  const list = useResource<Entity[]>(entityPath(project))
  const [kind, setKind] = useState('')
  const [normative, setNormative] = useState('')
  const [query, setQuery] = useState('')
  return <div className="workspace"><aside className="sidebar">
    <h2>Сущности</h2><State resource={list}>{items => {
      const kinds = [...new Set(items.map(item => item.kind))].sort()
      const statuses = [...new Set(items.map(item => item.normative_status))].sort((a,b) => statusLabel(a).localeCompare(statusLabel(b)))
      const filtered = items.filter(item => (!kind || item.kind === kind) &&
        (!normative || JSON.stringify(item.normative_status) === normative) &&
        (!query || (item.id + ' ' + item.kind + ' ' + kindLabel(item.kind)).toLowerCase().includes(query.toLowerCase())))
      return <>
        <label>Поиск по ID или типу<input value={query} onChange={e => setQuery(e.target.value)} placeholder="Найти сущность" /></label>
        <div className="filters"><label>Тип<select value={kind} onChange={e => setKind(e.target.value)}><option value="">Все типы</option>{kinds.map(k => <option key={k} value={k}>{kindLabel(k)}</option>)}</select></label>
        <label>Нормативный статус<select value={normative} onChange={e => setNormative(e.target.value)}><option value="">Все статусы</option>{statuses.map(s => <option key={JSON.stringify(s)} value={JSON.stringify(s)}>{statusLabel(s)}</option>)}</select></label></div>
        <div className="count">{filtered.length} из {items.length}</div>
        <nav aria-label="Сущности">{filtered.map(item => <a key={item.id} className={'entity ' + (entity === item.id ? 'selected' : '')} href={href(project,item.id)} aria-current={entity === item.id ? 'page' : undefined}>
          <div className="entity-title">{kindLabel(item.kind)} <span className="muted">v{item.head_rev}</span></div>
          <div className="entity-id">{item.id}</div>
          <div className="badges"><Badge>{statusLabel(item.normative_status)}</Badge><Badge tone={item.approved_rev === null ? 'neutral' : 'approved'}>{item.approved_rev === null ? 'Без утверждения' : 'Утверждена v' + item.approved_rev}</Badge></div>
        </a>)}</nav>{!filtered.length && <p className="notice">{items.length ? 'Нет совпадений' : 'Нет сущностей'}</p>}
      </>
    }}</State>
  </aside><article className="detail">{entity ? <EntityDetail key={project + '/' + entity} project={project} entity={entity} rev={rev} /> : <div className="empty"><h2>Выберите сущность</h2><p>Здесь появятся содержимое, связи и история редакций.</p></div>}</article></div>
}
function EntityDetail({ project, entity, rev }: { project: string; entity: string; rev?: number }) {
  const path = entityPath(project, entity)
  const detail = useResource<Detail>(path)
  const history = useResource<Summary[]>(path + '/revisions')
  return <State resource={detail}>{value => <>
    <div className="detail-heading"><div><div className="eyebrow">{value.latest.kind}</div><h1>{kindLabel(value.latest.kind)}</h1><p className="muted entity-id">{entity}</p></div><Badge tone="neutral">Последняя v{value.latest.rev}</Badge></div>
    <div className="status-grid"><div><small>Последняя редакция</small><a href={href(project,entity,value.latest.rev)}>v{value.latest.rev}</a></div>
      <div><small>Утверждённая редакция</small>{value.approved ? <a href={href(project,entity,value.approved.rev)}>v{value.approved.rev}</a> : <strong>Отсутствует</strong>}</div>
      <div><small>Нормативный статус последней</small><strong>{statusLabel(value.latest.normative_status)}</strong></div></div>
    {value.approval && <p className="muted">Утверждение v{value.approval.rev} · заявлено: {value.approval.asserted_by}</p>}
    <section className="card"><h2>Редакции</h2><State resource={history}>{items => <div className="history">{items.map(item => <a key={item.rev} className={(rev ?? value.latest.rev) === item.rev ? 'active' : ''} href={href(project,entity,item.rev)}>
      <strong>v{item.rev}</strong><span>{statusLabel(item.normative_status)}</span><code>{item.digest.slice(0,12)}</code>
      {item.rev === value.latest.rev && <Badge>Последняя</Badge>}{item.rev === value.approved?.rev && <Badge tone="approved">Утверждена</Badge>}
    </a>)}{!items.length && <p>Нет редакций</p>}</div>}</State></section>
    <RevisionCard project={project} entity={entity} rev={rev ?? value.latest.rev} />
    <State resource={history}>{items => items.length > 1 ? <Compare key={entity + '/' + items.length} path={path} revisions={items} /> : null}</State>
  </>}</State>
}
function RevisionCard({ project, entity, rev }: { project: string; entity: string; rev: number }) {
  const result = useResource<Revision>(entityPath(project, entity) + '/revisions/' + rev)
  return <State resource={result}>{value => <section className="card">
    <h2>Редакция v{value.rev}</h2><div className="badges"><Badge>Нормативный статус: {statusLabel(value.normative_status)}</Badge><Badge>Базовая: {value.base_rev || 'нет'}</Badge></div>
    <p className="digest">SHA-256: <code>{value.digest}</code></p>
    <h3>Содержимое</h3><ObjectFields value={value.content} />
    <h3>Происхождение</h3><ObjectFields value={value.provenance} />
    <h3>Связи с точными редакциями</h3>{value.links.length ? <div className="links">{value.links.map(link => <a key={JSON.stringify(link)} href={href(project,link.target_id,link.target_rev)}>
      <strong>{link.rel_type}</strong><span>v{link.target_rev}</span><code>{link.target_id}</code>
    </a>)}</div> : <p className="muted">Нет связей</p>}
  </section>}</State>
}
function Compare({ path, revisions }: { path: string; revisions: Summary[] }) {
  const [before, setBefore] = useState(revisions[revisions.length-2].rev)
  const [after, setAfter] = useState(revisions[revisions.length-1].rev)
  const left = useResource<Revision>(path + '/revisions/' + before)
  const right = useResource<Revision>(path + '/revisions/' + after)
  const options = revisions.map(r => <option key={r.rev} value={r.rev}>v{r.rev} · {r.digest.slice(0,12)}</option>)
  return <section className="card"><h2>Сравнение редакций</h2><div className="compare-select">
    <label>Было<select value={before} onChange={e => setBefore(Number(e.target.value))}>{options}</select></label>
    <label>Стало<select value={after} onChange={e => setAfter(Number(e.target.value))}>{options}</select></label></div>
    <State resource={left}>{a => <State resource={right}>{b => <RevisionComparison before={a} after={b} />}</State>}</State>
  </section>
}
function RevisionComparison({ before, after }: { before: Revision; after: Revision }) {
  const fields = (left: Record<string,unknown>, right: Record<string,unknown>) =>
    [...new Set([...Object.keys(left),...Object.keys(right)])].sort().map(key => {
      const a = left[key], b = right[key]
      const plainText = typeof a === 'string' && typeof b === 'string' && a !== '' && b !== ''
      const fieldText = (value: unknown) => value === undefined ? '' : key + ':\n' + (plainText ? String(value) : JSON.stringify(value, null, 2))
      return <div className="diff-field" key={key}>
        <DiffText before={fieldText(a)} after={fieldText(b)} /></div>
    })
  const {content: ac, provenance: ap, ...am} = before
  const {content: bc, provenance: bp, ...bm} = after
  return <><h3>Содержимое</h3>{fields(ac,bc)}<h3>Происхождение</h3>{fields(ap,bp)}<h3>Метаданные и связи</h3>{fields(am,bm)}</>
}
createRoot(document.getElementById('root')!).render(<App />)
