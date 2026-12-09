// Площадь и количество комнат из текста объявления — бесплатная
// замена тому, что раньше доставала только ИИ-классификация
// (classify.js), которая сейчас отключена (см. USE_AI_CLASSIFICATION
// в run.js). Без этого поля area/rooms в базе всегда оставались
// пустыми, а значит расчёт цены за м² был бы
// невозможен — это тот самый недостающий кусок.

// "65 м²", "65м2", "65 кв.м", "65 кв. м.", "65 m2" — площадь почти
// всегда указывается сразу после числа с одним из этих маркеров.
// Число может быть дробным ("64.5 м²" / "64,5 м²").
const AREA_RE = /(\d{1,4}(?:[.,]\d{1,2})?)\s*(?:кв\.?\s*м\.?|kv\.?\s*m\.?|кв(?![а-яё])|kv\b|м\s?²|m\s?²|m2|sq\.?\s?m)/i;

// "3-комнатная", "3-х комнатную", "3 комн.", "3-комн", "3 xonali", "3 хонали"
// (?<![\/\d]) защищает от захвата этажности из формул вроде "2/9 xonali" или "5/2/9 xonali"
const TRIPLE_RFT_RE = /(?<![\d/])(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{1,2})(?![\d/])/;
const ROOMS_RE = /(?<![\/\d])(\d{1,2})[\s-]*(?:х[\s-]*)?(?:комн|xona(?:li)?|хона(?:ли)?)/i;

/**
 * @param {string|null|undefined} text
 * @returns {number|null} площадь в м², или null, если не нашли/значение неправдоподобное
 */
export function parseArea(text) {
  if (!text) return null;
  const m = text.match(AREA_RE);
  if (!m) return null;
  const value = Number(m[1].replace(',', '.'));
  // Верхняя граница с запасом — самая большая коммерция/дом в Ташкенте
  // тоже укладывается в 2000 м², а выше — почти наверняка ошибка
  // распознавания (например, площадь участка спутали с домом).
  return Number.isFinite(value) && value > 0 && value < 2000 ? value : null;
}

/**
 * @param {string|null|undefined} text
 * @returns {number|null} количество комнат, или null, если не нашли/значение неправдоподобное
 */
export function parseRooms(text) {
  if (!text) return null;
  const triple = String(text).match(TRIPLE_RFT_RE);
  if (triple) {
    const [r, f, tot] = [Number(triple[1]), Number(triple[2]), Number(triple[3])];
    if (r >= 1 && r <= 10 && f >= 1 && f <= tot && tot <= 60) return r;
  }
  const m = String(text).match(ROOMS_RE);
  if (!m) return null;
  const value = Number(m[1]);
  return Number.isFinite(value) && value > 0 && value <= 20 ? value : null;
}
