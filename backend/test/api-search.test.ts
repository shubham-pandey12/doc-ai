/**
 * The same end-to-end suite on the search path: whole-scope reading off, so retrieval, the
 * reranker, the pre-LLM refusal gate and enrichment-question search are exercised too.
 * (node --test runs each file in its own process, so this setting stays here.)
 */
process.env.WHOLE_CONTEXT_MAX_CHARS = '0';
await import('./api.test.js');
