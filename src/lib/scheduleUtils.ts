import {
  SUBJECT_OPTIONS,
  type Lecture,
  type LevelWeeklySchedule,
  type Quiz,
} from '../types/academy';

export const ARABIC_WEEKDAYS = [
  'السبت',
  'الأحد',
  'الإثنين',
  'الثلاثاء',
  'الأربعاء',
  'الخميس',
  'الجمعة',
] as const;

export function getArabicWeekdayOrder(day: string): number {
  const normalized = day.trim().replace(/أ|إ|آ/g, 'ا');
  const map: Record<string, number> = {
    السبت: 0,
    الاحد: 1,
    الاثنين: 2,
    الثلاثاء: 3,
    الاربعاء: 4,
    الخميس: 5,
    الجمعة: 6,
  };
  return map[normalized] ?? 99;
}

export function formatArabicDateTime(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return new Intl.DateTimeFormat('ar-EG', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatArabicDateShort(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return new Intl.DateTimeFormat('ar-EG', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatArabicWeekday(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ar-EG', { weekday: 'long' }).format(date);
}

export function formatArabicTimeOnly(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ar-EG', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export interface CohortScheduleEntry {
  day: string;
  weekdayOrder: number;
  label: string;
  time: string;
}

export interface CohortWeeklySchedule {
  lectureSchedule: CohortScheduleEntry[];
  quizSchedule: CohortScheduleEntry[];
  subjectLectureScheduleMap: Map<string, string>;
  subjectQuizScheduleMap: Map<string, string>;
}

/**
 * Builds weekly lecture and quiz schedule entries for any cohort/level.
 * Uses explicit custom per-level schedule when configured by admin, otherwise
 * dynamically derives entries from that level's scheduled lectures and quizzes.
 */
export function buildCohortWeeklySchedule(
  lectures: Lecture[],
  quizzes: Quiz[],
  customSchedule?: LevelWeeklySchedule | null
): CohortWeeklySchedule {
  const getWeekOrder = (iso: string): number => {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return 99;
    // JS getDay(): 0=Sun .. 6=Sat -> map Sat=0, Sun=1, Mon=2, Tue=3, Wed=4, Thu=5, Fri=6
    return (dt.getDay() + 1) % 7;
  };

  const lectureById = new Map<string, Lecture>();
  lectures.forEach((l) => lectureById.set(l.id, l));
  const knownSubjects = new Set<string>(SUBJECT_OPTIONS);

  const subjectLectureScheduleMap = new Map<string, string>();
  let lectureSchedule: CohortScheduleEntry[];

  if (customSchedule && customSchedule.lectureItems.length > 0) {
    const customLectureRows: CohortScheduleEntry[] = [];
    const subjBuckets = new Map<string, string[]>();

    for (const slot of customSchedule.lectureItems) {
      const day = (slot.day || '').trim();
      const rawLabel = (slot.label || '').trim();
      const time = (slot.time || '').trim();
      if (!day || !rawLabel) continue;
      const cleanSubj = rawLabel.replace(/^مادة\s+/, '').trim();
      const isKnownSubj = knownSubjects.has(cleanSubj);
      const displayLabel = isKnownSubj ? `مادة ${cleanSubj}` : rawLabel;

      customLectureRows.push({
        day,
        weekdayOrder: getArabicWeekdayOrder(day),
        label: displayLabel,
        time,
      });

      if (isKnownSubj) {
        const summaryText = time ? `${day} — ${time}` : day;
        const arr = subjBuckets.get(cleanSubj) || [];
        if (!arr.includes(summaryText)) arr.push(summaryText);
        subjBuckets.set(cleanSubj, arr);
      }
    }

    subjBuckets.forEach((items, subj) => {
      subjectLectureScheduleMap.set(subj, items.join(' · '));
    });

    lectureSchedule = customLectureRows.sort(
      (a, b) => a.weekdayOrder - b.weekdayOrder || a.label.localeCompare(b.label, 'ar')
    );
  } else {
    // Lectures: keep most recent time per (weekdayOrder, subject)
    const lectureSlots = new Map<string, CohortScheduleEntry & { ts: number }>();
    const subjectLatestLec = new Map<string, { ts: number; summary: string }>();

    for (const lec of lectures) {
      const ts =
        typeof lec.releaseTimestamp?.toMillis === 'function'
          ? lec.releaseTimestamp.toMillis()
          : Date.parse(lec.releaseAt);
      if (Number.isNaN(ts)) continue;
      const day = formatArabicWeekday(lec.releaseAt);
      const time = formatArabicTimeOnly(lec.releaseAt);
      const weekdayOrder = getWeekOrder(lec.releaseAt);
      if (!day) continue;

      const slotKey = `${weekdayOrder}::${lec.subject}`;
      const prevSlot = lectureSlots.get(slotKey);
      if (!prevSlot || ts >= prevSlot.ts) {
        lectureSlots.set(slotKey, {
          day,
          weekdayOrder,
          label: `مادة ${lec.subject}`,
          time,
          ts,
        });
      }

      const prevSubj = subjectLatestLec.get(lec.subject);
      if (!prevSubj || ts >= prevSubj.ts) {
        subjectLatestLec.set(lec.subject, {
          ts,
          summary: time ? `${day} — ${time}` : day,
        });
      }
    }

    lectureSchedule = Array.from(lectureSlots.values())
      .sort((a, b) => a.weekdayOrder - b.weekdayOrder || a.label.localeCompare(b.label, 'ar'))
      .map(({ ts: _ts, ...entry }) => entry);
    subjectLatestLec.forEach((v, k) => subjectLectureScheduleMap.set(k, v.summary));
  }

  const subjectQuizScheduleMap = new Map<string, string>();
  let quizSchedule: CohortScheduleEntry[];

  if (customSchedule && customSchedule.quizItems.length > 0) {
    const customQuizRows: CohortScheduleEntry[] = [];
    const subjQuizBuckets = new Map<string, string[]>();

    for (const slot of customSchedule.quizItems) {
      const day = (slot.day || '').trim();
      const rawLabel = (slot.label || '').trim();
      const time = (slot.time || '').trim();
      if (!day || !rawLabel) continue;
      const cleanSubj = rawLabel.replace(/^اختبار\s*(مادة)?\s*/i, '').trim();
      const isKnownSubj = knownSubjects.has(cleanSubj);
      const displayLabel = knownSubjects.has(rawLabel)
        ? `اختبار مادة ${rawLabel}`
        : rawLabel;

      customQuizRows.push({
        day,
        weekdayOrder: getArabicWeekdayOrder(day),
        label: displayLabel,
        time,
      });

      const matchedSubj = isKnownSubj
        ? cleanSubj
        : SUBJECT_OPTIONS.find((s) => rawLabel.includes(s));
      if (matchedSubj) {
        const summaryText = time ? `${day} — ${time}` : day;
        const arr = subjQuizBuckets.get(matchedSubj) || [];
        if (!arr.includes(summaryText)) arr.push(summaryText);
        subjQuizBuckets.set(matchedSubj, arr);
      }
    }

    subjQuizBuckets.forEach((items, subj) => {
      subjectQuizScheduleMap.set(subj, items.join(' · '));
    });

    quizSchedule = customQuizRows.sort(
      (a, b) => a.weekdayOrder - b.weekdayOrder || a.label.localeCompare(b.label, 'ar')
    );
  } else {
    // Quizzes: derive linked subject (fallback to quiz title) and opening weekday/time
    const quizSlots = new Map<string, CohortScheduleEntry & { ts: number }>();
    const subjectLatestQuiz = new Map<string, { ts: number; summary: string }>();

    for (const q of quizzes) {
      const ts =
        typeof q.openTimestamp?.toMillis === 'function'
          ? q.openTimestamp.toMillis()
          : Date.parse(q.openAt);
      if (Number.isNaN(ts)) continue;
      const day = formatArabicWeekday(q.openAt);
      const time = formatArabicTimeOnly(q.openAt);
      const weekdayOrder = getWeekOrder(q.openAt);
      if (!day) continue;

      const linkedSubject = lectureById.get(q.lectureId)?.subject;
      const label = linkedSubject ? `اختبار مادة ${linkedSubject}` : q.title;
      const slotKey = `${weekdayOrder}::${label}`;
      const prevSlot = quizSlots.get(slotKey);
      if (!prevSlot || ts >= prevSlot.ts) {
        quizSlots.set(slotKey, {
          day,
          weekdayOrder,
          label,
          time,
          ts,
        });
      }

      if (linkedSubject) {
        const prevSubjQ = subjectLatestQuiz.get(linkedSubject);
        if (!prevSubjQ || ts >= prevSubjQ.ts) {
          subjectLatestQuiz.set(linkedSubject, {
            ts,
            summary: time ? `${day} — ${time}` : day,
          });
        }
      }
    }

    quizSchedule = Array.from(quizSlots.values())
      .sort((a, b) => a.weekdayOrder - b.weekdayOrder || a.label.localeCompare(b.label, 'ar'))
      .map(({ ts: _ts, ...entry }) => entry);
    subjectLatestQuiz.forEach((v, k) => subjectQuizScheduleMap.set(k, v.summary));
  }

  return {
    lectureSchedule,
    quizSchedule,
    subjectLectureScheduleMap,
    subjectQuizScheduleMap,
  };
}

export function toLocalDateTimeInput(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const h = pad(date.getHours());
  const min = pad(date.getMinutes());
  return `${y}-${m}-${d}T${h}:${min}`;
}

export function fromLocalDateTimeInput(localValue: string): string {
  if (!localValue) return new Date().toISOString();
  const date = new Date(localValue);
  if (Number.isNaN(date.getTime())) return new Date().toISOString();
  return date.toISOString();
}

export function getLectureAvailability(lecture: Lecture, nowMs: number): 'released' | 'upcoming' {
  const releaseMs =
    typeof lecture.releaseTimestamp?.toMillis === 'function'
      ? lecture.releaseTimestamp.toMillis()
      : Date.parse(lecture.releaseAt);
  if (Number.isNaN(releaseMs)) return 'released';
  return nowMs >= releaseMs ? 'released' : 'upcoming';
}

export function getAcademicWeekBounds(nowMs: number): { startMs: number; endMs: number } {
  const now = new Date(nowMs);
  const dayOfWeek = now.getDay(); // 0=Sunday ... 6=Saturday
  const daysSinceSaturday = (dayOfWeek + 1) % 7;
  const start = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - daysSinceSaturday,
    0,
    0,
    0,
    0
  );
  const startMs = start.getTime();
  const endMs = startMs + 7 * 86_400_000 - 1;
  return { startMs, endMs };
}

export function isLectureReleasedThisWeek(lecture: Lecture, nowMs: number): boolean {
  const releaseMs =
    typeof lecture.releaseTimestamp?.toMillis === 'function'
      ? lecture.releaseTimestamp.toMillis()
      : Date.parse(lecture.releaseAt);
  if (Number.isNaN(releaseMs) || releaseMs > nowMs) return false;
  const { startMs, endMs } = getAcademicWeekBounds(nowMs);
  return releaseMs >= startMs && releaseMs <= endMs;
}

export type QuizWindowState = 'upcoming' | 'open' | 'closed';

export function getQuizWindowState(quiz: Quiz, nowMs: number): QuizWindowState {
  const openMs =
    typeof quiz.openTimestamp?.toMillis === 'function'
      ? quiz.openTimestamp.toMillis()
      : Date.parse(quiz.openAt);
  const closeMs =
    typeof quiz.closeTimestamp?.toMillis === 'function'
      ? quiz.closeTimestamp.toMillis()
      : Date.parse(quiz.closeAt);
  if (Number.isNaN(openMs) || Number.isNaN(closeMs)) return 'open';
  if (nowMs < openMs) return 'upcoming';
  if (nowMs > closeMs) return 'closed';
  return 'open';
}

export function formatRemainingTime(targetMs: number, nowMs: number): string {
  const diff = Math.max(0, targetMs - nowMs);
  const totalMinutes = Math.floor(diff / 60000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) {
    return `${days} يوم و ${hours} ساعة`;
  }
  if (hours > 0) {
    return `${hours} ساعة و ${minutes} دقيقة`;
  }
  return `${minutes} دقيقة`;
}

export function isSafeHttpUrl(rawUrl: string): boolean {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isExternalQuiz(quiz: { externalUrl?: string; questions?: unknown[] }): boolean {
  return Boolean(quiz.externalUrl && isSafeHttpUrl(quiz.externalUrl) && (!quiz.questions || quiz.questions.length === 0));
}

export function normalizeExternalUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  if (/^(javascript|data|vbscript|file):/i.test(trimmed)) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    return isSafeHttpUrl(trimmed) ? trimmed : '';
  }
  if (
    /^(www\.)?(t\.me|telegram\.me|youtube\.com|youtu\.be|facebook\.com|fb\.com|fb\.watch|m\.facebook\.com|drive\.google\.com|docs\.google\.com|forms\.gle|dropbox\.com|terabox\.com|1024terabox\.com|teraboxapp\.com|teraboxlink\.com|terasharelink\.com|4funbox\.com|mirrobox\.com|nephobox\.com|freeterabox\.com|momerybox\.com|tibibox\.com|terabox\.app)/i.test(
      trimmed
    )
  ) {
    const candidate = `https://${trimmed}`;
    return isSafeHttpUrl(candidate) ? candidate : '';
  }
  return '';
}

const TERABOX_HOSTS = [
  'terabox.com',
  '1024terabox.com',
  'teraboxapp.com',
  'teraboxlink.com',
  'terasharelink.com',
  '4funbox.com',
  'mirrobox.com',
  'nephobox.com',
  'freeterabox.com',
  'momerybox.com',
  'tibibox.com',
  'terabox.app',
  '1024tera.com',
  'teraboxshare.com',
];

export function parseTeraboxUrl(rawUrl: string): {
  isTerabox: boolean;
  openUrl: string;
  shareCode: string;
} {
  const normalized = normalizeExternalUrl(rawUrl);
  if (!normalized) return { isTerabox: false, openUrl: '', shareCode: '' };
  try {
    const parsed = new URL(normalized);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const isMatch = TERABOX_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
    if (!isMatch) {
      return { isTerabox: false, openUrl: normalized, shareCode: '' };
    }
    const shareMatch = parsed.pathname.match(/\/s\/([a-zA-Z0-9_\-]+)/);
    const shareCode = shareMatch?.[1] || parsed.searchParams.get('surl') || '';
    return {
      isTerabox: true,
      openUrl: normalized,
      shareCode,
    };
  } catch {
    return { isTerabox: false, openUrl: normalized, shareCode: '' };
  }
}

export function sanitizeEmailInput(raw: string): string {
  return raw
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[،٫]/g, '.')
    .replace(
      /[\s\u0000-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\uFFF0-\uFFFF]/g,
      ''
    );
}

export interface TelegramResolvedMedia {
  resolved: boolean;
  isPublicPost: boolean;
  channel?: string;
  messageId?: string;
  mediaKind?: 'video' | 'audio' | 'pdf' | 'embed' | 'none';
  videoUrl?: string;
  audioUrl?: string;
  documentUrl?: string;
  documentTitle?: string;
  posterUrl?: string;
  embedUrl?: string;
  openUrl: string;
}

const telegramClientCache = new Map<string, Promise<TelegramResolvedMedia | null>>();
const TG_LOCAL_CACHE_KEY = 'zulfi_tg_resolved_cache_v1';
const TG_LOCAL_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

type TelegramLocalCacheMap = Record<
  string,
  { expiresAt: number; payload: TelegramResolvedMedia }
>;

let tgLocalCacheMemory: TelegramLocalCacheMap | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === TG_LOCAL_CACHE_KEY) {
      tgLocalCacheMemory = null;
    }
  });
}

function getTelegramLocalCacheMap(): TelegramLocalCacheMap {
  if (tgLocalCacheMemory) return tgLocalCacheMemory;
  try {
    const raw = localStorage.getItem(TG_LOCAL_CACHE_KEY);
    tgLocalCacheMemory = raw ? (JSON.parse(raw) as TelegramLocalCacheMap) : {};
    return tgLocalCacheMemory;
  } catch {
    tgLocalCacheMemory = {};
    return tgLocalCacheMemory;
  }
}

function readTelegramLocalCache(key: string): TelegramResolvedMedia | null {
  try {
    const parsed = getTelegramLocalCacheMap();
    const entry = parsed[key];
    if (!entry) return null;
    // When offline, still allow returning expired cached resolution so saved offline media works
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return entry.payload;
    }
    if (entry.expiresAt > Date.now()) {
      return entry.payload;
    }
    return null;
  } catch {
    return null;
  }
}

function writeTelegramLocalCache(key: string, payload: TelegramResolvedMedia): void {
  try {
    const parsed = { ...getTelegramLocalCacheMap() };
    const keys = Object.keys(parsed);
    if (keys.length >= 150) {
      delete parsed[keys[0]];
    }
    parsed[key] = {
      expiresAt: Date.now() + TG_LOCAL_CACHE_TTL_MS,
      payload,
    };
    tgLocalCacheMemory = parsed;
    localStorage.setItem(TG_LOCAL_CACHE_KEY, JSON.stringify(parsed));
  } catch {
    // Ignore storage quota errors
  }
}

export function formatTwoPartName(fullName: string): string {
  const cleaned = fullName.trim().replace(/\s+/g, ' ');
  if (!cleaned) return '';
  const words = cleaned.split(' ');
  const compoundPrefixes = new Set(['عبد', 'أبو', 'ابو', 'أبي', 'ابي', 'أم', 'ام', 'ذي', 'ذو']);
  const parts: string[] = [];
  let i = 0;
  while (i < words.length && parts.length < 2) {
    const current = words[i];
    if (compoundPrefixes.has(current) && i + 1 < words.length) {
      parts.push(`${current} ${words[i + 1]}`);
      i += 2;
    } else {
      parts.push(current);
      i += 1;
    }
  }
  return parts.join(' ');
}

const ARABIC_ALPHA_COLLATOR = new Intl.Collator('ar', {
  sensitivity: 'base',
  numeric: true,
});

export function normalizeArabicNameForSort(value: string): string {
  return (value || '')
    .replace(/[\u064B-\u065F\u0670\u0640\u061C\u200B-\u200F\u202A-\u202E\uFEFF]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();
}

export function compareArabicNames(a: string, b: string): number {
  const normA = normalizeArabicNameForSort(a);
  const normB = normalizeArabicNameForSort(b);
  const primary = ARABIC_ALPHA_COLLATOR.compare(normA, normB);
  if (primary !== 0) return primary;
  const secondary = ARABIC_ALPHA_COLLATOR.compare((a || '').trim(), (b || '').trim());
  if (secondary !== 0) return secondary;
  return (a || '').localeCompare(b || '');
}

export function getTelegramStreamProxyUrl(cdnUrl: string): string {
  return `/api/telegram/stream?url=${encodeURIComponent(cdnUrl)}`;
}

export function getDriveStreamProxyUrl(driveId: string): string {
  return `/api/drive/stream?id=${encodeURIComponent(driveId)}`;
}

export function resolveTelegramMediaClient(
  rawUrl: string,
  forceRefresh = false
): Promise<TelegramResolvedMedia | null> {
  const tg = parseTelegramUrl(rawUrl);
  if (!tg.isTelegram || !tg.canEmbed) return Promise.resolve(null);

  const key = tg.openUrl;
  if (!forceRefresh) {
    const existing = telegramClientCache.get(key);
    if (existing) return existing;

    const localCached = readTelegramLocalCache(key);
    if (localCached?.resolved) {
      const p = Promise.resolve(localCached);
      telegramClientCache.set(key, p);
      return p;
    }
  }

  const req = fetch(`/api/telegram/resolve?url=${encodeURIComponent(key)}`)
    .then(async (res) => {
      if (!res.ok) return null;
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) return null;
      return (await res.json()) as TelegramResolvedMedia;
    })
    .then((parsed) => {
      if (!parsed || !parsed.resolved) {
        telegramClientCache.delete(key);
        return readTelegramLocalCache(key) || parsed;
      }
      writeTelegramLocalCache(key, parsed);
      return parsed;
    })
    .catch(() => {
      telegramClientCache.delete(key);
      return readTelegramLocalCache(key);
    });

  telegramClientCache.set(key, req);
  return req;
}

export function parseTelegramUrl(rawUrl: string): {
  isTelegram: boolean;
  canEmbed: boolean;
  embedUrl: string;
  openUrl: string;
} {
  const normalized = normalizeExternalUrl(rawUrl);
  if (!normalized) {
    return { isTelegram: false, canEmbed: false, embedUrl: '', openUrl: '' };
  }
  try {
    const parsed = new URL(normalized);
    const host = parsed.hostname.toLowerCase();
    if (host !== 't.me' && host !== 'www.t.me' && host !== 'telegram.me' && host !== 'www.telegram.me') {
      return { isTelegram: false, canEmbed: false, embedUrl: '', openUrl: normalized };
    }

    const parts = parsed.pathname.split('/').filter(Boolean);
    // Public post: t.me/<channel>/<msgId> or t.me/s/<channel>/<msgId>
    if (parts[0] === 's' && parts.length >= 3 && /^\d+$/.test(parts[2])) {
      const cleanOpen = `https://t.me/${parts[1]}/${parts[2]}`;
      return {
        isTelegram: true,
        canEmbed: true,
        embedUrl: `${cleanOpen}?embed=1`,
        openUrl: cleanOpen,
      };
    }
    if (
      parts.length >= 2 &&
      parts[0] !== 'c' &&
      parts[0] !== 'joinchat' &&
      !parts[0].startsWith('+') &&
      /^\d+$/.test(parts[1])
    ) {
      const cleanOpen = `https://t.me/${parts[0]}/${parts[1]}`;
      return {
        isTelegram: true,
        canEmbed: true,
        embedUrl: `${cleanOpen}?embed=1`,
        openUrl: cleanOpen,
      };
    }

    return {
      isTelegram: true,
      canEmbed: false,
      embedUrl: '',
      openUrl: normalized,
    };
  } catch {
    return { isTelegram: false, canEmbed: false, embedUrl: '', openUrl: normalized };
  }
}

function normalizeDropboxRawUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.hostname.toLowerCase().includes('dropbox.com')) return rawUrl;
    parsed.searchParams.delete('dl');
    parsed.searchParams.set('raw', '1');
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

function extractGoogleDriveFileId(rawUrl: string): string | null {
  try {
    const parsed = new URL(normalizeExternalUrl(rawUrl));
    if (!parsed.hostname.includes('drive.google.com')) return null;
    const match = parsed.pathname.match(/\/file\/d\/([^/]+)/);
    if (match?.[1]) return match[1];
    return parsed.searchParams.get('id');
  } catch {
    return null;
  }
}

function normalizeGoogleDocsEmbedUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.hostname.toLowerCase().includes('docs.google.com')) return null;
    if (parsed.pathname.includes('/presentation/')) {
      return rawUrl.replace(/\/(edit|view|pub).*$/i, '/embed');
    }
    if (parsed.pathname.includes('/document/') || parsed.pathname.includes('/spreadsheets/')) {
      return rawUrl.replace(/\/(edit|view).*$/i, '/preview');
    }
    return rawUrl;
  } catch {
    return null;
  }
}

export function getEmbedVideoInfo(rawUrl: string): {
  kind: 'iframe' | 'video' | 'telegram-embed' | 'telegram-link' | 'terabox' | 'link';
  src: string;
  openUrl: string;
} {
  const normalized = normalizeDropboxRawUrl(normalizeExternalUrl(rawUrl));
  if (!normalized) return { kind: 'link', src: '', openUrl: '' };

  const terabox = parseTeraboxUrl(normalized);
  if (terabox.isTerabox) {
    return { kind: 'terabox', src: terabox.openUrl, openUrl: terabox.openUrl };
  }

  const tg = parseTelegramUrl(normalized);
  if (tg.isTelegram) {
    return tg.canEmbed
      ? { kind: 'telegram-embed', src: tg.embedUrl, openUrl: tg.openUrl }
      : { kind: 'telegram-link', src: tg.openUrl, openUrl: tg.openUrl };
  }

  const driveId = extractGoogleDriveFileId(normalized);
  if (driveId) {
    return {
      kind: 'iframe',
      src: `https://drive.google.com/file/d/${driveId}/preview`,
      openUrl: normalized,
    };
  }

  try {
    const parsed = new URL(normalized);
    const host = parsed.hostname.toLowerCase();
    if (host.includes('youtube.com') || host.includes('youtu.be')) {
      let videoId = '';
      if (host.includes('youtu.be')) {
        videoId = parsed.pathname.replace('/', '');
      } else if (parsed.pathname.includes('/embed/')) {
        videoId = parsed.pathname.split('/embed/')[1]?.split('/')[0] || '';
      } else if (parsed.pathname.includes('/live/')) {
        videoId = parsed.pathname.split('/live/')[1]?.split('/')[0] || '';
      } else {
        videoId = parsed.searchParams.get('v') || '';
      }
      if (videoId) {
        return { kind: 'iframe', src: `https://www.youtube.com/embed/${videoId}`, openUrl: normalized };
      }
    }
    if (host.includes('vimeo.com')) {
      const id = parsed.pathname.split('/').filter(Boolean).pop();
      if (id) {
        return { kind: 'iframe', src: `https://player.vimeo.com/video/${id}`, openUrl: normalized };
      }
    }
    if (/\.(mp4|webm|ogg|m4v)(\?.*)?$/i.test(parsed.pathname) || parsed.searchParams.get('raw') === '1') {
      return { kind: 'video', src: normalized, openUrl: normalized };
    }
    return { kind: 'link', src: normalized, openUrl: normalized };
  } catch {
    return { kind: 'link', src: normalized, openUrl: normalized };
  }
}

export function getMaterialTypeLabel(type: string): string {
  switch (type) {
    case 'pdf':
      return 'مذكرة PDF';
    case 'slides':
      return 'عرض تقديمي';
    case 'audio':
      return 'تسجيل صوتي';
    default:
      return 'ملخص ومراجع';
  }
}

export interface AudioUrlInfo {
  kind: 'audio' | 'drive' | 'telegram-embed' | 'telegram-link' | 'terabox';
  streamUrl: string;
  downloadUrl: string;
  embedUrl: string;
  isDriveIframe: boolean;
  drivePreviewUrl: string;
  driveId?: string;
}

export function getAudioUrlInfo(rawUrl: string): AudioUrlInfo {
  const normalized = normalizeDropboxRawUrl(normalizeExternalUrl(rawUrl));
  const terabox = parseTeraboxUrl(normalized);
  if (terabox.isTerabox) {
    return {
      kind: 'terabox',
      streamUrl: '',
      downloadUrl: terabox.openUrl,
      embedUrl: '',
      isDriveIframe: false,
      drivePreviewUrl: '',
    };
  }
  const driveId = extractGoogleDriveFileId(normalized);
  if (driveId) {
    const preview = `https://drive.google.com/file/d/${driveId}/preview`;
    const download = `https://drive.google.com/uc?export=download&id=${driveId}`;
    return {
      kind: 'drive',
      streamUrl: download,
      downloadUrl: download,
      embedUrl: preview,
      isDriveIframe: true,
      drivePreviewUrl: preview,
      driveId,
    };
  }

  const tg = parseTelegramUrl(normalized);
  if (tg.isTelegram) {
    return {
      kind: tg.canEmbed ? 'telegram-embed' : 'telegram-link',
      streamUrl: '',
      downloadUrl: tg.openUrl,
      embedUrl: tg.embedUrl,
      isDriveIframe: false,
      drivePreviewUrl: '',
    };
  }

  return {
    kind: 'audio',
    streamUrl: normalized,
    downloadUrl: normalized,
    embedUrl: '',
    isDriveIframe: false,
    drivePreviewUrl: '',
  };
}

export function getPdfUrlInfo(rawUrl: string): {
  embedUrl: string;
  downloadUrl: string;
  originalUrl: string;
  isTelegramPrivate: boolean;
  isTelegramEmbed: boolean;
  isTerabox?: boolean;
} {
  const normalized = normalizeDropboxRawUrl(normalizeExternalUrl(rawUrl));
  const terabox = parseTeraboxUrl(normalized);
  if (terabox.isTerabox) {
    return {
      embedUrl: '',
      downloadUrl: terabox.openUrl,
      originalUrl: terabox.openUrl,
      isTelegramPrivate: false,
      isTelegramEmbed: false,
      isTerabox: true,
    };
  }
  const driveId = extractGoogleDriveFileId(normalized);
  if (driveId) {
    return {
      embedUrl: `https://drive.google.com/file/d/${driveId}/preview`,
      downloadUrl: `https://drive.google.com/uc?export=download&id=${driveId}`,
      originalUrl: normalized,
      isTelegramPrivate: false,
      isTelegramEmbed: false,
    };
  }

  const docsEmbed = normalizeGoogleDocsEmbedUrl(normalized);
  if (docsEmbed) {
    return {
      embedUrl: docsEmbed,
      downloadUrl: normalized,
      originalUrl: normalized,
      isTelegramPrivate: false,
      isTelegramEmbed: false,
    };
  }

  const tg = parseTelegramUrl(normalized);
  if (tg.isTelegram) {
    return {
      embedUrl: tg.canEmbed ? tg.embedUrl : '',
      downloadUrl: tg.openUrl,
      originalUrl: tg.openUrl,
      isTelegramPrivate: !tg.canEmbed,
      isTelegramEmbed: tg.canEmbed,
    };
  }

  if (/\.pdf(\?.*)?$/i.test(normalized)) {
    return {
      embedUrl: `https://docs.google.com/gview?embedded=true&url=${encodeURIComponent(normalized)}`,
      downloadUrl: normalized,
      originalUrl: normalized,
      isTelegramPrivate: false,
      isTelegramEmbed: false,
    };
  }
  return {
    embedUrl: normalized,
    downloadUrl: normalized,
    originalUrl: normalized,
    isTelegramPrivate: false,
    isTelegramEmbed: false,
  };
}
