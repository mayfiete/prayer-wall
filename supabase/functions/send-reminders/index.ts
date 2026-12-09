import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { findPassageForText } from "../_shared/prayer-search-service.ts";
import { YouVersionProvider } from "../_shared/youversion-provider.ts";
import { ApiBibleProvider } from "../_shared/apibible-provider.ts";
import { resolveBibleId } from "../_shared/bible-types.ts";
import type { BibleTranslation } from "../_shared/bible-types.ts";
import { fromHeader, mergeEmailCopy, replyToAddress } from "../_shared/email-layout.ts";
import { buildReminderHtml } from "../_shared/email-templates.ts";
import type { CategoryMeditation, PassageResult, PrayerPoint } from "../_shared/email-templates.ts";
import type { EmailCopy, EmailCopyRow } from "../_shared/email-copy.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, x-cron-secret",
};

// ─── Types ────────────────────────────────────────────────────────────────────

type Cadence = "daily" | "weekly" | "monthly";

interface Rhythm {
  id: string;
  cadence: Cadence;
  day_of_week: number | null;
  day_of_month: number | null;
  send_time: string; // "HH:MM"
  timezone: string;
  is_active: boolean;
  end_date: string | null; // YYYY-MM-DD, null = no end
}

interface Commitment {
  id: string;
  wall_id: string;
  name: string;
  email: string;
  prayer_request: string;
}

// ─── Is a rhythm due right now? ───────────────────────────────────────────────
// Called every hour by pg_cron. A rhythm fires when the current local hour
// matches send_time and the day matches the cadence configuration.

function isDue(rhythm: Rhythm, now: Date): boolean {
  if (!rhythm.is_active) return false;

  // Check end_date: stop firing after this date (compared in rhythm's local timezone)
  if (rhythm.end_date) {
    const localDateStr = now.toLocaleDateString("en-CA", { timeZone: rhythm.timezone }); // YYYY-MM-DD
    if (localDateStr > rhythm.end_date) return false;
  }

  // Convert UTC now to rhythm's local time
  const localStr = now.toLocaleString("en-US", { timeZone: rhythm.timezone });
  const local = new Date(localStr);

  const localHour = local.getHours();
  const [sendHour] = rhythm.send_time.split(":").map(Number);

  if (localHour !== sendHour) return false;

  if (rhythm.cadence === "daily") return true;

  if (rhythm.cadence === "weekly") {
    return local.getDay() === (rhythm.day_of_week ?? 0);
  }

  if (rhythm.cadence === "monthly") {
    return local.getDate() === (rhythm.day_of_month ?? 1);
  }

  return false;
}

// ─── Resend rate limiting ─────────────────────────────────────────────────────
// Resend allows 10 API requests per second per team, shared with the
// confirmation and donation thank-you emails. Firing every reminder at once got
// exactly half of a 20-person send rejected with 429 on 2026-12-03, so sends
// are paced in batches, and any 429 that still slips through is retried.

const RESEND_BATCH_SIZE = 5;          // sends started per batch
const RESEND_BATCH_INTERVAL_MS = 1000; // minimum gap between batch starts
const RESEND_MAX_ATTEMPTS = 3;         // first try + two retries on 429

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface BatchOptions {
  batchSize?: number;
  intervalMs?: number;
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
}

// Runs task over items in batches, starting each batch at least intervalMs after
// the previous one. Results keep item order; one rejection never stops the rest.
async function runInBatches<T, R>(
  items: T[],
  task: (item: T) => Promise<R>,
  {
    batchSize = RESEND_BATCH_SIZE,
    intervalMs = RESEND_BATCH_INTERVAL_MS,
    wait = sleep,
    now = () => Date.now(),
  }: BatchOptions = {},
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = [];
  for (let i = 0; i < items.length; i += batchSize) {
    const startedAt = now();
    results.push(...await Promise.allSettled(items.slice(i, i + batchSize).map(task)));
    const remaining = intervalMs - (now() - startedAt);
    if (i + batchSize < items.length && remaining > 0) await wait(remaining);
  }
  return results;
}

// Calls send() and retries while Resend answers 429, honouring retry-after.
async function sendWithRateLimitRetry(
  send: () => Promise<Response>,
  { maxAttempts = RESEND_MAX_ATTEMPTS, wait = sleep }: { maxAttempts?: number; wait?: (ms: number) => Promise<void> } = {},
): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const res = await send();
    if (res.status !== 429 || attempt >= maxAttempts) return res;
    await res.body?.cancel();
    const retryAfterSec = Number(res.headers.get("retry-after"));
    await wait(Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : 1000);
  }
}

// ─── Handler ──────────────────────────────────────────────────────────────────

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: CORS_HEADERS });
  }

  // Auth: require CRON_SECRET header (set as Supabase secret, passed by pg_cron)
  const cronSecret = Deno.env.get("CRON_SECRET");
  if (!cronSecret || req.headers.get("x-cron-secret") !== cronSecret) {
    return new Response("Unauthorized", { status: 401 });
  }

  const supabaseUrl    = Deno.env.get("SUPABASE_URL")!;
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const resendApiKey   = Deno.env.get("RESEND_API_KEY")!;
  const fromEmail      = Deno.env.get("FROM_EMAIL") ?? "noreply@yourdomain.com";

  // DECISION: db: { schema: 'prayer_wall' } is required — all tables live in that schema, not public.
  // Omitting this causes all queries to silently target public and return empty results.
  // See docs/decisions/002-prayer-wall-schema.md
  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    db: { schema: "prayer_wall" },
  });

  const now = new Date();

  // 1. Load all active rhythms
  const { data: rhythms, error: rhythmErr } = await supabase
    .from("email_rhythms")
    .select("id, cadence, day_of_week, day_of_month, send_time, timezone, is_active, end_date")
    .eq("is_active", true);

  if (rhythmErr) {
    console.error("Failed to load rhythms:", rhythmErr.message);
    return new Response(JSON.stringify({ error: rhythmErr.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  // 2. Filter to rhythms that are due right now
  const dueRhythms = (rhythms ?? []).filter((r) => isDue(r as Rhythm, now));

  if (dueRhythms.length === 0) {
    return new Response(
      JSON.stringify({ sent: 0, failed: 0, total: 0, message: "No rhythms due" }),
      { headers: { "Content-Type": "application/json", ...CORS_HEADERS } },
    );
  }

  const dueRhythmIds = dueRhythms.map((r) => r.id);

  // 3. Find which categories are assigned to due rhythms
  const { data: catRhythmRows, error: catRhythmErr } = await supabase
    .from("category_rhythms")
    .select("category_id, rhythm_id")
    .in("rhythm_id", dueRhythmIds);

  if (catRhythmErr) {
    console.error("Failed to load category_rhythms:", catRhythmErr.message);
    return new Response(JSON.stringify({ error: catRhythmErr.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  const dueCategoryIds = [...new Set(
    (catRhythmRows ?? []).map((r: { category_id: string; rhythm_id: string }) => r.category_id),
  )];

  if (dueCategoryIds.length === 0) {
    return new Response(
      JSON.stringify({ sent: 0, failed: 0, total: 0, message: "No categories assigned to due rhythms" }),
      { headers: { "Content-Type": "application/json", ...CORS_HEADERS } },
    );
  }

  // 3b. Find all bricklayers who subscribed to any of those categories
  const { data: catCommitments, error: catCommitErr } = await supabase
    .from("commitment_categories")
    .select("commitment_id, category_id")
    .in("category_id", dueCategoryIds);

  if (catCommitErr) {
    console.error("Failed to load commitment_categories:", catCommitErr.message);
    return new Response(JSON.stringify({ error: catCommitErr.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  // Build a map: commitment_id → Set<category_id> (only categories with a due rhythm)
  const commitmentCategoryMap = new Map<string, Set<string>>();
  for (const row of (catCommitments ?? []) as Array<{ commitment_id: string; category_id: string }>) {
    if (!commitmentCategoryMap.has(row.commitment_id)) {
      commitmentCategoryMap.set(row.commitment_id, new Set());
    }
    commitmentCategoryMap.get(row.commitment_id)!.add(row.category_id);
  }

  const uniqueCommitmentIds = [...commitmentCategoryMap.keys()];

  if (uniqueCommitmentIds.length === 0) {
    return new Response(
      JSON.stringify({ sent: 0, failed: 0, total: 0, message: "No bricklayers in categories assigned to due rhythms" }),
      { headers: { "Content-Type": "application/json", ...CORS_HEADERS } },
    );
  }

  // 3c. Load category names (needed for stacked meditation labels)
  const { data: categoryRows } = await supabase
    .from("message_categories")
    .select("id, name")
    .in("id", dueCategoryIds);

  const categoryNameMap = new Map<string, string>(
    (categoryRows ?? []).map((c: { id: string; name: string }) => [c.id, c.name] as [string, string]),
  );

  // 4a. Load wall theme to get preferred Bible translation
  // We grab one wall_id from the commitments; all bricklayers share the same wall.
  const wallId = Deno.env.get("SUPABASE_WALL_ID") ?? "";
  const { data: themeRow } = await supabase
    .from("wall_theme")
    .select("bible_translation")
    .eq("wall_id", wallId)
    .maybeSingle();
  const preferredTranslation = ((themeRow?.bible_translation as string | undefined) ?? "ESV") as BibleTranslation;

  // Determine provider and bibleId once for all emails in this run
  const youversionKey = Deno.env.get("YOUVERSION_APP_KEY");
  const apiBibleKey   = Deno.env.get("API_BIBLE_KEY");
  const bibleProvider = youversionKey ? new YouVersionProvider() : new ApiBibleProvider();
  const providerName  = youversionKey ? "youversion" : "api.bible" as const;
  const bibleId       = resolveBibleId(preferredTranslation, providerName);
  console.log(`Bible: translation=${preferredTranslation} provider=${providerName} bibleId=${bibleId} apiKey=${apiBibleKey ? "set" : "missing"}`);

  // 4. Load bricklayer details
  const { data: warriors, error: warriorErr } = await supabase
    .from("commitments")
    .select("id, wall_id, name, email, prayer_request")
    .in("id", uniqueCommitmentIds)
    .eq("reminder_active", true);

  if (warriorErr) {
    console.error("Failed to load bricklayers:", warriorErr.message);
    return new Response(JSON.stringify({ error: warriorErr.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  // 4b. Load admin-edited wording for every wall represented in this run.
  // Reminders always belong to one wall in practice, but resolving per wall
  // keeps a second wall from inheriting the first wall's copy.
  const reminderWallIds = [...new Set((warriors ?? []).map((w) => w.wall_id as string))];
  const copyByWall = new Map<string, EmailCopy>();
  if (reminderWallIds.length > 0) {
    const { data: copyRows, error: copyErr } = await supabase
      .from("email_copy")
      .select("wall_id, copy_key, value")
      .in("wall_id", reminderWallIds);

    if (copyErr) {
      // Wording is not worth skipping a send over — fall back to defaults.
      console.error("Failed to load email_copy:", copyErr.message);
    }

    const rowsByWall = new Map<string, EmailCopyRow[]>();
    for (const row of (copyRows ?? []) as Array<EmailCopyRow & { wall_id: string }>) {
      if (!rowsByWall.has(row.wall_id)) rowsByWall.set(row.wall_id, []);
      rowsByWall.get(row.wall_id)!.push(row);
    }
    for (const id of reminderWallIds) {
      copyByWall.set(id, mergeEmailCopy(rowsByWall.get(id)));
    }
  }

  // 5. Send emails, paced to stay under Resend's rate limit
  const results = await runInBatches(
    warriors ?? [],
    async (warrior) => {
      // Load their open prayer points
      const { data: points } = await supabase
        .from("prayer_points")
        .select("body, is_answered")
        .eq("commitment_id", warrior.id)
        .order("display_order", { ascending: true });

      // Build stacked meditations: for each category this warrior belongs to that
      // has a due rhythm, pick one active meditation from that category.
      const warriorCategoryIds = [...(commitmentCategoryMap.get(warrior.id) ?? new Set<string>())];
      const categoryMeditations: CategoryMeditation[] = [];
      for (const catId of warriorCategoryIds) {
        const { data: medRows } = await supabase
          .from("prayer_meditations")
          .select("body")
          .eq("category_id", catId)
          .eq("is_active", true)
          .order("display_order", { ascending: true });
        const bodies = (medRows ?? [])
          .map((m: { body: string }) => m.body)
          .filter(Boolean);
        if (bodies.length > 0) {
          categoryMeditations.push({
            categoryName: categoryNameMap.get(catId) ?? "Prayer",
            bodies,
          });
        }
      }

      // Find a relevant Bible passage from warrior's prayer points and request
      const openPoints = (points ?? []).filter((p: PrayerPoint) => !p.is_answered);
      const searchText = [
        ...openPoints.map((p: PrayerPoint) => p.body),
        warrior.prayer_request,
      ].filter(Boolean).join(" ");

      let passage: PassageResult | null = null;
      if (searchText) {
        passage = await findPassageForText(searchText, bibleProvider, bibleId);
      }

      const copy = copyByWall.get(warrior.wall_id as string) ?? mergeEmailCopy(null);

      const html = buildReminderHtml(
        copy,
        warrior as Commitment,
        (points ?? []) as PrayerPoint[],
        categoryMeditations,
        passage,
        supabaseUrl,
      );

      const res = await sendWithRateLimitRetry(() =>
        fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${resendApiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from: fromHeader(copy, fromEmail),
            reply_to: replyToAddress(copy),
            to: warrior.email,
            subject: copy.reminder_subject,
            html,
          }),
        })
      );

      const resendData = await res.json() as { id?: string; message?: string };
      const status = res.ok ? "sent" : "failed";

      await supabase.from("email_logs").insert({
        wall_id: warrior.wall_id,
        commitment_id: warrior.id,
        email: warrior.email,
        status,
        resend_message_id: resendData.id ?? null,
      });

      if (!res.ok) {
        throw new Error(`Resend error for ${warrior.email}: ${res.status} ${resendData.message ?? ""}`);
      }

      return warrior.id;
    },
  );

  // 6. Update last_reminded_at for successful sends
  const sentIds = results
    .filter((r): r is PromiseFulfilledResult<string> => r.status === "fulfilled")
    .map((r) => r.value);

  if (sentIds.length > 0) {
    await supabase
      .from("commitments")
      .update({ last_reminded_at: now.toISOString() })
      .in("id", sentIds);
  }

  const sent   = sentIds.length;
  const failed = results.filter((r) => r.status === "rejected").length;

  console.log(`send-reminders: ${sent} sent, ${failed} failed of ${warriors?.length ?? 0} bricklayers due`);

  return new Response(
    JSON.stringify({ sent, failed, total: warriors?.length ?? 0 }),
    { headers: { "Content-Type": "application/json", ...CORS_HEADERS } },
  );
});
