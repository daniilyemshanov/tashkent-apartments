// Проверка текста объявления (заголовок + описание) на слова, которые
// частник практически никогда не пишет о себе, а агентство/риелтор —
// сплошь и рядом (RU + UZ).

const AGENT_KEYWORDS_RE =
  /риэлтор|риелтор|риелторск|realtor|агентств|агенство|real\s*estate|брокер|broker|маклер|подбор\s+(?:жилья|квартир|недвижимост)|показ(?:ы)?\s+по\s+записи|в\s+наличии\s+\d+\s+вариант|варианты\s+в\s+базе|наша\s+компания|услуги\s+агентств|estate\s*agency|rieltor|riyelter|rieltorlik|makler|agentlik|agentligi|ko['’]?chmas\s+mulk\s+agent|xizmat\s+haqi|ofisimiz/i;

// "комиссия" / "komissiya" без "без комиссии" / "komissiyasiz"
const COMMISSION_RE = /комисси|komissiy/i;
const NO_COMMISSION_RE = /без\s+комисси|komissiyasiz|vositasiz/i;

// Явное агентское употребление слова "посредник" (без "без посредников" / "не посредник")
const MEDIATOR_AGENT_RE =
  /(?:услуги|комисси[яи])\s+посредника|(?<![\p{L}\p{N}])(?:я|мы)\s+посредник(?![\p{L}\p{N}])|от\s+посредника/iu;
const NO_MEDIATOR_RE = /(?:без|не)\s+посредник/i;

const PHONE_IN_TEXT_RE =
  /(?:\+?998[\s\-]?\d{2}[\s\-]?\d{3}[\s\-]?\d{2}[\s\-]?\d{2}|(?<![\d])(?:90|91|93|94|95|97|98|99|33|50|77|88)[\s\-]?\d{3}[\s\-]?\d{2}[\s\-]?\d{2}(?![\d]))/g;

export function extractUniquePhones(text) {
  const set = new Set();
  for (const m of String(text || '').matchAll(PHONE_IN_TEXT_RE)) {
    const digits = m[0].replace(/\D/g, '').slice(-9);
    if (digits.length === 9) set.add(digits);
  }
  return set;
}

/**
 * @param {string|null|undefined} text
 * @returns {string|null} найденное слово-сигнал или null, если ничего не нашли
 */
export function findAgentTextSignal(text) {
  if (!text) return null;
  const t = text.toLowerCase();
  const m = t.match(AGENT_KEYWORDS_RE);
  if (m) return m[0];
  if (COMMISSION_RE.test(t) && !NO_COMMISSION_RE.test(t)) return 'комиссия';
  if (MEDIATOR_AGENT_RE.test(t) && !NO_MEDIATOR_RE.test(t)) return 'услуги посредника';
  if (extractUniquePhones(text).size >= 3) return '3+ телефонов в тексте';
  return null;
}
