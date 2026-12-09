import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

// The shared email modules import each other with relative specifiers, and a
// data: URL module cannot resolve those, so they are inlined into one module.
// Their relative import/re-export lines are dropped because every file's own
// exports become exports of the merged module.
const SHARED_EMAIL_FILES = ['email-copy.ts', 'email-layout.ts', 'email-templates.ts', 'email-preview.ts']
const sharedSources = await Promise.all(SHARED_EMAIL_FILES.map((file) =>
  readFile(new URL(`./_shared/${file}`, import.meta.url), 'utf8')))
const source = sharedSources.map((text) =>
  text.replace(/^(?:import|export)[^;]*?from\s+"\.\/email-[a-z]+\.ts";\r?\n/gm, '')).join('\n')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
})
const layout = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)
const logoUrl = 'https://swrcawckpsotialqnisq.supabase.co/storage/v1/object/public/email-assets/hca-logo.png'

function assertBranding(html) {
  assert.ok(html.includes(`src="${logoUrl}"`))
  assert.match(html, /alt="Heritage Christian Academy"/)
  assert.match(html, /max-width:\s*660px/)
  assert.match(html, /Helvetica Neue.*Helvetica.*Arial/)
  assert.match(html, /#242149/)
  assert.match(html, /#f4f4f4/)
  assert.match(html, /<table[^>]*role="presentation"/)
  assert.match(html, /name="viewport"/)
  assert.doesNotMatch(html, /Georgia|box-shadow|<script|file:\/\/|Prayer Supporters_files/)
}

async function loadEmailModule(name, overrides = {}) {
  const source = await readFile(new URL(`./${name}/index.ts`, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source.replace(/^import\s[\s\S]*?;\r?\n/gm, ''), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  })
  let handler
  const context = vm.createContext({
    ...layout,
    Request, Response, URL, Intl,
    console: { log() {}, error() {} },
    Deno: {
      env: { get: (key) => ({ APP_URL: 'https://example.com', SUPABASE_URL: 'https://example.supabase.co' })[key] },
      serve: (fn) => { handler = fn },
    },
    fetch: () => { throw new Error('Network calls are disabled in email tests') },
    ...overrides,
  })
  vm.runInContext(outputText, context)
  return { context, handler }
}

test('shared shell uses the HCA newsletter design and preserves body and opt-out contact', () => {
  const html = layout.emailShell({ title: 'Prayer Guide', bodyHtml: '<p>Our prayer guide</p>' })
  assertBranding(html)
  assert.match(html, /<h1[^>]*>Prayer Guide<\/h1>/)
  assert.ok(html.includes('<p>Our prayer guide</p>'))
  assert.ok(html.includes('href="mailto:ivangee@hcafredericksburg.org?subject=Unsubscribe"'))
  assert.match(html, /reply to this message or email/)
  assert.doesNotMatch(html, /\/unsubscribe/)
  assert.match(html, /committed to pray/)
})

test('footer shows the postal address only when set, and bad reply-to values fall back', () => {
  const copy = layout.EMAIL_COPY_DEFAULTS
  assert.ok(layout.emailShell({ title: 'T', bodyHtml: '' }).includes('9215 Courthouse Road<br>Spotsylvania, VA 22553'))
  assert.doesNotMatch(layout.emailShell({ copy: { ...copy, postal_address: '' }, title: 'T', bodyHtml: '' }), /<br>/)
  const withAddress = layout.emailShell({
    copy: { ...copy, postal_address: '1 Main St <b>\nFredericksburg, VA 22401' }, title: 'T', bodyHtml: '',
  })
  assert.ok(withAddress.includes('1 Main St &lt;b&gt;<br>Fredericksburg, VA 22401'))
  assert.equal(layout.replyToAddress({ ...copy, reply_to_email: ' office@example.org ' }), 'office@example.org')
  for (const bad of ['not an email', 'a@b', 'x@y.org, evil@z.org', 'a"b@c.org']) {
    assert.equal(layout.replyToAddress({ ...copy, reply_to_email: bad }), copy.reply_to_email)
  }
})

test('plain-text content cannot inject markup into the template', () => {
  const copy = layout.EMAIL_COPY_DEFAULTS
  const input = '<img src=x onerror="alert(1)"> & Friends'
  const fragments = [
    layout.greeting(copy, input),
    layout.commitmentList(copy, [input]),
    layout.prayerRequestsBlock(copy, [{ categoryName: input, requests: [input] }]),
    layout.personalRequestBlock(copy, input),
    layout.praisesBlock({ ...copy, praises_items: input }),
    layout.passageBlock(copy, { reference: input, translation: input, text: input, copyright: input }),
    layout.closing({ ...copy, closing: input }),
    layout.emailShell({ title: input, eyebrow: input, footerText: input, bodyHtml: '' }),
  ]
  for (const html of fragments) {
    assert.ok(!html.includes(input))
    assert.ok(html.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; Friends'))
  }
  assert.ok(layout.paragraph('<strong>Psalm 127:1</strong>').includes('<strong>Psalm 127:1</strong>'))
})

test('prayer meditation paragraphs become bullets while single line breaks stay within a bullet', () => {
  const html = layout.prayerRequestsBlock(layout.EMAIL_COPY_DEFAULTS, [{
    categoryName: 'Health',
    requests: ['  First prayer\r\nContinue <script> & pray\r\n \r\nSecond prayer\r\n\r\n\r\nThird prayer  ', 'Another meditation', ' \n\n '],
  }])
  assert.equal((html.match(/<li\b/g) ?? []).length, 4)
  assert.ok(html.includes('First prayer<br>Continue &lt;script&gt; &amp; pray</li>'))
  assert.match(html, />Second prayer<\/li>/)
  assert.match(html, />Third prayer<\/li>/)
  assert.match(html, />Another meditation<\/li>/)
  assert.doesNotMatch(html, /<script>/)
  assert.equal(layout.prayerRequestsBlock(layout.EMAIL_COPY_DEFAULTS, [{ categoryName: 'Empty', requests: [' \r\n\r\n '] }]), '')
})

test('guide images render multiple storage images in order and reject unsafe URLs', async () => {
  const first = 'https://example.supabase.co/storage/v1/object/public/wall-assets/guide/one.png'
  const second = 'https://example.supabase.co/storage/v1/object/public/wall-assets/guide/two.jpg'
  await loadEmailModule('send-confirmation')
  const copy = { ...layout.EMAIL_COPY_DEFAULTS, guide_images: `${first}\n${second}\njavascript:alert(1)\nhttps://evil.example/image.png\nhttps://evil.example/storage/v1/object/public/wall-assets/tracker.png` }
  const html = layout.buildGuideHtml(copy, { name: 'Alex' }, [], new Map(), 'https://example.supabase.co')
  assert.ok(html.includes(`src="${first}"`))
  assert.ok(html.indexOf(`src="${second}"`) > html.indexOf(`src="${first}"`))
  assert.ok(html.indexOf(`src="${first}"`) > html.indexOf(copy.closing))
  assert.doesNotMatch(html, /javascript:|evil\.example/)
  assert.doesNotMatch(layout.buildConfirmationHtml(copy, { name: 'Alex' }), /guide\/one\.png/)
  assert.equal(layout.guideImagesBlock(copy, ''), '')
  assert.equal(layout.guideImagesBlock(copy, 'not-a-url'), '')
  const invalidImages = { ...copy, guide_images: 'http://example.supabase.co/storage/v1/object/public/wall-assets/a.png\nhttps://user:pass@example.supabase.co/storage/v1/object/public/wall-assets/b.png\nhttps://example.supabase.co/storage/v1/object/public/other/c.png' }
  assert.equal(layout.guideImagesBlock(invalidImages, 'https://example.supabase.co'), '')
})

test('reminder renders its own images after the closing, in order, and never the guide\'s', () => {
  const storage = 'https://example.supabase.co'
  const imageA = `${storage}/storage/v1/object/public/wall-assets/reminders/december-a.png`
  const imageB = `${storage}/storage/v1/object/public/wall-assets/reminders/december-b.jpg`
  const guideImage = `${storage}/storage/v1/object/public/wall-assets/prayer-guide/guide.png`
  const copy = {
    ...layout.EMAIL_COPY_DEFAULTS,
    reminder_images: [
      imageA,
      imageB,
      'https://evil.example/storage/v1/object/public/wall-assets/x.png',
      `${storage}/storage/v1/object/public/other/y.png`,
    ].join('\n'),
    guide_images: guideImage,
  }

  const reminder = layout.buildReminderHtml(copy, { name: 'Alex', prayer_request: '' }, [], [], null, storage)
  assert.ok(reminder.includes(`src="${imageA}"`))
  assert.ok(reminder.indexOf(`src="${imageB}"`) > reminder.indexOf(`src="${imageA}"`))
  assert.ok(reminder.indexOf(`src="${imageA}"`) > reminder.indexOf(copy.closing))
  assert.match(reminder, /alt="Reminder image 1"/)
  assert.doesNotMatch(reminder, /evil\.example|\/other\//)
  assert.ok(!reminder.includes(guideImage), 'guide images must not appear in the reminder')

  const guide = layout.buildGuideHtml(copy, { name: 'Alex' }, [], new Map(), storage)
  assert.ok(!guide.includes(imageA), 'reminder images must not appear in the guide')

  assert.equal(layout.EMAIL_COPY_DEFAULTS.reminder_images, '')
  const plain = layout.buildReminderHtml(layout.EMAIL_COPY_DEFAULTS, { name: 'Alex', prayer_request: '' }, [], [], null, storage)
  assert.doesNotMatch(plain, /Reminder image/)
})

test('optional sections remain optional and blank names use the supporter greeting', () => {
  const copy = layout.EMAIL_COPY_DEFAULTS
  assert.equal(layout.commitmentList(copy, []), '')
  assert.equal(layout.prayerRequestsBlock(copy, [{ categoryName: 'Empty', requests: [] }]), '')
  assert.equal(layout.personalRequestBlock(copy, '  '), '')
  assert.equal(layout.praisesBlock({ ...copy, praises_items: '' }), '')
  assert.match(layout.praisesBlock(copy), /Praises/)
  assert.equal(layout.passageBlock(copy, null), '')
  assert.match(layout.greeting(copy, '  '), /Dear Prayer Foundation Supporter,/)
})

test('stored copy rows merge over defaults and blank values fall back', () => {
  const merged = layout.mergeEmailCopy([
    { copy_key: 'donation_subject', value: 'Custom subject' },
    { copy_key: 'greeting', value: '' },
    { copy_key: 'removed_key', value: 'x' },
    { copy_key: 'praises_items', value: '' },
  ])
  assert.equal(merged.donation_subject, 'Custom subject')
  assert.equal(merged.greeting, layout.EMAIL_COPY_DEFAULTS.greeting)
  assert.equal(merged.praises_items, '')
})

test('confirmation and prayer guide both use the shared design', async () => {
  await loadEmailModule('send-confirmation')
  const copy = layout.EMAIL_COPY_DEFAULTS
  const commitment = { name: 'Alex & Family' }
  const confirmation = layout.buildConfirmationHtml(copy, commitment)
  assertBranding(confirmation)
  assert.match(confirmation, /Welcome to the Prayer Foundation/)
  assert.match(confirmation, /Dear Alex &amp; Family,/)
  const guide = layout.buildGuideHtml(copy, commitment, [{ id: 'school', name: 'School & Staff' }],
    new Map([['school', ['Wisdom for teachers']]]), 'https://example.supabase.co')
  assertBranding(guide)
  assert.match(guide, /Your Prayer Guide/)
  assert.match(guide, /School &amp; Staff/)
  assert.match(guide, /Wisdom for teachers/)
  const emptyGuide = layout.buildGuideHtml(copy, commitment, [], new Map(), 'https://example.supabase.co')
  assertBranding(emptyGuide)
  assert.match(emptyGuide, /No prayer requests are available/)
})

test('selected categories remain in the prayer guide even without active requests', async () => {
  await loadEmailModule('send-confirmation')
  const categories = ['Students', 'Teachers', 'Families', 'Leadership'].map((name, i) => ({ id: String(i), name }))
  for (const requests of [new Map([['0', ['Wisdom for students']]]), new Map()]) {
    const html = layout.buildGuideHtml(layout.EMAIL_COPY_DEFAULTS, { name: 'Alex' }, categories, requests, 'https://example.supabase.co')
    for (const { name } of categories) assert.ok(html.includes(name), `missing selected category ${name}`)
  }
})

test('reminders keep personal requests, categories, and optional passages within the shared design', async () => {
  await loadEmailModule('send-reminders')
  const copy = layout.EMAIL_COPY_DEFAULTS
  const reminder = layout.buildReminderHtml(copy, { name: 'Alex', prayer_request: 'Family & friends' }, [],
    [{ categoryName: 'School', bodies: ['Wisdom for teachers'] }], null, 'https://example.supabase.co')
  assertBranding(reminder)
  assert.match(reminder, /A Prayer Reminder/)
  assert.match(reminder, /Family &amp; friends/)
  assert.match(reminder, /Wisdom for teachers/)
  assert.doesNotMatch(reminder, /A Word for Your Prayers/)
  const withPoints = layout.buildReminderHtml(copy, { name: 'Alex', prayer_request: 'Legacy request' },
    [{ body: 'Current request', is_answered: false }, { body: 'Answered request', is_answered: true }], [],
    { reference: 'Psalm 127:1', translation: 'KJV', text: 'Except the LORD build the house', copyright: null },
    'https://example.supabase.co')
  assertBranding(withPoints)
  assert.match(withPoints, /Current request/)
  assert.match(withPoints, /Except the LORD build the house/)
  assert.doesNotMatch(withPoints, /Legacy request|Answered request/)
})

test('donation thank-you keeps the amount and donation link with Giving Wall branding', async () => {
  let email
  const donationId = '00000000-0000-0000-0000-000000000001'
  const donation = { id: donationId, giving_wall_id: '00000000-0000-0000-0000-000000000002',
    name: 'Alex & Family', amount_cents: 2500, currency: 'usd', email: 'test@example.com', thank_you_sent: false }
  const db = {
    schema: () => db,
    from: (table) => table === 'donations' ? {
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: donation }) }) }),
      insert: async () => ({}),
      update: () => ({ eq: async () => ({}) }),
    } : {
      // email_copy: one stored override — the subject must reach Resend
      select: () => ({ eq: async () => ({ data: [{ copy_key: 'donation_subject', value: 'A custom subject' }], error: null }) }),
      insert: async () => ({}),
    },
  }
  const { handler } = await loadEmailModule('send-donation-thanks', {
    createClient: () => db,
    fetch: async (url, init) => {
      assert.equal(url, 'https://api.resend.com/emails')
      email = JSON.parse(init.body)
      return Response.json({ id: 'mock-email' })
    },
  })
  const response = await handler(new Request('http://localhost/send-donation-thanks', {
    method: 'POST', body: JSON.stringify({ donation_id: donationId }),
  }))
  assert.equal(response.status, 200)
  assert.equal(email.subject, 'A custom subject')
  assertBranding(email.html)
  assert.match(email.html, /Dear Alex &amp; Family,/)
  assert.match(email.html, /\$25\.00/)
  assert.match(email.html, /HCA Fredericksburg · Giving Wall/)
  assert.match(email.html, /because you made a gift/)
  assert.doesNotMatch(email.html, /committed to pray|Prayer Foundation/)
  assert.equal(email.reply_to, 'ivangee@hcafredericksburg.org')
  assert.ok(email.html.includes('mailto:ivangee@hcafredericksburg.org'))
  assert.doesNotMatch(email.html, /\/unsubscribe/)
})

// ─── Admin preview (renderEmailPreview) ──────────────────────────────────────

const PREVIEW_STORAGE = 'https://example.supabase.co'

test('preview uses unsaved wording and the right subject per email', () => {
  const draft = { reminder_subject: 'Dec reminder', reminder_title: 'December Prayer' }
  const reminder = layout.renderEmailPreview('reminder', draft, PREVIEW_STORAGE)
  assert.equal(reminder.subject, 'Dec reminder')
  assert.match(reminder.html, /December Prayer/)
  assert.match(reminder.html, /Dear Alex/)
  assertBranding(reminder.html)

  const guide = layout.renderEmailPreview('guide', draft, PREVIEW_STORAGE)
  assert.equal(guide.subject, layout.EMAIL_COPY_DEFAULTS.guide_subject)
  assert.match(guide.html, /HCA Families/)

  const confirmation = layout.renderEmailPreview('confirmation', {}, PREVIEW_STORAGE)
  assert.equal(confirmation.subject, layout.EMAIL_COPY_DEFAULTS.confirmation_subject)

  const donation = layout.renderEmailPreview('donation', {}, PREVIEW_STORAGE)
  assert.equal(donation.subject, layout.EMAIL_COPY_DEFAULTS.donation_subject)
  assert.match(donation.html, /\$50\.00/)
})

test('preview blanks fall back to defaults like a real send', () => {
  const { html } = layout.renderEmailPreview('reminder', { reminder_title: '   ' }, PREVIEW_STORAGE)
  assert.ok(html.includes(layout.EMAIL_COPY_DEFAULTS.reminder_title))
})

test('preview escapes draft markup', () => {
  const { html } = layout.renderEmailPreview('reminder', { closing: '<script>x</script>' }, PREVIEW_STORAGE)
  assert.ok(html.includes('&lt;script&gt;x&lt;/script&gt;'))
  assert.doesNotMatch(html, /<script>/)
})

test('preview shows reminder images from the draft', () => {
  const url = `${PREVIEW_STORAGE}/storage/v1/object/public/wall-assets/reminders/dec.png`
  const { html } = layout.renderEmailPreview('reminder', { reminder_images: url }, PREVIEW_STORAGE)
  assert.ok(html.includes(`src="${url}"`))
})

test('every previewable email group maps to a preview kind', () => {
  assert.deepEqual({ ...layout.PREVIEWABLE_EMAILS },
    { confirmation: 'confirmation', guide: 'guide', reminder: 'reminder', donation: 'donation' })
})
