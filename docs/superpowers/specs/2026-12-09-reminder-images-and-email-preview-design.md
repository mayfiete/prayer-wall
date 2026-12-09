# Reminder images and email preview — design

Date: 2026-12-09 · Status: awaiting approval

## Intent

1. **Reminder images.** The monthly prayer reminder should be able to carry
   pictures. They change every month, so reminders get their **own** image list,
   separate from the Prayer Guide images. (Background: on 2026-12-03 the admin
   expected the guide pictures in the reminder and they were missing, because
   only the guide email renders images.)
2. **Email preview.** Admins can see what an email will look like, using their
   **unsaved** edits, before anything is sent.

## Goals / non-goals

- Goal: an admin uploads this month's reminder pictures on the Emails page, saves,
  and the next reminder run includes them, in order.
- Goal: the preview is drawn by the **same code** the edge functions use, so it
  cannot drift from what recipients get.
- Non-goal: sending a test email, per-rhythm or per-category images, scheduling
  images by month (admin swaps them manually), image compression.
- Anti-goal: the preview must not be able to affect the admin page (styles,
  scripts) and must not show real recipients' data.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Move each email's HTML builder from its edge function into `_shared/email-templates.ts`; edge functions and the admin preview both import it. | One-time refactor; afterwards preview and real email are guaranteed identical. |
| B | Preview calls a new "render only" edge function. | Same fidelity, but a new deployed endpoint, auth to secure, and a network round-trip per keystroke. |
| C | Re-implement the email look in React for the preview. | Cheapest now, but drifts from the real email — defeats the purpose. |

Reminder images: reuse the existing `email_copy` key/value storage with a new
key `reminder_images` (newline-separated URLs, same as `guide_images`). No
migration: the table accepts any `^[a-z][a-z0-9_]{0,63}$` key.

## Design

### Reminder images
- `email-copy.ts`: new field `reminder_images`, group `reminder`, scope `prayer`,
  `allowBlank`, default `""`. Label "Images at the bottom of the reminder".
- `email-layout.ts`: generalise `guideImagesBlock` into
  `imagesBlock(urls, storageUrl, altPrefix)` with the same safety rules (https,
  this project's Storage `wall-assets` public path only, no credentials in URL,
  escaped). `guideImagesBlock` stays as a thin wrapper.
- Reminder email: images go **after the closing, above the footer** — same
  position as the guide, so the two emails look consistent. *(Builder's call;
  easy to move.)*
- Admin: `GuideImagesEditor` becomes a reusable `EmailImagesEditor` taking a
  label and help text; rendered for both `guide_images` and `reminder_images`.
  Uploads reuse the existing `UploadGuideImage` use case (same limits: 10
  images, JPG/PNG/WebP/GIF, 15 MB). The Storage folder name stays
  `prayer-guide/` — cosmetic, not worth a second use case. *(Builder's call.)*

### Shared templates
- New `supabase/functions/_shared/email-templates.ts`, dependency-free apart from
  `email-layout.ts`/`email-copy.ts`, exporting pure functions:
  `buildConfirmationHtml`, `buildGuideHtml` (today's `buildSummaryHtml`),
  `buildReminderHtml`, `buildDonationHtml`. Each takes `copy`, the data it
  renders, and `storageUrl` where images apply — **no `Deno.env` inside**.
- `send-confirmation`, `send-reminders`, `send-donation-thanks` import from it.
  Output HTML for the existing cases must be unchanged (existing tests guard this).

### Preview modal
- A **Preview** button in the header of each previewable section on the Emails
  page: Confirmation, Prayer Guide, Reminder (prayer wall); Donation thank-you
  (giving wall).
- Opens a modal containing the email rendered from the **current draft** (unsaved
  edits included) with fixed sample data: name "Alex", three sample categories
  with two requests each, one personal request. Subject line shown above.
- Rendered in an `<iframe sandbox srcdoc>` (no `allow-scripts`, no
  `allow-same-origin`) so email CSS can't leak and nothing in it can run.
- Width toggle: Desktop (660 px) / Phone (375 px). Close with ✕, Esc, or backdrop.
- The browser reaches the templates through `src/infrastructure/email/`
  re-exports, the same pattern `emailCopy.ts` already uses.

## Testing
- `email-layout.test.mjs` / new tests: reminder renders `reminder_images` in
  order after the closing; rejects non-Storage URLs; guide and reminder images
  don't cross over; existing confirmation/guide/reminder/donation output
  unchanged.
- `npx tsc -b` for the admin UI. Manual check of the modal in `npm run dev`
  (mock mode).

## Rollout
- No migration. Redeploy `send-confirmation`, `send-reminders` (with
  `--no-verify-jwt`), and `send-donation-thanks`, since all three move to the
  shared templates.

## Left to the builder
- Exact sample data wording; modal styling within existing admin look.
