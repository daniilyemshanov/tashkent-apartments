// Формат "пост как у риэлторских каналов": альбом фото + подпись вида
//
//   🌟
//   #4646 #вторичка #продажа
//   Ориентир: Mirzo-Ulugbek
//
//   Комната:2
//   Этаж:1
//   Этажность:5
//   Площадь:30кв.м
//
//   Цена : 50 500 $
//
//   #2ком
//   ————————————
//   👤 Имя
//   📞 +998 ...
//   🔗 ссылка на объявление
//
// Всё считается из полей, которые у объявления уже есть. Этаж и
// этажность в базе не хранятся — достаём регулярками из заголовка и
// текста объявления (в памяти на момент отправки). Если не нашли —
// строка просто не выводится, ничего не выдумываем.

import { resolvePreciseCoords, findNearestMetro } from './districtDetector.js';

export const MAX_PHOTOS = 10; // лимит Telegram на один альбом

/**
 * "1/5 этаж", "этаж 1/5", "этаж: 1 из 5", "1 этаж из 5", "1/5 эт.",
 * "1-этаж 5-этажного дома", "1-qavat 5-qavatli" → { floor, floorsTotal }.
 */
export function parseRooms(...texts) {
  const text = texts.filter(Boolean).join(' \n ');
  if (!text) return null;
  const triple = text.match(/(?<![\d/])(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{1,2})(?![\d/])/);
  if (triple) {
    const [r, f, tot] = [Number(triple[1]), Number(triple[2]), Number(triple[3])];
    if (r >= 1 && r <= 10 && f >= 1 && f <= tot && tot <= 60) return r;
  }
  const m = text.match(/(?<![\/\d])(\d{1,2})\s*-?\s*(?:комн\w*|х?\s*комн|xona\w*|хона\w*)(?=$|[^а-яёa-z0-9])/i);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= 20 ? n : null;
}

export function parseFloors(...texts) {
  const text = texts.filter(Boolean).join(' \n ');
  if (!text) return { floor: null, floorsTotal: null, rooms: null };

  // "2/2/2", "3/5/9" в названии — по-узбекски: комнаты/этаж/этажность
  const triple = text.match(/(?<![\d/])(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{1,2})(?![\d/])/);
  if (triple) {
    const [r, f, tot] = [Number(triple[1]), Number(triple[2]), Number(triple[3])];
    if (r >= 1 && r <= 10 && f >= 1 && f <= tot && tot <= 60) return { floor: f, floorsTotal: tot, rooms: r };
  }

  const patterns = [
    // этаж 3/9 | этаж: 3 из 9 | этаж - 3 / 9
    /(?:этаж|qavat|эт\.?)\s*[:\-–]?\s*(\d{1,2})\s*(?:\/|из|dan|-й из)\s*(\d{1,2})/i,
    // 3/9 этаж | 3/9 эт | 3/9 qavat | 3 из 9 этаж
    /(\d{1,2})\s*(?:\/|из|dan)\s*(\d{1,2})\s*(?:-?\s*)?(?:этаж|эт\.?|qavat)/i,
    // 3 этаж из 9 | 3-этаж 9-этажного | 3-й этаж в 9-этажном
    /(\d{1,2})\s*-?\s*(?:й\s*)?(?:этаж|qavat)\w*\s*(?:из|в|dan)?\s*(\d{1,2})\s*-?\s*(?:этажн|qavatli)/i,
    /(\d{1,2})\s*-?\s*(?:й\s*)?этаж\w*\s*из\s*(\d{1,2})/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (!m) continue;
    const floor = Number(m[1]);
    const total = Number(m[2]);
    if (floor >= 1 && total >= 1 && floor <= total && total <= 60) {
      return { floor, floorsTotal: total };
    }
  }

  // Только этаж: "3 этаж", "этаж 3"
  const single =
    text.match(/(?:этаж|qavat)\s*[:\-–]?\s*(\d{1,2})(?!\s*(?:\/|из|dan))/i) ||
    text.match(/(\d{1,2})\s*-?\s*(?:й\s*)?(?:этаж|qavat)(?!н)(?!\w*\s*из)/i);
  // Только этажность: "9-этажный дом", "в 9 этажном"
  const totalOnly = text.match(/(\d{1,2})\s*-?\s*(?:этажн|qavatli)/i);

  const floor = single ? Number(single[1]) : null;
  const floorsTotal = totalOnly ? Number(totalOnly[1]) : null;
  return {
    floor: floor && floor >= 1 && floor <= 60 ? floor : null,
    floorsTotal: floorsTotal && floorsTotal >= 1 && floorsTotal <= 60 ? floorsTotal : null,
  };
}

function toHashtag(word) {
  if (!word) return null;
  const cleaned = String(word).replace(/['".,()]/g, '').replace(/[\s\-]+/g, '');
  return cleaned ? `#${cleaned}` : null;
}

function formatPrice(listing) {
  // Берём структурные значения, если есть: "50 500 $" как в образце.
  if (listing.price_value && listing.price_currency) {
    const num = Math.round(Number(listing.price_value))
      .toString()
      .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    if (listing.price_currency === 'USD') return `${num} $`;
    if (listing.price_currency === 'UZS') return `${num} сум`;
    return `${num} ${listing.price_currency}`;
  }
  return listing.price || 'не указана';
}

function formatArea(area) {
  if (!area) return null;
  const n = Number(area);
  if (!Number.isFinite(n)) return null;
  return `${Number.isInteger(n) ? n : String(n).replace('.', ',')}кв.м`;
}


// ---------- дополнительные факты и описание ----------

const EXCHANGE_RATE = Number(process.env.EXCHANGE_RATE_USD_UZS) || 12700;
const CAPTION_LIMIT = 1024;

// Строки-параметры вида "Этаж: 3" — собираем со страницы объявления
// (cheerio $), только знакомые ключи, чтобы не тащить мусор вёрстки.
const PARAM_KEY_RE =
  /^(этаж|этажность|этажей|количество этажей|количество комнат|комнат|общая площадь|площадь|жилая площадь|площадь кухни|ремонт|состояние|мебел|планировка|санузел|тип дома|тип здания|материал|год постройки|год сдачи|год|отопление|парковка|лифт|балкон|документ|депозит|предоплата|коммунальн|вид из окон|высота потолк|тип сделки|срок аренды|меблирован|бытовая техника|техника|тип жилья|тип строения|комиссионн|в квартире есть|рядом есть|санузел|планировка)/i;

export function extractParamsFromHtml($) {
  const lines = [];
  $('li, p, div, span').each((_, el) => {
    const $el = $(el);
    if ($el.children().length > 3) return;
    const text = $el.clone().find('style, script').remove().end().text().replace(/\s+/g, ' ').trim();
    if (text.length < 5 || text.length > 220) return;
    const m = text.match(/^([^:]{2,40}):\s*(\S.{0,190})$/);
    if (!m || !PARAM_KEY_RE.test(m[1].trim())) return;
    const line = `${m[1].trim()}: ${m[2].trim()}`;
    if (!lines.includes(line)) lines.push(line);
  });
  return lines.slice(0, 25).join('\n');
}

/**
 * Параметры из JSON API (Uybor/Joymee) — названия полей у API не
 * подтверждены вживую, поэтому пробуем несколько вариантов и берём
 * только правдоподобные числа.
 */
export function paramsTextFromApiItem(item) {
  if (!item || typeof item !== 'object') return '';
  const num = (...keys) => {
    for (const k of keys) {
      const v = Number(item[k]);
      if (Number.isFinite(v) && v > 0) return v;
    }
    return null;
  };
  const floor = num('floor', 'floor_number', 'floorNumber');
  const total = num('floors', 'floors_total', 'floorsTotal', 'floor_total', 'floorTotal', 'total_floors', 'building_floors');
  const rooms = num('rooms', 'rooms_count', 'roomsCount', 'room_count');
  const area = num('square', 'area', 'total_area', 'totalArea');
  const out = [];
  if (floor && floor <= 60) out.push(`Этаж: ${floor}`);
  if (total && total <= 60) out.push(`Этажность: ${total}`);
  if (rooms && rooms <= 20) out.push(`Количество комнат: ${rooms}`);
  if (area && area < 2000) out.push(`Общая площадь: ${area} м²`);
  return out.join('\n');
}

function paramValue(text, keyRe) {
  const m = text.match(new RegExp(`(?:^|\\n)\\s*(?:${keyRe})[^:\\n]*:\\s*([^\\n]{1,50})`, 'i'));
  return m ? m[1].trim() : null;
}

/** Этаж/этажность/комнаты/площадь из строк-параметров ("Этаж: 3"). */
export function parseParams(paramsText) {
  if (!paramsText) return {};
  const num = (s) => {
    const m = String(s || '').match(/\d+(?:[.,]\d+)?/);
    return m ? Number(m[0].replace(',', '.')) : null;
  };
  const floor = num(paramValue(paramsText, 'этаж(?!ност|ей)'));
  const floorsTotal = num(paramValue(paramsText, '(?:количество\\s+)?этажей|этажность'));
  const rooms = num(paramValue(paramsText, 'количество комнат|комнат'));
  const area = num(paramValue(paramsText, 'общая площадь|площадь(?! кухни)'));
  const livingArea = num(paramValue(paramsText, 'жилая площадь'));
  const kitchenArea = num(paramValue(paramsText, 'площадь кухни'));
  return {
    floor: floor >= 1 && floor <= 60 ? floor : null,
    floorsTotal: floorsTotal >= 1 && floorsTotal <= 60 ? floorsTotal : null,
    rooms: rooms >= 1 && rooms <= 20 ? rooms : null,
    area: area > 0 && area < 2000 ? area : null,
    livingArea: livingArea > 0 && livingArea < 2000 ? livingArea : null,
    kitchenArea: kitchenArea > 0 && kitchenArea < 500 ? kitchenArea : null,
  };
}

/**
 * Извлекает компактные характеристики квартиры (без выдумывания пустых полей):
 * ремонт, материал дома, мебель, техника, условия сделки.
 */
export function extractCompactSpecs(listing) {
  const params = listing.params_text || '';
  const text = `${params}\n${listing.title || ''}\n${listing.raw_text || ''}`;
  const low = text.toLowerCase();
  const specs = [];

  if (listing.market_segment === 'new_build') specs.push('новостройка');
  else if (listing.market_segment === 'secondary') specs.push('вторичка');

  // Материал / тип строения
  const buildingParam = paramValue(params, 'тип строения|тип дома|материал');
  if (buildingParam && /кирпич|панел|монолит|блок|шлакоблок/i.test(buildingParam)) {
    specs.push(buildingParam.toLowerCase());
  } else if (/кирпич|g['’]?isht/i.test(low)) specs.push('кирпич');
  else if (/монолит|monolit/i.test(low)) specs.push('монолит');
  else if (/панел|panel/i.test(low)) specs.push('панель');
  else if (/газоблок|пеноблок/i.test(low)) specs.push('газоблок');

  // Состояние / ремонт
  let condition = paramValue(params, 'ремонт|состояние');
  if (!condition) {
    if (/дизайнерск/.test(low)) condition = 'дизайнерский ремонт';
    else if (/евро\s?ремонт|euro\s?remont|evro\s?remont|еврорем/.test(low)) condition = 'евроремонт';
    else if (/требует\s+ремонт|без\s+ремонта|нужен\s+ремонт/.test(low)) condition = 'требует ремонта';
    else if (/чернов|коробк|самоотделк|qora\s*suvoq/.test(low)) condition = 'черновая/коробка';
    else if (/косметическ/.test(low)) condition = 'косметика';
    else if (/(?:с|после|свежий|капитальный)\s+ремонт|ремонтом|отремонтирован|ta['’]?mirli/.test(low)) condition = 'с ремонтом';
  }
  if (condition) specs.push(condition.toLowerCase());

  // Мебель и техника
  const furnitureParam = paramValue(params, 'меблирован|мебел');
  if (furnitureParam) {
    if (/^(да|есть|yes)/i.test(furnitureParam)) specs.push('с мебелью');
    else if (/^(нет|no)/i.test(furnitureParam)) specs.push('без мебели');
  } else if (/без\s+мебел|не\s+меблирован|пустая/.test(low)) specs.push('без мебели');
  else if (/с\s+мебел|меблирован|мебелью|мебель\s+есть|jihozlar|мебель\s+и\s+техник/.test(low)) specs.push('с мебелью');

  const appliances = [];
  if (/кондиционер|conditsioner|konditsioner/.test(low)) appliances.push('кондиционер');
  if (/холодильник|xolodilnik/.test(low)) appliances.push('холодильник');
  if (/стиральн|kir yuvish/.test(low)) appliances.push('стиралка');
  if (/посудомоечн/.test(low)) appliances.push('посудомойка');
  if (appliances.length) specs.push(`техника (${appliances.slice(0, 3).join(', ')})`);

  // Условия сделки
  if (listing.urgency_phrase || /(?:^|[^а-яёa-z])(?:срочно|zudlik|shoshilinch)/i.test(low)) specs.push('срочно');
  if (
    /торг\s+уместен|уместен\s+торг|возможен\s+торг|торг(?:\s+есть)?\b(?!\s+не)|kelishamiz/.test(low) &&
    !/без\s+торг|торга\s+нет|торг\s+не/.test(low)
  ) {
    specs.push('торг');
  }
  if (listing.deal_type === 'sale') {
    if (/ипотек|ipoteka/.test(low)) specs.push('ипотека');
    if (/рассрочк|bo['’]?lib\s+to['’]?lash/.test(low)) specs.push('рассрочка');
  }
  if (/без\s+комисси|безмаклер|без\s+маклер|без\s+посредник|vositachi\s+bo['’]?lmagan/.test(low)) {
    specs.push('без комиссии');
  }

  return specs;
}

/**
 * Полезные факты из текста: ремонт, мебель, техника, комиссия,
 * депозит, торг, документы и т.п. Только то, что реально найдено.
 */
export function extractFacts(listing) {
  const params = listing.params_text || '';
  const text = `${params}\n${listing.title || ''}\n${listing.raw_text || ''}`;
  const low = text.toLowerCase();
  const facts = [];

  // Состояние
  let condition = paramValue(params, 'ремонт|состояние');
  if (!condition) {
    if (/дизайнерск/.test(low)) condition = 'дизайнерский ремонт';
    else if (/евро\s?ремонт|euro\s?remont|еврорем/.test(low)) condition = 'евроремонт';
    else if (/требует\s+ремонт|без\s+ремонта|нужен\s+ремонт/.test(low)) condition = 'требует ремонта';
    else if (/чернов|коробк|самоотделк|pesh/.test(low)) condition = 'черновая отделка';
    else if (/косметическ/.test(low)) condition = 'косметический ремонт';
    else if (/(?:с|после|свежий|капитальный)\s+ремонт|ремонтом|отремонтирован|jonli remont/.test(low)) condition = 'с ремонтом';
  }
  if (condition) facts.push(`Ремонт: ${condition.toLowerCase()}`);

  // Дом, планировка, санузел — из характеристик карточки
  const building = paramValue(params, 'тип строения|тип дома|материал');
  if (building) facts.push(`Дом: ${building.toLowerCase()}`);
  const layout = paramValue(params, 'планировка');
  if (layout) facts.push(`Планировка: ${layout.toLowerCase()}`);
  const bath = paramValue(params, 'санузел');
  if (bath) facts.push(`Санузел: ${bath.toLowerCase()}`);

  // Мебель
  const furnitureParam = paramValue(params, 'меблирован|мебел');
  if (furnitureParam) {
    facts.push(`Мебель: ${/^(да|есть|yes)/i.test(furnitureParam) ? 'есть' : /^(нет|no)/i.test(furnitureParam) ? 'нет' : furnitureParam.toLowerCase()}`);
  } else if (/без\s+мебел|не\s+меблирован|пустая/.test(low)) facts.push('Мебель: нет');
  else if (/с\s+мебел|меблирован|мебелью|мебель\s+есть|jihozlar|мебель\s+и\s+техник/.test(low)) facts.push('Мебель: есть');

  // Техника
  const appliances = [];
  if (/кондиционер|conditsioner|konditsioner/.test(low)) appliances.push('кондиционер');
  if (/холодильник|xolodilnik/.test(low)) appliances.push('холодильник');
  if (/стиральн|kir yuvish/.test(low)) appliances.push('стиралка');
  if (/телевизор|tv\b/.test(low)) appliances.push('ТВ');
  if (/посудомоечн/.test(low)) appliances.push('посудомойка');
  if (appliances.length) facts.push(`Техника: ${appliances.join(', ')}`);

  // Здание/удобства
  const extras = [];
  if (/лифт/.test(low) && !/без\s+лифт|нет\s+лифт/.test(low)) extras.push('лифт');
  if (/парковк|паркинг|гараж|avtoturargoh/.test(low)) extras.push('парковка');
  if (/балкон|лоджи/.test(low)) extras.push('балкон');
  if (/охран|закрыт(?:ая|ый)\s+(?:территори|двор)/.test(low)) extras.push('охрана');
  if (/детск\w+\s+площадк/.test(low)) extras.push('детская площадка');
  if (extras.length) facts.push(`Есть: ${extras.join(', ')}`);

  const nearby = paramValue(params, 'рядом есть');
  if (nearby) facts.push(`Рядом: ${nearby.length > 70 ? `${nearby.slice(0, 67).replace(/[,\s]+\S*$/, '')}…` : nearby}`);

  // Метро/ориентир из текста
  const metro = text.match(/метро\s+([А-ЯЁA-Z][\wА-Яа-яёЁ'’-]{2,25})|([А-ЯЁA-Z][\wА-Яа-яёЁ'’-]{2,25})\s+метро/);
  const metroName = metro ? (metro[1] || metro[2]) : null;
  if (metroName && !/^(рядом|возле|близко|от|до|у)$/i.test(metroName)) facts.push(`Метро: ${metroName}`);

  // Условия
  const deposit = text.match(/(?:депозит|залог|предоплат\w*)\s*[:\-–]?\s*([^\n.,;]{1,30})/i);
  if (listing.deal_type === 'rent' && deposit) facts.push(`Депозит: ${deposit[1].trim()}`);
  const commissionParam = paramValue(params, 'комиссионн');
  if (commissionParam && /^нет|^no/i.test(commissionParam)) facts.push('Без комиссии');
  else if (/без\s+комисси|безмаклер|без\s+маклер|без\s+посредник|от\s+хозяина|от\s+собственник|egasidan|vositachi\s+bo['’]?lmagan/.test(low)) {
    facts.push('Без комиссии');
  }
  if (/торг\s+уместен|уместен\s+торг|возможен\s+торг|торг(?:\s+есть)?\b(?!\s+не)|kelishamiz/.test(low) && !/без\s+торг|торга\s+нет|торг\s+не/.test(low)) {
    facts.push('Торг возможен');
  }
  if (listing.deal_type === 'sale') {
    const docs = [];
    if (/кадастр|купчая|купчей|kadastr/.test(low)) docs.push('купчая/кадастр');
    if (/ипотек|ipoteka/.test(low)) docs.push('ипотека');
    if (/рассрочк|bo['’]?lib\s+to['’]?lash/.test(low)) docs.push('рассрочка');
    if (docs.length) facts.push(`Документы/оплата: ${docs.join(', ')}`);
  }
  if (/коммунальн\w*\s+(?:включен|входят|оплачивает\s+хозяин)/.test(low)) facts.push('Коммуналка включена');
  if (/семье|для\s+семьи|oilaga/.test(low) && listing.deal_type === 'rent') facts.push('Для семьи');

  return facts;
}

function formatUzsShort(val) {
  if (val >= 1_000_000) {
    const m = val / 1_000_000;
    const str = Number.isInteger(m) ? String(m) : m.toFixed(1).replace(/\.0$/, '').replace('.', ',');
    return `${str} млн`;
  }
  if (val >= 1_000) {
    return `${Math.round(val / 1000)} тыс.`;
  }
  return String(Math.round(val));
}

/**
 * Определяет формат аренды (койко-место / подселение) и аудиторию (для студенток / студентов / семьи).
 */
export function detectRentFormat(text) {
  const low = String(text || '').toLowerCase().replace(/['‘’ʻʼ`]/g, '');
  const isBedspace =
    /койко[\s-]*мест|подселен|шеринг|ijaraga\s+joy|joylarimiz\s+bor|joy\s+bor|sheriklik|yotoq\s+joy|ижарага\s+жой|жойларимиз\s+бор/.test(low);
  let audience = null;
  if (/talaba\s+qizlar|qizlar\s+uchun|талаба\s+қизлар|қизлар\s+учун|для\s+студенток|для\s+девушек/.test(low)) {
    audience = 'для студенток';
  } else if (/talabalar\s+uchun|талабалар\s+учун|для\s+студентов/.test(low)) {
    audience = 'для студентов';
  } else if (/oilaga|оилага|для\s+семьи|семье/.test(low)) {
    audience = 'для семьи';
  }
  return { isBedspace, audience };
}

/**
 * Находит вилку цен в тексте (например: "750ming, 850ming, 1 million").
 */
export function extractPriceRangeFromText(text) {
  const src = String(text || '').replace(/['‘’ʻʼ`]/g, '');
  const re = /(\d+(?:[.,]\d+)?)\s*(ming|минг|тыс\.?|mln|млн|million|миллион(?:ов)?)/gi;
  const values = [];
  for (const m of src.matchAll(re)) {
    const num = Number(m[1].replace(',', '.'));
    if (!Number.isFinite(num) || num <= 0) continue;
    const unit = m[2].toLowerCase();
    const mult = /^(mln|млн|mill|милл)/i.test(unit) ? 1_000_000 : 1_000;
    const val = num * mult;
    if (val >= 50_000 && val <= 5_000_000_000) values.push(val);
  }
  const unique = [...new Set(values)].sort((a, b) => a - b);
  if (unique.length < 2) return null;
  const min = unique[0];
  const max = unique[unique.length - 1];
  if (max <= min) return null;
  const usdMin = Math.round(min / EXCHANGE_RATE);
  const usdMax = Math.round(max / EXCHANGE_RATE);
  return {
    min,
    max,
    label: `от ${formatUzsShort(min)} до ${formatUzsShort(max)} сум`,
    usdLabel: usdMin && usdMax ? `≈ $${spaced(usdMin)}–${spaced(usdMax)}` : null,
  };
}

/**
 * Вытягивает ориентир / махаллю / вуз из текста (Mo'ljal, ориентир, mahalla, вузы).
 */
export function extractLandmarkHint(text) {
  const src = String(text || '');
  const moljal = src.match(/(?:mo['’`ʻ]?ljal|мўлжал|ориентир)\s*[:\-–]?\s*([^\n.;!?]{3,65})/i);
  if (moljal) {
    return moljal[1].replace(/\s+/g, ' ').replace(/[,:\-]+$/, '').trim();
  }
  const mahalla = src.match(/(?:mahalla|махалля|маҳалла)\s+([А-ЯЁA-Zа-яёa-z0-9'’`ʻ\s-]{3,40})/i);
  if (mahalla) {
    return `махалля ${mahalla[1].replace(/\s+/g, ' ').trim()}`;
  }
  const uni = src.match(/\b(ТашМИ|ToshMI|ТАТУ|TATU|ТУИТ|TUIT|WIUT|Вестминстер|INHA|Инха|СамПИ|Sampi|УзМУ|NUUz|ТГТУ|TDTU|ТДИУ|TDIU|Нархоз|ТГЮУ|Низами|Nizomiy|MDIS)\b/i);
  if (uni) return `рядом ${uni[1]}`;
  return null;
}

const UZ_PHRASE_MAP = [
  [/talaba\s+qizlar\s+uchun|талаба\s+қизлар\s+учун/gi, 'для студенток'],
  [/ishlaydigan\s+qizlar\s+uchun|ишлайдиган\s+қизлар\s+учун/gi, 'для работающих девушек'],
  [/talabalar\s+uchun|талабалар\s+учун/gi, 'для студентов'],
  [/oilaga|оилага/gi, 'для семьи'],
  [/ijaraga\s+beriladi|ижарага\s+берилади/gi, 'сдаётся в аренду'],
  [/ijaraga\s+joy|ижарага\s+жой/gi, 'место в аренду'],
  [/joylarimiz\s+bor|жойларимиз\s+бор/gi, 'есть свободные места'],
  [/joy\s+bor|жой\s+бор/gi, 'есть места'],
  [/so['’`ʻ]?mlik\s+variantlar\s+bor|variantlar\s+bor|вариантлар\s+бор/gi, 'есть варианты по цене'],
  [/hamma\s+sharoitlar\s+bor|barcha\s+sharoitlar\s+bor|ҳамма\s+шароитлар\s+бор/gi, 'все удобства есть'],
  [/sharoitlari\s+bor|sharoiti\s+yaxshi|шароити\s+яхши/gi, 'хорошие условия'],
  [/hamma\s+jihozlari\s+bilan|jihozlangan|жиҳозланган/gi, 'с мебелью и техникой'],
  [/kir\s+yuvish\s+mashinasi|кир\s+ювиш\s+машинаси/gi, 'стиральная машина'],
  [/muzlatgich|музлатгич/gi, 'холодильник'],
  [/konditsioner|кондиционер/gi, 'кондиционер'],
  [/yangi\s+bino|янги\s+бино/gi, 'новостройка'],
  [/yangi\s+ta['’`ʻ]?mir|yangi\s+remont|янги\s+таъмир/gi, 'свежий ремонт'],
  [/evro\s*remont|yevro\s*remont/gi, 'евроремонт'],
  [/kelishamiz|келишамиз/gi, 'торг уместен'],
  [/zudlik\s+bilan|shoshilinch|шошилинч/gi, 'срочно'],
  [/metroga\s+yaqin|metro\s+yonida|метрога\s+яқин/gi, 'рядом с метро'],
  [/mo['’`ʻ]?ljal|мўлжал/gi, 'ориентир'],
  [/mahalla(?:si|da)?|маҳалла(?:си|да)?/gi, 'махалля'],
  [/hujjatlari\s+tayyor|ҳужжатлари\s+тайёр/gi, 'документы готовы'],
  [/kadastr|кадастр/gi, 'кадастр'],
  [/sotiladi|сотилади/gi, 'продаётся'],
  [/(\d+)\s*xonali|(\d+)\s*хонали/gi, '$1-комн.'],
  [/kvartira/gi, 'квартира'],
  [/qavat|қават/gi, 'этаж'],
  [/(\d+(?:[.,]\d+)?)\s*(?:ming|минг)(?=\s|$|[.,;!])/gi, '$1 тыс.'],
  [/(\d+(?:[.,]\d+)?)\s*(?:million|mln|миллион)(?=\s|$|[.,;!])/gi, '$1 млн'],
  [/so['’`ʻ]?m(?=\s|$|[.,;!])|сўм(?=\s|$|[.,;!])/gi, 'сум'],
];

const UZ_UNTRANSLATED_RE =
  /(?:^|\s)(?:uchun|bilan|joylashgan|qilingan|bo['’`ʻ]?lgan|kerak|emas|hamda|учун|билан|бўлган|жойлашган|қилинган|керак|эмас|ҳамда)(?=\s|$|[.,;!])/gi;

function buildStructuredSummary(listing) {
  const combined = `${listing.title || ''}\n${listing.raw_text || ''}`;
  const parts = [];
  const deal = listing.deal_type === 'rent' ? 'Сдаётся' : 'Продаётся';
  const rentInfo = listing.deal_type === 'rent' ? detectRentFormat(combined) : { isBedspace: false, audience: null };
  if (rentInfo.isBedspace) {
    parts.push(`${deal} койко-место${rentInfo.audience ? ` (${rentInfo.audience})` : ''}.`);
  } else {
    const typeWord = listing.property_type === 'house' ? 'дом' : listing.property_type === 'commercial' ? 'коммерция' : 'квартира';
    parts.push(`${deal} ${listing.rooms ? `${listing.rooms}-комн. ` : ''}${typeWord}.`);
  }
  const hint = extractLandmarkHint(combined);
  if (listing.district || hint) {
    parts.push(`Локация: ${[listing.district, hint].filter(Boolean).join(', ')}.`);
  }
  const specs = extractCompactSpecs(listing);
  if (specs.length) parts.push(`Детали: ${specs.join(', ')}.`);
  return parts.join(' ');
}

/**
 * Безопасный словарный перевод частых узбекских риелторских фраз на русский (без внешних API).
 * Если после перевода остаётся слишком много непереведённых узбекских служебных слов,
 * возвращает аккуратную структурированную выжимку ключевых фактов на русском.
 */
export function translateUzDescription(text, listing = null) {
  let out = String(text || '');
  if (!out) return '';
  for (const [re, rep] of UZ_PHRASE_MAP) {
    out = out.replace(re, rep);
  }
  out = out.replace(/\s{2,}/g, ' ').trim();
  const untranslatedMatches = out.match(UZ_UNTRANSLATED_RE) || [];
  if (listing && untranslatedMatches.length >= 4) {
    return buildStructuredSummary(listing);
  }
  return out;
}

function toUsdApprox(value, currency) {
  if (!value) return null;
  return currency === 'UZS' ? value / EXCHANGE_RATE : currency === 'USD' ? value : null;
}

function spaced(n) {
  return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

function formatPublished(publishedAt) {
  if (!publishedAt) return null;
  const d = new Date(publishedAt);
  if (Number.isNaN(d.getTime())) return null;
  const days = Math.floor((Date.now() - d.getTime()) / 86400000);
  if (days <= 0) return 'сегодня';
  if (days === 1) return 'вчера';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}.${mm}`;
}

const PRESERVED_ACRONYMS = new Set([
  'ЖК', 'ТТЗ', 'МФЦ', 'ТЦ', 'ТРЦ', 'УЗБ', 'USD', 'UZS', 'NRG', 'INHA', 'WIUT',
  'TATU', 'ТУИТ', 'ТашМИ', 'МКАД', 'ТКАД', 'OLX', 'ЦУМ', 'ГУМ', 'ВУЗ', 'СВЧ', 'ТВ',
]);

function fixAllCaps(text) {
  const letters = (text.match(/[А-ЯЁа-яёA-Za-z]/g) || []).length;
  const upper = (text.match(/[А-ЯЁA-Z]/g) || []).length;
  if (letters >= 12 && upper / letters >= 0.65) {
    let normalized = text
      .toLowerCase()
      .replace(/(^|[.!?]\s+)([а-яёa-z])/g, (_, p, ch) => p + ch.toUpperCase());
    for (const acr of PRESERVED_ACRONYMS) {
      normalized = normalized.replace(new RegExp(`(^|[^а-яёa-z])${acr.toLowerCase()}(?=$|[^а-яёa-z])`, 'gi'), `$1${acr}`);
    }
    return normalized;
  }
  // Точечно приводим отдельные длинные КАПС-слова (не аббревиатуры) к обычному регистру
  return text.replace(/(^|\s)([А-ЯЁA-Z]{5,})(?=$|\s|[.,;!?])/g, (full, pre, word) =>
    PRESERVED_ACRONYMS.has(word) ? full : `${pre}${word.toLowerCase()}`
  );
}

function formatDescriptionParagraphs(text) {
  if (!text || text.length <= 180) return text;
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  if (sentences.length < 3) return text;
  const paragraphs = [];
  for (let i = 0; i < sentences.length; i += 2) {
    paragraphs.push(sentences.slice(i, i + 2).join(' '));
  }
  return paragraphs.slice(0, 3).join('\n');
}

/**
 * Чистит описание с площадки для вставки в пост: убирает название,
 * ссылки, телефоны, хештеги, КАПС, декоративный спам и лишние пробелы/переносы.
 */
export function cleanDescription(listing) {
  let text = String(listing.raw_text || '');
  if (!text) return '';
  const title = String(listing.title || '').trim();
  if (title && text.startsWith(title)) text = text.slice(title.length);
  text = text
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\.css-[\w-]+\s*\{[^{}]*\}?/g, ' ')
    .replace(/Пожалуйста,\s*скажите продавцу[^]*?Realting\.uz/gi, ' ')
    .replace(/(?:\+?\d[\d\s().-]{7,}\d)/g, ' ') // телефоны
    .replace(/#[\p{L}\d_]+/gu, ' ')
    .replace(/^\s*Описание\s*/i, '')
    .replace(/[*=_~•]{2,}|-{3,}/g, ' ') // декоративные разделители ***, ===, ---
    .replace(/([\p{Emoji_Presentation}\p{Extended_Pictographic}])(?:\s*\1)+/gu, '$1') // гирлянды эмодзи
    .replace(/([!?])\1+/g, '$1')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    // Остатки фраз после вырезанного телефона ("Звоните по телефону .")
    .replace(/(?:звоните|звонить|позвоните|тел(?:ефон)?\.?|по\s+телефону|whatsapp|telegram|tel)(?:\s+(?:по\s+телефону|по\s+номеру))?\s*[:\-–]?\s*(?=[.,;!]|$)/gi, ' ')
    .replace(/([А-Яа-яЁёA-Za-z]),([А-Яа-яЁёA-Za-z])/g, '$1, $2')
    .replace(/([А-Яа-яЁёA-Za-z]{2,})\.([А-Яа-яЁёA-Za-z]{2,})/g, '$1. $2')
    .replace(/\s+([.,;!])/g, '$1')
    .replace(/([.,;!])(?:\s*[.,;!])+/g, '$1')
    .replace(/^[,;:\-–.\s*]+/, '')
    .replace(/[*=_~•\s]+$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (/\bcookies?\b|улучшить производительность сайта|статистических показателей использования сайта/i.test(text)) {
    return '';
  }
  return fixAllCaps(text);
}

function fitDescription(text, budget) {
  if (!text || budget < 120) return '';
  if (text.length <= budget) return text;
  const cut = text.slice(0, budget - 1);
  const sentence = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  if (sentence > budget * 0.5) return cut.slice(0, sentence + 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > budget * 0.5 ? cut.slice(0, space) : cut).replace(/[,;:\-–\s]+$/, '')}…`;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sourceDisplayName(listing) {
  const src = String(listing?.source || '').toLowerCase();
  if (src === 'olx' || /olx\.uz/i.test(listing?.url || '')) return 'OLX';
  if (src === 'realting' || /realting\.uz/i.test(listing?.url || '')) return 'Realting';
  if (src === 'uybor' || /uybor\.uz/i.test(listing?.url || '')) return 'Uybor';
  if (src === 'joymee' || /joymee\.uz/i.test(listing?.url || '')) return 'Joymee';
  if (src === 'domtut' || /domtut\.uz/i.test(listing?.url || '')) return 'Domtut';
  return 'Источник';
}

const GENERIC_SELLER_WORDS_RE = /^(?:владелец|собственник|продавец|хозяин|owner|ega|частник|частное\s+лицо)$/i;

export function formatSellerLabel(sellerName, labelKind) {
  const raw = String(sellerName || '').replace(/\s+/g, ' ').trim();
  const words = raw ? raw.split(' ') : [];
  const deduped = [];
  for (const w of words) {
    if (!deduped.length || deduped[deduped.length - 1].toLowerCase() !== w.toLowerCase()) {
      deduped.push(w);
    }
  }
  const cleaned = deduped.join(' ');
  const allGeneric =
    cleaned &&
    cleaned
      .split(/[\s,./-]+/)
      .filter(Boolean)
      .every((part) => GENERIC_SELLER_WORDS_RE.test(part));

  if (!cleaned || allGeneric) {
    return labelKind === 'owner' ? 'Собственник' : cleaned || 'Продавец';
  }
  return labelKind === 'owner' ? `${cleaned} (собственник)` : cleaned;
}

function capitalizeFirst(str) {
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1);
}

/** Приводит телефон к виду +998 99 123 45 67 (OLX отдаёт кривые "+99 891 9593377"). */
export function formatPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 9) return phone || null;
  const n = digits.slice(-9);
  return `+998 ${n.slice(0, 2)} ${n.slice(2, 5)} ${n.slice(5, 7)} ${n.slice(7, 9)}`;
}

function fitHtmlBlockquoteDescription(rawDesc, budget) {
  if (!rawDesc || budget < 60) return '';
  const openTag = '<blockquote expandable>';
  const closeTag = '</blockquote>';
  const maxInner = budget - openTag.length - closeTag.length;
  if (maxInner < 40) return '';

  let candidate = fitDescription(rawDesc, maxInner);
  while (candidate && escapeHtml(candidate).length > maxInner) {
    const nextLen = Math.max(20, Math.floor(candidate.length * 0.85));
    if (nextLen >= candidate.length) break;
    candidate = fitDescription(rawDesc, nextLen);
  }
  if (!candidate) return '';
  const escaped = escapeHtml(candidate);
  if (escaped.length > maxInner) return '';
  return `${openTag}${escaped}${closeTag}`;
}

const INCOMPLETE_DEAL_MARKERS_RE =
  /(?:коробк|чернов|котлован|первоначальн|рассрочк|доля|без\s+ремонта|karobka|qora\s*suvoq)/i;

/**
 * Вычисляет бейдж выгоды $/м² строго для продажи квартир при >= 10 аналогах,
 * без маркеров голых стен/неполной суммы, и строго в коридоре 10%–30% ниже медианы.
 */
export function computeMarketDealBadge(listing, medianInfo) {
  if (!listing || listing.deal_type !== 'sale' || listing.property_type !== 'apartment') return null;
  if (!medianInfo || !(medianInfo.count >= 10) || !(medianInfo.medianUsd > 0)) return null;

  const text = `${listing.title || ''}\n${listing.raw_text || ''}\n${listing.params_text || ''}`;
  if (INCOMPLETE_DEAL_MARKERS_RE.test(text)) return null;

  const area = Number(listing.area);
  const priceVal = Number(listing.price_value);
  const cur = String(listing.price_currency || '').toUpperCase();
  if (!Number.isFinite(area) || area < 18 || area > 250) return null;
  if (!Number.isFinite(priceVal) || priceVal <= 0 || (cur !== 'USD' && cur !== 'UZS')) return null;

  const priceUsd = cur === 'UZS' ? priceVal / EXCHANGE_RATE : priceVal;
  if (priceUsd < 15000 || priceUsd > 600000) return null;

  const rawSqm = Number(listing.price_per_sqm) || priceVal / area;
  const perSqmUsd = cur === 'UZS' ? rawSqm / EXCHANGE_RATE : rawSqm;
  if (!Number.isFinite(perSqmUsd) || perSqmUsd < 500 || perSqmUsd > 4500) return null;

  const discountPct = Math.round(((medianInfo.medianUsd - perSqmUsd) / medianInfo.medianUsd) * 100);
  if (discountPct < 10 || discountPct > 30) return null;

  return {
    discountPct,
    medianUsd: Math.round(medianInfo.medianUsd),
    count: medianInfo.count,
  };
}

export function buildPostCaption(listing) {
  const combinedText = `${listing.title || ''}\n${listing.raw_text || ''}`;
  const fromText = parseFloors(listing.title, listing.raw_text);
  const fromParams = parseParams(listing.params_text);
  const rawFloor = fromParams.floor ?? fromText.floor ?? null;
  const rawFloorsTotal = fromParams.floorsTotal ?? fromText.floorsTotal ?? null;
  const floorValid = !(rawFloor && rawFloorsTotal && rawFloor > rawFloorsTotal);
  const floor = floorValid ? rawFloor : null;
  const floorsTotal = floorValid ? rawFloorsTotal : null;

  const isApartment = !listing.property_type || listing.property_type === 'apartment';
  const maxRooms = isApartment ? 7 : 20;
  const parsedRooms = fromText.rooms ?? parseRooms(listing.title, listing.raw_text) ?? null;
  const dbRoomsValid =
    Number.isFinite(Number(listing.rooms)) &&
    Number(listing.rooms) >= 1 &&
    Number(listing.rooms) <= maxRooms &&
    !(isApartment && fromText.rooms && fromText.floorsTotal && Number(listing.rooms) === fromText.floorsTotal && fromText.rooms !== fromText.floorsTotal);
  const roomsCandidate =
    fromParams.rooms ??
    (dbRoomsValid ? Number(listing.rooms) : null) ??
    parsedRooms;
  const rooms = roomsCandidate && roomsCandidate >= 1 && roomsCandidate <= maxRooms ? roomsCandidate : null;
  const areaValue = listing.area ?? fromParams.area;
  const areaNum = areaValue ? Number(areaValue) : null;
  const areaStr = areaNum && Number.isFinite(areaNum)
    ? `${Number.isInteger(areaNum) ? areaNum : String(areaNum).replace('.', ',')} м²`
    : null;

  const rentInfo = listing.deal_type === 'rent' ? detectRentFormat(combinedText) : { isBedspace: false, audience: null };
  const priceRange = extractPriceRangeFromText(combinedText);
  const landmarkHint = extractLandmarkHint(combinedText);

  // 1. Первая строка (жирная): Продажа · 3-комн · 72 м² · 3/4 эт.
  const dealLabel = listing.deal_type === 'sale' ? 'Продажа' : listing.deal_type === 'rent' ? 'Аренда' : 'Объявление';
  const typeLabel = rentInfo.isBedspace
    ? `Койко-место${rentInfo.audience ? ` (${rentInfo.audience})` : ''}`
    : listing.property_type === 'house'
      ? 'Дом'
      : listing.property_type === 'commercial'
        ? 'Коммерция'
        : null;
  const floorPart =
    floor && floorsTotal
      ? `${floor}/${floorsTotal} эт.`
      : floor
        ? `${floor} эт.`
        : floorsTotal
          ? `${floorsTotal}-эт. дом`
          : null;
  const headerParts = [dealLabel, typeLabel, rooms ? `${rooms}-комн` : null, areaStr, floorPart].filter(Boolean);
  const headerLine = `<b>${escapeHtml(headerParts.join(' · '))}</b>`;

  // 2. Цена (жирные доллары вперёд; сумы курсивом только если исходная цена была в сумах)
  let priceLine;
  const isPerUnitPrice = /\/\s*(?:м²|м2|кв\.?\s*м|сотка|сот)/i.test(String(listing.price || ''));
  if (priceRange) {
    const usdPart = priceRange.usdLabel ? ` <i>(${escapeHtml(priceRange.usdLabel)})</i>` : '';
    priceLine = `<b>${escapeHtml(priceRange.label)}</b>${usdPart}`;
  } else if (listing.price_currency === 'UZS' && listing.price_value) {
    const usd = toUsdApprox(listing.price_value, 'UZS');
    const uzsShort = `${formatUzsShort(Number(listing.price_value))} сум`;
    const perSqmRaw =
      listing.price_per_sqm ||
      (listing.deal_type === 'sale' && !isPerUnitPrice && areaNum ? Number(listing.price_value) / areaNum : null);
    const perSqmUsd = listing.deal_type === 'sale' && perSqmRaw ? toUsdApprox(Number(perSqmRaw), 'UZS') : null;
    if (usd) {
      const sqmStr = perSqmUsd ? ` · $${spaced(perSqmUsd)}/м²` : '';
      priceLine = `<b>$${spaced(usd)}</b>${sqmStr} <i>(${escapeHtml(uzsShort)})</i>`;
    } else {
      priceLine = `<b>${escapeHtml(uzsShort)}</b>`;
    }
  } else if (listing.price_currency === 'USD' && listing.price_value) {
    const usdStr = `$${spaced(Number(listing.price_value))}${isPerUnitPrice ? '/м²' : ''}`;
    const perSqmRaw =
      listing.price_per_sqm ||
      (listing.deal_type === 'sale' && !isPerUnitPrice && areaNum ? Number(listing.price_value) / areaNum : null);
    const sqmStr =
      !isPerUnitPrice && listing.deal_type === 'sale' && perSqmRaw && Number.isFinite(Number(perSqmRaw))
        ? ` · $${spaced(Math.round(Number(perSqmRaw)))}/м²`
        : '';
    priceLine = `<b>${escapeHtml(usdStr)}</b>${escapeHtml(sqmStr)}`;
  } else {
    priceLine = `<b>${escapeHtml(formatPrice(listing))}</b>`;
  }

  const lines = [];
  const dropPct = Number(listing.last_price_change_pct);
  const prevUsd = Number(listing.previous_price_usd);
  if (Number.isFinite(dropPct) && dropPct <= -3 && (Number.isFinite(prevUsd) && prevUsd > 0 || listing.previous_price_text)) {
    const prevLabel = Number.isFinite(prevUsd) && prevUsd > 0
      ? `$${spaced(Math.round(prevUsd))}`
      : String(listing.previous_price_text);
    lines.push(`📉 <b>Цена снижена на ${Math.abs(Math.round(dropPct))}%</b> (было ${escapeHtml(prevLabel)})`);
  }
  lines.push(headerLine, priceLine);

  const dealBadge = listing.market_deal_badge || computeMarketDealBadge(listing, listing.market_median_info);
  if (dealBadge) {
    lines.push(`🔥 <b>Ниже рынка на ${dealBadge.discountPct}%</b> (медиана $${spaced(dealBadge.medianUsd)}/м²)`);
  }

  // 3. Локация + автоматическое ближайшее метро (<= 1.8 км для точных/ориентирных координат)
  const precise = resolvePreciseCoords(listing);
  const metro = precise && precise.precision !== 'district' ? findNearestMetro(precise.lat, precise.lng, 1800) : null;
  const locParts = [listing.district || null];
  if (precise?.precision === 'landmark' && precise.matchedLabel) locParts.push(precise.matchedLabel);
  if (landmarkHint && !locParts.some((p) => p && landmarkHint.toLowerCase().includes(p.toLowerCase()))) {
    locParts.push(landmarkHint);
  }
  const textHasMetro =
    metro &&
    (locParts.some((p) => p && p.toLowerCase().includes(metro.name.toLowerCase())) ||
      combinedText.toLowerCase().includes(metro.name.toLowerCase()));
  if (metro && !textHasMetro) {
    locParts.push(`🚇 ~${metro.distanceMeters} м до м. ${metro.name}`);
  }
  const locLine = locParts.filter(Boolean).join(' · ');
  if (locLine) lines.push(`📍 ${escapeHtml(locLine)}`);

  // 4. Компактные характеристики (1–2 буллита)
  const subAreas = [];
  if (fromParams.livingArea) subAreas.push(`жилая ${fromParams.livingArea} м²`);
  if (fromParams.kitchenArea) subAreas.push(`кухня ${fromParams.kitchenArea} м²`);
  const allSpecs = extractCompactSpecs(listing);
  const group1 = [];
  const group2 = [];
  for (const s of allSpecs) {
    if (/^(?:новостройка|вторичка|кирпич|монолит|панель|газоблок|дизайнерск|евроремонт|требует|черновая|косметика|с ремонтом)/i.test(s)) {
      group1.push(s);
    } else {
      group2.push(s);
    }
  }
  if (subAreas.length) group1.push(...subAreas);
  if (!rentInfo.isBedspace && rentInfo.audience) group2.unshift(rentInfo.audience);
  if (group1.length) lines.push(`• ${escapeHtml(capitalizeFirst(group1.join(' · ')))}`);
  if (group2.length) lines.push(`• ${escapeHtml(capitalizeFirst(group2.join(' · ')))}`);

  // 5. Подвал в одну строку и хэштеги в самый низ
  const sellerDisplay = formatSellerLabel(listing.seller_name, listing.label_kind);
  const footerParts = [`👤 ${escapeHtml(sellerDisplay)}`];
  const phoneFormatted = listing.phone ? formatPhone(listing.phone) : null;
  if (phoneFormatted) footerParts.push(`📞 ${escapeHtml(phoneFormatted)}`);
  if (listing.url) {
    footerParts.push(`<a href="${escapeHtml(listing.url)}">${sourceDisplayName(listing)}</a>`);
  }
  const footerLine = footerParts.join(' · ');

  const tags = [
    listing.deal_type === 'sale' ? '#продажа' : listing.deal_type === 'rent' ? '#аренда' : null,
    rentInfo.isBedspace
      ? '#подселение'
      : listing.property_type === 'house'
        ? '#дом'
        : listing.property_type === 'commercial'
          ? '#коммерция'
          : null,
    rooms ? toHashtag(`${rooms}комн`) : null,
    listing.district ? toHashtag(listing.district) : null,
  ]
    .filter(Boolean)
    .join(' ');

  const tail = [footerLine];
  if (tags) tail.push(tags);

  // 6. Описание в сворачиваемой цитате <blockquote expandable> без деструктивного автоперевода
  const fixedLength = [...lines, ...tail].join('\n').length + 2;
  const cleanedDesc = cleanDescription(listing);
  const formattedDesc = formatDescriptionParagraphs(cleanedDesc);
  const quoteBlock = fitHtmlBlockquoteDescription(formattedDesc, CAPTION_LIMIT - fixedLength);

  if (quoteBlock) lines.push(quoteBlock);
  return [...lines, ...tail].join('\n');
}

const JUNK_PHOTO_RE =
  /(?:^|[/._-])(?:placeholder|no[-_]?photo|no[-_]?image|default[-_]?(?:img|image|avatar)|avatar|logo|icon|favicon|sprite|banner|badge|watermark|blank|1x1)(?:[/._-]|$)|\.(?:svg|gif)(?:\?|$)/i;

/** Проверяет, является ли URL заглушкой, иконкой, логотипом или SVG/GIF. */
export function isJunkPhotoUrl(url) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url.trim())) return true;
  return JUNK_PHOTO_RE.test(url.trim());
}

/**
 * Безопасно расширяет параметры размера в URL фото с площадок (OLX, Uybor, Realting),
 * чтобы вместо мелких превью/кропов отдавать полноразмерные изображения.
 */
export function upgradePhotoUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  let url = rawUrl.trim();
  if (url.startsWith('//')) url = `https:${url}`;
  if (!/^https?:\/\//i.test(url)) return '';

  // OLX CDN: ";s=300x200" или ";s=644x461" → ";s=1600x1200"
  if (/olxcdn\.com|olx\.uz/i.test(url)) {
    url = url.replace(/;s=\d+x\d+/gi, ';s=1600x1200');
  }
  // Параметры query ширины/высоты (w=300, width=400 → 1600)
  url = url.replace(/([?&](?:w|width)=)(\d+)/gi, (full, prefix, val) =>
    Number(val) > 0 && Number(val) < 1200 ? `${prefix}1600` : full
  );
  // Realting/CDN ресайз-сегменты: /resize/300x200/ → /resize/1600x1200/
  url = url.replace(/(\/resize\/)\d+x\d+(\/)/gi, '$11600x1200$2');
  return url;
}

/** Канонический ключ фото без параметров ресайза, query и протокола. */
export function canonicalPhotoKey(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  let str = rawUrl.trim();
  if (str.startsWith('//')) str = `https:${str}`;
  try {
    const u = new URL(str);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const path = u.pathname
      .replace(/;s=\d+x\d+/gi, '')
      .replace(/\/resize\/\d+x\d+\//gi, '/')
      .replace(/\/+$/, '');
    return `${host}${path}`;
  } catch {
    return str
      .replace(/^https?:\/\/(?:www\.)?/i, '')
      .replace(/;s=\d+x\d+/gi, '')
      .replace(/\/resize\/\d+x\d+\//gi, '/')
      .replace(/[?#].*$/, '');
  }
}

function estimatePhotoResolution(rawUrl) {
  const m = String(rawUrl || '').match(/(?:;s=|\/resize\/|_)(\d{2,5})x(\d{2,5})/i);
  if (m) return Number(m[1]) * Number(m[2]);
  const w = String(rawUrl || '').match(/[?&](?:w|width)=(\d{2,5})/i);
  return w ? Number(w[1]) : 0;
}

function pushUniquePhoto(byKey, rawUrl) {
  const upgraded = upgradePhotoUrl(rawUrl);
  if (!upgraded || isJunkPhotoUrl(upgraded)) return;
  const key = canonicalPhotoKey(upgraded);
  if (!key) return;
  const score = estimatePhotoResolution(rawUrl);
  const prev = byKey.get(key);
  if (!prev || score > prev.score) {
    byKey.set(key, { url: upgraded, score });
  }
}

/**
 * Список фото для альбома: сначала image_url, затем image_urls;
 * расширяет превью до полного размера, дедуплицирует по каноническому пути, максимум 10.
 */
export function collectPhotos(listing) {
  const byKey = new Map();
  if (listing?.image_url) pushUniquePhoto(byKey, listing.image_url);
  if (Array.isArray(listing?.image_urls)) {
    listing.image_urls.forEach((u) => pushUniquePhoto(byKey, u));
  }
  return Array.from(byKey.values(), (v) => v.url).slice(0, MAX_PHOTOS);
}

/**
 * Достаёт все фото объявления из HTML-страницы (cheerio $): JSON-LD
 * image (строка или массив), og:image, и картинки галереи.
 */
export function extractImageUrlsFromHtml($, { extraSelectors = [] } = {}) {
  const byKey = new Map();
  const add = (u) => pushUniquePhoto(byKey, u);

  add($('meta[property="og:image"]').attr('content'));

  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const json = JSON.parse($(el).contents().text());
      const nodes = Array.isArray(json) ? json : [json];
      for (const node of nodes) {
        const img = node?.image;
        if (Array.isArray(img)) img.forEach((i) => add(typeof i === 'string' ? i : i?.url));
        else if (img) add(typeof img === 'string' ? img : img?.url);
      }
    } catch {
      // битый JSON-LD — не критично
    }
  });

  for (const sel of extraSelectors) {
    $(sel).each((_, el) => {
      const $el = $(el);
      add($el.attr('src') || $el.attr('data-src') || $el.attr('data-lazy') || $el.attr('data-original'));
    });
  }

  return Array.from(byKey.values(), (v) => v.url).slice(0, MAX_PHOTOS);
}
