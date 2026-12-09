import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';

const { sanitizePostgrestSearch } = await import('./listings.js');

test('sanitizePostgrestSearch strips commas/parentheses and escapes LIKE wildcards', () => {
  assert.equal(sanitizePostgrestSearch('2-комн, ремонт (срочно)'), '2-комн ремонт срочно');
  assert.equal(sanitizePostgrestSearch('100%_test,id.eq.1'), '100\\%\\_test id.eq.1');
});
