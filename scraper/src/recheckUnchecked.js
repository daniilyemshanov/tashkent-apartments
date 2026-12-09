import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import WebSocket from 'ws';
import { findAgentTextSignal } from './agentSignals.js';
import { countListingsByPhone, countListingsBySellerName } from './db.js';
import { classifyOlxUncheckedWithFreeAi } from './freeAiClassify.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config();

const DAYS_WINDOW = 14;
const PAGE_SIZE = 500;
const AI_DELAY_MS = Number(process.env.AI_DELAY_MS) || 3000;
const RATE_LIMIT_WAIT_MS = 61000;
const PHONE_REUSE_THRESHOLD = 2;
const SELLER_REUSE_THRESHOLD = 2;

const useAi = process.argv.includes('--ai');
const hasAiKey = Boolean(process.env.GEMINI_API_KEY || process.env.GROQ_API_KEY || process.env.MISTRAL_API_KEY);

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY,
  { realtime: { transport: WebSocket } }
);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function isListingGone(url) {
  if (!url) return false;
  try {
    const res = await fetch(url, {
      method: 'HEAD',
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(6000),
    });
    return res.status === 404 || res.status === 410;
  } catch {
    return false;
  }
}

async function archiveListing(id) {
  const { error } = await supabase
    .from('listings')
    .update({ is_archived: true })
    .eq('id', id);
  if (error) {
    console.warn(`[recheck] ошибка архивации ${id}:`, error.message);
    return false;
  }
  return true;
}

async function updateListingLabel(id, kind, text, sellerType) {
  const { error } = await supabase
    .from('listings')
    .update({ label_kind: kind, label_text: text, seller_type: sellerType })
    .eq('id', id);
  if (error) {
    console.warn(`[recheck] ошибка обновления ${id}:`, error.message);
    return false;
  }
  return true;
}

async function main() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_KEY');
  }

  const cutoff = new Date(Date.now() - DAYS_WINDOW * 24 * 60 * 60 * 1000).toISOString();
  const phoneCache = new Map();
  const sellerCache = new Map();

  let checked = 0;
  let becameOwner = 0;
  let becameAgent = 0;
  let stayedUnchecked = 0;

  if (useAi && !hasAiKey) {
    console.warn('[recheck] Передан --ai, но не задан ни один ключ (GEMINI_API_KEY / GROQ_API_KEY / MISTRAL_API_KEY). Продолжаю только по правилам.');
  }

  const seenIds = new Set();
  let cursor = null;

  while (true) {
    let query = supabase
      .from('listings')
      .select('id, url, title, raw_text, seller_name, phone_normalized, source, created_at')
      .eq('label_kind', 'unchecked')
      .neq('is_archived', true)
      .gte('created_at', cutoff)
      .order('created_at', { ascending: false })
      .limit(PAGE_SIZE);
    if (cursor) query = query.lt('created_at', cursor);

    const { data: rows, error } = await query;

    if (error) throw new Error(`Supabase query failed: ${error.message}`);
    if (!rows || rows.length === 0) break;

    for (const row of rows) {
      if (seenIds.has(row.id)) continue;
      seenIds.add(row.id);
      checked++;

      if (await isListingGone(row.url)) {
        if (await archiveListing(row.id)) {
          console.log(`[recheck] #${checked} | id=${row.id} -> archived (404/410)`);
        }
        continue;
      }

      const text = `${row.title || ''}\n${row.raw_text || ''}`.trim();
      let agentReason = findAgentTextSignal(text);
      let localTag = agentReason ? 'stopword' : null;

      if (!agentReason && row.phone_normalized) {
        let count = phoneCache.get(row.phone_normalized);
        if (count === undefined) {
          count = await countListingsByPhone(row.phone_normalized, row.id);
          phoneCache.set(row.phone_normalized, count);
        }
        if (count >= PHONE_REUSE_THRESHOLD) {
          agentReason = `телефон на ${count} других объявлениях`;
          localTag = 'phone';
        }
      }

      if (!agentReason && row.seller_name) {
        let count = sellerCache.get(row.seller_name);
        if (count === undefined) {
          count = await countListingsBySellerName(row.seller_name, row.id);
          sellerCache.set(row.seller_name, count);
        }
        if (count > SELLER_REUSE_THRESHOLD) {
          agentReason = `продавец "${row.seller_name}" на ${count} других объявлениях`;
          localTag = 'seller_name';
        }
      }

      if (agentReason) {
        if (await updateListingLabel(row.id, 'agent', `Агентство (${agentReason})`, 'agent')) {
          becameAgent++;
          console.log(`[recheck] #${checked} | id=${row.id} -> agent (local: ${localTag})`);
        }
        continue;
      }

      if (useAi && hasAiKey) {
        let aiRes = await classifyOlxUncheckedWithFreeAi(text, row.seller_name, { forceAi: true });
        if (!aiRes?.seller_type && aiRes?.allRateLimited) {
          console.warn(`[recheck] Все доступные AI-провайдеры в 429 cooldown — жду ${RATE_LIMIT_WAIT_MS / 1000}с и повторяю id=${row.id}...`);
          await sleep(RATE_LIMIT_WAIT_MS);
          aiRes = await classifyOlxUncheckedWithFreeAi(text, row.seller_name, { forceAi: true });
        }
        await sleep(AI_DELAY_MS);

        if (aiRes?.seller_type === 'agent') {
          if (await updateListingLabel(row.id, 'agent', `Агентство (AI: ${aiRes.provider})`, 'agent')) {
            becameAgent++;
            console.log(`[recheck] #${checked} | id=${row.id} -> agent (ai: ${aiRes.provider})`);
          }
          continue;
        }
        if (aiRes?.seller_type === 'owner') {
          if (await updateListingLabel(row.id, 'owner', `Собственник (AI: ${aiRes.provider})`, 'owner')) {
            becameOwner++;
            console.log(`[recheck] #${checked} | id=${row.id} -> owner (ai: ${aiRes.provider})`);
          }
          continue;
        }
      }

      stayedUnchecked++;
      console.log(`[recheck] #${checked} | id=${row.id} -> unchecked (${useAi && hasAiKey ? 'ai unavailable' : 'local-only'})`);
    }

    cursor = rows[rows.length - 1]?.created_at;
    if (!cursor || rows.length < PAGE_SIZE) break;
  }

  console.log(JSON.stringify({
    event: 'recheck_unchecked_done',
    checked,
    owner: becameOwner,
    agent: becameAgent,
    unchecked: stayedUnchecked,
    ai_enabled: useAi && hasAiKey,
  }));
}

main().catch((err) => {
  console.error('[recheck] Критическая ошибка:', err.message);
  process.exitCode = 1;
});
