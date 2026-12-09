import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArea, parseRooms } from './listingDetails.js';
import {
  parseFloors,
  parseParams,
  extractCompactSpecs,
  cleanDescription,
  buildPostCaption,
  detectRentFormat,
  extractPriceRangeFromText,
  extractLandmarkHint,
  translateUzDescription,
  collectPhotos,
  computeMarketDealBadge,
  parseRooms as parseRoomsPost,
} from './postFormat.js';
import { parseRooms as parseRoomsDetails } from './listingDetails.js';
import { parsePrice } from './priceParser.js';
import { detectDistrict, resolvePreciseCoords } from './districtDetector.js';
import { validateRenderedCaption } from './postSanity.js';

test('parseRooms and parseArea handle RU and UZ formats', () => {
  assert.equal(parseRooms('3-комнатная квартира на Юнусабаде'), 3);
  assert.equal(parseRooms('2 xonali kvartira Chilonzorda'), 2);
  assert.equal(parseRooms('4 хонали уй сотилади'), 4);

  assert.equal(parseArea('Площадь 80 м²'), 80);
  assert.equal(parseArea('65,5 kv.m, новостройка'), 65.5);
  assert.equal(parseArea('72 кв'), 72);
});

test('parseFloors and parseParams extract floor, total floors, and sub-areas', () => {
  assert.deepEqual(parseFloors('3/5/9 Юнусабад'), { floor: 5, floorsTotal: 9, rooms: 3 });
  assert.deepEqual(parseFloors('5/16 эт., евроремонт'), { floor: 5, floorsTotal: 16 });

  const p = parseParams('Этаж: 3\nЭтажность: 9\nОбщая площадь: 78 м²\nЖилая площадь: 48 м²\nПлощадь кухни: 12 м²');
  assert.deepEqual(p, {
    floor: 3,
    floorsTotal: 9,
    rooms: null,
    area: 78,
    livingArea: 48,
    kitchenArea: 12,
  });
});

test('extractCompactSpecs extracts only present attributes without inventing missing ones', () => {
  const specs = extractCompactSpecs({
    deal_type: 'sale',
    market_segment: 'new_build',
    title: '3-комн, кирпичный дом, евроремонт',
    raw_text: 'С мебелью, кондиционер, стиральная машина. Срочно, торг уместен, возможна ипотека.',
  });
  assert.deepEqual(specs, [
    'новостройка',
    'кирпич',
    'евроремонт',
    'с мебелью',
    'техника (кондиционер, стиралка)',
    'срочно',
    'торг',
    'ипотека',
  ]);

  assert.deepEqual(extractCompactSpecs({ title: 'Квартира', raw_text: '' }), []);
});

test('buildPostCaption formats clean scannable Telegram post within 1024 chars', () => {
  const caption = buildPostCaption({
    deal_type: 'sale',
    property_type: 'apartment',
    market_segment: 'new_build',
    rooms: 3,
    area: 80,
    price_value: 119600,
    price_currency: 'USD',
    district: 'Мирабадский',
    title: 'Продаётся 3-комн квартира в ЖК NRG Oybek',
    params_text: 'Этаж: 5\nЭтажность: 16\nТип строения: Кирпичный',
    raw_text:
      'Светлая квартира с евроремонтом, с мебелью и кондиционером. Торг уместен. ' +
      'Звоните +998 90 123 45 67 https://olx.uz/spam #хештег',
    seller_name: 'Азиз',
    label_kind: 'owner',
    phone: '+99 890 1234567',
    url: 'https://www.olx.uz/d/obyavlenie/123.html',
  });

  assert.ok(caption.length <= 1024);
  assert.ok(caption.includes('<b>Продажа · 3-комн · 80 м² · 5/16 эт.</b>'));
  assert.ok(caption.includes('<b>$119 600</b> · $1 495/м²'));
  assert.ok(!caption.includes('сум'));
  assert.ok(caption.includes('• Новостройка · кирпичный · евроремонт'));
  assert.ok(caption.includes('• С мебелью · техника (кондиционер) · торг'));
  assert.ok(caption.includes('📍 Мирабадский · ЖК NRG Oybek · м. Ойбек'));
  assert.ok(caption.includes('<blockquote expandable>Светлая квартира с евроремонтом'));
  assert.ok(caption.includes('</blockquote>'));
  assert.ok(!caption.includes('https://olx.uz/spam'));
  assert.ok(!caption.includes('#хештег'));
  assert.ok(caption.includes('👤 Азиз (собственник) · 📞 +998 90 123 45 67 · <a href="https://www.olx.uz/d/obyavlenie/123.html">OLX</a>'));
  assert.ok(caption.endsWith('#продажа #3комн #Мирабадский'));
  assert.ok(!caption.includes('#квартира'));
});

test('cleanDescription strips cookie banner and Realting boilerplate', () => {
  assert.equal(
    cleanDescription({
      raw_text: 'Помогают нам улучшить производительность сайта, cookies агрегатируется.',
    }),
    ''
  );
});

test('buildPostCaption formats Uzbek student rent listing with price range, Mo\'ljal, and dictionary translation', () => {
  const uzText =
    "Talaba qizlar uchun ijaraga joy, joylarimiz bor. 750ming, 850ming, 1 million so'mlik variantlar bor. " +
    "Hamma sharoitlar bor, metroga yaqin. Mo'ljal: Nizomiy universiteti.";

  assert.deepEqual(detectRentFormat(uzText), { isBedspace: true, audience: 'для студенток' });

  const range = extractPriceRangeFromText(uzText);
  assert.equal(range.min, 750000);
  assert.equal(range.max, 1000000);
  assert.equal(range.label, 'от 750 тыс. до 1 млн сум');

  assert.equal(extractLandmarkHint(uzText), 'Nizomiy universiteti');

  const translated = translateUzDescription(uzText);
  assert.ok(translated.includes('для студенток'));
  assert.ok(translated.includes('место в аренду'));
  assert.ok(translated.includes('есть свободные места'));
  assert.ok(translated.includes('есть варианты по цене'));
  assert.ok(translated.includes('все удобства есть'));
  assert.ok(translated.includes('ориентир: Nizomiy universiteti'));

  const caption = buildPostCaption({
    deal_type: 'rent',
    property_type: 'house',
    price_value: 750000,
    price_currency: 'UZS',
    district: 'Чиланзарский',
    title: 'Talaba qizlar uchun ijaraga joy',
    raw_text: uzText,
    phone: '+998901112233',
    url: 'https://olx.uz/d/obyavlenie/student.html',
  });

  assert.ok(caption.includes('<b>Аренда · Койко-место (для студенток)</b>'));
  assert.ok(!caption.includes('Аренда · Дом'));
  assert.ok(caption.includes('<b>от 750 тыс. до 1 млн сум</b>'));
  assert.ok(caption.includes('📍 Чиланзарский · Nizomiy universiteti'));
  assert.ok(caption.includes('<blockquote expandable>'));
  assert.ok(caption.includes('joylarimiz bor'));
  assert.ok(caption.endsWith('#аренда #подселение #Чиланзарский'));
  assert.ok(caption.length <= 1024);
});

test('cleanDescription normalizes ALL CAPS, removes decorative spam, and falls back to structured summary on dense UZ text', () => {
  const cleaned = cleanDescription({
    raw_text: '*** === СРОЧНО ПРОДАЕТСЯ КВАРТИРА В ЖК NRG OYBEK!!! 🔥🔥🔥 --- ОТЛИЧНЫЙ РЕМОНТ!!!',
  });
  assert.ok(!cleaned.includes('***'));
  assert.ok(!cleaned.includes('==='));
  assert.ok(!cleaned.includes('🔥🔥🔥'));
  assert.ok(cleaned.includes('Срочно продается квартира в ЖК NRG'));

  // Плотный непереведённый узбекский текст → аккуратная выжимка ключевых фактов на русском
  const denseUz =
    "Ushbu xonadon barcha zamonaviy talablarga javob beradigan hududda joylashgan bo'lgani uchun oilalar bilan yashash kerak emas hamda hujjatlari qilingan.";
  const summary = translateUzDescription(denseUz, {
    deal_type: 'sale',
    property_type: 'apartment',
    rooms: 3,
    district: 'Юнусабадский',
    title: '3-комн квартира',
    raw_text: denseUz,
  });
  assert.ok(summary.startsWith('Продаётся 3-комн. квартира. Локация: Юнусабадский.'));
});

test('buildPostCaption renders rooms for houses, escapes HTML, deduplicates seller tautology, and respects 1024 limit', () => {
  const houseCaption = buildPostCaption({
    source: 'joymee',
    deal_type: 'sale',
    property_type: 'house',
    price_value: 1817000000,
    price_currency: 'UZS',
    area: 120,
    district: 'Юнусабадский',
    title: 'Uy sotiladi',
    raw_text: '6 xona, 2 qavatli, ремонт отличное,ремонтом,мебелью <script>alert(1)</script> & тепло.',
    seller_name: 'владелец',
    label_kind: 'owner',
    url: 'https://joymee.uz/ru/announcements/481033?a=1&b=2',
  });

  assert.ok(houseCaption.includes('<b>Продажа · Дом · 6-комн · 120 м²'));
  assert.match(houseCaption, /<i>\([^)]+сум\)<\/i>/);
  assert.ok(houseCaption.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; тепло.'));
  assert.ok(houseCaption.includes('ремонтом, мебелью'));
  assert.ok(houseCaption.includes('👤 Собственник · <a href="https://joymee.uz/ru/announcements/481033?a=1&amp;b=2">Joymee</a>'));
  assert.ok(!houseCaption.includes('владелец (собственник)'));
  assert.ok(houseCaption.endsWith('#продажа #дом #6комн #Юнусабадский'));

  const dupSellerCaption = buildPostCaption({
    source: 'olx',
    deal_type: 'rent',
    property_type: 'apartment',
    rooms: 2,
    price_value: 600,
    price_currency: 'USD',
    seller_name: 'Продавец Продавец',
    label_kind: 'owner',
    url: 'https://olx.uz/d/1.html',
  });
  assert.ok(dupSellerCaption.includes('👤 Собственник · <a href="https://olx.uz/d/1.html">OLX</a>'));

  const longDesc = Array.from({ length: 80 }, () => 'Большая & уютная <квартира> рядом с парком и метро.').join(' ');
  const longCaption = buildPostCaption({
    source: 'realting',
    deal_type: 'sale',
    property_type: 'apartment',
    rooms: 3,
    area: 72,
    price_value: 143081,
    price_currency: 'USD',
    district: 'Юнусабадский',
    seller_name: 'Tim Kim',
    label_kind: 'owner',
    raw_text: longDesc,
    url: 'https://realting.uz/property/123',
  });
  assert.ok(longCaption.length <= 1024);
  assert.ok(longCaption.includes('<blockquote expandable>'));
  assert.ok(longCaption.includes('</blockquote>'));
  assert.ok(longCaption.includes('👤 Tim Kim (собственник) · <a href="https://realting.uz/property/123">Realting</a>'));
});

test('collectPhotos deduplicates OLX resize and query variants keeping highest resolution', () => {
  const photos = collectPhotos({
    image_url: 'https://ireland.apollo.olxcdn.com/v1/files/abc123/image;s=644x461',
    image_urls: [
      'https://ireland.apollo.olxcdn.com/v1/files/abc123/image;s=1000x700?v=2',
      'https://ireland.apollo.olxcdn.com/v1/files/def456/image;s=644x461',
      'http://www.ireland.apollo.olxcdn.com/v1/files/def456/image;s=1000x700',
    ],
  });
  assert.equal(photos.length, 2);
  assert.ok(photos[0].includes('abc123'));
  assert.ok(photos[1].includes('def456'));
});

test('computeMarketDealBadge enforces 10-30% corridor, >= 10 analogs, and blocks shell/incomplete markers', async () => {
  process.env.SUPABASE_URL ||= 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';
  const { computeMedian } = await import('./db.js');
  assert.equal(computeMedian([1000, 1500, 2000]), 1500);
  assert.equal(computeMedian([1000, 1400, 1600, 2000]), 1500);

  const base = {
    deal_type: 'sale',
    property_type: 'apartment',
    rooms: 2,
    area: 60,
    price_value: 72000, // $1200/m2
    price_currency: 'USD',
    title: '2-комн квартира с евроремонтом',
    raw_text: 'С мебелью и техникой',
  };

  // 20% ниже медианы ($1500 -> $1200), 12 аналогов -> показываем
  const ok = computeMarketDealBadge(base, { medianUsd: 1500, count: 12 });
  assert.deepEqual(ok, { discountPct: 20, medianUsd: 1500, count: 12 });

  // < 10 аналогов -> null
  assert.equal(computeMarketDealBadge(base, { medianUsd: 1500, count: 9 }), null);

  // скидка > 30% ($2000 -> $1200 = 40%) -> null
  assert.equal(computeMarketDealBadge(base, { medianUsd: 2000, count: 15 }), null);

  // скидка < 10% ($1300 -> $1200 = 8%) -> null
  assert.equal(computeMarketDealBadge(base, { medianUsd: 1300, count: 15 }), null);

  // маркеры "коробка" / "первоначальный взнос" -> null
  assert.equal(computeMarketDealBadge({ ...base, raw_text: 'Состояние коробка' }, { medianUsd: 1500, count: 15 }), null);
  assert.equal(computeMarketDealBadge({ ...base, title: 'Первоначальный взнос 2-комн' }, { medianUsd: 1500, count: 15 }), null);
});

test('buildPostCaption renders price drop banner only for <= -3% and renders market deal badge', () => {
  const dropped = buildPostCaption({
    source: 'olx',
    deal_type: 'sale',
    property_type: 'apartment',
    rooms: 2,
    area: 60,
    price_value: 72000,
    price_currency: 'USD',
    district: 'Юнусабадский',
    last_price_change_pct: -10,
    previous_price_usd: 80000,
    market_median_info: { medianUsd: 1500, count: 14 },
    url: 'https://olx.uz/d/1.html',
  });
  assert.ok(dropped.startsWith('📉 <b>Цена снижена на 10%</b> (было $80 000)'));
  assert.ok(dropped.includes('🔥 <b>Ниже рынка на 20%</b> (медиана $1 500/м²)'));

  // Колебания курса < 3% (-2%) не должны показывать "Цена снижена"
  const minor = buildPostCaption({
    source: 'olx',
    deal_type: 'sale',
    property_type: 'apartment',
    rooms: 2,
    area: 60,
    price_value: 78400,
    price_currency: 'USD',
    last_price_change_pct: -2,
    previous_price_usd: 80000,
    url: 'https://olx.uz/d/2.html',
  });
  assert.ok(!minor.includes('Цена снижена'));
});

test('golden regression suite: Tashkent R/F/T, prices, INDEX block, HTML escaping, and validateRenderedCaption', () => {
  // 1. 5/2/9 xonali uy sotiladi — не должен давать 9-комн или калечить текст автопереводом
  const humoyunListing = {
    source: 'olx',
    deal_type: 'sale',
    property_type: 'apartment',
    rooms: 9, // даже если старый парсер сохранил 9 в БД, R/F/T исправит на 5!
    area: 110,
    price_value: 140000,
    price_currency: 'USD',
    district: detectDistrict({ title: 'Мирзо Улугбек тумани Хумоюн массивида 5/2/9 xonali uy sotiladi' }),
    title: 'Мирзо Улугбек тумани Хумоюн массивида 5/2/9 xonali uy sotiladi',
    raw_text: 'Светлая квартира: 5/2/9 xonali uy sotiladi,ремонтом,мебелью *',
    url: 'https://olx.uz/d/humoyun.html',
  };
  assert.equal(humoyunListing.district, 'Мирзо-Улугбекский');
  assert.equal(parseRoomsPost('5/2/9 xonali uy sotiladi'), 5);
  assert.equal(parseRoomsDetails('5/2/9 xonali uy sotiladi'), 5);
  assert.equal(parseRoomsPost('3/4/9'), 3);
  assert.equal(parseRoomsPost('2/1/5'), 2);
  assert.equal(parseRoomsPost('4 хона 72 кв.м'), 4);
  assert.equal(parseRoomsPost('6 xona hovli'), 6);

  const humoyunCaption = buildPostCaption(humoyunListing);
  assert.ok(humoyunCaption.includes('<b>Продажа · 5-комн · 110 м² · 2/9 эт.</b>'));
  assert.ok(humoyunCaption.includes('5/2/9 xonali uy sotiladi, ремонтом, мебелью'));
  assert.ok(!humoyunCaption.includes('/-комн'));
  assert.ok(!humoyunCaption.endsWith('*'));
  assert.deepEqual(validateRenderedCaption(humoyunCaption, humoyunListing), { ok: true, errors: [] });

  // 2. Цены: $10,00 млн, $1,65 млн, 1817,1 млн сум, $1 000/м²
  assert.deepEqual(parsePrice('$10,00 млн'), { value: 10000000, currency: 'USD', perUnit: null });
  assert.deepEqual(parsePrice('$1,65 млн'), { value: 1650000, currency: 'USD', perUnit: null });
  assert.deepEqual(parsePrice('1817,1 млн сум'), { value: 1817100000, currency: 'UZS', perUnit: null });
  assert.deepEqual(parsePrice('$1 000/м²'), { value: 1000, currency: 'USD', perUnit: 'sqm' });

  // 3. Блок "С 2" ТК INDEX — не Ц-2
  const idxCoords = resolvePreciseCoords({
    title: 'Помещение Блок "С 2" Торгового комплекса INDEX',
    district: 'Янгихаётский',
  });
  assert.equal(idxCoords.matchedLabel, 'ТК INDEX');
  assert.notEqual(idxCoords.matchedLabel, 'Ц-2');

  // 4. Спецсимволы и кривые запятые
  const xssListing = {
    source: 'realting',
    deal_type: 'sale',
    property_type: 'apartment',
    rooms: 2,
    area: 65,
    price_value: 75000,
    price_currency: 'USD',
    district: 'Юнусабадский',
    seller_name: 'Tim & "Kim"',
    label_kind: 'owner',
    raw_text: 'Уютная,светлая <script>alert(1)</script> & балкон.',
    url: 'https://realting.uz/property/1?a=1&b=2',
  };
  const xssCaption = buildPostCaption(xssListing);
  assert.ok(xssCaption.includes('Уютная, светлая &lt;script&gt;alert(1)&lt;/script&gt; &amp; балкон.'));
  assert.deepEqual(validateRenderedCaption(xssCaption, xssListing), { ok: true, errors: [] });
});
