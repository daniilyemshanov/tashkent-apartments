// ИИ-чат по базе в Telegram. Запуск: /ai текст. Продолжение: ответом (Reply) на сообщение ИИ.
// Обычные сообщения группы ИИ НЕ читает — иначе он отвечал бы на каждую болтовню и жёг деньги.
//
// Память диалога лежит в уже существующей таблице bot_sessions (миграция не нужна).
// Чтобы не затирать состояние мастера /find (там state перезаписывается целиком), диалог ИИ
// хранится в отдельной строке: user_id = -<telegram id> (отрицательный, с настоящими id не пересекается).

import { supabase } from './_supabase.js';
import { sendMessage, editMessageText, escapeHtml } from './_telegramApi.js';
import { runListingChat } from './_aiChat.js';
import { throwOnSupabaseError } from './_dbErrors.js';
import { mapSearchUrl } from './_mapLinks.js';
import {
  parseLocalSearchFilters,
  searchListingsTwoTier,
  telegramPostLink,
} from './_chatSearch.js';

const SESSION_TTL_MS = 6 * 60 * 60 * 1000; // через 6 часов тишины диалог начинается заново
const ACTIVE_CONTINUATION_TTL_MS = 15 * 60 * 1000; // 15 мин для коротких уточнений без Reply
const DAILY_LIMIT = Number(process.env.TG_AI_DAILY_LIMIT) || 30; // сообщений на человека в сутки (защита бюджета)
const KEEP_MSGS = 8;
const MAX_TG_CHARS = 4096; // жёсткий лимит Telegram на длину сообщения
const RESET_RE = /^(сброс|новый|новая|заново|reset|new)$/i;
const SHORT_REFINEMENT_RE = /(?:аренд|покуп|продаж|снять|купить|до\s*\d|от\s*\d|\d+\s*\$|млн|комн|^да\b|собственник|без\s+агент|без\s+маклер|подробн|мебел|сравни|лучше|агент|риелтор|риэлтор|маклер|№\s*\d|\d+\s*-?\s*й|перв|втор|трет|четверт|пят)/iu;

const ORDINAL_MAP = {
  первый: 1, первого: 1, первом: 1, первыйй: 1,
  второй: 2, второго: 2, втором: 2,
  третий: 3, третьего: 3, третьем: 3,
  четвертый: 4, четвёртый: 4, четвертого: 4, четвёртого: 4,
  пятый: 5, пятого: 5, пятом: 5,
};

export function parseAgentFlagCommand(text) {
  const src = String(text || '').trim();
  const hasAgentWord = /(?:агент|риелтор|риэлтор|маклер|посредник)/iu.test(src);
  const hasRemoveNum = /^(?:убери|удали)\s+(?:вариант\s*)?(?:№|#)?(?:\d{1,2}\b|перв|втор|трет|четв|пят)/iu.test(src);
  if (!hasAgentWord && !hasRemoveNum) return null;
  if (/^(?:только|без)\s/iu.test(src) || /без\s+(?:агент|риелтор|риэлтор|маклер|посредник)/iu.test(src)) return null;
  const numMatch = src.match(/(?:№|#)\s*(\d{1,2})|(\d{1,2})\s*-?\s*(?:й|ой|ий|ый|м|го|му)?(?=\s|$|,)/iu);
  if (numMatch) {
    const n = Number(numMatch[1] || numMatch[2]);
    if (n >= 1 && n <= 10) return n;
  }
  for (const [word, n] of Object.entries(ORDINAL_MAP)) {
    if (new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, 'iu').test(src)) return n;
  }
  return null;
}

function extractListingUrlFromReply(replyTo, num) {
  const txt = String(replyTo?.text || '');
  const entities = Array.isArray(replyTo?.entities) ? replyTo.entities : [];
  if (!txt || !entities.length) return null;
  const startRe = new RegExp(`(?:^|\\n)\\s*${num}\\.\\s`, 'm');
  const startMatch = startRe.exec(txt);
  if (!startMatch) return null;
  const startOffset = startMatch.index;
  const rest = txt.slice(startOffset + startMatch[0].length);
  const nextMatch = /\n\s*\d{1,2}\.\s/.exec(rest);
  const endOffset = nextMatch ? startOffset + startMatch[0].length + nextMatch.index : txt.length;
  for (const ent of entities) {
    if (ent.type !== 'text_link' || !ent.url) continue;
    if (ent.offset >= startOffset && ent.offset < endOffset) {
      if (!/t\.me\/|yandex\.|maps\.google/i.test(ent.url)) return ent.url;
    }
  }
  return null;
}

async function findListingByUrl(url) {
  if (!url) return null;
  const { data, error } = await supabase.from('listings').select('id,title,price,district,url').eq('url', url).limit(1);
  if (error) {
    console.error('[tgAiChat] findListingByUrl error:', error.message);
    return null;
  }
  return data?.[0] || null;
}

function parseShownDetailNumbers(text) {
  const src = String(text || '').trim();
  if (!/(?:подробн|детал|мебел|ремонт|этаж|сравни|лучше|про\s+\d|в\s+\d|\d\s*-?\s*(?:й|м)|перв|втор|трет)/iu.test(src)) return [];
  const nums = [];
  for (const m of src.matchAll(/(?:№|#)?\s*(\d{1,2})\s*(?:-?\s*(?:й|ой|ий|ый|м|го|му))?(?![\p{L}\p{N}])/giu)) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 10) nums.push(n);
  }
  for (const [word, n] of Object.entries(ORDINAL_MAP)) {
    if (new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, 'iu').test(src)) nums.push(n);
  }
  return [...new Set(nums)];
}

function toShownItem(it, num) {
  if (!it) return null;
  const priceStr = it.usd
    ? `$${Math.round(it.usd).toLocaleString('ru').replace(/,/g, ' ')}${it.deal_type === 'rent' ? '/мес' : ''}`
    : it.price || null;
  return {
    num,
    id: it.id,
    title: it.title || null,
    price: priceStr,
    usd: it.usd ?? null,
    usd_m2: it.usd_m2 ?? null,
    deal_type: it.deal_type || null,
    rooms: it.rooms ?? null,
    area: it.area ?? null,
    district: it.district || null,
    district_raw: it.district_raw || it.address || null,
    raw_text: String(it.raw_text || it.text || '').slice(0, 700) || null,
    seller_name: it.seller_name && !/\.css-|[{}]|max-width|max-height|px;|@media/i.test(it.seller_name) ? it.seller_name : null,
    phone: it.phone || null,
    url: it.url || null,
    telegram_chat_id: it.telegram_chat_id || null,
    telegram_message_id: it.telegram_message_id || null,
    posted: it.posted || null,
    assigned_to: it.assigned_to || null,
    contacted: Boolean(it.contacted),
  };
}

export function formatShownItemDetails(items) {
  return items
    .map((it) => {
      const head = `<b>#${it.num}. ${escapeHtml(it.title || 'Вариант')}</b>${it.price ? ` · ${escapeHtml(it.price)}` : ''}`;
      const loc = [it.district, it.district_raw].filter(Boolean).join(', ');
      const meta = [loc ? `📍 ${escapeHtml(loc)}` : null, it.seller_name ? `👤 ${escapeHtml(it.seller_name)}` : null, it.phone ? `📞 ${escapeHtml(it.phone)}` : null]
        .filter(Boolean)
        .join(' · ');
      const desc = it.raw_text ? `\n<blockquote>${escapeHtml(it.raw_text)}</blockquote>` : '';
      const mapUrl = mapSearchUrl([it.district_raw || it.title, it.district, 'Ташкент'].filter(Boolean).join(', '));
      const links = linkLine({ url: it.url, tg: telegramPostLink(it), map: mapUrl });
      return [head, meta, desc, links].filter(Boolean).join('\n');
    })
    .join('\n\n')
    .slice(0, MAX_TG_CHARS);
}

async function flagListingAsAgent(listingId, actorName) {
  const { error } = await supabase
    .from('listings')
    .update({
      flagged_agent: true,
      flagged_by: actorName,
      flagged_at: new Date().toISOString(),
      label_kind: 'agent',
    })
    .eq('id', listingId);
  throwOnSupabaseError('flagListingAsAgent', error);
}

const ERROR_TEXT = {
  ai_unavailable: '⚠️ ИИ не настроен (нет ANTHROPIC_API_KEY на сервере).',
  rate_limited: '⏳ ИИ сейчас перегружен, попробуйте через минуту.',
  timeout: '⏳ ИИ отвечал слишком долго, попробуйте ещё раз.',
};

const threadExtra = (threadId) => (threadId ? { message_thread_id: threadId } : {});
const today = () => new Date(Date.now() + 5 * 3600 * 1000).toISOString().slice(0, 10); // дата по Ташкенту (UTC+5)
const attr = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function loadChat(chatId, userId) {
  const { data, error } = await supabase
    .from('bot_sessions').select('state').eq('chat_id', chatId).eq('user_id', -userId).maybeSingle();
  throwOnSupabaseError('getAiChat', error);
  return data?.state || null;
}

async function saveChat(chatId, userId, state) {
  const { error } = await supabase
    .from('bot_sessions')
    .upsert({ chat_id: chatId, user_id: -userId, state, updated_at: new Date().toISOString() });
  throwOnSupabaseError('saveAiChat', error);
}

/** true, если это ответ на любое сообщение бота из ИИ-диалога или короткое уточнение в активной 15-мин сессии. */
export async function loadContinuation(message, loadChatImpl = loadChat) {
  if (!message?.text || !message.from?.id || !message.chat?.id) return null;
  const state = await loadChatImpl(message.chat.id, message.from.id);
  if (!state?.ts) return null;

  const replyTo = message.reply_to_message;
  if (replyTo?.from?.is_bot) {
    if (Date.now() - state.ts > SESSION_TTL_MS) return null;
    if (state.botMsgIds?.includes(replyTo.message_id)) return state;
    // Активная сессия есть, но Reply на более старое сообщение бота — не молчим:
    // прокидываем текст того сообщения как контекст.
    return { ...state, repliedText: replyTo.text || null };
  }

  if (Date.now() - state.ts <= ACTIVE_CONTINUATION_TTL_MS) {
    if (message.chat.type === 'private') return state;
    if (message.text.trim().length <= 80 && SHORT_REFINEMENT_RE.test(message.text)) return state;
  }
  return null;
}

function formatFreshness(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const days = Math.floor((Date.now() - d.getTime()) / 86400000);
  if (days <= 0) return 'сегодня';
  if (days === 1) return 'вчера';
  return `${days} дн. назад`;
}

function formatItemCard(item, idx, linksMap) {
  const roomsPart = item.rooms ? `${item.rooms}-комн` : null;
  const areaPart = item.area ? `${item.area} м²` : null;
  const priceStr = item.usd
    ? `$${Math.round(item.usd).toLocaleString('ru').replace(/,/g, ' ')}${item.deal_type === 'rent' ? '/мес' : ''}`
    : item.price || 'цена не указана';
  const sqmPart = item.deal_type === 'sale' && item.usd_m2 ? ` ($${Math.round(item.usd_m2).toLocaleString('ru').replace(/,/g, ' ')}/м²)` : '';
  const head = [roomsPart, areaPart, priceStr].filter(Boolean).join(' · ');

  const meta = [];
  if (item.district) meta.push(`📍 ${escapeHtml(item.district)}`);
  const fresh = formatFreshness(item.posted);
  if (fresh) meta.push(fresh);
  if (item.assigned_to) meta.push(`👤 В работе: ${escapeHtml(item.assigned_to)}`);
  else if (item.contacted) meta.push('✅ Связались');
  if (item.phone) meta.push(`📞 ${escapeHtml(item.phone)}`);

  const mapUrl = mapSearchUrl([item.title, item.district, 'Ташкент'].filter(Boolean).join(', '));
  const tgLink = linksMap?.[item.id] || telegramPostLink(item);
  const linkStr = linkLine({ url: item.url, tg: tgLink, map: mapUrl });

  return `<b>${idx}. ${escapeHtml(head)}</b>${escapeHtml(sqmPart)}\n${meta.join(' · ')}\n${linkStr}`;
}

export function formatLocalSearchResponse(searchRes, { filters, assumedUsd = false } = {}) {
  const exact = searchRes.exact || [];
  const fallback = searchRes.fallback || [];
  const linksMap = searchRes.links || {};
  const landmark = filters?.landmark;
  const distName = filters?.district?.[0] || 'этом районе';

  const sections = [];
  let idx = 1;
  if (landmark) {
    if (exact.length > 0) {
      sections.push(
        `🎯 <b>Точно по «${escapeHtml(landmark)}» (${exact.length}):</b>\n\n` +
          exact.map((it) => formatItemCard(it, idx++, linksMap)).join('\n\n')
      );
    } else {
      sections.push(`По «${escapeHtml(landmark)}» в базе сейчас 0 вариантов.${fallback.length ? ` Вот ближайшие в ${escapeHtml(distName)}:` : ''}`);
    }
    if (fallback.length > 0) {
      sections.push(
        `📍 <b>Ещё в ${escapeHtml(distName)} (${fallback.length}):</b>\n\n` +
          fallback.map((it) => formatItemCard(it, idx++, linksMap)).join('\n\n')
      );
    }
  } else if (exact.length > 0) {
    sections.push(
      `Найдено <b>${exact.length} вариантов</b>:\n\n` +
        exact.map((it) => formatItemCard(it, idx++, linksMap)).join('\n\n')
    );
  } else {
    sections.push('😕 По вашему запросу в базе ничего не нашлось. Попробуйте расширить бюджет или район.');
  }

  if (assumedUsd) {
    sections.push('<i>ℹ️ Валюту не указали — ищу в $ (для сумов допишите «млн»).</i>');
  }

  const filtered = searchRes.filteredAgents || [];
  if (filtered.length > 0) {
    const reasons = [...new Set(filtered.map((f) => f.reason).filter(Boolean))].slice(0, 2).join(', ');
    sections.push(`🛡 Отсеял ${filtered.length} похожих на риелтора${reasons ? ` (${escapeHtml(reasons)})` : ''}`);
  }

  return sections.join('\n\n').slice(0, MAX_TG_CHARS);
}

const hostLabel = (url) => {
  try {
    const h = new URL(url).hostname.replace(/^www\./, '');
    if (/olx\./.test(h)) return 'OLX';
    const name = h.split('.')[0];
    return name.charAt(0).toUpperCase() + name.slice(1);
  } catch {
    return 'Объявление';
  }
};

/** Ссылки под вариантом: источник (OLX и т. п.), пост в нашей группе и карта. */
function linkLine(card) {
  const parts = [];
  if (/^https?:\/\//.test(card.url || '')) parts.push(`<a href="${attr(card.url)}">${escapeHtml(hostLabel(card.url))}</a>`);
  if (card.tg) parts.push(`<a href="${attr(card.tg)}">Пост в группе</a>`);
  if (card.map) parts.push(`<a href="${attr(card.map)}">На карте</a>`);
  return parts.join(' · ');
}

/**
 * Метки [id:…] в тексте заменяются ссылками прямо под соответствующим вариантом.
 * Карточки, которых ИИ в тексте не назвал, не добавляем; выдуманные id просто вырезаются.
 * При превышении лимита Telegram (4096) убираем целые карточки с конца, не режа строки и HTML-теги.
 */
export function formatAnswer(replyRaw, cards, firstTurn) {
  const byId = new Map((cards || []).map((c) => [c.id, c]));
  let body = escapeHtml(replyRaw);
  // Восстанавливаем только парные однострочные <b>…</b> и <i>…</i>; одиночные теги убираем, чтобы не сломать HTML
  body = body
    .replace(/&lt;(b|i)&gt;([^\n]*?)&lt;\/\1&gt;/g, '<$1>$2</$1>')
    .replace(/&lt;\/?(?:b|i)&gt;/g, '');
  body = body.replace(/[ \t]*\[id:([\w.-]+)\](?:\s*\[map:[^\]]*\])?/g, (_, id) => {
    const card = byId.get(id);
    const line = card && linkLine(card);
    return line ? `\n${line}` : '';
  });
  body = body.replace(/[ \t]*\[map:[^\]]*\]/g, '').replace(/\n{3,}/g, '\n\n').trim();

  const footer = firstTurn
    ? '\n\n<i>Продолжайте, отвечая (Reply) на это сообщение. Начать заново: /ai новый</i>'
    : '';
  if (body.length + footer.length <= MAX_TG_CHARS) return body + footer;

  const blocks = body.split('\n\n');
  while (blocks.length > 1 && blocks.join('\n\n').length + footer.length > MAX_TG_CHARS) {
    blocks.pop();
  }
  let trimmed = blocks.join('\n\n');
  if (trimmed.length + footer.length > MAX_TG_CHARS) {
    const lines = trimmed.split('\n');
    while (lines.length > 1 && lines.join('\n').length + footer.length > MAX_TG_CHARS) {
      lines.pop();
    }
    trimmed = lines.join('\n');
    if (trimmed.length + footer.length > MAX_TG_CHARS) {
      const max = Math.max(0, MAX_TG_CHARS - footer.length - 1);
      trimmed = trimmed.slice(0, max).replace(/<[^>]*$/, '') + '…';
    }
  }
  return trimmed + footer;
}

/**
 * @param {object} message сообщение Telegram
 * @param {string} text текст вопроса (после /ai или тело ответа)
 * @param {object|null} state уже загруженное состояние (для продолжения)
 */
export async function handleTgAiChat(message, text, state = null, deps = {}) {
  const sendMsg = deps.sendMessage || sendMessage;
  const editMsg = deps.editMessageText || editMessageText;
  const loadChatFn = deps.loadChat || loadChat;
  const saveChatFn = deps.saveChat || saveChat;
  const runChatFn = deps.runListingChat || runListingChat;
  const twoTierSearchFn = deps.searchListingsTwoTier || searchListingsTwoTier;

  const chatId = message.chat.id;
  const userId = message.from.id;
  const threadId = message.message_thread_id;
  const extra = threadExtra(threadId);

  if (RESET_RE.test(text.trim())) {
    await saveChatFn(chatId, userId, { msgs: [], botMsgIds: [], lastFilters: null, day: state?.day || today(), count: state?.count || 0, ts: Date.now() });
    const sent = await sendMsg(chatId, '🧹 Начали заново. Опишите, что ищете: <code>/ai 2-комнатная на аренду в Чиланзаре до 500$</code>', extra);
    return { ok: true, botMsgId: sent?.result?.message_id };
  }

  const cur = state || (await loadChatFn(chatId, userId)) || {};
  const isExplicitNewCmd = state == null && /^\/(?:ai|чат|помощник)(?:@\w+)?\b/i.test(String(message.text || '').trim());
  const fresh = isExplicitNewCmd || !cur.ts || Date.now() - cur.ts > SESSION_TTL_MS;
  const msgs = fresh ? [] : cur.msgs || [];
  const prevFilters = fresh ? {} : cur.lastFilters || {};
  const day = today();
  const count = cur.day === day ? cur.count || 0 : 0;

  if (count >= DAILY_LIMIT) {
    await sendMsg(chatId, `⛔ Дневной лимит ИИ-чата (${DAILY_LIMIT} сообщений) исчерпан, завтра снова. Обычный поиск работает: /search`, extra);
    return { ok: false, error: 'daily_limit' };
  }

  const userText = text.slice(0, 800);
  const replyToId = message.reply_to_message?.message_id;
  const shownByMsgId = cur.shownByMsgId && typeof cur.shownByMsgId === 'object' ? { ...cur.shownByMsgId } : {};
  const replyShown = replyToId && Array.isArray(shownByMsgId[String(replyToId)]) ? shownByMsgId[String(replyToId)] : null;
  const lastShown = replyShown || (Array.isArray(cur.lastShown) ? cur.lastShown : []);
  const extraPool = Array.isArray(cur.extraPool) ? cur.extraPool : [];

  // 1) Интерактивная пометка агента прямо в диалоге («3-й это агент», «№2 риелтор», «убери 3»)
  const flagNum = !fresh ? parseAgentFlagCommand(userText) : null;
  if (flagNum && (lastShown.length > 0 || message.reply_to_message?.from?.is_bot)) {
    const allowed = deps.canFlagAgent ? deps.canFlagAgent(message) : true;
    if (!allowed) {
      await sendMsg(chatId, '⛔ Нет прав для пометки объявлений в этом чате.', extra);
      return { ok: false, error: 'forbidden' };
    }
    let target = lastShown.find((it) => it.num === flagNum) || null;
    if (!target && message.reply_to_message?.from?.is_bot) {
      const urlFromReply = extractListingUrlFromReply(message.reply_to_message, flagNum);
      if (urlFromReply) {
        try {
          const findByUrlFn = deps.findListingByUrl || findListingByUrl;
          const found = await findByUrlFn(urlFromReply);
          if (found) target = { num: flagNum, ...found };
        } catch (err) {
          console.error('[tgAiChat] findListingByUrl failed:', err);
        }
      }
    }
    if (!target?.id) {
      await sendMsg(chatId, `Не нашёл вариант #${flagNum} среди последних показанных.`, extra);
      return { ok: false, error: 'not_found' };
    }
    const actorName = [message.from.first_name, message.from.last_name].filter(Boolean).join(' ') || message.from.username || String(userId);
    const flagFn = deps.flagAgent || flagListingAsAgent;
    try {
      await flagFn(target.id, actorName);
    } catch (err) {
      console.error('[tgAiChat] flagAgent error:', err);
      await sendMsg(
        chatId,
        '⚠️ Не удалось обновить статус объявления в базе. Попробуйте позже или нажмите «🚫 Это агент» под постом в группе.',
        extra
      ).catch(() => null);
      return { ok: false, error: 'flag_failed' };
    }

    const nextShown = lastShown.filter((it) => it.num !== flagNum);
    const nextPool = extraPool.filter(
      (it) => it && it.id !== target.id && it.flagged_agent !== true && it.label_kind !== 'agent' && it.is_archived !== true
    );
    const replacementRaw = nextPool.shift();
    let replyHtml = `🚫 Пометил вариант #${flagNum} как агента и убрал из поиска.`;
    if (replacementRaw) {
      try {
        const replacement = toShownItem(replacementRaw, flagNum);
        nextShown.push(replacement);
        nextShown.sort((a, b) => a.num - b.num);
        replyHtml += `\n\nЗамена из того же поиска:\n${formatItemCard(replacement, flagNum, {})}`;
      } catch (err) {
        console.error('[tgAiChat] replacement format error:', err);
      }
    }

    let sent = await sendMsg(chatId, replyHtml, { ...extra, reply_to_message_id: message.message_id }).catch(() => null);
    if (!sent || sent.ok === false) {
      sent = await sendMsg(chatId, replyHtml, extra).catch(() => null);
    }
    const botMsgId = sent?.result?.message_id;
    if (replyToId && shownByMsgId[String(replyToId)]) {
      shownByMsgId[String(replyToId)] = nextShown.map((it) => ({ num: it.num, id: it.id, title: it.title, price: it.price, district: it.district, url: it.url }));
    }
    try {
      await saveChatFn(chatId, userId, {
        msgs: [...msgs, { role: 'user', content: userText }, { role: 'assistant', content: `Пометил #${flagNum} как агента.` }].slice(-KEEP_MSGS),
        botMsgIds: [...new Set([...(cur.botMsgIds || []), botMsgId].filter(Boolean))].slice(-15),
        lastFilters: prevFilters,
        lastShown: nextShown,
        extraPool: nextPool,
        shownByMsgId,
        day,
        count: count + 1,
        ts: Date.now(),
      });
    } catch (err) {
      console.error('[tgAiChat] saveChat after flagAgent error:', err);
    }
    return { ok: true, html: replyHtml, botMsgId, flaggedId: target.id, replacementId: replacementRaw?.id || null };
  }

  const { filters: localFilters, assumedUsd: rawAssumedUsd } = parseLocalSearchFilters(userText, prevFilters);
  const detailNums = !fresh ? parseShownDetailNumbers(userText) : [];
  const assumedUsd = rawAssumedUsd && detailNums.length === 0;

  // Если тип сделки ещё не указан, сразу показываем быстрые кнопки + число вариантов в базе вместо сухого допроса
  if (!localFilters.deal && msgs.length === 0) {
    const [rentRes, saleRes] = await Promise.all([
      twoTierSearchFn({ ...localFilters, deal: 'rent' }),
      twoTierSearchFn({ ...localFilters, deal: 'sale' }),
    ]);
    const rentCount = (rentRes.exact?.length || 0) + (rentRes.fallback?.length || 0);
    const saleCount = (saleRes.exact?.length || 0) + (saleRes.fallback?.length || 0);
    const scopeLabel = localFilters.landmark || localFilters.district?.[0] || 'базе';
    const promptText =
      `По «<b>${escapeHtml(scopeLabel)}</b>» в базе сейчас: <b>${rentCount}</b> в аренду, <b>${saleCount}</b> в продажу.\n` +
      `Выберите кнопкой или допишите бюджет (например: <code>Аренда до 700$</code>):`;
    const sent = await sendMsg(chatId, promptText, {
      ...extra,
      reply_to_message_id: message.message_id,
      reply_markup: {
        inline_keyboard: [[
          { text: `🔑 Аренда (${rentCount})`, callback_data: 'ai_deal:rent' },
          { text: `🏠 Покупка (${saleCount})`, callback_data: 'ai_deal:sale' },
        ]],
      },
    });
    const botMsgId = sent?.result?.message_id;
    await saveChatFn(chatId, userId, {
      msgs: [...msgs, { role: 'user', content: userText }],
      botMsgIds: [...new Set([...(cur.botMsgIds || []), botMsgId].filter(Boolean))].slice(-15),
      lastFilters: localFilters,
      day,
      count: count + 1,
      ts: Date.now(),
    });
    return { ok: true, html: promptText, botMsgId };
  }

  const placeholder = await sendMsg(chatId, '💬 Думаю, ищу по базе…', { ...extra, reply_to_message_id: message.message_id });
  const placeholderId = placeholder?.result?.message_id;

  const promptUserText = cur.repliedText
    ? `${userText}\n[Ответ на предыдущее сообщение бота: ${String(cur.repliedText).slice(0, 500)}]`
    : userText;
  const result = await runChatFn([...msgs, { role: 'user', content: promptUserText }], `tg:${userId}`, { lastShown: fresh ? [] : lastShown });

  let html;
  let assistantMemo;
  let nextLastShown = fresh ? [] : lastShown;
  let nextExtraPool = fresh ? [] : extraPool;

  if (!result.ok) {
    const matchedShown = detailNums.length ? lastShown.filter((it) => detailNums.includes(it.num)) : [];
    if (matchedShown.length > 0) {
      html = formatShownItemDetails(matchedShown);
      assistantMemo = `Детали вариантов: ${matchedShown.map((m) => `#${m.num}`).join(', ')}`;
    } else {
      // Надёжный fallback: при сбое/429/отсутствии LLM-ключа ищем локальным движком
      const searchRes = await twoTierSearchFn(localFilters);
      html = formatLocalSearchResponse(searchRes, { filters: localFilters, assumedUsd });
      const shownCombined = [...(searchRes.exact || []), ...(searchRes.fallback || [])];
      if (shownCombined.length > 0) {
        nextLastShown = shownCombined.map((it, i) => toShownItem(it, i + 1));
        nextExtraPool = (searchRes.extraPool || []).map((it, i) => toShownItem(it, nextLastShown.length + i + 1));
      }
      assistantMemo = `Локальный подбор по фильтрам: ${JSON.stringify(localFilters)}`;
    }
  } else {
    html = formatAnswer(result.replyRaw, result.cards, msgs.length === 0);
    if (detailNums.length > 0 && !/<a\s+href=/i.test(html)) {
      const matchedShown = lastShown.filter((it) => detailNums.includes(it.num));
      const linksBlock = matchedShown
        .map((it) => {
          const mapUrl = mapSearchUrl([it.district_raw || it.title, it.district, 'Ташкент'].filter(Boolean).join(', '));
          return linkLine({ url: it.url, tg: telegramPostLink(it), map: mapUrl });
        })
        .filter(Boolean)
        .join('\n');
      if (linksBlock && html.length + linksBlock.length + 2 <= MAX_TG_CHARS) {
        html += `\n\n${linksBlock}`;
      }
    }
    if (assumedUsd && !/валюту не указа/i.test(html)) {
      const note = '\n\n<i>ℹ️ Валюту не указали — ищу в $ (для сумов допишите «млн»).</i>';
      if (html.length + note.length <= MAX_TG_CHARS) html += note;
    }
    if (result.cards?.length > 0) {
      nextLastShown = result.cards.map((it, i) => toShownItem(it, i + 1));
      nextExtraPool = (result.extraPool || []).map((it, i) => toShownItem(it, nextLastShown.length + i + 1));
    }
    const shown = result.cards.length ? `\n[показаны id: ${result.cards.map((c) => c.id).join(',')}]` : '';
    assistantMemo = result.reply.slice(0, 1500) + shown;
  }

  let botMsgId = placeholderId;
  if (placeholderId) {
    const edited = await editMsg(chatId, placeholderId, html);
    if (edited && edited.ok === false) botMsgId = null;
  }
  if (!botMsgId) {
    const sent = await sendMsg(chatId, html, extra);
    botMsgId = sent?.result?.message_id;
  }

  if (botMsgId && nextLastShown.length > 0) {
    shownByMsgId[String(botMsgId)] = nextLastShown.map((it) => ({
      num: it.num,
      id: it.id,
      title: it.title,
      price: it.price,
      district: it.district,
      url: it.url,
    }));
    const keys = Object.keys(shownByMsgId);
    if (keys.length > 5) {
      for (const k of keys.slice(0, keys.length - 5)) delete shownByMsgId[k];
    }
  }

  const nextMsgs = [...msgs, { role: 'user', content: userText }, { role: 'assistant', content: assistantMemo }].slice(-KEEP_MSGS);
  await saveChatFn(chatId, userId, {
    msgs: nextMsgs,
    botMsgIds: [...new Set([...(cur.botMsgIds || []), placeholderId, botMsgId].filter(Boolean))].slice(-15),
    lastFilters: localFilters,
    lastShown: nextLastShown,
    extraPool: nextExtraPool,
    shownByMsgId,
    day,
    count: count + 1,
    ts: Date.now(),
  });
  return { ok: true, html, botMsgId };
}
