import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';

const { sendListingPost, stripHtmlToPlainText, withTelegramRetry, yandexMapZoom } = await import('./telegram.js');

test('stripHtmlToPlainText strips HTML tags and unescapes entities', () => {
  const html = '<b>Продажа</b> · <a href="https://olx.uz/1?a=1&amp;b=2">OLX</a>\n<blockquote expandable>Текст &lt;test&gt; &amp; всё</blockquote>';
  const plain = stripHtmlToPlainText(html);
  assert.equal(plain, 'Продажа · OLX (https://olx.uz/1?a=1&b=2)\nТекст <test> & всё');
});

test('sendListingPost falls back to plain text when Telegram returns HTML parse error', async () => {
  const calls = [];
  const mockBot = {
    async sendMessage(chatId, text, opts) {
      calls.push({ method: 'sendMessage', text, opts });
      if (opts?.parse_mode === 'HTML') {
        throw new Error("ETELEGRAM: 400 Bad Request: can't parse entities: Can't find end of the entity");
      }
      return { chat: { id: chatId }, message_id: 777 };
    },
  };

  const res = await sendListingPost(
    '-100123456',
    {
      id: 'olx_test_1',
      source: 'olx',
      deal_type: 'sale',
      property_type: 'apartment',
      rooms: 2,
      area: 55,
      price_value: 75000,
      price_currency: 'USD',
      title: '2-комн квартира',
      raw_text: 'Уютная квартира.',
      url: 'https://olx.uz/d/1.html',
    },
    {},
    [[{ text: 'Btn', callback_data: 'ct:olx_test_1' }]],
    mockBot
  );

  assert.equal(res.message.message_id, 777);
  const firstPostCall = calls.find((c) => c.opts?.parse_mode === 'HTML');
  const fallbackCall = calls.find((c) => !c.opts?.parse_mode && !c.opts?.reply_markup);
  assert.ok(firstPostCall);
  assert.ok(fallbackCall);
  assert.ok(!fallbackCall.text.includes('<b>'));
});

test('withTelegramRetry retries on 429 Too Many Requests with retry_after', async () => {
  let attempts = 0;
  const waits = [];
  const res = await withTelegramRetry(
    async () => {
      attempts++;
      if (attempts < 2) {
        const err = new Error('ETELEGRAM: 429 Too Many Requests: retry after 2');
        err.response = { statusCode: 429, body: { parameters: { retry_after: 2 } } };
        throw err;
      }
      return 'ok';
    },
    3,
    async (ms) => {
      waits.push(ms);
    }
  );
  assert.equal(res, 'ok');
  assert.equal(attempts, 2);
  assert.deepEqual(waits, [3000]);
});

test('yandexMapZoom selects zoom by coordinate precision', () => {
  assert.equal(yandexMapZoom('exact'), 16);
  assert.equal(yandexMapZoom('landmark'), 15);
  assert.equal(yandexMapZoom('yandex'), 15);
  assert.equal(yandexMapZoom('district'), 12);
  assert.equal(yandexMapZoom(null), 12);
});
