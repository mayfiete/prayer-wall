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

function text(node) {
  return nodes(node.props?.children).concat(node.props?.children)
    .filter(child => typeof child === 'string').join('')
}

function transpile(file, extra = {}) {
  return ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, ...extra },
  }).outputText
}

// The real copy registry, so the page shows its real fields (guide_images and
// reminder_images are both prayer-scope image fields).
function loadEmailCopy() {
  const exports = {}
  vm.runInNewContext(transpile('supabase/functions/_shared/email-copy.ts'), { exports })
  return exports
}

async function mount() {
  const state = []
  const effects = []
  let cursor = 0
  const exports = {}
  const jsx = (type, props) => ({ type, props })
  const emailCopy = loadEmailCopy()
  vm.runInNewContext(transpile('src/presentation/pages/admin/EmailCopyAdmin.tsx', { jsx: ts.JsxEmit.ReactJSX }), {
    exports, Error, Promise,
    require(id) {
      if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx }
      if (id === 'lucide-react') return new Proxy({}, { get: (_, name) => name })
      if (id.endsWith('/infrastructure/email/emailCopy')) return emailCopy
      if (id.endsWith('/infrastructure/email/emailTemplates')) return { PREVIEWABLE_EMAILS: {} }
      if (id === './EmailImagesEditor') return { EmailImagesEditor: 'EmailImagesEditor' }
      if (id === './EmailPreviewModal') return { EmailPreviewModal: 'EmailPreviewModal' }
      if (id === 'react') return {
        useState(initial) {
          const index = cursor++
          if (!(index in state)) state[index] = initial
          return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value }]
        },
        useMemo: fn => fn(),
        useCallback: fn => fn,
        useEffect: callback => { effects.push(callback) },
      }
      throw new Error(`Unexpected import: ${id}`)
    },
  })
  const supabase = {
    from: () => ({ select: () => ({ eq: () => Promise.resolve({ data: [], error: null }) }) }),
  }
  const render = () => { cursor = 0; return exports.EmailCopyAdmin({ supabase, wallId: 'wall', scope: 'prayer' }) }
  render()
  effects.splice(0).forEach(effect => effect())
  await setImmediate()
  return { render }
}

function controls(tree) {
  const all = nodes(tree)
  const editor = label => all.find(n => n.type === 'EmailImagesEditor' && n.props.label === label)
  const button = pattern => all.find(n => n.type === 'button' && pattern.test(text(n)))
  return {
    guide: editor('Images at the bottom of the guide'),
    reminder: editor('Images at the bottom of the reminder'),
    save: button(/Save Email Text|Saving/),
    reset: button(/Reset all to defaults/),
  }
}

test('Save and Reset stay disabled until every image upload has finished', async () => {
  const app = await mount()
  let ui = controls(app.render())
  assert.ok(ui.guide && ui.reminder, 'both image editors render')
  assert.equal(ui.save.props.disabled, false)

  ui.guide.props.onBusy(true)
  ui.reminder.props.onBusy(true)
  ui.guide.props.onBusy(false) // the guide upload finishes first

  ui = controls(app.render())
  assert.equal(ui.save.props.disabled, true, 'reminder upload still pending: Save must stay disabled')
  assert.equal(ui.reset.props.disabled, true, 'reminder upload still pending: Reset must stay disabled')

  ui.reminder.props.onBusy(false)
  ui = controls(app.render())
  assert.equal(ui.save.props.disabled, false)
  assert.equal(ui.reset.props.disabled, false)
})
