import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  detectDistrict,
  detectByCoords,
  detectTashkentRegion,
  pointInPolygon,
  findNearestMetro,
  resolvePreciseCoords,
  resolvePreciseCoordsAsync,
  geocodeWithYandex,
  extractGeocodeQuery,
  clearYandexGeocodeCache,
  normalizeUzGeoText,
} from './districtDetector.js';
import { DISTRICTS, normalizeDistrict } from './districts.js';

test('detectDistrict resolves all 12 Tashkent districts by metro stations (RU + UZ)', () => {
  assert.equal(detectDistrict({ title: '2-комн возле метро Буюк Ипак Йули' }), 'Мирзо-Улугбекский');
  assert.equal(detectDistrict({ address: 'метро Максим Горький, 4 этаж' }), 'Мирзо-Улугбекский');
  assert.equal(detectDistrict({ title: 'Космонавтов метро рядом, 3 комн' }), 'Мирабадский');
  assert.equal(detectDistrict({ description: 'Квартира у metro Oybek, Ming orik' }), 'Мирабадский');
  assert.equal(detectDistrict({ title: 'Возле м. Новза, новостройка' }), 'Чиланзарский');
  assert.equal(detectDistrict({ address: 'metro Mirzo Ulugbek, 5/9' }), 'Чиланзарский');
  assert.equal(detectDistrict({ address: 'метро Олмазор, новостройка' }), 'Чиланзарский');
  assert.equal(detectDistrict({ title: 'Рядом метро Бодомзор, срочно' }), 'Юнусабадский');
  assert.equal(detectDistrict({ address: 'st. Minor, Turkiston' }), 'Юнусабадский');
  assert.equal(detectDistrict({ title: 'Около метро Дустлик / Машинасозлар' }), 'Яшнабадский');
  assert.equal(detectDistrict({ address: 'metro Chorsu, Tinchlik' }), 'Шайхантахурский');
  assert.equal(detectDistrict({ title: 'метро Беруни, 2/5' }), 'Шайхантахурский');
  assert.equal(detectDistrict({ title: 'Каракамыш 2/4, Медгородок' }), 'Алмазарский');
  assert.equal(detectDistrict({ title: 'Дустлик-2, Йулдош, новостройка' }), 'Янгихаётский');
  assert.equal(detectDistrict({ title: 'метро Чоштепа, Сергели' }), 'Сергелийский');
  assert.equal(detectDistrict({ title: 'метро Кипчак, Сергели' }), 'Сергелийский');
});

test('detectDistrict resolves old Soviet names, massivs, and residential complexes (ЖК)', () => {
  assert.equal(detectDistrict({ title: 'Максим Горький, Ц-1, рядом Экопарк' }), 'Мирзо-Улугбекский');
  assert.equal(detectDistrict({ title: "ЖК Assalom Do'rmon Yo'li, СамПИ" }), 'Мирзо-Улугбекский');
  assert.equal(detectDistrict({ address: 'Госпитальный базар, Узбум' }), 'Мирабадский');
  assert.equal(detectDistrict({ title: 'ЖК NRG Oybek, Modera Towers' }), 'Мирабадский');
  assert.equal(detectDistrict({ address: 'ул. Бабура, ЖК Bobur Residence' }), 'Яккасарайский');
  assert.equal(detectDistrict({ title: 'Шота Руставели, Кушбеги, Братские могилы' }), 'Яккасарайский');
  assert.equal(detectDistrict({ title: 'ЖК High Town City, Ц-5, Мегапланет' }), 'Юнусабадский');
  assert.equal(detectDistrict({ title: 'ЖК Nest One, Tashkent City, Себзар' }), 'Шайхантахурский');
  assert.equal(detectDistrict({ address: 'Каракамыш 2/4, Тансыкбаева' }), 'Алмазарский');
  assert.equal(detectDistrict({ title: 'ЖК Olmazor Business City, Riviera' }), 'Алмазарский');
  assert.equal(detectDistrict({ title: 'Старый ТашМИ, Янгиабад' }), 'Яшнабадский');
  assert.equal(detectDistrict({ title: "Лисунова 2, ЖК NRG-BI Sad'O" }), 'Яшнабадский');
  assert.equal(detectDistrict({ title: 'Фархадский базар, Изза, Урикзор' }), 'Учтепинский');
  assert.equal(detectDistrict({ address: 'Катартал, Актепа, ТРЦ Parus' }), 'Чиланзарский');
  assert.equal(detectDistrict({ address: 'ТЦ Компас, массив Водник, Куйлюк' }), 'Бектемирский');
  assert.equal(detectDistrict({ title: 'Ташкент Индекс, Дустлик-2, Йулдош' }), 'Янгихаётский');
  assert.equal(detectDistrict({ district_raw: 'Район не указан', title: 'Сергели 6, массив Строитель' }), 'Сергелийский');
});

test('detectDistrict separates Chilanzar vs Uchtepa quarters and Old vs New TashMI', () => {
  assert.equal(detectDistrict({ address: 'Чиланзар 12 квартал' }), 'Учтепинский');
  assert.equal(detectDistrict({ address: 'Чиланзар 23, 4 этаж' }), 'Учтепинский');
  assert.equal(detectDistrict({ address: 'Чиланзар 5 квартал' }), 'Чиланзарский');
  assert.equal(detectDistrict({ address: 'Алгоритм 31 квартал' }), 'Учтепинский');
  assert.equal(detectDistrict({ address: 'Старый ТашМИ' }), 'Яшнабадский');
  assert.equal(detectDistrict({ address: 'Новый ТашМИ, Медгородок' }), 'Алмазарский');
});

test('detectDistrict respects field priority and ignores proximity phrases in description', () => {
  assert.equal(
    detectDistrict({
      address: 'ул. Бабура',
      title: '3-комн квартира',
      description: '10 минут до Юнусабада, рядом с Чорсу',
    }),
    'Яккасарайский'
  );
  assert.equal(
    detectDistrict({
      description: 'Уютная квартира, 10 минут до метро Космонавтов, рядом с парком',
    }),
    null
  );
});

test('detectDistrict falls back to Tashkent coordinates when text has no match', () => {
  assert.equal(detectDistrict({ title: 'Срочно 2-комн квартира', lat: 41.365, lng: 69.285 }), 'Юнусабадский');
  assert.equal(detectDistrict({ title: 'Срочно 2-комн квартира', lat: 41.215, lng: 69.335 }), 'Бектемирский');
  assert.equal(detectDistrict({ title: 'Срочно 2-комн квартира', lat: 39.654, lng: 66.959 }), null);
});

test('pointInPolygon and GeoJSON polygons resolve contested border points accurately', () => {
  const square = [
    [69.2, 41.2],
    [69.3, 41.2],
    [69.3, 41.3],
    [69.2, 41.3],
    [69.2, 41.2],
  ];
  assert.equal(pointInPolygon(41.25, 69.25, square), true);
  assert.equal(pointInPolygon(41.35, 69.25, square), false);

  // Яккасарай vs Мирабад (граница около 69.272)
  assert.equal(detectByCoords(41.28, 69.26), 'Яккасарайский');
  assert.equal(detectByCoords(41.28, 69.285), 'Мирабадский');

  // Сергели vs Янгихаёт (граница около 41.210)
  assert.equal(detectByCoords(41.225, 69.22), 'Сергелийский');
  assert.equal(detectByCoords(41.19, 69.22), 'Янгихаётский');

  // Чиланзар vs Учтепа (граница около 69.188)
  assert.equal(detectByCoords(41.28, 69.21), 'Чиланзарский');
  assert.equal(detectByCoords(41.28, 69.16), 'Учтепинский');
});

test('all 12 GeoJSON district names match canonical names in districts.js', () => {
  const geo = JSON.parse(readFileSync(new URL('./data/tashkent_districts.geojson', import.meta.url), 'utf8'));
  const canonicalSet = new Set(DISTRICTS.map((d) => d.canonical));
  assert.equal(geo.features.length, 12);
  for (const f of geo.features) {
    const name = f.properties?.name;
    assert.ok(canonicalSet.has(name), `Unknown canonical district: ${name}`);
    assert.equal(normalizeDistrict(name), name);
  }
});

test('findNearestMetro returns nearest station within 1500m and null beyond', () => {
  const nearOybek = findNearestMetro(41.296, 69.279);
  assert.ok(nearOybek);
  assert.equal(nearOybek.name, 'Ойбек');
  assert.ok(nearOybek.distanceMeters > 0 && nearOybek.distanceMeters <= 1500);

  // Точка далеко за пределами 1500 м от любой станции
  assert.equal(findNearestMetro(41.42, 69.42), null);
  assert.equal(findNearestMetro(39.65, 66.96), null);
});

test('resolvePreciseCoords prioritizes exact coords, then landmarks/ZhK/metro, then district centroid', () => {
  // 1. Точные координаты с площадки
  const exact = resolvePreciseCoords({
    title: 'Ттз 4 га якин Байжигитда 1 хонали кв сотилади',
    district: 'Мирзо-Улугбекский',
    geo_coords: { lat: 41.3125, lng: 69.2815 },
  });
  assert.deepEqual(exact, { lat: 41.3125, lng: 69.2815, precision: 'exact', matchedLabel: null });

  // 2. Ориентир без координат — ТТЗ-4, а не центр Мирзо-Улугбекского района
  const ttz4 = resolvePreciseCoords({
    title: 'Ттз 4 га якин Байжигитда 1 хонали кв сотилади',
    district: 'Мирзо-Улугбекский',
  });
  assert.equal(ttz4.precision, 'landmark');
  assert.equal(ttz4.matchedLabel, 'ТТЗ-4');
  assert.ok(Math.abs(ttz4.lat - 41.3575) < 0.005);
  assert.ok(Math.abs(ttz4.lng - 69.3735) < 0.005);

  // 3. ЖК из title
  const nrg = resolvePreciseCoords({
    title: 'Продаётся 3-комн в ЖК NRG Oybek',
    district: 'Мирабадский',
  });
  assert.equal(nrg.precision, 'landmark');
  assert.equal(nrg.matchedLabel, 'ЖК NRG Oybek');

  // 4. Только район (игнорируя "10 минут до ..." в description)
  const distOnly = resolvePreciseCoords({
    title: 'Срочно продаётся 2-комн квартира',
    description: '10 минут до метро Чорсу, хороший ремонт',
    district: 'Юнусабадский',
  });
  assert.equal(distOnly.precision, 'district');
  assert.equal(distOnly.matchedLabel, null);
});

test('normalizeUzGeoText and Uzbek LAT/CYR + declensions work for detectDistrict and resolvePreciseCoords', () => {
  assert.equal(normalizeUzGeoText("Дўрмон йўли, Мирзо Улуғбек"), 'dormon yoli mirzo ulugbek');
  assert.equal(normalizeUzGeoText("Do'rmon yo'li, Mirzo Ulug‘bek"), 'dormon yoli mirzo ulugbek');

  // Склонения (-da, -dagi, -ga, -dan) на латинице и кириллице
  assert.equal(detectDistrict({ title: 'Chilonzordagi 2 xonali kvartira sotiladi' }), 'Чиланзарский');
  assert.equal(detectDistrict({ title: 'Yunusobodga yaqin 3 xonali uy' }), 'Юнусабадский');
  assert.equal(detectDistrict({ title: 'Sergelidan yangi dom' }), 'Сергелийский');
  assert.equal(detectDistrict({ title: 'Янгиҳаётда 2 хонали уй сотилади' }), 'Янгихаётский');
  assert.equal(detectDistrict({ title: 'Миробод тумани, Ойбек бекати ёнида' }), 'Мирабадский');
  assert.equal(detectDistrict({ address: "Shayxontohur tumani, Chorsu bozori" }), 'Шайхантахурский');
  assert.equal(detectDistrict({ title: 'Мирзо Улуғбек, Қорасув 4 мавзесида' }), 'Мирзо-Улугбекский');

  // Смешанные RU+UZ тексты и точные координаты ориентиров
  const ttzUz = resolvePreciseCoords({
    title: 'TTZ-4ga yaqin 1 xonali kvartira sotiladi',
    district: 'Мирзо-Улугбекский',
  });
  assert.equal(ttzUz.precision, 'landmark');
  assert.equal(ttzUz.matchedLabel, 'ТТЗ-4');

  const qorasuvUz = resolvePreciseCoords({
    description: 'Qorasuv 1 mavzesida 2 xonali kvartira',
    district: 'Мирзо-Улугбекский',
  });
  assert.equal(qorasuvUz.precision, 'landmark');
  assert.equal(qorasuvUz.matchedLabel, 'Карасу-1');

  const chilonzorMetroUz = resolvePreciseCoords({
    address: 'Chilonzor metro bekati yonida',
    district: 'Чиланзарский',
  });
  assert.equal(chilonzorMetroUz.precision, 'landmark');
  assert.equal(chilonzorMetroUz.matchedLabel, 'м. Чиланзар');
});

test('detectTashkentRegion flags region towns (Nurafshon, Chirchiq, Yangiyul) and prevents snapping to Sergeli', () => {
  // Нурафшон (Тошкент вилояти) даже с координатами на юге (41.16, 69.25) не должен улетать в Сергели
  const nurafshon = {
    title: 'Нурафшон шаҳрида 3 хонали уй сотилади',
    address: 'Тошкент вилояти, Нурафшон',
    lat: 41.16,
    lng: 69.25,
  };
  assert.deepEqual(detectTashkentRegion(nurafshon), { isRegionOnly: true, regionLabel: 'Ташкентская область' });
  assert.equal(detectDistrict(nurafshon), null);

  // Другие города области: Чирчик, Янгиюль, Кибрай
  assert.equal(detectTashkentRegion({ title: 'Chirchiq shahrida 2 xonali kvartira' }).isRegionOnly, true);
  assert.equal(detectTashkentRegion({ address: 'Ташкентская область, г. Янгиюль' }).isRegionOnly, true);
  assert.equal(detectTashkentRegion({ title: 'Кибрай, продаётся дом' }).isRegionOnly, true);

  // А если координаты реально внутри полигона Ташкента (напр. ул. Нурафшон в Алмазарском/Шайхантахурском) — это город
  const insideCity = detectTashkentRegion({
    address: 'ул. Нурафшон',
    lat: 41.33,
    lng: 69.23,
  });
  assert.deepEqual(insideCity, { isRegionOnly: false, regionLabel: null });
});

test('geocodeWithYandex parses "lng lat", validates Tashkent polygons, and caches queries', async () => {
  clearYandexGeocodeCache();

  // Без ключа безопасно возвращает null
  assert.equal(await geocodeWithYandex('ЖК Неизвестный', { apiKey: '' }), null);

  let calls = 0;
  const mockFetch = async () => {
    calls++;
    return {
      ok: true,
      json: async () => ({
        response: {
          GeoObjectCollection: {
            featureMember: [
              {
                GeoObject: {
                  name: 'ЖК Золотой Ключ',
                  Point: { pos: '69.2855 41.3655' }, // "lng lat" в Юнусабадском районе
                  metaDataProperty: {
                    GeocoderMetaData: {
                      Address: {
                        Components: [{ kind: 'district', name: 'Юнусабадский район' }],
                      },
                    },
                  },
                },
              },
            ],
          },
        },
      }),
    };
  };

  const first = await geocodeWithYandex('ЖК Золотой Ключ', { apiKey: 'test-key', fetchImpl: mockFetch });
  assert.deepEqual(first, {
    lat: 41.3655,
    lng: 69.2855,
    district: 'Юнусабадский',
    matchedLabel: 'ЖК Золотой Ключ',
  });

  // Повторный вызов берётся из кэша
  const second = await geocodeWithYandex('ЖК Золотой Ключ', { apiKey: 'test-key', fetchImpl: mockFetch });
  assert.deepEqual(second, first);
  assert.equal(calls, 1);

  // Точка за пределами 12 полигонов Ташкента (например, Чирчик/область) отклоняется
  const outsideFetch = async () => ({
    ok: true,
    json: async () => ({
      response: {
        GeoObjectCollection: {
          featureMember: [{ GeoObject: { name: 'Чирчик', Point: { pos: '69.58 41.47' } } }],
        },
      },
    }),
  });
  assert.equal(await geocodeWithYandex('улица Ленина, Чирчик', { apiKey: 'test-key', fetchImpl: outsideFetch }), null);

  // resolvePreciseCoordsAsync использует Яндекс как 3-й уровень приоритета
  const asyncRes = await resolvePreciseCoordsAsync(
    { title: 'Продаётся квартира в ЖК Золотой Ключ' },
    { apiKey: 'test-key', fetchImpl: mockFetch }
  );
  assert.equal(asyncRes.precision, 'yandex');
  assert.equal(asyncRes.district, 'Юнусабадский');
  assert.equal(asyncRes.matchedLabel, 'ЖК Золотой Ключ');
});

test('block C-2 / С 2 does not teleport Yangihayot listing to Mirzo-Ulugbek Ц-2 and enforces district consistency', async () => {
  clearYandexGeocodeCache();

  const text = 'Блок "С 2" Торгового комплекса INDEX в Янгихаётском районе. Index savdo majmuasining C-2 blokida';
  const resolved = resolvePreciseCoords({
    title: 'Помещение в ТК INDEX',
    description: text,
    district: 'Янгихаётский',
  });
  assert.notEqual(resolved.matchedLabel, 'Ц-2');
  assert.equal(resolved.precision, 'landmark');
  assert.equal(resolved.matchedLabel, 'ТК INDEX');
  assert.equal(detectByCoords(resolved.lat, resolved.lng), 'Янгихаётский');

  // Даже если текст без INDEX содержит только "C-2", при district="Янгихаётский" ориентир Ц-2 (Мирзо-Улугбекский) пропускается
  const onlyC2 = resolvePreciseCoords({
    title: 'Коммерческое помещение на C-2',
    district: 'Янгихаётский',
  });
  assert.notEqual(onlyC2.matchedLabel, 'Ц-2');
  assert.equal(onlyC2.precision, 'district');
  assert.equal(detectByCoords(onlyC2.lat, onlyC2.lng), 'Янгихаётский');

  // Обычный "Ц-2" в Мирзо-Улугбекском районе по-прежнему работает
  const realC2 = resolvePreciseCoords({
    title: 'Квартира на Ц-2, 5 блок',
    district: 'Мирзо-Улугбекский',
  });
  assert.equal(realC2.precision, 'landmark');
  assert.equal(realC2.matchedLabel, 'Ц-2');

  // resolvePreciseCoordsAsync отклоняет ответ Яндекса из другого района и добавляет нужный район в запрос
  let requestedUrl = '';
  const wrongDistrictFetch = async (url) => {
    requestedUrl = url;
    return {
      ok: true,
      json: async () => ({
        response: {
          GeoObjectCollection: {
            featureMember: [
              {
                GeoObject: {
                  name: 'Массив Ц-2',
                  Point: { pos: '69.2905 41.3165' }, // Мирзо-Улугбекский район
                },
              },
            ],
          },
        },
      }),
    };
  };
  const asyncFallback = await resolvePreciseCoordsAsync(
    { title: 'Продаётся помещение', address: 'ул. Тестовая Несуществующая 12', district: 'Янгихаётский' },
    { apiKey: 'test-key', fetchImpl: wrongDistrictFetch }
  );
  assert.match(decodeURIComponent(requestedUrl), /Янгихаётский/);
  assert.equal(asyncFallback.precision, 'district');
  assert.equal(detectByCoords(asyncFallback.lat, asyncFallback.lng), 'Янгихаётский');
});

test('extractGeocodeQuery respects Cyrillic word boundaries and LANDMARK_COORDS resolves quarters', () => {
  assert.equal(extractGeocodeQuery({ title: 'Мирзо Улугбек тумани Хумоюн массивида 5/2/9 xonali uy sotiladi' }), null);
  assert.equal(extractGeocodeQuery({ title: 'Улугбекский район, улица Буюк Ипак Йули 12' }), 'Буюк Ипак Йули 12');

  const y7 = resolvePreciseCoords({ title: 'Продаю 2-комн квартира. Юнусабадский район 7 квартал', district: 'Юнусабадский' });
  assert.equal(y7.precision, 'landmark');
  assert.equal(y7.matchedLabel, 'Юнусабад 7 квартал');

  const ch20a = resolvePreciseCoords({ title: 'Chil 20A 3/8/9', district: 'Чиланзарский' });
  assert.equal(ch20a.precision, 'landmark');
  assert.equal(ch20a.matchedLabel, 'Чиланзар 20А');

  const humoyun = resolvePreciseCoords({ title: 'Хумоюн массивида 5/2/9 xonali uy', district: 'Мирзо-Улугбекский' });
  assert.equal(humoyun.precision, 'landmark');
  assert.equal(humoyun.matchedLabel, 'массив Хумоюн');
});

test('extractGeocodeQuery extracts ZhK/landmarks, geocodeWithYandex rejects locality kind, and findNearestMetro uses 1.8km walk dist', async () => {
  clearYandexGeocodeCache();

  assert.equal(extractGeocodeQuery({ title: 'Tiara Residence Продается 3-комн' }), 'Tiara Residence');
  assert.equal(extractGeocodeQuery({ title: 'Park City Olmazor 130 кв' }), 'Park City Olmazor');
  assert.equal(extractGeocodeQuery({ title: 'Квартира', raw_text: 'ор-р Военный госпиталь, ремонт' }), 'Военный госпиталь');
  assert.equal(extractGeocodeQuery({ title: 'Квартира', raw_text: 'рядом с Экопарк и школой' }), 'Экопарк и школой');

  // Отсев заглушки kind: 'locality' / 'district' от Яндекса
  const localityFetch = async () => ({
    ok: true,
    json: async () => ({
      response: {
        GeoObjectCollection: {
          featureMember: [
            {
              GeoObject: {
                name: 'Ташкент',
                Point: { pos: '69.2787 41.3123' },
                metaDataProperty: { GeocoderMetaData: { kind: 'locality' } },
              },
            },
          ],
        },
      },
    }),
  });
  assert.equal(await geocodeWithYandex('Какая-то улица 1', { apiKey: 'test-key', fetchImpl: localityFetch }), null);

  // findNearestMetro: в пределах 1.8 км с округлением до 50 м, > 2 км -> null
  const near = findNearestMetro(41.296, 69.279, 1800);
  assert.ok(near);
  assert.equal(near.name, 'Ойбек');
  assert.equal(near.distanceMeters % 50, 0);
  assert.ok(near.distanceMeters <= 1800);
  assert.equal(findNearestMetro(41.42, 69.42, 1800), null);
});

test('tashkentAliases & gazetteer resolve classic names, infer district, block false positives, and run < 500ms for 100 listings', () => {
  // 1. Старые/народные названия
  const l4 = resolvePreciseCoords({ title: 'Продаётся 2-комн квартира, Лисунова 4', district: 'Яшнабадский' });
  assert.equal(l4.precision, 'landmark');
  assert.match(l4.matchedLabel, /Лисунова|Авиасозлар/);

  const kk = resolvePreciseCoords({ title: 'Каракамыш 2/4, 3-комн', district: 'Алмазарский' });
  assert.equal(kk.precision, 'landmark');
  assert.match(kk.matchedLabel, /Каракамыш 2\/4/);

  const mg = resolvePreciseCoords({ title: 'Квартира у м. Максим Горький', district: 'Мирзо-Улугбекский' });
  assert.equal(mg.precision, 'landmark');

  const vv = resolvePreciseCoords({ title: 'Массив Высоковольтный, 2-комн', district: 'Мирзо-Улугбекский' });
  assert.equal(vv.precision, 'landmark');
  assert.equal(vv.matchedLabel, 'Высоковольтный');

  const kad = resolvePreciseCoords({ title: 'Район базара Кадышева', district: 'Яшнабадский' });
  assert.equal(kad.precision, 'landmark');

  // 2. Определение района через справочник/алиасы, если район не написан в тексте
  assert.equal(detectDistrict({ title: 'Срочно 2-комн на Высоковольтный' }), 'Мирзо-Улугбекский');
  assert.equal(detectDistrict({ title: 'Продаётся дом в Бешкайрагач' }), 'Учтепинский');

  // 3. Защита от ложных срабатываний на бытовых словах и телепортов
  const everyday = resolvePreciseCoords({
    title: 'Светлая квартира в центре, рядом парк, школа и магазин, 2 блок',
    district: 'Чиланзарский',
  });
  assert.equal(everyday.precision, 'district');

  const wrongDist = resolvePreciseCoords({
    title: 'Массив Высоковольтный',
    district: 'Сергелийский',
  });
  assert.equal(wrongDist.precision, 'district');

  // 4. Скорость: 100 объявлений < 500 мс
  const sample = {
    title: 'Продаётся 3-комн квартира в ЖК Oz Zamin, массив Высоковольтный, рядом школа и парк',
    raw_text: 'Уютная квартира с ремонтом, мебелью и техникой, улица Паркентская 180.',
    district: 'Мирзо-Улугбекский',
  };
  const t0 = performance.now();
  for (let i = 0; i < 100; i++) {
    resolvePreciseCoords(sample);
  }
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 500, `Expected < 500ms for 100 listings, got ${elapsedMs.toFixed(1)}ms`);
});

test('forbids geocoding, landmark matching, and metro distance for bare "Ташкент, Узбекистан"', async () => {
  clearYandexGeocodeCache();

  const bareListing = {
    title: 'Коммерческое помещение 95 м² в Ташкент, Узбекистан',
    address: 'Узбекистан, Ташкент',
    description: 'Сдаётся помещение без уточнения улицы.',
  };

  assert.equal(resolvePreciseCoords(bareListing), null);
  assert.equal(extractGeocodeQuery(bareListing), null);

  let yandexCalled = false;
  const failIfCalledFetch = async () => {
    yandexCalled = true;
    throw new Error('Yandex Geocoder should not be called for bare city/country');
  };

  assert.equal(await geocodeWithYandex('Ташкент, Узбекистан', { apiKey: 'test-key', fetchImpl: failIfCalledFetch }), null);
  assert.equal(await geocodeWithYandex('Узбекистан', { apiKey: 'test-key', fetchImpl: failIfCalledFetch }), null);
  assert.equal(await resolvePreciseCoordsAsync(bareListing, { apiKey: 'test-key', fetchImpl: failIfCalledFetch }), null);
  assert.equal(yandexCalled, false);
});
