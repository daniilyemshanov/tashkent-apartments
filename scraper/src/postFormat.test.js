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
} from './postFormat.js';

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
  assert.ok(caption.includes('🏷️ Продажа · 3-комн · 80 м²'));
  assert.ok(caption.includes('💰 $119 600 ($1 495/м²)'));
  assert.ok(caption.includes('🏠 5/16 эт. · новостройка · кирпичный · евроремонт · с мебелью · техника (кондиционер) · торг'));
  assert.ok(caption.includes('📍 Мирабадский · ЖК NRG Oybek · м. Ойбек'));
  assert.ok(caption.includes('#продажа #квартира #3комн #Мирабадский'));
  assert.ok(caption.includes('📝 Светлая квартира с евроремонтом'));
  assert.ok(!caption.includes('https://olx.uz/spam'));
  assert.ok(!caption.includes('#хештег'));
  assert.ok(caption.includes('👤 Азиз (собственник)'));
  assert.ok(caption.includes('📞 +998 90 123 45 67'));
  assert.ok(caption.includes('🔗 https://www.olx.uz/d/obyavlenie/123.html'));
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

  assert.ok(caption.includes('🔑 Аренда · Койко-место (для студенток)'));
  assert.ok(!caption.includes('🔑 Аренда · Дом'));
  assert.ok(caption.includes('💰 от 750 тыс. до 1 млн сум'));
  assert.ok(caption.includes('📍 Чиланзарский · Nizomiy universiteti'));
  assert.ok(caption.includes('#аренда #подселение #Чиланзарский'));
  assert.ok(caption.includes('📝 есть свободные места'));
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
