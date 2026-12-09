-- Migration 037: give the send-reminders cron call time to finish
--
-- send-reminders now paces Resend calls (5 sends per second) to stay under
-- Resend's 10 requests/second limit; on 2026-12-03 sending all 20 reminders at
-- once got 10 of them rejected with 429. Pacing makes a run take a few seconds
-- per batch of recipients, but net.http_post gives up after its default 5000 ms,
-- which already timed out one run before pacing was added.
--
-- This reschedules the same job as migration 028 (Vault-based URL and secret,
-- hourly) with a 120-second timeout. Only the timeout changes.
--
-- Requires the Vault secrets project_url and cron_secret (see migration 028).

DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'project_url')
     OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'cron_secret') THEN
    RAISE EXCEPTION
      'Vault secrets project_url and cron_secret must exist before running this migration — see migration 028.';
  END IF;
END
$do$;

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'send-prayer-reminders';

SELECT cron.schedule(
  'send-prayer-reminders',
  '0 * * * *',
  $job$
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url')
           || '/functions/v1/send-reminders',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
  $job$
);

-- ── Verify ────────────────────────────────────────────────────────────────────
--   SELECT jobname, schedule, command FROM cron.job WHERE jobname = 'send-prayer-reminders';
-- After the next hour boundary, expect a 200 rather than a timeout:
--   SELECT status_code, error_msg, created FROM net._http_response ORDER BY created DESC LIMIT 3;
