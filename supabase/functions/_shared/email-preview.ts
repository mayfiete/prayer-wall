// ─── Admin email preview ─────────────────────────────────────────────────────
// Used ONLY by the admin "Emails" tab (via src/infrastructure/email/); no edge
// function imports this. It renders the real templates from
// ./email-templates.ts with fixed sample data, so admins can see an email,
// including unsaved edits, without any real recipient's details.

import { mergeEmailCopy } from "./email-copy.ts";
import type { EmailCopyGroup } from "./email-copy.ts";
import {
  buildConfirmationHtml,
  buildDonationHtml,
  buildGuideHtml,
  buildReminderHtml,
} from "./email-templates.ts";

export type EmailPreviewKind = "confirmation" | "guide" | "reminder" | "donation";

/** Emails-tab sections that get a Preview button, and which email each shows. */
export const PREVIEWABLE_EMAILS: Partial<Record<EmailCopyGroup, EmailPreviewKind>> = {
  confirmation: "confirmation",
  guide: "guide",
  reminder: "reminder",
  donation: "donation",
};

const SAMPLE_NAME = "Alex";

const SAMPLE_CATEGORIES = [
  {
    id: "students",
    name: "Students",
    requests: ["Wisdom and focus as students prepare for exams", "Kindness and friendship in every classroom"],
  },
  {
    id: "families",
    name: "HCA Families",
    requests: ["Strength for families facing illness", "Peace and provision in every home"],
  },
  {
    id: "staff",
    name: "Leadership, Faculty, & Staff",
    requests: ["Rest and renewal for our teachers", "Clear direction for school leadership"],
  },
];

const SAMPLE_PERSONAL_REQUEST = "Healing for my grandmother";
const SAMPLE_DONATION_AMOUNT = "$50.00";

/**
 * Renders one email from the admin's draft wording (saved or not) and sample
 * recipient data. The draft is merged exactly as a real send merges stored
 * rows, so blank values fall back to defaults the same way.
 */
export function renderEmailPreview(
  kind: EmailPreviewKind,
  draft: Record<string, string>,
  storageUrl: string,
): { subject: string; html: string } {
  const copy = mergeEmailCopy(
    Object.entries(draft).map(([copy_key, value]) => ({ copy_key, value })),
  );
  const person = { name: SAMPLE_NAME, prayer_request: SAMPLE_PERSONAL_REQUEST };

  switch (kind) {
    case "confirmation":
      return { subject: copy.confirmation_subject, html: buildConfirmationHtml(copy, person) };
    case "guide":
      return {
        subject: copy.guide_subject,
        html: buildGuideHtml(
          copy,
          person,
          SAMPLE_CATEGORIES,
          new Map(SAMPLE_CATEGORIES.map((c) => [c.id, c.requests])),
          storageUrl,
        ),
      };
    case "reminder":
      return {
        subject: copy.reminder_subject,
        html: buildReminderHtml(
          copy,
          person,
          [],
          SAMPLE_CATEGORIES.map((c) => ({ categoryName: c.name, bodies: c.requests })),
          null,
          storageUrl,
        ),
      };
    case "donation":
      return {
        subject: copy.donation_subject,
        html: buildDonationHtml(copy, person, SAMPLE_DONATION_AMOUNT),
      };
  }
}
