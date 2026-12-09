// Определение района Ташкента по станциям метро, ориентирам, массивам, улицам, ЖК и координатам.
// Используется в run.js как fallback, когда ни явное название района в тексте,
// ни структурные поля площадки не дали канонического района.

import { readFileSync, existsSync } from 'node:fs';
import { normalizeDistrict } from './districts.js';
import { TASHKENT_ALIASES } from './data/tashkentAliases.js';

const DISTRICTS_GEOJSON = JSON.parse(
  readFileSync(new URL('./data/tashkent_districts.geojson', import.meta.url), 'utf8')
);

const GAZETTEER_URL = new URL('./data/tashkentGazetteer.json', import.meta.url);
const OSM_GAZETTEER = existsSync(GAZETTEER_URL)
  ? JSON.parse(readFileSync(GAZETTEER_URL, 'utf8'))
  : [];

const CYR_TO_LAT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'j', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'x', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh',
  ъ: '', ы: 'i', ь: '', э: 'e', ю: 'yu', я: 'ya',
  ў: 'o', қ: 'q', ғ: 'g', ҳ: 'h',
};

/**
 * Нормализация текста (RU + UZ латиница/кириллица) для гео-поиска:
 *  - нижний регистр и удаление всех вариантов апострофов;
 *  - транслитерация русской и узбекской кириллицы в единую латиницу;
 *  - очистка пунктуации.
 */
const NON_MASSIV_BLOCK_MARKER =
  '(?:блок[а-яё]*|blok(?:i|ida|lari|lar)?|корпус[а-яё]*|korpus[a-z]*|секци[а-яё]*|sektsiy[a-z]*|литер[а-яё]?|подъезд[а-яё]*|podyezd[a-z]*|павильон[а-яё]*|pavilyon[a-z]*|офис[а-яё]*|ofis[a-z]*|магазин[а-яё]*|dokon[a-z]*)';
const BLOCK_CODE_PREFIX_RE = new RegExp(`${NON_MASSIV_BLOCK_MARKER}[\\s"«»'()]*[cс][\\s-]?[1-6](?![0-9])`, 'gi');
const BLOCK_CODE_SUFFIX_RE = new RegExp(`(?:^|[^a-zа-яё0-9])[cс][\\s-]?[1-6][\\s"«»'()]*${NON_MASSIV_BLOCK_MARKER}`, 'gi');

function stripNonMassivBlockTokens(str) {
  return String(str || '')
    .replace(BLOCK_CODE_PREFIX_RE, ' ')
    .replace(BLOCK_CODE_SUFFIX_RE, ' ');
}

export function normalizeUzGeoText(str) {
  const lower = stripNonMassivBlockTokens(str)
    .toLowerCase()
    .replace(/['‘’ʻʼ`]/g, '')
    .replace(/[«»".,/\\()[\]:;!?]/g, ' ');
  let out = '';
  for (const ch of lower) {
    out += CYR_TO_LAT[ch] ?? ch;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const UZ_SUFFIX = '(?:dagi|larda|lardan|larga|lar|dan|tan|ning|lik|da|ga|ka|qa|ni|li)?';

function compilePatterns(phrases) {
  return phrases.map((phrase) => {
    const norm = normalizeUzGeoText(phrase);
    const body = escapeRegex(norm).replace(/\\-| /g, '[\\s-]+');
    return new RegExp(`(?:^|[^a-z0-9])${body}${UZ_SUFFIX}(?=$|[^a-z0-9])`, 'i');
  });
}

// Исключения, которые имеют приоритет над общим совпадением названия района:
// - метро «Мирзо Улугбек» и метро «Алмазар/Олмазор» находятся в Чиланзарском районе;
// - Чиланзарские кварталы 11–15 и 21–26 административно относятся к Учтепинскому району;
// - «Старый ТашМИ» относится к Яшнабадскому району (в отличие от Нового ТашМИ в Алмазарском).
const SPECIFIC_OVERRIDES = [
  {
    canonical: 'Чиланзарский',
    patterns: compilePatterns([
      'метро мирзо улугбек', 'м мирзо улугбек', 'ст м мирзо улугбек',
      'metro mirzo ulugbek', 'm mirzo ulugbek', 'mirzo ulugbek metro', 'mirzo ulugbek bekati',
      'метро алмазар', 'м алмазар', 'ст м алмазар', 'metro almazar',
      'метро олмазор', 'м олмазор', 'ст м олмазор', 'metro olmazor', 'olmazor metro', 'olmazor bekati',
    ]),
  },
  {
    canonical: 'Учтепинский',
    patterns: compilePatterns([
      'чиланзар 11', 'чиланзар 12', 'чиланзар 13', 'чиланзар 14', 'чиланзар 15',
      'чиланзар 21', 'чиланзар 22', 'чиланзар 23', 'чиланзар 24', 'чиланзар 25', 'чиланзар 26',
      'чилонзор 11', 'чилонзор 12', 'чилонзор 13', 'чилонзор 14', 'чилонзор 15',
      'чилонзор 21', 'чилонзор 22', 'чилонзор 23', 'чилонзор 24', 'чилонзор 25', 'чилонзор 26',
      'chilonzor 11', 'chilonzor 12', 'chilonzor 13', 'chilonzor 14', 'chilonzor 15',
      'chilonzor 21', 'chilonzor 22', 'chilonzor 23', 'chilonzor 24', 'chilonzor 25', 'chilonzor 26',
      '12-й квартал', '12 квартал',
      'алгоритм 30', 'алгоритм 31', '30 квартал', '31 квартал',
    ]),
  },
  {
    canonical: 'Янгихаётский',
    patterns: compilePatterns([
      'дустлик-2', 'дустлик 2', 'dostlik 2', 'dustlik 2',
    ]),
  },
  {
    canonical: 'Яшнабадский',
    patterns: compilePatterns([
      'старый ташми', 'старого ташми', 'stariy tashmi', 'eski toshmi',
    ]),
  },
];

const DISTRICT_LANDMARKS = [
  {
    canonical: 'Чиланзарский',
    patterns: compilePatterns([
      // Названия района (UZ LAT/CYR) и метро
      'chilonzor', 'chilanzar', 'чилонзор', 'чиланзар',
      'новза', 'novza', 'хамза', 'xamza', 'hamza',
      'метро чиланзар', 'м чиланзар', 'метро чилонзор', 'chilonzor metro', 'chilonzor bekati',
      'бунедкор', 'бунёдкор', 'bunyodkor', 'bunyodkor shoh kochasi',
      'дружба народов', 'халклар дустлиги', 'xalqlar dostligi', 'khalqlar dustligi',
      'миллий бог', 'milliy bog', 'национальный парк',
      // Ориентиры, массивы, улицы, ТРЦ, ЖК
      'мукими', 'мукумий', 'muqimiy',
      'катартал', 'qatortol', 'katartal',
      'домбрабад', 'домбробод', 'dombrobod', 'dombrabad',
      'ипподром', 'абу сахий', 'abu saxiy', 'abu sakhiy',
      'бек барака', 'bek baraka',
      'кизил шарк', 'qizil sharq',
      'актепа', 'октепа', 'oqtepa', 'aktepa',
      'хирмонтепа', 'xirmontepa',
      'гафура гуляма', 'парк гафура гуляма',
      'шухрат', 'shuxrat', 'shuhrat',
      'алгоритм', 'algoritm',
      'гулзор', 'gulzor',
      'наккошлик', 'naqqoshlik',
      'трц parus', 'тц парус', 'parus', 'integro', 'интегро',
      'chilonzor residence', 'жк novza', 'жк bunyodkor',
      'чиланзар г9а', 'г9а', 'квартал е', 'квартал ц', 'чиланзар ц',
      'чиланзар 1', 'чиланзар 2', 'чиланзар 3', 'чиланзар 4', 'чиланзар 5',
      'чиланзар 6', 'чиланзар 7', 'чиланзар 8', 'чиланзар 9', 'чиланзар 10',
      'чиланзар 16', 'чиланзар 17', 'чиланзар 18', 'чиланзар 19', 'чиланзар 20',
    ]),
  },
  {
    canonical: 'Мирзо-Улугбекский',
    patterns: compilePatterns([
      // Названия района (UZ LAT/CYR) и метро
      'mirzo ulugbek', 'мирзо улугбек', 'мирзо улуғбек',
      'буюк ипак йули', 'буйук ипак йули', 'buyuk ipak yoli', 'buyuk ipak yuli',
      'максим горький', 'максима горького', 'maksim gorkiy', 'м горький', 'м горького',
      'пушкин', 'пушкина', 'пушкинская', 'pushkin',
      'хамид алимджан', 'хамида алимджана', 'hamid olimjon', 'xamid olimjon', 'олимжон',
      // Ориентиры, массивы, улицы, вузы, ЖК
      'дархан', 'darxon', 'darhan',
      'ц-1', 'ц1', 'ц-2', 'ц2', 'c-1', 'c1', 'c-2', 'c2',
      'новомосковская', 'novomoskovskaya',
      'паркентский', 'паркентская', 'паркент', 'parkent',
      'карасу', 'корасув', 'qorasuv', 'qorasu', 'karasu',
      'карасу 1', 'карасу 2', 'карасу 3', 'карасу 4', 'карасу 5', 'карасу 6',
      'ттз', 'ttz', 'ттз 1', 'ттз 2', 'ттз 3', 'ттз 4', 'тракторный',
      'феруза', 'feruza',
      'ялангач', 'yalangach',
      'луначарского', 'луначарский', 'луначарское', 'lunacharskiy',
      'академгородок', 'высоковольтный', 'северо-восток', 'северо восток',
      'никитина', 'геофизика', 'ташгрэс', 'tashgres',
      'салар', 'salar', 'буз-1', 'буз-2', 'бузбазар', 'массив буз',
      'экопарк', 'ecopark', 'ботанический сад',
      'сампи', 'sampi', 'инха', 'inha',
      'шастри', 'shastri', 'аккурган', 'oqqorgon',
      'parkent avenue', 'nrg mirzo ulugbek', 'assalom dormon yoli', 'дормане йули',
      'darkhan avenue', 'manhattan', 'regnum plaza', 'kislorod',
    ]),
  },
  {
    canonical: 'Мирабадский',
    patterns: compilePatterns([
      // Названия района (UZ LAT/CYR) и метро
      'mirobod', 'mirabad', 'миробод', 'мирабад',
      'ойбек', 'айбек', 'oybek', 'aybek', 'oybek bekati',
      'минг урик', 'мингурик', 'ming orik', 'ming urik',
      'космонавтов', 'космонавтлар', 'kosmonavtlar', 'kosmonavtov',
      'метро ташкент', 'м ташкент', 'metro tashkent', 'metro toshkent', 'toshkent bekati', 'северный вокзал',
      // Ориентиры, массивы, улицы, ЖК
      'госпитальный', 'госпиталка', 'мирабадский базар', 'gospital',
      'нукусская', 'улица нукус', 'ул нукус',
      'шахрисабз', 'shahrisabz',
      'тараса шевченко', 'шевченко', 'taras shevchenko',
      'фидокор', 'fidokor', 'чехова', 'chekhov',
      'ивлева', 'саид барака', 'said baraka',
      'рисовый', 'рисовый базар', 'рисовой',
      'узбум', 'uzbum', 'саракулька', 'сарыкулька', 'sarikul',
      'электроаппарат', 'афрасиаб', 'афросиаб', 'afrosiyob',
      'цум', 'голубые купола', 'темирйулчилар', 'temiryolchilar',
      'nrg oybek', 'modera towers', 'mirabad avenue', 'greenwich', 'parkwood', 'баку', 'baku', 'infinity',
    ]),
  },
  {
    canonical: 'Яккасарайский',
    patterns: compilePatterns([
      // Названия района и ориентиры
      'yakkasaroy', 'yakasaroy', 'яккасарой', 'яккасарай',
      'шота руставели', 'руставели', 'shota rustaveli', 'rustaveli',
      'бабура', 'бобур', 'бобура', 'bobur', 'babur',
      'глинка', 'glinka',
      'кушбеги', 'qushbegi', 'kushbegi',
      'братские могилы', 'волгоградская',
      'текстильный', 'текстиль', 'текстилькомбинат', 'таштекстиль',
      'аэропорт', 'башлык', 'бошлик', 'boshliq',
      'южный вокзал', 'janubiy vokzal',
      '8-й роддом', '8 роддом', 'посольство россии',
      'аския', 'askiya', 'ракат', 'rakat', 'усмон носир', 'usmon nosir',
      'bobur residence', 'mavera town', 'nukus avenue', 'zarafshan city',
      'vegas tower', 'qushbegi tower', 'parisien', 'grand mir', 'seoul mun', 'yakkasaroy city',
    ]),
  },
  {
    canonical: 'Юнусабадский',
    patterns: compilePatterns([
      // Названия района (UZ LAT/CYR) и метро
      'yunusobod', 'yunusabad', 'юнусобод', 'юнусабад',
      'бодомзор', 'бадамзар', 'bodomzor', 'badamzar',
      'минор', 'minor',
      'шахристан', 'шахристанская', 'shahriston', 'shaxriston', 'хабиб абдуллаев',
      'туркистон', 'туркестан', 'turkiston', 'turkestan',
      'юнус раджаби', 'yunus rajabiy', 'yunus rajabi',
      'абдулла кодыри', 'абдуллы кадыри', 'abdulla qodiriy', 'abdulla qodirii',
      'амир темур хиёбони', 'amir temur xiyoboni', 'amir temur hiyoboni',
      'мустакиллик майдони', 'mustaqilliq maidoni', 'mustaqillik maydoni',
      // Ориентиры, массивы, улицы, ЖК
      'алайский базар', 'алайский',
      'ц-4', 'ц4', 'ц-5', 'ц5', 'ц-6', 'ц6', 'c-4', 'c4', 'c-5', 'c5', 'c-6', 'c6',
      'телебашня', 'телевышка',
      'мегапланет', 'мега планет', 'megaplanet', 'mega planet',
      'зенит', 'zenit', 'универсам', 'universam',
      'уч кахрамон', 'uch qahramon', 'хасанбой', 'hasanboy',
      'ахмад дониш', 'ahmad donish', 'янгишахар', 'yangishahar', 'богишамол', 'bogishamol',
      'мойкурган', 'moyqorgon', 'кашгар', 'qashqar',
      'high town city', 'minor residence', 'yunusabad residence', 'kazakstan', 'akay city',
    ]),
  },
  {
    canonical: 'Шайхантахурский',
    patterns: compilePatterns([
      // Названия района (UZ LAT/CYR) и метро
      'shayxontohur', 'shayxontoxur', 'shaykhantakhur', 'шайхонтохур', 'шайхонтоҳур', 'шайхантахур',
      'чорсу', 'chorsu', 'chorsu bozori', 'chorsu bekati',
      'тинчлик', 'tinchlik',
      'пахтакор', 'paxtakor',
      'алишер навои', 'алишера навои', 'alisher navoiy', 'navoiy',
      'гафур гулям', 'гафура гуляма', 'gafur gulom',
      'метро беруни', 'м беруни',
      // Ориентиры, массивы, улицы, ЖК
      'лабзак', 'labzak',
      'себзар', 'себзор', 'sebzar', 'sebzor', 'ц-17', 'ц-18', 'ц17', 'ц18',
      'ц-13', 'ц13', 'ц-14', 'ц14', 'ц-15', 'ц15', 'c-13', 'c13', 'c-14', 'c14', 'c-15', 'c15',
      'бешагач', 'бешёгоч', 'beshyogoch', 'beshagach',
      'караташ', 'коратош', 'qoratosh', 'karatash',
      'кукча', 'kokcha', 'жангох', 'jangoh', 'ибн сино', 'ibn sino',
      'белтепа', 'beltepa', 'джар-арык', 'джар арык', 'jar ariq',
      'tashkent city', 'ташкент сити', 'magic city', 'самарканд дарвоза', 'самарканд дарваза', 'samarqand darvoza',
      'анхор локомотив', 'анхор', 'anhor', 'эски жува', 'eski juva', 'хадра', 'xadra',
      'nest one', 'boulevard', 'gardens residence', 'piramit tower',
    ]),
  },
  {
    canonical: 'Учтепинский',
    patterns: compilePatterns([
      // Названия района (UZ LAT/CYR) и ориентиры
      'uchtepa', 'учтепа',
      'фархадский базар', 'фархадский', 'фархад', 'farhod', 'farxod', 'farhod bozori',
      'изза', 'izza',
      'назарбек', 'nazarbek',
      'бешкайрагач', 'beshqayragoch',
      'ватан', 'vatan',
      'ширин', 'shirin',
      'урикзор', 'урюкзор', 'orikzor', 'urikzor',
      'такачи', 'taqachi',
      'фозилтепа', 'foziltepa',
      'биродарлик', 'акмал икромов', 'акмаль икрамов',
      'жк uchtepa', 'жк vatan',
    ]),
  },
  {
    canonical: 'Яшнабадский',
    patterns: compilePatterns([
      // Названия района (UZ LAT/CYR) и метро
      'yashnobod', 'yashnabad', 'яшнобод', 'яшнабад',
      'дустлик', 'dostlik', 'dustlik', 'dostlik bekati',
      'чкалов', 'чкалова', 'chkalov',
      'машинасозлар', 'машсозлар', 'mashinasozlar',
      'ташсельмаш', 'tashselmash',
      'тузель', 'тузель 1', 'тузель 2', 'тузель 3', 'тузель 4', 'tuzel',
      'олмос', 'olmos', 'технопарк', 'texnopark',
      // Ориентиры, массивы, улицы, ЖК
      'авиасозлар', 'aviasozlar',
      'кадышева', 'kadisheva', 'qadisheva',
      'лисунова', 'лисунова 1', 'лисунова 2', 'лисунова 3', 'лисунова 4', 'lisunova',
      'янгиабад', 'янгиобод', 'yangiabad', 'yangiobod',
      'водоканал', 'олтинтепа', 'oltintepa',
      'махтумкули', 'maxtumquli', 'mahtumquli',
      'ашхабад парк', 'парк ашхабад', 'ашхабад',
      '40 лет победы', '40 лет', 'тапоич', 'tapoich', 'уйсозлар', 'uysozlar',
      'ахангаранское шоссе', 'ohangaron', 'фергана йули', 'fargona yoli',
      'nrg park', 'nrg-bi sado', 'sado', 'assalom maxtumquli', 'assalom sohil', 'yashnobod residence', 'parkent plaza',
    ]),
  },
  {
    canonical: 'Алмазарский',
    patterns: compilePatterns([
      // Названия района (UZ LAT/CYR) и ориентиры
      'olmazor', 'almazar', 'олмазор', 'алмазар',
      'каракамыш', 'коракамиш', 'qoraqamish', 'karakamish',
      'ташми', 'новый ташми', 'toshmi',
      'медгородок', 'вузгородок', 'шифокорлар', 'shifokorlar',
      'тансыкбаева', 'тансыкбаев', 'tansiqboyev',
      'сагбан', 'sagbon',
      'келес', 'келесская', 'keles',
      'riviera', 'ривьера',
      'чигатай', 'chigatoy', 'хаст имам', 'хастимом', 'hast imom',
      'джами', 'jomi', 'уста ширин', 'usta shirin', 'фароби', 'forobiy',
      'olmazor business city', 'жк sagbon', 'nrg jomi',
    ]),
  },
  {
    canonical: 'Янгихаётский',
    patterns: compilePatterns([
      // Названия района (UZ LAT/CYR) и ориентиры
      'yangihayot', 'yangi hayot', 'янгихаёт', 'янгиҳаёт', 'янгихает',
      'дустлик-2', 'дустлик 2', 'dostlik 2',
      'йолдош', 'йулдош', 'yoldosh',
      'чарогбон', 'charogbon',
      'хумсан', 'xumsan',
      'ташкент индекс', 'тошкент индекс', 'tashkent index',
      'тк index', 'торгового комплекса index', 'торговый комплекс index', 'index savdo majmuasi', 'тк индекс',
      'дарё буйи', 'daryo boyi', 'янги турмуш', 'yangi turmush',
    ]),
  },
  {
    canonical: 'Сергелийский',
    patterns: compilePatterns([
      // Названия района (UZ LAT/CYR) и метро
      'sergeli', 'сергели',
      'чоштепа', 'choshtepa',
      'бекат 1', 'бекат 2', 'бекат 3', 'бекат 4', 'бекат 5', 'bekat 1', 'bekat 2', 'bekat 3', 'bekat 4', 'bekat 5',
      'турон', 'turon',
      'кипчак', 'qipchoq', 'qipchaq',
      'узгариш', 'ozgarish',
      // Ориентиры, массивы, ЖК
      'сергели 1', 'сергели 2', 'сергели 3', 'сергели 4',
      'сергели 5', 'сергели 6', 'сергели 7', 'сергели 8',
      'янги сергели', 'yangi sergeli',
      'ярмарка сергели', 'спутник', 'sputnik', 'строитель', 'курувчилар', 'quruvchilar',
      'машина базар', 'авторынок сергели', 'ногайкурган', 'ногойкурган',
      'трц index', 'sergeli residence', 'nrg vatan',
    ]),
  },
  {
    canonical: 'Бектемирский',
    patterns: compilePatterns([
      // Названия района (UZ LAT/CYR) и ориентиры
      'bektemir', 'бектемир',
      'водник', 'vodnik',
      'куйлюк', 'qoyliq', 'kuyluk', 'qoyliq bozori',
      'трц compass', 'тц компас', 'компас', 'compass',
      'фуд сити', 'food city',
      'рохат', 'rohat',
      'бинокор', 'binokor',
      'сувсоз', 'suvsoz',
      'чашма', 'chashma', 'барданкуль', 'bardankol',
      'ийк ота', 'iyk ota', 'мажнунтол', 'majnuntol', 'олтинтопган', 'oltintopgan',
    ]),
  },
];

// Приблизительные центроиды 12 районов Ташкента (для fallback по координатам)
const DISTRICT_CENTROIDS = [
  { canonical: 'Мирзо-Улугбекский', lat: 41.345, lng: 69.345 },
  { canonical: 'Юнусабадский', lat: 41.365, lng: 69.285 },
  { canonical: 'Яккасарайский', lat: 41.28, lng: 69.255 },
  { canonical: 'Мирабадский', lat: 41.292, lng: 69.285 },
  { canonical: 'Шайхантахурский', lat: 41.325, lng: 69.235 },
  { canonical: 'Чиланзарский', lat: 41.275, lng: 69.205 },
  { canonical: 'Учтепинский', lat: 41.295, lng: 69.165 },
  { canonical: 'Яшнабадский', lat: 41.3, lng: 69.345 },
  { canonical: 'Алмазарский', lat: 41.365, lng: 69.215 },
  { canonical: 'Сергелийский', lat: 41.225, lng: 69.225 },
  { canonical: 'Янгихаётский', lat: 41.195, lng: 69.21 },
  { canonical: 'Бектемирский', lat: 41.215, lng: 69.335 },
];

// Удаляет из description фразы о близости к другим местам («10 минут до ...», «рядом с ...»),
// чтобы они не давали ложных срабатываний, когда адрес самого объекта не указан.
function stripProximityPhrases(text) {
  return String(text || '').replace(
    /(?:в\s*)?\d+\s*(?:минут\w*|мин\.?)\s*(?:ходьбы|пешком|езды|на\s+\S+)?\s*(?:до|от)\s+[^.!?\n,;]+|(?:рядом\s+с|недалеко\s+от|вблизи(?:\s+от)?)\s+[^.!?\n,;]+/gi,
    ' '
  );
}

function matchFromList(list, text) {
  const hay = normalizeUzGeoText(text);
  if (!hay) return null;
  for (const { canonical, patterns } of list) {
    for (const re of patterns) {
      if (re.test(hay)) return canonical;
    }
  }
  return null;
}

function detectInField(text) {
  if (!text) return null;
  return matchFromList(SPECIFIC_OVERRIDES, text) || normalizeDistrict(text) || matchFromList(DISTRICT_LANDMARKS, text);
}

/**
 * Ray-casting проверка попадания точки (lat, lng) внутрь кольца GeoJSON [[lng, lat], ...].
 */
export function pointInPolygon(lat, lng, ring) {
  if (!Array.isArray(ring) || ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygonRings(lat, lng, rings) {
  if (!Array.isArray(rings) || !rings.length || !pointInPolygon(lat, lng, rings[0])) return false;
  // Исключаем дырки (holes), если есть внутренние кольца
  for (let i = 1; i < rings.length; i++) {
    if (pointInPolygon(lat, lng, rings[i])) return false;
  }
  return true;
}

function pointInGeometry(lat, lng, geometry) {
  if (!geometry) return false;
  if (geometry.type === 'Polygon') return pointInPolygonRings(lat, lng, geometry.coordinates);
  if (geometry.type === 'MultiPolygon') {
    return (geometry.coordinates || []).some((poly) => pointInPolygonRings(lat, lng, poly));
  }
  return false;
}

const REGION_MARKER_PATTERNS = compilePatterns([
  'ташкентская область', 'тошкент вилояти', 'toshkent viloyati', 'toshkent vil',
  'таш обл', 'вилоят', 'область',
]);

const REGION_TOWN_PATTERNS = compilePatterns([
  'нурафшон', 'nurafshon', 'туйтепа', 'тўйтепа', 'той-тепа', 'той тепа', 'toytepa',
  'чирчик', 'чирчиқ', 'chirchiq',
  'ангрен', 'ангран', 'angren',
  'алмалык', 'олмалик', 'олмалиқ', 'olmaliq',
  'янгиюль', 'янгийул', 'янгийўл', 'yangiyol', 'yangiyul',
  'кибрай', 'қибрай', 'qibray',
  'газалкент', 'ғазалкент', 'gazalkent',
  'бостанлык', 'бўстонлиқ', 'bostanliq', 'bostonliq',
  'зангиата', 'зангёота', 'зангиота', 'zangiota',
  'уртачирчик', 'ўртачирчиқ', 'ortachirchiq',
  'юкоричирчик', 'юқоричирчиқ', 'yuqorichirchiq',
  'куйичирчик', 'қуйичирчиқ', 'quyi-chirchiq', 'quyichirchiq',
  'аккурган', 'оққўрғон', 'oqqorgon',
  'пискент', 'piskent',
  'бекабад', 'бекобод', 'bekobod', 'bekabad',
  'паркент тумани', 'паркентский район', 'город паркент', 'parkent shahri', 'parkent tumani',
]);

export function pointInTashkentPolygons(lat, lng) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return null;
  for (const feature of DISTRICTS_GEOJSON.features || []) {
    if (pointInGeometry(nLat, nLng, feature.geometry)) {
      const canonical = normalizeDistrict(feature.properties?.name);
      if (canonical) return canonical;
    }
  }
  return null;
}

/**
 * Определяет, относится ли объявление к Ташкентской области (а не к городу Ташкенту).
 * Если координаты попадают внутрь одного из 12 полигонов города Ташкента, возвращает isRegionOnly: false.
 *
 * @returns {{ isRegionOnly: boolean, regionLabel: string | null }}
 */
export function detectTashkentRegion({
  district_raw = '',
  address = '',
  title = '',
  description = '',
  lat = null,
  lng = null,
} = {}) {
  if (pointInTashkentPolygons(lat, lng)) {
    return { isRegionOnly: false, regionLabel: null };
  }

  const fields = [district_raw, address, title, stripProximityPhrases(description)];
  for (const f of fields) {
    if (!f) continue;
    if (matchFromList([{ canonical: 'region', patterns: REGION_MARKER_PATTERNS }], f)) {
      return { isRegionOnly: true, regionLabel: 'Ташкентская область' };
    }
  }

  // Если городские районы Ташкента не найдены в адресных полях, проверяем города/районы области
  const hasCityDistrict = [district_raw, address, title].some((f) => Boolean(detectInField(f)));
  if (!hasCityDistrict) {
    for (const f of fields) {
      if (!f) continue;
      if (matchFromList([{ canonical: 'region', patterns: REGION_TOWN_PATTERNS }], f)) {
        return { isRegionOnly: true, regionLabel: 'Ташкентская область' };
      }
    }
  }

  return { isRegionOnly: false, regionLabel: null };
}

export function detectByCoords(lat, lng) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return null;
  if (nLat < 41.15 || nLat > 41.45 || nLng < 69.1 || nLng > 69.45) return null;

  const inPoly = pointInTashkentPolygons(nLat, nLng);
  if (inPoly) return inPoly;

  let best = null;
  let bestDist = Infinity;
  for (const c of DISTRICT_CENTROIDS) {
    const dLat = nLat - c.lat;
    const dLng = (nLng - c.lng) * 0.75;
    const dist = dLat * dLat + dLng * dLng;
    if (dist < bestDist) {
      bestDist = dist;
      best = c.canonical;
    }
  }
  return normalizeDistrict(best);
}

/**
 * Поэтапное определение района Ташкента с приоритетами и защитой от ложных срабатываний:
 *   1. district_raw и address (самые точные поля)
 *   2. title
 *   3. Защита от Ташкентской области (не притягиваем область к ближайшему центроиду города)
 *   4. description (без фраз «10 минут до…» / «рядом с…»)
 *   5. Координаты lat/lng в пределах Ташкента (GeoJSON-полигоны → ближайший центроид)
 *
 * @param {{district_raw?:string, address?:string, title?:string, description?:string, lat?:number, lng?:number}} fields
 * @returns {string|null} каноническое название района или null
 */
export function detectDistrict({
  district_raw = '',
  address = '',
  title = '',
  description = '',
  lat = null,
  lng = null,
} = {}) {
  for (const field of [district_raw, address, title]) {
    const found = detectInField(field);
    if (found) return normalizeDistrict(found);
  }

  const region = detectTashkentRegion({ district_raw, address, title, description, lat, lng });
  if (region.isRegionOnly) return null;

  if (description) {
    const cleanDesc = stripProximityPhrases(description);
    const fromClean = detectInField(cleanDesc);
    if (fromClean) return normalizeDistrict(fromClean);
  }

  // Fallback через офлайн-справочник (zhk/area) и алиасы, если район не назван прямо
  for (const field of [district_raw, address, title, stripProximityPhrases(description)]) {
    const match = lookupGazetteerInField(field, null, { allowStreets: false, allowPoi: false });
    if (match?.entry?.d) return normalizeDistrict(match.entry.d);
  }

  return detectByCoords(lat, lng);
}

// Справочник всех станций метро Ташкента (Чиланзарская, Узбекистанская, Юнусабадская, Кольцевая)
export const TASHKENT_METRO_STATIONS = [
  // Чиланзарская линия
  { name: 'Буюк Ипак Йули', lat: 41.3264, lng: 69.3282, aliases: ['буюк ипак йули', 'максим горький', 'buyuk ipak yoli', 'maksim gorkiy'] },
  { name: 'Пушкин', lat: 41.3212, lng: 69.3125, aliases: ['пушкин', 'пушкина', 'пушкинская', 'pushkin'] },
  { name: 'Хамид Алимджан', lat: 41.3173, lng: 69.2951, aliases: ['хамид алимджан', 'хамида алимджана', 'hamid olimjon'] },
  { name: 'Амир Темур Хиёбони', lat: 41.3121, lng: 69.2825, aliases: ['амир темур хиёбони', 'сквер', 'amir temur xiyoboni', 'amir temur hiyoboni'] },
  { name: 'Мустакиллик Майдони', lat: 41.3114, lng: 69.2704, aliases: ['мустакиллик', 'мустакиллик майдони', 'mustaqillik', 'mustaqilliq maidoni', 'mustaqillik maydoni'] },
  { name: 'Пахтакор', lat: 41.3137, lng: 69.2591, aliases: ['пахтакор', 'paxtakor'] },
  { name: 'Дружба Народов', lat: 41.3091, lng: 69.2427, aliases: ['дружба народов', 'халклар дустлиги', 'xalqlar dostligi'] },
  { name: 'Миллий Бог', lat: 41.3019, lng: 69.2356, aliases: ['миллий бог', 'milliy bog'] },
  { name: 'Новза', lat: 41.2916, lng: 69.2229, aliases: ['новза', 'хамза', 'novza'] },
  { name: 'Мирзо Улугбек', lat: 41.2818, lng: 69.2127, aliases: ['метро мирзо улугбек', 'м мирзо улугбек', 'metro mirzo ulugbek'] },
  { name: 'Чиланзар', lat: 41.2721, lng: 69.2039, aliases: ['метро чиланзар', 'м чиланзар', 'метро чилонзор', 'chilonzor metro', 'chilonzor bekati', 'chilonzor metro bekati'] },
  { name: 'Алмазар', lat: 41.2602, lng: 69.1932, aliases: ['метро алмазар', 'м алмазар', 'метро олмазор', 'metro olmazor'] },
  { name: 'Чоштепа', lat: 41.2468, lng: 69.1955, aliases: ['чоштепа', 'choshtepa'] },
  { name: 'Узгариш', lat: 41.2364, lng: 69.2032, aliases: ['узгариш', 'ozgarish'] },
  { name: 'Сергели', lat: 41.2248, lng: 69.2141, aliases: ['метро сергели', 'м сергели'] },
  { name: 'Янгихаёт', lat: 41.2131, lng: 69.2179, aliases: ['метро янгихает', 'метро янгихаёт', 'чинор', 'chinor'] },
  // Узбекистанская линия
  { name: 'Беруни', lat: 41.3452, lng: 69.2072, aliases: ['беруни', 'беруний', 'beruniy'] },
  { name: 'Тинчлик', lat: 41.3338, lng: 69.2189, aliases: ['тинчлик', 'tinchlik', 'tinchli'] },
  { name: 'Чорсу', lat: 41.3266, lng: 69.2348, aliases: ['чорсу', 'chorsu'] },
  { name: 'Гафур Гулям', lat: 41.3237, lng: 69.2471, aliases: ['гафур гулям', 'гафура гуляма', 'gafur gulom'] },
  { name: 'Алишер Навои', lat: 41.3189, lng: 69.2546, aliases: ['алишер навои', 'алишера навои', 'alisher navoiy'] },
  { name: 'Узбекистанская', lat: 41.3095, lng: 69.2602, aliases: ['узбекистанская', 'узбекская', 'ozbekiston metro', 'ozbekiston bekati'] },
  { name: 'Космонавтов', lat: 41.3036, lng: 69.2654, aliases: ['космонавтов', 'космонавтлар', 'kosmonavtlar'] },
  { name: 'Ойбек', lat: 41.2981, lng: 69.2772, aliases: ['ойбек', 'айбек', 'oybek'] },
  { name: 'Ташкент', lat: 41.2923, lng: 69.2869, aliases: ['метро ташкент', 'м ташкент', 'северный вокзал'] },
  { name: 'Машинасозлар', lat: 41.2974, lng: 69.3081, aliases: ['машинасозлар', 'машсозлар', 'ташсельмаш', 'mashinasozlar'] },
  { name: 'Дустлик', lat: 41.2917, lng: 69.3227, aliases: ['дустлик', 'чкалов', 'чкалова', 'dostlik', 'chkalov'] },
  // Юнусабадская линия
  { name: 'Туркистон', lat: 41.3802, lng: 69.2952, aliases: ['туркистон', 'туркестан', 'turkiston'] },
  { name: 'Юнусабад', lat: 41.3665, lng: 69.2918, aliases: ['метро юнусабад', 'м юнусабад'] },
  { name: 'Шахристан', lat: 41.3536, lng: 69.2886, aliases: ['шахристан', 'хабиб абдуллаев', 'shahriston'] },
  { name: 'Бодомзор', lat: 41.3385, lng: 69.2852, aliases: ['бодомзор', 'бадамзар', 'bodomzor'] },
  { name: 'Минор', lat: 41.3282, lng: 69.2839, aliases: ['минор', 'minor'] },
  { name: 'Абдулла Кодыри', lat: 41.3186, lng: 69.2833, aliases: ['абдулла кодыри', 'абдуллы кадыри', 'abdulla qodiriy', 'abdulla qodirii'] },
  { name: 'Юнус Раджаби', lat: 41.3132, lng: 69.2827, aliases: ['юнус раджаби', 'yunus rajabiy', 'yunus rajabi'] },
  { name: 'Минг Урик', lat: 41.2989, lng: 69.2775, aliases: ['минг урик', 'мингурик', 'ming orik'] },
  // Кольцевая (Халка) линия
  { name: 'Технопарк', lat: 41.2921, lng: 69.3235, aliases: ['технопарк', 'дустлик-2', 'texnopark'] },
  { name: 'Яшнабад', lat: 41.2832, lng: 69.3422, aliases: ['метро яшнабад', 'авиасозлар метро'] },
  { name: 'Тузель', lat: 41.2815, lng: 69.3596, aliases: ['метро тузель', 'тузель', 'tuzel'] },
  { name: 'Олмос', lat: 41.2752, lng: 69.3694, aliases: ['олмос', 'olmos'] },
  { name: 'Рохат', lat: 41.2584, lng: 69.3653, aliases: ['рохат', 'rohat'] },
  { name: 'Янгиабад', lat: 41.2512, lng: 69.3446, aliases: ['янгиабад', 'янгиобод', 'yangiabad'] },
  { name: 'Куйлюк', lat: 41.2391, lng: 69.3292, aliases: ['метро куйлюк', 'куйлюк', 'qoyliq'] },
  { name: 'Матонат', lat: 41.2279, lng: 69.3075, aliases: ['матонат', 'matonat'] },
  { name: 'Киёт', lat: 41.2194, lng: 69.2896, aliases: ['киет', 'киёт', 'qiyot'] },
  { name: 'Толарик', lat: 41.2102, lng: 69.2724, aliases: ['толарик', 'tolariq'] },
  { name: 'Хонобод', lat: 41.2015, lng: 69.2542, aliases: ['хонобод', 'xonobod'] },
  { name: 'Курувчилар', lat: 41.1965, lng: 69.2361, aliases: ['курувчилар', 'quruvchilar'] },
  { name: 'Турон', lat: 41.1992, lng: 69.2185, aliases: ['турон', 'turon'] },
  { name: 'Кипчак', lat: 41.2054, lng: 69.2121, aliases: ['кипчак', 'qipchoq'] },
];

function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

/**
 * Ищет ближайшую станцию метро Ташкента в радиусе maxDistanceMeters (по умолчанию 1800 м)
 * с поправкой ×1.25 на реальный пешеходный путь и округлением до 50 м.
 * @returns {{ name: string, distanceMeters: number } | null}
 */
export function findNearestMetro(lat, lng, maxDistanceMeters = 1800) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return null;
  if (nLat < 41.15 || nLat > 41.45 || nLng < 69.1 || nLng > 69.45) return null;

  let best = null;
  for (const st of TASHKENT_METRO_STATIONS) {
    const rawMeters = haversineMeters(nLat, nLng, st.lat, st.lng);
    const walkMeters = Math.max(50, Math.round((rawMeters * 1.25) / 50) * 50);
    if (walkMeters <= maxDistanceMeters && (!best || walkMeters < best.distanceMeters)) {
      best = { name: st.name, distanceMeters: walkMeters };
    }
  }
  return best;
}

// База точных координат ориентиров, массивов, кварталов и ЖК (порядок от более узких к общим)
const LANDMARK_COORDS = [
  // ЖК (популярные комплексы)
  { label: 'ЖК NRG Oybek', lat: 41.2965, lng: 69.2795, aliases: ['nrg oybek'] },
  { label: 'ЖК NRG Park', lat: 41.3075, lng: 69.3185, aliases: ['nrg park'] },
  { label: 'ЖК NRG Mirzo Ulugbek', lat: 41.3345, lng: 69.3395, aliases: ['nrg mirzo ulugbek'] },
  { label: 'ЖК Nest One', lat: 41.3145, lng: 69.2485, aliases: ['nest one'] },
  { label: 'Tashkent City', lat: 41.3142, lng: 69.2505, aliases: ['tashkent city', 'ташкент сити', 'boulevard', 'gardens residence'] },
  { label: 'ЖК Modera Towers', lat: 41.2988, lng: 69.2665, aliases: ['modera towers'] },
  { label: 'ЖК Mirabad Avenue', lat: 41.2932, lng: 69.2742, aliases: ['mirabad avenue'] },
  { label: 'ЖК Greenwich', lat: 41.2885, lng: 69.2995, aliases: ['greenwich'] },
  { label: 'ЖК Parkwood', lat: 41.2895, lng: 69.2865, aliases: ['parkwood'] },
  { label: 'ЖК Vegas Tower', lat: 41.2695, lng: 69.2495, aliases: ['vegas tower'] },
  { label: 'ЖК Qushbegi Tower', lat: 41.2672, lng: 69.2442, aliases: ['qushbegi tower'] },
  { label: 'ЖК Mavera Town', lat: 41.2755, lng: 69.2625, aliases: ['mavera town'] },
  { label: 'ЖК Nukus Avenue', lat: 41.2865, lng: 69.2685, aliases: ['nukus avenue'] },
  { label: 'ЖК High Town City', lat: 41.3675, lng: 69.2895, aliases: ['high town city'] },
  { label: 'ЖК Assalom Maxtumquli', lat: 41.3095, lng: 69.3195, aliases: ['assalom maxtumquli'] },
  { label: 'ЖК Assalom Sohil', lat: 41.2855, lng: 69.3115, aliases: ['assalom sohil'] },
  { label: 'ЖК Olmazor Business City', lat: 41.3515, lng: 69.2395, aliases: ['olmazor business city'] },
  { label: 'ЖК Bobur Residence', lat: 41.2825, lng: 69.2545, aliases: ['bobur residence'] },
  { label: 'ЖК Oz Zamin', lat: 41.2985, lng: 69.3225, aliases: ['oz zamin', 'оз замин'] },
  { label: 'ЖК Park City Olmazor', lat: 41.3535, lng: 69.2365, aliases: ['park city olmazor', 'park city'] },
  { label: 'ЖК Tiara Residence', lat: 41.3265, lng: 69.3185, aliases: ['tiara residence'] },
  { label: 'ЖК Alfraganus', lat: 41.2815, lng: 69.2865, aliases: ['alfraganus', 'алфраганус'] },
  { label: 'ЖК Manzara', lat: 41.3675, lng: 69.2995, aliases: ['manzara', 'манзара'] },
  { label: 'ЖК Yunusabad Residence', lat: 41.3725, lng: 69.2925, aliases: ['yunusabad residence'] },
  { label: 'ЖК Infinity', lat: 41.3025, lng: 69.2895, aliases: ['жк infinity', 'jk infinity', 'infinity'] },
  { label: 'ЖК Seoul Mun', lat: 41.3015, lng: 69.2565, aliases: ['seoul mun', 'сеул мун'] },
  { label: 'Гунча', lat: 41.3255, lng: 69.2165, aliases: ['гунча', 'guncha'] },
  { label: 'Саракулька', lat: 41.2785, lng: 69.2995, aliases: ['саракулька', 'сарыкулька', 'sarakolka', 'sarako lka'] },
  { label: 'Джами', lat: 41.3515, lng: 69.2545, aliases: ['джами', 'жомий', 'jomiy'] },
  { label: 'Алайский базар', lat: 41.3185, lng: 69.2815, aliases: ['алайский', 'алайский базар', 'oloy bozori'] },
  { label: 'Чорсу', lat: 41.3265, lng: 69.2345, aliases: ['чорсу', 'chorsu'] },
  { label: 'Текстильный', lat: 41.2755, lng: 69.2545, aliases: ['текстильный', 'текстиль', 'текстилькомбинат'] },
  { label: 'Электроаппарат', lat: 41.2845, lng: 69.3105, aliases: ['электроаппарат', 'elektroapparat'] },
  { label: 'Новомосковская', lat: 41.3245, lng: 69.2995, aliases: ['новомосковская', 'novomoskovskaya'] },
  // Массивы и кварталы (конкретные)
  { label: 'ТТЗ-4', lat: 41.3575, lng: 69.3735, aliases: ['ттз 4', 'ттз-4', 'ttz 4', 'ttz-4'] },
  { label: 'ТТЗ-3', lat: 41.3550, lng: 69.3700, aliases: ['ттз 3', 'ттз-3', 'ttz 3', 'ttz-3'] },
  { label: 'ТТЗ-2', lat: 41.3525, lng: 69.3665, aliases: ['ттз 2', 'ттз-2', 'ttz 2', 'ttz-2'] },
  { label: 'ТТЗ-1', lat: 41.3485, lng: 69.3615, aliases: ['ттз 1', 'ттз-1', 'ttz 1', 'ttz-1'] },
  { label: 'ТТЗ', lat: 41.3535, lng: 69.3675, aliases: ['ттз', 'ttz', 'тракторный'] },
  { label: 'массив Хумоюн', lat: 41.3515, lng: 69.3425, aliases: ['хумоюн', 'humoyun', 'хумаюн'] },
  { label: 'массив Кумарик', lat: 41.2465, lng: 69.2585, aliases: ['кумарик', 'qumariq'] },
  { label: 'Карасу-6', lat: 41.3375, lng: 69.3625, aliases: ['карасу 6', 'карасу-6', 'qorasuv 6'] },
  { label: 'Карасу-5', lat: 41.3360, lng: 69.3600, aliases: ['карасу 5', 'карасу-5', 'qorasuv 5'] },
  { label: 'Карасу-4', lat: 41.3345, lng: 69.3575, aliases: ['карасу 4', 'карасу-4', 'qorasuv 4'] },
  { label: 'Карасу-3', lat: 41.3325, lng: 69.3545, aliases: ['карасу 3', 'карасу-3', 'qorasuv 3'] },
  { label: 'Карасу-2', lat: 41.3305, lng: 69.3515, aliases: ['карасу 2', 'карасу-2', 'qorasuv 2'] },
  { label: 'Карасу-1', lat: 41.3285, lng: 69.3475, aliases: ['карасу 1', 'карасу-1', 'qorasuv 1'] },
  { label: 'Карасу', lat: 41.3335, lng: 69.3555, aliases: ['карасу', 'корасув', 'qorasuv'] },
  ...[1, 2, 3, 4, 5, 6, 7].map((q) => ({
    label: `Куйлюк-${q}`,
    lat: 41.2445 + (q - 1) * 0.0005,
    lng: 69.3275 + (q - 1) * 0.0012,
    aliases: [`куйлюк ${q}`, `куйлюк-${q}`, `qoyliq ${q}`, `qoyliq-${q}`],
  })),
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19].map((q) => ({
    label: `Юнусабад ${q} квартал`,
    lat: q <= 10 ? 41.356 + (q - 1) * 0.0015 : 41.368 + (q - 11) * 0.0014,
    lng: q <= 10 ? 69.282 + (q % 3) * 0.005 : 69.295 + ((q - 11) % 4) * 0.005,
    aliases: [
      `юнусабад ${q}`, `юнусабад-${q}`, `юнусабад ${q} кв`, `юнусабад ${q} квартал`,
      `юнусабадский ${q}`, `юнусабадский район ${q}`, `юнусабадский район ${q} квартал`,
      `юнус-абад ${q}`, `юнус абад ${q}`, `yunusobod ${q}`, `yunusabad ${q}`,
    ],
  })),
  {
    label: 'Чиланзар 20А',
    lat: 41.2695,
    lng: 69.1865,
    aliases: ['чиланзар 20а', 'чиланзар-20а', 'чилонзор 20а', 'chilanzar 20a', 'chilonzor 20a', 'chil 20a'],
  },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 16, 17, 18, 19, 20].map((q) => ({
    label: `Чиланзар ${q} квартал`,
    lat: 41.2765 - (q % 4) * 0.002,
    lng: 69.2115 - Math.floor(q / 5) * 0.006,
    aliases: [
      `чиланзар ${q}`, `чиланзар-${q}`, `чиланзарский ${q}`, `чиланзарский район ${q} квартал`,
      `чилонзор ${q}`, `chilanzar ${q}`, `chilonzor ${q}`, `chil ${q}`,
    ],
  })),
  ...[11, 12, 13, 14, 15, 21, 22, 23, 24, 25, 26].map((q) => ({
    label: `Чиланзар ${q} квартал`,
    lat: q <= 15 ? 41.2815 : 41.2785,
    lng: q <= 15 ? 69.1935 : 69.1765,
    aliases: [
      `чиланзар ${q}`, `чиланзар-${q}`, `чиланзарский ${q}`, `чиланзарский район ${q} квартал`,
      `чилонзор ${q}`, `chilanzar ${q}`, `chilonzor ${q}`, `chil ${q}`,
    ],
  })),
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((q) => ({
    label: `Сергели-${q}`,
    lat: 41.2245 - (q - 1) * 0.0012,
    lng: 69.2195,
    aliases: [`сергели ${q}`, `сергели-${q}`, `sergeli ${q}`, `sergeli-${q}`],
  })),
  { label: 'Ц-1', lat: 41.3125, lng: 69.2935, aliases: ['ц-1', 'ц1', 'c-1', 'c1'] },
  { label: 'Ц-2', lat: 41.3165, lng: 69.2905, aliases: ['ц-2', 'ц2', 'c-2', 'c2'] },
  { label: 'Ц-4', lat: 41.3185, lng: 69.2815, aliases: ['ц-4', 'ц4', 'c-4', 'c4'] },
  { label: 'Ц-5', lat: 41.3235, lng: 69.2775, aliases: ['ц-5', 'ц5', 'c-5', 'c5'] },
  { label: 'Ц-6', lat: 41.3265, lng: 69.2745, aliases: ['ц-6', 'ц6', 'c-6', 'c6'] },
  { label: 'Ц-13', lat: 41.3225, lng: 69.2615, aliases: ['ц-13', 'ц13', 'c-13', 'c13'] },
  { label: 'Ц-14', lat: 41.3245, lng: 69.2565, aliases: ['ц-14', 'ц14', 'c-14', 'c14'] },
  { label: 'Ц-15', lat: 41.3275, lng: 69.2665, aliases: ['ц-15', 'ц15', 'c-15', 'c15'] },
  { label: 'Каракамыш 2/4', lat: 41.3675, lng: 69.2185, aliases: ['каракамыш 2 4', 'qoraqamish 2 4'] },
  { label: 'Каракамыш', lat: 41.3645, lng: 69.2155, aliases: ['каракамыш', 'коракамиш', 'qoraqamish'] },
  { label: 'Лисунова-4', lat: 41.2875, lng: 69.3495, aliases: ['лисунова 4', 'лисунова-4'] },
  { label: 'Лисунова-2', lat: 41.2905, lng: 69.3435, aliases: ['лисунова 2', 'лисунова-2'] },
  { label: 'Лисунова', lat: 41.2895, lng: 69.3455, aliases: ['лисунова', 'lisunova', 'авиасозлар', 'кадышева'] },
  { label: 'Спутник', lat: 41.2245, lng: 69.2225, aliases: ['спутник', 'sputnik'] },
  { label: 'Алгоритм', lat: 41.2635, lng: 69.1585, aliases: ['алгоритм 30', 'алгоритм 31', 'алгоритм', 'algoritm'] },
  { label: 'Дархан', lat: 41.3185, lng: 69.3025, aliases: ['дархан', 'darxon'] },
  { label: 'Паркентский', lat: 41.3135, lng: 69.3275, aliases: ['паркентский', 'паркентская', 'паркент', 'parkent'] },
  { label: 'Госпитальный', lat: 41.2955, lng: 69.2795, aliases: ['госпитальный', 'госпиталка', 'мирабадский базар'] },
  { label: 'Узбум', lat: 41.2825, lng: 69.2985, aliases: ['узбум', 'uzbum'] },
  { label: 'Кушбеги', lat: 41.2685, lng: 69.2455, aliases: ['кушбеги', 'qushbegi'] },
  { label: 'Себзар', lat: 41.3315, lng: 69.2475, aliases: ['себзар', 'себзор', 'sebzar'] },
  { label: 'Лабзак', lat: 41.3265, lng: 69.2665, aliases: ['лабзак', 'labzak'] },
  { label: 'Бешагач', lat: 41.3045, lng: 69.2455, aliases: ['бешагач', 'бешёгоч', 'beshyogoch'] },
  { label: 'Катартал', lat: 41.2825, lng: 69.2055, aliases: ['катартал', 'qatortol'] },
  { label: 'Фархадский', lat: 41.2885, lng: 69.1815, aliases: ['фархадский', 'фархад', 'farhod'] },
  { label: 'Ипподром', lat: 41.2485, lng: 69.1685, aliases: ['ипподром', 'абу сахий', 'бек барака'] },
  { label: 'Водник', lat: 41.2135, lng: 69.3425, aliases: ['водник', 'vodnik'] },
  { label: 'Шота Руставели', lat: 41.2865, lng: 69.2595, aliases: ['шота руставели', 'руставели', 'rustaveli'] },
  { label: 'Мегапланет', lat: 41.3672, lng: 69.2912, aliases: ['мегапланет', 'мега планет', 'универсам', 'megaplanet'] },
  {
    label: 'ТК INDEX',
    lat: 41.2015,
    lng: 69.2335,
    aliases: [
      'ташкент индекс', 'тошкент индекс', 'tashkent index',
      'тк index', 'торгового комплекса index', 'торговый комплекс index', 'index savdo majmuasi', 'тк индекс',
    ],
  },
  // Станции метро (добавляются автоматически)
  ...TASHKENT_METRO_STATIONS.map((s) => ({
    label: `м. ${s.name}`,
    lat: s.lat,
    lng: s.lng,
    aliases: [...s.aliases, `${s.name} metro`, `${s.name} bekati`],
  })),
].map((entry) => ({
  ...entry,
  patterns: compilePatterns(entry.aliases),
}));

const BORDER_TOLERANCE_METERS = 800;

function distanceToSegmentMeters(lat, lng, aLng, aLat, bLng, bLat) {
  const cosLat = Math.cos((lat * Math.PI) / 180);
  const px = lng * cosLat;
  const py = lat;
  const ax = aLng * cosLat;
  const ay = aLat;
  const bx = bLng * cosLat;
  const by = bLat;
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq > 0 ? ((px - ax) * dx + (py - ay) * dy) / lenSq : 0;
  t = Math.max(0, Math.min(1, t));
  return haversineMeters(lat, lng, ay + t * dy, (ax + t * dx) / cosLat);
}

function minDistanceToDistrictPolygonMeters(lat, lng, canonicalDistrict) {
  let minDist = Infinity;
  for (const feature of DISTRICTS_GEOJSON.features || []) {
    if (normalizeDistrict(feature.properties?.name) !== canonicalDistrict) continue;
    const geom = feature.geometry;
    if (!geom) continue;
    const polygons = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];
    for (const poly of polygons) {
      for (const ring of poly) {
        for (let i = 0; i < ring.length - 1; i++) {
          const d = distanceToSegmentMeters(lat, lng, ring[i][0], ring[i][1], ring[i + 1][0], ring[i + 1][1]);
          if (d < minDist) minDist = d;
        }
      }
    }
  }
  return minDist;
}

/**
 * Проверяет, что координаты согласованы с уже известным районом:
 * попадают в его полигон либо лежат не дальше BORDER_TOLERANCE_METERS от границы.
 */
export function isCoordsConsistentWithDistrict(lat, lng, expectedDistrict) {
  const canonicalExpected = normalizeDistrict(expectedDistrict);
  if (!canonicalExpected) return true;
  const actual = pointInTashkentPolygons(lat, lng) || detectByCoords(lat, lng);
  if (!actual || actual === canonicalExpected) return true;
  return minDistanceToDistrictPolygonMeters(lat, lng, canonicalExpected) <= BORDER_TOLERANCE_METERS;
}

const STREET_CONTEXT_RE =
  /(?<![\p{L}\p{N}])(?:ул\.?|улица|проспект|пр-т|шоссе|переулок|кўчаси|kochasi|ориентир|ор-р|рядом|вдоль|напротив)(?![\p{L}\p{N}])/iu;

const TYPE_PRIORITY = { zhk: 0, area: 1, poi: 2, street: 3 };
const UZ_CASE_TAIL_RE = /(?:dagi|larda|lardan|larga|ning|dan|tan|lar|lik|da|ga|ka|qa|ni|li)$/;

const BARE_CITY_COUNTRY_WORD_SET = new Set([
  'узбекистан', 'uzbekistan', 'ozbekiston', 'республика', 'respublika', 'respublikasi',
  'ташкент', 'тошкент', 'tashkent', 'toshkent',
  'г', 'город', 'gorod', 'shahri', 'shahar',
]);

/**
 * Возвращает true, если строка состоит исключительно из голого названия города/страны
 * («Ташкент», «Узбекистан», «Ташкент, Узбекистан», «г. Ташкент» и т.п.) без района,
 * улицы, ЖК или ориентира.
 */
export function isBareCityOrCountry(str) {
  const norm = normalizeUzGeoText(str);
  if (!norm) return true;
  const words = norm.split(' ').filter(Boolean);
  return words.length > 0 && words.every((w) => BARE_CITY_COUNTRY_WORD_SET.has(w));
}

const GAZETTEER_INDEX = new Map();
let GAZETTEER_MAX_WORDS = 4;

function indexGazetteerEntries(entries, sourceRank) {
  for (const entry of entries) {
    const phrases = [entry.n, ...(entry.a || [])];
    for (const p of phrases) {
      const norm = normalizeUzGeoText(p);
      if (!norm || isBareCityOrCountry(norm)) continue;
      const words = norm.split(' ').filter(Boolean);
      if (words.length === 0 || words.length > 6) continue;
      if (words.length > GAZETTEER_MAX_WORDS) GAZETTEER_MAX_WORDS = words.length;
      const key = words.join(' ');
      let bucket = GAZETTEER_INDEX.get(key);
      if (!bucket) {
        bucket = [];
        GAZETTEER_INDEX.set(key, bucket);
      }
      bucket.push({ entry, sourceRank, wordCount: words.length, normKey: key });
    }
  }
}

indexGazetteerEntries(TASHKENT_ALIASES, 0);
indexGazetteerEntries(OSM_GAZETTEER, 1);

function lookupGazetteerInField(rawField, expectedDistrict, { allowStreets = true, allowPoi = true } = {}) {
  const hay = normalizeUzGeoText(rawField);
  if (!hay) return null;
  const tokens = hay.split(' ').filter(Boolean);
  if (tokens.length === 0) return null;

  const hasStreetContext = STREET_CONTEXT_RE.test(String(rawField || ''));
  let best = null;

  for (let i = 0; i < tokens.length; i++) {
    const maxLen = Math.min(GAZETTEER_MAX_WORDS, tokens.length - i);
    for (let len = maxLen; len >= 1; len--) {
      const slice = tokens.slice(i, i + len);
      const gram = slice.join(' ');
      let candidates = GAZETTEER_INDEX.get(gram);
      if (!candidates && slice.length >= 1) {
        const strippedLast = slice[slice.length - 1].replace(UZ_CASE_TAIL_RE, '');
        if (strippedLast.length >= 3 && strippedLast !== slice[slice.length - 1]) {
          candidates = GAZETTEER_INDEX.get([...slice.slice(0, -1), strippedLast].join(' '));
        }
      }
      if (!candidates) continue;

      for (const cand of candidates) {
        const { entry, sourceRank, wordCount, normKey } = cand;
        if (entry.t === 'street') {
          if (!allowStreets) continue;
          if (sourceRank === 1 && !hasStreetContext && normKey.length < 7) continue;
        }
        if (entry.t === 'poi' && !allowPoi) continue;
        if (!isCoordsConsistentWithDistrict(entry.lat, entry.lng, expectedDistrict)) continue;

        const score =
          (sourceRank === 0 ? 1000 : 0) +
          (3 - (TYPE_PRIORITY[entry.t] ?? 3)) * 100 +
          wordCount * 15 +
          normKey.length;
        if (!best || score > best.score) {
          let streetQuery = null;
          if (entry.t === 'street' && tokens[i + len] && /^\d{1,4}[а-яa-z]?$/i.test(tokens[i + len])) {
            streetQuery = `${entry.n} ${tokens[i + len]}`;
          }
          best = { entry, sourceRank, score, streetQuery };
        }
      }
    }
  }

  return best;
}

/**
 * Определяет максимально точные координаты для пина на карте:
 *   1. Координаты с площадки (если в пределах Ташкента) → precision: 'exact'
 *   2. Ориентир / ЖК / массив / метро из address → title → description → precision: 'landmark'
 *   3. Офлайн-справочник Ташкента (алиасы + OSM Gazetteer) → precision: 'landmark'
 *   4. Центроид района → precision: 'district'
 *
 * @returns {{ lat: number, lng: number, precision: 'exact'|'landmark'|'district', matchedLabel: string|null, streetQuery?: string|null } | null}
 */
export function resolvePreciseCoords(listing = {}) {
  const rawLat = listing.geo_coords?.lat ?? listing.lat;
  const rawLng = listing.geo_coords?.lng ?? listing.lng;
  const nLat = Number(rawLat);
  const nLng = Number(rawLng);
  if (
    Number.isFinite(nLat) &&
    Number.isFinite(nLng) &&
    (pointInTashkentPolygons(nLat, nLng) || (nLat >= 41.15 && nLat <= 41.45 && nLng >= 69.1 && nLng <= 69.45))
  ) {
    return { lat: nLat, lng: nLng, precision: 'exact', matchedLabel: null };
  }

  const canonical = normalizeDistrict(listing.district);
  const fields = [
    listing.address || '',
    listing.title || '',
    stripProximityPhrases(listing.description || listing.raw_text || ''),
  ];
  for (const field of fields) {
    const hay = normalizeUzGeoText(field);
    if (!hay) continue;
    for (const entry of LANDMARK_COORDS) {
      if (entry.patterns.some((re) => re.test(hay))) {
        if (!isCoordsConsistentWithDistrict(entry.lat, entry.lng, canonical)) {
          continue;
        }
        return { lat: entry.lat, lng: entry.lng, precision: 'landmark', matchedLabel: entry.label };
      }
    }
  }

  for (const field of fields) {
    const gaz = lookupGazetteerInField(field, canonical, { allowStreets: true, allowPoi: true });
    if (gaz) {
      return {
        lat: gaz.entry.lat,
        lng: gaz.entry.lng,
        precision: 'landmark',
        matchedLabel: gaz.entry.n,
        ...(gaz.streetQuery ? { streetQuery: gaz.streetQuery } : {}),
      };
    }
  }

  const centroid = DISTRICT_CENTROIDS.find((c) => c.canonical === canonical);
  if (centroid) {
    return { lat: centroid.lat, lng: centroid.lng, precision: 'district', matchedLabel: null };
  }
  return null;
}

const yandexGeocodeCache = new Map();

export function clearYandexGeocodeCache() {
  yandexGeocodeCache.clear();
}

const YANDEX_REJECTED_KINDS = new Set(['locality', 'province', 'district', 'area', 'country']);

/**
 * Геокодер Яндекс.Карт (fallback, когда нет точных координат и не сработал локальный словарь).
 * Отбрасывает общие заглушки (locality/province/district) и проверяет OSM-полигоны.
 *
 * @param {string} query адрес, улица, ЖК или ориентир
 * @param {{ apiKey?: string, fetchImpl?: typeof fetch, cacheGet?: Function, cacheSet?: Function }} [options]
 * @returns {Promise<{ lat: number, lng: number, district: string|null, matchedLabel: string } | null>}
 */
export async function geocodeWithYandex(
  query,
  { apiKey = process.env.YANDEX_GEOCODER_API_KEY, fetchImpl = fetch, cacheGet = null, cacheSet = null } = {}
) {
  const cleanQuery = String(query || '').replace(/\s+/g, ' ').trim();
  if (!apiKey || cleanQuery.length < 3 || isBareCityOrCountry(cleanQuery)) return null;

  const cacheKey = normalizeUzGeoText(cleanQuery);
  if (!cacheKey) return null;
  if (yandexGeocodeCache.has(cacheKey)) {
    return yandexGeocodeCache.get(cacheKey);
  }
  if (typeof cacheGet === 'function') {
    const dbHit = await cacheGet(cacheKey);
    if (dbHit !== undefined) {
      yandexGeocodeCache.set(cacheKey, dbHit);
      return dbHit;
    }
  }

  try {
    const url =
      `https://geocode-maps.yandex.ru/1.x/?apikey=${encodeURIComponent(apiKey)}` +
      `&geocode=${encodeURIComponent(`Ташкент, ${cleanQuery}`)}&format=json&results=1&lang=ru_RU`;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(4500) });
    if (!res?.ok) {
      yandexGeocodeCache.set(cacheKey, null);
      return null;
    }

    const data = await res.json();
    const geoObject = data?.response?.GeoObjectCollection?.featureMember?.[0]?.GeoObject;
    const meta = geoObject?.metaDataProperty?.GeocoderMetaData;
    const kind = String(meta?.kind || '').toLowerCase();
    if (kind && YANDEX_REJECTED_KINDS.has(kind)) {
      yandexGeocodeCache.set(cacheKey, null);
      if (typeof cacheSet === 'function') await cacheSet(cacheKey, null);
      return null;
    }

    const posStr = geoObject?.Point?.pos;
    if (!posStr) {
      yandexGeocodeCache.set(cacheKey, null);
      if (typeof cacheSet === 'function') await cacheSet(cacheKey, null);
      return null;
    }

    // Яндекс отдаёт Point.pos в формате "lng lat"
    const [rawLng, rawLat] = String(posStr).trim().split(/\s+/);
    const lat = Number(rawLat);
    const lng = Number(rawLng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      yandexGeocodeCache.set(cacheKey, null);
      return null;
    }

    // Проверяем, что точка реально внутри одного из 12 полигонов города Ташкента, а не в области
    const polyDistrict = pointInTashkentPolygons(lat, lng);
    if (!polyDistrict) {
      yandexGeocodeCache.set(cacheKey, null);
      if (typeof cacheSet === 'function') await cacheSet(cacheKey, null);
      return null;
    }

    const components = meta?.Address?.Components || [];
    let componentDistrict = null;
    for (const comp of components) {
      if (comp?.kind === 'district' || comp?.kind === 'area') {
        componentDistrict = normalizeDistrict(comp.name);
        if (componentDistrict) break;
      }
    }

    const district = componentDistrict || detectByCoords(lat, lng) || polyDistrict;
    const matchedLabel = String(geoObject?.name || cleanQuery).trim();
    const result = { lat, lng, district, matchedLabel };
    yandexGeocodeCache.set(cacheKey, result);
    if (typeof cacheSet === 'function') await cacheSet(cacheKey, result);
    return result;
  } catch (err) {
    console.warn(`[geocodeWithYandex] ошибка для "${cleanQuery}": ${err.message}`);
    yandexGeocodeCache.set(cacheKey, null);
    return null;
  }
}

/**
 * Достаёт из объявления короткий запрос (адрес, ЖК, улицу, ориентир, махаллю) для Яндекс Геокодера.
 */
export function extractGeocodeQuery(listing = {}) {
  const addr = String(listing.address || '').trim();
  if (addr.length >= 4 && !isBareCityOrCountry(addr)) {
    return addr.slice(0, 80);
  }
  const text = `${listing.title || ''}\n${stripProximityPhrases(listing.description || listing.raw_text || '')}`;
  const zhk = text.match(/(?<![\p{L}\p{N}])(?:ЖК|JK)(?![\p{L}\p{N}])\s+[«"']?([A-Za-zА-Яа-яёЁ0-9\s'-]{3,35})/iu);
  if (zhk) return `ЖК ${zhk[1].trim()}`;

  const brandZhk = text.match(/(?<![\p{L}\p{N}])((?:NRG|Assalom|Murad\s+Buildings)\s+[A-Za-zА-Яа-яёЁ0-9'-]+(?:\s+[A-Za-zА-Яа-яёЁ0-9'-]+)?)(?![\p{L}\p{N}])/iu);
  if (brandZhk) return brandZhk[1].trim();

  const suffixZhk = text.match(/(?<![\p{L}\p{N}])([A-Za-zА-Яа-яёЁ0-9'-]+(?:\s+[A-Za-zА-Яа-яёЁ0-9'-]+){0,2}\s+(?:Residence|City|Towers|Park|Plaza|Avenue|Square)(?:\s+(?!Продает|Сдает|Аренд|Квартир|Сотила|Sotiladi|Ijaraga)[A-ZА-ЯЁ][A-Za-zА-Яа-яёЁ0-9'-]+)?)(?![\p{L}\p{N}])/iu);
  if (suffixZhk) return suffixZhk[1].trim();

  const rawCombined = `${listing.title || ''}\n${listing.description || listing.raw_text || ''}`;
  const street = rawCombined.match(/(?<![\p{L}\p{N}])(?:ориентир|ор-р|mo['’`ʻ]?ljal|рядом\s+с|ул\.?|улица|проспект|пр-т|кўчаси|kochasi|махалля|mahalla)(?![\p{L}\p{N}])\s*[:\-–]?\s*([A-Za-zА-Яа-яёЁ0-9\s'-]{3,45})/iu);
  if (street && !isBareCityOrCountry(street[1])) return street[1].trim();

  return null;
}

/**
 * Асинхронный резолвер координат с полным приоритетом:
 *   1. Точные координаты с площадки ('exact')
 *   2. Локальный словарь ориентиров/метро/ЖК ('landmark')
 *   3. Яндекс Геокодер ('yandex')
 *   4. Центроид района ('district')
 */
export async function resolvePreciseCoordsAsync(listing = {}, geocodeOptions = {}) {
  const sync = resolvePreciseCoords(listing);
  const expectedDistrict = normalizeDistrict(listing.district);
  if (sync?.streetQuery) {
    const streetQuery =
      expectedDistrict && !normalizeDistrict(sync.streetQuery)
        ? `${sync.streetQuery}, ${expectedDistrict} район`
        : sync.streetQuery;
    const yandexStreet = await geocodeWithYandex(streetQuery, geocodeOptions);
    if (yandexStreet && isCoordsConsistentWithDistrict(yandexStreet.lat, yandexStreet.lng, expectedDistrict)) {
      return {
        lat: yandexStreet.lat,
        lng: yandexStreet.lng,
        precision: 'yandex',
        matchedLabel: yandexStreet.matchedLabel,
        district: yandexStreet.district,
      };
    }
  }
  if (sync && (sync.precision === 'exact' || sync.precision === 'landmark')) {
    return sync;
  }

  const baseQuery = extractGeocodeQuery(listing);
  if (baseQuery) {
    const query =
      expectedDistrict && !normalizeDistrict(baseQuery)
        ? `${baseQuery}, ${expectedDistrict} район`
        : baseQuery;
    const yandex = await geocodeWithYandex(query, geocodeOptions);
    if (yandex && isCoordsConsistentWithDistrict(yandex.lat, yandex.lng, expectedDistrict)) {
      return {
        lat: yandex.lat,
        lng: yandex.lng,
        precision: 'yandex',
        matchedLabel: yandex.matchedLabel,
        district: yandex.district,
      };
    }
  }

  return sync;
}
