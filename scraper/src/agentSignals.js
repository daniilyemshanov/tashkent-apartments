// Проверка текста объявления (заголовок + описание) на слова, которые
// частник практически никогда не пишет о себе, а агентство/риелтор —
// сплошь и рядом (RU + UZ).

const AGENT_KEYWORDS_RE =
  /риэлтор|риелтор|риелторск|realtor|агентств|агенство|real\s*estate|брокер|broker|маклер|подбор\s+(?:жилья|квартир|недвижимост)|показ(?:ы)?\s+по\s+записи|в\s+наличии\s+\d+\s+вариант|варианты\s+в\s+базе|наша\s+компания|услуги\s+агентств|estate\s*agency|rieltor|riyelter|rieltorlik|makler|agentlik|agentligi|ko['’]?chmas\s+mulk\s+agent|xizmat\s+haqi|ofisimiz/i;

// "комиссия" / "komissiya" без "без комиссии" / "komissiyasiz"
const COMMISSION_RE = /комисси|komissiy/i;
const NO_COMMISSION_RE = /без\s+комисси|komissiyasiz|vositasiz/i;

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
  return null;
}
