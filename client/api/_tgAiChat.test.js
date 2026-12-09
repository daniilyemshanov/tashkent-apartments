import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';

const { formatAnswer, handleTgAiChat, loadContinuation, formatLocalSearchResponse, parseAgentFlagCommand } = await import('./_tgAiChat.js');
const { splitExactAndFallback, searchListings, searchListingsTwoTier, detectHiddenAgentSignal, parseLocalSearchFilters } = await import('./_chatSearch.js');
const { mapSearchUrl } = await import('./_mapLinks.js');

test('formatAnswer renders clean Telegram HTML cards and escapes special chars', () => {
  const replyRaw =
    'Найдено <b>1 вариант</b> (3-комн., до $160 000):\n\n' +
    '<b>1. 3-комн · 80 м² · $119 600</b> ($1 490/м²)\n' +
    '📍 Яккасарай, ул. Бабура · ЖК Bobur & Co\n' +
    '🏠 5/16 эт. · Евроремонт · площадь > 75 м² [id:olx_1] [map:ул. Бабура, Яккасарай, Ташкент]';

  const cards = [
    {
      id: 'olx_1',
      url: 'https://www.olx.uz/d/obyavlenie/test-1.html?foo=1&bar=2',
      tg: 'https://t.me/c/4439617987/123',
      map: 'https://maps.google.com/?q=Bobur',
    },
  ];

  const html = formatAnswer(replyRaw, cards, true);

  assert.ok(html.includes('Найдено <b>1 вариант</b>'));
  assert.ok(html.includes('<b>1. 3-комн · 80 м² · $119 600</b> ($1 490/м²)'));
  assert.ok(html.includes('ЖК Bobur &amp; Co'));
  assert.ok(html.includes('площадь &gt; 75 м²'));
  assert.ok(
    html.includes(
      '<a href="https://www.olx.uz/d/obyavlenie/test-1.html?foo=1&amp;bar=2">OLX</a> · ' +
        '<a href="https://t.me/c/4439617987/123">Пост в группе</a> · ' +
        '<a href="https://maps.google.com/?q=Bobur">На карте</a>'
    )
  );
  assert.ok(html.endsWith('<i>Продолжайте, отвечая (Reply) на это сообщение. Начать заново: /ai новый</i>'));
});

test('formatAnswer strips unclosed b/i tags so Telegram HTML never breaks', () => {
  const html = formatAnswer('<b>Заголовок\nПросто текст <i>ошибка', [], false);
  assert.equal(html, 'Заголовок\nПросто текст ошибка');
});

test('formatAnswer keeps all 5 cards when total length is between 2600 and 4096 chars', () => {
  const cards = [];
  const blocks = ['Найдено <b>5 вариантов</b>:'];
  for (let i = 1; i <= 5; i++) {
    const id = `olx_${i}`;
    cards.push({ id, url: `https://olx.uz/${id}`, tg: `https://t.me/c/1/${i}` });
    blocks.push(
      `<b>${i}. 3-комн · 80 м² · $120 000</b> ($1 500/м²)\n` +
        `📍 Яккасарай, ул. Бабура ${'а'.repeat(420)}\n` +
        `🏠 5/16 эт. · Евроремонт [id:${id}]`
    );
  }
  const html = formatAnswer(blocks.join('\n\n'), cards, true);
  assert.ok(html.length > 2600);
  assert.ok(html.length <= 4096);
  assert.ok(html.includes('<b>5. 3-комн'));
  assert.ok(html.includes('https://olx.uz/olx_5'));
});

test('formatAnswer trims strictly at card boundary when exceeding 4096 chars', () => {
  const cards = [];
  const blocks = ['Найдено <b>5 вариантов</b>:'];
  for (let i = 1; i <= 5; i++) {
    const id = `olx_${i}`;
    cards.push({ id, url: `https://olx.uz/${id}`, tg: `https://t.me/c/1/${i}` });
    blocks.push(
      `<b>${i}. 3-комн · 80 м² · $120 000</b> ($1 500/м²)\n` +
        `📍 Яккасарай, ориентир ${'б'.repeat(750)}\n` +
        `🏠 5/16 эт. · Евроремонт [id:${id}]`
    );
  }
  const html = formatAnswer(blocks.join('\n\n'), cards, true);
  assert.ok(html.length <= 4096);
  assert.ok(html.includes('<b>4. 3-комн'));
  assert.ok(html.includes('https://olx.uz/olx_4'));
  assert.ok(!html.includes('<b>5. 3-комн'));
  assert.ok(html.endsWith('<i>Продолжайте, отвечая (Reply) на это сообщение. Начать заново: /ai новый</i>'));
});

test('regression: Мирзо-Улугбекский · ЖК Феруза -> Аренда до 700; -> Reply да 700$', async () => {
  const savedStates = new Map();
  let nextMsgId = 100;
  const sentMessages = [];
  const editedMessages = [];

  const deps = {
    loadChat: async (chatId, userId) => savedStates.get(`${chatId}:${userId}`) || null,
    saveChat: async (chatId, userId, state) => {
      savedStates.set(`${chatId}:${userId}`, state);
    },
    sendMessage: async (chatId, text, extra) => {
      const id = nextMsgId++;
      sentMessages.push({ id, chatId, text, extra });
      return { ok: true, result: { message_id: id } };
    },
    editMessageText: async (chatId, messageId, text) => {
      editedMessages.push({ chatId, messageId, text });
      return { ok: true, result: { message_id: messageId } };
    },
    runListingChat: async () => ({ ok: false, error: 'ai_unavailable' }),
    searchListingsTwoTier: async (filters) => {
      if (!filters.deal) return { exact: [], fallback: [], hasLandmarkFilter: true };
      return {
        exact: [
          {
            id: 'olx_feruza_1',
            title: 'ЖК Феруза 2-комн 65 м²',
            rooms: 2,
            area: 65,
            usd: 650,
            usd_m2: null,
            deal_type: 'rent',
            district: 'Мирзо-Улугбекский',
            url: 'https://olx.uz/feruza-1',
            posted: '2026-12-09',
          },
        ],
        fallback: [],
        hasLandmarkFilter: true,
      };
    },
  };

  // Шаг 1: /ai Мирзо-Улугбекский · ЖК Феруза (без сделки) -> кнопки Аренда/Покупка
  const step1 = await handleTgAiChat(
    { chat: { id: -1001, type: 'supergroup' }, from: { id: 42 }, message_id: 10, text: '/ai Мирзо-Улугбекский · ЖК Феруза' },
    'Мирзо-Улугбекский · ЖК Феруза',
    null,
    deps
  );
  assert.ok(step1.ok);
  assert.ok(step1.html.includes('Аренда'));
  assert.ok(step1.botMsgId);

  // Шаг 2: Юзер пишет "Аренда до 700;" без Reply — сессия должна подхватиться по 15-мин TTL, поиск выполняется сразу с пометкой про $
  const cont2 = await loadContinuation(
    { chat: { id: -1001, type: 'supergroup' }, from: { id: 42 }, message_id: 11, text: 'Аренда до 700;' },
    deps.loadChat
  );
  assert.ok(cont2, 'short refinement should continue active /ai session');
  const step2 = await handleTgAiChat(
    { chat: { id: -1001, type: 'supergroup' }, from: { id: 42 }, message_id: 11, text: 'Аренда до 700;' },
    'Аренда до 700;',
    cont2,
    deps
  );
  assert.ok(step2.ok);
  assert.ok(step2.html.includes('Точно по «Феруза» (1)'));
  assert.ok(step2.html.includes('$650/мес'));
  assert.ok(step2.html.includes('Валюту не указали — ищу в $'));

  // Шаг 3: Юзер делает Reply "да 700$" на сообщение бота -> сессия продолжается
  const cont3 = await loadContinuation(
    {
      chat: { id: -1001, type: 'supergroup' },
      from: { id: 42 },
      message_id: 12,
      text: 'да 700$',
      reply_to_message: { message_id: step2.botMsgId, from: { is_bot: true } },
    },
    deps.loadChat
  );
  assert.ok(cont3, 'Reply to any bot message in session must continue /ai');
});

test('splitExactAndFallback separates exact landmark matches from district fallback', () => {
  const rows = [
    { id: '1', title: 'ЖК Феруза 2-комн', district: 'Мирзо-Улугбекский', text: 'Массив Феруза, рядом метро' },
    { id: '2', title: 'ЖК Богишамол / Сампи', district: 'Мирзо-Улугбекский', text: 'Ориентир Сампи' },
    { id: '3', title: 'ул. Морозова / Инха', district: 'Мирзо-Улугбекский', text: 'Университет Инха' },
  ];
  const split = splitExactAndFallback(rows, 'ЖК Феруза', 5);
  assert.deepEqual(split.exact.map((r) => r.id), ['1']);
  assert.deepEqual(split.fallback.map((r) => r.id), ['2', '3']);

  const html = formatLocalSearchResponse(split, {
    filters: { landmark: 'Феруза', district: ['Мирзо-Улугбекский'], deal: 'rent' },
    assumedUsd: false,
  });
  assert.ok(html.includes('🎯 <b>Точно по «Феруза» (1):</b>'));
  assert.ok(html.includes('📍 <b>Ещё в Мирзо-Улугбекский (2):</b>'));
});

test('rent cards omit $/m2 and use yandex.uz/maps instead of google.com/maps', () => {
  const mapUrl = mapSearchUrl('ЖК Феруза, Мирзо-Улугбекский, Ташкент');
  assert.ok(mapUrl.startsWith('https://yandex.uz/maps/'));
  assert.ok(!mapUrl.includes('google.com/maps'));

  const html = formatLocalSearchResponse(
    {
      exact: [
        {
          id: 'olx_rent_1',
          title: 'ЖК Феруза',
          rooms: 2,
          area: 60,
          usd: 600,
          usd_m2: 10,
          deal_type: 'rent',
          district: 'Мирзо-Улугбекский',
          url: 'https://olx.uz/rent1',
          posted: '2026-12-09',
        },
      ],
      fallback: [],
      hasLandmarkFilter: true,
    },
    { filters: { landmark: 'Феруза', deal: 'rent' }, assumedUsd: false }
  );
  assert.ok(html.includes('$600/мес'));
  assert.ok(!html.includes('/м²'));
  assert.ok(html.includes('https://yandex.uz/maps/'));
  assert.ok(!html.includes('google.com/maps'));
});

test('searchListings excludes is_archived, flagged_agent, is_duplicate, and agent', async () => {
  const neqCalls = [];
  const fakeQuery = {
    select() { return this; },
    neq(col, val) { neqCalls.push([col, val]); return this; },
    eq() { return this; },
    in() { return this; },
    gte() { return this; },
    lte() { return this; },
    or() { return this; },
    not() { return this; },
    order() { return this; },
    limit: async () => ({ data: [], error: null }),
  };
  const fakeSupabase = {
    from: () => fakeQuery,
  };
  await searchListings({ deal: 'rent' }, { supabase: fakeSupabase, getUsdRate: async () => ({ rate: 12700 }) });
  assert.ok(neqCalls.some(([c, v]) => c === 'is_archived' && v === true));
  assert.ok(neqCalls.some(([c, v]) => c === 'flagged_agent' && v === true));
  assert.ok(neqCalls.some(([c, v]) => c === 'is_duplicate' && v === true));
  assert.ok(neqCalls.some(([c, v]) => c === 'label_kind' && v === 'agent'));
});

test('hidden agent pre-filter excludes "комиссия 50%" / "boshqa variantlar bor" and substitutes clean owner with 🛡 notice', async () => {
  assert.ok(detectHiddenAgentSignal({ raw_text: 'Сдам срочно, комиссия 50%' }));
  assert.ok(detectHiddenAgentSignal({ raw_text: 'Boshqa variantlar bor, qongiroq qiling' }));
  assert.equal(detectHiddenAgentSignal({ raw_text: 'Собственник, без комиссии, ремонт хороший' }), null);

  const mockRows = [
    {
      id: 'olx_agent_1',
      title: '2-комн Феруза',
      price_value: 600,
      price_currency: 'USD',
      deal_type: 'rent',
      property_type: 'apartment',
      district: 'Мирзо-Улугбекский',
      rooms: 2,
      area: 60,
      raw_text: 'Срочно! Комиссия 50%, есть и другие варианты',
      url: 'https://olx.uz/a1',
      label_kind: 'owner',
    },
    {
      id: 'olx_agent_2',
      title: '2-комн Феруза',
      price_value: 650,
      price_currency: 'USD',
      deal_type: 'rent',
      property_type: 'apartment',
      district: 'Мирзо-Улугбекский',
      rooms: 2,
      area: 65,
      raw_text: 'Boshqa variantlar bor',
      url: 'https://olx.uz/a2',
      label_kind: 'owner',
    },
    {
      id: 'olx_clean_1',
      title: '2-комн Феруза от хозяина',
      price_value: 620,
      price_currency: 'USD',
      deal_type: 'rent',
      property_type: 'apartment',
      district: 'Мирзо-Улугбекский',
      rooms: 2,
      area: 62,
      raw_text: 'Своя квартира, без комиссии, мебель и техника',
      url: 'https://olx.uz/c1',
      label_kind: 'owner',
    },
  ];
  const fakeQuery = {
    select() { return this; },
    neq() { return this; },
    eq() { return this; },
    in() { return this; },
    gte() { return this; },
    lte() { return this; },
    or() { return this; },
    not() { return this; },
    order() { return this; },
    limit: async () => ({ data: mockRows, error: null }),
  };
  const res = await searchListingsTwoTier(
    { deal: 'rent', ownerOnly: true, landmark: 'Феруза' },
    { supabase: { from: () => fakeQuery }, getUsdRate: async () => ({ rate: 12700 }) }
  );
  assert.deepEqual(res.exact.map((r) => r.id), ['olx_clean_1']);
  assert.equal(res.filteredAgents.length, 2);

  const html = formatLocalSearchResponse(res, { filters: { landmark: 'Феруза', deal: 'rent' }, assumedUsd: false });
  assert.ok(html.includes('olx.uz/c1'));
  assert.ok(!html.includes('olx.uz/a1'));
  assert.ok(html.includes('🛡 Отсеял 2 похожих на риелтора'));
});

test('interactive "2-й это агент" flags #2 in DB and serves replacement from extraPool', async () => {
  assert.equal(parseAgentFlagCommand('2-й это агент'), 2);
  assert.equal(parseAgentFlagCommand('№3 риелтор'), 3);
  assert.equal(parseAgentFlagCommand('убери второй, там маклер'), 2);
  assert.equal(parseAgentFlagCommand('только без агентов'), null);

  const savedStates = new Map();
  savedStates.set('-1001:42', {
    ts: Date.now(),
    day: new Date(Date.now() + 5 * 3600 * 1000).toISOString().slice(0, 10),
    count: 1,
    botMsgIds: [500],
    msgs: [{ role: 'user', content: 'Аренда Феруза' }, { role: 'assistant', content: 'Показал 2' }],
    lastFilters: { deal: 'rent', landmark: 'Феруза' },
    lastShown: [
      { num: 1, id: 'olx_1', title: 'Кв 1', price: '$600/мес', district: 'Мирзо-Улугбекский', url: 'https://olx.uz/1' },
      { num: 2, id: 'olx_2', title: 'Кв 2', price: '$650/мес', district: 'Мирзо-Улугбекский', url: 'https://olx.uz/2' },
    ],
    extraPool: [
      { num: 3, id: 'olx_3', title: 'Кв 3 (запас)', price: '$630/мес', district: 'Мирзо-Улугбекский', url: 'https://olx.uz/3' },
    ],
  });

  const flaggedCalls = [];
  const res = await handleTgAiChat(
    { chat: { id: -1001, type: 'supergroup' }, from: { id: 42, first_name: 'Tim' }, message_id: 501, text: '2-й это агент' },
    '2-й это агент',
    savedStates.get('-1001:42'),
    {
      loadChat: async (c, u) => savedStates.get(`${c}:${u}`),
      saveChat: async (c, u, st) => savedStates.set(`${c}:${u}`, st),
      sendMessage: async () => ({ ok: true, result: { message_id: 502 } }),
      canFlagAgent: () => true,
      flagAgent: async (id, by) => flaggedCalls.push({ id, by }),
    }
  );
  assert.ok(res.ok);
  assert.deepEqual(flaggedCalls, [{ id: 'olx_2', by: 'Tim' }]);
  assert.ok(res.html.includes('🚫 Пометил вариант #2 как агента'));
  assert.ok(res.html.includes('https://olx.uz/3'));
  const updated = savedStates.get('-1001:42');
  assert.ok(updated.lastShown.some((it) => it.id === 'olx_3' && it.num === 2));
  assert.equal(updated.extraPool.length, 0);
});

test('"подробнее про 1-й" uses lastShown from session without losing context', async () => {
  const savedStates = new Map();
  savedStates.set('-1001:42', {
    ts: Date.now(),
    day: new Date(Date.now() + 5 * 3600 * 1000).toISOString().slice(0, 10),
    count: 1,
    botMsgIds: [600],
    msgs: [{ role: 'user', content: 'Аренда Юнусабад' }, { role: 'assistant', content: 'Показал 2' }],
    lastFilters: { deal: 'rent', district: ['Юнусабадский'] },
    lastShown: [
      {
        num: 1,
        id: 'olx_10',
        title: '77-я серия 2/4/5',
        price: '$550/мес',
        district: 'Юнусабадский',
        address: 'Ц-5',
        raw_text: 'Полностью с мебелью и техникой, стиральная машина, кондиционер, кадастр готов.',
        seller_name: 'Азиз',
        phone: '+998901234567',
        url: 'https://olx.uz/10',
      },
    ],
    extraPool: [],
  });

  let receivedLastShown = null;
  const res = await handleTgAiChat(
    { chat: { id: -1001, type: 'supergroup' }, from: { id: 42 }, message_id: 601, text: 'подробнее про 1-й' },
    'подробнее про 1-й',
    savedStates.get('-1001:42'),
    {
      loadChat: async (c, u) => savedStates.get(`${c}:${u}`),
      saveChat: async (c, u, st) => savedStates.set(`${c}:${u}`, st),
      sendMessage: async () => ({ ok: true, result: { message_id: 602 } }),
      editMessageText: async () => ({ ok: true, result: { message_id: 602 } }),
      runListingChat: async (_msgs, _who, opts) => {
        receivedLastShown = opts.lastShown;
        return { ok: false, error: 'ai_unavailable' };
      },
    }
  );
  assert.ok(res.ok);
  assert.equal(receivedLastShown.length, 1);
  assert.equal(receivedLastShown[0].id, 'olx_10');
  assert.ok(res.html.includes('Полностью с мебелью и техникой'));
  assert.ok(res.html.includes('+998901234567'));
  assert.equal(savedStates.get('-1001:42').lastShown[0].id, 'olx_10');
});

test('formatLocalSearchResponse omits "🛡 Отсеял 0" when filteredAgents is empty, and explicit /ai starts clean context', async () => {
  const html = formatLocalSearchResponse(
    {
      exact: [{ id: '1', title: 'Массив Феруза Экобазар', usd: 500, deal_type: 'rent', district: 'Мирзо-Улугбекский', url: 'https://olx.uz/1' }],
      fallback: [],
      filteredAgents: [],
      hasLandmarkFilter: true,
    },
    { filters: { landmark: 'Феруза', deal: 'rent' }, assumedUsd: false }
  );
  assert.ok(!html.includes('Отсеял'));

  const split = splitExactAndFallback(
    [{ id: 'f1', title: 'Аренда ! 1-2\\2\\4 Массив Феруза Экобазар', district: 'Мирзо-Улугбекский', raw_text: '' }],
    'ЖК Феруза',
    5
  );
  assert.equal(split.exact.length, 1);

  let receivedLastShown = ['stale'];
  const staleState = {
    ts: Date.now() - 3600 * 1000,
    day: new Date(Date.now() + 5 * 3600 * 1000).toISOString().slice(0, 10),
    count: 1,
    botMsgIds: [10],
    msgs: [{ role: 'user', content: 'старый запрос' }],
    lastFilters: { deal: 'sale', district: ['Чиланзарский'] },
    lastShown: [{ num: 1, id: 'old_1', title: 'Старый вариант' }],
    extraPool: [],
  };
  await handleTgAiChat(
    { chat: { id: -1001, type: 'supergroup' }, from: { id: 42 }, message_id: 700, text: '/ai Мирзо-Улугбекский · ЖК Феруза Аренда до 700$' },
    'Мирзо-Улугбекский · ЖК Феруза Аренда до 700$',
    null,
    {
      loadChat: async () => staleState,
      saveChat: async () => {},
      sendMessage: async () => ({ ok: true, result: { message_id: 701 } }),
      editMessageText: async () => ({ ok: true, result: { message_id: 701 } }),
      runListingChat: async (msgs, _who, opts) => {
        receivedLastShown = opts.lastShown;
        assert.equal(msgs.length, 1);
        return { ok: false, error: 'ai_unavailable' };
      },
      searchListingsTwoTier: async () => ({ exact: [], fallback: [], extraPool: [], filteredAgents: [] }),
    }
  );
  assert.deepEqual(receivedLastShown, []);
});

test('ordinal numbers ("подробнее про 1-й", "№2") never trigger assumedUsd and detail reply attaches lastShown links', async () => {
  const f1 = parseLocalSearchFilters('подробнее про 1-й', { deal: 'rent' });
  assert.equal(f1.assumedUsd, false);
  assert.equal(f1.filters.priceMax, null);

  const f2 = parseLocalSearchFilters('№2', { deal: 'rent' });
  assert.equal(f2.assumedUsd, false);
  assert.equal(f2.filters.priceMax, null);

  const res = await handleTgAiChat(
    { chat: { id: -1001, type: 'supergroup' }, from: { id: 42 }, message_id: 801, text: 'подробнее про 1-й' },
    'подробнее про 1-й',
    {
      ts: Date.now(),
      day: new Date(Date.now() + 5 * 3600 * 1000).toISOString().slice(0, 10),
      count: 1,
      botMsgIds: [800],
      msgs: [{ role: 'user', content: 'Аренда Феруза' }],
      lastFilters: { deal: 'rent', landmark: 'Феруза' },
      lastShown: [
        {
          num: 1,
          id: 'olx_1',
          title: '1-2/2/4 Массив Феруза',
          district: 'Мирзо-Улугбекский',
          url: 'https://olx.uz/item1',
          telegram_chat_id: '-1004495565046',
          telegram_message_id: 55,
        },
      ],
      extraPool: [],
    },
    {
      saveChat: async () => {},
      sendMessage: async () => ({ ok: true, result: { message_id: 802 } }),
      editMessageText: async () => ({ ok: true, result: { message_id: 802 } }),
      runListingChat: async () => ({
        ok: true,
        replyRaw: '<b>Вариант #1:</b>\nМассив Феруза, 2 этаж из 4.',
        reply: 'Вариант #1: Массив Феруза, 2 этаж из 4.',
        cards: [],
      }),
    }
  );
  assert.ok(res.ok);
  assert.ok(!res.html.includes('Валюту не указали'));
  assert.ok(res.html.includes('https://olx.uz/item1'));
  assert.ok(res.html.includes('https://t.me/c/4495565046/55'));
  assert.ok(res.html.includes('https://yandex.uz/maps/'));
});

test('Reply to earlier /ai A message after /ai B still continues session and never stays silent', async () => {
  const savedStates = new Map();
  let nextId = 900;
  const deps = {
    loadChat: async (c, u) => savedStates.get(`${c}:${u}`) || null,
    saveChat: async (c, u, st) => savedStates.set(`${c}:${u}`, st),
    sendMessage: async () => ({ ok: true, result: { message_id: nextId++ } }),
    editMessageText: async (_c, id) => ({ ok: true, result: { message_id: id } }),
    runListingChat: async () => ({ ok: false, error: 'ai_unavailable' }),
    searchListingsTwoTier: async () => ({
      exact: [{ id: 'x1', title: 'Кушбеги 2-комн', usd: 500, deal_type: 'rent', district: 'Яккасарайский', url: 'https://olx.uz/x1' }],
      fallback: [],
      extraPool: [],
      filteredAgents: [],
      hasLandmarkFilter: true,
    }),
  };

  // /ai A
  const resA = await handleTgAiChat(
    { chat: { id: -1001, type: 'supergroup' }, from: { id: 42 }, message_id: 1, text: '/ai Кушбеги аренда' },
    'Кушбеги аренда',
    null,
    deps
  );
  assert.ok(resA.botMsgId);

  // /ai B (новая команда /ai)
  const resB = await handleTgAiChat(
    { chat: { id: -1001, type: 'supergroup' }, from: { id: 42 }, message_id: 2, text: '/ai Чиланзар аренда' },
    'Чиланзар аренда',
    null,
    deps
  );
  assert.ok(resB.botMsgId);

  // Reply на сообщение от /ai A -> loadContinuation обязан подхватить сессию
  const cont = await loadContinuation(
    {
      chat: { id: -1001, type: 'supergroup' },
      from: { id: 42 },
      message_id: 3,
      text: 'до 500$',
      reply_to_message: { message_id: resA.botMsgId, from: { is_bot: true }, text: 'Выдача A' },
    },
    deps.loadChat
  );
  assert.ok(cont, 'Reply on earlier /ai A message must not return null');
  assert.ok(cont.botMsgIds.includes(resA.botMsgId));
  assert.ok(cont.botMsgIds.includes(resB.botMsgId));

  const resReply = await handleTgAiChat(
    {
      chat: { id: -1001, type: 'supergroup' },
      from: { id: 42 },
      message_id: 3,
      text: 'до 500$',
      reply_to_message: { message_id: resA.botMsgId, from: { is_bot: true }, text: 'Выдача A' },
    },
    'до 500$',
    cont,
    deps
  );
  assert.ok(resReply.ok);
});

test('Reply with "3-й это агент" on 5-item list resolves #3 via shownByMsgId and reply_to_message entities fallback', async () => {
  assert.equal(parseAgentFlagCommand('3-й это агент'), 3);
  assert.equal(parseAgentFlagCommand('третий агент'), 3);
  assert.equal(parseAgentFlagCommand('№3 риелтор'), 3);
  assert.equal(parseAgentFlagCommand('убери 3'), 3);

  const savedStates = new Map();
  let nextId = 1000;
  const fiveItems = [1, 2, 3, 4, 5].map((n) => ({
    id: `olx_five_${n}`,
    title: `Вариант ${n}`,
    usd: 500 + n * 20,
    deal_type: 'rent',
    district: 'Мирзо-Улугбекский',
    url: `https://olx.uz/five-${n}`,
  }));

  const deps = {
    loadChat: async (c, u) => savedStates.get(`${c}:${u}`) || null,
    saveChat: async (c, u, st) => savedStates.set(`${c}:${u}`, st),
    sendMessage: async () => ({ ok: true, result: { message_id: nextId++ } }),
    editMessageText: async (_c, id) => ({ ok: true, result: { message_id: id } }),
    runListingChat: async () => ({ ok: false, error: 'ai_unavailable' }),
    searchListingsTwoTier: async () => ({
      exact: fiveItems,
      fallback: [],
      extraPool: [{ id: 'olx_reserve_6', title: 'Запас 6', usd: 590, deal_type: 'rent', district: 'Мирзо-Улугбекский', url: 'https://olx.uz/five-6' }],
      filteredAgents: [],
      hasLandmarkFilter: true,
    }),
    canFlagAgent: () => true,
  };

  // 1. Поиск из 5 вариантов
  const listRes = await handleTgAiChat(
    { chat: { id: -1001, type: 'supergroup' }, from: { id: 42 }, message_id: 10, text: '/ai Мирзо-Улугбекский аренда' },
    'Мирзо-Улугбекский аренда',
    null,
    deps
  );
  assert.ok(listRes.botMsgId);

  // 2. Перезапишем lastShown другим поиском с 1 элементом (эмулируем сдвиг сессии), но Reply идёт на listRes.botMsgId
  const curState = savedStates.get('-1001:42');
  curState.lastShown = [{ num: 1, id: 'other_1', title: 'Другой 1' }];

  const flagged = [];
  const flagRes = await handleTgAiChat(
    {
      chat: { id: -1001, type: 'supergroup' },
      from: { id: 42, first_name: 'Tim' },
      message_id: 11,
      text: '3-й это агент',
      reply_to_message: { message_id: listRes.botMsgId, from: { is_bot: true }, text: listRes.html },
    },
    '3-й это агент',
    curState,
    { ...deps, flagAgent: async (id, by) => flagged.push({ id, by }) }
  );
  assert.ok(flagRes.ok);
  assert.deepEqual(flagged, [{ id: 'olx_five_3', by: 'Tim' }]);
  assert.ok(flagRes.html.includes('🚫 Пометил вариант #3 как агента'));

  // 3. Проверка fallback по reply_to_message.entities (когда shownByMsgId пуст)
  const replyText = '1. 2-комн\nOLX\n\n2. 2-комн\nOLX\n\n3. 2-комн\nOLX';
  const offset3 = replyText.indexOf('3. 2-комн') + '3. 2-комн\n'.length;
  const flaggedFallback = [];
  const fallbackRes = await handleTgAiChat(
    {
      chat: { id: -1001, type: 'supergroup' },
      from: { id: 42, first_name: 'Tim' },
      message_id: 12,
      text: '3-й это агент',
      reply_to_message: {
        message_id: 7777,
        from: { is_bot: true },
        text: replyText,
        entities: [{ type: 'text_link', offset: offset3, length: 3, url: 'https://olx.uz/entity-3' }],
      },
    },
    '3-й это агент',
    {
      ts: Date.now(),
      day: curState.day,
      count: 1,
      botMsgIds: [7777],
      msgs: [],
      lastShown: [{ num: 1, id: 'only_1' }],
      extraPool: [],
    },
    {
      ...deps,
      findListingByUrl: async (u) => (u === 'https://olx.uz/entity-3' ? { id: 'olx_ent_3', title: 'Ent 3', url: u } : null),
      flagAgent: async (id, by) => flaggedFallback.push({ id, by }),
    }
  );
  assert.ok(fallbackRes.ok);
  assert.deepEqual(flaggedFallback, [{ id: 'olx_ent_3', by: 'Tim' }]);

  // 4. Ошибка БД при пометке не выбрасывает исключение в верхний catch, а отвечает понятно
  const errMsgs = [];
  const errRes = await handleTgAiChat(
    { chat: { id: -1001, type: 'supergroup' }, from: { id: 42, first_name: 'Tim' }, message_id: 13, text: '3-й это агент' },
    '3-й это агент',
    {
      ts: Date.now(),
      day: curState.day,
      count: 1,
      botMsgIds: [13],
      msgs: [],
      lastShown: [{ num: 3, id: 'olx_err_3', title: 'Err 3' }],
      extraPool: [],
    },
    {
      ...deps,
      sendMessage: async (_c, txt) => { errMsgs.push(txt); return { ok: true, result: { message_id: 99 } }; },
      flagAgent: async () => { throw new Error('DB timeout'); },
    }
  );
  assert.equal(errRes.ok, false);
  assert.equal(errRes.error, 'flag_failed');
  assert.ok(errMsgs.some((t) => t.includes('Не удалось обновить статус объявления в базе')));
});

test('AI search and extraPool strictly exclude flagged_agent/agent/archived/duplicate and strip CSS seller_name', async () => {
  const mixed = [
    { id: 'a1', title: 'Феруза 1', district: 'Мирзо-Улугбекский', label_kind: 'agent', url: 'https://olx.uz/a1' },
    { id: 'a2', title: 'Феруза 2', district: 'Мирзо-Улугбекский', flagged_agent: true, url: 'https://olx.uz/a2' },
    { id: 'a3', title: 'Феруза 3', district: 'Мирзо-Улугбекский', is_archived: true, url: 'https://olx.uz/a3' },
    { id: 'a4', title: 'Феруза 4', district: 'Мирзо-Улугбекский', is_duplicate: true, url: 'https://olx.uz/a4' },
    { id: 'ok1', title: 'Феруза чистая', district: 'Мирзо-Улугбекский', label_kind: 'owner', seller_name: '.css-jeibu2{max-width:120px;}', url: 'https://olx.uz/ok1' },
  ];
  const split = splitExactAndFallback(mixed, 'Феруза', 5);
  assert.deepEqual(split.exact.map((r) => r.id), ['ok1']);
  assert.equal(split.extraPool.length, 0);

  const fakeQuery = {
    select() { return this; },
    neq() { return this; },
    eq() { return this; },
    in() { return this; },
    gte() { return this; },
    lte() { return this; },
    or() { return this; },
    not() { return this; },
    order() { return this; },
    limit: async () => ({ data: mixed, error: null }),
  };
  const res = await searchListings({ deal: 'rent' }, { supabase: { from: () => fakeQuery }, getUsdRate: async () => ({ rate: 12700 }) });
  assert.deepEqual(res.items.map((i) => i.id), ['ok1']);
  assert.equal(res.items[0].seller_name, undefined);
});
