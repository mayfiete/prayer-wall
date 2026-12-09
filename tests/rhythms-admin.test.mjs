import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

function nodes(tree) {
  if (!tree || typeof tree !== 'object') return []
  if (Array.isArray(tree)) return tree.flatMap(nodes)
  return [tree, ...nodes(tree.props?.children)]
}

function allText(tree) {
  return nodes(tree).flatMap(n => [n.props?.children].flat()).filter(c => typeof c === 'string').join(' ')
}

// One active rhythm with no category links.
async function mount(props = {}) {
  const state = []
  const effects = []
  const tablesRead = []
  let cursor = 0
  const exports = {}
  const jsx = (type, p) => ({ type, props: p })
  const code = ts.transpileModule(readFileSync('src/presentation/pages/admin/RhythmsAdmin.tsx', 'utf8').replaceAll('import.meta.env', '({})'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  vm.runInNewContext(code, {
    exports, Error, Promise, Map, Set,
    require(id) {
      if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx }
      if (id === 'lucide-react') return new Proxy({}, { get: (_, name) => name })
      if (id === 'react') return {
        useState(initial) {
          const index = cursor++
          if (!(index in state)) state[index] = initial
          return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value }]
        },
        useCallback: fn => fn,
        useEffect: callback => { effects.push(callback) },
      }
      throw new Error(`Unexpected import: ${id}`)
    },
  })
  const rhythm = {
    id: 'r1', name: 'Monthly Prayer Guide', cadence: 'monthly', day_of_week: null, day_of_month: 1,
    send_time: '11:00', timezone: 'America/New_York', is_active: true, end_date: null,
  }
  const result = table => ({ data: table === 'email_rhythms' ? [rhythm] : [], error: null })
  const query = table => {
    const chain = {
      select: () => chain, eq: () => chain, in: () => chain,
      order: () => Promise.resolve(result(table)),
      then: (resolve, reject) => Promise.resolve(result(table)).then(resolve, reject),
    }
    return chain
  }
  const supabase = { from: table => { tablesRead.push(table); return query(table) } }
  const render = () => { cursor = 0; return exports.RhythmsAdmin({ supabase, wallId: 'wall', orgId: 'org', ...props }) }
  render()
  effects.splice(0).forEach(effect => effect())
  await setImmediate()
  await setImmediate()
  return { render, tablesRead }
}

test('prayer wall warns when a rhythm is linked to no category', async () => {
  const app = await mount()
  const text = allText(app.render())
  assert.match(text, /Not linked to any category/)
  assert.ok(app.tablesRead.includes('category_rhythms'))
})

test('giving wall rhythms show no category guidance and never read category links', async () => {
  const app = await mount({ linksToCategories: false })
  const text = allText(app.render())
  assert.match(text, /Monthly Prayer Guide/, 'the rhythm itself still lists')
  assert.doesNotMatch(text, /Categories tab|Not linked to any category|Sends to/)
  assert.ok(!app.tablesRead.includes('category_rhythms'))
})
