import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';

const { formatAnswer } = await import('./_tgAiChat.js');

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
