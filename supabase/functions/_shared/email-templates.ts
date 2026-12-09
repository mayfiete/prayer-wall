// ─── Email templates ─────────────────────────────────────────────────────────
// The full HTML for every email the Prayer Foundation sends. Edge functions
// import these to send real email; the admin "Emails" tab imports the same
// functions (via src/infrastructure/email/) to preview drafts, so a preview is
// always exactly what recipients get.
//
// Pure and dependency-free apart from ./email-layout.ts and ./email-copy.ts:
// no Deno, no network, no environment. Anything environment-specific (such as
// the Storage URL that images must come from) is a parameter.

import {
  closing,
  commitmentList,
  emailShell,
  greeting,
  guideImagesBlock,
  introParagraphs,
  leadLine,
  passageBlock,
  personalRequestBlock,
  praisesBlock,
  prayerRequestsBlock,
  reminderImagesBlock,
  renderParagraphs,
} from "./email-layout.ts";
import type { EmailCopy } from "./email-copy.ts";

export interface PrayerPoint {
  body: string;
  is_answered: boolean;
}

export interface CategoryMeditation {
  categoryName: string;
  bodies: string[];
}

export type PassageResult = {
  reference: string;
  translation: string;
  text: string;
  copyright: string | null;
};

// ─── Confirmation (sent on sign-up) ──────────────────────────────────────────

export function buildConfirmationHtml(
  copy: EmailCopy,
  commitment: { name: string },
): string {
  const bodyHtml = `
    ${leadLine(copy)}
    ${greeting(copy, commitment.name)}
    ${introParagraphs(copy)}
    ${renderParagraphs(copy.confirmation_body)}
    ${closing(copy)}
  `;

  return emailShell({
    copy,
    title: copy.confirmation_title,
    bodyHtml,
  });
}

// ─── Prayer Guide (sent on sign-up, after the confirmation) ──────────────────

export function buildGuideHtml(
  copy: EmailCopy,
  commitment: { name: string },
  categories: { id: string; name: string }[],
  meditationMap: Map<string, string[]>,
  storageUrl: string,
): string {
  const filledCategories = categories.filter(
    (c) => (meditationMap.get(c.id) ?? []).length > 0,
  );

  const requestGroups = filledCategories.map((c) => ({
    categoryName: c.name,
    requests: meditationMap.get(c.id) ?? [],
  }));

  const requestsHtml = commitmentList(copy, categories.map((c) => c.name)) +
    (requestGroups.length > 0
      ? prayerRequestsBlock(copy, requestGroups)
      : renderParagraphs(copy.guide_empty_body));

  const bodyHtml = `
    ${leadLine(copy)}
    ${greeting(copy, commitment.name)}
    ${introParagraphs(copy)}
    ${requestsHtml}
    ${praisesBlock(copy)}
    ${closing(copy)}
    ${guideImagesBlock(copy, storageUrl)}
  `;

  return emailShell({
    copy,
    title: copy.guide_title,
    bodyHtml,
  });
}

// ─── Prayer reminder (sent on each rhythm) ───────────────────────────────────

export function buildReminderHtml(
  copy: EmailCopy,
  warrior: { name: string; prayer_request: string },
  points: PrayerPoint[],
  categoryMeditations: CategoryMeditation[],
  passage: PassageResult | null,
  storageUrl: string,
): string {
  const openPoints = points.filter((p) => !p.is_answered);

  const categoryNames = categoryMeditations.map((m) => m.categoryName);
  const requestGroups = categoryMeditations.map((m) => ({
    categoryName: m.categoryName,
    requests: m.bodies,
  }));

  const bodyHtml = `
    ${leadLine(copy)}
    ${greeting(copy, warrior.name)}
    ${introParagraphs(copy)}
    ${commitmentList(copy, categoryNames)}
    ${prayerRequestsBlock(copy, requestGroups)}
    ${personalRequestBlock(copy, openPoints.length === 0 ? warrior.prayer_request : "")}
    ${
    openPoints.length > 0
      ? prayerRequestsBlock(
        copy,
        [{ categoryName: copy.personal_requests_label, requests: openPoints.map((p) => p.body) }],
      )
      : ""
  }
    ${passageBlock(copy, passage)}
    ${praisesBlock(copy)}
    ${closing(copy)}
    ${reminderImagesBlock(copy, storageUrl)}
  `;

  return emailShell({
    copy,
    title: copy.reminder_title,
    bodyHtml,
  });
}

// ─── Donation thank-you (giving wall) ────────────────────────────────────────

export function buildDonationHtml(
  copy: EmailCopy,
  donation: { name: string },
  amountFormatted: string,
): string {
  const bodyHtml = `
    ${greeting(copy, donation.name)}
    ${renderParagraphs(copy.donation_body, { amount: amountFormatted })}
    ${closing(copy)}
  `;

  return emailShell({
    copy,
    title: copy.donation_title,
    bodyHtml,
    eyebrow: copy.donation_eyebrow,
    footerText: copy.donation_footer_text,
  });
}
