// Опциональная проверка OLX-объявлений со статусом `unchecked` через
// бесплатные ИИ-провайдеры (Gemini / Groq / Mistral), чтобы отсеивать
// скрытых риелторов без затрат на платный Anthropic API.
// Включается флагом USE_FREE_AI_FOR_OLX_UNCHECKED=true.

import { normalizeDistrict } from './districts.js';

const TIMEOUT_MS = 20000;
const RATE_LIMIT_COOLDOWN_MS = 60000;

const disabledProviders = new Set(); // 401 / 402 / 403 -> отключено до конца запуска
const disabledModels = new Set(); // 404 (provider:model) -> отключено до конца запуска
const cooldownUntil = new Map(); // 429 -> timestamp окончания cooldown

export function resetFreeAiStateForTest() {
  disabledProviders.clear();
  disabledModels.clear();
  cooldownUntil.clear();
}

const SYSTEM_PROMPT =
  'Определи по тексту объявления о недвижимости в Ташкенте, кто его разместил: "owner" (частник/собственник) или "agent" (риелтор/агентство/маклер/застройщик). ' +
  'Отвечай СТРОГО одним JSON-объектом без markdown: {"seller_type":"owner"|"agent"}.';

const SYSTEM_PROMPT_WITH_DISTRICT =
  'Определи по тексту объявления о недвижимости в Ташкенте: ' +
  '1) кто разместил: "owner" (частник/собственник) или "agent" (риелтор/агентство/маклер/застройщик); ' +
  '2) район Ташкента (один из: Алмазарский, Бектемирский, Мирабадский, Мирзо-Улугбекский, Сергелийский, Учтепинский, Чиланзарский, Шайхантахурский, Юнусабадский, Яккасарайский, Янгихаётский, Яшнабадский) или null, если из текста невозможно понять. ' +
  'Отвечай СТРОГО одним JSON-объектом без markdown: {"seller_type":"owner"|"agent","district":"..."|null}.';

function parseClassificationResponse(text) {
  const cleaned = String(text || '').replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const obj = JSON.parse(match[0]);
    if (obj?.seller_type === 'owner' || obj?.seller_type === 'agent') {
      return {
        seller_type: obj.seller_type,
        district: obj?.district ? normalizeDistrict(obj.district) : null,
      };
    }
  } catch {
    // ignore
  }
  return null;
}

async function postJson(url, headers, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const err = new Error(`HTTP ${res.status}${errText ? `: ${errText.slice(0, 200)}` : ''}`);
      err.status = res.status;
      throw err;
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function isProviderReady(name) {
  if (disabledProviders.has(name)) return false;
  const until = cooldownUntil.get(name);
  if (until && Date.now() < until) return false;
  if (until && Date.now() >= until) cooldownUntil.delete(name);
  return true;
}

function handleProviderError(name, model, err) {
  const status = err?.status;
  if (status === 401 || status === 402 || status === 403) {
    if (!disabledProviders.has(name)) {
      disabledProviders.add(name);
      console.warn(`[free-ai] ${name} отключён до конца запуска (HTTP ${status}): ${err.message}`);
    }
    return 'disabled';
  }
  if (status === 404) {
    const key = `${name}:${model}`;
    if (!disabledModels.has(key)) {
      disabledModels.add(key);
      console.warn(`[free-ai] модель ${key} отключена до конца запуска (HTTP 404): ${err.message}`);
    }
    return 'model_not_found';
  }
  if (status === 429) {
    cooldownUntil.set(name, Date.now() + RATE_LIMIT_COOLDOWN_MS);
    console.warn(`[free-ai] ${name} (${model}) словил 429 — cooldown ${RATE_LIMIT_COOLDOWN_MS / 1000}с`);
    return 'rate_limited';
  }
  console.warn(`[free-ai] ${name} (${model}) failed:`, err.message);
  return 'error';
}

/**
 * @returns {Promise<{seller_type:'owner'|'agent'|null, district?:string|null, provider:string|null, allRateLimited?:boolean}>}
 */
export async function classifyOlxUncheckedWithFreeAi(
  rawText,
  sellerName = null,
  { forceAi = false, needDistrict = false } = {}
) {
  if (!forceAi && process.env.USE_FREE_AI_FOR_OLX_UNCHECKED !== 'true') {
    return { seller_type: null, district: null, provider: null, allRateLimited: false };
  }

  const systemPrompt = needDistrict ? SYSTEM_PROMPT_WITH_DISTRICT : SYSTEM_PROMPT;
  const userText = `Продавец: ${sellerName || 'не указан'}\n\n${String(rawText || '').slice(0, 1500)}`;

  const providers = [];
  if (process.env.GEMINI_API_KEY) {
    providers.push({
      name: 'gemini',
      models: [...new Set([
        process.env.GEMINI_MODEL,
        'gemini-flash-lite-latest',
        'gemini-flash-latest',
        'gemini-3.8-flash',
        'gemini-2.5-flash',
      ].filter(Boolean))],
      call: async (model) => {
        const data = await postJson(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY)}`,
          {},
          {
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userText }] }],
            generationConfig: { temperature: 0, maxOutputTokens: 160, responseMimeType: 'application/json' },
          }
        );
        return parseClassificationResponse(data?.candidates?.[0]?.content?.parts?.[0]?.text);
      },
    });
  }
  if (process.env.GROQ_API_KEY) {
    providers.push({
      name: 'groq',
      models: [...new Set([process.env.GROQ_MODEL, 'llama-3.1-8b-instant'].filter(Boolean))],
      call: async (model) => {
        const data = await postJson(
          'https://api.groq.com/openai/v1/chat/completions',
          { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
          {
            model,
            temperature: 0,
            max_tokens: 512,
            ...(/gpt-oss/i.test(model) ? { reasoning_effort: 'low' } : {}),
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userText },
            ],
          }
        );
        const choice = data?.choices?.[0];
        const content = choice?.message?.content;
        const parsed = parseClassificationResponse(content);
        if (!parsed) {
          console.warn(`[free-ai] groq (${model}) invalid/empty content (finish=${choice?.finish_reason || '?'}): ${String(content || '').slice(0, 120)}`);
        }
        return parsed;
      },
    });
  }
  if (process.env.MISTRAL_API_KEY) {
    providers.push({
      name: 'mistral',
      models: [process.env.MISTRAL_MODEL || 'mistral-small-latest'],
      call: async (model) => {
        const data = await postJson(
          'https://api.mistral.ai/v1/chat/completions',
          { Authorization: `Bearer ${process.env.MISTRAL_API_KEY}` },
          {
            model,
            temperature: 0,
            max_tokens: 160,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userText },
            ],
          }
        );
        const choice = data?.choices?.[0];
        const content = choice?.message?.content;
        const parsed = parseClassificationResponse(content);
        if (!parsed) {
          console.warn(`[free-ai] mistral (${model}) invalid/empty content (finish=${choice?.finish_reason || '?'}): ${String(content || '').slice(0, 120)}`);
        }
        return parsed;
      },
    });
  }

  let sawRateLimit = false;
  let activeCount = 0;

  for (const p of providers) {
    if (!isProviderReady(p.name)) {
      if (!disabledProviders.has(p.name) && cooldownUntil.has(p.name)) sawRateLimit = true;
      continue;
    }
    activeCount++;
    for (const model of p.models) {
      if (disabledModels.has(`${p.name}:${model}`)) continue;
      try {
        const parsed = await p.call(model);
        if (parsed?.seller_type) return { seller_type: parsed.seller_type, district: parsed.district || null, provider: p.name };
      } catch (err) {
        const outcome = handleProviderError(p.name, model, err);
        if (outcome === 'disabled' || outcome === 'rate_limited') {
          if (outcome === 'rate_limited') sawRateLimit = true;
          break; // переходим к следующему провайдеру
        }
      }
    }
  }

  return {
    seller_type: null,
    district: null,
    provider: null,
    allRateLimited: sawRateLimit && providers.some((p) => !disabledProviders.has(p.name)),
  };
}
