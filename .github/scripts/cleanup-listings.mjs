import fs from 'node:fs';
import path from 'node:path';

const BASE_URL = process.env.SUPABASE_URL?.replace(/\/+$/, '');
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
const configuredDays = Number(process.env.LISTING_RETENTION_DAYS || 14);
const RETENTION_DAYS = configuredDays === 7 ? 7 : 14;
const TIMEOUT_MS = 30000;
const MAX_PURGE_ROUNDS = 20;

async function rpc(name, args) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(`${BASE_URL}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: {
        apikey: SERVICE_KEY,
        authorization: `Bearer ${SERVICE_KEY}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(args),
      signal: controller.signal,
    });
    if (!response.ok) {
      const error = new Error(`Supabase RPC ${name} HTTP ${response.status}`);
      error.status = response.status;
      try {
        const body = await response.json();
        error.pgCode = body?.code;
        error.pgMessage = String(body?.message || '').slice(0, 200);
      } catch {
        // non-JSON response
      }
      throw error;
    }
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

async function main() {
  if (!BASE_URL || !SERVICE_KEY) throw new Error('Missing Supabase workflow secrets');
  if (![7, 14].includes(configuredDays)) throw new Error('LISTING_RETENTION_DAYS must be 7 or 14');
  const preview = await rpc('preview_listing_retention', {
    p_retention_days: RETENTION_DAYS,
    p_sample_limit: 20,
  });
  const previewRow = Array.isArray(preview) ? preview[0] : preview;
  console.log(JSON.stringify({ event: 'listing_retention_preview', retention_days: RETENTION_DAYS, candidate_count: previewRow?.candidate_count, sample: previewRow?.sample }));
  if (process.argv.includes('--preview')) return;
  if (!process.argv.includes('--purge')) throw new Error('Select --preview or --purge');

  let totalDeleted = 0;
  let rounds = 0;
  let lastResult = null;
  while (rounds < MAX_PURGE_ROUNDS) {
    lastResult = await rpc('purge_stale_listings', {
      p_retention_days: RETENTION_DAYS,
      p_batch_size: 200,
      p_dry_run: false,
      p_backup_confirmed: true,
    });
    rounds++;
    const deleted = lastResult?.deleted_count || 0;
    totalDeleted += deleted;
    if (deleted === 0) break;
  }
  console.log(JSON.stringify({ event: 'listing_retention_purge', retention_days: RETENTION_DAYS, rounds, total_deleted: totalDeleted, last_result: lastResult }));
}

main().catch((error) => {
  const reason = error?.name === 'AbortError' ? 'timeout' : 'request_or_configuration_error';
  const detail = [
    error?.status ? `HTTP ${error.status}` : null,
    error?.pgCode ? `PG ${error.pgCode}` : null,
    error?.pgMessage || (error?.status ? null : String(error?.message || '').slice(0, 200)),
  ].filter(Boolean).join(' | ');
  console.error(JSON.stringify({
    event: 'listing_retention_failed',
    reason,
    http_status: error?.status,
    pg_code: error?.pgCode,
    detail: detail || undefined,
  }));
  if (process.env.RUNNER_TEMP) {
    try {
      fs.writeFileSync(path.join(process.env.RUNNER_TEMP, 'fail_reason.txt'), detail || reason);
    } catch {
      // ignore
    }
  }
  process.exitCode = 1;
});
