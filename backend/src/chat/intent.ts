/**
 * Question intent, decided before any search or LLM call. It is deliberately rule-based: it runs in
 * microseconds, never costs an API call, and is predictable (each rule is tested). It only decides
 * HOW a question is handled, never WHAT the answer is, so a wrong guess degrades gracefully:
 * anything not clearly recognised is a normal lookup.
 *
 *   chat      greetings / thanks          → short reply, no search, no LLM
 *   meta      about the user's library    → answered from the database, no LLM
 *   wholedoc  summary / overview          → the chosen document's passages in reading order
 *   compare   two or more things          → one search per part, more passages
 *   aggregate how many / list all / total   → wider search plus every chunk of the matching sections
 *   lookup    everything else             → hybrid search + rerank
 */

export type IntentKind = 'chat' | 'meta' | 'wholedoc' | 'compare' | 'aggregate' | 'lookup';

export interface Intent {
  kind: IntentKind;
  /** Extra search queries (one per compared item). */
  parts?: string[];
  /** Documents named in the question ("summarise the contract.pdf"), by filename. */
  namedDocuments?: string[];
  /** Complete titles or a version shorthand resolved to one uploaded file. */
  explicitDocuments?: string[];
  /** A version shorthand that needs a file name or a narrower selection. */
  unresolvedVersion?: string;
}

const CHAT =
  /^(?:hi|hii+|hello|hey|yo|hiya|good (?:morning|afternoon|evening)|thanks?(?: you)?(?: so much| a lot)?|thx|ty|cheers|ok(?:ay)?|cool|great|nice|perfect|got it|bye|goodbye|see you)(?:\s+(?:there|again|bot|claude))?[\s!.?,:)]*$/i;

const CHECK_IN = /^(?:(?:hi|hello|hey)[,! ]+)?(?:how are you(?: doing)?|how(?:'s| is) it going|what(?:'s| is) up)[\s.!?]*$/i;

export function isSmallTalk(question: string): boolean {
  return CHAT.test(question) || CHECK_IN.test(question);
}

const LIBRARY_WORD = /\b(?:documents?|docs?|files?|uploads?|pdfs?|library)\b/i;
/** Words that can appear in a library question without asking about content. */
const META_FILLER = new Set(
  (
    'what which list show me my all the do does did i have are is there uploaded upload documents document docs doc ' +
    'files file uploads pdfs pdf library how many of in can you see available currently current now so far a any ' +
    'tell give names name count number please have been ive i\'ve we our'
  ).split(' '),
);

/**
 * Asks for the gist of a document: the summary is the thing requested ("summarise the contract",
 * "give me an overview", "key points of X"), not a word inside another question ("what is the
 * deadline for the executive summary?", "which section has the overview table?").
 */
const GIST = '(?:summary|summari[sz]ation|overview|tl;?dr|gist|outline|key (?:points|takeaways)|main (?:points|ideas|topics))';
const WHOLE_DOC = new RegExp(
  [
    // "summarise X", "please summarize", "can you summarise this"
    String.raw`\bsummari[sz]e\b`,
    // starts with the request: "summary of X", "give me a quick overview", "TL;DR?", "key points please"
    String.raw`^(?:so\s+)?(?:(?:can|could|would) you |please )?(?:give me |write |provide |show me |i (?:want|need) )?(?:an? |the )?(?:short |brief |quick |high[- ]level |one[- ]paragraph )?${GIST}\b`,
    // "what is the overview of X", "what are the key points in the policy" (a request form, not
    // "who signs the summary of findings?" or "what does the summary of changes table say")
    String.raw`^(?:so\s+)?(?:what(?:'s| is| are| were)|give(?: me)?|show(?: me)?|tell me|provide|share)\s+(?:me\s+)?(?:an? |the )?(?:short |brief |quick |high[- ]level )?${GIST} (?:of|for|in|from)\b(?!.*\b(?:table|section|page|chapter|heading)s?\b)`,
  ].join('|'),
  'i',
);
/**
 * "What is X about?" / "What does X cover?" only when nothing follows: "What does the policy say
 * about personal devices?" is a specific question, not a request for a summary.
 */
const WHOLE_DOC_ABOUT = [
  /^(?:so\s+)?what(?:'s| is| are) (?:this|that|the|my|these)\b[\w .'-]{0,50}? about\s*[?.!]*$/i,
  /^(?:so\s+)?what (?:does|do) (?:this|that|the|my|these)\b[\w .'-]{0,50}? (?:say|cover|contain|include)\s*[?.!]*$/i,
];
/** "Tell me about the contract" asks for a summary only when the thing named is a document. */
const TELL_ME_ABOUT = /^(?:can you |please )?tell me (?:about|what'?s in) (?:this|that|the|my|these) ([\w .'-]{1,40}?)\s*[?.!]*$/i;
const DOC_NOUN =
  /\b(?:document|doc|file|pdf|report|contract|agreement|policy|resume|cv|runbook|notes|paper|article|book|manual|guide|handbook|presentation|deck|spec|proposal|invoice|statement|letter|memo|minutes|transcript|plan)s?\b/i;

/** Questions whose answer is spread over many passages: counts, totals, complete lists. */
const AGGREGATE =
  /\b(?:how many|number of|in total|altogether|sum of|total (?:number|amount|count|of all)|(?:list|give me|show me) (?:all|every|each)|all (?:the |of the )?\w+ (?:listed|mentioned|named))\b/i;

const COMPARE = /\b(?:compare|comparison|comparing|(?:difference(?:s)?|chang(?:e|es|ed)) between|differ(?:s|ence)?|versus|vs\.?|contrast)\b/i;

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
}

const GENERIC_NAME_WORDS = new Set(['sample', 'final', 'copy', 'draft', 'document', 'file', 'version', 'new', 'old']);

const normaliseName = (text: string) => words(text).join(' ');
const filenameStem = (filename: string) => filename.replace(/\.[a-z0-9]+$/i, '');
const VERSIONED_TITLE = /^(.*?) (?:v(?:ersion)?|rev(?:ision)?)\s*(\d+)$/;
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function documentTitlePhrases(filename: string): string[] {
  const title = normaliseName(filenameStem(filename));
  const names = title.length > 2 ? [title] : [];
  const versioned = VERSIONED_TITLE.exec(title);
  if (!versioned) return names;
  const [, base, revision] = versioned;
  for (const alias of [`v${revision}`, `v ${revision}`, `version ${revision}`, `revision ${revision}`, `rev ${revision}`]) {
    names.push(`${base} ${alias}`, `${alias} ${base}`, `${alias} of the ${base}`, `${alias} of ${base}`);
  }
  return names;
}

/** Match a complete document title, allowing punctuation around it in the question. */
export function mentionsDocumentTitle(question: string, filename: string): boolean {
  const query = ` ${normaliseName(question)} `;
  return documentTitlePhrases(filename).some((name) => query.includes(` ${name} `));
}

function explicitMentions(query: string, filenames: string[]) {
  const hits: { file: string; start: number; end: number }[] = [];
  for (const file of filenames) {
    for (const name of new Set([normaliseName(file), ...documentTitlePhrases(file)])) {
      if (!name) continue;
      const phrase = ` ${name} `;
      for (let start = query.indexOf(phrase); start >= 0; start = query.indexOf(phrase, start + 1)) {
        hits.push({ file, start, end: start + phrase.length });
      }
    }
  }
  // A complete filename wins over a different file with the same title. A longer
  // title also wins over a short title embedded in it, unless named separately.
  return hits.filter((hit) => !hits.some((other) =>
    other.file !== hit.file && other.start <= hit.start && other.end >= hit.end &&
    (other.start < hit.start || other.end > hit.end),
  ));
}

const IDENTIFIER = /(?<![\p{L}\p{N}])\p{L}[\p{L}\p{N}]*(?:[-\u2010-\u2015]\p{L}[\p{L}\p{N}]*)*[-\u2010-\u2015]\d+[\p{L}\p{N}]*(?![\p{L}\p{N}])/gu;

export function identifiersIn(text: string): string[] {
  return [...new Set((text.match(IDENTIFIER) ?? []).map((id) => id.toLowerCase().replace(/[\u2010-\u2015]/g, '-')))];
}

/**
 * A distinctive title word can boost one file. A shared word does not choose a revision.
 */
function distinctiveDocuments(question: string, filenames: string[]): string[] {
  const stems = filenames.map(filenameStem);
  const qWords = new Set(words(question));
  const nameWords = stems.map((st) => words(st.replace(/[_-]+/g, ' ')).filter((w) => w.length > 3 && !GENERIC_NAME_WORDS.has(w)));
  const owners = new Map<string, number>();
  for (const ws of nameWords) for (const w of new Set(ws)) owners.set(w, (owners.get(w) ?? 0) + 1);
  return filenames.filter((_, i) => nameWords[i]!.some((w) => owners.get(w) === 1 && qWords.has(w)));
}

function documentReferences(question: string, filenames: string[], selectedFiles?: string[]): Pick<Intent,
  'namedDocuments' | 'explicitDocuments' | 'unresolvedVersion'
> {
  const versions = filenames.flatMap((file) => {
    const match = VERSIONED_TITLE.exec(normaliseName(filenameStem(file)));
    return match ? [{ file, family: match[1]!, number: match[2]! }] : [];
  });
  const query = ` ${normaliseName(question)} `;
  const mentions = explicitMentions(query, filenames);
  for (const family of new Set(versions.map((version) => version.family))) {
    const base = escapeRegex(family);
    const label = '((?:v(?:ersion)?|rev(?:ision)?)\\s*(\\d+))';
    const refs = [
      ...query.matchAll(new RegExp(` ${base} ${label}(?= )`, 'g')),
      ...query.matchAll(new RegExp(` ${label} (?:of (?:the )?)?${base}(?= )`, 'g')),
    ];
    for (const ref of refs) {
      const start = ref.index!;
      const coveredByLongerName = mentions.some((hit) => hit.start <= start && hit.end >= start + ref[0].length &&
        (hit.start < start || hit.end > start + ref[0].length));
      if (!coveredByLongerName && !versions.some((item) => item.family === family && item.number === ref[2])) {
        return { unresolvedVersion: ref[1] };
      }
    }
  }

  const explicit = [...new Set(mentions.map(({ file }) => file))];
  const comparing = COMPARE.test(question);
  if (explicit.length > 0 && !comparing) return { namedDocuments: explicit, explicitDocuments: explicit };

  const revisionAliases = [
    ...question.matchAll(/\b(?:under|according to|from|in|per|summari[sz]e)\s+(?:the\s+)?((?:v(?:ersion)?|rev(?:ision)?)\s*\d+)\b/gi),
    ...question.matchAll(/^\s*((?:v(?:ersion)?|rev(?:ision)?)\s*\d+)(?=\s*[:?]|\s*$)/gi),
  ];
  if (comparing) {
    // Only resolve shorthand outside complete titles. "Policy V1 and V2"
    // inherits the named policy family, even if other V2 files exist.
    const remaining = Array.from({ length: query.length }, (_, i) =>
      mentions.some(({ start, end }) => i >= start && i < end) ? ' ' : query[i],
    ).join('');
    revisionAliases.splice(0, revisionAliases.length, ...remaining.matchAll(/\b(v\d+|(?:version|revision|rev)\s+\d+)\b/gi));
  }
  if (explicit.length > 0 || (revisionAliases.length > 0 && versions.length > 0)) {
    const matched = new Set(explicit);
    const families = new Set(versions.filter(({ file }) => matched.has(file)).map(({ family }) => family));
    for (const [, label] of revisionAliases) {
      const number = label!.match(/\d+$/)![0];
      const matches = versions.filter((version) =>
        version.number === number && (families.size !== 1 || families.has(version.family)) &&
        (!selectedFiles || selectedFiles.includes(version.file)),
      );
      if (matches.length !== 1) return { unresolvedVersion: label };
      matched.add(matches[0]!.file);
    }
    const documents = [...matched];
    return { namedDocuments: documents, explicitDocuments: documents };
  }
  return { namedDocuments: distinctiveDocuments(question, filenames) };
}

function compareParts(question: string): string[] {
  const body = question
    .replace(COMPARE, ' ')
    .replace(/\b(?:the|between|of|for|and the)\b/gi, ' ')
    .replace(/[?.!]/g, ' ')
    .replace(/^\s*(?:what(?:'s| is| are)?|how (?:much|many|do|does)|which|is|are)\b/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const parts = body
    .split(/\s*(?:,|\band\b|\bvs\.?|\bversus\b|\bor\b|\bwith\b|\bto\b)\s*/i)
    .map((p) => p.trim())
    .filter((p) => p.length > 1);
  if (parts.length < 2) return [];
  // "Compare the AWS and GitHub budgets": words after the last item apply to every item.
  const tail = parts[parts.length - 1]!.split(/\s+/).slice(1).join(' ');
  return parts.map((p, i) => (i < parts.length - 1 && tail ? `${p} ${tail}` : p)).slice(0, 4);
}

export function classifyIntent(question: string, filenames: string[] = [], selectedFiles?: string[]): Intent {
  const q = question.trim();
  if (isSmallTalk(q)) return { kind: 'chat' };

  const w = words(q);
  if (LIBRARY_WORD.test(q) && w.every((x) => META_FILLER.has(x))) return { kind: 'meta' };

  const references = documentReferences(q, filenames, selectedFiles);
  const tell = TELL_ME_ABOUT.exec(q);
  if (
    WHOLE_DOC.test(q) ||
    WHOLE_DOC_ABOUT.some((r) => r.test(q)) ||
    (tell && (DOC_NOUN.test(tell[1]!) || references.namedDocuments?.length))
  ) return { kind: 'wholedoc', ...references };

  if (COMPARE.test(q)) {
    const parts = compareParts(q);
    if (parts.length >= 2) return { kind: 'compare', parts, ...references };
  }
  if (AGGREGATE.test(q)) return { kind: 'aggregate', ...references };
  return { kind: 'lookup', ...references };
}

export function chatReply(question: string): string {
  if (CHECK_IN.test(question)) return 'I’m here and ready to help. What would you like to look up in your documents?';
  if (/^(?:thanks?|thx|ty|cheers)\b/i.test(question)) return 'You’re welcome!';
  return 'Hi! Ask me about your documents or follow up on something we’ve already discussed.';
}
