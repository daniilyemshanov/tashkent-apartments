// Инструменты ИИ-чата по базе: search_listings и market_stats.
// Те же правила, что в listings.js (агентства и дубли скрыты). Результат сжат до минимума токенов
// и обогащён тем, что скрапер уже посчитал (цена за м², отклонение от рынка, снижения цены,
// новостройка/вторичка), чтобы ИИ мог оценивать объекты, а не просто пересказывать.

import { supabase } from './_supabase.js';
import { DISTRICTS } from '../src/districts.js';
import { getUsdRate } from './_fx.js';
import { parsePriceRange, hasExplicitCurrency } from './_priceParser.js';

const MAX_RESULTS = 20;
const SNIPPET_CHARS = 700;
const MIN_MARKET_SAMPLE = 8; // медиана по меньшей выборке — не основание для слов «дорого/дёшево» // кусок описания: по нему ИИ судит о ремонте, этаже, документах

const HIDDEN_AGENT_PATTERNS = [
  { re: /(?<!без\s)(?<!нет\s)комисси[яию]|50\s*%/iu, reason: 'упомянута комиссия / 50%' },
  { re: /услуг[иа]\s+(?:ри[еэ]лтор|маклер|агентств)/iu, reason: 'услуги риелтора/агентства' },
  { re: /есть\s+(?:и\s+)?другие\s+вариант/iu, reason: 'шаблон «есть другие варианты»' },
  { re: /подбер[её]м\s+под\s+(?:ваш\s+)?бюджет/iu, reason: 'шаблон «подберём под бюджет»' },
  { re: /база\s+квартир/iu, reason: 'упомянута база квартир' },
  { re: /makler\s+xizmati|rieltor\s+xizmati|agentlik\s+xizmati/i, reason: 'makler/rieltor xizmati' },
  { re: /(?<!komissiyasiz\s)komissiya|xizmat\s+haqi/i, reason: 'komissiya / xizmat haqi' },
  { re: /boshqa\s+variantlar\s+bor/i, reason: 'boshqa variantlar bor' },
];

const CSS_JUNK_RE = /\.css-|[{}]|max-width|max-height|px;|@media/i;
function cleanSellerName(name) {
  const s = clip(name, 60);
  if (!s || CSS_JUNK_RE.test(s)) return null;
  return s;
}

export function detectHiddenAgentSignal(row) {
  const hay = `${row?.title || ''} ${row?.raw_text || ''} ${row?.text || ''} ${row?.seller_name || ''}`;
  for (const { re, reason } of HIDDEN_AGENT_PATTERNS) {
    if (re.test(hay)) return { matched: true, reason };
  }
  return null;
}

export const SEARCH_TOOL = {
  name: 'search_listings',
  description:
    'Ищет объявления в базе. Бюджет можно задать в любой валюте: поиск сам находит и объявления в $, и в сумах (пересчёт по курсу ЦБ). ' +
    'Вызывай несколько раз при необходимости. Возвращает до 8 объявлений с ценой в $, ценой за м², оценкой относительно рынка, фрагментом описания и ссылкой.',
  input_schema: {
    type: 'object',
    properties: {
      district: { type: 'array', items: { type: 'string', enum: DISTRICTS }, description: 'Районы (только из списка)' },
      deal: { type: 'string', enum: ['sale', 'rent'] },
      type: { type: 'string', enum: ['apartment', 'house', 'commercial'] },
      rooms: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 5 }, description: '5 означает 5 и больше' },
      priceMin: { type: 'number' },
      priceMax: { type: 'number' },
      currency: { type: 'string', enum: ['USD', 'UZS'], description: 'В какой валюте заданы priceMin/priceMax (как сказал человек)' },
      areaMin: { type: 'number', description: 'Площадь от, м²' },
      areaMax: { type: 'number', description: 'Площадь до, м²' },
      segment: { type: 'string', enum: ['new_build', 'secondary'], description: 'Новостройка или вторичка (определено не у всех объявлений)' },
      ownerOnly: { type: 'boolean', description: 'Только от собственника' },
      text: { type: 'string', description: 'Слова в заголовке/описании: «евроремонт», «ЖК Мирабад». Фильтр жёсткий — по умолчанию не используй' },
      sort: { type: 'string', enum: ['new', 'price_asc', 'price_desc', 'best_deal'], description: 'best_deal — лучшая оценка выгодности (deal_score)' },
      excludeIds: { type: 'array', items: { type: 'string' }, description: 'id уже показанных объявлений — не повторять' },
    },
  },
};

export const MARKET_TOOL = {
  name: 'market_stats',
  description:
    'Медианная цена за м² в $ по районам из НАШЕЙ базы за ~45 дней и размер выборки. Для вопросов про районы и сравнение районов. ' +
    'Пустой ответ или sample < 8 означает, что данных нет и оценивать рынок нельзя. Для оценки конкретного объявления используй поле market из search_listings.',
  input_schema: {
    type: 'object',
    properties: {
      deal: { type: 'string', enum: ['sale', 'rent'] },
      type: { type: 'string', enum: ['apartment', 'house', 'commercial'] },
      district: { type: 'string', enum: DISTRICTS },
    },
  },
};

const clip = (s, n) => (s ? String(s).replace(/\s+/g, ' ').trim().slice(0, n) : null);
const round = (n, step = 1) => (Number.isFinite(n) ? Math.round(n / step) * step : null);
const strip = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== ''));

/** Ссылка на пост с этим объявлением в нашей группе (если он там есть и не удалён). */
export function telegramPostLink(r) {
  if (!r.telegram_chat_id || !r.telegram_message_id || r.telegram_deleted) return null;
  const internal = String(r.telegram_chat_id).replace(/^-100/, '');
  return /^\d+$/.test(internal) ? `https://t.me/c/${internal}/${r.telegram_message_id}` : null;
}

// При пустой выдаче даём модели реальные цифры по базе, чтобы она не гадала
async function baseCounts() {
  const count = async (build) => {
    let q = supabase.from('listings').select('id', { count: 'exact', head: true })
      .neq('is_archived', true)
      .neq('is_duplicate', true)
      .neq('label_kind', 'agent')
      .neq('flagged_agent', true);
    const { count: n, error } = await build(q);
    return error ? null : n;
  };
  const [sale, saleUsd, rent] = await Promise.all([
    count((q) => q.eq('deal_type', 'sale')),
    count((q) => q.eq('deal_type', 'sale').eq('price_currency', 'USD')),
    count((q) => q.eq('deal_type', 'rent')),
  ]);
  return { sale_total: sale, sale_in_usd: saleUsd, rent_total: rent };
}

/** Бюджет → фильтр сразу по двум валютам: объявления в $ и в сумах (по курсу ЦБ). */
function budgetFilter(a, rate) {
  const hasMin = Number.isFinite(a.priceMin);
  const hasMax = Number.isFinite(a.priceMax);
  if (!hasMin && !hasMax) return null;
  // валюта не указана — угадываем по величине (миллионы → сумы)
  const cur = a.currency || ((hasMax ? a.priceMax : a.priceMin) >= 1_000_000 ? 'UZS' : 'USD');
  if (!rate) return { simple: cur }; // курса нет — только объявления в той же валюте
  const toUsd = (v) => (cur === 'USD' ? v : v / rate);
  const part = (currency, k) => {
    const c = [`price_currency.eq.${currency}`];
    if (hasMin) c.push(`price_value.gte.${Math.round(toUsd(a.priceMin) * k)}`);
    if (hasMax) c.push(`price_value.lte.${Math.round(toUsd(a.priceMax) * k)}`);
    return `and(${c.join(',')})`;
  };
  return { or: `${part('USD', 1)},${part('UZS', rate)}` };
}


/**
 * Сравнение цены за м² с медианой НАШЕЙ базы (market_stats, ~45 дней) считает код, а не модель:
 * так ИИ не может «оценить рынок» там, где данных нет. Возвращает Map(id → {median_usd_m2, sample, vs_median_pct}).
 * vs_median_pct > 0 — дороже медианы, < 0 — дешевле. Если выборка меньше MIN_MARKET_SAMPLE, сравнения нет.
 */
async function marketComparison(rows, usdM2ById) {
  const deals = [...new Set(rows.map((r) => r.deal_type).filter(Boolean))];
  const types = [...new Set(rows.map((r) => r.property_type).filter(Boolean))];
  const out = new Map();
  if (!deals.length || !types.length) return out;
  const { data, error } = await supabase
    .from('market_stats')
    .select('group_key,median_price_per_sqm,sample_size')
    .in('deal_type', deals)
    .in('property_type', types)
    .limit(600);
  if (error || !data) return out;
  const stats = new Map(data.map((r) => [r.group_key, r]));
  for (const r of rows) {
    const usdM2 = usdM2ById.get(r.id);
    if (!usdM2) continue;
    const base = `${r.property_type}|${r.deal_type}|${r.district}`;
    // у объявления известен сегмент → сравниваем только с тем же сегментом; иначе с районом целиком
    const st = r.market_segment ? stats.get(`${base}|${r.market_segment}`) : stats.get(base);
    if (!st || !st.median_price_per_sqm || st.sample_size < MIN_MARKET_SAMPLE) continue;
    out.set(r.id, {
      median_usd_m2: round(Number(st.median_price_per_sqm), 10),
      sample: st.sample_size,
      vs_median_pct: Math.round((usdM2 / Number(st.median_price_per_sqm) - 1) * 100),
    });
  }
  return out;
}

export async function searchListings(a = {}, deps = {}) {
  const db = deps.supabase || supabase;
  const fx = deps.getUsdRate ? await deps.getUsdRate() : await getUsdRate();
  const rate = fx?.rate || null;

  let q = db
    .from('listings')
    .select(
      'id,title,price,price_value,price_currency,district,district_raw,rooms,area,label_kind,flagged_agent,is_archived,is_duplicate,url,raw_text,image_url,published_at,created_at,' +
        'deal_type,property_type,price_per_sqm,below_market,below_market_pct,deal_score,market_segment,urgency_phrase,price_drop_count,last_price_change_pct,' +
        'seller_name,phone,assigned_to,contacted,notes,telegram_chat_id,telegram_message_id,telegram_deleted'
    )
    .neq('is_archived', true)
    .neq('is_duplicate', true)
    .neq('label_kind', 'agent')
    .neq('flagged_agent', true);

  if (a.deal) q = q.eq('deal_type', a.deal);
  if (a.type) q = q.eq('property_type', a.type);
  if (Array.isArray(a.district) && a.district.length) {
    const d = a.district.filter((x) => DISTRICTS.includes(x));
    if (d.length) q = q.in('district', d);
  }
  if (Array.isArray(a.rooms) && a.rooms.length) {
    const nums = a.rooms.filter((r) => Number.isInteger(r) && r >= 1 && r <= 4);
    if (a.rooms.includes(5) && nums.length) q = q.or(`rooms.in.(${nums.join(',')}),rooms.gte.5`);
    else if (a.rooms.includes(5)) q = q.gte('rooms', 5);
    else if (nums.length) q = q.in('rooms', nums);
  }

  const budget = budgetFilter(a, rate);
  if (budget?.or) q = q.or(budget.or);
  else if (budget?.simple) {
    q = q.eq('price_currency', budget.simple);
    if (Number.isFinite(a.priceMin)) q = q.gte('price_value', a.priceMin);
    if (Number.isFinite(a.priceMax)) q = q.lte('price_value', a.priceMax);
  }

  if (Number.isFinite(a.areaMin)) q = q.gte('area', a.areaMin);
  if (Number.isFinite(a.areaMax)) q = q.lte('area', a.areaMax);
  if (a.segment === 'new_build' || a.segment === 'secondary') q = q.eq('market_segment', a.segment);
  if (a.ownerOnly) q = q.in('label_kind', ['owner', 'unchecked']);
  if (typeof a.text === 'string' && a.text.trim()) {
    const e = a.text.trim().slice(0, 60).replace(/[%_,()]/g, ' ');
    q = q.or(`title.ilike.%${e}%,raw_text.ilike.%${e}%`);
  }
  if (Array.isArray(a.excludeIds) && a.excludeIds.length) {
    // id в базе текстовые (olx_4vwhz): пропускаем только безопасные значения и берём в кавычки
    const ids = a.excludeIds.filter((x) => typeof x === 'string' && /^[\w.-]{1,64}$/.test(x));
    if (ids.length) q = q.not('id', 'in', `(${ids.map((x) => `"${x}"`).join(',')})`);
  }

  if (a.sort === 'price_asc') q = q.order('price_value', { ascending: true, nullsFirst: false });
  else if (a.sort === 'price_desc') q = q.order('price_value', { ascending: false, nullsFirst: false });
  else if (a.sort === 'best_deal') q = q.order('deal_score', { ascending: false, nullsFirst: false });
  else q = q.order('created_at', { ascending: false });

  const queryLimit = Math.min(20, Math.max(8, Number(a.limit) || MAX_RESULTS));
  const { data, error } = await q.limit(queryLimit);
  if (error) return { error: error.message, items: [] };

  const rateInfo = fx ? { usd_rate: fx.rate, rate_date: fx.date, rate_source: fx.source } : { usd_rate: null };
  if (!data?.length) return { count: 0, items: [], filteredAgents: [], ...rateInfo, base: await baseCounts() };

  const filteredAgents = [];
  const cleanRows = [];
  for (const r of data) {
    if (r.is_archived === true || r.is_duplicate === true || r.label_kind === 'agent' || r.flagged_agent === true) {
      continue;
    }
    const sig = detectHiddenAgentSignal(r);
    if (sig && (a.ownerOnly || a.filterHiddenAgents !== false)) {
      filteredAgents.push({ id: r.id, reason: sig.reason });
      continue;
    }
    cleanRows.push(r);
  }

  const toUsd = (v, cur) => (v == null ? null : cur === 'UZS' ? (rate ? v / rate : null) : v);
  const usdM2ById = new Map(cleanRows.map((r) => [r.id, toUsd(r.price_per_sqm, r.price_currency)]));
  const market = await marketComparison(cleanRows, usdM2ById);
  const items = cleanRows.map((r) => {
    const usd = toUsd(r.price_value, r.price_currency);
    const usdM2 = toUsd(r.price_per_sqm, r.price_currency);
    return strip({
      id: r.id,
      title: clip(r.title, 90),
      price: r.price_value ? `${r.price_value} ${r.price_currency || ''}`.trim() : clip(r.price, 30),
      usd: round(usd, usd > 20000 ? 100 : 1),
      usd_m2: r.deal_type === 'sale' ? round(usdM2, 10) : null,
      market: market.get(r.id) || null, // нет поля market = сравнить с рынком НЕЛЬЗЯ (мало данных в нашей базе)
      area: r.area,
      rooms: r.rooms,
      district: r.district,
      district_raw: clip(r.district_raw, 120),
      deal_type: r.deal_type,
      seller_name: cleanSellerName(r.seller_name),
      phone: r.phone || null,
      assigned_to: r.assigned_to || null,
      contacted: Boolean(r.contacted),
      seller: r.label_kind === 'owner' ? 'собственник' : r.label_kind === 'uncertain' ? 'неясно' : null,
      segment: r.market_segment === 'new_build' ? 'новостройка' : r.market_segment === 'secondary' ? 'вторичка' : null,
      below_market_pct: r.below_market && r.below_market_pct > 0 ? Math.round(r.below_market_pct) : null,
      deal_score: r.deal_score,
      price_drops: r.price_drop_count > 0 ? r.price_drop_count : null,
      last_price_change_pct: r.price_drop_count > 0 && r.last_price_change_pct != null ? Math.round(r.last_price_change_pct) : null,
      urgent: clip(r.urgency_phrase, 40),
      posted: (r.published_at || r.created_at || '').slice(0, 10) || null,
      url: r.url,
      // описание стирается у объявлений старше ~7 дней — тогда ремонт оценить нельзя
      text: clip(r.raw_text, SNIPPET_CHARS),
      image: r.image_url || null,
      telegram_chat_id: r.telegram_chat_id || null,
      telegram_message_id: r.telegram_message_id || null,
    });
  });

  // links уходит не модели, а в карточки ответа (_aiChat.js вырезает это поле перед отправкой модели)
  const links = {};
  for (const r of cleanRows) links[r.id] = telegramPostLink(r);
  return { count: items.length, items, filteredAgents, ...rateInfo, market_compared: items.filter((i) => i.market).length, links };
}

export async function marketStats(a = {}) {
  let q = supabase
    .from('market_stats')
    .select('group_key,district,median_price_per_sqm,sample_size,updated_at')
    .eq('deal_type', a.deal || 'sale')
    .eq('property_type', a.type || 'apartment');
  if (a.district && DISTRICTS.includes(a.district)) q = q.eq('district', a.district);
  const { data, error } = await q.limit(80);
  if (error) return { error: error.message, rows: [] };

  const rows = (data || [])
    .map((r) => {
      const seg = String(r.group_key || '').split('|')[3];
      return strip({
        district: r.district === '__город__' ? 'весь город' : r.district,
        segment: seg === 'new_build' ? 'новостройка' : seg === 'secondary' ? 'вторичка' : null,
        median_usd_per_m2: round(Number(r.median_price_per_sqm), 10),
        sample: r.sample_size,
      });
    })
    .filter((r) => r.median_usd_per_m2)
    .sort((x, y) => String(x.district).localeCompare(String(y.district), 'ru'));
  return { count: rows.length, rows, note: 'медиана за ~45 дней, в USD; sample < 8 — ненадёжно' };
}

const CYR_LAT_MAP = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'j', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'x', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh',
  ъ: '', ы: 'i', ь: '', э: 'e', ю: 'yu', я: 'ya', ў: 'o', қ: 'q', ғ: 'g', ҳ: 'h',
};

function toLat(s) {
  let out = '';
  for (const ch of String(s || '').toLowerCase()) out += CYR_LAT_MAP[ch] ?? ch;
  return out.replace(/\s+/g, ' ').trim();
}

export function normalizeLandmarkVariants(raw) {
  const cleaned = String(raw || '')
    .replace(/[·•,;]+/g, ' ')
    .replace(/(?:^|\s)(?:жк|jk|массив|квартал|кв-л|район|ориентир|улица|ул\.?)(?=\s|$)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned.length < 3) return [];
  const lower = cleaned.toLowerCase();
  const lat = toLat(lower);
  const out = new Set([lower, lat]);
  // Добавляем основу без окончания для русских/узбекских падежей (Феруза -> феруз, Чиланзаре -> чиланзар)
  for (const v of [lower, lat]) {
    if (v.length >= 5 && !/\s/.test(v)) {
      const stem = v.replace(/[аеиоуыэюя]$/i, '');
      if (stem.length >= 4) out.add(stem);
    }
  }
  return [...out].filter((v) => v.length >= 3);
}

export function matchesLandmark(row, landmarkVariants) {
  if (!landmarkVariants?.length) return false;
  const hayRaw = `${row.title || ''} ${row.district_raw || ''} ${row.address || ''} ${row.raw_text || ''}`.toLowerCase();
  const hayLat = toLat(hayRaw);
  return landmarkVariants.some((v) => hayRaw.includes(v) || hayLat.includes(v));
}

/**
 * Локальный парсер фильтров из свободного текста (fallback для /ai и доклейка уточнений).
 */
export function parseLocalSearchFilters(text, prev = {}) {
  const src = String(text || '').trim();
  const out = {
    deal: prev.deal || null,
    type: prev.type || null,
    district: Array.isArray(prev.district) ? [...prev.district] : [],
    rooms: Array.isArray(prev.rooms) ? [...prev.rooms] : [],
    priceMin: prev.priceMin ?? null,
    priceMax: prev.priceMax ?? null,
    currency: prev.currency || null,
    landmark: prev.landmark || null,
    ownerOnly: Boolean(prev.ownerOnly),
  };

  if (/(?<![\p{L}\p{N}])(?:только\s+от\s+собственник|только\s+собственник|без\s+агент|без\s+ри[еэ]лтор|без\s+маклер|убери\s+маклер|от\s+хозяин)/iu.test(src)) {
    out.ownerOnly = true;
  }

  if (/(?<![\p{L}\p{N}])(?:аренд|снять|сда|ijara)/iu.test(src)) out.deal = 'rent';
  else if (/(?<![\p{L}\p{N}])(?:покупк|куп|продаж|сотиб|sotib)/iu.test(src)) out.deal = 'sale';

  if (/(?<![\p{L}\p{N}])(?:дом|участ|ховли|hovli)/iu.test(src)) out.type = 'house';
  else if (/(?<![\p{L}\p{N}])(?:коммерц|офис|магазин|склад|помещен)/iu.test(src)) out.type = 'commercial';
  else if (/(?<![\p{L}\p{N}])(?:кварт|однушк|двушк|трешк|трёшк|студи|kvartir)/iu.test(src)) out.type = 'apartment';

  const foundDistricts = [];
  for (const d of DISTRICTS) {
    const stem = d.toLowerCase().replace(/(?:ский|ская|ское)$/, '');
    if (src.toLowerCase().includes(stem)) foundDistricts.push(d);
  }
  if (foundDistricts.length) out.district = [...new Set(foundDistricts)];

  const roomsMatches = [...src.matchAll(/(\d)\s*-?\s*(?:комн|xona|хона)/gi)].map((m) => Number(m[1]));
  if (roomsMatches.length) out.rooms = [...new Set(roomsMatches.map((n) => (n >= 5 ? 5 : n)))];

  // Игнорируем порядковые номера (1-й, №2, подробнее про 1) и комнаты/площадь, чтобы не путать их с бюджетом
  const priceSrc = src
    .replace(/(?:№|#)\s*\d+/g, ' ')
    .replace(/\d+\s*-?\s*(?:й|ой|ий|ый|м|го|му)(?![\p{L}\p{N}])/giu, ' ')
    .replace(/\d+\s*-?\s*(?:комн|xona|хона|м2|м²|кв\.?|эт(?:аж)?)\S*/giu, ' ')
    .trim();
  const hasBudgetCue = /(?:до|от|\$|у\.е\.|usd|млн|тыс|сум|uzs|\d+\s*[-–—]\s*\d+)/iu.test(priceSrc)
    || /\b\d{2,}\b/.test(priceSrc) && Number((priceSrc.match(/\d+/) || [0])[0]) >= 50;
  const pr = hasBudgetCue ? parsePriceRange(priceSrc) : null;
  if (pr) {
    out.priceMin = pr.min;
    out.priceMax = pr.max;
    out.currency = pr.currency;
  }

  // Извлекаем ориентир/ЖК после · или из текста, убирая служебные слова бюджета/сделки
  const afterDot = src.match(/[·•]\s*([^·\n]+)/);
  let landmarkCand = afterDot ? afterDot[1] : null;
  if (landmarkCand) {
    landmarkCand = landmarkCand
      .replace(/(?<![\p{L}\p{N}])(?:аренд[ауы]?|покупк[ауи]?|продаж[ауе]?|до|от|млн|сум|usd|\$|у\.е\.|да)(?![\p{L}\p{N}])/giu, ' ')
      .replace(/\d+/g, ' ')
      .replace(/[;,.!?]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  if (!landmarkCand || landmarkCand.length < 3) {
    const zhkMatch = src.match(/(?:ЖК|JK|массив|ориентир)\s+([A-Za-zА-Яа-яёЁ0-9'-]{3,30})/i);
    if (zhkMatch) landmarkCand = zhkMatch[0];
  }
  if (landmarkCand && landmarkCand.length >= 3) {
    out.landmark = landmarkCand.replace(/^(?:ЖК|JK|массив)\s+/i, '').trim();
  }

  return {
    filters: out,
    assumedUsd: Boolean(pr && !hasExplicitCurrency(src) && pr.currency === 'USD'),
  };
}

/**
 * Честное 2-уровневое ранжирование:
 *  1) exact — точное совпадение по ориентиру/ЖК/массиву
 *  2) fallback — запасные в том же районе (только если exact < 5)
 */
export function splitExactAndFallback(rows, landmark, limit = 5) {
  const activeRows = (rows || []).filter(
    (r) => r && r.is_archived !== true && r.is_duplicate !== true && r.label_kind !== 'agent' && r.flagged_agent !== true
  );
  const variants = normalizeLandmarkVariants(landmark);
  if (!variants.length) {
    return { exact: activeRows.slice(0, limit), fallback: [], extraPool: activeRows.slice(limit, limit + 10), hasLandmarkFilter: false };
  }
  const exact = [];
  const rest = [];
  for (const r of activeRows) {
    if (matchesLandmark(r, variants)) exact.push(r);
    else rest.push(r);
  }
  const exactTop = exact.slice(0, limit);
  const fallback = exactTop.length < limit ? rest.slice(0, limit - exactTop.length) : [];
  const shownIds = new Set([...exactTop, ...fallback].map((r) => r.id));
  const extraPool = [...exact.slice(limit), ...rest].filter((r) => !shownIds.has(r.id)).slice(0, 10);
  return { exact: exactTop, fallback, extraPool, hasLandmarkFilter: true };
}

export async function searchListingsTwoTier(filters = {}, deps = {}) {
  const res = await searchListings({ ...filters, text: undefined, limit: 20 }, deps);
  if (res.error) return { ...res, exact: [], fallback: [], extraPool: [], filteredAgents: [], hasLandmarkFilter: Boolean(filters.landmark) };
  const split = splitExactAndFallback(res.items || [], filters.landmark, 5);
  return {
    ...res,
    ...split,
  };
}
