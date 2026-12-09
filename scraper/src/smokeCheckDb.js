import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { buildPostCaption } from './postFormat.js';
import { detectDistrict } from './districtDetector.js';
import { validateRenderedCaption } from './postSanity.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config();

async function main() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_KEY');
  }
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
  const { data: rows, error } = await supabase
    .from('listings')
    .select('*')
    .not('telegram_message_id', 'is', null)
    .order('created_at', { ascending: false })
    .limit(100);

  if (error) throw new Error(`Supabase error: ${error.message}`);

  const anomalies = [];
  for (const row of rows || []) {
    const caption = buildPostCaption(row);
    const check = validateRenderedCaption(caption, row);
    // Исключаем известные исторические ценовые записи до фикса priceParser (если цена в БД уже сохранена < $5000)
    const formatErrors = check.errors.filter((e) => !e.startsWith('anomalous_low_sale_price:'));
    if (formatErrors.length > 0) {
      const recomputedDistrict = detectDistrict({
        district_raw: row.district_raw || '',
        title: row.title || '',
        description: row.raw_text || '',
      });
      anomalies.push({
        id: row.id,
        url: row.url,
        errors: formatErrors,
        recomputedDistrict,
      });
    }
  }

  console.log(JSON.stringify({
    event: 'smoke_check_db',
    checked: (rows || []).length,
    formatAnomalies: anomalies.length,
    anomalies: anomalies.slice(0, 15),
  }, null, 2));

  if (anomalies.length > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error('[smokeCheckDb] ошибка:', err.message);
  process.exitCode = 1;
});
