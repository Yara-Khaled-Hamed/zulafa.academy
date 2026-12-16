import { FIELD_LIMITS, type QuizQuestion } from '../types/academy';

export interface ParsedWordQuizResult {
  questions: QuizQuestion[];
  warnings: string[];
  skippedCount: number;
  totalFound: number;
  autoDetectedAnswersCount: number;
}

interface RawLine {
  text: string;
  isEmphasized: boolean;
  emphMask?: boolean[];
  listDepth: number;
  isOrderedList: boolean;
}

const ARABIC_INDIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

function normalizeDigits(input: string): string {
  return input.replace(/[٠-٩]/g, (ch) => String(ARABIC_INDIC_DIGITS.indexOf(ch)));
}

function cleanWhitespace(input: string): string {
  return input
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeTextWithMask(raw: string, rawMask: boolean[]): { text: string; mask: boolean[] } {
  const chars: string[] = [];
  const mask: boolean[] = [];
  let pendingSpace = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '\u200B' || ch === '\u200C' || ch === '\u200D' || ch === '\uFEFF') {
      continue;
    }
    if (ch === '\u00a0' || /\s/.test(ch)) {
      if (chars.length > 0) {
        pendingSpace = true;
      }
      continue;
    }
    if (pendingSpace) {
      chars.push(' ');
      mask.push(false);
      pendingSpace = false;
    }
    chars.push(ch);
    mask.push(Boolean(rawMask[i]));
  }

  return { text: chars.join(''), mask };
}

function isMaskEmphasized(text: string, mask?: boolean[]): boolean {
  if (!mask || mask.length === 0) return false;
  const cleanAll = cleanWhitespace(text);
  const { body } = stripOptionPrefix(cleanAll);
  if (body.length < 1) return false;

  const bodyStart = text.indexOf(body);
  const start = bodyStart >= 0 ? bodyStart : 0;
  const end = Math.min(mask.length, start + body.length);

  let nonSpaceChars = 0;
  let emphasizedChars = 0;
  for (let i = start; i < end; i += 1) {
    if (text[i] && !/\s/.test(text[i])) {
      nonSpaceChars += 1;
      if (mask[i]) {
        emphasizedChars += 1;
      }
    }
  }
  if (nonSpaceChars === 0) return false;
  return emphasizedChars >= Math.max(1, Math.floor(nonSpaceChars * 0.75));
}

const QUESTION_PREFIX_RE =
  /^(?:(?:س|سؤال|السؤال|q|question)\s*\d*\s*[).:\-–—]+\s*|\d+\s*[).:\-–—]+\s+)/i;

const OPTION_PREFIX_RE =
  /^(?:\(\s*(?:[أاإآابجدهـهو]|[a-f]|[1-6])\s*\)\s*|(?:\*+\s*)?(?:[أاإآابجدهـهو]|[a-f])\s*[).:\-–—/\\]+\s*|[•●○◯◦▪▫□■☐☑\-–—]+\s+|\(\s*\)\s+|\[\s*\]\s+)/i;

const NUMBERED_OPTION_PREFIX_RE = /^\d+\s*[).\-–—/]+\s*/;

const ANSWER_LINE_RE =
  /^(?:الإجابة(?:\s+(?:الصحيحة|النموذجية))?|الاجابة(?:\s+(?:الصحيحة|النموذجية))?|الجواب(?:\s+(?:الصحيح|النموذجي))?|الإجابه(?:\s+(?:الصحيحه|النموذجيه))?|الاجابه(?:\s+(?:الصحيحه|النموذجيه))?|الحل(?:\s+الصحيح)?|correct(?:\s+answer)?|answer|ans)\s*[:\-–—]?\s*(.+)$/i;

const ANSWER_KEY_HEADER_RE =
  /^(?:الإجابات(?:\s+(?:الصحيحة|النموذجية))?|الاجابات(?:\s+(?:الصحيحة|النموذجية))?|نموذج\s+(?:الإجابة|الاجابة|الحل)|مفتاح\s+(?:الإجابة|الاجابة|الحل)|الحلول(?:\s+النموذجية)?|answer\s*key|answers)\s*[:\-–—]*$/i;

const CORRECT_MARKER_RE =
  /(?:^\s*[*✓✔☑]+\s*|\s*[*✓✔☑]+\s*$|\(\s*(?:صح|صحيح|الصحيح|الإجابة الصحيحة|الاجابة الصحيحة|إجابة صحيحة|اجابة صحيحة|correct)\s*\)|\[\s*(?:صح|صحيح|✓|✔|correct)\s*\])/gi;

const TRUE_FALSE_SECTION_RE =
  /(?:صح\s*(?:أو|و|أم|\/|\\|\|)\s*خط[أا]|الصواب\s*والخط[أا]|علامة\s*\(?\s*[✓✔صح]+\s*\)?\s*(?:أو|و)\s*\(?\s*[✗✘خطأ]+\s*\)?|ضع\s+علامة|true\s*(?:or|\/)\s*false|t\s*\/\s*f)/i;

const MCQ_SECTION_RE =
  /(?:اختر\s+الإجابة|اختيار\s+من\s+متعدد|الاختيار\s+من\s+متعدد|أسئلة\s+الاختيار|multiple\s*choice)/i;

const SECTION_HEADER_RE =
  /^(?:أولا|أولاً|ثانيا|ثانياً|ثالثا|ثالثاً|رابعا|رابعاً|خامسا|خامساً|القسم\s+(?:الأول|الثاني|الثالث|الرابع|الخامس)|الجزء\s+(?:الأول|الثاني|الثالث)|السؤال\s+(?:الأول|الثاني|الثالث|الرابع|الخامس)|المجموعة\s+(?:الأولى|الثانية|الثالثة)|نموذج\s+(?:امتحان|اختبار)|امتحان\s+|اختبار\s+|أجب\s+عن|ضع\s+علامة|اختر\s+الإجابة\s+الصحيحة|انتهت\s+الأسئلة)/i;

const TF_HINT_SUFFIX_RE =
  /\s*[\(\[]\s*(?:(?:صح|صحيح|صواب|✓|✔)\s*(?:\/|\\|-|–|—|أو|و|أم|\|)\s*(?:خطأ|خطا|غلط|✗|✘)|(?:خطأ|خطا|غلط|✗|✘)\s*(?:\/|\\|-|–|—|أو|و|أم|\|)\s*(?:صح|صحيح|صواب|✓|✔)|true\s*(?:\/|or)\s*false|t\s*\/\s*f)\s*[\)\]]\s*[.؟?]?\s*$/i;

const TF_PAIR_LINE_RE =
  /^\s*(?:[☐☑□■○●◯]\s*|\(\s*\)\s*|\[\s*\]\s*)?([\(\[]?\s*(?:صح|صحيح|صواب|✓|✔|true|خطأ|خطا|غلط|✗|✘|false)\s*[\)\]]?(?:\s*[*✓✔☑]+)?)\s*(?:\/|\\|-|–|—|أو|أم|\||،|,|\s{2,}|\t+)\s*(?:[☐☑□■○●◯]\s*|\(\s*\)\s*|\[\s*\]\s*)?([\(\[]?\s*(?:خطأ|خطا|غلط|✗|✘|false|صح|صحيح|صواب|✓|✔|true)\s*[\)\]]?(?:\s*[*✓✔☑]+)?)\s*$/i;

const LETTER_INDEX_MAP: Record<string, number> = {
  أ: 0,
  ا: 0,
  إ: 0,
  آ: 0,
  a: 0,
  ب: 1,
  b: 1,
  ج: 2,
  c: 2,
  د: 3,
  d: 3,
  هـ: 4,
  ه: 4,
  e: 4,
  و: 5,
  f: 5,
};

function stripOptionPrefix(text: string): { hadPrefix: boolean; body: string } {
  const normalized = normalizeDigits(text);
  const optMatch = normalized.match(OPTION_PREFIX_RE);
  if (optMatch) {
    return { hadPrefix: true, body: normalized.slice(optMatch[0].length).trim() };
  }
  const numMatch = normalized.match(NUMBERED_OPTION_PREFIX_RE);
  if (numMatch) {
    return { hadPrefix: false, body: normalized.slice(numMatch[0].length).trim() };
  }
  return { hadPrefix: false, body: normalized.trim() };
}

function stripQuestionPrefix(text: string): { hadQuestionPrefix: boolean; body: string } {
  const normalized = normalizeDigits(text);
  const match = normalized.match(QUESTION_PREFIX_RE);
  if (match) {
    return { hadQuestionPrefix: true, body: normalized.slice(match[0].length).trim() };
  }
  return { hadQuestionPrefix: false, body: normalized.trim() };
}

function hasExplicitCorrectMarker(text: string): { marked: boolean; cleaned: string } {
  const trimmed = cleanWhitespace(text);
  // If the entire option is just a standalone checkmark/cross like "✓" or "✗", treat it as T/F option label
  if (/^[✓✔☑]+$/.test(trimmed)) {
    return { marked: false, cleaned: 'صح' };
  }
  if (/^[✗✘×]+$/.test(trimmed)) {
    return { marked: false, cleaned: 'خطأ' };
  }

  // If text is "صح (✓)" or "(✓) صح" or "خطأ *"
  const marked = CORRECT_MARKER_RE.test(trimmed);
  CORRECT_MARKER_RE.lastIndex = 0;
  let cleaned = cleanWhitespace(trimmed.replace(CORRECT_MARKER_RE, ' '));
  if (!cleaned && marked) {
    // e.g. "(صح)" used literally as option label "صح"
    const tf = parseTrueFalseToken(trimmed);
    if (tf === 'true') cleaned = 'صح';
    else if (tf === 'false') cleaned = 'خطأ';
    return { marked: false, cleaned };
  }
  return { marked, cleaned };
}

function parseTrueFalseToken(raw: string): 'true' | 'false' | null {
  const cleaned = cleanWhitespace(normalizeDigits(raw))
    .replace(/^[(\[«"'*]+|[)\]»"'*.،؛:]+$/g, '')
    .trim()
    .toLowerCase();
  if (!cleaned) return null;

  if (
    /^(?:صح|صحيح|صحيحة|صواب|نعم|ص|✓|✔|☑|true|t|yes|right|correct)$/.test(cleaned) ||
    /^(?:العبارة\s+صحيحة|إجابة\s+صحيحة|اجابة\s+صحيحة)$/.test(cleaned) ||
    /^(?:صح|صحيح|صواب)\s*[\(\[]?\s*[✓✔☑]+\s*[\)\]]?$/.test(cleaned) ||
    /^[\(\[]?\s*[✓✔☑]+\s*[\)\]]?\s*(?:صح|صحيح|صواب)$/.test(cleaned)
  ) {
    return 'true';
  }
  if (
    /^(?:خطأ|خطا|غلط|خاطئ|خاطئة|لا|خ|✗|✘|×|x|false|f|no|wrong|incorrect)$/.test(cleaned) ||
    /^(?:العبارة\s+(?:خاطئة|غير\s+صحيحة)|إجابة\s+خاطئة|اجابة\s+خاطئة)$/.test(cleaned) ||
    /^(?:خطأ|خطا|غلط)\s*[\(\[]?\s*[✗✘×]+\s*[\)\]]?$/.test(cleaned) ||
    /^[\(\[]?\s*[✗✘×]+\s*[\)\]]?\s*(?:خطأ|خطا|غلط)$/.test(cleaned)
  ) {
    return 'false';
  }
  return null;
}

function isTrueFalseOptionLine(raw: string): boolean {
  const { body } = stripOptionPrefix(raw);
  const withoutStars = cleanWhitespace(body.replace(/[*✓✔☑✗✘]+/g, ' '));
  if (parseTrueFalseToken(body) !== null) return true;
  if (withoutStars && parseTrueFalseToken(withoutStars) !== null) return true;
  const { cleaned } = hasExplicitCorrectMarker(body);
  return Boolean(cleaned) && parseTrueFalseToken(cleaned) !== null;
}

function extractInlineTrailingTrueFalseFromPrompt(prompt: string): {
  cleanedPrompt: string;
  answer: 'true' | 'false';
  isEnglish: boolean;
} | null {
  // Pattern 1: "... (صح)" / "... [خطأ]" / "... (✓)" / "... (✗)"
  const bracketedMatch = prompt.match(
    /\s*[\(\[]\s*(صح|صحيح|صواب|خطأ|خطا|غلط|✓|✔|☑|✗|✘|true|false)\s*[\)\]]\s*[.؟?]?\s*$/i
  );
  if (bracketedMatch && bracketedMatch.index !== undefined && bracketedMatch.index >= 4) {
    const token = bracketedMatch[1];
    const parsed = parseTrueFalseToken(token);
    if (parsed) {
      const cleanedPrompt = cleanWhitespace(prompt.slice(0, bracketedMatch.index));
      const isEnglish = /^(?:true|false)$/i.test(token.trim());
      return { cleanedPrompt, answer: parsed, isEnglish };
    }
  }

  // Pattern 2: "... - صح" / "... — خطأ" / "... : صح"
  const dashMatch = prompt.match(
    /\s*[-–—:]\s*(صح|صحيح|صواب|خطأ|خطا|غلط|✓|✔|✗|✘|true|false)\s*[.]?\s*$/i
  );
  if (dashMatch && dashMatch.index !== undefined && dashMatch.index >= 4) {
    const token = dashMatch[1];
    const parsed = parseTrueFalseToken(token);
    if (parsed) {
      const cleanedPrompt = cleanWhitespace(prompt.slice(0, dashMatch.index));
      const isEnglish = /^(?:true|false)$/i.test(token.trim());
      return { cleanedPrompt, answer: parsed, isEnglish };
    }
  }

  // Pattern 3: trailing standalone ✓ / ✗ symbol at end of prompt
  const symbolMatch = prompt.match(/\s+([✓✔☑✗✘])\s*$/);
  if (symbolMatch && symbolMatch.index !== undefined && symbolMatch.index >= 4) {
    const parsed = parseTrueFalseToken(symbolMatch[1]);
    if (parsed) {
      const cleanedPrompt = cleanWhitespace(prompt.slice(0, symbolMatch.index));
      return { cleanedPrompt, answer: parsed, isEnglish: false };
    }
  }

  return null;
}

function resolveAnswerToken(rawAnswer: string, options: string[]): number | null {
  const normalized = cleanWhitespace(normalizeDigits(rawAnswer))
    .replace(/^[(\[«"]+|[)\]»".،؛:]+$/g, '')
    .trim();
  if (!normalized) return null;

  // Check if options are a True/False pair and answer is a True/False token
  if (options.length === 2) {
    const tf0 = parseTrueFalseToken(options[0]);
    const tf1 = parseTrueFalseToken(options[1]);
    const tfAns = parseTrueFalseToken(normalized);
    if (tfAns && ((tf0 === 'true' && tf1 === 'false') || (tf0 === 'false' && tf1 === 'true'))) {
      return tf0 === tfAns ? 0 : 1;
    }
  }

  // Check single letter (Arabic / Latin)
  const lower = normalized.toLowerCase();
  if (lower in LETTER_INDEX_MAP) {
    const idx = LETTER_INDEX_MAP[lower];
    if (idx < options.length) return idx;
  }

  // Check leading letter with punctuation like "ب) ..." or "ب - ..."
  const leadingLetterMatch = lower.match(/^(أ|ا|إ|آ|ب|ج|د|هـ|ه|و|a|b|c|d|e|f)(?:\s*[).:\-–—/]|$)/i);
  if (leadingLetterMatch) {
    const key = leadingLetterMatch[1].toLowerCase();
    if (key in LETTER_INDEX_MAP) {
      const idx = LETTER_INDEX_MAP[key];
      if (idx < options.length) return idx;
    }
  }

  // Check 1-based number
  const numMatch = normalized.match(/^(\d+)$/);
  if (numMatch) {
    const idx = Number(numMatch[1]) - 1;
    if (idx >= 0 && idx < options.length) return idx;
  }

  // Check matching option text
  const cleanedLower = lower;
  const exactIdx = options.findIndex((o) => o.trim().toLowerCase() === cleanedLower);
  if (exactIdx !== -1) return exactIdx;

  const partialIdx = options.findIndex(
    (o) =>
      o.trim().length >= 2 &&
      (cleanedLower.includes(o.trim().toLowerCase()) || o.trim().toLowerCase().includes(cleanedLower))
  );
  if (partialIdx !== -1) return partialIdx;

  return null;
}

function splitInlineOptionsIfAny(line: RawLine): RawLine[] {
  // -1. If a line has an inline "الإجابة: ..." suffix after the question/options, split it into a separate answer line
  const inlineAnswerMatch = line.text.match(
    /\s+(?:\(\s*)?((?:الإجابة(?:\s+(?:الصحيحة|النموذجية))?|الاجابة(?:\s+(?:الصحيحة|النموذجية))?|الجواب(?:\s+(?:الصحيح|النموذجي))?|correct(?:\s+answer)?|answer)\s*[:\-–—]\s*[^()\[\]]+?)(?:\s*\))?\s*$/i
  );
  if (inlineAnswerMatch && inlineAnswerMatch.index !== undefined && inlineAnswerMatch.index >= 4) {
    const beforeText = cleanWhitespace(line.text.slice(0, inlineAnswerMatch.index));
    const answerText = cleanWhitespace(inlineAnswerMatch[1]);
    if (beforeText && answerText) {
      const beforeMask = line.emphMask ? line.emphMask.slice(0, inlineAnswerMatch.index) : undefined;
      return [
        ...splitInlineOptionsIfAny({
          text: beforeText,
          isEmphasized: beforeMask ? isMaskEmphasized(beforeText, beforeMask) : line.isEmphasized,
          emphMask: beforeMask,
          listDepth: line.listDepth,
          isOrderedList: line.isOrderedList,
        }),
        {
          text: answerText,
          isEmphasized: false,
          listDepth: line.listDepth,
          isOrderedList: false,
        },
      ];
    }
  }

  // 0. Check if line is a True/False pair like "صح / خطأ" or "صح  -  خطأ" or "(✓) / (✗)"
  const tfPairMatch = line.text.match(TF_PAIR_LINE_RE);
  if (tfPairMatch) {
    const first = cleanWhitespace(tfPairMatch[1]);
    const second = cleanWhitespace(tfPairMatch[2]);
    if (first && second) {
      const mask = line.emphMask;
      const idx1 = line.text.indexOf(tfPairMatch[1]);
      const idx2 = line.text.indexOf(tfPairMatch[2], Math.max(0, idx1 + tfPairMatch[1].length));
      const mask1 = mask && idx1 >= 0 ? mask.slice(idx1, idx1 + tfPairMatch[1].length) : undefined;
      const mask2 = mask && idx2 >= 0 ? mask.slice(idx2, idx2 + tfPairMatch[2].length) : undefined;
      return [
        {
          text: first,
          isEmphasized: mask1 ? isMaskEmphasized(first, mask1) : false,
          emphMask: mask1,
          listDepth: line.listDepth,
          isOrderedList: line.isOrderedList,
        },
        {
          text: second,
          isEmphasized: mask2 ? isMaskEmphasized(second, mask2) : false,
          emphMask: mask2,
          listDepth: line.listDepth,
          isOrderedList: line.isOrderedList,
        },
      ];
    }
  }

  // 1. Detect multiple options on the same line, e.g. "أ- كذا   ب- كذا   ج- كذا   د- كذا"
  // Also allow single space when the line starts directly with an option marker like "أ) صح ب) خطأ"
  const startsWithOption = /^(?:\(\s*[أاإآa]\s*\)|[أاإآa]\s*[).\-–—/])\s+/i.test(line.text);
  const markerRegex = startsWithOption
    ? /(?:^|\s+)(?:\(\s*[أاإآابجدهـa-d]\s*\)|[أاإآابجدهـa-d]\s*[).\-–—/])\s+/gi
    : /(?:^|\s{2,}|\t+)(?:\(\s*[أاإآابجدهـa-d]\s*\)|[أاإآابجدهـa-d]\s*[).\-–—/])\s+/gi;

  const matches = Array.from(line.text.matchAll(markerRegex));
  if (matches.length < 2) {
    return [line];
  }
  const parts: RawLine[] = [];
  for (let i = 0; i < matches.length; i += 1) {
    const start = matches[i].index ?? 0;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? line.text.length) : line.text.length;
    const rawSlice = line.text.slice(start, end);
    const chunk = cleanWhitespace(rawSlice);
    if (chunk) {
      const sliceMask = line.emphMask ? line.emphMask.slice(start, end) : undefined;
      const normalizedPiece = sliceMask ? normalizeTextWithMask(rawSlice, sliceMask) : null;
      parts.push({
        text: chunk,
        isEmphasized: normalizedPiece ? isMaskEmphasized(normalizedPiece.text, normalizedPiece.mask) : false,
        emphMask: normalizedPiece?.mask,
        listDepth: line.listDepth,
        isOrderedList: line.isOrderedList,
      });
    }
  }
  return parts.length >= 2 ? parts : [line];
}

function isElementEmphasized(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'strong' || tag === 'b' || tag === 'u' || tag === 'mark') {
    return true;
  }
  if (el instanceof HTMLElement && el.style) {
    const fw = el.style.fontWeight;
    if (fw === 'bold' || Number(fw) >= 600) return true;
    if (el.style.backgroundColor && el.style.backgroundColor !== 'transparent') return true;
  }
  return false;
}

function extractInlineTextAndEmphasis(nodes: Node[]): {
  text: string;
  emphMask: boolean[];
  isEmphasized: boolean;
} {
  let plainAll = '';
  const rawMask: boolean[] = [];

  const walk = (node: Node, insideEmphasis: boolean) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const val = node.textContent || '';
      for (let i = 0; i < val.length; i += 1) {
        plainAll += val[i];
        rawMask.push(insideEmphasis);
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === 'ul' || tag === 'ol') return;
    if (tag === 'br') {
      plainAll += '\n';
      rawMask.push(false);
      return;
    }
    const nextEmph = insideEmphasis || isElementEmphasized(el);
    el.childNodes.forEach((child) => walk(child, nextEmph));
  };

  nodes.forEach((n) => walk(n, false));

  const norm = normalizeTextWithMask(plainAll, rawMask);
  const isEmphasized = isMaskEmphasized(norm.text, norm.mask);

  return { text: plainAll, emphMask: rawMask, isEmphasized };
}

function extractLinesFromHtml(html: string): RawLine[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const lines: RawLine[] = [];

  const pushTextBlock = (
    rawText: string,
    rawMask: boolean[],
    listDepth: number,
    isOrderedList: boolean
  ) => {
    let cursor = 0;
    const subLines = rawText.split(/\r?\n/);
    for (const sub of subLines) {
      const subMask = rawMask.slice(cursor, cursor + sub.length);
      cursor += sub.length + 1;
      const norm = normalizeTextWithMask(sub, subMask);
      if (!norm.text) continue;
      for (const piece of splitInlineOptionsIfAny({
        text: norm.text,
        isEmphasized: isMaskEmphasized(norm.text, norm.mask),
        emphMask: norm.mask,
        listDepth,
        isOrderedList,
      })) {
        lines.push(piece);
      }
    }
  };

  const walkElement = (el: Element, listDepth: number) => {
    const tag = el.tagName.toLowerCase();

    if (tag === 'ul' || tag === 'ol') {
      const isOrdered = tag === 'ol';
      Array.from(el.children).forEach((child) => {
        if (child.tagName.toLowerCase() === 'li') {
          const inlineNodes = Array.from(child.childNodes).filter((n) => {
            if (n.nodeType !== Node.ELEMENT_NODE) return true;
            const childTag = (n as Element).tagName.toLowerCase();
            return childTag !== 'ul' && childTag !== 'ol';
          });
          const { text, emphMask } = extractInlineTextAndEmphasis(inlineNodes);
          if (cleanWhitespace(text)) {
            pushTextBlock(text, emphMask, listDepth + 1, isOrdered);
          }
          Array.from(child.children).forEach((nested) => {
            const nestedTag = nested.tagName.toLowerCase();
            if (nestedTag === 'ul' || nestedTag === 'ol') {
              walkElement(nested, listDepth + 1);
            }
          });
        } else {
          walkElement(child, listDepth + 1);
        }
      });
      return;
    }

    if (tag === 'p' || tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4' || tag === 'h5' || tag === 'h6') {
      const { text, emphMask } = extractInlineTextAndEmphasis(Array.from(el.childNodes));
      if (cleanWhitespace(text)) {
        pushTextBlock(text, emphMask, listDepth, false);
      }
      return;
    }

    if (tag === 'table') {
      Array.from(el.querySelectorAll('tr')).forEach((tr) => {
        const cells = Array.from(tr.children).filter(
          (c) => c.tagName.toLowerCase() === 'td' || c.tagName.toLowerCase() === 'th'
        );
        const cellTexts = cells.map((c) => cleanWhitespace(normalizeDigits(c.textContent || '')));
        // Handle structured T/F table row: [num, question, صح/خطأ] or [question, صح/خطأ]
        if (cells.length >= 2 && cells.length <= 4) {
          const first = cellTexts[0];
          const isHeaderRow =
            /^(?:م|#|الرقم|السؤال|العبارة)$/.test(first) &&
            cellTexts.some((t) => /^(?:الإجابة|الجواب|صح|خطأ|صواب)$/i.test(t));
          if (isHeaderRow) {
            return;
          }
          const isNumCell = /^\d+\s*[).]?$/.test(first);
          const qIdx = isNumCell ? 1 : 0;
          const qText = cellTexts[qIdx] || '';
          const restCells = cellTexts.slice(qIdx + 1).filter(Boolean);
          if (qText.length >= 4 && restCells.length === 1 && parseTrueFalseToken(restCells[0]) !== null) {
            const prefix = isNumCell ? `${first.replace(/[).]/g, '')}. ` : '1. ';
            pushTextBlock(`${prefix}${qText}`, [], listDepth, false);
            pushTextBlock(`الإجابة: ${restCells[0]}`, [], listDepth, false);
            return;
          }
        }

        cells.forEach((cell) => {
          Array.from(cell.children).forEach((c) => walkElement(c, listDepth));
          if (cell.children.length === 0 && cleanWhitespace(cell.textContent || '')) {
            const { text, emphMask } = extractInlineTextAndEmphasis([cell]);
            pushTextBlock(text, emphMask, listDepth, false);
          }
        });
      });
      return;
    }

    if (el.children.length === 0) {
      const { text, emphMask } = extractInlineTextAndEmphasis([el]);
      if (cleanWhitespace(text)) {
        pushTextBlock(text, emphMask, listDepth, false);
      }
      return;
    }

    Array.from(el.children).forEach((child) => walkElement(child, listDepth));
  };

  Array.from(doc.body.children).forEach((child) => walkElement(child, 0));
  return lines;
}

function extractLinesFromPlainText(rawText: string): RawLine[] {
  const rawLines = rawText.split(/\r?\n/);
  const result: RawLine[] = [];
  for (const line of rawLines) {
    const cleaned = cleanWhitespace(line);
    if (!cleaned) continue;
    for (const piece of splitInlineOptionsIfAny({
      text: cleaned,
      isEmphasized: false,
      listDepth: 0,
      isOrderedList: false,
    })) {
      result.push(piece);
    }
  }
  return result;
}

interface DraftQuestion {
  prompt: string;
  options: Array<{ text: string; markedCorrect: boolean; emphasized: boolean }>;
  explicitAnswerRaw: string | null;
  isTrueFalseSection: boolean;
  isHeaderCandidate: boolean;
}

function finalizeDraft(draft: DraftQuestion): {
  question: QuizQuestion | null;
  autoDetected: boolean;
  silentHeaderSkip: boolean;
} {
  let prompt = cleanWhitespace(draft.prompt).slice(0, FIELD_LIMITS.questionPromptMax);

  // Support True/False questions that don't repeat "صح / خطأ" options separately
  if (draft.options.length === 0 && prompt.length >= 2) {
    const hasTfHintInPrompt = TF_HINT_SUFFIX_RE.test(prompt);
    const cleanedHintPrompt = hasTfHintInPrompt ? cleanWhitespace(prompt.replace(TF_HINT_SUFFIX_RE, '')) : prompt;

    // 1) Explicit answer line e.g. "الإجابة: صح" / "الإجابة: خطأ" / "الإجابة: ✓"
    if (draft.explicitAnswerRaw) {
      const tfAnswer = parseTrueFalseToken(draft.explicitAnswerRaw);
      if (tfAnswer) {
        const isEnglish = /^(?:true|false|t|f)$/i.test(draft.explicitAnswerRaw.trim());
        const tfOptions = isEnglish ? ['True', 'False'] : ['صح', 'خطأ'];
        return {
          question: {
            prompt: (cleanedHintPrompt || prompt).slice(0, FIELD_LIMITS.questionPromptMax),
            options: tfOptions,
            correctIndex: tfAnswer === 'true' ? 0 : 1,
          },
          autoDetected: true,
          silentHeaderSkip: false,
        };
      }
    }

    // 2) Inline trailing T/F answer e.g. "6. الشمس تدور حول الأرض. (خطأ)" or "6. ... - صح"
    if (!hasTfHintInPrompt) {
      const inlineTf = extractInlineTrailingTrueFalseFromPrompt(prompt);
      if (inlineTf && inlineTf.cleanedPrompt.length >= 2) {
        const tfOptions = inlineTf.isEnglish ? ['True', 'False'] : ['صح', 'خطأ'];
        return {
          question: {
            prompt: inlineTf.cleanedPrompt.slice(0, FIELD_LIMITS.questionPromptMax),
            options: tfOptions,
            correctIndex: inlineTf.answer === 'true' ? 0 : 1,
          },
          autoDetected: true,
          silentHeaderSkip: false,
        };
      }
    }

    // 3) Question inside a T/F section or carrying "(صح / خطأ)" hint even without an explicit answer yet
    if ((hasTfHintInPrompt || draft.isTrueFalseSection) && !draft.isHeaderCandidate) {
      const isEnglish = /true\s*(?:\/|or)\s*false|t\s*\/\s*f/i.test(prompt);
      return {
        question: {
          prompt: (cleanedHintPrompt || prompt).slice(0, FIELD_LIMITS.questionPromptMax),
          options: isEnglish ? ['True', 'False'] : ['صح', 'خطأ'],
          correctIndex: 0,
        },
        autoDetected: false,
        silentHeaderSkip: false,
      };
    }
  }

  if (draft.options.length < 2) {
    const silentHeaderSkip = draft.options.length === 0 && !draft.explicitAnswerRaw && draft.isHeaderCandidate;
    return { question: null, autoDetected: false, silentHeaderSkip };
  }

  if (TF_HINT_SUFFIX_RE.test(prompt)) {
    prompt = cleanWhitespace(prompt.replace(TF_HINT_SUFFIX_RE, '')).slice(0, FIELD_LIMITS.questionPromptMax);
  }

  if (prompt.length < 2) {
    return { question: null, autoDetected: false, silentHeaderSkip: false };
  }

  const trimmedOptions = draft.options.slice(0, 6).map((opt) => ({
    ...opt,
    text: opt.text.slice(0, 200),
  }));
  const optionTexts = trimmedOptions.map((o) => o.text);

  let correctIndex = -1;
  let autoDetected = false;

  if (draft.explicitAnswerRaw) {
    const resolved = resolveAnswerToken(draft.explicitAnswerRaw, optionTexts);
    if (resolved !== null) {
      correctIndex = resolved;
      autoDetected = true;
    }
  }

  if (correctIndex === -1) {
    const markedIdx = trimmedOptions.findIndex((o) => o.markedCorrect);
    if (markedIdx !== -1) {
      correctIndex = markedIdx;
      autoDetected = true;
    }
  }

  if (correctIndex === -1) {
    const emphasizedIndices = trimmedOptions
      .map((o, idx) => (o.emphasized ? idx : -1))
      .filter((idx) => idx !== -1);
    if (emphasizedIndices.length === 1) {
      correctIndex = emphasizedIndices[0];
      autoDetected = true;
    }
  }

  return {
    question: {
      prompt,
      options: optionTexts,
      correctIndex: correctIndex >= 0 ? correctIndex : 0,
    },
    autoDetected,
    silentHeaderSkip: false,
  };
}

function parseLinesToQuestions(lines: RawLine[]): ParsedWordQuizResult {
  const drafts: DraftQuestion[] = [];
  let current: DraftQuestion | null = null;
  let inTrueFalseSection = false;
  let inAnswerKeyMode = false;

  const commitCurrent = () => {
    if (current) {
      drafts.push(current);
      current = null;
    }
  };

  for (const line of lines) {
    const normalized = cleanWhitespace(normalizeDigits(line.text));
    if (!normalized) continue;

    // 0. Answer Key section header at the end of the file ("الإجابات النموذجية:" / "نموذج الإجابة")
    if ((drafts.length > 0 || current) && ANSWER_KEY_HEADER_RE.test(normalized)) {
      commitCurrent();
      inAnswerKeyMode = true;
      continue;
    }

    if (inAnswerKeyMode) {
      const keyMatch = normalized.match(/^(?:س|سؤال|q)?\s*(\d+)\s*[).:\-–—]+\s*(.+)$/i);
      if (keyMatch) {
        const qIndex = Number(keyMatch[1]) - 1;
        const ansVal = keyMatch[2].trim();
        if (qIndex >= 0 && qIndex < drafts.length && ansVal && !drafts[qIndex].explicitAnswerRaw) {
          drafts[qIndex].explicitAnswerRaw = ansVal;
        }
        continue;
      }
      // If a real question prefix with long prompt appears, exit answer key mode
      if (normalized.length > 35 && !/^(?:أ|ب|ج|د|صح|خطأ)/i.test(normalized)) {
        inAnswerKeyMode = false;
      } else {
        continue;
      }
    }

    // Track section context (True/False vs MCQ) and mark potential section headers
    const matchesSectionHeader =
      !normalized.endsWith('؟') &&
      !normalized.endsWith('?') &&
      (SECTION_HEADER_RE.test(normalized) ||
        (normalized.length <= 90 &&
          (TRUE_FALSE_SECTION_RE.test(normalized) || MCQ_SECTION_RE.test(normalized)) &&
          !/^\d+\s*[).:\-–—]+/.test(normalized)));

    if (TRUE_FALSE_SECTION_RE.test(normalized) && (matchesSectionHeader || normalized.length <= 90)) {
      if (!/^\d+\s*[).:\-–—]+\s+\S/.test(normalized) || matchesSectionHeader) {
        inTrueFalseSection = true;
      }
    } else if (MCQ_SECTION_RE.test(normalized)) {
      inTrueFalseSection = false;
    }

    if (matchesSectionHeader) {
      commitCurrent();
      current = {
        prompt: normalized,
        options: [],
        explicitAnswerRaw: null,
        isTrueFalseSection: inTrueFalseSection,
        isHeaderCandidate: true,
      };
      continue;
    }

    // 1. Answer line ("الإجابة الصحيحة: ب" / "الإجابة: 2" / "الإجابة: صح")
    const answerMatch = normalized.match(ANSWER_LINE_RE);
    if (
      answerMatch &&
      current &&
      (current.options.length >= 2 ||
        (current.options.length === 0 && parseTrueFalseToken(answerMatch[1]) !== null))
    ) {
      current.explicitAnswerRaw = answerMatch[1].trim();
      continue;
    }

    // 2. Explicit question prefix ("1." / "س1:" / "السؤال 1:") OR top-level nested list item
    const qInfo = stripQuestionPrefix(normalized);
    const optInfo = stripOptionPrefix(normalized);

    const looksLikeNestedQuestion = line.listDepth === 1 && !optInfo.hadPrefix && current === null;
    const looksLikeNestedOption =
      current !== null &&
      line.listDepth >= 2 &&
      !qInfo.hadQuestionPrefix;

    if (looksLikeNestedOption && current) {
      const body = optInfo.hadPrefix ? optInfo.body : normalized;
      const { marked, cleaned } = hasExplicitCorrectMarker(body);
      if (cleaned) {
        current.options.push({ text: cleaned, markedCorrect: marked, emphasized: line.isEmphasized });
      }
      continue;
    }

    const isNumberedLine = /^\d+\s*[).:\-–—]+\s*/.test(normalized);
    const isExplicitQWord = /^(?:س|سؤال|السؤال|q|question)\s*\d*\s*[).:\-–—]+\s*/i.test(normalized);
    const isNumberedTrueFalseOption =
      Boolean(current) &&
      current !== null &&
      current.options.length < 2 &&
      isNumberedLine &&
      isTrueFalseOptionLine(normalized);

    if (
      isExplicitQWord ||
      (isNumberedLine &&
        !isNumberedTrueFalseOption &&
        (!current || current.options.length >= 2 || current.explicitAnswerRaw !== null || current.isHeaderCandidate || line.listDepth === 1))
    ) {
      commitCurrent();
      current = {
        prompt: qInfo.body || normalized,
        options: [],
        explicitAnswerRaw: null,
        isTrueFalseSection: inTrueFalseSection,
        isHeaderCandidate: false,
      };
      continue;
    }

    if (optInfo.hadPrefix && current && !current.isHeaderCandidate) {
      const { marked, cleaned } = hasExplicitCorrectMarker(optInfo.body);
      if (cleaned) {
        current.options.push({ text: cleaned, markedCorrect: marked, emphasized: line.isEmphasized });
      }
      continue;
    }

    if (isNumberedLine && current && !current.isHeaderCandidate && current.options.length < 4 && !current.explicitAnswerRaw) {
      const { marked, cleaned } = hasExplicitCorrectMarker(optInfo.body);
      if (cleaned) {
        current.options.push({ text: cleaned, markedCorrect: marked, emphasized: line.isEmphasized });
      }
      continue;
    }

    // Unprefixed line:
    if (!current || current.isHeaderCandidate) {
      if (normalized.endsWith('؟') || normalized.endsWith('?') || looksLikeNestedQuestion || lines.length > 2) {
        commitCurrent();
        current = {
          prompt: qInfo.body || normalized,
          options: [],
          explicitAnswerRaw: null,
          isTrueFalseSection: inTrueFalseSection,
          isHeaderCandidate: false,
        };
      }
      continue;
    }

    if (current.options.length === 0) {
      // Unprefixed True/False option line ("صح" / "خطأ" / "* صح") even when prompt ends with '.' instead of '؟'
      if (!current.explicitAnswerRaw && isTrueFalseOptionLine(normalized)) {
        const { marked, cleaned } = hasExplicitCorrectMarker(normalized);
        if (cleaned) {
          current.options.push({ text: cleaned, markedCorrect: marked, emphasized: line.isEmphasized });
        }
        continue;
      }

      // If prompt already ends with '?' or '؟', unprefixed short lines are options
      if (current.prompt.endsWith('؟') || current.prompt.endsWith('?')) {
        const { marked, cleaned } = hasExplicitCorrectMarker(normalized);
        if (cleaned) {
          current.options.push({ text: cleaned, markedCorrect: marked, emphasized: line.isEmphasized });
        }
      } else if (!current.explicitAnswerRaw) {
        current.prompt = `${current.prompt} ${normalized}`.trim();
      }
      continue;
    }

    if (current.options.length >= 2 && (normalized.endsWith('؟') || normalized.endsWith('?'))) {
      commitCurrent();
      current = {
        prompt: normalized,
        options: [],
        explicitAnswerRaw: null,
        isTrueFalseSection: inTrueFalseSection,
        isHeaderCandidate: false,
      };
      continue;
    }

    if (current.options.length > 0 && current.options.length < 6) {
      if (current.options.length < 2 && isTrueFalseOptionLine(normalized)) {
        const { marked, cleaned } = hasExplicitCorrectMarker(normalized);
        if (cleaned) {
          current.options.push({ text: cleaned, markedCorrect: marked, emphasized: line.isEmphasized });
        }
        continue;
      }

      if (current.explicitAnswerRaw) {
        // After an explicit answer, a new non-option sentence starts a new question
        commitCurrent();
        current = {
          prompt: qInfo.body || normalized,
          options: [],
          explicitAnswerRaw: null,
          isTrueFalseSection: inTrueFalseSection,
          isHeaderCandidate: false,
        };
        continue;
      }

      const { marked, cleaned } = hasExplicitCorrectMarker(normalized);
      if (cleaned) {
        current.options.push({ text: cleaned, markedCorrect: marked, emphasized: line.isEmphasized });
      }
    }
  }

  commitCurrent();

  const validQuestions: QuizQuestion[] = [];
  let skippedCount = 0;
  let autoDetectedAnswersCount = 0;

  for (const draft of drafts) {
    const finalized = finalizeDraft(draft);
    if (!finalized.question) {
      if (!finalized.silentHeaderSkip && (draft.prompt || draft.options.length > 0)) {
        skippedCount += 1;
      }
      continue;
    }
    if (finalized.autoDetected) {
      autoDetectedAnswersCount += 1;
    }
    validQuestions.push(finalized.question);
  }

  const warnings: string[] = [];
  const totalFound = validQuestions.length;
  const clamped = validQuestions.slice(0, FIELD_LIMITS.maxQuestions);

  if (totalFound > FIELD_LIMITS.maxQuestions) {
    warnings.push(
      `تم استيراد أول ${FIELD_LIMITS.maxQuestions} سؤالاً فقط لأن الحد الأقصى للاختبار الواحد هو ${FIELD_LIMITS.maxQuestions} سؤالاً.`
    );
  }

  if (clamped.length > 0 && autoDetectedAnswersCount < clamped.length) {
    const unmarked = clamped.length - autoDetectedAnswersCount;
    warnings.push(
      `تم تحديد الإجابة الصحيحة تلقائياً لـ ${autoDetectedAnswersCount} سؤال، بينما لم تُحدَّد علامة إجابة واضحة في ${unmarked} سؤال (محددة مؤقتاً على الخيار الأول — يرجى مراجعتها قبل الحفظ).`
    );
  }

  if (skippedCount > 0) {
    warnings.push(`تم تجاوز ${skippedCount} فقرة لا تحتوي على خيارين على الأقل.`);
  }

  return {
    questions: clamped,
    warnings,
    skippedCount,
    totalFound,
    autoDetectedAnswersCount,
  };
}

async function extractTextFromPdfFile(file: File): Promise<string> {
  const [pdfjsLib, workerMod] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjsLib.GlobalWorkerOptions.workerSrc = workerMod.default;

  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
  const pdf = await loadingTask.promise;

  const pageTexts: string[] = [];
  for (let pageIndex = 1; pageIndex <= pdf.numPages; pageIndex += 1) {
    const page = await pdf.getPage(pageIndex);
    const textContent = await page.getTextContent();
    const lines: string[] = [];

    let currentLine = '';
    let lastY: number | null = null;
    let prevX: number | null = null;
    let prevWidth = 0;

    for (const rawItem of textContent.items) {
      if (!('str' in rawItem)) continue;
      const str = rawItem.str;
      const transform = Array.isArray(rawItem.transform) ? rawItem.transform : [12, 0, 0, 12, 0, 0];
      const x = typeof transform[4] === 'number' ? transform[4] : 0;
      const y = typeof transform[5] === 'number' ? transform[5] : null;
      const width = typeof rawItem.width === 'number' ? rawItem.width : 0;
      const fontSize = Math.max(8, Math.abs(Number(transform[0]) || Number(transform[3]) || 12));

      if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) {
        const cleaned = cleanWhitespace(currentLine);
        if (cleaned) lines.push(cleaned);
        currentLine = str;
        prevX = x;
        prevWidth = width;
      } else {
        if (currentLine && str) {
          const needsSpaceCheck = !currentLine.endsWith(' ') && !str.startsWith(' ');
          if (needsSpaceCheck && prevX !== null) {
            const gap = Math.max(x - (prevX + prevWidth), prevX - (x + width));
            if (gap > fontSize * 1.6) {
              currentLine += '  ';
            } else if (gap > fontSize * 0.16) {
              currentLine += ' ';
            }
          }
        }
        currentLine += str;
        if (str) {
          prevX = x;
          prevWidth = width;
        }
      }

      if (y !== null) {
        lastY = y;
      }

      if ('hasEOL' in rawItem && rawItem.hasEOL) {
        const cleaned = cleanWhitespace(currentLine);
        if (cleaned) lines.push(cleaned);
        currentLine = '';
        lastY = null;
        prevX = null;
        prevWidth = 0;
      }
    }

    const tail = cleanWhitespace(currentLine);
    if (tail) lines.push(tail);

    if (lines.length > 0) {
      pageTexts.push(lines.join('\n'));
    }
  }

  const combined = pageTexts.join('\n');
  if (!cleanWhitespace(combined)) {
    throw new Error(
      'ملف الـ PDF المرفوع عبارة عن صور ممسوحة ضوئياً ولا يحتوي على نص قابل للقراءة؛ يرجى رفع ملف PDF نصي أو ملف Word (.docx).'
    );
  }
  return combined;
}

export async function parseQuizFromWordFile(file: File): Promise<ParsedWordQuizResult> {
  const lowerName = file.name.toLowerCase();

  if (lowerName.endsWith('.doc') && !lowerName.endsWith('.docx')) {
    throw new Error(
      'صيغة .doc القديمة غير مدعومة مباشرة؛ يرجى حفظ الملف بصيغة (.docx) أو (.pdf) أو (.txt) ثم رفعه.'
    );
  }

  if (lowerName.endsWith('.pdf') || file.type === 'application/pdf') {
    const rawPdfText = await extractTextFromPdfFile(file);
    const lines = extractLinesFromPlainText(rawPdfText);
    return parseLinesToQuestions(lines);
  }

  if (lowerName.endsWith('.txt')) {
    const rawText = await file.text();
    const lines = extractLinesFromPlainText(rawText);
    return parseLinesToQuestions(lines);
  }

  const mammoth = await import('mammoth');
  const arrayBuffer = await file.arrayBuffer();

  const [htmlRes, textRes] = await Promise.all([
    mammoth.convertToHtml({ arrayBuffer }).catch(() => ({ value: '' })),
    mammoth.extractRawText({ arrayBuffer }).catch(() => ({ value: '' })),
  ]);

  const htmlLines = htmlRes.value ? extractLinesFromHtml(htmlRes.value) : [];
  const htmlParsed = htmlLines.length > 0 ? parseLinesToQuestions(htmlLines) : null;

  const textLines = textRes.value ? extractLinesFromPlainText(textRes.value) : [];
  const textParsed = textLines.length > 0 ? parseLinesToQuestions(textLines) : null;

  if (htmlParsed && textParsed) {
    // Prefer whichever captures more questions; tie-break on HTML (since HTML preserves bold/highlight answer cues)
    if (htmlParsed.questions.length !== textParsed.questions.length) {
      return htmlParsed.questions.length > textParsed.questions.length ? htmlParsed : textParsed;
    }
    return htmlParsed.autoDetectedAnswersCount >= textParsed.autoDetectedAnswersCount
      ? htmlParsed
      : textParsed;
  }

  return htmlParsed || textParsed || {
    questions: [],
    warnings: [],
    skippedCount: 0,
    totalFound: 0,
    autoDetectedAnswersCount: 0,
  };
}
