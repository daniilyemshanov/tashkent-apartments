import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyOlxUncheckedWithFreeAi, resetFreeAiStateForTest } from './freeAiClassify.js';

test('freeAiClassify caches 404 models and skips them on subsequent calls', async () => {
  resetFreeAiStateForTest();
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  const prevGroqKey = process.env.GROQ_API_KEY;
  const prevMistralKey = process.env.MISTRAL_API_KEY;
  const prevGeminiModel = process.env.GEMINI_MODEL;
  const origFetch = globalThis.fetch;

  const calledUrls = [];
  try {
    process.env.GEMINI_API_KEY = 'test-gemini';
    process.env.GEMINI_MODEL = 'dead-model-404';
    delete process.env.GROQ_API_KEY;
    delete process.env.MISTRAL_API_KEY;

    globalThis.fetch = async (url) => {
      calledUrls.push(String(url));
      if (String(url).includes('dead-model-404')) {
        return {
          ok: false,
          status: 404,
          text: async () => '{"error":{"message":"model_not_found"}}',
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: '{"seller_type":"owner"}' }] } }],
        }),
      };
    };

    const first = await classifyOlxUncheckedWithFreeAi('Продаю свою квартиру', 'Азиз', { forceAi: true });
    assert.equal(first.seller_type, 'owner');
    assert.equal(calledUrls.filter((u) => u.includes('dead-model-404')).length, 1);

    const second = await classifyOlxUncheckedWithFreeAi('Продаю свою квартиру 2', 'Азиз', { forceAi: true });
    assert.equal(second.seller_type, 'owner');
    // dead-model-404 больше не должен вызываться во втором запросе
    assert.equal(calledUrls.filter((u) => u.includes('dead-model-404')).length, 1);
  } finally {
    globalThis.fetch = origFetch;
    if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGeminiKey;
    if (prevGroqKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevGroqKey;
    if (prevMistralKey === undefined) delete process.env.MISTRAL_API_KEY;
    else process.env.MISTRAL_API_KEY = prevMistralKey;
    if (prevGeminiModel === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = prevGeminiModel;
    resetFreeAiStateForTest();
  }
});
