import test from 'node:test';
import assert from 'node:assert/strict';
import * as cheerio from 'cheerio';
import {
  extractRealtingDescription,
  extractRealtingLocation,
  extractRealtingParams,
  extractRealtingPrice,
  sanitizeRealtingDescription,
} from './scrapers/realting.js';
import { parsePrice } from './priceParser.js';
import { parseParams } from './postFormat.js';
import { detectDistrict } from './districtDetector.js';

test('sanitizeRealtingDescription clears cookie banner texts', () => {
  const cookieText =
    'Помогают нам улучшить производительность сайта, ваш опыт использования сайта и аналитику. ' +
    'Информация о cookies агрегатируется для статистических показателей использования сайта и идентификации пользователей.';
  assert.equal(sanitizeRealtingDescription(cookieText), '');
  assert.equal(sanitizeRealtingDescription('Срочно продаётся 3-комн квартира, евроремонт.'), 'Срочно продаётся 3-комн квартира, евроремонт.');
});

test('extractRealtingDescription ignores cookie banner and modals, picks real card description', () => {
  const html = `
    <html>
      <body>
        <div class="cookie-modal">
          <div class="cookie-description">
            Помогают нам улучшить производительность сайта, ваш опыт использования сайта. Информация cookies агрегатируется.
          </div>
        </div>
        <main class="property-card">
          <div itemprop="description">
            Продаётся уютная 3-комнатная квартира на 5 этаже с евроремонтом, мебелью и техникой.
          </div>
        </main>
        <footer>
          <div class="footer-description">Не является публичной офертой, статистических показателей использования сайта.</div>
        </footer>
      </body>
    </html>
  `;
  const $ = cheerio.load(html);
  assert.equal(
    extractRealtingDescription($),
    'Продаётся уютная 3-комнатная квартира на 5 этаже с евроремонтом, мебелью и техникой.'
  );
});

test('extractRealtingDescription returns empty string when only cookie banner exists', () => {
  const html = `
    <html>
      <body>
        <div class="cookie-banner">
          <p>Помогают нам улучшить производительность сайта, ваш опыт использования сайта, cookies агрегатируется для идентификации пользователей.</p>
        </div>
      </body>
    </html>
  `;
  const $ = cheerio.load(html);
  assert.equal(extractRealtingDescription($), '');
});

test('extractRealtingLocation extracts coords, sorted metros, and resolves district for real address', () => {
  const html = `
    <html>
      <head>
        <script>var LOCATION_YANDEX_MAP={"center":[69.2825,41.3121],"zoom":15};</script>
      </head>
      <body>
        <div id="blockAddress">
          <ul>
            <li><div class="lh-small"><div>Страна</div><div>Узбекистан</div></div></li>
            <li><div class="lh-small"><div>Город</div><div>Ташкент</div></div></li>
            <li><div class="lh-small"><div>Метро</div><div>Abdulla Qodirii (~ 900 м)</div></div></li>
            <li><div class="lh-small"><div>Метро</div><div>Amir Temur Xiyoboni (~ 500 м)</div></div></li>
            <li><div class="lh-small"><div>Метро</div><div>Mustaqilliq Maidoni (~ 800 м)</div></div></li>
            <li><div class="lh-small"><div>Метро</div><div>Yunus Rajabiy (~ 500 м)</div></div></li>
          </ul>
        </div>
        <div id="blockMap">
          <div class="address mb-sm">Узбекистан, Ташкент, ул. Амира Темура, 15</div>
        </div>
      </body>
    </html>
  `;
  const $ = cheerio.load(html);
  const loc = extractRealtingLocation($, html);
  assert.equal(loc.isCityPlaceholder, false);
  assert.deepEqual(loc.coords, { lat: 41.3121, lng: 69.2825 });
  assert.equal(loc.metros.length, 4);
  assert.equal(loc.nearestMetro.name, 'Amir Temur Xiyoboni');
  assert.equal(loc.nearestMetro.distanceMeters, 500);
  assert.match(loc.address, /метро Amir Temur Xiyoboni/);
  assert.equal(detectDistrict({ title: 'Квартира', address: loc.address }), 'Юнусабадский');
  assert.equal(detectDistrict({ title: 'Квартира', address: 'метро Abdulla Qodirii' }), 'Юнусабадский');
  assert.equal(detectDistrict({ title: 'Квартира', address: 'метро Mustaqilliq Maidoni' }), 'Юнусабадский');
});

test('extractRealtingLocation ignores default Tashkent city-center placeholder (zoom <= 11)', () => {
  const html = `
    <html>
      <head>
        <script>var LOCATION_YANDEX_MAP={"center":[69.2787079,41.3123363],"zoom":11};</script>
      </head>
      <body>
        <div id="blockAddress">
          <ul>
            <li><div class="lh-small"><div>Страна</div><div>Узбекистан</div></div></li>
            <li><div class="lh-small"><div>Город</div><div>Ташкент</div></div></li>
            <li><div class="lh-small"><div>Метро</div><div>Amir Temur Xiyoboni (~ 500 м)</div></div></li>
          </ul>
        </div>
        <div id="blockMap">
          <div class="address mb-sm">Узбекистан, Ташкент</div>
        </div>
      </body>
    </html>
  `;
  const $ = cheerio.load(html);
  const loc = extractRealtingLocation($, html);
  assert.equal(loc.isCityPlaceholder, true);
  assert.equal(loc.coords, null);
  assert.deepEqual(loc.metros, []);
  assert.equal(loc.address, '');
});

test('extractRealtingParams extracts area, floor, floorsTotal, and yearBuilt for parseParams', () => {
  const html = `
    <html>
      <body>
        <div id="blockAddress">
          <div class="tags-block">
            <ul><li><div class="lh-small"><div>Город</div><div>Ташкент</div></div></li></ul>
          </div>
        </div>
        <div class="tags-block">
          <h3>Параметры квартиры</h3>
          <ul>
            <li><div class="lh-small"><div>Цена за м²</div><div>$1 000/м²</div></div></li>
            <li><div class="lh-small"><div>Этаж</div><div>5</div></div></li>
            <li><div class="lh-small"><div>Количество комнат</div><div>3</div></div></li>
            <li><div class="lh-small"><div>Общая площадь</div><div>65 м²</div></div></li>
          </ul>
        </div>
        <div class="tags-block">
          <h3>Параметры здания</h3>
          <ul>
            <li><div class="lh-small"><div>Год сдачи</div><div>2018</div></div></li>
            <li><div class="lh-small"><div>Количество этажей</div><div>5</div></div></li>
          </ul>
        </div>
      </body>
    </html>
  `;
  const $ = cheerio.load(html);
  const paramsText = extractRealtingParams($);
  assert.match(paramsText, /Общая площадь: 65 м²/);
  assert.match(paramsText, /Этаж: 5/);
  assert.match(paramsText, /Количество этажей: 5/);
  assert.match(paramsText, /Год сдачи: 2018/);

  const parsed = parseParams(paramsText);
  assert.equal(parsed.area, 65);
  assert.equal(parsed.floor, 5);
  assert.equal(parsed.floorsTotal, 5);
  assert.equal(parsed.rooms, 3);
});

test('extractRealtingPrice prefers total price over per-sqm and parsePrice scales млн/млрд', () => {
  const htmlBoth = `
    <div class="price last-mb-0">
      <div class="price-item" data-price-UZS="121,14 млрд сум" data-price-USD="$10,00 млн">$10,00 млн</div>
      <div class="price-item color-gray fw-base fs-medium" data-price-USD="$2 500/м²">$2 500/м²</div>
    </div>
  `;
  const $both = cheerio.load(htmlBoth);
  const totalRaw = extractRealtingPrice($both);
  assert.equal(totalRaw, '$10,00 млн');
  assert.deepEqual(parsePrice(totalRaw), { value: 10000000, currency: 'USD', perUnit: null });
  assert.deepEqual(parsePrice('$1,65 млн'), { value: 1650000, currency: 'USD', perUnit: null });

  const htmlPerSqmOnly = `
    <div class="price last-mb-0">
      <div class="price-item color-gray fw-base fs-medium" data-price-USD="$1 000/м²">$1 000/м²</div>
    </div>
  `;
  const $perSqm = cheerio.load(htmlPerSqmOnly);
  const perSqmRaw = extractRealtingPrice($perSqm);
  assert.equal(perSqmRaw, '$1 000/м²');
  assert.deepEqual(parsePrice(perSqmRaw), { value: 1000, currency: 'USD', perUnit: 'sqm' });
});

test('extractRealtingLocation rejects Yangiyul coords outside Tashkent polygons and keeps real Tashkent coords without text override', async () => {
  const { resolvePreciseCoordsAsync } = await import('./districtDetector.js');
  const { buildPostCaption } = await import('./postFormat.js');

  const yangiyulHtml = `
    <html>
      <head>
        <script>var LOCATION_YANDEX_MAP={"center":[69.0500,41.1167],"zoom":14};</script>
      </head>
      <body>
        <div id="blockAddress">
          <ul>
            <li><div class="lh-small"><div>Страна</div><div>Узбекистан</div></div></li>
            <li><div class="lh-small"><div>Город</div><div>Ташкент</div></div></li>
          </ul>
        </div>
        <div id="blockMap">
          <div class="address mb-sm">Узбекистан, Ташкент</div>
        </div>
      </body>
    </html>
  `;
  const $yangiyul = cheerio.load(yangiyulHtml);
  const yangiyulLoc = extractRealtingLocation($yangiyul, yangiyulHtml);
  assert.equal(yangiyulLoc.isOutsideTashkent, true);
  assert.equal(yangiyulLoc.locationDistrict, null);
  assert.deepEqual(yangiyulLoc.metros, []);
  assert.equal(yangiyulLoc.address, '');

  // Реальные координаты внутри Ташкента не перезаписываются текстовым геокодингом
  const realCoordsRes = await resolvePreciseCoordsAsync({
    title: 'Квартира 3 комнаты в Ташкент, Узбекистан',
    address: 'Узбекистан, Ташкент',
    geo_coords: { lat: 41.3121, lng: 69.2825 },
  });
  assert.deepEqual(realCoordsRes, {
    lat: 41.3121,
    lng: 69.2825,
    precision: 'exact',
    matchedLabel: null,
  });

  // Пост с голым «Ташкент, Узбекистан» не получает метро Пахтакор и карту по ориентиру
  const caption = buildPostCaption({
    title: 'Коммерческое помещение 95 м² в Ташкент, Узбекистан',
    price: '$500',
    deal_type: 'rent',
    property_type: 'commercial',
  });
  assert.doesNotMatch(caption, /Пахтакор/);
  assert.doesNotMatch(caption, /до м\./);
});
