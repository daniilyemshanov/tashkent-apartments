import { createClient } from '@supabase/supabase-js';
import WebSocket from 'ws';

// Supabase-клиент по умолчанию создаёт Realtime-подключение (даже если
// оно нам не нужно — мы им не пользуемся), а для этого ему нужен
// глобальный WebSocket. В Node.js < 22 его нет, поэтому передаём
// реализацию из пакета ws явно — так не зависим от того, какую версию
// Node.js фактически использует раннер GitHub Actions.
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY, // service_role ключ — обходит RLS, только для бэкенда, никогда не светить на фронтенде
  {
    realtime: { transport: WebSocket },
  }
);

/**
 * Один запрос на всю пачку id вместо отдельного запроса на каждое
 * объявление: достаёт только те 5 полей, которые нужны, чтобы решить
 * "это объявление уже известно и не менялось — пропускаем".
 * @returns {Promise<Map<string, object>|null>} null при ошибке базы —
 *   тогда вызывающий код откатывается на getListingById по одному.
 */
export async function getListingsLiteByIds(ids) {
  const unique = [...new Set((ids || []).filter(Boolean))];
  const map = new Map();
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    const { data, error } = await supabase
      .from('listings')
      .select('id, price_value, price_currency, owner_score, price_history_count, notified, created_at')
      .in('id', chunk);
    if (error) {
      console.error('Supabase (getListingsLiteByIds) ошибка:', error.message);
      return null;
    }
    for (const row of data || []) map.set(row.id, row);
  }
  return map;
}

/**
 * Достаёт уже сохранённое объявление целиком для сравнения с новым
 * скрапом. Нужен для "повторно увидели тот же id / ту же сущность" —
 * чтобы не парсить и не отправлять повторно без нужды.
 */
export async function getListingById(id) {
  const { data, error } = await supabase
    .from('listings')
    .select(
      'id, url, title, price, price_value, price_currency, price_per_sqm, district, rooms, area, phone, phone_normalized, seller_name, seller_type, confidence, label_kind, label_text, seller_listings_count, market_segment, owner_score, is_duplicate, duplicate_of_id, duplicate_reason, entity_key, price_history, price_history_count, price_drop_count, price_change_count, last_price_change_pct, last_price_change_at, first_seen_price_value, last_seen_price_value, published_at, notified, telegram_chat_id, telegram_message_id, created_at'
    )
    .eq('id', id)
    .maybeSingle();
  if (error) {
    console.error('Supabase (getListingById) ошибка:', error.message);
    return null;
  }
  return data || null;
}

/**
 * Ищет последнюю запись с тем же entity_key. Используется для
 * подавления дублей между разными id и для определения, считать ли
 * репост новым событием или просто повтором.
 */
export async function getLatestListingByEntityKey(entityKey, excludeId = null) {
  if (!entityKey) return null;
  let query = supabase
    .from('listings')
    .select(
      'id, url, title, price, price_value, price_currency, price_per_sqm, phone_normalized, district, rooms, area, entity_key, price_history, price_history_count, price_drop_count, price_change_count, last_price_change_pct, last_price_change_at, first_seen_price_value, last_seen_price_value, owner_score, notified, created_at'
    )
    .eq('entity_key', entityKey)
    .order('created_at', { ascending: false })
    .limit(1);
  if (excludeId) query = query.neq('id', excludeId);
  const { data, error } = await query.maybeSingle();
  if (error) {
    console.error('Supabase (getLatestListingByEntityKey) ошибка:', error.message);
    return null;
  }
  return data || null;
}

/**
 * @returns {Promise<boolean>} true, если запись реально сохранилась.
 * ВАЖНО: раньше эта функция ничего не возвращала, а ошибку просто
 * логировала — вызывающий код (run.js) не знал, что сохранение не
 * удалось, и всё равно слал уведомление в Telegram и пытался
 * отметить notified=true. Если строки в базе на самом деле не было,
 * markNotified молча обновлял 0 строк (без ошибки), и на следующем
 * прогоне isKnown() снова возвращал false — объявление уходило в
 * Telegram ПОВТОРНО. Теперь вызывающий код обязан проверять результат
 * и не слать уведомление, если сохранение не удалось.
 */
export async function saveListing(listing, previousListing = null) {
  const preserved = previousListing
    ? {
        contacted: previousListing.contacted ?? false,
        contacted_by: previousListing.contacted_by ?? null,
        contacted_at: previousListing.contacted_at ?? null,
        assigned_to: previousListing.assigned_to ?? null,
        assigned_at: previousListing.assigned_at ?? null,
        notes: previousListing.notes ?? null,
        flagged_agent: previousListing.flagged_agent ?? false,
        flagged_by: previousListing.flagged_by ?? null,
        flagged_at: previousListing.flagged_at ?? null,
        telegram_chat_id: previousListing.telegram_chat_id ?? null,
        telegram_message_id: previousListing.telegram_message_id ?? null,
        ...(previousListing.telegram_extra_message_ids ? { telegram_extra_message_ids: previousListing.telegram_extra_message_ids } : {}),
        telegram_deleted: previousListing.telegram_deleted ?? false,
        notified: previousListing.notified ?? false,
      }
    : { contacted: false };
  // Служебные/runtime-поля (для альбома, карты и классификации в прогоне)
  // не пишем в таблицу listings, чтобы upsert не падал из-за лишних ключей.
  const {
    image_urls: _imageUrls,
    params_text: _paramsText,
    geo_coords: _geoCoords,
    seller_is_organization: _sellerIsOrg,
    seller_is_owner: _sellerIsOwner,
    realting_owner_confirmed: _realtingOwnerConfirmed,
    phone_from_api: _phoneFromApi,
    phone_from_details: _phoneFromDetails,
    raw_district: _rawDistrict,
    ...listingForDb
  } = listing;
  const payload = { ...listingForDb, ...preserved };
  const { error } = await supabase.from('listings').upsert(payload, { onConflict: 'id' });
  if (error) {
    console.error('Supabase (saveListing) ошибка:', error.message);
    return false;
  }
  return true;
}

/**
 * @param {string} id
 * @param {{chatId?: string|number, messageId?: number}} [sentTo] — если
 *   сообщение реально ушло в Telegram, сохраняем chat_id+message_id —
 *   это позволяет позже программно удалить конкретное сообщение
 *   (bot.deleteMessage), если объявление переклассифицируют в агента.
 *   Без этого удалять приходилось только вручную, вслепую ища по всем
 *   супергруппам (см. scraper/src/recheck-owners.js — там ссылки на
 *   темы для случаев, когда message_id ещё не был сохранён).
 */
export async function markNotified(id, sentTo) {
  const update = { notified: true };
  if (sentTo?.chatId) update.telegram_chat_id = String(sentTo.chatId);
  if (sentTo?.messageId) update.telegram_message_id = sentTo.messageId;
  const { error } = await supabase.from('listings').update(update).eq('id', id);
  if (error) {
    console.error('Supabase (markNotified) ошибка:', error.message);
  }
  // id сообщений альбома — отдельным запросом: если миграция
  // 19_album_message_ids.sql ещё не выполнена, это не должно ломать
  // основную отметку notified выше.
  if (sentTo?.extraMessageIds?.length) {
    const { error: extraError } = await supabase
      .from('listings')
      .update({ telegram_extra_message_ids: sentTo.extraMessageIds })
      .eq('id', id);
    if (extraError) {
      console.warn('Supabase (markNotified, extra ids) — выполнена ли миграция 19_album_message_ids.sql?', extraError.message);
    }
  }
}

/**
 * id остальных сообщений поста (фото альбома) по chat_id/message_id
 * сообщения с кнопками. Пусто, если колонки/записи нет.
 */
export async function getExtraMessageIds(chatId, messageId) {
  const { data, error } = await supabase
    .from('listings')
    .select('telegram_extra_message_ids')
    .eq('telegram_chat_id', String(chatId))
    .eq('telegram_message_id', messageId)
    .maybeSingle();
  if (error || !Array.isArray(data?.telegram_extra_message_ids)) return [];
  return data.telegram_extra_message_ids;
}

/**
 * Достаёт сохранённые chat_id/message_id для объявления — нужно перед
 * попыткой удалить его сообщение из Telegram (см. delete-agent-messages.js).
 */
export async function getTelegramMessageInfo(id) {
  const { data, error } = await supabase
    .from('listings')
    .select('telegram_chat_id, telegram_message_id, telegram_deleted')
    .eq('id', id)
    .maybeSingle();
  if (error) {
    console.error('Supabase (getTelegramMessageInfo) ошибка:', error.message);
    return null;
  }
  return data;
}

export async function markTelegramDeleted(id) {
  const { error } = await supabase.from('listings').update({ telegram_deleted: true }).eq('id', id);
  if (error) {
    console.error('Supabase (markTelegramDeleted) ошибка:', error.message);
  }
}

/**
 * Считает, сколько ДРУГИХ объявлений в базе уже имеют этот же
 * (нормализованный) номер телефона — сильный сигнал агента: частник
 * крайне редко выставляет несколько РАЗНЫХ объявлений под одним и тем
 * же номером, а агентство/риелтор — постоянно (один контакт на много
 * объектов). Не зависит от вёрстки сайтов вообще — работает, даже
 * если завтра OLX/Uybor/Realting поменяют HTML.
 * @param {string|null} phoneNormalized — уже нормализованный номер (см. phone.js), не сырой
 * @param {string} excludeId — id текущего объявления, чтобы не считать само себя
 * @returns {Promise<number>} 0, если номера нет или произошла ошибка (при сбое не блокируем — лучше пропустить проверку, чем ошибочно посчитать всех агентами)
 */
export async function countListingsByPhone(phoneNormalized, excludeId) {
  if (!phoneNormalized) return 0;
  const { count, error } = await supabase
    .from('listings')
    .select('id', { count: 'exact', head: true })
    .eq('phone_normalized', phoneNormalized)
    .neq('id', excludeId);
  if (error) {
    console.error('Supabase (countListingsByPhone) ошибка:', error.message);
    return 0;
  }
  return count || 0;
}

/**
 * Подсчитывает, сколько ДРУГИХ объявлений в базе опубликованы тем же
 * seller_name (доп. кросс-проверка, когда телефон скрыт или профиль
 * продавца не удалось открыть).
 */
export async function countListingsBySellerName(sellerName, excludeId = null) {
  const name = String(sellerName || '').trim();
  if (!name || name.length < 3 || /^[\d+\s\-()]+$/.test(name)) return 0;
  try {
    let query = supabase
      .from('listings')
      .select('id', { count: 'exact', head: true })
      .eq('seller_name', name);
    if (excludeId) query = query.neq('id', excludeId);
    const { count, error } = await query;
    if (error) {
      console.warn('Supabase (countListingsBySellerName) ошибка:', error.message);
      return 0;
    }
    return count || 0;
  } catch (err) {
    console.warn('Supabase (countListingsBySellerName) исключение:', err.message);
    return 0;
  }
}

// Темы по районам почти не меняются (максимум ~6 групп × 13 районов = ~80
// строк), поэтому читаем всю таблицу ОДИН раз за процесс и дальше берём из
// памяти, вместо отдельного запроса на каждое объявление.
let topicCache = null; // Map<"group|district", threadId>

async function loadTopicCache() {
  const { data, error } = await supabase
    .from('forum_topics')
    .select('group_key, district, message_thread_id');
  if (error) throw new Error(error.message);
  topicCache = new Map((data || []).map((r) => [`${r.group_key}|${r.district}`, r.message_thread_id]));
  return topicCache;
}

/**
 * Возвращает message_thread_id темы для пары (groupKey, district),
 * или null, если такой темы ещё нет ИЛИ база недоступна (тогда сообщение
 * уйдёт в общую тему группы). Для скриптов, которым важно отличать
 * "темы нет" от "база упала" — см. getTopicIdStrict.
 */
export async function getTopicId(groupKey, district) {
  if (!district) return null;
  try {
    const cache = topicCache || (await loadTopicCache());
    return cache.get(`${groupKey}|${district}`) ?? null;
  } catch (err) {
    console.error('Supabase (getTopicId) ошибка:', err.message);
    return null;
  }
}

/**
 * То же, что getTopicId, но при ошибке базы БРОСАЕТ исключение, а не
 * возвращает null. Нужно setup-topics.js: иначе при недоступной базе
 * скрипт считал, что темы нет, и создавал в Telegram дубли.
 * Всегда читает из базы заново (кэш не используется).
 */
export async function getTopicIdStrict(groupKey, district) {
  const cache = await loadTopicCache();
  return cache.get(`${groupKey}|${district}`) ?? null;
}

/**
 * Сохраняет ID темы после того, как она создана в Telegram
 * (см. scraper/src/setup-topics.js).
 */
export async function saveTopicId(groupKey, district, messageThreadId) {
  const { error } = await supabase
    .from('forum_topics')
    .upsert({ group_key: groupKey, district, message_thread_id: messageThreadId }, { onConflict: 'group_key,district' });
  if (error) {
    console.error('Supabase (saveTopicId) ошибка:', error.message);
    return false;
  }
  if (topicCache) topicCache.set(`${groupKey}|${district}`, messageThreadId);
  return true;
}

/**
 * Checks whether an alert with the given key is outside its cooldown window,
 * and records the send timestamp if allowed. Falls back to `true` if the
 * `alert_cooldowns` table does not exist yet.
 */
export async function checkAndRecordAlertCooldown(key, cooldownMs, message = '') {
  if (!key || !cooldownMs || cooldownMs <= 0) return true;
  try {
    const { data, error } = await supabase
      .from('alert_cooldowns')
      .select('last_sent_at')
      .eq('key', key)
      .maybeSingle();
    if (error) return true;
    if (data?.last_sent_at) {
      const elapsed = Date.now() - new Date(data.last_sent_at).getTime();
      if (Number.isFinite(elapsed) && elapsed < cooldownMs) {
        return false;
      }
    }
    await supabase
      .from('alert_cooldowns')
      .upsert({ key, last_sent_at: new Date().toISOString(), message: String(message).slice(0, 500) });
    return true;
  } catch (err) {
    console.warn('[alert_cooldowns] ошибка проверки:', err?.message || err);
    return true;
  }
}

let cachedApartmentMedians = null;

export function clearMediansCacheForTest() {
  cachedApartmentMedians = null;
}

export function computeMedian(values) {
  const nums = (values || []).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (nums.length === 0) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

/**
 * Кэшированный расчёт медианы $/м² за последние 30 дней для продажи квартир
 * в разрезе (district, rooms, market_segment), минимум 10 аналогов.
 * @returns {Promise<Map<string, { medianUsd: number, count: number }>>}
 */
export async function getApartmentSaleMedians(exchangeRateUsdUzs = Number(process.env.EXCHANGE_RATE_USD_UZS) || 12700) {
  if (cachedApartmentMedians) return cachedApartmentMedians;

  const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabase
    .from('listings')
    .select('district, rooms, market_segment, area, price_value, price_currency, price_per_sqm')
    .eq('deal_type', 'sale')
    .eq('property_type', 'apartment')
    .neq('is_duplicate', true)
    .neq('is_archived', true)
    .not('district', 'is', null)
    .not('rooms', 'is', null)
    .not('market_segment', 'is', null)
    .gte('area', 18)
    .lte('area', 250)
    .gte('created_at', cutoff)
    .limit(5000);

  const map = new Map();
  if (error) {
    console.warn('[db] getApartmentSaleMedians ошибка:', error.message);
    cachedApartmentMedians = map;
    return map;
  }

  const buckets = new Map();
  for (const r of data || []) {
    const area = Number(r.area);
    const val = Number(r.price_value);
    const cur = String(r.price_currency || '').toUpperCase();
    if (!area || !val || (cur !== 'USD' && cur !== 'UZS')) continue;
    const priceUsd = cur === 'UZS' ? val / exchangeRateUsdUzs : val;
    if (priceUsd < 15000 || priceUsd > 600000) continue;
    const rawSqm = Number(r.price_per_sqm) || val / area;
    const perSqmUsd = cur === 'UZS' ? rawSqm / exchangeRateUsdUzs : rawSqm;
    if (perSqmUsd < 500 || perSqmUsd > 4500) continue;

    const key = `${r.district}|${r.rooms}|${r.market_segment}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(perSqmUsd);
  }

  for (const [key, list] of buckets.entries()) {
    if (list.length >= 10) {
      const medianUsd = computeMedian(list);
      if (medianUsd) map.set(key, { medianUsd, count: list.length });
    }
  }

  cachedApartmentMedians = map;
  return map;
}

const GEO_CACHE_HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const GEO_CACHE_MISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export async function getGeoCache(queryKey) {
  if (!queryKey) return undefined;
  try {
    const { data, error } = await supabase
      .from('geo_cache')
      .select('district, lat, lng, label, precision, created_at')
      .eq('query_key', queryKey)
      .maybeSingle();
    if (error || !data) return undefined;
    const ageMs = Date.now() - new Date(data.created_at).getTime();
    const ttl = data.lat != null ? GEO_CACHE_HIT_TTL_MS : GEO_CACHE_MISS_TTL_MS;
    if (!Number.isFinite(ageMs) || ageMs > ttl) return undefined;
    if (data.lat == null || data.lng == null) return null;
    return {
      lat: Number(data.lat),
      lng: Number(data.lng),
      district: data.district || null,
      matchedLabel: data.label || queryKey,
    };
  } catch {
    return undefined;
  }
}

export async function saveGeoCache(queryKey, result) {
  if (!queryKey) return;
  try {
    await supabase.from('geo_cache').upsert({
      query_key: queryKey,
      district: result?.district || null,
      lat: result?.lat ?? null,
      lng: result?.lng ?? null,
      label: result?.matchedLabel || null,
      precision: result ? 'yandex' : null,
      created_at: new Date().toISOString(),
    });
  } catch {
    // non-critical cache write
  }
}
