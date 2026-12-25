// One portal's section of CONFIGURATION.md, from its definition: the settings an owner or agent can change, and the
// values the package fixes. Throws when a setting is unlabelled, undeclared or unused.
import assert from 'node:assert/strict'

const cell = v => String(v).replaceAll('|', '\\|').replaceAll('\n', ' ')
const show = v => typeof v === 'boolean' ? (v ? 'On' : 'Off') : Array.isArray(v) ? (v.length ? v.map(show).join(', ') : 'None') : v ?? 'Not set'
const table = (head, rows) => ['| ' + head.join(' | ') + ' |', '|' + '---|'.repeat(head.length), ...rows.map(r => '| ' + r.map(cell).join(' | ') + ' |'), '']

function allowed(s) {
  if (s.enum) return s.enum.map(show).join(', ')
  if (s.type === 'boolean') return 'On, Off'
  if (s.type === 'array') return 'Up to ' + s.maxItems
  if (s.minimum !== undefined) return s.minimum + ' to ' + s.maximum
  return s.maxLength ? 'Up to ' + s.maxLength + ' characters' : s.type
}

const every = s => {
  const [n, unit] = s % 3600 === 0 ? [s / 3600, 'hour'] : s % 60 === 0 ? [s / 60, 'minute'] : [s, 'second']
  return 'Every ' + (n === 1 ? unit : n + ' ' + unit + 's')
}

// Names used through {"$input": name} anywhere in the package.
function used(v, names = new Set()) {
  if (Array.isArray(v)) v.forEach(x => used(x, names))
  else if (v && typeof v === 'object') {
    if (typeof v.$input === 'string') names.add(v.$input)
    Object.values(v).forEach(x => used(x, names))
  }
  return names
}

function fixed(d) {
  const p = d.processing ?? {}, out = []
  for (const w of p.watches ?? []) {
    const r = w.request, label = r.label ?? w.id
    if (Number.isFinite(r.interval_s)) out.push([label, every(r.interval_s)])
    if (Number.isFinite(r.max_paid_per_hour)) out.push([label + ': paid checks', 'At most ' + r.max_paid_per_hour + ' an hour'])
    for (const rule of r.rules ?? []) if (typeof rule.when?.by === 'string') out.push(['Rule ' + rule.id, 'By ' + rule.when.by])
  }
  for (const f of [...(p.flows ?? []), ...(p.workflow ? [{ id: 'main', ...p.workflow }] : [])])
    if (Number.isFinite(f.trigger?.seconds)) out.push(['Flow ' + f.id, every(f.trigger.seconds)])
  for (const t of p.tables ?? []) out.push([(t.label ?? t.id) + ' kept', [t.keep_days && t.keep_days + ' days', t.max_rows && 'at most ' + t.max_rows + ' rows'].filter(Boolean).join(', ')])
  const camera = d.privacy?.camera
  if (camera) out.push(['Camera photos kept', camera.retention_days + ' days'])
  const limits = d.budget?.limits ?? [['day', d.budget?.day_usd], ['month', d.budget?.month_usd]].filter(x => x[1]).map(([per, usd]) => ({ per, usd }))
  for (const l of limits) out.push(['Default budget a ' + l.per, '$' + l.usd.toFixed(2)])
  return out
}

// A package may keep its settings in a table of its own (a name and a value a row), which its page and agent read.
const ownTable = d => (d.processing?.tables ?? []).some(t => t.columns?.value && t.columns?.name?.description?.includes('config_schema'))

export function configurationOf(d) {
  const settings = Object.entries(d.config_schema?.properties ?? {}), inputs = d.ui?.inputs ?? {}, uses = used([d.processing, d.ui])
  for (const [key] of settings) {
    assert(inputs[key]?.label, d.id + ': setting ' + key + ' needs a label in ui.inputs')
    assert(Object.hasOwn(d.defaults ?? {}, key), d.id + ': setting ' + key + ' needs a default')
    assert(uses.has(key) || ownTable(d), d.id + ': nothing uses the setting ' + key)
  }
  for (const key of Object.keys(inputs)) assert(settings.some(([k]) => k === key), d.id + ': ui.inputs.' + key + ' is not in config_schema')
  const values = fixed(d)
  return ['## ' + d.name, '',
    ...(settings.length ? table(['Setting', 'Key', 'Default', 'Allowed'], settings.map(([key, s]) => [inputs[key].label, '`' + key + '`', show(d.defaults[key]), allowed(s)])) : ['This definition declares no settings.', '']),
    ...(values.length ? table(['Fixed by the package', 'Value'], values) : [])].join('\n')
}
