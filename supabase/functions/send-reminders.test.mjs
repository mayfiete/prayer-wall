import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

// Loads send-reminders/index.ts the same way email-layout.test.mjs does: imports
// are stripped and the module runs in a sandbox, so its top-level helpers can be
// called directly. No network, database, or Resend calls are made.
async function loadSendReminders() {
  const source = await readFile(new URL('./send-reminders/index.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source.replace(/^import\s[\s\S]*?;\r?\n/gm, ''), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  })
  const context = vm.createContext({
    Request, Response, URL, Intl,
    console: { log() {}, error() {} },
    Deno: { env: { get: () => undefined }, serve: () => {} },
    fetch: () => { throw new Error('Network calls are disabled in send-reminders tests') },
  })
  vm.runInContext(outputText, context)
  return context
}

// A fake clock: wait() advances time instantly, and every task records when it ran.
function fakeClock() {
  let time = 0
  const waits = []
  return {
    now: () => time,
    wait: async (ms) => { waits.push(ms); time += ms },
    waits,
  }
}

test('sends never exceed Resend\'s limit of 10 requests per second', async () => {
  const { runInBatches } = await loadSendReminders()
  const clock = fakeClock()
  const startedAt = []
  const recipients = Array.from({ length: 20 }, (_, i) => i)

  const results = await runInBatches(recipients, async (r) => { startedAt.push(clock.now()); return r }, {
    now: clock.now, wait: clock.wait,
  })

  assert.equal(results.length, 20)
  assert.ok(results.every((r) => r.status === 'fulfilled'))
  assert.deepEqual(Array.from(results, (r) => r.value), recipients, 'results keep recipient order')
  // In every 1-second window, fewer than 10 sends may start (the 20-at-once
  // burst on 2026-12-03 got exactly 10 rejected with 429).
  for (const t of startedAt) {
    const inWindow = startedAt.filter((s) => s >= t && s < t + 1000).length
    assert.ok(inWindow < 10, `${inWindow} sends started within 1s of t=${t}`)
  }
  assert.ok(clock.waits.length > 0, 'later batches wait for the window to pass')
})

test('one failed recipient does not stop the rest of the batch or later batches', async () => {
  const { runInBatches } = await loadSendReminders()
  const clock = fakeClock()
  const results = await runInBatches([1, 2, 3, 4, 5, 6, 7], async (r) => {
    if (r === 2) throw new Error('bad address')
    return r
  }, { now: clock.now, wait: clock.wait })

  assert.equal(results.filter((r) => r.status === 'rejected').length, 1)
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 6)
})

test('no waiting after the final batch, and none at all for small runs', async () => {
  const { runInBatches } = await loadSendReminders()
  const clock = fakeClock()
  await runInBatches([1, 2, 3], async (r) => r, { now: clock.now, wait: clock.wait })
  assert.deepEqual(clock.waits, [])
})

test('a 429 from Resend is retried after its retry-after delay', async () => {
  const { sendWithRateLimitRetry } = await loadSendReminders()
  const clock = fakeClock()
  const responses = [
    new Response('{"message":"Too many requests"}', { status: 429, headers: { 'retry-after': '2' } }),
    Response.json({ id: 'email-1' }),
  ]
  const res = await sendWithRateLimitRetry(async () => responses.shift(), { wait: clock.wait })
  assert.equal(res.status, 200)
  assert.deepEqual(clock.waits, [2000])
})

test('429 retries are bounded and other errors are not retried', async () => {
  const { sendWithRateLimitRetry } = await loadSendReminders()
  const clock = fakeClock()
  let calls = 0
  const limited = await sendWithRateLimitRetry(async () => { calls++; return new Response('', { status: 429 }) },
    { wait: clock.wait })
  assert.equal(limited.status, 429)
  assert.equal(calls, 3)
  assert.deepEqual(clock.waits, [1000, 1000], 'missing retry-after falls back to 1s')

  calls = 0
  const rejected = await sendWithRateLimitRetry(async () => { calls++; return new Response('', { status: 403 }) },
    { wait: clock.wait })
  assert.equal(rejected.status, 403)
  assert.equal(calls, 1)
})
