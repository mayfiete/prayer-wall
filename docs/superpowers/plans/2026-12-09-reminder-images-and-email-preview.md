# Reminder Images and Email Preview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let admins attach their own monthly images to the prayer reminder email, and preview any email (with unsaved edits) in a modal before it is sent.

**Architecture:** Every email's HTML builder moves out of its edge function into one dependency-free module, `_shared/email-templates.ts`, imported by the edge functions and (via a `src/infrastructure/email/` re-export) by the admin UI. Reminder images are a new `email_copy` key rendered by a generalised `imagesBlock`. The preview renders the shared templates with sample data into a sandboxed iframe.

**Tech Stack:** Deno edge functions, React 18 + Vite + Tailwind admin, `node --test` with TypeScript transpiled in a `vm` sandbox.

**Spec:** `docs/superpowers/specs/2026-12-09-reminder-images-and-email-preview-design.md`

## Global Constraints

- **No git operations** (AGENTS.md): skip every commit step; the user commits.
- New copy key is exactly `reminder_images`; group `reminder`, scope `prayer`, `allowBlank: true`, default `""`, label `Images at the bottom of the reminder`.
- Image rules unchanged from `guideImagesBlock`: `https:` only, origin equals the project Storage URL, path starts with `/storage/v1/object/public/wall-assets/`, no username/password, URL escaped; up to 10 images; JPG/PNG/WebP/GIF; 15 MB.
- Reminder images render **after the closing**, same markup as guide images, alt text `Reminder image N`.
- Templates contain **no `Deno.env`**; `storageUrl` is a parameter.
- Existing confirmation / guide / reminder / donation HTML must be unchanged for existing inputs.
- Preview iframe: `sandbox=""` (no `allow-scripts`, no `allow-same-origin`), `srcDoc`. Widths: Desktop 660 px, Phone 375 px.
- Prayer-wall admin copy says "Stonemasons", never "Bricklayers".

## Review Focus

1. Guide images must not appear in the reminder and reminder images must not appear in the guide — pinned in Task 2.
2. A reminder image URL from another host or a non-`wall-assets` path is dropped, not rendered — pinned in Task 2.
3. Preview with blank/whitespace draft values must render the same as a real send (blank falls back to defaults via `mergeEmailCopy`) — pinned in Task 4.
4. Draft text containing `<script>` or HTML renders escaped in the preview — pinned in Task 4.
5. The donation-thanks handler still sends after the refactor (existing handler test) — pinned in Task 1.

---

### Task 1: Move email builders into `_shared/email-templates.ts` (no behaviour change)

**Files:**
- Create: `supabase/functions/_shared/email-templates.ts`
- Modify: `supabase/functions/send-confirmation/index.ts` (remove `buildConfirmationHtml`, `buildSummaryHtml`), `supabase/functions/send-reminders/index.ts` (remove `buildEmailHtml` and its local types `PrayerPoint`, `CategoryMeditation`, `PassageResult` if only used there), `supabase/functions/send-donation-thanks/index.ts` (inline body → `buildDonationHtml`)
- Test: `supabase/functions/email-layout.test.mjs`

**Interfaces:**
- Produces (all exported from `email-templates.ts`):
  - `buildConfirmationHtml(copy: EmailCopy, commitment: { name: string }): string`
  - `buildGuideHtml(copy: EmailCopy, commitment: { name: string }, categories: { id: string; name: string }[], meditationMap: Map<string, string[]>, storageUrl: string): string` (was `buildSummaryHtml`)
  - `buildReminderHtml(copy: EmailCopy, warrior: { name: string; prayer_request: string }, points: { body: string; is_answered: boolean }[], categoryMeditations: { categoryName: string; bodies: string[] }[], passage: PassageResult | null, storageUrl: string): string` (was `buildEmailHtml`; `storageUrl` unused until Task 2)
  - `buildDonationHtml(copy: EmailCopy, donation: { name: string }, amountFormatted: string): string`
  - `export type PassageResult = { reference: string; translation: string; text: string; copyright: string | null }`

- [ ] **Step 1: Update the test loader and tests to the new names.** In `email-layout.test.mjs`, inline `email-copy.ts` + `email-layout.ts` + `email-templates.ts` into the one transpiled module (strip `import`/`export … from "./…ts"` lines for both relative files). Replace `context.buildSummaryHtml(...)` with `layout.buildGuideHtml(..., 'https://example.supabase.co')`, `context.buildEmailHtml(...)` with `layout.buildReminderHtml(..., 'https://example.supabase.co')`, `context.buildConfirmationHtml` with `layout.buildConfirmationHtml`. Keep every assertion.
- [ ] **Step 2: Run** `node --test supabase/functions/email-layout.test.mjs` — expect FAIL (`buildGuideHtml is not a function` / file not found).
- [ ] **Step 3: Create `email-templates.ts`** by moving the four builders verbatim (guide's `Deno.env.get("SUPABASE_URL")` → `storageUrl` param). Edge functions import from `../_shared/email-templates.ts` and pass `Deno.env.get("SUPABASE_URL") ?? ""`.
- [ ] **Step 4: Run** `node --test supabase/functions/email-layout.test.mjs supabase/functions/send-reminders.test.mjs` — expect all PASS, including the donation-thanks handler test.

### Task 2: Reminder images

**Files:**
- Modify: `supabase/functions/_shared/email-copy.ts` (new field, after `reminder_title`), `supabase/functions/_shared/email-layout.ts` (`imagesBlock`), `supabase/functions/_shared/email-templates.ts` (`buildReminderHtml` appends images after `closing`)
- Test: `supabase/functions/email-layout.test.mjs`

**Interfaces:**
- Consumes: Task 1 `buildReminderHtml`, `buildGuideHtml`.
- Produces: `imagesBlock(urls: string, storageUrl: string, altPrefix: string): string` in `email-layout.ts`; `guideImagesBlock(copy, storageUrl)` = `imagesBlock(copy.guide_images, storageUrl, "Prayer guide image")`. `EmailCopy` gains `reminder_images: string`.

- [ ] **Step 1: Write failing test** `reminder renders its own images after the closing, in order, and never the guide's`:
  - copy = defaults + `reminder_images: "<A>\n<B>\nhttps://evil.example/storage/v1/object/public/wall-assets/x.png\nhttps://example.supabase.co/storage/v1/object/public/other/y.png"`, `guide_images: "<G>"`, where A/B/G are `https://example.supabase.co/storage/v1/object/public/wall-assets/...` URLs.
  - `buildReminderHtml(copy, {name:'Alex', prayer_request:''}, [], [], null, 'https://example.supabase.co')`: includes `src="<A>"` before `src="<B>"`; both after `copy.closing`; `alt="Reminder image 1"`; does not match `evil.example`, `/other/`, or `<G>`.
  - `buildGuideHtml(copy, {name:'Alex'}, [], new Map(), 'https://example.supabase.co')` does not include `<A>`.
  - `EMAIL_COPY_DEFAULTS.reminder_images === ''` and the reminder with defaults has no `Reminder image`.
- [ ] **Step 2: Run** `node --test supabase/functions/email-layout.test.mjs` — expect FAIL.
- [ ] **Step 3: Implement** the field, `imagesBlock`, wrapper, and reminder call.
- [ ] **Step 4: Run** both test files — expect PASS (existing guide-image test still passes unchanged).

### Task 3: Admin uploader for reminder images

**Files:**
- Rename: `src/presentation/pages/admin/GuideImagesEditor.tsx` → `EmailImagesEditor.tsx`
- Modify: `src/presentation/pages/admin/EmailCopyAdmin.tsx`

**Interfaces:**
- Produces: `EmailImagesEditor({ wallId, label, help, altPrefix, value, onChange, onBusy })` — same behaviour as today's editor; `label`/`help`/`altPrefix` replace the hard-coded guide wording.
- `EmailCopyAdmin` renders it for `field.key === 'guide_images' || field.key === 'reminder_images'`, label = `field.label`, help: guide keeps today's text; reminder: `Add up to 10 images. They appear below the closing text of the prayer reminder, in this order. Replace them each month; save to include them in the next reminder. Images are publicly accessible.`
- Header subtext changes "Prayer Guide images" → "images".

- [ ] **Step 1: Implement** rename + props; reuse `uploadGuideImage` unchanged.
- [ ] **Step 2: Run** `npx tsc -b` — expect exit 0.

### Task 4: Preview renderer with sample data

**Files:**
- Create: `supabase/functions/_shared/email-preview.ts` (admin-only; no edge function imports it)
- Create: `src/infrastructure/email/emailTemplates.ts` (re-export `renderEmailPreview`, `PREVIEWABLE_EMAILS`, `EmailPreviewKind` from the shared file, same pattern as `emailCopy.ts`)
- Test: `supabase/functions/email-layout.test.mjs` (add `email-preview.ts` to the inlined module)

**Interfaces:**
- Consumes: Task 1/2 builders, `mergeEmailCopy`.
- Produces:
  - `type EmailPreviewKind = 'confirmation' | 'guide' | 'reminder' | 'donation'`
  - `const PREVIEWABLE_EMAILS: Partial<Record<EmailCopyGroup, EmailPreviewKind>>` = `{ confirmation: 'confirmation', guide: 'guide', reminder: 'reminder', donation: 'donation' }`
  - `renderEmailPreview(kind: EmailPreviewKind, draft: Record<string, string>, storageUrl: string): { subject: string; html: string }` — merges `draft` as rows via `mergeEmailCopy` (so blanks fall back exactly as a real send), uses fixed sample data: name `Alex`; categories `Students`, `HCA Families`, `Leadership, Faculty, & Staff`, two requests each; personal request `Healing for my grandmother`; donation `$50.00`; no passage.

- [ ] **Step 1: Write failing tests:**
  - `preview uses unsaved wording and the right subject per email`: for each kind, `renderEmailPreview(kind, { reminder_subject: 'Dec reminder', reminder_title: 'December Prayer' , ...}, url)` → reminder `subject === 'Dec reminder'`, html matches `December Prayer` and `Dear Alex`; guide subject = `guide_subject` default; donation html matches `\$50\.00`.
  - `preview blanks fall back to defaults like a real send`: draft `{ reminder_title: '   ' }` → html matches default `reminder_title`.
  - `preview escapes draft markup`: draft `{ closing: '<script>x</script>' }` → html has `&lt;script&gt;`, no `<script>`.
  - `preview shows reminder images from the draft`: draft `reminder_images` with a valid Storage URL → `src="<url>"` present.
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement** `email-preview.ts` and the re-export.
- [ ] **Step 4: Run** test files — expect PASS; `npx tsc -b` exit 0.

### Task 5: Preview modal on the Emails page

**Files:**
- Create: `src/presentation/pages/admin/EmailPreviewModal.tsx`
- Modify: `src/presentation/pages/admin/EmailCopyAdmin.tsx`

**Interfaces:**
- Consumes: `renderEmailPreview`, `PREVIEWABLE_EMAILS` from `src/infrastructure/email/emailTemplates.ts`; storage URL from `import.meta.env.VITE_SUPABASE_URL`.
- Produces: `EmailPreviewModal({ kind, draft, onClose })`.

- [ ] **Step 1: Implement modal:** fixed overlay; header "Preview — {group label}", subject line, Desktop/Phone toggle (660/375 px), ✕; closes on Esc and backdrop click; body `<iframe title="Email preview" sandbox="" srcDoc={html} style={{ width, height: '70vh' }}>`; note "Sample recipient and requests — wording and images are your unsaved edits." Re-renders from `draft` via `useMemo`.
- [ ] **Step 2: Wire buttons:** in each section whose group is in `PREVIEWABLE_EMAILS` (only groups present for the current scope), a "Preview" button (lucide `Eye`) at the right of the section heading opens the modal with the current `draft`.
- [ ] **Step 3: Verify:** `npx tsc -b` exit 0; `npx vite build` succeeds; manual check in `npm run dev` (mock mode): open Emails, edit reminder title, Preview shows the edit; Phone toggle narrows; Esc closes.

### Task 6: Docs and deploy notes

**Files:** `AGENTS.md` (Email section)

- [ ] **Step 1:** Add: email HTML builders live in `_shared/email-templates.ts`; `email-preview.ts` is admin-only; after template changes redeploy `send-confirmation`, `send-reminders` (`--no-verify-jwt`), `send-donation-thanks`.
- [ ] **Step 2:** Run all email tests: `node --test supabase/functions/email-layout.test.mjs supabase/functions/send-reminders.test.mjs supabase/functions/stripe-mode.test.mjs` — expect PASS.
