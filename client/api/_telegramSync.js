import { editMessageReplyMarkup, editMessageText } from './_telegramApi.js';
import { buildListingButtons, buildListingText } from './_listingMessage.js';

/**
 * Синхронизирует обновлённый статус CRM (связался / взял в работу / заметка)
 * в сообщение Telegram. Ошибки сети логируются, но не роняют веб-API.
 */
export async function syncListingToTelegram(listing) {
  if (!listing?.telegram_chat_id || !listing?.telegram_message_id) return false;
  const chatId = Number(listing.telegram_chat_id) || listing.telegram_chat_id;
  const messageId = Number(listing.telegram_message_id);
  if (!Number.isFinite(messageId)) return false;

  try {
    if (Array.isArray(listing.telegram_extra_message_ids) && listing.telegram_extra_message_ids.length) {
      await editMessageReplyMarkup(chatId, messageId, {
        inline_keyboard: buildListingButtons(listing, { statusInLabels: true }),
      });
      return true;
    }
    await editMessageText(chatId, messageId, buildListingText(listing), {
      parse_mode: undefined,
      reply_markup: { inline_keyboard: buildListingButtons(listing) },
    });
    return true;
  } catch (err) {
    console.warn(`[telegramSync] не удалось обновить сообщение ${messageId} в ${chatId}:`, err?.message || err);
    return false;
  }
}
