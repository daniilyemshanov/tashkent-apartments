// Одноразовый скрипт: вытягивает реальные административные границы 12 районов Ташкента
// из OpenStreetMap (Overpass API), упрощает полигоны алгоритмом Douglas-Peucker
// и сохраняет в scraper/src/data/tashkent_districts.geojson с каноническими именами.
//
// Запуск из корня репозитория:
//   node scraper/scripts/fetchTashkentGeojson.js

import { writeFileSync } from 'node:fs';
import { normalizeDistrict } from '../src/districts.js';

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

const QUERY = `
[out:json][timeout:60];
(
  relation["boundary"="administrative"]["name:ru"~"район"](41.10,69.05,41.48,69.50);
  relation["boundary"="administrative"]["name"~"tumani"](41.10,69.05,41.48,69.50);
);
out geom;
`;

function perpDist(pt, lineStart, lineEnd) {
  const [x, y] = pt;
  const [x1, y1] = lineStart;
  const [x2, y2] = lineEnd;
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) return Math.hypot(x - x1, y - y1);
  const t = ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy);
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return Math.hypot(x - projX, y - projY);
}

function douglasPeucker(points, epsilon) {
  if (points.length <= 2) return points;
  let maxDist = 0;
  let index = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const d = perpDist(points[i], points[0], points[points.length - 1]);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }
  if (maxDist > epsilon) {
    const left = douglasPeucker(points.slice(0, index + 1), epsilon);
    const right = douglasPeucker(points.slice(index), epsilon);
    return left.slice(0, -1).concat(right);
  }
  return [points[0], points[points.length - 1]];
}

function roundCoord([lng, lat]) {
  return [Math.round(lng * 100000) / 100000, Math.round(lat * 100000) / 100000];
}

function stitchRings(wayGeometries) {
  const segments = wayGeometries
    .filter((g) => Array.isArray(g) && g.length >= 2)
    .map((g) => g.map((p) => [p.lon, p.lat]));

  const rings = [];
  const used = new Set();
  const key = (pt) => `${pt[0].toFixed(6)},${pt[1].toFixed(6)}`;

  for (let i = 0; i < segments.length; i++) {
    if (used.has(i)) continue;
    used.add(i);
    let ring = [...segments[i]];

    let changed = true;
    while (changed && key(ring[0]) !== key(ring[ring.length - 1])) {
      changed = false;
      const tailKey = key(ring[ring.length - 1]);
      for (let j = 0; j < segments.length; j++) {
        if (used.has(j)) continue;
        const seg = segments[j];
        if (key(seg[0]) === tailKey) {
          ring = ring.concat(seg.slice(1));
          used.add(j);
          changed = true;
          break;
        }
        if (key(seg[seg.length - 1]) === tailKey) {
          ring = ring.concat([...seg].reverse().slice(1));
          used.add(j);
          changed = true;
          break;
        }
      }
    }

    if (key(ring[0]) !== key(ring[ring.length - 1])) {
      ring.push(ring[0]);
    }
    const simplified = douglasPeucker(ring, 0.0005).map(roundCoord);
    if (simplified.length >= 4) {
      if (simplified[0][0] !== simplified[simplified.length - 1][0] || simplified[0][1] !== simplified[simplified.length - 1][1]) {
        simplified.push(simplified[0]);
      }
      rings.push(simplified);
    }
  }
  return rings;
}

const DISTRICT_QUERIES = [
  { canonical: 'Алмазарский', queries: ['Алмазарский район, Ташкент', 'Olmazor tumani, Toshkent'] },
  { canonical: 'Бектемирский', queries: ['Бектемирский район, Ташкент', 'Bektemir tumani, Toshkent'] },
  { canonical: 'Мирабадский', queries: ['Мирабадский район, Ташкент', 'Mirobod tumani, Toshkent'] },
  { canonical: 'Мирзо-Улугбекский', queries: ['Мирзо-Улугбекский район, Ташкент', 'Mirzo Ulugbek tumani, Toshkent'] },
  { canonical: 'Сергелийский', queries: ['Сергелийский район, Ташкент', 'Sergeli tumani, Toshkent'] },
  { canonical: 'Учтепинский', queries: ['Учтепинский район, Ташкент', 'Uchtepa tumani, Toshkent'] },
  { canonical: 'Чиланзарский', queries: ['Чиланзарский район, Ташкент', 'Chilonzor tumani, Toshkent'] },
  { canonical: 'Шайхантахурский', queries: ['Шайхантахурский район, Ташкент', 'Shayxontohur tumani, Toshkent', 'Shaykhontokhur, Tashkent'] },
  { canonical: 'Юнусабадский', queries: ['Юнусабадский район, Ташкент', 'Yunusobod tumani, Toshkent'] },
  { canonical: 'Яккасарайский', queries: ['Яккасарайский район, Ташкент', 'Yakkasaroy tumani, Toshkent'] },
  { canonical: 'Янгихаётский', queries: ['Янгихаётский район, Ташкент', 'Yangihayot tumani, Toshkent'] },
  { canonical: 'Яшнабадский', queries: ['Яшнабадский район, Ташкент', 'Yashnobod tumani, Toshkent'] },
];

function simplifyRing(ring, epsilon = 0.0005) {
  const simplified = douglasPeucker(ring, epsilon).map(roundCoord);
  if (simplified.length < 4) return ring.map(roundCoord);
  if (simplified[0][0] !== simplified[simplified.length - 1][0] || simplified[0][1] !== simplified[simplified.length - 1][1]) {
    simplified.push(simplified[0]);
  }
  return simplified;
}

function simplifyGeometry(geom) {
  if (geom.type === 'Polygon') {
    return {
      type: 'Polygon',
      coordinates: geom.coordinates.map((ring) => simplifyRing(ring)),
    };
  }
  if (geom.type === 'MultiPolygon') {
    return {
      type: 'MultiPolygon',
      coordinates: geom.coordinates.map((poly) => poly.map((ring) => simplifyRing(ring))),
    };
  }
  return null;
}

async function fetchNominatimDistrict({ canonical, queries }) {
  for (const q of queries) {
    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=json&polygon_geojson=1&limit=5`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'TashkentApartmentsScraper/1.0 (https://github.com/tashkent-apartments)' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} для ${canonical}`);
    const items = await res.json();
    const match = items.find(
      (it) =>
        it.geojson &&
        (it.geojson.type === 'Polygon' || it.geojson.type === 'MultiPolygon') &&
        (it.class === 'boundary' || it.type === 'administrative' || items.length === 1)
    ) || items.find((it) => it.geojson && (it.geojson.type === 'Polygon' || it.geojson.type === 'MultiPolygon'));
    if (match) return simplifyGeometry(match.geojson);
    await new Promise((r) => setTimeout(r, 1100));
  }
  throw new Error(`Полигон не найден в Nominatim для ${canonical}`);
}

async function main() {
  const features = [];
  for (const entry of DISTRICT_QUERIES) {
    const geometry = await fetchNominatimDistrict(entry);
    const pts = geometry.type === 'Polygon' ? geometry.coordinates[0].length : geometry.coordinates[0][0].length;
    console.log(`  - ${entry.canonical}: ${geometry.type}, точек в основном контуре: ${pts}`);
    features.push({
      type: 'Feature',
      properties: { name: normalizeDistrict(entry.canonical) },
      geometry,
    });
    await new Promise((r) => setTimeout(r, 1100)); // Nominatim rate limit: 1 req/sec
  }

  const outPath = new URL('../src/data/tashkent_districts.geojson', import.meta.url);
  const json = JSON.stringify({ type: 'FeatureCollection', features });
  writeFileSync(outPath, json, 'utf8');
  console.log(`Сохранено ${(json.length / 1024).toFixed(1)} КБ в ${outPath.pathname}`);
}

main().catch((err) => {
  console.error('Сбой:', err.message);
  process.exit(1);
});
