import { parseFloors } from './postFormat.js';

const EXCHANGE_RATE = Number(process.env.EXCHANGE_RATE_USD_UZS) || 12700;

/**
 * Проверяет инварианты отрендеренного Telegram-поста (HTML, лимит, артефакты, R/F/T, цены).
 * @param {string} caption
 * @param {object} [listing]
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateRenderedCaption(caption, listing = {}) {
  const errors = [];
  const text = String(caption || '');

  if (!text.trim()) {
    errors.push('empty_caption');
    return { ok: false, errors };
  }

  if (text.length > 1024) {
    errors.push(`caption_too_long:${text.length}`);
  }

  if (/\b(?:undefined|null|NaN)\b/.test(text)) errors.push('artifact_undefined_null_nan');
  if (/\/-комн/.test(text)) errors.push('artifact_slash_rooms');
  if (/·\s*·/.test(text)) errors.push('artifact_double_dot');
  if (/\(\s*\)/.test(text)) errors.push('artifact_empty_parens');
  if (/<[^>]*$/.test(text)) errors.push('unclosed_angle_bracket');

  const count = (re) => (text.match(re) || []).length;
  if (count(/<b>/g) !== count(/<\/b>/g)) errors.push('unbalanced_b_tag');
  if (count(/<i>/g) !== count(/<\/i>/g)) errors.push('unbalanced_i_tag');
  if (count(/<blockquote\b[^>]*>/g) !== count(/<\/blockquote>/g)) errors.push('unbalanced_blockquote_tag');
  if (count(/<a\s+href=/g) !== count(/<\/a>/g)) errors.push('unbalanced_a_tag');

  if (/(?:владелец|собственник)\s*\(собственник\)|продавец\s+продавец/i.test(text)) {
    errors.push('seller_tautology');
  }

  const isApartment = !listing.property_type || listing.property_type === 'apartment';
  if (isApartment) {
    const roomsMatch = text.match(/(\d+)-комн/);
    if (roomsMatch) {
      const renderedRooms = Number(roomsMatch[1]);
      if (renderedRooms < 1 || renderedRooms > 7) {
        errors.push(`apartment_rooms_out_of_range:${renderedRooms}`);
      }
      const rft = parseFloors(listing.title, listing.raw_text);
      if (rft.rooms && rft.floorsTotal && rft.rooms !== rft.floorsTotal && renderedRooms === rft.floorsTotal) {
        errors.push(`apartment_rooms_confused_with_floors_total:${renderedRooms}`);
      }
    }
  }

  const floorMatch = text.match(/(\d+)\/(\d+)\s*эт\./);
  if (floorMatch) {
    const f = Number(floorMatch[1]);
    const tot = Number(floorMatch[2]);
    if (f > tot) errors.push(`floor_exceeds_total:${f}/${tot}`);
  }

  if (listing.deal_type === 'sale' && listing.price_value && listing.price_currency) {
    const isPerUnit = /\/\s*(?:м²|м2|кв\.?\s*м|сотка|сот)/i.test(String(listing.price || ''));
    if (!isPerUnit) {
      const cur = String(listing.price_currency).toUpperCase();
      const usd = cur === 'UZS' ? Number(listing.price_value) / EXCHANGE_RATE : Number(listing.price_value);
      if (Number.isFinite(usd) && usd < 5000) {
        errors.push(`anomalous_low_sale_price:$${Math.round(usd)}`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}
