import test from 'node:test';
import assert from 'node:assert/strict';
import * as cheerio from 'cheerio';
import { enhancePhotoBuffer } from './imageClean.js';
import { upgradePhotoUrl, isJunkPhotoUrl, collectPhotos, extractImageUrlsFromHtml } from './postFormat.js';

const sharp = await import('sharp').then((m) => m.default).catch(() => null);

test('upgradePhotoUrl expands thumbnail dimensions and isJunkPhotoUrl filters placeholders', () => {
  assert.equal(
    upgradePhotoUrl('https://ireland.apollo.olxcdn.com/v1/files/abc/image;s=300x200'),
    'https://ireland.apollo.olxcdn.com/v1/files/abc/image;s=1600x1200'
  );
  assert.equal(
    upgradePhotoUrl('//cdn.uybor.uz/photo.jpg?w=320'),
    'https://cdn.uybor.uz/photo.jpg?w=1600'
  );
  assert.equal(
    upgradePhotoUrl('https://realting.uz/resize/400x300/img/123.jpg'),
    'https://realting.uz/resize/1600x1200/img/123.jpg'
  );

  assert.equal(isJunkPhotoUrl('https://example.com/no-photo.png'), true);
  assert.equal(isJunkPhotoUrl('https://example.com/static/logo.svg'), true);
  assert.equal(isJunkPhotoUrl('https://example.com/avatar/user1.jpg'), true);
  assert.equal(isJunkPhotoUrl('https://ireland.apollo.olxcdn.com/v1/files/abc/image;s=1600x1200'), false);
});

test('collectPhotos and extractImageUrlsFromHtml deduplicate upgraded URLs and drop junk', () => {
  const photos = collectPhotos({
    image_url: 'https://ireland.apollo.olxcdn.com/v1/files/abc/image;s=300x200',
    image_urls: [
      'https://ireland.apollo.olxcdn.com/v1/files/abc/image;s=1600x1200',
      'https://olx.uz/static/placeholder.png',
      'https://ireland.apollo.olxcdn.com/v1/files/def/image;s=644x461',
    ],
  });
  assert.deepEqual(photos, [
    'https://ireland.apollo.olxcdn.com/v1/files/abc/image;s=1600x1200',
    'https://ireland.apollo.olxcdn.com/v1/files/def/image;s=1600x1200',
  ]);

  const $ = cheerio.load(`
    <html>
      <head><meta property="og:image" content="https://realting.uz/resize/400x300/img/1.jpg"></head>
      <body>
        <img src="https://realting.uz/resize/1600x1200/img/1.jpg" />
        <img src="https://realting.uz/images/logo.png" />
        <img data-src="https://realting.uz/img/2.jpg" />
      </body>
    </html>
  `);
  assert.deepEqual(extractImageUrlsFromHtml($, { extraSelectors: ['img'] }), [
    'https://realting.uz/resize/1600x1200/img/1.jpg',
    'https://realting.uz/img/2.jpg',
  ]);
});

test('enhancePhotoBuffer falls back safely on corrupt buffer and processes valid JPEG when sharp is available', async () => {
  // Fallback на битый буфер — не падает и возвращает исходный буфер
  const broken = Buffer.from('not-an-image');
  const fallback = await enhancePhotoBuffer(broken, { isOlx: false });
  assert.equal(fallback, broken);

  if (!sharp) return;

  const rawJpg = await sharp({
    create: { width: 800, height: 600, channels: 3, background: { r: 110, g: 120, b: 130 } },
  })
    .jpeg({ quality: 80 })
    .toBuffer();

  const enhanced = await enhancePhotoBuffer(rawJpg, { isOlx: true });
  assert.ok(Buffer.isBuffer(enhanced));
  const meta = await sharp(enhanced).metadata();
  assert.equal(meta.format, 'jpeg');
  assert.ok(meta.width >= 800 && meta.width <= 1800);
});
