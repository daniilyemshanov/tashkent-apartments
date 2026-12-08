import test from 'node:test';
import assert from 'node:assert/strict';
import * as cheerio from 'cheerio';
import { extractRealtingDescription, sanitizeRealtingDescription } from './scrapers/realting.js';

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
