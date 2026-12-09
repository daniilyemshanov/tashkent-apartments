import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pointInTashkentPolygons, normalizeUzGeoText } from '../districtDetector.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.resolve(__dirname, '../data/tashkentGazetteer.json');

const BBOX = '41.16,69.10,41.41,69.42';
const MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

const STOP_WORDS = new Set([
  'парк', 'сад', 'мир', 'дом', 'центр', 'рынок', 'базар', 'школа', 'улица',
  'махалля', 'метро', 'канал', 'мост', 'новая', 'новый', 'юг', 'север',
  'восток', 'запад', 'дружба', 'солнце', 'ташкент', 'узбекистан', 'город',
  'район', 'блок', 'корпус', 'офис', 'магазин', 'булочная', 'аптека',
  'bog', 'uy', 'bozor', 'maktab', 'kocha', 'kochasi', 'mahalla', 'markaz',
  'toshkent', 'park', 'dom', 'street', 'avenue', 'road', 'square', 'city',
  'bank', 'cafe', 'hotel', 'bar', 'shop', 'market', 'mall', 'sport',
]);

const QUERIES = [
  // 1. Жилые комплексы, массивы, кварталы, махалли
  `[out:json][timeout:60];(nwr["place"~"^(suburb|quarter|neighbourhood)$"]["name"](${BBOX});nwr["landuse"="residential"]["name"](${BBOX});nwr["building"="apartments"]["name"](${BBOX}););out center tags;`,
  // 2. Улицы и проспекты
  `[out:json][timeout:60];(way["highway"~"^(primary|secondary|tertiary|residential|trunk)$"]["name"](${BBOX}););out center tags;`,
  // 3. Знаковые ориентиры (базары, ТРЦ, парки, вузы, вокзалы, аэропорт)
  `[out:json][timeout:60];(nwr["amenity"="marketplace"]["name"](${BBOX});nwr["shop"="mall"]["name"](${BBOX});nwr["leisure"="park"]["name"](${BBOX});nwr["amenity"="university"]["name"](${BBOX});nwr["railway"="station"]["name"](${BBOX});nwr["aeroway"="aerodrome"]["name"](${BBOX}););out center tags;`,
];

function isAllowedShortName(norm) {
  return /^(?:ts|c|ц)[\s-]?\d{1,2}$/i.test(norm) || norm === 'ttz' || norm === 'ттз';
}

function cleanName(raw) {
  return String(raw || '')
    .replace(/[«»"'`]/g, '')
    .replace(/^(?:улица|ул\.?|проспект|пр-т|шоссе|переулок|пер\.?|тупик|массив|жк|махалля|мфй)\s+/i, '')
    .replace(/\s+(?:ko['’`ʻ]?chasi|shoh\s+ko['’`ʻ]?chasi|prospekti|massivi|mahallasi|mfy)$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isValidEntryName(name) {
  const norm = normalizeUzGeoText(name);
  if (!norm) return false;
  if (norm.length < 4 && !isAllowedShortName(norm)) return false;
  if (/^\d+$/.test(norm)) return false;
  if (STOP_WORDS.has(norm)) return false;
  const words = norm.split(' ');
  if (words.length === 1 && STOP_WORDS.has(words[0])) return false;
  return true;
}

function classifyType(tags) {
  if (tags.building === 'apartments' || tags.landuse === 'residential') return 'zhk';
  if (tags.place) return 'area';
  if (tags.highway) return 'street';
  return 'poi';
}

async function fetchOverpassQuery(query) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    for (const mirror of MIRRORS) {
      try {
        console.log(`[gazetteer] querying ${mirror} (attempt ${attempt})...`);
        const res = await fetch(mirror, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body: `data=${encodeURIComponent(query)}`,
          signal: AbortSignal.timeout(65000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (!json?.elements?.length) {
          throw new Error(`empty elements (remark: ${json?.remark || 'none'})`);
        }
        return json.elements;
      } catch (err) {
        lastErr = err;
        console.warn(`[gazetteer] ${mirror} failed: ${err.message}`);
      }
    }
    await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
  throw lastErr || new Error('All Overpass mirrors failed');
}

async function fetchOverpass() {
  const all = [];
  for (let i = 0; i < QUERIES.length; i++) {
    console.log(`[gazetteer] fetching batch ${i + 1}/${QUERIES.length}...`);
    const els = await fetchOverpassQuery(QUERIES[i]);
    all.push(...els);
  }
  return { elements: all };
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

async function main() {
  const data = await fetchOverpass();
  const elements = data?.elements || [];
  console.log(`[gazetteer] raw OSM elements: ${elements.length}`);

  const grouped = new Map(); // `${t}|${d}|${normName}` -> { n, aliases: Set, lats: [], lngs: [], d, t }

  for (const el of elements) {
    const tags = el.tags || {};
    const lat = Number(el.lat ?? el.center?.lat);
    const lng = Number(el.lon ?? el.center?.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

    const district = pointInTashkentPolygons(lat, lng);
    if (!district) continue; // выкидываем всё вне 12 полигонов Ташкента

    const rawNames = [tags['name:ru'], tags.name, tags['name:uz'], tags.old_name, tags.alt_name]
      .flatMap((v) => String(v || '').split(/[;,]/))
      .map((s) => s.trim())
      .filter(Boolean);

    if (rawNames.length === 0) continue;
    const primary = cleanName(tags['name:ru'] || tags.name || rawNames[0]);
    if (!isValidEntryName(primary)) continue;

    const type = classifyType(tags);
    const key = `${type}|${district}|${normalizeUzGeoText(primary)}`;
    let bucket = grouped.get(key);
    if (!bucket) {
      bucket = { n: primary, aliases: new Set(), lats: [], lngs: [], d: district, t: type };
      grouped.set(key, bucket);
    }
    bucket.lats.push(lat);
    bucket.lngs.push(lng);
    for (const rn of rawNames) {
      const cleaned = cleanName(rn);
      if (isValidEntryName(cleaned)) {
        bucket.aliases.add(normalizeUzGeoText(cleaned));
      }
      const rawNorm = normalizeUzGeoText(rn);
      if (rawNorm && rawNorm !== normalizeUzGeoText(cleaned) && isValidEntryName(rn)) {
        bucket.aliases.add(rawNorm);
      }
    }
  }

  const result = [];
  for (const b of grouped.values()) {
    const normPrimary = normalizeUzGeoText(b.n);
    b.aliases.delete(normPrimary);
    const entry = {
      n: b.n,
      a: [...b.aliases].slice(0, 6),
      lat: Math.round(median(b.lats) * 10000) / 10000,
      lng: Math.round(median(b.lngs) * 10000) / 10000,
      d: b.d,
      t: b.t,
    };
    result.push(entry);
  }

  // Сортируем: zhk -> area -> poi -> street, затем по длине имени (длинные первыми)
  const order = { zhk: 0, area: 1, poi: 2, street: 3 };
  result.sort((a, b) => (order[a.t] - order[b.t]) || (b.n.length - a.n.length));

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(result));
  console.log(`[gazetteer] saved ${result.length} unique entries to ${OUT_PATH}`);
}

main().catch((err) => {
  console.error('[gazetteer] failed:', err);
  process.exit(1);
});
