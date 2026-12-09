// Webhook для интерактивного поиска прямо в Telegram-группе.
// Доступен ВСЕМ участникам группы (не только админам), полный фильтр
// сразу (район + комнаты + цена + тип сделки), в виде кнопок —
// как и просил пользователь.
//
// НАСТРОЙКА (сделать один раз после деплоя на Vercel):
//  1. В Vercel → Project Settings → Environment Variables добавить:
//     TELEGRAM_WEBHOOK_SECRET — любая случайная строка, придумайте сами
//       (напр. openssl rand -hex 24 в терминале).
//     EXCHANGE_RATE_USD_UZS — опционально, курс $ к суму для сравнения
//       цен в разных валютах при фильтрации (по умолчанию ~11990,
//       актуально на 04.08.2026 — стоит периодически сверять с
//       реальным курсом ЦБ РУз и обновлять).
//  2. У бота в @BotFather выполнить /setprivacy → Disable для этого
//     бота — БЕЗ этого бот не будет видеть обычные текстовые
//     сообщения в группе (только команды), и шаг "введите цену
//     текстом" не будет работать.
//  3. Зарегистрировать сам webhook (один раз, из терминала, замените
//     значения на свои):
//     curl "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
//       -d "url=https://<ваш-домен>.vercel.app/api/telegram-webhook" \
//       -d "secret_token=<тот же TELEGRAM_WEBHOOK_SECRET>"
//  4. Проверить: curl "https://api.telegram.org/bot<TOKEN>/getWebhookInfo"
//     — там должен появиться ваш URL без pending_update_count ошибок.
//
// Как пользоваться в группе: любой участник пишет /find (или жмёт
// кнопку "🔍 Найти" в приветственном сообщении бота) и проходит
// короткий мастер из кнопок.

import { supabase } from './_supabase.js';
import { sendMessage, editMessageText, editMessageReplyMarkup, answerCallbackQuery, escapeHtml, deleteMessage } from './_telegramApi.js';
import { DISTRICTS, districtSlug, districtFromSlug } from './_districts.js';
import { parsePriceRange, hasExplicitCurrency } from './_priceParser.js';
import { buildListingText, buildListingButtons } from './_listingMessage.js';
import { cleanAgentMessagesBatch } from './_cleanAgents.js';
import { parseSearchQuery } from './_aiSearch.js';
import { runChatHelper, getHint, HELP_TEXT, menuKeyboard } from './_chatHelper.js';
import { throwOnSupabaseError } from './_dbErrors.js';
import { handleTgAiChat, loadContinuation } from './_tgAiChat.js';
import { mapSearchUrl } from './_mapLinks.js';
import { telegramPostLink } from './_chatSearch.js';

const WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET || '';

// ПРИВАТНЫЙ БОТ: отвечает только в чатах, которые заданы в проекте (chat id). Остальные
// группы, личка и чужие кнопки молча игнорируются.
// Разрешены: чаты проекта ниже (группы квартир/аренды/коммерции/домов/сделок из
// scraper/.env + рабочий чат) и ВСЕ чаты из переменных окружения Vercel вида
// TELEGRAM_CHAT_ID, TELEGRAM_ADMIN_CHAT_ID, TELEGRAM_GROUP_* и TELEGRAM_ALLOWED_CHAT_IDS
// (через запятую) — добавили новую группу в проект, и она разрешена автоматически.
const PROJECT_CHAT_IDS = [
  '-1004439617987', // квартиры (TELEGRAM_CHAT_ID / TELEGRAM_GROUP_APARTMENT)
  '-1004495565046', // аренда квартир
  '-1004379703911', // коммерция
  '-1003922554961', // аренда коммерции
  '-1004407786966', // дома
  '-1004400606220', // сделки
  '-5316553360', // рабочий чат
];

function collectAllowedChatIds() {
  const ids = new Set(PROJECT_CHAT_IDS.map(Number));
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^TELEGRAM_(CHAT_ID|ADMIN_CHAT_ID|ALLOWED_CHAT_IDS|GROUP_[A-Z_]+)$/.test(key)) continue;
    for (const part of String(value || '').split(',')) {
      const n = Number(part.trim());
      if (part.trim() && Number.isFinite(n)) ids.add(n);
    }
  }
  return ids;
}
const ALLOWED_CHAT_IDS = collectAllowedChatIds();

const EXCHANGE_RATE_USD_UZS = Number(process.env.EXCHANGE_RATE_USD_UZS) || 12700;
const RESULTS_PAGE_SIZE = 5;
const SEARCH_WINDOW_DAYS = 14; // не тащим совсем старые объявления в поиск

// ---------- session (bot_sessions table) ----------

async function getSession(chatId, userId) {
  const started = Date.now();
  const { data, error } = await supabase
    .from('bot_sessions')
    .select('state')
    .eq('chat_id', chatId)
    .eq('user_id', userId)
    .maybeSingle();
  throwOnSupabaseError('getSession', error);
  console.log(JSON.stringify({ event: 'supabase_query', operation: 'getSession', duration_ms: Date.now() - started }));
  return data?.state || null;
}

async function saveSession(chatId, userId, state) {
  const started = Date.now();
  const { error } = await supabase
    .from('bot_sessions')
    .upsert({ chat_id: chatId, user_id: userId, state: { ...state, ts: Date.now() }, updated_at: new Date().toISOString() });
  throwOnSupabaseError('saveSession', error);
  console.log(JSON.stringify({ event: 'supabase_query', operation: 'saveSession', duration_ms: Date.now() - started }));
}

function displayName(from) {
  if (!from) return 'Агент';
  if (from.username) return `@${from.username}`;
  return [from.first_name, from.last_name].filter(Boolean).join(' ') || 'Агент';
}

// ---------- кнопки "Связался" / "Беру в работу" на карточках объявлений ----------
// Не часть мастера поиска (bot_sessions) — работают на самих
// сообщениях-объявлениях в супергруппах, независимо от сессии.

async function refreshListingMessage(chatId, messageId, listingId) {
  const { data: listing, error } = await supabase.from('listings').select('*').eq('id', listingId).maybeSingle();
  if (error || !listing) {
    console.error('Не удалось перечитать объявление для обновления карточки:', error?.message || 'не найдено');
    return null;
  }
  // editMessageText по умолчанию просит Telegram парсить текст как
  // HTML — а в тексте карточки есть "сырая" ссылка на объявление, в
  // которой почти всегда есть символ "&" (разделитель параметров
  // URL). Для HTML это служебный символ, из-за него Telegram
  // отказывается парсить текст и правка тихо не применяется. Текст
  // карточки и так без HTML-разметки (как и при первой отправке из
  // scraper/telegram.js), поэтому здесь явно отключаем HTML-режим.
  // Пост-формат (альбом + сообщение-карта с кнопками): у карты нет
  // текста — правим только кнопки, со статусом прямо на них.
  if (Array.isArray(listing.telegram_extra_message_ids) && listing.telegram_extra_message_ids.length) {
    await editMessageReplyMarkup(chatId, messageId, {
      inline_keyboard: buildListingButtons(listing, { statusInLabels: true }),
    });
    return listing;
  }
  await editMessageText(chatId, messageId, buildListingText(listing), {
    parse_mode: undefined,
    reply_markup: { inline_keyboard: buildListingButtons(listing) },
  });
  return listing;
}

async function toggleContacted(chatId, messageId, listingId, agentName, callbackId) {
  const { data: current } = await supabase.from('listings').select('contacted').eq('id', listingId).maybeSingle();
  const next = !current?.contacted;
  await supabase
    .from('listings')
    .update({
      contacted: next,
      contacted_by: next ? agentName : null,
      contacted_at: next ? new Date().toISOString() : null,
    })
    .eq('id', listingId);
  await refreshListingMessage(chatId, messageId, listingId);
  await answerCallbackQuery(callbackId, next ? '✅ Отмечено' : 'Отметка снята');
}

async function toggleAssigned(chatId, messageId, listingId, agentName, callbackId) {
  const { data: current } = await supabase.from('listings').select('assigned_to').eq('id', listingId).maybeSingle();
  if (current?.assigned_to && current.assigned_to !== agentName) {
    // Уже кто-то другой взял в работу — не перехватываем молча, а
    // показываем всплывающее уведомление, чтобы не звонили вдвоём.
    await answerCallbackQuery(callbackId, `Уже взял в работу: ${current.assigned_to}`);
    return;
  }
  const next = current?.assigned_to ? null : agentName; // повторное нажатие тем же агентом — освобождает
  await supabase
    .from('listings')
    .update({ assigned_to: next, assigned_at: next ? new Date().toISOString() : null })
    .eq('id', listingId);
  await refreshListingMessage(chatId, messageId, listingId);
  await answerCallbackQuery(callbackId, next ? '👤 Взято в работу' : 'Освобождено');
}



function dealTypeKeyboard() {
  return [[{ text: '🔑 Аренда', callback_data: 'dt:rent' }, { text: '🏷️ Продажа', callback_data: 'dt:sale' }]];
}

function propertyTypeKeyboard() {
  return [
    [{ text: '🏢 Квартиры', callback_data: 'pt:apartment' }, { text: '🏡 Дома', callback_data: 'pt:house' }],
    [{ text: '🏬 Коммерция', callback_data: 'pt:commercial' }, { text: '🤷 Неважно', callback_data: 'pt:any' }],
  ];
}

function districtKeyboard(selected) {
  const rows = [];
  for (let i = 0; i < DISTRICTS.length; i += 2) {
    const row = DISTRICTS.slice(i, i + 2).map((d) => {
      const slug = districtSlug(d.canonical);
      const mark = selected.includes(d.canonical) ? '✅ ' : '';
      return { text: `${mark}${d.canonical}`, callback_data: `d:${slug}` };
    });
    rows.push(row);
  }
  rows.push([{ text: '🌆 Любой район', callback_data: 'd:any' }]);
  rows.push([{ text: '➡️ Далее', callback_data: 'd:done' }]);
  return rows;
}

function roomsKeyboard(selected) {
  const row1 = ['1', '2', '3', '4'].map((n) => {
    const mark = selected.includes(n) ? '✅ ' : '';
    return { text: `${mark}${n}`, callback_data: `r:${n}` };
  });
  const mark5 = selected.includes('5plus') ? '✅ ' : '';
  return [
    row1,
    [{ text: `${mark5}5+`, callback_data: 'r:5plus' }],
    [{ text: '🤷 Неважно', callback_data: 'r:any' }, { text: '➡️ Далее', callback_data: 'r:done' }],
  ];
}

// Шаг цены. Раньше тут была одна кнопка «без ограничений» и просьба «ответьте
// (Reply)» — многие не понимали, что и как писать. Теперь: готовые диапазоны
// кнопками (в долларах, под тип сделки и недвижимости), «свой диапазон» с
// примерами и «не важно». Reply не нужен — достаточно обычного сообщения.
function fmtNum(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
}

function presetRows(edges, unit, prefix) {
  const buttons = [];
  buttons.push({ text: `до ${fmtNum(edges[0])}${unit}`, callback_data: `${prefix}:-${edges[0]}` });
  for (let i = 0; i < edges.length - 1; i++) {
    buttons.push({ text: `${fmtNum(edges[i])}–${fmtNum(edges[i + 1])}${unit}`, callback_data: `${prefix}:${edges[i]}-${edges[i + 1]}` });
  }
  const last = edges[edges.length - 1];
  buttons.push({ text: `от ${fmtNum(last)}${unit}`, callback_data: `${prefix}:${last}-` });
  const rows = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  return rows;
}

function priceEdges(filters) {
  const rent = filters?.dealType === 'rent';
  const commercial = filters?.propertyType === 'commercial';
  if (rent) return commercial ? [500, 1500, 3000] : [300, 500, 800, 1200];
  return commercial ? [50000, 150000, 300000] : [40000, 70000, 100000, 150000];
}

function priceKeyboard(filters) {
  return [
    ...presetRows(priceEdges(filters), '$', 'pp'),
    [{ text: '✍️ Свой диапазон', callback_data: 'pc' }, { text: '💸 Не важно', callback_data: 'p:any' }],
  ];
}

function priceStepText(filters) {
  const per = filters?.dealType === 'rent' ? ' в месяц' : '';
  return `💰 Какая цена${per}?\n\nНажмите подходящий вариант (суммы в долларах $). Нужно что-то другое или в сумах — «✍️ Свой диапазон».`;
}

const PRICE_CUSTOM_TEXT =
  '✍️ <b>Напишите цену обычным сообщением</b> (отвечать на это сообщение не нужно).\n\n' +
  'Примеры:\n' +
  '• <code>300-500$</code> — от 300 до 500 долларов\n' +
  '• <code>до 800$</code> — не дороже 800 долларов\n' +
  '• <code>от 1000$</code> — не дешевле 1000 долларов\n' +
  '• <code>300-800 млн</code> — от 300 до 800 миллионов сум\n' +
  '• <code>до 5 млрд</code> — до 5 миллиардов сум\n\n' +
  '<i>$ — доллары, «млн»/«млрд»/«сум» — сумы. Если валюту не написать, числа до 100 000 считаю долларами.</i>';

const AREA_STEP_TEXT = '📐 Какая площадь?\n\nНажмите подходящий вариант или «✍️ Свой диапазон».';

const AREA_CUSTOM_TEXT =
  '✍️ <b>Напишите площадь обычным сообщением</b> (отвечать на это сообщение не нужно).\n\n' +
  'Примеры:\n' +
  '• <code>50-100</code> — от 50 до 100 м²\n' +
  '• <code>от 200</code> — от 200 м²\n' +
  '• <code>до 80</code> — не больше 80 м²';

function areaKeyboard() {
  return [
    ...presetRows([50, 100, 200, 500], ' м²', 'aa'),
    [{ text: '✍️ Свой диапазон', callback_data: 'ac' }, { text: '📐 Не важно', callback_data: 'a:any' }],
  ];
}


// Комнатность не применима к коммерции (офис/склад/магазин — это
// площадь, а не комнаты, по просьбе Владика 24.08.2026), поэтому для
// неё пропускаем шаг "Сколько комнат?" и вместо этого спрашиваем
// площадь — а для квартир/домов, наоборот, площадь пока не спрашиваем
// (она не так критична при поиске квартиры, комнатность важнее).
function goToRoomsOrPriceStep(session, filters) {
  if (filters.propertyType === 'commercial') {
    filters.rooms = [];
    session.step = 'area';
  } else {
    session.step = 'rooms';
  }
}

function sendRoomsOrPriceMessage(chatId, messageId, filters) {
  if (filters.propertyType === 'commercial') {
    return editMessageText(chatId, messageId, AREA_STEP_TEXT, { reply_markup: { inline_keyboard: areaKeyboard() } });
  }
  return editMessageText(chatId, messageId, 'Сколько комнат? (можно выбрать несколько)', {
    reply_markup: { inline_keyboard: roomsKeyboard(filters.rooms) },
  });
}

function resultsKeyboard(hasMore, hasPrev) {
  const row = [];
  // По просьбе пользователя (20.08.2026): "Ещё" сдвигал offset только
  // вперёд — старые уже показанные объявления пролистать назад было
  // нельзя. Добавили симметричную кнопку "Назад" — она просто уменьшает
  // тот же offset (см. 'back' в handleCallback), список результатов
  // (state.results) уже целиком лежит в сессии, повторный поиск не нужен.
  if (hasPrev) row.push({ text: '⬅️ Назад', callback_data: 'back' });
  if (hasMore) row.push({ text: '➡️ Ещё', callback_data: 'more' });
  return [row, [{ text: '🔄 Новый поиск', callback_data: 'new' }]];
}

// Telegram передаёт message_thread_id только в супергруппах с
// включёнными "темами" (forum topics) — и только когда сообщение
// реально отправлено внутри конкретной темы (не в "General"). Раньше
// бот всегда отвечал через обычный sendMessage без этого поля —
// Telegram в таком случае кладёт ответ в General, а не в ту тему, где
// человек написал команду (жалоба пользователя 20.08.2026). Просто
// подмешиваем это поле в extra для sendMessage, где он есть, и
// молча ничего не добавляем, если сообщение вне тем (обычный чат/
// группа без тем, или тема "General", у которой thread_id нет).
function threadExtra(threadId) {
  return threadId ? { message_thread_id: threadId } : {};
}

async function toggleFlaggedAgent(chatId, messageId, listingId, agentName, callbackId) {
  const { data: current } = await supabase.from('listings').select('flagged_agent').eq('id', listingId).maybeSingle();
  const next = !current?.flagged_agent;
  await supabase
    .from('listings')
    .update({
      flagged_agent: next,
      flagged_by: next ? agentName : null,
      flagged_at: next ? new Date().toISOString() : null,
      label_kind: next ? 'agent' : current?.label_kind, // синхронизируем с label_kind, чтобы recheck-owners.js/delete-agent-messages.js тоже видели это как агента
    })
    .eq('id', listingId);

  if (next) {
    // Раньше тут просто обновлялась карточка (бейдж "Похоже на
    // агентство") — сообщение оставалось висеть в чате и дальше
    // мешало. По просьбе пользователя: если кто-то в группе пометил
    // объявление как агента, сообщение сразу убирается из чата, а не
    // просто перекрашивается. Снятие пометки (next === false) ничего
    // не восстанавливает — Telegram не даёт "отменить" удаление,
    // сообщение всё равно уже отправлено один раз в прошлом.
    const { data: postRow } = await supabase
      .from('listings')
      .select('telegram_extra_message_ids')
      .eq('id', listingId)
      .maybeSingle();
    const deleted = await deleteMessage(chatId, messageId);
    if (deleted) {
      // Пост-формат: вместе с картой удаляем и фото альбома.
      for (const extraId of Array.isArray(postRow?.telegram_extra_message_ids) ? postRow.telegram_extra_message_ids : []) {
        await deleteMessage(chatId, extraId).catch(() => false);
      }
      await supabase.from('listings').update({ telegram_deleted: true }).eq('id', listingId);
      await answerCallbackQuery(callbackId, '🚫 Отмечено как агентство — сообщение удалено');
      return;
    }
    // Не удалилось (например, сообщению больше 48 часов — Telegram
    // сам такое запрещает удалять ботам) — хотя бы обновляем карточку,
    // как раньше, чтобы было видно пометку.
    await refreshListingMessage(chatId, messageId, listingId);
    await answerCallbackQuery(callbackId, '🚫 Отмечено как агентство (удалить сообщение не удалось — попробуйте вручную)');
    return;
  }

  await refreshListingMessage(chatId, messageId, listingId);
  await answerCallbackQuery(callbackId, 'Пометка снята');
}

// Заметки не пишутся мастером/кнопками (Telegram не даёт открыть
// текстовое поле по кнопке) — вместо этого просим агента ОТВЕТИТЬ
// (Reply) на специальное сообщение-приглашение, которое бот отправляет
// сам. Так надёжнее, чем "просто следующее сообщение в чате" — в
// групповом чате между нажатием кнопки и ответом агента может
// проскочить сообщение от кого-то другого.
async function promptForNote(chatId, cardMessageId, listingId, userId, threadId) {
  const res = await sendMessage(chatId, '✏️ Напишите заметку ОТВЕТОМ (Reply) на это сообщение.', {
    reply_to_message_id: cardMessageId,
    ...threadExtra(threadId),
  });
  const promptMessageId = res?.result?.message_id;
  if (!promptMessageId) return;
  await saveSession(chatId, userId, { mode: 'awaiting_note', listingId, cardMessageId, promptMessageId });
}

async function tryHandleNoteReply(message) {
  const chatId = message.chat.id;
  const userId = message.from.id;
  const session = await getSession(chatId, userId);
  if (session?.mode !== 'awaiting_note') return false;
  if (!message.text || message.reply_to_message?.message_id !== session.promptMessageId) return false;

  await supabase.from('listings').update({ notes: message.text.slice(0, 500) }).eq('id', session.listingId);
  await refreshListingMessage(chatId, session.cardMessageId, session.listingId);
  await saveSession(chatId, userId, {});
  await sendMessage(chatId, '📝 Заметка сохранена.', threadExtra(message.message_thread_id));
  return true;
}

// ---------- text helpers ----------

const DEAL_LABEL = { rent: '🔑 Аренда', sale: '🏷️ Продажа' };
const PROPERTY_LABEL = { apartment: '🏢 Квартиры', house: '🏡 Дома', commercial: '🏬 Коммерция', any: 'любой тип' };

function roomsLabel(rooms) {
  if (!rooms || !rooms.length) return 'неважно';
  return rooms.map((r) => (r === '5plus' ? '5+' : String(r))).join(', ');
}

function filtersSummary(filters) {
  const parts = [
    DEAL_LABEL[filters.dealType] || '',
    PROPERTY_LABEL[filters.propertyType] || '',
    filters.districts?.length ? filters.districts.join(', ') : 'любой район',
  ];
  if (filters.propertyType === 'commercial') {
    if (filters.areaRange) {
      const { min, max } = filters.areaRange;
      if (min && max) parts.push(`площадь: ${min}–${max} м²`);
      else if (min) parts.push(`площадь: от ${min} м²`);
      else if (max) parts.push(`площадь: до ${max} м²`);
    }
  } else {
    parts.push(`комнат: ${roomsLabel(filters.rooms)}`);
  }
  if (filters.priceRange) {
    const { min, max, currency } = filters.priceRange;
    const unit = currency === 'USD' ? '$' : 'сум';
    if (min && max) parts.push(`цена: ${min.toLocaleString('ru')}–${max.toLocaleString('ru')} ${unit}`);
    else if (min) parts.push(`цена: от ${min.toLocaleString('ru')} ${unit}`);
    else if (max) parts.push(`цена: до ${max.toLocaleString('ru')} ${unit}`);
  }
  return parts.filter(Boolean).join(' · ');
}

function formatRelativeDay(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const days = Math.floor((Date.now() - d.getTime()) / 86400000);
  if (days <= 0) return 'сегодня';
  if (days === 1) return 'вчера';
  return `${days} дн. назад`;
}

function listingLine(l) {
  const badge = l.label_kind === 'owner' ? '✅' : l.label_kind === 'agent' ? '🏢' : '📋';
  const parts = [];
  if (l.rooms) parts.push(`${l.rooms}-комн`);
  if (l.area) parts.push(`${l.area} м²`);
  if (l.floor) parts.push(l.floors_total ? `${l.floor}/${l.floors_total} эт.` : `${l.floor} эт.`);
  let priceStr = l.price || 'цена не указана';
  if (l.price_value && l.price_currency === 'USD') {
    priceStr = `$${Math.round(Number(l.price_value)).toLocaleString('ru').replace(/,/g, ' ')}${l.deal_type === 'rent' ? '/мес' : ''}`;
  }
  parts.push(priceStr);
  const head = `${badge} <b>${escapeHtml(parts.join(' · '))}</b>`;

  const meta = [];
  if (l.district) meta.push(`📍 ${escapeHtml(l.district)}`);
  const fresh = formatRelativeDay(l.published_at || l.created_at);
  if (fresh) meta.push(fresh);
  if (l.assigned_to) meta.push(`👤 В работе: ${escapeHtml(l.assigned_to)}`);
  else if (l.contacted) meta.push('✅ Связались');
  if (l.phone) meta.push(`📞 ${escapeHtml(l.phone)}`);

  const mapUrl = mapSearchUrl([l.title, l.district, 'Ташкент'].filter(Boolean).join(', '));
  const tgUrl = telegramPostLink(l);
  const links = [`<a href="${escapeHtml(l.url)}">Источник</a>`];
  if (tgUrl) links.push(`<a href="${escapeHtml(tgUrl)}">Пост в группе</a>`);
  if (mapUrl) links.push(`<a href="${escapeHtml(mapUrl)}">Яндекс.Карты</a>`);

  return [head, meta.length ? meta.join(' · ') : escapeHtml(l.title || ''), links.join(' · ')].filter(Boolean).join('\n');
}

// ---------- price range in UZS for comparison ----------

function toUzs(value, currency) {
  if (value === null || value === undefined) return null;
  return currency === 'USD' ? value * EXCHANGE_RATE_USD_UZS : value;
}

function listingPriceUzs(l) {
  return toUzs(l.price_value, l.price_currency);
}

// ---------- search ----------

const SEARCH_MAX_ROWS = 100;

async function runSearch(filters) {
  const started = Date.now();
  const cutoff = new Date(Date.now() - SEARCH_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();

  let query = supabase.from('listings')
    .select('id,title,price,price_value,price_currency,deal_type,district,rooms,area,floor,floors_total,url,label_kind,created_at,published_at,phone,assigned_to,contacted,telegram_chat_id,telegram_message_id')
    .order('created_at', { ascending: false })
    .limit(SEARCH_MAX_ROWS)
    .eq('label_kind', 'owner')
    .not('flagged_agent', 'is', true)
    .not('is_duplicate', 'is', true)
    .not('is_archived', 'is', true)
    .gte('created_at', cutoff);

  if (filters.dealType) query = query.eq('deal_type', filters.dealType);
  if (filters.propertyType && filters.propertyType !== 'any') query = query.eq('property_type', filters.propertyType);
  if (filters.districts?.length) query = query.in('district', filters.districts);
  if (filters.rooms?.length) {
    const numeric = filters.rooms.filter((r) => r !== '5plus').map(Number).filter(Number.isFinite);
    const has5plus = filters.rooms.includes('5plus');
    if (has5plus && numeric.length) query = query.or(`rooms.in.(${numeric.join(',')}),rooms.gte.5`);
    else if (has5plus) query = query.gte('rooms', 5);
    else if (numeric.length) query = query.in('rooms', numeric);
  }
  if (filters.areaRange?.min != null) query = query.gte('area', filters.areaRange.min);
  if (filters.areaRange?.max != null) query = query.lte('area', filters.areaRange.max);
  if (filters.priceRange) {
    const minUzs = toUzs(filters.priceRange.min, filters.priceRange.currency);
    const maxUzs = toUzs(filters.priceRange.max, filters.priceRange.currency);
    const bounds = (currency, divisor) => {
      const parts = [`price_currency.eq.${currency}`];
      if (minUzs != null) parts.push(`price_value.gte.${minUzs / divisor}`);
      if (maxUzs != null) parts.push(`price_value.lte.${maxUzs / divisor}`);
      return `and(${parts.join(',')})`;
    };
    query = query.or(`${bounds('USD', EXCHANGE_RATE_USD_UZS)},${bounds('UZS', 1)}`);
  }
  if (filters.queryText) {
    const needle = String(filters.queryText).trim().slice(0, 120);
    if (needle) {
      // Escape SQL LIKE wildcards and PostgREST .or() syntax delimiters
      const escaped = needle.replace(/[%_]/g, (m) => `\\${m}`).replace(/[,()]/g, ' ').trim();
      if (escaped) {
        query = query.or(`title.ilike.%${escaped}%,district.ilike.%${escaped}%,raw_text.ilike.%${escaped}%`);
      }
    }
  }

  const { data, error } = await query;
  if (error) {
    console.error(JSON.stringify({ event: 'supabase_error', operation: 'runSearch', message: error.message, duration_ms: Date.now() - started }));
    throw new Error(`Supabase search failed: ${error.message}`);
  }

  const results = data || [];
  const rank = { owner: 0, unchecked: 1, uncertain: 2, agent: 3 };
  results.sort((a, b) => (rank[a.label_kind] ?? 1) - (rank[b.label_kind] ?? 1) || new Date(b.created_at) - new Date(a.created_at));
  console.log(JSON.stringify({ event: 'supabase_query', operation: 'runSearch', rows: results.length, results: results.length, duration_ms: Date.now() - started }));
  return results.map((l) => ({
    id: l.id,
    title: l.title,
    price: l.price,
    price_value: l.price_value,
    price_currency: l.price_currency,
    deal_type: l.deal_type,
    district: l.district,
    rooms: l.rooms,
    area: l.area,
    floor: l.floor,
    floors_total: l.floors_total,
    url: l.url,
    label_kind: l.label_kind,
    created_at: l.created_at,
    published_at: l.published_at,
    phone: l.phone,
    assigned_to: l.assigned_to,
    contacted: l.contacted,
    telegram_chat_id: l.telegram_chat_id,
    telegram_message_id: l.telegram_message_id,
  }));
}

async function renderResultsPage(chatId, messageId, state) {
  const { results, offset, filters, currencyHint } = state;
  const page = results.slice(offset, offset + RESULTS_PAGE_SIZE);
  const hasMore = offset + RESULTS_PAGE_SIZE < results.length;
  const hasPrev = offset > 0;

  let text;
  if (results.length === 0) {
    text = `😕 По фильтру ничего не нашлось за последние ${SEARCH_WINDOW_DAYS} дней.\n\n<i>${filtersSummary(filters)}</i>`;
  } else {
    const header = `🔎 Найдено: ${results.length}\n<i>${filtersSummary(filters)}</i>\n\n`;
    text = header + page.map(listingLine).join('\n\n');
  }
  if (currencyHint) text += `\n\n<i>${currencyHint}</i>`;

  await editMessageText(chatId, messageId, text, { reply_markup: { inline_keyboard: resultsKeyboard(hasMore, hasPrev) } });
}

// ---------- main step handlers ----------

async function startWizard(chatId, userId, existingMessageId, threadId) {
  const text = 'Выберите тип сделки:';
  const markup = { reply_markup: { inline_keyboard: dealTypeKeyboard() } };

  let messageId = existingMessageId;
  if (existingMessageId) {
    await editMessageText(chatId, existingMessageId, text, markup);
  } else {
    const res = await sendMessage(chatId, text, { ...markup, ...threadExtra(threadId) });
    messageId = res?.result?.message_id;
  }

  await saveSession(chatId, userId, {
    step: 'deal_type',
    menuMessageId: messageId,
    filters: { districts: [], rooms: [] },
  });
}

async function handleCallback(update) {
  const cb = update.callback_query;
  const data = cb.data || '';
  const chatId = cb.message.chat.id;
  const userId = cb.from.id;
  const messageId = cb.message.message_id;

  // Кнопки на карточках объявлений ("Связался"/"Беру в работу") — не
  // часть мастера поиска, обрабатываем сразу и выходим, до всей
  // остальной логики сессий ниже.
  if (data.startsWith('ct:')) {
    await toggleContacted(chatId, messageId, data.slice(3), displayName(cb.from), cb.id);
    return;
  }
  if (data.startsWith('as:')) {
    await toggleAssigned(chatId, messageId, data.slice(3), displayName(cb.from), cb.id);
    return;
  }
  if (data.startsWith('fl:')) {
    await toggleFlaggedAgent(chatId, messageId, data.slice(3), displayName(cb.from), cb.id);
    return;
  }
  if (data.startsWith('nt:')) {
    await promptForNote(chatId, messageId, data.slice(3), userId, cb.message.message_thread_id);
    await answerCallbackQuery(cb.id);
    return;
  }

  // Кнопки подсказок помощника (_chatHelper.js) и главное меню.
  if (/^(hs|hn|hf|hx):/.test(data)) {
    await handleHintCallback(cb, data);
    return;
  }
  if (data.startsWith('mn:')) {
    await handleMenuCallback(cb, data.slice(3));
    return;
  }
  if (data.startsWith('ai_deal:')) {
    const deal = data.slice('ai_deal:'.length);
    if (!cb.synthetic) await answerCallbackQuery(cb.id);
    const syntheticMsg = {
      chat: cb.message.chat,
      from: cb.from,
      text: deal === 'rent' ? 'Аренда' : 'Покупка',
      message_id: messageId,
      message_thread_id: cb.message.message_thread_id,
      reply_to_message: cb.message,
    };
    const aiState = await loadContinuation(syntheticMsg);
    await handleTgAiChat(syntheticMsg, syntheticMsg.text, aiState || undefined, {
      canFlagAgent: (msg) => ALLOWED_CHAT_IDS.has(Number(msg?.chat?.id)),
    });
    return;
  }

  // synthetic — нажатие, которое бот «нажал сам» по тексту человека
  // (см. pressButton ниже): у такого нажатия нет настоящего callback id.
  if (!cb.synthetic) await answerCallbackQuery(cb.id);

  if (data === 'new') {
    await startWizard(chatId, userId, messageId);
    return;
  }

  const session = await getSession(chatId, userId);
  if (!session) {
    // Сессия потерялась (истекла/сброшена) — начинаем заново на этом же сообщении.
    await startWizard(chatId, userId, messageId);
    return;
  }
  const filters = session.filters;

  if (data.startsWith('dt:')) {
    filters.dealType = data.slice(3);
    session.step = 'property_type';
    await editMessageText(chatId, messageId, 'Тип недвижимости:', {
      reply_markup: { inline_keyboard: propertyTypeKeyboard() },
    });
  } else if (data.startsWith('pt:')) {
    filters.propertyType = data.slice(3);
    session.step = 'district';
    await editMessageText(chatId, messageId, 'Район (можно выбрать несколько):', {
      reply_markup: { inline_keyboard: districtKeyboard(filters.districts) },
    });
  } else if (data.startsWith('d:')) {
    const slug = data.slice(2);
    if (slug === 'any') {
      filters.districts = [];
      goToRoomsOrPriceStep(session, filters);
      await sendRoomsOrPriceMessage(chatId, messageId, filters);
    } else if (slug === 'done') {
      goToRoomsOrPriceStep(session, filters);
      await sendRoomsOrPriceMessage(chatId, messageId, filters);
    } else {
      const canonical = districtFromSlug(slug);
      if (canonical) {
        const idx = filters.districts.indexOf(canonical);
        if (idx === -1) filters.districts.push(canonical);
        else filters.districts.splice(idx, 1);
      }
      await editMessageText(chatId, messageId, 'Район (можно выбрать несколько):', {
        reply_markup: { inline_keyboard: districtKeyboard(filters.districts) },
      });
    }
  } else if (data.startsWith('r:')) {
    const val = data.slice(2);
    if (val === 'any') {
      filters.rooms = [];
      session.step = 'price';
      await editMessageText(chatId, messageId, priceStepText(filters), { reply_markup: { inline_keyboard: priceKeyboard(filters) } });
    } else if (val === 'done') {
      session.step = 'price';
      await editMessageText(chatId, messageId, priceStepText(filters), { reply_markup: { inline_keyboard: priceKeyboard(filters) } });
    } else {
      filters.rooms = filters.rooms || [];
      const idx = filters.rooms.indexOf(val);
      if (idx === -1) filters.rooms.push(val);
      else filters.rooms.splice(idx, 1);
      await editMessageText(chatId, messageId, 'Сколько комнат? (можно выбрать несколько)', {
        reply_markup: { inline_keyboard: roomsKeyboard(filters.rooms) },
      });
    }
  } else if (data.startsWith('aa:')) {
    const [lo, hi] = data.slice(3).split('-');
    filters.areaRange = { min: lo ? Number(lo) : null, max: hi ? Number(hi) : null };
    session.step = 'price';
    await editMessageText(chatId, messageId, priceStepText(filters), { reply_markup: { inline_keyboard: priceKeyboard(filters) } });
  } else if (data === 'ac') {
    session.step = 'area';
    await editMessageText(chatId, messageId, AREA_CUSTOM_TEXT, { reply_markup: { inline_keyboard: [[{ text: '⬅️ К вариантам', callback_data: 'ab' }]] } });
  } else if (data === 'ab') {
    await editMessageText(chatId, messageId, AREA_STEP_TEXT, { reply_markup: { inline_keyboard: areaKeyboard() } });
  } else if (data === 'pc') {
    session.step = 'price';
    await editMessageText(chatId, messageId, PRICE_CUSTOM_TEXT, { reply_markup: { inline_keyboard: [[{ text: '⬅️ К вариантам', callback_data: 'pb' }]] } });
  } else if (data === 'pb') {
    await editMessageText(chatId, messageId, priceStepText(filters), { reply_markup: { inline_keyboard: priceKeyboard(filters) } });
  } else if (data === 'a:any') {
    filters.areaRange = null;
    session.step = 'price';
    await editMessageText(chatId, messageId, priceStepText(filters), { reply_markup: { inline_keyboard: priceKeyboard(filters) } });
  } else if (data === 'p:any' || data.startsWith('pp:')) {
    if (data === 'p:any') {
      filters.priceRange = null;
    } else {
      const [lo, hi] = data.slice(3).split('-');
      filters.priceRange = { min: lo ? Number(lo) : null, max: hi ? Number(hi) : null, currency: 'USD' };
    }
    const results = await runSearch(filters);
    session.step = 'results';
    session.results = results;
    session.offset = 0;
    await renderResultsPage(chatId, messageId, session);
  } else if (data === 'more') {
    session.offset = (session.offset || 0) + RESULTS_PAGE_SIZE;
    await renderResultsPage(chatId, messageId, session);
  } else if (data === 'back') {
    session.offset = Math.max(0, (session.offset || 0) - RESULTS_PAGE_SIZE);
    await renderResultsPage(chatId, messageId, session);
  }

  await saveSession(chatId, userId, session);
}

// Простой парсер диапазона площади (м²) — без валюты/множителей
// ("млн"/"сум"), в отличие от parsePriceRange. Тот же порядок
// попыток: "50-100", "от 200", "до 80", просто "60" (трактуем как
// потолок, чтобы не отсекать чуть меньшие варианты).
function parseAreaRange(text) {
  if (!text) return null;
  const raw = String(text).trim().replace(',', '.');
  const rangeMatch = raw.match(/(\d+(?:\.\d+)?)\s*(?:-|–|—|до)\s*(\d+(?:\.\d+)?)/i);
  if (rangeMatch) return { min: parseFloat(rangeMatch[1]), max: parseFloat(rangeMatch[2]) };
  const fromMatch = raw.match(/от\s*(\d+(?:\.\d+)?)/i);
  if (fromMatch) return { min: parseFloat(fromMatch[1]), max: null };
  const toMatch = raw.match(/до\s*(\d+(?:\.\d+)?)/i);
  if (toMatch) return { min: null, max: parseFloat(toMatch[1]) };
  const single = raw.match(/(\d+(?:\.\d+)?)/);
  if (single) return { min: null, max: parseFloat(single[1]) };
  return null;
}

async function handleAreaTextReply(message) {
  const chatId = message.chat.id;
  const userId = message.from.id;
  const session = await getSession(chatId, userId);
  if (!session || session.step !== 'area') return false;

  const parsed = parseAreaRange(message.text);
  if (!parsed) {
    await sendMessage(
      chatId,
      '🤔 Не понял площадь. Напишите, например: <code>50-100</code>, <code>от 200</code> или <code>до 80</code> (в м²).',
      threadExtra(message.message_thread_id)
    );
    return true;
  }

  session.filters.areaRange = parsed;
  session.step = 'price';
  await editMessageText(chatId, session.menuMessageId, priceStepText(session.filters), { reply_markup: { inline_keyboard: priceKeyboard(session.filters) } });
  await saveSession(chatId, userId, session);
  return true;
}

async function handlePriceTextReply(message) {
  const chatId = message.chat.id;
  const userId = message.from.id;
  const session = await getSession(chatId, userId);
  if (!session) return false;

  // Раньше это работало ТОЛЬКО сразу после шага "Диапазон цены?"
  // (session.step === 'price') — если человек уже увидел результаты
  // и решил просто прислать новый диапазон ответом на них (не
  // перезапуская весь /find с нуля), ничего не происходило (жалоба
  // Владика 24.08.2026: "100000$-100000$" в реплае к результатам
  // тихо игнорировался). Теперь это работает и после результатов —
  // но ТОЛЬКО если текст реально похож на диапазон цены: на шаге
  // 'price' мы явно его ждём (и переспрашиваем, если не поняли), а
  // на шаге 'results' — если текст не распознан как цена, просто
  // молча выходим, чтобы не превращать любой случайный реплай на
  // карточку в "🤔 Не понял диапазон".
  const atPriceStep = session.step === 'price';
  const atResultsStep = session.step === 'results';
  if (!atPriceStep && !atResultsStep) return false;

  const parsed = parsePriceRange(message.text);
  if (!parsed) {
    if (!atPriceStep) return false;
    await sendMessage(
      chatId,
      '🤔 Не понял цену. Напишите, например: <code>300-500$</code>, <code>до 800$</code> или <code>300-800 млн</code> (сумы). Или вернитесь к кнопкам с вариантами — сообщение с шагом цены выше.',
      threadExtra(message.message_thread_id)
    );
    return true;
  }

  if (/(?:аренд|снять|сда[её]тся)/i.test(message.text)) session.filters.dealType = 'rent';
  else if (/(?:покуп|купить|продаж)/i.test(message.text)) session.filters.dealType = 'sale';
  session.filters.priceRange = parsed;
  session.currencyHint = !hasExplicitCurrency(message.text)
    ? (parsed.currency === 'USD'
        ? 'ℹ️ Валюту не указали — считаю в $ (для сумов допишите «млн»).'
        : 'ℹ️ Валюту не указали — считаю в сумах (для долларов допишите «$»).')
    : null;
  const results = await runSearch(session.filters);
  session.step = 'results';
  session.results = results;
  session.offset = 0;
  await renderResultsPage(chatId, session.menuMessageId, session);
  await saveSession(chatId, userId, session);
  return true;
}

// ---------- /search (ИИ-поиск свободным текстом) ----------
//
// Независим от мастера /find (тот сейчас выключен, см.
// FIND_WIZARD_ENABLED ниже) — не требует пошагового выбора кнопками,
// сразу разбирает всю фразу через ту же логику, что и на сайте (см.
// api/ai-search.js и общий модуль api/_aiSearch.js), и показывает
// результат тем же renderResultsPage/resultsKeyboard, что уже
// использует runSearch — то есть кнопки "ещё"/пагинация работают
// одинаково, откуда бы ни пришёл список результатов.

// Та же эвристика валюты по умолчанию, что и в _priceParser.js
// (detectCurrency, не экспортирована оттуда) — используется, только
// если ИИ распознал сумму, но НЕ распознал валюту явно (в тексте не
// было ни "$"/"баксов", ни "сум"): небольшие числа обычно означают
// доллары, крупные — сумы. Если модель вообще не увидела валюту явно,
// разумный дефолт лучше, чем показать диапазон без единиц измерения.
function guessCurrency(sampleValue) {
  return sampleValue !== null && sampleValue !== undefined && sampleValue < 100000 ? 'USD' : 'UZS';
}

async function handleAiSearch(chatId, userId, queryText, threadId) {
  const thinkingRes = await sendMessage(chatId, '🔎 Ищу…', threadExtra(threadId));
  const thinkingMessageId = thinkingRes?.result?.message_id;

  const parsed = await parseSearchQuery(queryText);

  if (!parsed.ok) {
    // unparseable — единственный случай, где дело реально может быть
    // в формулировке запроса. Всё остальное (rate_limited/bad_response/
    // timeout_or_network) — проблема на стороне сервиса, а не текста
    // пользователя; "переформулируйте" в этих случаях враньё — человек
    // будет пробовать другие слова, получать ту же ошибку и решит, что
    // сломан поиск вообще, а не то, что ИИ-сервис временно перегружен
    // (см. RETRYABLE_STATUSES в _aiSearch.js — retry там уже встроен,
    // если сообщение всё равно долетело сюда — значит и повтор не спас).
    const text =
      parsed.reason === 'unavailable'
        ? '⚠️ ИИ-поиск не настроен (нет ANTHROPIC_API_KEY на сервере).'
        : parsed.reason === 'unparseable'
          ? '🤔 Не получилось распознать запрос — попробуйте переформулировать.'
          : parsed.reason === 'fallback_exhausted'
            ? '⚠️ ИИ-поиск не смог ответить ни через одного провайдера — попробуйте позже.'
          : '⏳ ИИ-поиск сейчас перегружен или недоступен — попробуйте через минуту.';
    if (thinkingMessageId) await editMessageText(chatId, thinkingMessageId, text);
    else await sendMessage(chatId, text, threadExtra(threadId));
    return;
  }

  const f = parsed.filters;

  // Тот же формат filters, что понимает уже существующий runSearch
  // (см. выше) — используемый и мастером /find, когда он включён.
  let priceRange = null;
  if (f.priceMin != null || f.priceMax != null) {
    priceRange = {
      min: f.priceMin,
      max: f.priceMax,
      currency: f.currency || guessCurrency(f.priceMax ?? f.priceMin),
    };
  }

  const filters = {
    dealType: f.deal || null,
    propertyType: f.type || 'any',
    districts: f.district || [],
    rooms: f.rooms || [], // теперь массив, как и district — можно сразу "2-3 комнаты" (см. _aiSearch.js)
    areaRange: f.areaMin != null || f.areaMax != null ? { min: f.areaMin, max: f.areaMax } : null,
    priceRange,
    queryText: f.q || null,
  };

  const results = await runSearch(filters);


  const state = { filters, results, offset: 0 };

  if (thinkingMessageId) {
    await renderResultsPage(chatId, thinkingMessageId, state);
    await saveSession(chatId, userId, { step: 'results', menuMessageId: thinkingMessageId, ...state });
  }
}

// Мастер поиска /find — кнопочный пошаговый фильтр (тип сделки →
// тип недвижимости → район → комнаты → цена), НЕЗАВИСИМЫЙ от /search
// (тот — свободный текст через ИИ). Был выключен 07.08.2026, когда
// объявления стали сами разлетаться по тематическим супергруппам
// (notifyToTopicGroup в scraper/src/telegram.js) — тогда казалось,
// что отдельный поиск через бота не нужен. По просьбе пользователя
// (20.08.2026) включаем обратно как отдельную команду — /search
// удобен, когда точно знаешь, что хочешь написать текстом, а /find —
// когда хочется просто потыкать кнопки без необходимости
// формулировать запрос. Команды не конфликтуют — у каждой своя ветка
// в handleMessage ниже, сессии (bot_sessions) общие, но handleAiSearch
// не трогает bot_sessions.step у мастера и наоборот.
const FIND_WIZARD_ENABLED = true;

// Кому адресована команда: "/help@tashkent_apartments_bot" → "tashkent_apartments_bot".
// Без @имени (null) команда считается адресованной всем ботам в чате.
function commandTarget(message) {
  const entity = (message.entities || []).find((e) => e.type === 'bot_command' && e.offset === 0);
  if (!entity) return null;
  const target = message.text.slice(0, entity.length).split('@')[1];
  return target ? target.toLowerCase() : null;
}

// Собственный @username бота: из TELEGRAM_BOT_USERNAME или один раз через getMe (кэш
// на время жизни функции). Если определить не удалось — null, и бот отвечает как раньше.
let ownUsernameCache = (process.env.TELEGRAM_BOT_USERNAME || '').replace(/^@/, '').trim().toLowerCase();
async function getOwnUsername() {
  if (ownUsernameCache) return ownUsernameCache;
  try {
    const res = await fetch(`https://api.telegram.org/bot${(process.env.TELEGRAM_BOT_TOKEN || '').trim()}/getMe`);
    const json = await res.json();
    ownUsernameCache = (json?.result?.username || '').toLowerCase();
  } catch (err) {
    console.warn('getMe не удался:', err.message);
  }
  return ownUsernameCache;
}

function commandName(message) {
  const entity = (message.entities || []).find((e) => e.type === 'bot_command' && e.offset === 0);
  if (!entity) return null;
  return message.text.slice(0, entity.length).split('@')[0]; // срезаем @имя_бота, если есть
}

// Текст ПОСЛЕ команды — режем по entity.length (полная длина команды,
// включая "@ИмяБота", если Telegram его дописал), а НЕ по длине cmd из
// commandName() выше (та уже укорочена split('@')[0] и будет короче,
// если бота вызвали как "/search@ИмяБота текст" — тогда обрезка по
// cmd.length оставила бы в начале результата хвост "@ИмяБота").
function commandArgs(message) {
  const entity = (message.entities || []).find((e) => e.type === 'bot_command' && e.offset === 0);
  if (!entity) return '';
  return message.text.slice(entity.length).trim();
}

async function handleClean(chatId, threadId) {
  await sendMessage(chatId, '🧹 Чищу агентские посты...', threadExtra(threadId));
  try {
    const result = await cleanAgentMessagesBatch(25);
    let text = `Готово: удалено ${result.deleted}`;
    if (result.failed) text += `, не удалось ${result.failed}`;
    text += '.';
    if (result.hasMore) text += '\n\nЕщё остались — наберите /clean ещё раз.';
    if (result.processed === 0) text = 'Чистить нечего — новых агентских постов не найдено.';
    await sendMessage(chatId, text, threadExtra(threadId));
  } catch (err) {
    console.error('Ошибка команды /clean:', err);
    await sendMessage(chatId, `⚠️ Не получилось: ${err.message}`, threadExtra(threadId));
  }
}

// ---------- /help, /menu, /today + подсказки помощника ----------

const LIST_FIELDS = 'id,title,price,district,rooms,area,url,label_kind,created_at,deal_type';

function ownersFirst(list) {
  const rank = { owner: 0, unchecked: 1, uncertain: 2, agent: 3 };
  return [...list].sort((a, b) => {
    const rd = (rank[a.label_kind] ?? 1) - (rank[b.label_kind] ?? 1);
    return rd !== 0 ? rd : new Date(b.created_at) - new Date(a.created_at);
  });
}

async function sendList(chatId, threadId, header, items, lineExtra) {
  let text = header;
  for (const l of items) {
    const extra = lineExtra ? lineExtra(l) : '';
    const piece = '\n\n' + listingLine(l) + (extra ? '\n' + extra : '');
    if ((text + piece).length > 3900) break;
    text += piece;
  }
  await sendMessage(chatId, text, {
    reply_markup: { inline_keyboard: [[{ text: '🧭 Меню', callback_data: 'mn:menu' }]] },
    ...threadExtra(threadId),
  });
}

async function handleToday(chatId, threadId) {
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { data, error } = await supabase
    .from('listings')
    .select(LIST_FIELDS)
    .gte('created_at', since)
    .neq('label_kind', 'agent')
    .or('is_duplicate.is.null,is_duplicate.eq.false')
    .order('created_at', { ascending: false })
    .limit(300);
  if (error) throw new Error(error.message);
  if (!data?.length) {
    await sendMessage(chatId, '🆕 За последние сутки новых объявлений не было.', threadExtra(threadId));
    return;
  }
  const rent = data.filter((l) => l.deal_type === 'rent').length;
  const sale = data.filter((l) => l.deal_type === 'sale').length;
  const header = `🆕 <b>За сутки: ${data.length}</b> (аренда ${rent} · продажа ${sale})\n<i>Сверху собственники. Нужно уже — /find или /search.</i>`;
  await sendList(chatId, threadId, header, ownersFirst(data).slice(0, 8));
}

async function sendHelp(chatId, threadId) {
  await sendMessage(chatId, HELP_TEXT, { reply_markup: { inline_keyboard: menuKeyboard() }, ...threadExtra(threadId) });
}

async function handleMenuCallback(cb, action) {
  const chatId = cb.message.chat.id;
  const threadId = cb.message.message_thread_id;
  await answerCallbackQuery(cb.id);
  if (action === 'find') await startWizard(chatId, cb.from.id, null, threadId);
  else if (action === 'ai')
    await sendMessage(
      chatId,
      '💬 Напишите после <code>/ai</code>, что ищете, и уточняйте ответами на сообщения ИИ:\n<code>/ai 2-комнатная в Чиланзаре до 600$, от собственника</code>',
      threadExtra(threadId)
    );
  else if (action === 'today') await handleToday(chatId, threadId);
  else if (action === 'menu')
    await sendMessage(chatId, '🧭 Что делаем?', { reply_markup: { inline_keyboard: menuKeyboard() }, ...threadExtra(threadId) });
  else await sendHelp(chatId, threadId);
}

// Кнопки подсказок: hs: искать, hn: заметка, hf: пометить агентом, hx: закрыть.
// Нажать может только тот, кому адресована подсказка — иначе чужой клик
// сохранил бы заметку/пометку от чужого имени.
async function handleHintCallback(cb, data) {
  const chatId = cb.message.chat.id;
  const messageId = cb.message.message_id;
  const [action, rawId] = [data.slice(0, 2), data.slice(3)];
  const hint = await getHint(Number(rawId));
  if (!hint) {
    await answerCallbackQuery(cb.id, 'Подсказка устарела');
    await deleteMessage(chatId, messageId);
    return;
  }
  if (String(hint.user_id) !== String(cb.from.id)) {
    await answerCallbackQuery(cb.id, 'Эта подсказка для другого участника');
    return;
  }
  const threadId = cb.message.message_thread_id;
  if (action === 'hx') {
    await answerCallbackQuery(cb.id);
    await deleteMessage(chatId, messageId);
    return;
  }
  if (action === 'hs') {
    await answerCallbackQuery(cb.id, '🔎 Ищу…');
    await deleteMessage(chatId, messageId);
    await handleAiSearch(chatId, cb.from.id, hint.payload.query, threadId);
    return;
  }
  if (action === 'hn') {
    await supabase.from('listings').update({ notes: String(hint.payload.text || '').slice(0, 500) }).eq('id', hint.payload.listingId);
    await refreshListingMessage(chatId, hint.payload.cardMessageId, hint.payload.listingId);
    await answerCallbackQuery(cb.id, '📝 Заметка сохранена');
    await deleteMessage(chatId, messageId);
    return;
  }
  if (action === 'hf') {
    await deleteMessage(chatId, messageId);
    await toggleFlaggedAgent(chatId, hint.payload.cardMessageId, hint.payload.listingId, displayName(cb.from), cb.id);
  }
}

// «Нажимает» кнопку мастера от имени человека, который вместо кнопки написал
// текст (например «Чиланзар»). Используется _chatHelper.js.
function pressButton(message, session, data) {
  return handleCallback({
    callback_query: {
      id: 'synthetic',
      synthetic: true,
      data,
      from: message.from,
      message: { chat: message.chat, message_id: session.menuMessageId, message_thread_id: message.message_thread_id },
    },
  });
}

async function handleMessage(message) {
  // Команда адресована ДРУГОМУ боту ("/help@ChatAutopostttBot") — молчим целиком,
  // даже базу не трогаем: пусть отвечает тот бот, которому она адресована.
  const addressedTo = commandTarget(message);
  if (addressedTo) {
    const own = await getOwnUsername();
    if (own && addressedTo !== own) return;
  }
  if (await tryHandleNoteReply(message)) return;

  // message_thread_id есть только в супергруппах с включёнными темами
  // (forum topics), и только когда сообщение отправлено внутри
  // конкретной темы — прокидываем его дальше, чтобы ответ бота ушёл
  // туда же, а не в General (см. threadExtra выше по файлу).
  const threadId = message.message_thread_id;

  const cmd = commandName(message);
  if (cmd === '/clean') {
    await handleClean(message.chat.id, threadId);
    return;
  }
  // ИИ-чат по базе: /ai текст — начать, ответ (Reply) на сообщение ИИ — продолжить
  if (cmd === '/ai' || cmd === '/чат' || cmd === '/помощник') {
    const queryText = commandArgs(message);
    if (!queryText) {
      await sendMessage(
        message.chat.id,
        '💬 Общайтесь с ИИ по нашей базе, например:\n<code>/ai 3-комнатная на покупку в Юнусабаде до 100000$ с хорошим ремонтом</code>\n\nПотом уточняйте, отвечая (Reply) на его сообщение: «а подороже, ремонт получше», «только от собственника».',
        threadExtra(threadId)
      );
      return;
    }
    await handleTgAiChat(message, queryText, null, {
      canFlagAgent: (msg) => ALLOWED_CHAT_IDS.has(Number(msg?.chat?.id)),
    });
    return;
  }
  if (message.text && !cmd) {
    const aiState = await loadContinuation(message);
    if (aiState) {
      await handleTgAiChat(message, message.text, aiState, {
        canFlagAgent: (msg) => ALLOWED_CHAT_IDS.has(Number(msg?.chat?.id)),
      });
      return;
    }
  }
  if (cmd === '/search' || cmd === '/найти') {
    const queryText = commandArgs(message);
    if (!queryText) {
      await sendMessage(
        message.chat.id,
        'Напишите после команды, что ищете, например:\n<code>/search 3-комнатная в Юнусабаде до 80000$, только от собственника</code>',
        threadExtra(threadId)
      );
      return;
    }
    await handleAiSearch(message.chat.id, message.from.id, queryText, threadId);
    return;
  }
  if (cmd === '/help' || cmd === '/помощь') {
    await sendHelp(message.chat.id, threadId);
    return;
  }
  if (cmd === '/menu' || cmd === '/меню') {
    await sendMessage(message.chat.id, '🧭 Что делаем?', { reply_markup: { inline_keyboard: menuKeyboard() }, ...threadExtra(threadId) });
    return;
  }
  if (cmd === '/today') {
    await handleToday(message.chat.id, threadId);
    return;
  }
  if (cmd === '/start') {
    await sendHelp(message.chat.id, threadId);
    return;
  }
  if (cmd === '/find' || cmd === '/filter' || cmd === '/фильтр') {
    if (!FIND_WIZARD_ENABLED) {
      await sendMessage(
        message.chat.id,
        'Поиск через кнопки сейчас выключен — объявления сами приходят в свою тему группы по типу и району.\n\n' +
          'Но можно спросить своими словами: <code>/search 3-комнатная в Юнусабаде до 80000$</code>',
        threadExtra(threadId)
      );
      return;
    }
    await startWizard(message.chat.id, message.from.id, null, threadId);
    return;
  }
  if (message.text && !cmd) {
    if (await handleAreaTextReply(message)) return;
    if (await handlePriceTextReply(message)) return;
  }

  // Помощник по чату: читает обычные сообщения и подсказывает, если человек
  // застрял (см. _chatHelper.js). Любая ошибка тут не должна ломать основной
  // поток и не должна показывать пользователю «что-то пошло не так».
  try {
    const session = FIND_WIZARD_ENABLED && message.text ? await getSession(message.chat.id, message.from.id) : null;
    await runChatHelper(message, {
      cmd,
      session,
      deps: { sendMessage, threadExtra, runAiSearch: handleAiSearch, pressButton },
    });
  } catch (err) {
    console.error('Ошибка помощника по чату:', err);
  }
}

// ---------- entrypoint ----------

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'method not allowed' });
    return;
  }

  // Вебхук всегда должен требовать TELEGRAM_WEBHOOK_SECRET — если переменная не задана,
  // отказываем всем запросам вместо того, чтобы молча принимать неподписанные апдейты.
  const got = req.headers['x-telegram-bot-api-secret-token'];
  if (!WEBHOOK_SECRET || got !== WEBHOOK_SECRET) {
    res.status(401).json({ error: 'bad secret token' });
    return;
  }

  const requestStarted = Date.now();
  const update = req.body;
  // Чат берём из сообщения или из сообщения, под которым нажали кнопку.
  const updateChatId = update?.message?.chat?.id ?? update?.callback_query?.message?.chat?.id;
  if (!ALLOWED_CHAT_IDS.has(Number(updateChatId))) {
    console.warn('[private] апдейт из неразрешённого чата проигнорирован:', updateChatId);
    res.status(200).json({ ok: true, ignored: true });
    return;
  }
  if (update?.update_id != null) {
    const { data: claimed, error } = await supabase.rpc('claim_telegram_update', { p_update_id: update.update_id });
    if (error) {
      console.error(JSON.stringify({ event: 'supabase_error', operation: 'claimTelegramUpdate', message: error.message }));
      res.status(503).json({ error: 'update deduplication unavailable' });
      return;
    }
    if (!claimed) {
      console.log(JSON.stringify({ event: 'telegram_update_duplicate', update_id: update.update_id }));
      res.status(200).json({ ok: true, duplicate: true });
      return;
    }
  }

  try {
    if (update?.callback_query) {
      await handleCallback(update);
    } else if (update?.message) {
      await handleMessage(update.message);
    }
  } catch (err) {
    console.error('Ошибка обработки Telegram-апдейта:', err);
    // Раньше ошибка тут просто уходила в серверный лог, а пользователь
    // не получал вообще никакой реакции — снаружи выглядело как "бот
    // завис" (жалоба 20.08.2026: после ввода диапазона цены в /find
    // тишина). Теперь дополнительно пытаемся сообщить об этом в чат.
    // best-effort и в своём try/catch: если сама отправка тоже упадёт
    // (например Telegram недоступен), не роняем обработку апдейта
    // второй раз — Telegram всё равно должен получить 200 OK ниже.
    const chatId = update?.message?.chat?.id ?? update?.callback_query?.message?.chat?.id;
    const threadId = update?.message?.message_thread_id ?? update?.callback_query?.message?.message_thread_id;
    if (chatId) {
      try {
        await sendMessage(
          chatId,
          '⚠️ Что-то пошло не так при обработке запроса. Попробуйте ещё раз или начните заново: /find',
          threadExtra(threadId)
        );
      } catch (sendErr) {
        console.error('Не удалось отправить сообщение об ошибке:', sendErr);
      }
    }
  }

  // Do not acknowledge before processing: Vercel may freeze work after the
  // response, which would lose updates. Log completion without user identifiers.
  console.log(JSON.stringify({ event: 'telegram_update_complete', duration_ms: Date.now() - requestStarted }));
  res.status(200).json({ ok: true });
}
