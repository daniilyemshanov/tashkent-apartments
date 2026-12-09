import test from 'node:test';
import assert from 'node:assert/strict';
import { findAgentTextSignal, extractUniquePhones } from './agentSignals.js';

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
