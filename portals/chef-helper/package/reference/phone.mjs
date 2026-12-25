// An executable reference of what the phone does with this package, for tests: the declared tables and their column
// checks, the workflow engine (triggers, gates, conditions, references, failure rules), the kitchen analysis step,
// and the two ways in: the app's page channel and the agent API. Time, camera and analysis are supplied by the test.
// It follows the published step contract (bridgit.cc/applets/authoring/workflow-steps.md). It is not the phone: a real
// device still has to run the package before release.
const FIELDS = { // per step type, besides the common ones
  lookup: ['hours', 'limit', 'since', 'table', 'where'], update: ['row', 'set', 'table'], stop: [], record: ['for_each', 'row', 'table'],
  service: ['area', 'max_items', 'operation', 'photo', 'service', 'session_s', 'tip_gap_s']
}
const COMMON = ['type', 'id', 'only_if', 'on_error', 'retries']
const ID = /^[a-z][a-z0-9_]{0,31}$/
const HOUR = 3600000

/** The checks the phone makes at install, for the parts this package uses. Returns the problems. */
export function problems(pkg) {
  const out = [], tables = Object.fromEntries(pkg.processing.tables.map(t => [t.id, t]))
  const bad = (at, why) => out.push(at + ': ' + why)
  const rowsOf = (at, o) => {
    const t = tables[o.table]
    if (!t) return bad(at, 'unknown table ' + o.table)
    if (o.where && (!Object.hasOwn(t.columns, o.where.column) || !Object.hasOwn(o.where, 'is') || Object.keys(o.where).length !== 2)) bad(at, 'where must be {column, is} with a declared column')
    if (o.hours !== undefined && !(Number.isInteger(o.hours) && o.hours >= 1 && o.hours <= 720)) bad(at, 'hours must be 1-720')
  }
  const ref = (at, v, ids, given) => {
    if (v === null || typeof v !== 'object') return
    if (Object.keys(v).length !== 1) return bad(at, 'a reference stands alone')
    if (v.$step !== undefined && !ids.has(String(v.$step).split('.')[0])) bad(at, 'names no earlier step: ' + v.$step)
    if (v.$trigger?.startsWith('with.') && !given.includes(v.$trigger.slice(5))) bad(at, 'undeclared trigger value ' + v.$trigger)
  }
  const condition = (at, c, ids, flow, nested) => {
    for (const group of ['all', 'any']) if (c[group]) {
      if (nested || Object.keys(c).length !== 1 || c[group].length < 2 || c[group].length > 8) return bad(at, group + ' takes 2-8 tests and does not nest')
      return c[group].forEach(x => condition(at, x, ids, flow, true))
    }
    const source = ['step', 'count'].filter(s => s in c), tests = Object.keys(c).filter(k => k !== source[0])
    if (source.length !== 1 || tests.length !== 1) return bad(at, 'a test has one source and one comparison')
    if (source[0] === 'step') { if (flow) bad(at, 'a gate cannot read a step'); else ref(at, { $step: c.step }, ids, []) }
    else { rowsOf(at, c.count); if (!['at_least', 'below'].includes(tests[0])) bad(at, 'count takes at_least or below') }
  }
  for (const f of pkg.processing.flows) {
    const given = Object.keys(f.trigger.with ?? {}), ids = new Set()
    if (!/^[a-z][a-z0-9_]{0,23}$/.test(f.id)) bad(f.id, 'invalid flow id')
    if (f.trigger.type === 'interval' && !(f.trigger.seconds >= 10 && f.trigger.seconds <= 86400)) bad(f.id, 'interval must be 10-86400 seconds')
    if (f.only_if) condition(f.id + '.only_if', f.only_if, ids, true)
    if (f.max_paid_per_day !== undefined && !(f.max_paid_per_day >= 1 && f.max_paid_per_day <= 500 && f.steps.some(s => s.type === 'service'))) bad(f.id, 'max_paid_per_day is 1-500 and goes with a paid step')
    if (f.steps.length < 1 || f.steps.length > 32) bad(f.id, 'a flow has 1-32 steps')
    f.steps.forEach((s, i) => {
      const at = f.id + '.' + (s.id ?? i), allowed = FIELDS[s.type]
      if (!allowed) return bad(at, 'step type ' + s.type + ' is not in this reference')
      for (const k of Object.keys(s)) if (!allowed.includes(k) && !COMMON.includes(k)) bad(at, k + ' is not a field of ' + s.type)
      if (s.id && (!ID.test(s.id) || ids.has(s.id))) bad(at, 'invalid or repeated step id')
      if (s.only_if) condition(at + '.only_if', s.only_if, ids, false)
      if (s.type === 'lookup') rowsOf(at, s)
      if (s.type === 'service') {
        if (s.on_error === 'retry') bad(at, 'a signed service is never retried')
        if (s.operation === 'scan') ref(at, s.photo, ids, given); else if (s.photo || s.area) bad(at, 'observe takes its own frame')
      }
      if (s.type === 'record' || s.type === 'update') {
        const t = tables[s.table], values = s.type === 'record' ? s.row : s.set
        if (!t) return bad(at, 'unknown table ' + s.table)
        if (s.type === 'update') ref(at, s.row, ids, given)
        if (s.for_each) ref(at, s.for_each, ids, given)
        for (const [k, v] of Object.entries(values)) {
          if (!Object.hasOwn(t.columns, k)) bad(at, k + ' is not a column of ' + s.table)
          if (v && typeof v === 'object' && v.$item !== undefined) { if (!s.for_each) bad(at, '$item goes with for_each') } else ref(at, v, ids, given)
          if (typeof v === 'string' && t.columns[k]?.type === 'choice' && !t.columns[k].options.includes(v)) bad(at, v + ' is not an option of ' + k)
        }
      }
      if (s.id) ids.add(s.id)
    })
  }
  return out
}

/** Thrown by a step. http 5xx or 408 from a step that may have had an effect means the outcome is unknown. */
export class StepError extends Error { constructor(code, http, message) { super(message ?? code); this.code = code; this.http = http } }

export class Phone {
  /**
   * analyse(mode, body) → the hosted answer, or throws StepError. camera() → true when a frame could be taken.
   */
  constructor(pkg, { now = 1_800_000_000_000, analyse, camera = () => true, hardware = { camera: 'present', speaker: 'present' } } = {}) {
    Object.assign(this, { pkg, now, analyse, camera, hardware, paused: false, spoken: [], sent: [], runs: [], pressed: [], budget: 'ok', seq: 0, preview: null })
    this.tables = Object.fromEntries(pkg.processing.tables.map(t => [t.id, []]))
    this.next = Object.fromEntries(pkg.processing.flows.map(f => [f.id, now]))
  }
  spec(id) { const t = this.pkg.processing.tables.find(t => t.id === id); if (!t) throw new StepError('not_found', 404, 'No table ' + id); return t }
  coerce(table, values) {
    const out = {}
    for (const [k, v] of Object.entries(values)) {
      const c = this.spec(table).columns[k], refuse = why => { throw new StepError('invalid_row', 422, (c?.label ?? k) + ' ' + why) }
      if (!c) refuse('is not a column')
      if (v === null || v === undefined) continue
      if (c.type === 'choice' && !c.options.includes(v)) refuse('must be one of ' + c.options.join(', '))
      if (c.type === 'boolean' && typeof v !== 'boolean') refuse('must be true or false')
      if (c.type === 'text' && (typeof v !== 'string' || v.length > 1024)) refuse('must be text of at most 1024 characters')
      if ((c.type === 'number' || c.type === 'integer') && !Number.isFinite(v)) refuse('must be a number')
      if (c.type === 'time' && Number.isNaN(Date.parse(v))) refuse('must be an ISO time')
      if (c.type === 'photo' && !/^kept:[a-z0-9]{1,40}$/.test(v)) refuse('must be a kept photo')
      out[k] = v
    }
    return out
  }
  add(table, values) {
    const row = { id: 'r' + String(++this.seq).padStart(6, '0'), at: this.now, values: this.coerce(table, values) }, list = this.tables[table]
    list.push(row)
    if (list.length > this.spec(table).max_rows) list.shift()
    return structuredClone(row)
  }
  update(table, id, set) {
    this.spec(table)
    const row = this.tables[table].find(r => r.id === id)
    if (!row) throw new StepError('row_not_found', 404, 'That row is gone.')
    const next = { ...row.values, ...set }
    row.values = this.coerce(table, next)
    if (table === 'activity' && (set.watching === false || set.muted === true)) this.silenced = true
    return structuredClone(row)
  }
  newest(table, where, sinceMs) {
    return this.tables[table].filter(r => (!where || r.values[where.column] === where.is) && (sinceMs === undefined || r.at >= sinceMs)).sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1))
  }
  settings() { return this.newest('activity', { column: 'kind', is: 'settings' })[0]?.values }

  // ---- the engine -----------------------------------------------------------------------------------------------
  holds(c, read) {
    if (c.all) return c.all.every(x => this.holds(x, read))
    if (c.any) return c.any.some(x => this.holds(x, read))
    const v = c.count ? this.newest(c.count.table, c.count.where, c.count.hours && this.now - c.count.hours * HOUR).length : read(c.step)
    if ('exists' in c) return (v !== undefined && v !== null) === c.exists
    if ('is' in c) return v === c.is
    if ('at_least' in c) return typeof v === 'number' && v >= c.at_least
    if ('below' in c) return typeof v === 'number' && v < c.below
    throw new Error('Test not in this reference')
  }
  async run(flow, given) {
    const f = this.pkg.processing.flows.find(f => f.id === flow), results = {}, trigger = { type: f.trigger.type, at: new Date(this.now).toISOString(), with: given ?? {} }
    const path = (o, p) => p.split('.').reduce((v, k) => v?.[k], o), read = p => path(results, p)
    const fill = (v, item) => v === null || typeof v !== 'object' ? v : '$step' in v ? read(v.$step) : '$trigger' in v ? path(trigger, v.$trigger) : path(item, v.$item)
    const row = (o, item) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fill(v, item)]))
    if (this.paused) return null
    if (f.only_if && !this.holds(f.only_if)) return null // a skipped start: no run, nothing captured or charged
    const run = { flow, at: this.now, status: 'completed', steps: [] }
    this.runs.push(run)
    for (const s of f.steps) {
      const entry = { id: s.id, status: 'ok' }
      run.steps.push(entry)
      if (s.only_if && !this.holds(s.only_if, read)) { entry.status = 'skipped'; continue }
      try {
        let r = {}
        if (s.type === 'lookup') { const rows = this.newest(s.table, s.where, s.hours && this.now - s.hours * HOUR); r = { count: rows.length, row: rows[0] ? { id: rows[0].id, at: rows[0].at, ...rows[0].values } : null } }
        else if (s.type === 'update') r = { row_id: this.update(s.table, fill(s.row), row(s.set)).id }
        else if (s.type === 'record') {
          if (s.for_each) { const ids = fill(s.for_each).slice(0, 50).map(x => this.add(s.table, row(s.row, x)).id); r = { count: ids.length, row_ids: ids } } else r = { row_id: this.add(s.table, row(s.row)).id }
        } else if (s.type === 'service') r = await (s.operation === 'scan' ? this.scan(fill(s.photo)) : this.observe(s))
        if (s.id) results[s.id] = r
        if (s.type === 'stop') break
      } catch (e) {
        if (!(e instanceof StepError)) throw e
        const unknown = e.http >= 500 || e.http === 408 // it may have happened: never repeated, and the run stops
        entry.status = unknown ? 'unknown_outcome' : 'failed'; entry.error = e.code
        if (unknown || s.on_error !== 'skip') { run.status = entry.status; break }
      }
    }
    return run
  }
  async scan(photo) {
    if (!photo) throw new StepError('photo_not_found', 404)
    if (this.budget === 'out') throw new StepError('budget_out', 429)
    this.sent.push({ mode: 'scan', photo })
    return this.analyse('scan', { photo })
  }
  // The kitchen step in observe mode: gate, frame, analysis, record, speak. Anything that changed meanwhile discards the answer.
  async observe(step) {
    const s = this.settings(), on = v => v?.watching === true && v.started_at > 0 && this.now - v.started_at >= 0 && this.now - v.started_at < step.session_s * 1000
    if (!on(s)) return { skipped: true }
    const lens = s.camera === 'front' ? 'front' : 'rear', same = () => { const v = this.settings(); return on(v) && v.started_at === s.started_at && (v.camera === 'front' ? 'front' : 'rear') === lens }
    if (!this.camera(lens)) throw new StepError('camera_unavailable', 409)
    this.preview = { image: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==', at: this.now, camera: lens, started_at: s.started_at }
    if (this.budget === 'out') throw new StepError('budget_out', 429)
    const last = this.newest('activity', { column: 'kind', is: 'tip' })[0]
    const body = { goals: s.goals ?? '', pantry: this.tables.ingredients.map(r => ({ label: r.values.label, note: r.values.note ?? '' })), previous_tip: last?.values.tip ?? '' }
    this.sent.push({ mode: 'observe', lens, ...body })
    const answer = await this.analyse('observe', body)
    if (!same()) return { skipped: true }
    let tip = answer.cooking ? answer.tip : ''
    if (last && (this.now - last.at < step.tip_gap_s * 1000 || last.values.tip === tip)) tip = ''
    this.add('activity', { kind: tip ? 'tip' : 'observation', cooking: answer.cooking, action: answer.action, tip })
    if (tip && this.settings().muted !== true) this.spoken.push(tip)
    return { cooking: answer.cooking, action: answer.action, tip }
  }
  /** Lets [seconds] pass, starting every interval flow when it is due. */
  async pass(seconds) {
    for (let i = 0; i < seconds; i++) {
      this.now += 1000
      for (const f of this.pkg.processing.flows) if (f.trigger.type === 'interval' && this.now >= this.next[f.id]) { this.next[f.id] = this.now + f.trigger.seconds * 1000; await this.run(f.id) }
    }
  }
  /** The Read kitchen photos button: one run per photo that is not done. */
  async readAll() { for (const r of this.tables.photos.filter(r => r.values.status !== 'done')) await this.run('read', { row: r.id, photo: r.values.photo, area: r.values.area }) }

  // ---- the ways in ----------------------------------------------------------------------------------------------
  /** window.BridgitApp's methods. */
  async bridge(method, a) {
    const listed = this.pkg.ui.portal
    if (method !== 'hello' && a.table && !listed.tables.includes(a.table)) throw new Error('The portal can’t change that table.')
    switch (method) {
      case 'hello': return { version: 5, installId: 'phone-1', applets: [this.pkg.id] }
      case 'state': return { batch: null, paused: this.paused, preview: this.preview && this.settings()?.watching && this.now - this.preview.at <= 45000 ? this.preview : null }
      case 'rows': return { rows: structuredClone(this.newest(a.table).slice(0, 1000)) }
      case 'addRow': return { row: this.add(a.table, a.values) }
      case 'updateRow': this.update(a.table, a.row, a.set); return {}
      case 'deleteRow': { const i = this.tables[a.table].findIndex(r => r.id === a.row); if (i < 0) throw new Error('That row is already gone.'); this.tables[a.table].splice(i, 1); return {} }
      case 'press': if (!listed.actions.includes(a.button)) throw new Error('The portal can’t press that.'); this.pressed.push(a.button); if (a.button === 'scan') await this.readAll(); return {}
      default: throw new Error('Unknown request.')
    }
  }
  /** fetch() against the agent API. */
  fetch = async (url, { method = 'GET', headers = {}, body } = {}) => {
    const u = new URL(url), reply = (status, json) => new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } })
    if (headers.authorization !== 'Bearer test-key') return reply(401, { error: 'unauthorized', message: 'Unknown key.' })
    const flat = r => ({ id: r.id, at: r.at, by: { type: 'agent' }, ...r.values }), b = body ? JSON.parse(body) : {}, p = u.pathname.replace('/v1', '')
    const view = () => ({ id: 'ai1', package_id: this.pkg.id, status: this.paused ? 'paused' : 'active', lifecycle: { state: this.paused ? 'paused' : 'running' } })
    try {
      if (p === '/applets/installed') return reply(200, { installed: [view()] })
      if (p === '/applets/installed/ai1') return reply(200, view())
      if (p === '/applets/installed/ai1/pause') { this.paused = b.paused; return reply(200, view()) }
      if (p === '/applets/ai1/budget') return reply(200, { state: this.budget })
      if (p === '/device/profile') return reply(200, { device: { name: 'Kitchen tablet', hardware: this.hardware } })
      const [, table, row] = p.match(/^\/applets\/installed\/ai1\/tables\/([a-z]+)\/rows(?:\/([a-z0-9]+))?$/) ?? []
      if (!table) return reply(404, { error: 'not_found', message: 'No such endpoint.' })
      if (method === 'POST') return reply(200, flat(this.add(table, b.row)))
      if (method === 'PATCH') return reply(200, flat(this.update(table, row, b.set)))
      if (method === 'DELETE') { this.tables[table] = this.tables[table].filter(r => r.id !== row); return reply(200, { deleted: row }) }
      const limit = Number(u.searchParams.get('limit') ?? 50), all = this.tables[table].filter(r => r.id > (u.searchParams.get('since') ?? '')), page = all.slice(0, limit)
      return reply(200, { items: page.map(flat), count: all.length, next: all.length > limit ? page.at(-1).id : null })
    } catch (e) { return reply(e.http ?? 500, { error: e.code ?? 'internal_error', message: e.message }) }
  }
}
