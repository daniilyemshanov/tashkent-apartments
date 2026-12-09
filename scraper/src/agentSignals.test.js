import test from 'node:test';
import assert from 'node:assert/strict';
import { findAgentTextSignal, extractUniquePhones } from './agentSignals.js';
import { sanitizeSellerName } from './scrapers/olx.js';

test('findAgentTextSignal avoids false positives on owners ("без посредников", "ремонт под ключ", 2 phones)', () => {
  assert.equal(findAgentTextSignal('Сдаю свою 1-комнатную квартиру в новостройке, без посредников.'), null);
  assert.equal(findAgentTextSignal('Не посредник квартира СВОЯ!'), null);
  assert.equal(findAgentTextSignal('Свежий ремонт под ключ, подключены электричество и газ.'), null);
  assert.equal(findAgentTextSignal('Своя квартира, звоните: +998 90 111 22 33 или +998 91 444 55 66'), null);
  assert.equal(extractUniquePhones('Тел: 90 111 22 33, доп: 91 444 55 66, повтор: +998901112233').size, 2);
});

test('findAgentTextSignal catches explicit mediator phrasing and 3+ unique phones', () => {
  assert.ok(findAgentTextSignal('Услуги посредника 50%, звоните.'));
  assert.ok(findAgentTextSignal('Комиссия посредника договорная.'));
  assert.ok(findAgentTextSignal('Тел: 90 111 22 33, 91 444 55 66, 93 777 88 99'));
});

test('sanitizeSellerName strips CSS style junk and preserves real seller names', () => {
  assert.equal(sanitizeSellerName('.css-jeibu2{max-width:120px;max-height:120px;}'), null);
  assert.equal(sanitizeSellerName('@media (max-width: 768px) { .foo { color: red; } }'), null);
  assert.equal(sanitizeSellerName('  Tim Kim  '), 'Tim Kim');
  assert.equal(sanitizeSellerName(''), null);
});
