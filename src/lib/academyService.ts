import {
  collection,
  deleteDoc,
  doc,
  documentId,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  auth,
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
  handleFirestoreError,
  OperationType,
  sha256Hex,
} from './firebase';
import { invalidateCohortCatalog } from './offlineMedia';
import {
  compareArabicNames,
  isSafeHttpUrl,
  normalizeExternalUrl,
  sanitizeEmailInput,
} from './scheduleUtils';
import {
  FIELD_LIMITS,
  type AcademyAnnouncement,
  type AcademySocialSettings,
  type AdminEmailEntry,
  type AdminRecord,
  type AdminRole,
  type Cohort,
  type CohortLevelSchedulesMap,
  type CohortNotificationConfig,
  type CohortNotificationMeta,
  type Lecture,
  type LectureMaterial,
  type LevelScheduleSlot,
  type LevelWeeklySchedule,
  type PreEnrolledStudent,
  type PushSubscriptionRecord,
  type Quiz,
  type QuizQuestion,
  type QuizSubmission,
  type StudentProfile,
  type SubjectName,
  type UserSyncState,
} from '../types/academy';

function clampString(val: string, max: number): string {
  return val.trim().slice(0, max);
}

function clampPhone(val?: string): string {
  return (val || '').trim().slice(0, FIELD_LIMITS.phoneMax);
}

const COHORT_LEVELS_MARKER = '[[ZULFI_LEVELS]]';
const LECTURE_LEVEL_MARKER = '[[ZULFI_LEVEL]]';
const SCHEDULE_META_TITLE = '__ZULFI_LEVEL_SCHEDULES__';
const LEVEL_SCHEDULES_MARKER = '[[ZULFI_LEVEL_SCHEDULES]]';
const NOTIF_META_TITLE = '__ZULFI_NOTIF_META__';
const NOTIF_META_MARKER = '[[ZULFI_NOTIF_META]]';

const cohortSchedulesCache = new Map<string, CohortLevelSchedulesMap>();
const cohortScheduleDocIds = new Map<string, string>();
const cohortNotifMetaCache = new Map<string, CohortNotificationMeta>();
const cohortNotifDocIds = new Map<string, string>();

function makeScheduleDocId(cohortId: string): string {
  const safe = cohortId.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `sched_${safe}`.slice(0, FIELD_LIMITS.maxIdLength);
}

function makeNotifMetaDocId(cohortId: string): string {
  const safe = cohortId.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `notif_${safe}`.slice(0, FIELD_LIMITS.maxIdLength);
}

function isScheduleMetaLecture(data: Pick<Lecture, 'title' | 'summary'>): boolean {
  return (
    data.title === SCHEDULE_META_TITLE ||
    String(data.summary || '').startsWith(LEVEL_SCHEDULES_MARKER)
  );
}

function isNotifMetaLecture(data: Pick<Lecture, 'title' | 'summary'>): boolean {
  return (
    data.title === NOTIF_META_TITLE ||
    String(data.summary || '').startsWith(NOTIF_META_MARKER)
  );
}

function unpackCohortNotifMeta(rawSummary: string | undefined, cohortId: string): CohortNotificationMeta {
  const raw = String(rawSummary || '');
  const idx = raw.indexOf(NOTIF_META_MARKER);
  if (idx === -1) return { config: {}, announcements: [], sentRefs: [] };
  const payload = raw.slice(idx + NOTIF_META_MARKER.length).trim();
  try {
    const parsed = JSON.parse(payload) as {
      c?: { n?: string; tc?: string; tu?: string };
      a?: Array<{ i?: string; t?: string; b?: string; u?: string; d?: string }>;
      s?: unknown;
    };
    const config: CohortNotificationConfig = {};
    if (parsed?.c?.n && typeof parsed.c.n === 'string') config.ntfyTopic = parsed.c.n.trim();
    if (parsed?.c?.tc && typeof parsed.c.tc === 'string') config.telegramChatId = parsed.c.tc.trim();
    if (parsed?.c?.tu && typeof parsed.c.tu === 'string') config.telegramInviteUrl = parsed.c.tu.trim();

    const announcements: AcademyAnnouncement[] = Array.isArray(parsed?.a)
      ? parsed.a
          .filter((item) => item && typeof item.t === 'string' && typeof item.b === 'string')
          .map((item, i) => ({
            id: String(item.i || `ann_${i}`),
            cohortId,
            title: String(item.t || '').slice(0, 120),
            body: String(item.b || '').slice(0, 320),
            url: typeof item.u === 'string' && item.u.startsWith('/') ? item.u : '/#/',
            createdAt: String(item.d || new Date().toISOString()),
          }))
      : [];

    const sentRefs: string[] = Array.isArray(parsed?.s)
      ? parsed.s
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .slice(0, 35)
      : [];

    return { config, announcements, sentRefs };
  } catch {
    return { config: {}, announcements: [], sentRefs: [] };
  }
}

function packCohortNotifMeta(meta: CohortNotificationMeta): string {
  const c: { n?: string; tc?: string; tu?: string } = {};
  if (meta.config.ntfyTopic?.trim()) c.n = meta.config.ntfyTopic.trim().slice(0, 80);
  if (meta.config.telegramChatId?.trim()) c.tc = meta.config.telegramChatId.trim().slice(0, 100);
  if (meta.config.telegramInviteUrl?.trim()) c.tu = meta.config.telegramInviteUrl.trim().slice(0, 200);

  let announcements = [...(meta.announcements || [])].slice(0, 20);
  let sentRefs = Array.from(
    new Set(
      (meta.sentRefs || [])
        .map((k) => (typeof k === 'string' ? k.trim().slice(0, 80) : ''))
        .filter(Boolean)
    )
  ).slice(0, 35);

  const buildEncoded = (items: AcademyAnnouncement[], refs: string[]) => {
    const a = items.map((item) => ({
      i: item.id.slice(0, 40),
      t: item.title.slice(0, 120),
      b: item.body.slice(0, 320),
      u: item.url.startsWith('/') ? item.url.slice(0, 120) : '/#/',
      d: item.createdAt.slice(0, 40),
    }));
    const payload: Record<string, unknown> = { c, a };
    if (refs.length > 0) {
      payload.s = refs;
    }
    return `${NOTIF_META_MARKER}${JSON.stringify(payload)}`;
  };

  let encoded = buildEncoded(announcements, sentRefs);
  while (encoded.length > FIELD_LIMITS.summaryMax && (announcements.length > 0 || sentRefs.length > 5)) {
    if (announcements.length > 5) {
      announcements = announcements.slice(0, announcements.length - 1);
    } else if (sentRefs.length > 5) {
      sentRefs = sentRefs.slice(0, sentRefs.length - 1);
    } else {
      announcements = announcements.slice(0, announcements.length - 1);
    }
    encoded = buildEncoded(announcements, sentRefs);
  }
  return encoded;
}

function normalizeScheduleSlots(rawSlots: unknown): LevelScheduleSlot[] {
  if (!Array.isArray(rawSlots)) return [];
  const result: LevelScheduleSlot[] = [];
  for (const item of rawSlots) {
    if (Array.isArray(item)) {
      const day = clampString(String(item[0] || ''), 30);
      const label = clampString(String(item[1] || ''), 120);
      const time = clampString(String(item[2] || ''), 30);
      if (day && label) {
        result.push({ day, label, ...(time ? { time } : {}) });
      }
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const day = clampString(String(rec.day ?? rec.d ?? ''), 30);
      const label = clampString(String(rec.label ?? rec.s ?? ''), 120);
      const time = clampString(String(rec.time ?? rec.t ?? ''), 30);
      if (day && label) {
        result.push({ day, label, ...(time ? { time } : {}) });
      }
    }
  }
  return result;
}

function unpackLevelSchedulesSummary(rawSummary: string | undefined): CohortLevelSchedulesMap {
  const raw = String(rawSummary || '');
  const idx = raw.indexOf(LEVEL_SCHEDULES_MARKER);
  if (idx === -1) return {};
  const payload = raw.slice(idx + LEVEL_SCHEDULES_MARKER.length).trim();
  try {
    const parsed = JSON.parse(payload) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: CohortLevelSchedulesMap = {};
    for (const [lvlKey, val] of Object.entries(parsed)) {
      const cleanLevel = clampString(lvlKey, FIELD_LIMITS.termLabelMax);
      if (!cleanLevel || !val || typeof val !== 'object') continue;
      const obj = val as Record<string, unknown>;
      const lectureItems = normalizeScheduleSlots(obj.l ?? obj.lectureItems);
      const quizItems = normalizeScheduleSlots(obj.q ?? obj.quizItems);
      if (lectureItems.length > 0 || quizItems.length > 0) {
        out[cleanLevel] = { lectureItems, quizItems };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function packLevelSchedulesSummary(map: CohortLevelSchedulesMap): string {
  const compact: Record<string, { l?: Array<[string, string, string?]>; q?: Array<[string, string, string?]> }> = {};
  for (const [lvl, sched] of Object.entries(map)) {
    const cleanLevel = clampString(lvl, FIELD_LIMITS.termLabelMax);
    if (!cleanLevel || !sched) continue;
    const l = (sched.lectureItems || [])
      .filter((i) => i.day.trim() && i.label.trim())
      .map((i): [string, string, string?] =>
        i.time?.trim()
          ? [i.day.trim(), i.label.trim(), i.time.trim()]
          : [i.day.trim(), i.label.trim()]
      );
    const q = (sched.quizItems || [])
      .filter((i) => i.day.trim() && i.label.trim())
      .map((i): [string, string, string?] =>
        i.time?.trim()
          ? [i.day.trim(), i.label.trim(), i.time.trim()]
          : [i.day.trim(), i.label.trim()]
      );
    if (l.length > 0 || q.length > 0) {
      compact[cleanLevel] = {
        ...(l.length > 0 ? { l } : {}),
        ...(q.length > 0 ? { q } : {}),
      };
    }
  }
  const encoded = `${LEVEL_SCHEDULES_MARKER}${JSON.stringify(compact)}`;
  if (encoded.length > FIELD_LIMITS.summaryMax) {
    throw new Error('تجاوزت بيانات الجداول الأسبوعية للدفعة الحد الأقصى المسموح به.');
  }
  return encoded;
}

export function getCachedCohortLevelSchedules(cohortId: string): CohortLevelSchedulesMap {
  if (!cohortId) return {};
  return cohortSchedulesCache.get(cohortId) || {};
}

export function getCachedCohortNotificationMeta(cohortId: string): CohortNotificationMeta {
  if (!cohortId) return { config: {}, announcements: [] };
  return cohortNotifMetaCache.get(cohortId) || { config: {}, announcements: [] };
}

export function getAllCachedCohortNotificationMetas(): Record<string, CohortNotificationMeta> {
  const out: Record<string, CohortNotificationMeta> = {};
  cohortNotifMetaCache.forEach((val, key) => {
    out[key] = val;
  });
  return out;
}

export function getAllCachedLevelSchedules(): Record<string, CohortLevelSchedulesMap> {
  const out: Record<string, CohortLevelSchedulesMap> = {};
  cohortSchedulesCache.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

function normalizeLevelsList(levels: string[] | undefined, activeLevel: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of levels || []) {
    const clean = clampString(String(raw || ''), FIELD_LIMITS.termLabelMax);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      result.push(clean);
    }
  }
  const cleanActive = clampString(activeLevel || '', FIELD_LIMITS.termLabelMax);
  if (cleanActive && !seen.has(cleanActive)) {
    result.push(cleanActive);
  }
  return result;
}

export function getCohortLevels(cohort?: Pick<Cohort, 'termLabel' | 'levels'> | null): string[] {
  if (!cohort) return [];
  return normalizeLevelsList(cohort.levels, cohort.termLabel || '');
}

export function resolveLectureLevel(
  lecture?: Pick<Lecture, 'levelName'> | null,
  cohort?: Pick<Cohort, 'termLabel' | 'levels'> | null
): string {
  const explicit = (lecture?.levelName || '').trim();
  if (explicit) return explicit;
  const levels = getCohortLevels(cohort);
  return levels[0] || (cohort?.termLabel || '').trim();
}

function unpackCohortDescription(
  rawDesc: string | undefined,
  termLabel: string
): { description: string; levels: string[] } {
  const raw = String(rawDesc || '');
  const idx = raw.indexOf(COHORT_LEVELS_MARKER);
  if (idx === -1) {
    return {
      description: raw.trim(),
      levels: normalizeLevelsList(undefined, termLabel),
    };
  }
  const visible = raw.slice(0, idx).trim();
  const payload = raw.slice(idx + COHORT_LEVELS_MARKER.length).trim();
  let parsed: string[] = [];
  try {
    const json = JSON.parse(payload);
    if (Array.isArray(json)) {
      parsed = json.filter((item): item is string => typeof item === 'string');
    }
  } catch {
    parsed = [];
  }
  return {
    description: visible,
    levels: normalizeLevelsList(parsed, termLabel),
  };
}

function packCohortDescription(
  visibleDesc: string,
  levels: string[] | undefined,
  activeLevel: string
): string {
  const cleanVisible = (visibleDesc || '').replace(/\[\[ZULFI_LEVELS\]\][\s\S]*$/g, '').trim();
  const normalizedLevels = normalizeLevelsList(levels, activeLevel);
  if (normalizedLevels.length <= 1 && (!levels || levels.length <= 1)) {
    return clampString(cleanVisible, FIELD_LIMITS.cohortDescMax);
  }
  const suffix = `${COHORT_LEVELS_MARKER}${JSON.stringify(normalizedLevels)}`;
  if (suffix.length >= FIELD_LIMITS.cohortDescMax) {
    throw new Error('تجاوزت أسماء المستويات الحد المسموح به للوصف.');
  }
  const separator = cleanVisible ? '\n' : '';
  const maxVisibleLen = Math.max(0, FIELD_LIMITS.cohortDescMax - suffix.length - separator.length);
  const clippedVisible = cleanVisible.slice(0, maxVisibleLen).trim();
  return clippedVisible ? `${clippedVisible}\n${suffix}` : suffix;
}

function hydrateCohortDoc(id: string, data: Omit<Cohort, 'id'>): Cohort {
  const { description, levels } = unpackCohortDescription(data.description, data.termLabel || '');
  return {
    ...data,
    id,
    description,
    levels,
  };
}

function unpackLectureSummary(rawSummary: string | undefined): {
  summary: string;
  levelName?: string;
} {
  const raw = String(rawSummary || '');
  const idx = raw.indexOf(LECTURE_LEVEL_MARKER);
  if (idx === -1) {
    return { summary: raw };
  }
  const visible = raw.slice(0, idx).trim();
  const levelName = raw.slice(idx + LECTURE_LEVEL_MARKER.length).trim();
  return {
    summary: visible,
    levelName: levelName || undefined,
  };
}

function packLectureSummary(visibleSummary: string, levelName?: string): string {
  const cleanVisible = (visibleSummary || '').replace(/\[\[ZULFI_LEVEL\]\][\s\S]*$/g, '').trim();
  const cleanLevel = clampString(levelName || '', FIELD_LIMITS.termLabelMax);
  if (!cleanLevel) {
    return clampString(cleanVisible, FIELD_LIMITS.summaryMax);
  }
  const suffix = `${LECTURE_LEVEL_MARKER}${cleanLevel}`;
  const separator = cleanVisible ? '\n' : '';
  const maxVisibleLen = Math.max(0, FIELD_LIMITS.summaryMax - suffix.length - separator.length);
  const clippedVisible = cleanVisible.slice(0, maxVisibleLen).trim();
  return clippedVisible ? `${clippedVisible}\n${suffix}` : suffix;
}

function hydrateLectureDoc(id: string, data: Omit<Lecture, 'id'>): Lecture {
  const { summary, levelName } = unpackLectureSummary(data.summary);
  return {
    ...data,
    id,
    summary,
    levelName,
  };
}

function extractErrorSearchString(error: unknown): string {
  const parts: string[] = [];
  const code = (error as { code?: unknown })?.code;
  if (typeof code === 'string' && code) parts.push(code);
  const rawMsg = error instanceof Error ? error.message : String(error ?? '');
  if (rawMsg) {
    parts.push(rawMsg);
    if (rawMsg.startsWith('{')) {
      try {
        const parsed = JSON.parse(rawMsg) as { error?: unknown };
        if (typeof parsed?.error === 'string' && parsed.error) {
          parts.push(parsed.error);
        }
      } catch {
        // Ignore JSON parse errors
      }
    }
  }
  return parts.join(' ').toLowerCase();
}

export function isPermissionDeniedError(error: unknown): boolean {
  const text = extractErrorSearchString(error);
  return (
    text.includes('permission-denied') ||
    text.includes('permission_denied') ||
    text.includes('missing or insufficient permissions')
  );
}

export function isQuotaExceededError(error: unknown): boolean {
  const text = extractErrorSearchString(error);
  return (
    text.includes('resource-exhausted') ||
    text.includes('resource_exhausted') ||
    text.includes('quota exceeded') ||
    text.includes('quota_exceeded')
  );
}

export function isTransientFirestoreError(error: unknown): boolean {
  if (isPermissionDeniedError(error) || isQuotaExceededError(error)) {
    return false;
  }
  const text = extractErrorSearchString(error);
  return (
    text.includes('unavailable') ||
    text.includes('deadline-exceeded') ||
    text.includes('deadline_exceeded') ||
    text.includes('aborted') ||
    text.includes('cancelled') ||
    text.includes('canceled') ||
    text.includes('internal') ||
    text.includes('failed to fetch') ||
    text.includes('network') ||
    text.includes('timeout') ||
    text.includes('client is offline')
  );
}

export function getFriendlyFirestoreErrorMessage(error: unknown, fallback: string): string {
  if (isQuotaExceededError(error)) {
    return 'تشهد المنصة ضغطاً كبيراً حالياً وتم بلوغ الحد اليومي المؤقت للطلبات. يرجى المحاولة لاحقاً.';
  }
  if (isPermissionDeniedError(error)) {
    return 'تعذر إتمام الطلب: قد تكون صلاحية الإجراء منتهية أو الحساب الحالي لا يملك صلاحية العرض.';
  }
  const text = extractErrorSearchString(error);
  if (text.includes('unauthenticated')) {
    return 'انتهت جلسة تسجيل الدخول. يرجى تحديث الصفحة أو إعادة تسجيل الدخول.';
  }
  if (text.includes('requires an index') || text.includes('failed-precondition')) {
    return 'تعذر تنفيذ الاستعلام في قاعدة البيانات (يتطلب تهيئة فهرس أو تحديث التخزين المحلي بالمتصفح).';
  }
  if (text.includes('quota') && text.includes('indexeddb')) {
    return 'مساحة التخزين المحلي في المتصفح ممتلئة. يُنصح بإعادة تحميل الصفحة أو مسح بيانات الموقع المؤقتة.';
  }
  if (isTransientFirestoreError(error)) {
    return 'تعذر الاتصال بالخادم حالياً بسبب ضغط الشبكة أو حجم البيانات أو ضعف الإنترنت. يرجى المحاولة مرة أخرى.';
  }
  return fallback;
}

async function withFirestoreRetry<T>(operation: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt >= maxRetries || !isTransientFirestoreError(error)) {
        throw error;
      }
      const backoffMs = 250 * 2 ** attempt + Math.floor(Math.random() * 350);
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }
  throw lastError;
}

// --- In-Memory Request Deduplication & Short TTL Cache ---
const memoryCache = new Map<string, { value: unknown; expiresAt: number }>();
const inFlightReads = new Map<string, Promise<unknown>>();

const MEMORY_CACHE_SHORT_MS = 3 * 60_000;
const MEMORY_CACHE_CATALOG_MS = 10 * 60_000;
const SOCIAL_SETTINGS_CACHE_KEY = 'zulfi_social_settings_v1';
const SOCIAL_SETTINGS_TTL_MS = 30 * 60_000;

async function cachedRead<T>(
  key: string,
  ttlMs: number,
  fetcher: () => Promise<T>,
  forceRefresh = false
): Promise<T> {
  if (!forceRefresh) {
    const cached = memoryCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value as T;
    }
  }

  const inflight = inFlightReads.get(key);
  if (inflight) {
    return inflight as Promise<T>;
  }

  const promise = (async () => {
    const result = await fetcher();
    memoryCache.set(key, { value: result, expiresAt: Date.now() + ttlMs });
    return result;
  })();

  inFlightReads.set(key, promise);
  try {
    return await promise;
  } finally {
    inFlightReads.delete(key);
  }
}

function invalidateMemoryPrefix(prefix: string): void {
  for (const key of Array.from(memoryCache.keys())) {
    if (key.startsWith(prefix)) {
      memoryCache.delete(key);
    }
  }
}

function patchMemoryArrayPrefix<T>(prefix: string, updater: (items: T[]) => T[]): void {
  for (const [key, entry] of Array.from(memoryCache.entries())) {
    if (key.startsWith(prefix) && Array.isArray(entry.value)) {
      memoryCache.set(key, {
        value: updater(entry.value as T[]),
        expiresAt: entry.expiresAt,
      });
    }
  }
}

function sortLecturesList(items: Lecture[]): Lecture[] {
  return [...items].sort(
    (a, b) => a.orderIndex - b.orderIndex || a.releaseAt.localeCompare(b.releaseAt)
  );
}

export function clearAcademyMemoryCache(): void {
  memoryCache.clear();
  inFlightReads.clear();
}

async function fetchAllCollectionDocsPaginated<T>(
  collectionName: string,
  pageSize = 500,
  maxDocs = 50000
): Promise<Array<T & { id: string }>> {
  const results: Array<T & { id: string }> = [];
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;

  while (results.length < maxDocs) {
    const remaining = maxDocs - results.length;
    const batchLimit = Math.min(pageSize, remaining);
    const q: Query<DocumentData> = cursor
      ? query(
          collection(db, collectionName),
          orderBy(documentId()),
          startAfter(cursor),
          limit(batchLimit)
        )
      : query(collection(db, collectionName), orderBy(documentId()), limit(batchLimit));

    const snap: QuerySnapshot<DocumentData> = await withFirestoreRetry(() => getDocs(q));
    if (snap.empty) break;

    for (const d of snap.docs) {
      results.push({ id: d.id, ...(d.data() as T) });
    }

    if (snap.docs.length < batchLimit) break;
    cursor = snap.docs[snap.docs.length - 1];
  }

  return results;
}

async function fetchCohortCollectionDocsPaginated<T>(
  collectionName: string,
  cohortId: string,
  pageSize = 500,
  maxDocs = 50000
): Promise<Array<T & { id: string }>> {
  const results: Array<T & { id: string }> = [];
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;

  while (results.length < maxDocs) {
    const remaining = maxDocs - results.length;
    const batchLimit = Math.min(pageSize, remaining);
    const q: Query<DocumentData> = cursor
      ? query(
          collection(db, collectionName),
          where('cohortId', '==', cohortId),
          startAfter(cursor),
          limit(batchLimit)
        )
      : query(
          collection(db, collectionName),
          where('cohortId', '==', cohortId),
          limit(batchLimit)
        );

    const snap: QuerySnapshot<DocumentData> = await withFirestoreRetry(() => getDocs(q));
    if (snap.empty) break;

    for (const d of snap.docs) {
      results.push({ id: d.id, ...(d.data() as T) });
    }

    if (snap.docs.length < batchLimit) break;
    cursor = snap.docs[snap.docs.length - 1];
  }

  return results;
}

export function extractAdminDisplayInfo(
  entry: Pick<AdminEmailEntry, 'name' | 'note'>,
  matchingAdmin?: Pick<AdminRecord, 'name'> | null
): { name: string; note: string } {
  const explicitName = (entry.name || '').trim();
  const explicitNote = (entry.note || '').trim();
  if (explicitName) {
    return { name: explicitName, note: explicitNote };
  }
  if (explicitNote.includes(' | ')) {
    const [firstPart, ...restParts] = explicitNote.split(' | ');
    const parsedName = firstPart.trim();
    const parsedNote = restParts.join(' | ').trim();
    if (parsedName) {
      return { name: parsedName, note: parsedNote };
    }
  }
  const fallbackAdminName = (matchingAdmin?.name || '').trim();
  if (fallbackAdminName && fallbackAdminName !== 'مشرف الأكاديمية') {
    return { name: fallbackAdminName, note: explicitNote };
  }
  return { name: '', note: explicitNote };
}

function packAdminNoteFallback(name: string, note: string): string {
  const cleanName = clampString(name, 70);
  const cleanNote = clampString(note, 60);
  if (cleanName && cleanNote) {
    return clampString(`${cleanName} | ${cleanNote}`, 120);
  }
  if (cleanName) {
    return clampString(`${cleanName} | `, 120);
  }
  return clampString(cleanNote, 120);
}

export interface ResolvedAdminContext {
  isAdmin: boolean;
  permissionDenied: boolean;
  passwordHash: string | null;
  adminName: string | null;
  role: AdminRole;
  assignedRangeStart?: number;
  assignedRangeEnd?: number;
  assignedCohortId?: string;
}

export async function resolveAdminContext(
  uid: string,
  email?: string | null,
  forceRefresh = false
): Promise<ResolvedAdminContext> {
  const normalizedEmail = email?.trim().toLowerCase() || '';
  return cachedRead(
    `adminCtx:${uid}:${normalizedEmail}`,
    MEMORY_CACHE_CATALOG_MS,
    async () => {
      const isBootstrapped = normalizedEmail === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();
      let permissionDenied = false;

      const [emailSnap, adminSnap] = await Promise.all([
        normalizedEmail && !isBootstrapped
          ? withFirestoreRetry(() => getDoc(doc(db, 'adminEmails', normalizedEmail))).catch((error) => {
              if (isPermissionDeniedError(error)) {
                permissionDenied = true;
              }
              return null;
            })
          : Promise.resolve(null),
        withFirestoreRetry(() => getDoc(doc(db, 'admins', uid))).catch((error) => {
          if (isPermissionDeniedError(error)) {
            permissionDenied = true;
          }
          return null;
        }),
      ]);

      const emailExists = Boolean(emailSnap && emailSnap.exists());
      const adminExists = Boolean(adminSnap && adminSnap.exists());
      const isAdmin = isBootstrapped || emailExists || adminExists;

      const emailData = emailExists ? (emailSnap!.data() as Omit<AdminEmailEntry, 'id'>) : null;
      const adminData = adminExists ? (adminSnap!.data() as Omit<AdminRecord, 'id'>) : null;

      const passwordHash = emailData?.passwordHash || adminData?.passwordHash || null;
      const displayInfo = emailData ? extractAdminDisplayInfo(emailData, adminData) : null;
      const rawAdminName = (displayInfo?.name || adminData?.name || '').trim();
      const adminName = rawAdminName && rawAdminName !== 'مشرف الأكاديمية' ? rawAdminName : null;

      const role: AdminRole = isBootstrapped
        ? 'primary'
        : emailData?.role === 'supervisor' || adminData?.role === 'supervisor'
        ? 'supervisor'
        : 'primary';

      const assignedRangeStart =
        typeof emailData?.assignedRangeStart === 'number'
          ? emailData.assignedRangeStart
          : typeof adminData?.assignedRangeStart === 'number'
          ? adminData.assignedRangeStart
          : undefined;
      const assignedRangeEnd =
        typeof emailData?.assignedRangeEnd === 'number'
          ? emailData.assignedRangeEnd
          : typeof adminData?.assignedRangeEnd === 'number'
          ? adminData.assignedRangeEnd
          : undefined;
      const assignedCohortId =
        (emailData?.assignedCohortId || adminData?.assignedCohortId || '').trim() || undefined;

      return {
        isAdmin,
        permissionDenied: isAdmin ? false : permissionDenied,
        passwordHash,
        adminName,
        role,
        ...(assignedRangeStart !== undefined ? { assignedRangeStart } : {}),
        ...(assignedRangeEnd !== undefined ? { assignedRangeEnd } : {}),
        ...(assignedCohortId ? { assignedCohortId } : {}),
      };
    },
    forceRefresh
  );
}

export async function checkAdminAccess(
  uid: string,
  email?: string | null
): Promise<{ isAdmin: boolean; permissionDenied: boolean }> {
  const res = await resolveAdminContext(uid, email);
  return { isAdmin: res.isAdmin, permissionDenied: res.permissionDenied };
}

export async function checkIsAdmin(uid: string, email?: string | null): Promise<boolean> {
  const res = await resolveAdminContext(uid, email);
  return res.isAdmin;
}

export async function getAdminPasswordHash(uid: string, email?: string | null): Promise<string | null> {
  const res = await resolveAdminContext(uid, email);
  return res.passwordHash;
}

export async function saveAdminOwnPassword(input: {
  uid: string;
  email: string;
  name: string;
  plainPassword: string;
}): Promise<string> {
  const normalizedEmail = input.email.trim().toLowerCase();
  const passwordHash = await sha256Hex(input.plainPassword.trim());
  const rawName = (input.name || '').trim();
  const safeName = clampString(
    rawName.length >= 2 ? rawName : 'مشرف الأكاديمية',
    FIELD_LIMITS.studentNameMax
  );
  const adminRef = doc(db, 'admins', input.uid);
  try {
    const existingAdmin = await getDoc(adminRef);
    if (existingAdmin.exists()) {
      await updateDoc(adminRef, {
        email: clampString(normalizedEmail, FIELD_LIMITS.emailMax),
        name: safeName,
        passwordHash,
        updatedAt: serverTimestamp(),
      });
    } else {
      const isBootstrapped = normalizedEmail === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();
      let emailData: Partial<AdminEmailEntry> | null = null;
      if (!isBootstrapped) {
        const emailSnap = await getDoc(doc(db, 'adminEmails', normalizedEmail)).catch(() => null);
        if (emailSnap?.exists()) {
          emailData = emailSnap.data() as Partial<AdminEmailEntry>;
        }
      }
      await setDoc(adminRef, {
        uid: input.uid,
        email: clampString(normalizedEmail, FIELD_LIMITS.emailMax),
        name: safeName,
        passwordHash,
        role: isBootstrapped ? 'primary' : emailData?.role === 'supervisor' ? 'supervisor' : 'primary',
        ...(typeof emailData?.assignedRangeStart === 'number'
          ? { assignedRangeStart: emailData.assignedRangeStart }
          : {}),
        ...(typeof emailData?.assignedRangeEnd === 'number'
          ? { assignedRangeEnd: emailData.assignedRangeEnd }
          : {}),
        ...(emailData?.assignedCohortId ? { assignedCohortId: emailData.assignedCohortId } : {}),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    if (normalizedEmail !== BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()) {
      await updateDoc(doc(db, 'adminEmails', normalizedEmail), {
        passwordHash,
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }
    invalidateMemoryPrefix('adminCtx:');
    return passwordHash;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `admins/${input.uid}`);
  }
}

export async function saveAdminDisplayName(input: {
  uid: string;
  email: string;
  name: string;
}): Promise<string> {
  const normalizedEmail = input.email.trim().toLowerCase();
  const cleanName = clampString(input.name, FIELD_LIMITS.studentNameMax);
  if (cleanName.length < 2) {
    throw new Error('يجب أن يتكون اسم المشرف من حرفين على الأقل.');
  }

  const adminRef = doc(db, 'admins', input.uid);
  try {
    await updateDoc(adminRef, {
      email: clampString(normalizedEmail, FIELD_LIMITS.emailMax),
      name: cleanName,
      updatedAt: serverTimestamp(),
    }).catch(async () => {
      const isBootstrapped = normalizedEmail === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();
      await setDoc(adminRef, {
        uid: input.uid,
        email: clampString(normalizedEmail, FIELD_LIMITS.emailMax),
        name: cleanName,
        ...(isBootstrapped ? { role: 'primary' } : {}),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });

    if (normalizedEmail !== BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()) {
      await updateDoc(doc(db, 'adminEmails', normalizedEmail), {
        name: cleanName,
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }
    invalidateMemoryPrefix('adminCtx:');
    return cleanName;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `admins/${input.uid}`);
  }
}

export async function listAdminRecords(): Promise<AdminRecord[]> {
  const path = 'admins';
  try {
    const q = query(collection(db, path), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AdminRecord, 'id'>) }));
  } catch (error) {
    if (isPermissionDeniedError(error)) return [];
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function listAdminEmails(): Promise<AdminEmailEntry[]> {
  const path = 'adminEmails';
  try {
    const q = query(collection(db, path), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AdminEmailEntry, 'id'>) }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function addAdminEmail(
  email: string,
  name: string,
  note: string,
  plainPassword: string,
  options?: {
    role?: AdminRole;
    assignedRangeStart?: number;
    assignedRangeEnd?: number;
    assignedCohortId?: string;
  }
): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('يجب تسجيل الدخول أولاً.');
  const normalizedEmail = sanitizeEmailInput(email).toLowerCase();
  const cleanName = clampString(name, FIELD_LIMITS.studentNameMax);
  const cleanNote = clampString(note, 120);
  const passwordHash = plainPassword.trim() ? await sha256Hex(plainPassword.trim()) : '';
  const role: AdminRole = options?.role === 'supervisor' ? 'supervisor' : 'primary';
  const rangeStart =
    role === 'supervisor' && Number.isFinite(options?.assignedRangeStart)
      ? Math.max(1, Math.min(FIELD_LIMITS.maxStudentNumber, Math.round(options!.assignedRangeStart!)))
      : undefined;
  const rangeEnd =
    role === 'supervisor' && rangeStart !== undefined && Number.isFinite(options?.assignedRangeEnd)
      ? Math.max(rangeStart, Math.min(FIELD_LIMITS.maxStudentNumber, Math.round(options!.assignedRangeEnd!)))
      : undefined;
  const assignedCohortId =
    role === 'supervisor' && options?.assignedCohortId?.trim()
      ? options.assignedCohortId.trim()
      : undefined;

  const path = `adminEmails/${normalizedEmail}`;
  const docRef = doc(db, 'adminEmails', normalizedEmail);
  try {
    await setDoc(docRef, {
      email: clampString(normalizedEmail, FIELD_LIMITS.emailMax),
      ...(cleanName ? { name: cleanName } : {}),
      note: cleanNote,
      passwordHash,
      role,
      ...(rangeStart !== undefined ? { assignedRangeStart: rangeStart } : {}),
      ...(rangeEnd !== undefined ? { assignedRangeEnd: rangeEnd } : {}),
      ...(assignedCohortId ? { assignedCohortId } : {}),
      addedBy: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateAdminEmailInfo(input: {
  email: string;
  name: string;
  note: string;
  role?: AdminRole;
  assignedRangeStart?: number;
  assignedRangeEnd?: number;
  assignedCohortId?: string;
  adminDocId?: string;
}): Promise<void> {
  const normalizedEmail = sanitizeEmailInput(input.email).toLowerCase();
  const cleanName = clampString(input.name, FIELD_LIMITS.studentNameMax);
  const cleanNote = clampString(input.note, 120);
  const role: AdminRole = input.role === 'supervisor' ? 'supervisor' : 'primary';
  const rangeStart =
    role === 'supervisor' && Number.isFinite(input.assignedRangeStart)
      ? Math.max(1, Math.min(FIELD_LIMITS.maxStudentNumber, Math.round(input.assignedRangeStart!)))
      : undefined;
  const rangeEnd =
    role === 'supervisor' && rangeStart !== undefined && Number.isFinite(input.assignedRangeEnd)
      ? Math.max(rangeStart, Math.min(FIELD_LIMITS.maxStudentNumber, Math.round(input.assignedRangeEnd!)))
      : undefined;
  const assignedCohortId =
    role === 'supervisor' && input.assignedCohortId?.trim()
      ? input.assignedCohortId.trim()
      : '';

  const path = `adminEmails/${normalizedEmail}`;
  const docRef = doc(db, 'adminEmails', normalizedEmail);
  const payload: Record<string, unknown> = {
    name: cleanName,
    note: cleanNote,
    role,
    assignedCohortId,
    updatedAt: serverTimestamp(),
  };
  if (rangeStart !== undefined && rangeEnd !== undefined) {
    payload.assignedRangeStart = rangeStart;
    payload.assignedRangeEnd = rangeEnd;
  }

  try {
    await updateDoc(docRef, payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }

  if (input.adminDocId && cleanName.length >= 2) {
    const adminPayload: Record<string, unknown> = {
      name: cleanName,
      role,
      assignedCohortId,
      updatedAt: serverTimestamp(),
    };
    if (rangeStart !== undefined && rangeEnd !== undefined) {
      adminPayload.assignedRangeStart = rangeStart;
      adminPayload.assignedRangeEnd = rangeEnd;
    }
    await updateDoc(doc(db, 'admins', input.adminDocId), adminPayload).catch(() => {});
  }
  invalidateMemoryPrefix('adminCtx:');
}

export async function updateAdminEmailPassword(email: string, plainPassword: string): Promise<void> {
  const normalizedEmail = sanitizeEmailInput(email).toLowerCase();
  const passwordHash = await sha256Hex(plainPassword.trim());
  const path = `adminEmails/${normalizedEmail}`;
  try {
    await updateDoc(doc(db, 'adminEmails', normalizedEmail), {
      passwordHash,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function removeAdminEmail(email: string): Promise<void> {
  const normalizedEmail = sanitizeEmailInput(email).toLowerCase();
  const path = `adminEmails/${normalizedEmail}`;
  try {
    await deleteDoc(doc(db, 'adminEmails', normalizedEmail));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function getCachedSocialSettings(): AcademySocialSettings {
  try {
    const raw = localStorage.getItem(SOCIAL_SETTINGS_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as { data?: AcademySocialSettings };
    return {
      facebookUrl: normalizeExternalUrl(parsed?.data?.facebookUrl || ''),
      youtubeUrl: normalizeExternalUrl(parsed?.data?.youtubeUrl || ''),
    };
  } catch {
    return {};
  }
}

export async function fetchSocialSettings(forceRefresh = false): Promise<AcademySocialSettings> {
  if (!forceRefresh) {
    try {
      const raw = localStorage.getItem(SOCIAL_SETTINGS_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { expiresAt?: number; data?: AcademySocialSettings };
        if (parsed.expiresAt && Date.now() < parsed.expiresAt && parsed.data) {
          return {
            facebookUrl: normalizeExternalUrl(parsed.data.facebookUrl || ''),
            youtubeUrl: normalizeExternalUrl(parsed.data.youtubeUrl || ''),
          };
        }
      }
    } catch {
      // Ignore storage read errors
    }
  }
  return cachedRead(
    'settings:social',
    SOCIAL_SETTINGS_TTL_MS,
    async () => {
      try {
        const snap = await withFirestoreRetry(() => getDoc(doc(db, 'settings', 'social')));
        if (!snap.exists()) return {};
        const data = snap.data() as AcademySocialSettings;
        const cleaned: AcademySocialSettings = {
          facebookUrl: normalizeExternalUrl(data.facebookUrl || ''),
          youtubeUrl: normalizeExternalUrl(data.youtubeUrl || ''),
        };
        try {
          localStorage.setItem(
            SOCIAL_SETTINGS_CACHE_KEY,
            JSON.stringify({ expiresAt: Date.now() + SOCIAL_SETTINGS_TTL_MS, data: cleaned })
          );
        } catch {
          // Ignore storage quota errors
        }
        return cleaned;
      } catch {
        return getCachedSocialSettings();
      }
    },
    forceRefresh
  );
}

export async function saveSocialSettings(input: {
  facebookUrl: string;
  youtubeUrl: string;
}): Promise<AcademySocialSettings> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('يجب تسجيل الدخول أولاً.');
  const rawFb = input.facebookUrl.trim();
  const rawYt = input.youtubeUrl.trim();
  const facebookUrl = rawFb ? normalizeExternalUrl(rawFb) : '';
  const youtubeUrl = rawYt ? normalizeExternalUrl(rawYt) : '';
  if (rawFb && !isSafeHttpUrl(facebookUrl)) {
    throw new Error('رابط صفحة الفيسبوك غير صالح. تأكد من بدء الرابط بـ https://');
  }
  if (rawYt && !isSafeHttpUrl(youtubeUrl)) {
    throw new Error('رابط قناة اليوتيوب غير صالح. تأكد من بدء الرابط بـ https://');
  }
  try {
    await withFirestoreRetry(() =>
      setDoc(doc(db, 'settings', 'social'), {
        facebookUrl: facebookUrl.slice(0, FIELD_LIMITS.socialUrlMax),
        youtubeUrl: youtubeUrl.slice(0, FIELD_LIMITS.socialUrlMax),
        updatedBy: uid,
        updatedAt: serverTimestamp(),
      })
    );
    const saved: AcademySocialSettings = { facebookUrl, youtubeUrl };
    memoryCache.set('settings:social', {
      value: saved,
      expiresAt: Date.now() + SOCIAL_SETTINGS_TTL_MS,
    });
    try {
      localStorage.setItem(
        SOCIAL_SETTINGS_CACHE_KEY,
        JSON.stringify({ expiresAt: Date.now() + SOCIAL_SETTINGS_TTL_MS, data: saved })
      );
    } catch {
      // Ignore storage quota errors
    }
    return saved;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'settings/social');
  }
}

export async function listCohorts(onlyActive = true, forceRefresh = false): Promise<Cohort[]> {
  const path = 'cohorts';
  return cachedRead(
    `cohorts:${onlyActive ? 'active' : 'all'}`,
    MEMORY_CACHE_CATALOG_MS,
    async () => {
      try {
        const q = onlyActive
          ? query(collection(db, path), where('isActive', '==', true), limit(100))
          : query(collection(db, path), limit(100));
        const snap = await withFirestoreRetry(() => getDocs(q));
        return snap.docs.map((d) => hydrateCohortDoc(d.id, d.data() as Omit<Cohort, 'id'>));
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function getCohortById(
  cohortId: string,
  forceRefresh = false
): Promise<Cohort | null> {
  if (!cohortId) return null;
  const path = `cohorts/${cohortId}`;
  return cachedRead(
    `cohort:${cohortId}`,
    MEMORY_CACHE_CATALOG_MS,
    async () => {
      try {
        const snap = await withFirestoreRetry(() => getDoc(doc(db, 'cohorts', cohortId)));
        if (!snap.exists()) return null;
        return hydrateCohortDoc(snap.id, snap.data() as Omit<Cohort, 'id'>);
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, path);
      }
    },
    forceRefresh
  );
}

export async function saveCohort(input: {
  id?: string;
  name: string;
  description: string;
  termLabel: string;
  levels?: string[];
  isActive: boolean;
  requiresCode: boolean;
  plainAccessCode?: string;
  existingAccessCodeHash?: string;
}): Promise<string> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('يجب تسجيل الدخول أولاً.');

  const cohortId = input.id || `cohort_${Date.now()}`;
  const path = `cohorts/${cohortId}`;

  let accessCodeHash = input.existingAccessCodeHash || '';
  if (!input.requiresCode) {
    accessCodeHash = '';
  } else if (input.plainAccessCode && input.plainAccessCode.trim().length > 0) {
    accessCodeHash = await sha256Hex(input.plainAccessCode.trim());
  }

  const safeTermLabel = clampString(input.termLabel, FIELD_LIMITS.termLabelMax);
  const packedDesc = packCohortDescription(input.description, input.levels, safeTermLabel);

  try {
    if (input.id) {
      await withFirestoreRetry(() =>
        updateDoc(doc(db, 'cohorts', cohortId), {
          name: clampString(input.name, FIELD_LIMITS.cohortNameMax),
          description: packedDesc,
          termLabel: safeTermLabel,
          isActive: input.isActive,
          requiresCode: input.requiresCode,
          accessCodeHash,
          updatedAt: serverTimestamp(),
        })
      );
    } else {
      await withFirestoreRetry(() =>
        setDoc(doc(db, 'cohorts', cohortId), {
          name: clampString(input.name, FIELD_LIMITS.cohortNameMax),
          description: packedDesc,
          termLabel: safeTermLabel,
          isActive: input.isActive,
          requiresCode: input.requiresCode,
          accessCodeHash,
          createdBy: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    }
    invalidateMemoryPrefix('cohorts:');
    invalidateMemoryPrefix(`cohort:${cohortId}`);
    invalidateCohortCatalog(cohortId);
    return cohortId;
  } catch (error) {
    handleFirestoreError(error, input.id ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function updateCohortLevels(input: {
  cohort: Cohort;
  levels: string[];
  activeLevel: string;
}): Promise<void> {
  const safeActive = clampString(input.activeLevel, FIELD_LIMITS.termLabelMax);
  if (!safeActive) {
    throw new Error('أدخل اسم المستوى أولاً.');
  }
  const normalizedLevels = normalizeLevelsList(input.levels, safeActive);
  const packedDesc = packCohortDescription(input.cohort.description, normalizedLevels, safeActive);
  const path = `cohorts/${input.cohort.id}`;

  try {
    await withFirestoreRetry(() =>
      updateDoc(doc(db, 'cohorts', input.cohort.id), {
        termLabel: safeActive,
        description: packedDesc,
        updatedAt: serverTimestamp(),
      })
    );
    invalidateMemoryPrefix('cohorts:');
    invalidateMemoryPrefix(`cohort:${input.cohort.id}`);
    invalidateCohortCatalog(input.cohort.id);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function renameCohortLevel(input: {
  cohort: Cohort;
  oldLevel: string;
  newLevel: string;
}): Promise<void> {
  const oldClean = clampString(input.oldLevel, FIELD_LIMITS.termLabelMax);
  const newClean = clampString(input.newLevel, FIELD_LIMITS.termLabelMax);
  if (newClean.length < 2) {
    throw new Error('يجب أن يتكون اسم المستوى من حرفين على الأقل.');
  }
  if (oldClean === newClean) return;

  const existingLevels = getCohortLevels(input.cohort);
  if (existingLevels.some((l) => l === newClean && l !== oldClean)) {
    throw new Error(`المستوى "${newClean}" موجود بالفعل في هذه الدفعة.`);
  }

  const nextLevels = existingLevels.some((l) => l === oldClean)
    ? existingLevels.map((l) => (l === oldClean ? newClean : l))
    : [...existingLevels, newClean];
  const nextActive = input.cohort.termLabel === oldClean ? newClean : input.cohort.termLabel;
  const packedDesc = packCohortDescription(input.cohort.description, nextLevels, nextActive);
  const path = `cohorts/${input.cohort.id}`;

  try {
    await withFirestoreRetry(() =>
      updateDoc(doc(db, 'cohorts', input.cohort.id), {
        termLabel: nextActive,
        description: packedDesc,
        updatedAt: serverTimestamp(),
      })
    );

    const lecSnap = await withFirestoreRetry(() =>
      getDocs(query(collection(db, 'lectures'), where('cohortId', '==', input.cohort.id), limit(1000)))
    );

    const updates: Array<{ ref: (typeof lecSnap.docs)[number]['ref']; summary: string }> = [];
    for (const d of lecSnap.docs) {
      const data = d.data() as Omit<Lecture, 'id'>;
      if (isScheduleMetaLecture(data)) {
        const schedMap = unpackLevelSchedulesSummary(data.summary);
        if (schedMap[oldClean]) {
          const moved: CohortLevelSchedulesMap = { ...schedMap };
          moved[newClean] = moved[oldClean];
          delete moved[oldClean];
          cohortSchedulesCache.set(input.cohort.id, moved);
          updates.push({
            ref: d.ref,
            summary: packLevelSchedulesSummary(moved),
          });
        }
        continue;
      }

      const hydrated = hydrateLectureDoc(d.id, data);
      if (resolveLectureLevel(hydrated, input.cohort) === oldClean) {
        updates.push({
          ref: d.ref,
          summary: packLectureSummary(hydrated.summary, newClean),
        });
      }
    }

    for (let i = 0; i < updates.length; i += 400) {
      const batch = writeBatch(db);
      for (const item of updates.slice(i, i + 400)) {
        batch.update(item.ref, {
          summary: item.summary,
          updatedAt: serverTimestamp(),
        });
      }
      await withFirestoreRetry(() => batch.commit());
    }

    invalidateMemoryPrefix('cohorts:');
    invalidateMemoryPrefix(`cohort:${input.cohort.id}`);
    invalidateMemoryPrefix('lectures:');
    invalidateCohortCatalog(input.cohort.id);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function saveCohortLevelSchedule(input: {
  cohort: Cohort;
  levelName: string;
  schedule: LevelWeeklySchedule;
}): Promise<CohortLevelSchedulesMap> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('يجب تسجيل الدخول أولاً.');

  const cleanLevel = clampString(input.levelName, FIELD_LIMITS.termLabelMax);
  if (!cleanLevel) {
    throw new Error('حدد المستوى أولاً.');
  }

  const cleanSchedule: LevelWeeklySchedule = {
    lectureItems: (input.schedule.lectureItems || [])
      .map((s) => ({
        day: clampString(s.day, 30),
        label: clampString(s.label, 120),
        ...(s.time?.trim() ? { time: clampString(s.time, 30) } : {}),
      }))
      .filter((s) => s.day && s.label),
    quizItems: (input.schedule.quizItems || [])
      .map((s) => ({
        day: clampString(s.day, 30),
        label: clampString(s.label, 120),
        ...(s.time?.trim() ? { time: clampString(s.time, 30) } : {}),
      }))
      .filter((s) => s.day && s.label),
  };

  const docId = cohortScheduleDocIds.get(input.cohort.id) || makeScheduleDocId(input.cohort.id);
  const docRef = doc(db, 'lectures', docId);
  const path = `lectures/${docId}`;

  try {
    const existingSnap = await withFirestoreRetry(() => getDoc(docRef));
    const baseMap: CohortLevelSchedulesMap = existingSnap.exists()
      ? unpackLevelSchedulesSummary((existingSnap.data() as { summary?: string }).summary)
      : { ...getCachedCohortLevelSchedules(input.cohort.id) };

    const nextMap: CohortLevelSchedulesMap = { ...baseMap };
    if (cleanSchedule.lectureItems.length === 0 && cleanSchedule.quizItems.length === 0) {
      delete nextMap[cleanLevel];
    } else {
      nextMap[cleanLevel] = cleanSchedule;
    }

    const packedSummary = packLevelSchedulesSummary(nextMap);

    if (existingSnap.exists()) {
      await withFirestoreRetry(() =>
        updateDoc(docRef, {
          summary: packedSummary,
          updatedAt: serverTimestamp(),
        })
      );
    } else {
      const baseDate = new Date('2020-01-01T00:00:00.000Z');
      await withFirestoreRetry(() =>
        setDoc(docRef, {
          cohortId: input.cohort.id,
          title: SCHEDULE_META_TITLE,
          subject: 'مادة المنهج',
          lecturerName: 'جدول المستويات',
          orderIndex: 0,
          releaseAt: baseDate.toISOString(),
          releaseTimestamp: Timestamp.fromDate(baseDate),
          durationMinutes: 1,
          videoUrl: '',
          audioUrl: '',
          summary: packedSummary,
          materials: [],
          isPublished: true,
          createdBy: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    }

    cohortScheduleDocIds.set(input.cohort.id, docId);
    cohortSchedulesCache.set(input.cohort.id, nextMap);
    invalidateMemoryPrefix('lectures:');
    invalidateCohortCatalog(input.cohort.id);
    return nextMap;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteCohort(cohortId: string): Promise<void> {
  const path = `cohorts/${cohortId}`;
  try {
    await withFirestoreRetry(() => deleteDoc(doc(db, 'cohorts', cohortId)));
    const schedDocId = cohortScheduleDocIds.get(cohortId) || makeScheduleDocId(cohortId);
    const notifDocId = cohortNotifDocIds.get(cohortId) || makeNotifMetaDocId(cohortId);
    await deleteDoc(doc(db, 'lectures', schedDocId)).catch(() => {});
    await deleteDoc(doc(db, 'lectures', notifDocId)).catch(() => {});
    cohortScheduleDocIds.delete(cohortId);
    cohortSchedulesCache.delete(cohortId);
    cohortNotifDocIds.delete(cohortId);
    cohortNotifMetaCache.delete(cohortId);
    invalidateMemoryPrefix('cohorts:');
    invalidateMemoryPrefix(`cohort:${cohortId}`);
    invalidateCohortCatalog(cohortId);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveCohortNotificationMeta(input: {
  cohortId: string;
  config?: CohortNotificationConfig;
  appendAnnouncement?: Omit<AcademyAnnouncement, 'id' | 'cohortId' | 'createdAt'> & { id?: string };
  recordSentRefKeys?: string[];
}): Promise<CohortNotificationMeta> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('يرجى تسجيل الدخول كمشرف.');

  const docId = cohortNotifDocIds.get(input.cohortId) || makeNotifMetaDocId(input.cohortId);
  const docRef = doc(db, 'lectures', docId);
  const path = `lectures/${docId}`;

  try {
    const existingSnap = await withFirestoreRetry(() => getDoc(docRef));
    const current: CohortNotificationMeta = existingSnap.exists()
      ? unpackCohortNotifMeta(
          (existingSnap.data() as { summary?: string }).summary,
          input.cohortId
        )
      : getCachedCohortNotificationMeta(input.cohortId);

    const nextConfig: CohortNotificationConfig =
      input.config !== undefined ? { ...input.config } : { ...current.config };

    const nextAnnouncements = [...(current.announcements || [])];
    if (input.appendAnnouncement) {
      const cleanCustomId = input.appendAnnouncement.id?.trim().slice(0, 40);
      const annId =
        cleanCustomId || `ann_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      if (!nextAnnouncements.some((item) => item.id === annId)) {
        nextAnnouncements.unshift({
          id: annId,
          cohortId: input.cohortId,
          title: clampString(input.appendAnnouncement.title, 120),
          body: clampString(input.appendAnnouncement.body, 320),
          url: input.appendAnnouncement.url.startsWith('/')
            ? input.appendAnnouncement.url.slice(0, 120)
            : '/#/',
          createdAt: new Date().toISOString(),
        });
      }
    }

    const incomingRefs = Array.isArray(input.recordSentRefKeys)
      ? input.recordSentRefKeys.map((k) => k.trim()).filter(Boolean)
      : [];
    const nextSentRefs = Array.from(
      new Set([...incomingRefs, ...(current.sentRefs || [])])
    ).slice(0, 35);

    const nextMeta: CohortNotificationMeta = {
      config: nextConfig,
      announcements: nextAnnouncements.slice(0, 20),
      sentRefs: nextSentRefs,
    };
    const packedSummary = packCohortNotifMeta(nextMeta);

    if (existingSnap.exists()) {
      await withFirestoreRetry(() =>
        updateDoc(docRef, {
          summary: packedSummary,
          updatedAt: serverTimestamp(),
        })
      );
    } else {
      const baseDate = new Date('2020-01-01T00:00:00.000Z');
      await withFirestoreRetry(() =>
        setDoc(docRef, {
          cohortId: input.cohortId,
          title: NOTIF_META_TITLE,
          subject: 'مادة المنهج',
          lecturerName: 'إشعارات الدفعة',
          orderIndex: 0,
          releaseAt: baseDate.toISOString(),
          releaseTimestamp: Timestamp.fromDate(baseDate),
          durationMinutes: 1,
          videoUrl: '',
          audioUrl: '',
          summary: packedSummary,
          materials: [],
          isPublished: true,
          createdBy: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    }

    cohortNotifDocIds.set(input.cohortId, docId);
    cohortNotifMetaCache.set(input.cohortId, nextMeta);
    memoryCache.delete(`notifMeta:${input.cohortId}`);
    invalidateMemoryPrefix('lectures:');
    invalidateCohortCatalog(input.cohortId);
    return nextMeta;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchCohortNotificationMeta(
  cohortId: string,
  forceRefresh = false
): Promise<CohortNotificationMeta> {
  if (!cohortId) return { config: {}, announcements: [] };
  const docId = cohortNotifDocIds.get(cohortId) || makeNotifMetaDocId(cohortId);
  return cachedRead(
    `notifMeta:${cohortId}`,
    45_000,
    async () => {
      try {
        const snap = await withFirestoreRetry(() => getDoc(doc(db, 'lectures', docId)));
        if (!snap.exists()) {
          return cohortNotifMetaCache.get(cohortId) || { config: {}, announcements: [] };
        }
        const data = snap.data() as { summary?: string };
        const unpacked = unpackCohortNotifMeta(data.summary, cohortId);
        cohortNotifDocIds.set(cohortId, snap.id);
        cohortNotifMetaCache.set(cohortId, unpacked);
        return unpacked;
      } catch (error) {
        if (isPermissionDeniedError(error)) {
          // Student getDoc on non-existent notif_<cohortId> fails resource.data check cleanly
          return cohortNotifMetaCache.get(cohortId) || { config: {}, announcements: [] };
        }
        return cohortNotifMetaCache.get(cohortId) || { config: {}, announcements: [] };
      }
    },
    forceRefresh
  );
}

export async function countRegisteredStudents(cohortId = 'all'): Promise<number> {
  try {
    if (cohortId === 'all') {
      const [studentsSnap, preSnap] = await Promise.all([
        withFirestoreRetry(() => getCountFromServer(collection(db, 'students'))),
        withFirestoreRetry(() =>
          getCountFromServer(
            query(collection(db, 'preEnrolledStudents'), where('status', '==', 'pending'))
          )
        ),
      ]);
      return studentsSnap.data().count + preSnap.data().count;
    }

    const studentsSnap = await withFirestoreRetry(() =>
      getCountFromServer(query(collection(db, 'students'), where('cohortId', '==', cohortId)))
    );
    return studentsSnap.data().count;
  } catch {
    return 0;
  }
}

export async function countPushSubscriptionsForCohort(cohortId = 'all'): Promise<number> {
  const path = 'pushSubscriptions';
  try {
    if (cohortId === 'all') {
      const q = query(collection(db, path), where('enabled', '==', true));
      const snap = await withFirestoreRetry(() => getCountFromServer(q));
      return snap.data().count;
    }
    const rawDocs = await fetchCohortCollectionDocsPaginated<Omit<PushSubscriptionRecord, 'id'>>(
      path,
      cohortId,
      500,
      50000
    );
    let count = 0;
    for (const data of rawDocs) {
      if (data.enabled === true && typeof data.token === 'string' && data.token.trim().length >= 20) {
        count += 1;
      }
    }
    return count;
  } catch {
    return 0;
  }
}

export async function listPushSubscriptionsForCohort(
  cohortId: string
): Promise<PushSubscriptionRecord[]> {
  const path = 'pushSubscriptions';
  try {
    const rawDocs =
      cohortId === 'all'
        ? await fetchAllCollectionDocsPaginated<Omit<PushSubscriptionRecord, 'id'>>(
            path,
            500,
            50000
          )
        : await fetchCohortCollectionDocsPaginated<Omit<PushSubscriptionRecord, 'id'>>(
            path,
            cohortId,
            500,
            50000
          );

    const seenTokens = new Set<string>();
    const activeSubs: PushSubscriptionRecord[] = [];
    for (const item of rawDocs) {
      if (item.enabled !== true || typeof item.token !== 'string') continue;
      const trimmed = item.token.trim();
      if (trimmed.length < 20 || !trimmed.startsWith('{')) continue;
      if (seenTokens.has(trimmed)) continue;
      seenTokens.add(trimmed);
      activeSubs.push({ ...item, token: trimmed });
    }
    return activeSubs;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function disableStalePushSubscriptions(docIds: string[]): Promise<void> {
  if (!docIds || docIds.length === 0) return;
  const uniqueIds = Array.from(new Set(docIds.filter(Boolean)));
  for (let i = 0; i < uniqueIds.length; i += 400) {
    const slice = uniqueIds.slice(i, i + 400);
    try {
      const batch = writeBatch(db);
      for (const id of slice) {
        batch.update(doc(db, 'pushSubscriptions', id), {
          enabled: false,
          updatedAt: serverTimestamp(),
        });
      }
      await withFirestoreRetry(() => batch.commit());
    } catch {
      // Non-critical cleanup failure; continue remaining slices
    }
  }
}

export async function getStudentProfile(
  uid: string,
  forceRefresh = false
): Promise<StudentProfile | null> {
  const path = `students/${uid}`;
  return cachedRead(
    `student:${uid}`,
    MEMORY_CACHE_SHORT_MS,
    async () => {
      try {
        const snap = await withFirestoreRetry(() => getDoc(doc(db, 'students', uid)));
        if (!snap.exists()) return null;
        return { id: snap.id, ...(snap.data() as Omit<StudentProfile, 'id'>) };
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, path);
      }
    },
    forceRefresh
  );
}

export async function createOrUpdateStudentProfile(input: {
  uid: string;
  fullName: string;
  email: string;
  phone?: string;
  studentNumber?: number;
  cohortId: string;
  cohortName: string;
  pinPlain?: string;
  existingPinHash?: string;
  mustChangePassword?: boolean;
  isUpdate?: boolean;
}): Promise<StudentProfile> {
  const path = `students/${input.uid}`;
  const pinHash = input.pinPlain
    ? await sha256Hex(input.pinPlain)
    : input.existingPinHash || '';
  const cleanFullName = clampString(input.fullName, FIELD_LIMITS.studentNameMax);
  const cleanEmail = clampString(input.email.toLowerCase(), FIELD_LIMITS.emailMax);
  const cleanCohortName = clampString(input.cohortName, FIELD_LIMITS.cohortNameMax);
  const cleanPhone = input.phone !== undefined ? clampPhone(input.phone) : undefined;
  const cleanStudentNumber =
    typeof input.studentNumber === 'number' &&
    Number.isFinite(input.studentNumber) &&
    input.studentNumber >= 1
      ? Math.min(FIELD_LIMITS.maxStudentNumber, Math.round(input.studentNumber))
      : undefined;

  try {
    if (input.isUpdate) {
      const updatePayload: Record<string, unknown> = {
        fullName: cleanFullName,
        cohortId: input.cohortId,
        cohortName: cleanCohortName,
        pinHash,
        updatedAt: serverTimestamp(),
      };
      if (cleanPhone !== undefined) {
        updatePayload.phone = cleanPhone;
      }
      if (cleanStudentNumber !== undefined) {
        updatePayload.studentNumber = cleanStudentNumber;
      }
      if (typeof input.mustChangePassword === 'boolean') {
        updatePayload.mustChangePassword = input.mustChangePassword;
      }
      await withFirestoreRetry(() => updateDoc(doc(db, 'students', input.uid), updatePayload));
    } else {
      const createPayload: Record<string, unknown> = {
        uid: input.uid,
        fullName: cleanFullName,
        email: cleanEmail,
        ...(cleanPhone ? { phone: cleanPhone } : {}),
        ...(cleanStudentNumber !== undefined ? { studentNumber: cleanStudentNumber } : {}),
        cohortId: input.cohortId,
        cohortName: cleanCohortName,
        pinHash,
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (input.mustChangePassword) {
        createPayload.mustChangePassword = true;
      }
      await withFirestoreRetry(() => setDoc(doc(db, 'students', input.uid), createPayload));
    }

    const nowTs = Timestamp.now();
    const cachedExisting = memoryCache.get(`student:${input.uid}`)?.value as StudentProfile | null | undefined;
    const effectivePhone =
      cleanPhone !== undefined ? cleanPhone : cachedExisting?.phone;
    const effectiveStudentNumber =
      cleanStudentNumber !== undefined ? cleanStudentNumber : cachedExisting?.studentNumber;
    const constructed: StudentProfile = {
      id: input.uid,
      uid: input.uid,
      fullName: cleanFullName,
      email: cleanEmail,
      ...(effectivePhone ? { phone: effectivePhone } : {}),
      ...(effectiveStudentNumber !== undefined ? { studentNumber: effectiveStudentNumber } : {}),
      cohortId: input.cohortId,
      cohortName: cleanCohortName,
      pinHash,
      ...(typeof input.mustChangePassword === 'boolean'
        ? { mustChangePassword: input.mustChangePassword }
        : {}),
      status: cachedExisting?.status || 'active',
      createdAt: cachedExisting?.createdAt || nowTs,
      updatedAt: nowTs,
    };
    memoryCache.set(`student:${input.uid}`, {
      value: constructed,
      expiresAt: Date.now() + MEMORY_CACHE_SHORT_MS,
    });
    invalidateMemoryPrefix('studentsList:');
    return constructed;
  } catch (error) {
    handleFirestoreError(error, input.isUpdate ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function updateStudentOwnAccount(input: {
  uid: string;
  fullName: string;
  phone?: string;
  newPinPlain?: string;
  clearMustChangePassword?: boolean;
  currentProfile?: StudentProfile | null;
}): Promise<StudentProfile> {
  const path = `students/${input.uid}`;
  const cleanName = clampString(input.fullName, FIELD_LIMITS.studentNameMax);
  const cleanPhone = input.phone !== undefined ? clampPhone(input.phone) : undefined;
  try {
    const payload: Record<string, unknown> = {
      fullName: cleanName,
      updatedAt: serverTimestamp(),
    };
    if (cleanPhone !== undefined) {
      payload.phone = cleanPhone;
    }
    if (input.clearMustChangePassword) {
      payload.mustChangePassword = false;
    }
    let nextPinHash: string | undefined;
    if (input.newPinPlain && input.newPinPlain.trim()) {
      nextPinHash = await sha256Hex(input.newPinPlain.trim());
      payload.pinHash = nextPinHash;
    }
    await withFirestoreRetry(() => updateDoc(doc(db, 'students', input.uid), payload));

    const baseProfile =
      input.currentProfile ||
      ((memoryCache.get(`student:${input.uid}`)?.value as StudentProfile | null | undefined) ?? null);

    if (baseProfile) {
      const updatedProfile: StudentProfile = {
        ...baseProfile,
        fullName: cleanName,
        ...(cleanPhone !== undefined ? { phone: cleanPhone } : {}),
        ...(nextPinHash ? { pinHash: nextPinHash } : {}),
        ...(input.clearMustChangePassword ? { mustChangePassword: false } : {}),
        updatedAt: Timestamp.now(),
      };
      memoryCache.set(`student:${input.uid}`, {
        value: updatedProfile,
        expiresAt: Date.now() + MEMORY_CACHE_SHORT_MS,
      });
      return updatedProfile;
    }

    const fresh = await getStudentProfile(input.uid, true);
    if (!fresh) throw new Error('تعذر تحديث بيانات الطالب.');
    return fresh;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

function sanitizeSyncMap(
  raw: Record<string, number> | undefined,
  maxKeys: number,
  allowNegative = false
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object') return out;
  const entries = Object.entries(raw)
    .filter(
      ([k, v]) =>
        typeof k === 'string' &&
        k.length >= 1 &&
        k.length <= 128 &&
        typeof v === 'number' &&
        Number.isFinite(v) &&
        (allowNegative ? v !== 0 : v >= 0)
    )
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .slice(0, maxKeys);
  for (const [k, v] of entries) {
    out[k] = Math.trunc(v);
  }
  return out;
}

function normalizeUserSyncStatePayload(
  uid: string,
  state: Omit<UserSyncState, 'uid' | 'createdAt' | 'updatedAt'>
): Omit<UserSyncState, 'createdAt' | 'updatedAt'> {
  const allowedSections = ['lectures', 'quizzes', 'grades', 'admin'] as const;
  const safeSection = allowedSections.includes(state.lastSection) ? state.lastSection : 'lectures';
  const cleanSeen = Array.from(
    new Set(
      (state.seenNotificationIds || [])
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .map((s) => s.trim().slice(0, FIELD_LIMITS.maxIdLength))
    )
  ).slice(-200);

  const base: Omit<UserSyncState, 'createdAt' | 'updatedAt'> = {
    uid,
    lastSection: safeSection,
    lastSubject: clampString(state.lastSubject || '', 120),
    lastLectureId: clampString(state.lastLectureId || '', FIELD_LIMITS.maxIdLength),
    lastQuizId: clampString(state.lastQuizId || '', FIELD_LIMITS.maxIdLength),
    lastCohortId: clampString(state.lastCohortId || '', FIELD_LIMITS.maxIdLength),
    lastCourseLectureId: clampString(state.lastCourseLectureId || '', FIELD_LIMITS.maxIdLength),
    supervisorCohortId: clampString(state.supervisorCohortId || '', FIELD_LIMITS.maxIdLength),
    navUpdatedAt: Math.max(0, Math.trunc(state.navUpdatedAt || 0)),
    completedLectures: sanitizeSyncMap(state.completedLectures, 600, true),
    mediaPositions: sanitizeSyncMap(state.mediaPositions, 200, false),
    mediaUpdatedAt: sanitizeSyncMap(state.mediaUpdatedAt, 200, false),
    seenNotificationIds: cleanSeen,
    lastDeviceId: clampString(state.lastDeviceId || 'dev', 80) || 'dev',
  };

  if (typeof state.activeQuizId === 'string') {
    base.activeQuizId = clampString(state.activeQuizId, FIELD_LIMITS.maxIdLength);
  }
  if (Array.isArray(state.activeQuizAnswers)) {
    base.activeQuizAnswers = state.activeQuizAnswers
      .slice(0, 25)
      .map((a) => (typeof a === 'number' && Number.isFinite(a) ? Math.trunc(a) : -1));
  }
  if (typeof state.activeQuizStartedAtMs === 'number' && Number.isFinite(state.activeQuizStartedAtMs)) {
    base.activeQuizStartedAtMs = Math.max(0, Math.trunc(state.activeQuizStartedAtMs));
  }
  return base;
}

export async function getUserSyncState(uid: string): Promise<UserSyncState | null> {
  if (!uid) return null;
  try {
    const snap = await withFirestoreRetry(() => getDoc(doc(db, 'userStates', uid)));
    if (!snap.exists()) return null;
    return snap.data() as UserSyncState;
  } catch (error) {
    if (isPermissionDeniedError(error)) return null;
    return null;
  }
}

export function subscribeUserSyncState(
  uid: string,
  onData: (state: UserSyncState | null, exists: boolean) => void,
  onPermissionDenied?: () => void
): Unsubscribe {
  if (!uid) return () => {};
  const docRef = doc(db, 'userStates', uid);
  return onSnapshot(
    docRef,
    (snap) => {
      if (!snap.exists()) {
        onData(null, false);
      } else {
        onData(snap.data() as UserSyncState, true);
      }
    },
    (error) => {
      if (isPermissionDeniedError(error)) {
        onPermissionDenied?.();
      }
    }
  );
}

export async function saveUserSyncState(
  uid: string,
  state: Omit<UserSyncState, 'uid' | 'createdAt' | 'updatedAt'>,
  docExistsHint?: boolean
): Promise<'ok' | 'permission-denied' | 'error'> {
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) return 'error';
  const normalized = normalizeUserSyncStatePayload(uid, state);
  const docRef = doc(db, 'userStates', uid);

  try {
    if (docExistsHint === true) {
      const { uid: _u, ...updateFields } = normalized;
      try {
        await withFirestoreRetry(() =>
          updateDoc(docRef, {
            ...updateFields,
            updatedAt: serverTimestamp(),
          })
        );
        return 'ok';
      } catch (err) {
        const code = (err as { code?: string })?.code || '';
        if (!code.includes('not-found')) {
          throw err;
        }
      }
    }

    await withFirestoreRetry(() =>
      setDoc(docRef, {
        ...normalized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    return 'ok';
  } catch (error) {
    if (isPermissionDeniedError(error)) {
      return 'permission-denied';
    }
    return 'error';
  }
}

export async function getPreEnrolledStudent(email: string): Promise<PreEnrolledStudent | null> {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) return null;
  const path = `preEnrolledStudents/${normalizedEmail}`;
  try {
    const snap = await withFirestoreRetry(() =>
      getDoc(doc(db, 'preEnrolledStudents', normalizedEmail))
    );
    if (!snap.exists()) return null;
    return { id: snap.id, ...(snap.data() as Omit<PreEnrolledStudent, 'id'>) };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function markPreEnrolledClaimed(email: string): Promise<void> {
  const normalizedEmail = email.trim().toLowerCase();
  const path = `preEnrolledStudents/${normalizedEmail}`;
  try {
    await withFirestoreRetry(() =>
      updateDoc(doc(db, 'preEnrolledStudents', normalizedEmail), {
        status: 'claimed',
        updatedAt: serverTimestamp(),
      })
    );
    invalidateMemoryPrefix('preEnrolled:');
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function listPreEnrolledStudents(
  forceRefresh = false,
  cohortId?: string
): Promise<PreEnrolledStudent[]> {
  const path = 'preEnrolledStudents';
  return cachedRead(
    `preEnrolled:${cohortId || 'all'}`,
    MEMORY_CACHE_SHORT_MS,
    async () => {
      try {
        if (cohortId) {
          return await fetchCohortCollectionDocsPaginated<Omit<PreEnrolledStudent, 'id'>>(
            path,
            cohortId,
            500,
            50000
          );
        }
        return await fetchAllCollectionDocsPaginated<Omit<PreEnrolledStudent, 'id'>>(
          path,
          500,
          50000
        );
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function deletePreEnrolledStudent(emailId: string): Promise<void> {
  const path = `preEnrolledStudents/${emailId}`;
  try {
    await withFirestoreRetry(() => deleteDoc(doc(db, 'preEnrolledStudents', emailId)));
    patchMemoryArrayPrefix<PreEnrolledStudent>('preEnrolled:', (items) =>
      items.filter((p) => p.id !== emailId)
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function deleteStudentRecord(input: {
  studentDocId?: string;
  preEnrolledId?: string;
}): Promise<void> {
  const studentDocId = input.studentDocId;
  if (studentDocId) {
    const path = `students/${studentDocId}`;
    try {
      await withFirestoreRetry(() => deleteDoc(doc(db, 'students', studentDocId)));
      memoryCache.delete(`student:${studentDocId}`);
      patchMemoryArrayPrefix<StudentProfile>('studentsList:', (items) =>
        items.filter((s) => s.id !== studentDocId)
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }
  const preEnrolledId = input.preEnrolledId;
  if (preEnrolledId) {
    const path = `preEnrolledStudents/${preEnrolledId}`;
    try {
      await withFirestoreRetry(() => deleteDoc(doc(db, 'preEnrolledStudents', preEnrolledId)));
      patchMemoryArrayPrefix<PreEnrolledStudent>('preEnrolled:', (items) =>
        items.filter((p) => p.id !== preEnrolledId)
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }
}

export async function bulkImportPreEnrolledStudents(input: {
  cohortId: string;
  cohortName: string;
  mustChangePassword?: boolean;
  rows: Array<{ fullName: string; email: string; phone?: string; password?: string; mustChangePassword?: boolean }>;
  onProgress?: (progress: { processed: number; total: number }) => void;
}): Promise<{ importedCount: number; skippedCount: number; importedEntries: PreEnrolledStudent[] }> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('يجب تسجيل الدخول كمشرف أولاً.');

  const emailPattern = /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/;
  const defaultPinHash = await sha256Hex('123456');

  const uniqueMap = new Map<
    string,
    { fullName: string; email: string; phone?: string; password?: string; mustChangePassword?: boolean }
  >();
  let skippedCount = 0;

  for (const row of input.rows) {
    const cleanEmail = sanitizeEmailInput(row.email).toLowerCase();
    const cleanName = clampString(row.fullName, FIELD_LIMITS.studentNameMax);
    const cleanPhone = clampPhone(row.phone);
    const cleanPass = row.password?.trim() || '';
    if (!emailPattern.test(cleanEmail) || cleanName.length < 2) {
      skippedCount += 1;
      continue;
    }
    uniqueMap.set(cleanEmail, {
      fullName: cleanName,
      email: cleanEmail,
      phone: cleanPhone || undefined,
      password: cleanPass.length >= 6 ? cleanPass : undefined,
      mustChangePassword: row.mustChangePassword,
    });
  }

  const validRows = Array.from(uniqueMap.values());
  const chunkSize = 150;
  const importedEntries: PreEnrolledStudent[] = [];
  const safeCohortName = clampString(input.cohortName, FIELD_LIMITS.cohortNameMax);
  const nowTs = Timestamp.now();

  try {
    input.onProgress?.({ processed: 0, total: validRows.length });
    for (let i = 0; i < validRows.length; i += chunkSize) {
      const slice = validRows.slice(i, i + chunkSize);
      const hashedRows = await Promise.all(
        slice.map(async (entry) => {
          const pinHash = entry.password ? await sha256Hex(entry.password) : defaultPinHash;
          const requiresChange =
            typeof entry.mustChangePassword === 'boolean'
              ? entry.mustChangePassword
              : typeof input.mustChangePassword === 'boolean'
              ? input.mustChangePassword
              : !entry.password || entry.password === '123456';
          return { ...entry, pinHash, requiresChange };
        })
      );

      const batch = writeBatch(db);
      for (const entry of hashedRows) {
        batch.set(doc(db, 'preEnrolledStudents', entry.email), {
          email: entry.email,
          fullName: entry.fullName,
          ...(entry.phone ? { phone: entry.phone } : {}),
          cohortId: input.cohortId,
          cohortName: safeCohortName,
          defaultPinHash: entry.pinHash,
          mustChangePassword: entry.requiresChange,
          status: 'pending',
          importedBy: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        importedEntries.push({
          id: entry.email,
          email: entry.email,
          fullName: entry.fullName,
          ...(entry.phone ? { phone: entry.phone } : {}),
          cohortId: input.cohortId,
          cohortName: safeCohortName,
          defaultPinHash: entry.pinHash,
          mustChangePassword: entry.requiresChange,
          status: 'pending',
          importedBy: uid,
          createdAt: nowTs,
          updatedAt: nowTs,
        });
      }
      await withFirestoreRetry(() => batch.commit());
      input.onProgress?.({
        processed: Math.min(i + slice.length, validRows.length),
        total: validRows.length,
      });
      if (validRows.length > 500 && i + chunkSize < validRows.length) {
        await new Promise((r) => setTimeout(r, 40));
      }
    }

    const byId = new Map(importedEntries.map((item) => [item.id, item]));
    for (const [key, entry] of Array.from(memoryCache.entries())) {
      if (!key.startsWith('preEnrolled:') || !Array.isArray(entry.value)) continue;
      const list = entry.value as PreEnrolledStudent[];
      if (key === 'preEnrolled:all' || key === `preEnrolled:${input.cohortId}`) {
        const filtered = list.filter((p) => !byId.has(p.id));
        memoryCache.set(key, {
          value: [...filtered, ...importedEntries],
          expiresAt: entry.expiresAt,
        });
      } else {
        memoryCache.set(key, {
          value: list.filter((p) => !byId.has(p.id)),
          expiresAt: entry.expiresAt,
        });
      }
    }

    return { importedCount: validRows.length, skippedCount, importedEntries };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'preEnrolledStudents/bulk');
  }
}

export async function listAllStudents(
  cohortId?: string,
  forceRefresh = false
): Promise<StudentProfile[]> {
  const path = 'students';
  return cachedRead(
    `studentsList:${cohortId || 'all'}`,
    MEMORY_CACHE_SHORT_MS,
    async () => {
      try {
        if (cohortId) {
          return await fetchCohortCollectionDocsPaginated<Omit<StudentProfile, 'id'>>(
            path,
            cohortId,
            500,
            50000
          );
        }
        return await fetchAllCollectionDocsPaginated<Omit<StudentProfile, 'id'>>(
          path,
          500,
          50000
        );
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function updateStudentStatus(
  studentId: string,
  status: 'active' | 'suspended'
): Promise<void> {
  const path = `students/${studentId}`;
  try {
    await withFirestoreRetry(() =>
      updateDoc(doc(db, 'students', studentId), {
        status,
        updatedAt: serverTimestamp(),
      })
    );
    memoryCache.delete(`student:${studentId}`);
    patchMemoryArrayPrefix<StudentProfile>('studentsList:', (items) =>
      items.map((s) => (s.id === studentId ? { ...s, status } : s))
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateStudentProfileAdmin(input: {
  studentDocId?: string;
  preEnrolledId?: string;
  fullName: string;
  phone?: string;
  studentNumber?: number;
  cohortId: string;
  cohortName: string;
}): Promise<void> {
  const safeName = clampString(input.fullName, FIELD_LIMITS.studentNameMax);
  const safeCohortName = clampString(input.cohortName, FIELD_LIMITS.cohortNameMax);
  const safePhone = input.phone !== undefined ? clampPhone(input.phone) : undefined;
  const safeStudentNumber =
    typeof input.studentNumber === 'number' &&
    Number.isFinite(input.studentNumber) &&
    input.studentNumber >= 1
      ? Math.min(FIELD_LIMITS.maxStudentNumber, Math.round(input.studentNumber))
      : undefined;
  if (safeName.length < 2) {
    throw new Error('يجب أن يتكون اسم الطالب من حرفين على الأقل.');
  }

  if (input.studentDocId) {
    const path = `students/${input.studentDocId}`;
    try {
      await withFirestoreRetry(() =>
        updateDoc(doc(db, 'students', input.studentDocId!), {
          fullName: safeName,
          ...(safePhone !== undefined ? { phone: safePhone } : {}),
          ...(safeStudentNumber !== undefined ? { studentNumber: safeStudentNumber } : {}),
          cohortId: input.cohortId,
          cohortName: safeCohortName,
          updatedAt: serverTimestamp(),
        })
      );
      memoryCache.delete(`student:${input.studentDocId}`);
      for (const [key, entry] of Array.from(memoryCache.entries())) {
        if (!key.startsWith('studentsList:') || !Array.isArray(entry.value)) continue;
        const list = entry.value as StudentProfile[];
        const target = list.find((s) => s.id === input.studentDocId);
        if (!target) continue;
        const updatedItem: StudentProfile = {
          ...target,
          fullName: safeName,
          ...(safePhone !== undefined ? { phone: safePhone } : {}),
          ...(safeStudentNumber !== undefined ? { studentNumber: safeStudentNumber } : {}),
          cohortId: input.cohortId,
          cohortName: safeCohortName,
        };
        if (key === 'studentsList:all' || key === `studentsList:${input.cohortId}`) {
          memoryCache.set(key, {
            value: list.map((s) => (s.id === input.studentDocId ? updatedItem : s)),
            expiresAt: entry.expiresAt,
          });
        } else {
          memoryCache.set(key, {
            value: list.filter((s) => s.id !== input.studentDocId),
            expiresAt: entry.expiresAt,
          });
        }
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }

  if (input.preEnrolledId) {
    const path = `preEnrolledStudents/${input.preEnrolledId}`;
    try {
      await withFirestoreRetry(() =>
        updateDoc(doc(db, 'preEnrolledStudents', input.preEnrolledId!), {
          fullName: safeName,
          ...(safePhone !== undefined ? { phone: safePhone } : {}),
          ...(safeStudentNumber !== undefined ? { studentNumber: safeStudentNumber } : {}),
          cohortId: input.cohortId,
          cohortName: safeCohortName,
          updatedAt: serverTimestamp(),
        })
      );
      for (const [key, entry] of Array.from(memoryCache.entries())) {
        if (!key.startsWith('preEnrolled:') || !Array.isArray(entry.value)) continue;
        const list = entry.value as PreEnrolledStudent[];
        const target = list.find((p) => p.id === input.preEnrolledId);
        if (!target) continue;
        const updatedItem: PreEnrolledStudent = {
          ...target,
          fullName: safeName,
          ...(safePhone !== undefined ? { phone: safePhone } : {}),
          ...(safeStudentNumber !== undefined ? { studentNumber: safeStudentNumber } : {}),
          cohortId: input.cohortId,
          cohortName: safeCohortName,
        };
        if (key === 'preEnrolled:all' || key === `preEnrolled:${input.cohortId}`) {
          memoryCache.set(key, {
            value: list.map((p) => (p.id === input.preEnrolledId ? updatedItem : p)),
            expiresAt: entry.expiresAt,
          });
        } else {
          memoryCache.set(key, {
            value: list.filter((p) => p.id !== input.preEnrolledId),
            expiresAt: entry.expiresAt,
          });
        }
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }
}

export async function resetPreEnrolledStudentPassword(input: {
  preEnrolledId: string;
  plainPassword: string;
  mustChangePassword: boolean;
}): Promise<void> {
  const cleanPass = input.plainPassword.trim();
  if (cleanPass.length < 6) {
    throw new Error('يجب أن تتكون كلمة المرور من 6 خانات على الأقل.');
  }
  const defaultPinHash = await sha256Hex(cleanPass);
  const path = `preEnrolledStudents/${input.preEnrolledId}`;
  try {
    await withFirestoreRetry(() =>
      updateDoc(doc(db, 'preEnrolledStudents', input.preEnrolledId), {
        defaultPinHash,
        mustChangePassword: input.mustChangePassword,
        updatedAt: serverTimestamp(),
      })
    );
    patchMemoryArrayPrefix<PreEnrolledStudent>('preEnrolled:', (items) =>
      items.map((p) =>
        p.id === input.preEnrolledId
          ? { ...p, defaultPinHash, mustChangePassword: input.mustChangePassword }
          : p
      )
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function flagStudentMustChangePassword(
  studentId: string,
  mustChangePassword: boolean
): Promise<void> {
  const path = `students/${studentId}`;
  try {
    await withFirestoreRetry(() =>
      updateDoc(doc(db, 'students', studentId), {
        mustChangePassword,
        updatedAt: serverTimestamp(),
      })
    );
    memoryCache.delete(`student:${studentId}`);
    patchMemoryArrayPrefix<StudentProfile>('studentsList:', (items) =>
      items.map((s) => (s.id === studentId ? { ...s, mustChangePassword } : s))
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function listLecturesForCohort(
  cohortId: string,
  includeUnpublished = false,
  forceRefresh = false
): Promise<Lecture[]> {
  const path = 'lectures';
  return cachedRead(
    `lectures:cohort:${cohortId}:${includeUnpublished ? 'all' : 'pub'}`,
    MEMORY_CACHE_CATALOG_MS,
    async () => {
      try {
        const q = includeUnpublished
          ? query(collection(db, path), where('cohortId', '==', cohortId), limit(1000))
          : query(
              collection(db, path),
              where('cohortId', '==', cohortId),
              where('isPublished', '==', true),
              limit(1000)
            );
        const snap = await withFirestoreRetry(() => getDocs(q));
        const list: Lecture[] = [];
        let foundSchedules: CohortLevelSchedulesMap | null = null;
        let foundNotifMeta: CohortNotificationMeta | null = null;
        for (const d of snap.docs) {
          const data = d.data() as Omit<Lecture, 'id'>;
          if (isScheduleMetaLecture(data)) {
            foundSchedules = unpackLevelSchedulesSummary(data.summary);
            cohortScheduleDocIds.set(cohortId, d.id);
            continue;
          }
          if (isNotifMetaLecture(data)) {
            foundNotifMeta = unpackCohortNotifMeta(data.summary, cohortId);
            cohortNotifDocIds.set(cohortId, d.id);
            continue;
          }
          list.push(hydrateLectureDoc(d.id, data));
        }
        cohortSchedulesCache.set(cohortId, foundSchedules || {});
        cohortNotifMetaCache.set(cohortId, foundNotifMeta || { config: {}, announcements: [] });
        return list.sort(
          (a, b) => a.orderIndex - b.orderIndex || a.releaseAt.localeCompare(b.releaseAt)
        );
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function listAllLectures(forceRefresh = false): Promise<Lecture[]> {
  const path = 'lectures';
  return cachedRead(
    'lectures:all',
    MEMORY_CACHE_CATALOG_MS,
    async () => {
      try {
        const rawList = await fetchAllCollectionDocsPaginated<Omit<Lecture, 'id'>>(path, 1500);
        const list: Lecture[] = [];
        const foundByCohort = new Map<string, CohortLevelSchedulesMap>();
        const foundNotifByCohort = new Map<string, CohortNotificationMeta>();
        for (const item of rawList) {
          if (isScheduleMetaLecture(item)) {
            foundByCohort.set(item.cohortId, unpackLevelSchedulesSummary(item.summary));
            cohortScheduleDocIds.set(item.cohortId, item.id);
            continue;
          }
          if (isNotifMetaLecture(item)) {
            foundNotifByCohort.set(
              item.cohortId,
              unpackCohortNotifMeta(item.summary, item.cohortId)
            );
            cohortNotifDocIds.set(item.cohortId, item.id);
            continue;
          }
          list.push(hydrateLectureDoc(item.id, item));
        }
        cohortSchedulesCache.clear();
        foundByCohort.forEach((schedMap, cId) => {
          cohortSchedulesCache.set(cId, schedMap);
        });
        cohortNotifMetaCache.clear();
        foundNotifByCohort.forEach((notifMeta, cId) => {
          cohortNotifMetaCache.set(cId, notifMeta);
        });
        return list.sort(
          (a, b) => a.orderIndex - b.orderIndex || a.releaseAt.localeCompare(b.releaseAt)
        );
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function saveLecture(input: {
  id?: string;
  cohortId: string;
  levelName?: string;
  title: string;
  subject: SubjectName;
  lecturerName: string;
  orderIndex: number;
  releaseAt: string;
  durationMinutes: number;
  videoUrl: string;
  audioUrl?: string;
  summary: string;
  materials: LectureMaterial[];
  isPublished: boolean;
  notifyStudents?: boolean;
}): Promise<Lecture> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('يجب تسجيل الدخول أولاً.');

  const lectureId = input.id || `lec_${Date.now()}`;
  const path = `lectures/${lectureId}`;
  const parsedRelease = new Date(input.releaseAt);
  const releaseDate = Number.isNaN(parsedRelease.getTime()) ? new Date() : parsedRelease;
  const releaseTimestamp = Timestamp.fromDate(releaseDate);

  const sanitizedMaterials = input.materials
    .slice(0, FIELD_LIMITS.maxMaterials)
    .filter((m) => m.title.trim() && m.url.trim())
    .map((m) => ({
      title: clampString(m.title, FIELD_LIMITS.materialTitleMax),
      type: m.type,
      url: clampString(m.url, FIELD_LIMITS.materialUrlMax),
    }));

  const cleanTitle = clampString(input.title, FIELD_LIMITS.lectureTitleMax);
  const cleanLecturer = clampString(input.lecturerName, FIELD_LIMITS.lecturerNameMax);
  const cleanOrder = Math.max(0, Math.min(500, Math.round(input.orderIndex)));
  const cleanDuration = Math.max(1, Math.min(600, Math.round(input.durationMinutes)));
  const cleanVideoUrl = clampString(input.videoUrl, FIELD_LIMITS.videoUrlMax);
  const safeAudioUrl = clampString(input.audioUrl || '', FIELD_LIMITS.videoUrlMax);
  const packedSummary = packLectureSummary(input.summary, input.levelName);
  const unpacked = unpackLectureSummary(packedSummary);
  const releaseAtIso = releaseDate.toISOString();

  const notifyStudents = input.notifyStudents !== false;

  try {
    if (input.id) {
      await updateDoc(doc(db, 'lectures', lectureId), {
        cohortId: input.cohortId,
        title: cleanTitle,
        subject: input.subject,
        lecturerName: cleanLecturer,
        orderIndex: cleanOrder,
        releaseAt: releaseAtIso,
        releaseTimestamp,
        durationMinutes: cleanDuration,
        videoUrl: cleanVideoUrl,
        audioUrl: safeAudioUrl,
        summary: packedSummary,
        materials: sanitizedMaterials,
        isPublished: input.isPublished,
        notifyStudents,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, 'lectures', lectureId), {
        cohortId: input.cohortId,
        title: cleanTitle,
        subject: input.subject,
        lecturerName: cleanLecturer,
        orderIndex: cleanOrder,
        releaseAt: releaseAtIso,
        releaseTimestamp,
        durationMinutes: cleanDuration,
        videoUrl: cleanVideoUrl,
        audioUrl: safeAudioUrl,
        summary: packedSummary,
        materials: sanitizedMaterials,
        isPublished: input.isPublished,
        notifyStudents,
        createdBy: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    const nowTs = Timestamp.now();
    const savedLecture: Lecture = {
      id: lectureId,
      cohortId: input.cohortId,
      ...(unpacked.levelName ? { levelName: unpacked.levelName } : {}),
      title: cleanTitle,
      subject: input.subject,
      lecturerName: cleanLecturer,
      orderIndex: cleanOrder,
      releaseAt: releaseAtIso,
      releaseTimestamp,
      durationMinutes: cleanDuration,
      videoUrl: cleanVideoUrl,
      audioUrl: safeAudioUrl,
      summary: unpacked.summary,
      materials: sanitizedMaterials,
      isPublished: input.isPublished,
      notifyStudents,
      createdBy: uid,
      createdAt: nowTs,
      updatedAt: nowTs,
    };

    patchMemoryArrayPrefix<Lecture>('lectures:', (items) => {
      const without = items.filter((l) => l.id !== lectureId);
      return sortLecturesList(without);
    });
    for (const [key, entry] of Array.from(memoryCache.entries())) {
      if (!Array.isArray(entry.value)) continue;
      if (
        key === 'lectures:all' ||
        key === `lectures:cohort:${input.cohortId}:all` ||
        (key === `lectures:cohort:${input.cohortId}:pub` && savedLecture.isPublished)
      ) {
        const without = (entry.value as Lecture[]).filter((l) => l.id !== lectureId);
        memoryCache.set(key, {
          value: sortLecturesList([...without, savedLecture]),
          expiresAt: entry.expiresAt,
        });
      }
    }

    invalidateCohortCatalog(input.cohortId);
    return savedLecture;
  } catch (error) {
    handleFirestoreError(error, input.id ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function bulkImportLectures(input: {
  cohortId: string;
  rows: Array<{
    title: string;
    subject: SubjectName;
    levelName?: string;
    lecturerName: string;
    orderIndex: number;
    releaseAt: string;
    durationMinutes: number;
    videoUrl: string;
    audioUrl: string;
    summary: string;
    materials: LectureMaterial[];
    isPublished: boolean;
    notifyStudents?: boolean;
  }>;
}): Promise<{ importedCount: number; importedLectures: Lecture[] }> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('يجب تسجيل الدخول أولاً.');
  if (!input.cohortId || input.rows.length === 0) {
    return { importedCount: 0, importedLectures: [] };
  }

  const chunkSize = 200;
  const baseStamp = Date.now();
  let totalImported = 0;
  const importedLectures: Lecture[] = [];
  const nowTs = Timestamp.now();

  try {
    for (let i = 0; i < input.rows.length; i += chunkSize) {
      const slice = input.rows.slice(i, i + chunkSize);
      const batch = writeBatch(db);

      slice.forEach((row, offset) => {
        const globalIdx = i + offset;
        const lectureId = `lec_${baseStamp}_${globalIdx}`;
        const parsedDate = new Date(row.releaseAt);
        const safeDate = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;
        const releaseTimestamp = Timestamp.fromDate(safeDate);
        const cleanTitle = clampString(row.title, FIELD_LIMITS.lectureTitleMax);
        const rawLecturer = row.lecturerName.trim();
        const cleanLecturer = clampString(
          rawLecturer.length >= 2 ? rawLecturer : 'الشيخ المحاضر',
          FIELD_LIMITS.lecturerNameMax
        );
        const cleanOrder = Math.max(0, Math.min(500, Math.round(row.orderIndex)));
        const cleanDuration = Math.max(1, Math.min(600, Math.round(row.durationMinutes || 45)));
        const cleanVideoUrl = clampString(row.videoUrl || '', FIELD_LIMITS.videoUrlMax);
        const cleanAudioUrl = clampString(row.audioUrl || '', FIELD_LIMITS.videoUrlMax);
        const packedSummary = packLectureSummary(row.summary || '', row.levelName);
        const unpacked = unpackLectureSummary(packedSummary);
        const releaseAtIso = safeDate.toISOString();
        const sanitizedMaterials = row.materials
          .slice(0, FIELD_LIMITS.maxMaterials)
          .filter((m) => m.title.trim() && m.url.trim())
          .map((m) => ({
            title: clampString(m.title, FIELD_LIMITS.materialTitleMax),
            type: m.type,
            url: clampString(m.url, FIELD_LIMITS.materialUrlMax),
          }));

        const rowNotifyStudents = row.notifyStudents !== false;
        batch.set(doc(db, 'lectures', lectureId), {
          cohortId: input.cohortId,
          title: cleanTitle,
          subject: row.subject,
          lecturerName: cleanLecturer,
          orderIndex: cleanOrder,
          releaseAt: releaseAtIso,
          releaseTimestamp,
          durationMinutes: cleanDuration,
          videoUrl: cleanVideoUrl,
          audioUrl: cleanAudioUrl,
          summary: packedSummary,
          materials: sanitizedMaterials,
          isPublished: row.isPublished,
          notifyStudents: rowNotifyStudents,
          createdBy: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        importedLectures.push({
          id: lectureId,
          cohortId: input.cohortId,
          ...(unpacked.levelName ? { levelName: unpacked.levelName } : {}),
          title: cleanTitle,
          subject: row.subject,
          lecturerName: cleanLecturer,
          orderIndex: cleanOrder,
          releaseAt: releaseAtIso,
          releaseTimestamp,
          durationMinutes: cleanDuration,
          videoUrl: cleanVideoUrl,
          audioUrl: cleanAudioUrl,
          summary: unpacked.summary,
          materials: sanitizedMaterials,
          isPublished: row.isPublished,
          notifyStudents: rowNotifyStudents,
          createdBy: uid,
          createdAt: nowTs,
          updatedAt: nowTs,
        });
      });

      await withFirestoreRetry(() => batch.commit());
      totalImported += slice.length;
    }

    const publishedImports = importedLectures.filter((l) => l.isPublished);
    for (const [key, entry] of Array.from(memoryCache.entries())) {
      if (!Array.isArray(entry.value)) continue;
      if (key === 'lectures:all' || key === `lectures:cohort:${input.cohortId}:all`) {
        memoryCache.set(key, {
          value: sortLecturesList([...(entry.value as Lecture[]), ...importedLectures]),
          expiresAt: entry.expiresAt,
        });
      } else if (key === `lectures:cohort:${input.cohortId}:pub` && publishedImports.length > 0) {
        memoryCache.set(key, {
          value: sortLecturesList([...(entry.value as Lecture[]), ...publishedImports]),
          expiresAt: entry.expiresAt,
        });
      }
    }

    invalidateCohortCatalog(input.cohortId);
    return { importedCount: totalImported, importedLectures };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'lectures/bulk');
  }
}

export async function deleteLecture(lectureId: string): Promise<void> {
  const path = `lectures/${lectureId}`;
  try {
    await withFirestoreRetry(() => deleteDoc(doc(db, 'lectures', lectureId)));
    patchMemoryArrayPrefix<Lecture>('lectures:', (items) =>
      items.filter((l) => l.id !== lectureId)
    );
    invalidateCohortCatalog();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listQuizzesForCohort(
  cohortId: string,
  includeUnpublished = false,
  forceRefresh = false
): Promise<Quiz[]> {
  const path = 'quizzes';
  return cachedRead(
    `quizzes:cohort:${cohortId}:${includeUnpublished ? 'all' : 'pub'}`,
    MEMORY_CACHE_CATALOG_MS,
    async () => {
      try {
        const q = includeUnpublished
          ? query(collection(db, path), where('cohortId', '==', cohortId), limit(1000))
          : query(
              collection(db, path),
              where('cohortId', '==', cohortId),
              where('isPublished', '==', true),
              limit(1000)
            );
        const snap = await withFirestoreRetry(() => getDocs(q));
        return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Quiz, 'id'>) }));
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function listAllQuizzes(forceRefresh = false): Promise<Quiz[]> {
  const path = 'quizzes';
  return cachedRead(
    'quizzes:all',
    MEMORY_CACHE_CATALOG_MS,
    async () => {
      try {
        return await fetchAllCollectionDocsPaginated<Omit<Quiz, 'id'>>(path, 1500);
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function saveQuiz(input: {
  id?: string;
  cohortId: string;
  lectureId: string;
  lectureTitle: string;
  title: string;
  instructions: string;
  openAt: string;
  closeAt: string;
  durationMinutes: number;
  passingScore: number;
  questions: QuizQuestion[];
  externalUrl?: string;
  isPublished: boolean;
  notifyStudents?: boolean;
}): Promise<Quiz> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('يجب تسجيل الدخول أولاً.');

  const quizId = input.id || `quiz_${Date.now()}`;
  const path = `quizzes/${quizId}`;
  const openDate = new Date(input.openAt);
  const closeDate = new Date(input.closeAt);
  if (closeDate.getTime() <= openDate.getTime()) {
    throw new Error('يجب أن يكون موعد إغلاق الاختبار بعد موعد الفتح.');
  }

  const rawExternalUrl = (input.externalUrl || '').trim();
  const normalizedExternalUrl = rawExternalUrl ? normalizeExternalUrl(rawExternalUrl) : '';
  if (rawExternalUrl && !isSafeHttpUrl(normalizedExternalUrl)) {
    throw new Error('رابط الاختبار الخارجي غير صالح. يرجى إدخال رابط يبدأ بـ https://');
  }
  const cleanExternalUrl = normalizedExternalUrl.slice(0, FIELD_LIMITS.externalQuizUrlMax);

  const sanitizedQuestions = cleanExternalUrl
    ? []
    : input.questions
        .slice(0, FIELD_LIMITS.maxQuestions)
        .map((q) => ({
          prompt: clampString(q.prompt, FIELD_LIMITS.questionPromptMax),
          options: q.options.slice(0, 6).map((opt) => clampString(opt, 200)),
          correctIndex: Math.max(0, Math.min(q.options.length - 1, Math.round(q.correctIndex))),
        }));

  if (!cleanExternalUrl && sanitizedQuestions.length === 0) {
    throw new Error('أضف سؤالاً واحداً على الأقل أو أدخل رابط اختبار خارجي.');
  }

  const cleanLectureTitle = clampString(input.lectureTitle, FIELD_LIMITS.lectureTitleMax);
  const cleanTitle = clampString(input.title, FIELD_LIMITS.quizTitleMax);
  const cleanInstructions = clampString(input.instructions, FIELD_LIMITS.quizInstructionsMax);
  const openAtIso = openDate.toISOString();
  const closeAtIso = closeDate.toISOString();
  const openTimestamp = Timestamp.fromDate(openDate);
  const closeTimestamp = Timestamp.fromDate(closeDate);
  const cleanDuration = Math.max(1, Math.min(300, Math.round(input.durationMinutes)));
  const cleanPassing = Math.max(0, Math.min(100, Math.round(input.passingScore)));

  const notifyStudents = input.notifyStudents !== false;

  try {
    if (input.id) {
      await updateDoc(doc(db, 'quizzes', quizId), {
        cohortId: input.cohortId,
        lectureId: input.lectureId,
        lectureTitle: cleanLectureTitle,
        title: cleanTitle,
        instructions: cleanInstructions,
        openAt: openAtIso,
        closeAt: closeAtIso,
        openTimestamp,
        closeTimestamp,
        durationMinutes: cleanDuration,
        passingScore: cleanPassing,
        questions: sanitizedQuestions,
        externalUrl: cleanExternalUrl,
        isPublished: input.isPublished,
        notifyStudents,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, 'quizzes', quizId), {
        cohortId: input.cohortId,
        lectureId: input.lectureId,
        lectureTitle: cleanLectureTitle,
        title: cleanTitle,
        instructions: cleanInstructions,
        openAt: openAtIso,
        closeAt: closeAtIso,
        openTimestamp,
        closeTimestamp,
        durationMinutes: cleanDuration,
        passingScore: cleanPassing,
        questions: sanitizedQuestions,
        ...(cleanExternalUrl ? { externalUrl: cleanExternalUrl } : {}),
        isPublished: input.isPublished,
        notifyStudents,
        createdBy: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    const nowTs = Timestamp.now();
    const savedQuiz: Quiz = {
      id: quizId,
      cohortId: input.cohortId,
      lectureId: input.lectureId,
      lectureTitle: cleanLectureTitle,
      title: cleanTitle,
      instructions: cleanInstructions,
      openAt: openAtIso,
      closeAt: closeAtIso,
      openTimestamp,
      closeTimestamp,
      durationMinutes: cleanDuration,
      passingScore: cleanPassing,
      questions: sanitizedQuestions,
      ...(cleanExternalUrl ? { externalUrl: cleanExternalUrl } : {}),
      isPublished: input.isPublished,
      notifyStudents,
      createdBy: uid,
      createdAt: nowTs,
      updatedAt: nowTs,
    };

    patchMemoryArrayPrefix<Quiz>('quizzes:', (items) => items.filter((q) => q.id !== quizId));
    for (const [key, entry] of Array.from(memoryCache.entries())) {
      if (!Array.isArray(entry.value)) continue;
      if (
        key === 'quizzes:all' ||
        key === `quizzes:cohort:${input.cohortId}:all` ||
        (key === `quizzes:cohort:${input.cohortId}:pub` && savedQuiz.isPublished)
      ) {
        const without = (entry.value as Quiz[]).filter((q) => q.id !== quizId);
        memoryCache.set(key, {
          value: [...without, savedQuiz],
          expiresAt: entry.expiresAt,
        });
      }
    }

    invalidateCohortCatalog(input.cohortId);
    return savedQuiz;
  } catch (error) {
    handleFirestoreError(error, input.id ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteQuiz(quizId: string): Promise<void> {
  const path = `quizzes/${quizId}`;
  try {
    await withFirestoreRetry(() => deleteDoc(doc(db, 'quizzes', quizId)));

    // Cascade-delete all student submissions belonging to the deleted quiz
    const subsQuery = query(
      collection(db, 'quizSubmissions'),
      where('quizId', '==', quizId),
      limit(400)
    );
    for (let page = 0; page < 100; page += 1) {
      const snap = await withFirestoreRetry(() => getDocs(subsQuery));
      if (snap.empty) break;
      const batch = writeBatch(db);
      snap.docs.forEach((d) => batch.delete(d.ref));
      await withFirestoreRetry(() => batch.commit());
      if (snap.docs.length < 400) break;
    }

    patchMemoryArrayPrefix<Quiz>('quizzes:', (items) => items.filter((q) => q.id !== quizId));
    patchMemoryArrayPrefix<QuizSubmission>('submissions:', (items) =>
      items.filter((s) => s.quizId !== quizId)
    );
    invalidateCohortCatalog();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listSubmissionsForStudent(
  uid: string,
  forceRefresh = false
): Promise<QuizSubmission[]> {
  const path = 'quizSubmissions';
  return cachedRead(
    `submissions:student:${uid}`,
    MEMORY_CACHE_SHORT_MS,
    async () => {
      try {
        const q = query(collection(db, path), where('studentId', '==', uid), limit(500));
        const snap = await withFirestoreRetry(() => getDocs(q));
        return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<QuizSubmission, 'id'>) }));
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function listAllSubmissions(
  cohortId?: string,
  forceRefresh = false
): Promise<QuizSubmission[]> {
  const path = 'quizSubmissions';
  return cachedRead(
    `submissions:all:${cohortId || 'all'}`,
    MEMORY_CACHE_SHORT_MS,
    async () => {
      try {
        if (cohortId) {
          return await fetchCohortCollectionDocsPaginated<Omit<QuizSubmission, 'id'>>(
            path,
            cohortId,
            500,
            100000
          );
        }
        return await fetchAllCollectionDocsPaginated<Omit<QuizSubmission, 'id'>>(
          path,
          500,
          100000
        );
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function listStudentsByRange(
  rangeStart: number,
  rangeEnd: number,
  cohortId?: string,
  forceRefresh = false
): Promise<StudentProfile[]> {
  const path = 'students';
  const start = Math.max(1, Math.round(rangeStart));
  const end = Math.max(start, Math.round(rangeEnd));
  return cachedRead(
    `studentsRange:${cohortId || 'all'}:${start}:${end}`,
    MEMORY_CACHE_SHORT_MS,
    async () => {
      try {
        const constraints = [
          where('studentNumber', '>=', start),
          where('studentNumber', '<=', end),
        ];
        if (cohortId) {
          constraints.push(where('cohortId', '==', cohortId));
        }
        const q = query(collection(db, path), ...constraints, limit(500));
        const snap = await withFirestoreRetry(() => getDocs(q));
        return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<StudentProfile, 'id'>) }));
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function listPreEnrolledByRange(
  rangeStart: number,
  rangeEnd: number,
  cohortId?: string,
  forceRefresh = false
): Promise<PreEnrolledStudent[]> {
  const path = 'preEnrolledStudents';
  const start = Math.max(1, Math.round(rangeStart));
  const end = Math.max(start, Math.round(rangeEnd));
  return cachedRead(
    `preEnrolledRange:${cohortId || 'all'}:${start}:${end}`,
    MEMORY_CACHE_SHORT_MS,
    async () => {
      try {
        const constraints = [
          where('studentNumber', '>=', start),
          where('studentNumber', '<=', end),
        ];
        if (cohortId) {
          constraints.push(where('cohortId', '==', cohortId));
        }
        const q = query(collection(db, path), ...constraints, limit(500));
        const snap = await withFirestoreRetry(() => getDocs(q));
        return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PreEnrolledStudent, 'id'>) }));
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function listSubmissionsByRange(
  rangeStart: number,
  rangeEnd: number,
  cohortId?: string,
  forceRefresh = false
): Promise<QuizSubmission[]> {
  const path = 'quizSubmissions';
  const start = Math.max(1, Math.round(rangeStart));
  const end = Math.max(start, Math.round(rangeEnd));
  return cachedRead(
    `submissionsRange:${cohortId || 'all'}:${start}:${end}`,
    MEMORY_CACHE_SHORT_MS,
    async () => {
      try {
        const constraints = [
          where('studentNumber', '>=', start),
          where('studentNumber', '<=', end),
        ];
        if (cohortId) {
          constraints.push(where('cohortId', '==', cohortId));
        }
        const q = query(collection(db, path), ...constraints, limit(1000));
        const snap = await withFirestoreRetry(() => getDocs(q));
        return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<QuizSubmission, 'id'>) }));
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function assignSequentialStudentNumbers(input: {
  students: StudentProfile[];
  preEnrolled: PreEnrolledStudent[];
  submissions?: QuizSubmission[];
  cohortId?: string;
}): Promise<{ assignedCount: number; updatedStudentNums: Map<string, number> }> {
  const scopeStudents = input.cohortId && input.cohortId !== 'all'
    ? input.students.filter((s) => s.cohortId === input.cohortId)
    : input.students;
  const scopePre = input.cohortId && input.cohortId !== 'all'
    ? input.preEnrolled.filter((p) => p.cohortId === input.cohortId)
    : input.preEnrolled;

  type MergedEntry = {
    email: string;
    fullName: string;
    studentDocId?: string;
    preEnrolledId?: string;
    existingNum?: number;
  };
  const byEmail = new Map<string, MergedEntry>();
  for (const s of scopeStudents) {
    const email = s.email.trim().toLowerCase();
    byEmail.set(email, {
      email,
      fullName: s.fullName,
      studentDocId: s.id,
      existingNum: s.studentNumber,
    });
  }
  for (const p of scopePre) {
    const email = p.email.trim().toLowerCase();
    const existing = byEmail.get(email);
    if (existing) {
      existing.preEnrolledId = p.id;
      if (!existing.existingNum && p.studentNumber) existing.existingNum = p.studentNumber;
    } else {
      byEmail.set(email, {
        email,
        fullName: p.fullName,
        preEnrolledId: p.id,
        existingNum: p.studentNumber,
      });
    }
  }

  const sorted = Array.from(byEmail.values()).sort((a, b) =>
    compareArabicNames(a.fullName, b.fullName)
  );
  const updatedStudentNums = new Map<string, number>();
  const ops: Array<{ ref: ReturnType<typeof doc>; num: number }> = [];

  sorted.forEach((entry, idx) => {
    const num = idx + 1;
    updatedStudentNums.set(entry.email, num);
    if (entry.studentDocId) {
      ops.push({ ref: doc(db, 'students', entry.studentDocId), num });
    }
    if (entry.preEnrolledId) {
      ops.push({ ref: doc(db, 'preEnrolledStudents', entry.preEnrolledId), num });
    }
  });

  if (input.submissions && input.submissions.length > 0) {
    for (const sub of input.submissions) {
      const num = updatedStudentNums.get(sub.studentEmail.trim().toLowerCase());
      if (num && sub.studentNumber !== num) {
        ops.push({ ref: doc(db, 'quizSubmissions', sub.id), num });
      }
    }
  }

  for (let i = 0; i < ops.length; i += 400) {
    const batch = writeBatch(db);
    for (const op of ops.slice(i, i + 400)) {
      const isSub = op.ref.path.startsWith('quizSubmissions/');
      batch.update(
        op.ref,
        isSub
          ? { studentNumber: op.num }
          : { studentNumber: op.num, updatedAt: serverTimestamp() }
      );
    }
    await withFirestoreRetry(() => batch.commit());
  }

  invalidateMemoryPrefix('studentsList:');
  invalidateMemoryPrefix('preEnrolled:');
  invalidateMemoryPrefix('submissions:');
  return { assignedCount: sorted.length, updatedStudentNums };
}

export async function submitQuizAttempt(input: {
  quiz: Quiz;
  student: StudentProfile;
  answers: number[];
}): Promise<QuizSubmission> {
  const submissionId = `${input.quiz.id}_${input.student.uid}`;
  const path = `quizSubmissions/${submissionId}`;

  const totalQuestions = input.quiz.questions.length;
  let correctCount = 0;
  input.quiz.questions.forEach((q, idx) => {
    if (input.answers[idx] === q.correctIndex) {
      correctCount += 1;
    }
  });
  const score = Math.round((correctCount / Math.max(1, totalQuestions)) * 100);
  const studentName = clampString(input.student.fullName, FIELD_LIMITS.studentNameMax);
  const studentEmail = clampString(input.student.email, FIELD_LIMITS.emailMax);
  const studentNumber =
    typeof input.student.studentNumber === 'number' && input.student.studentNumber >= 1
      ? Math.round(input.student.studentNumber)
      : undefined;
  const roundedAnswers = input.answers.map((a) => Math.round(a));

  try {
    // Single atomic write on submit — zero post-write getDoc read
    await withFirestoreRetry(() =>
      setDoc(doc(db, 'quizSubmissions', submissionId), {
        quizId: input.quiz.id,
        lectureId: input.quiz.lectureId,
        cohortId: input.quiz.cohortId,
        studentId: input.student.uid,
        studentName,
        studentEmail,
        ...(studentNumber !== undefined ? { studentNumber } : {}),
        answers: roundedAnswers,
        score,
        correctCount,
        totalQuestions,
        submittedAt: serverTimestamp(),
      })
    );

    const result: QuizSubmission = {
      id: submissionId,
      quizId: input.quiz.id,
      lectureId: input.quiz.lectureId,
      cohortId: input.quiz.cohortId,
      studentId: input.student.uid,
      studentName,
      studentEmail,
      ...(studentNumber !== undefined ? { studentNumber } : {}),
      answers: roundedAnswers,
      score,
      correctCount,
      totalQuestions,
      submittedAt: Timestamp.now(),
    };

    // Update cached submissions in memory cleanly so no re-fetch is needed
    const cacheKey = `submissions:student:${input.student.uid}`;
    const existingCache = memoryCache.get(cacheKey);
    if (existingCache && Array.isArray(existingCache.value)) {
      const list = existingCache.value as QuizSubmission[];
      memoryCache.set(cacheKey, {
        value: [...list.filter((s) => s.id !== result.id), result],
        expiresAt: Date.now() + MEMORY_CACHE_SHORT_MS,
      });
    }
    invalidateMemoryPrefix('submissions:all:');

    return result;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

/**
 * Explicit admin-only curriculum seeder (9 docs total <= 10 cap, idempotent).
 */
export async function seedSampleCurriculum(): Promise<{ created: boolean; message: string }> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('يجب تسجيل الدخول كمشرف أولاً.');

  const existingCohort = await getDoc(doc(db, 'cohorts', 'cohort_zulfi_3'));
  if (existingCohort.exists()) {
    return { created: false, message: 'الدفعات والمحاضرات التجريبية مضافة مسبقاً.' };
  }

  const now = Date.now();
  const dayMs = 86_400_000;
  const codeHash2 = await sha256Hex('ZULFI-202');
  const codeHash3 = await sha256Hex('ZULFI-303');

  const cohortsBatch = writeBatch(db);

  // 1. Two cohorts
  cohortsBatch.set(doc(db, 'cohorts', 'cohort_zulfi_2'), {
    name: 'الدفعة الثانية — المستوى المتوسط',
    description: 'مسار متابعة دراسة المتون الفقهية وأصول التفسير للدفعة الثانية.',
    termLabel: 'الفصل الدراسي الأول ١٤٤٨ هـ',
    isActive: true,
    requiresCode: true,
    accessCodeHash: codeHash2,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  cohortsBatch.set(doc(db, 'cohorts', 'cohort_zulfi_3'), {
    name: 'الدفعة الثالثة — برنامج التأصيل الشرعي',
    description: 'البرنامج التأسيسي الشامل في العقيدة والفقه والحديث والتزكية لطلبة الدفعة الثالثة.',
    termLabel: 'العام الدراسي ١٤٤٨ هـ',
    isActive: true,
    requiresCode: false,
    accessCodeHash: codeHash3,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  // 2. Four lectures (3 released, 1 upcoming in 2 days)
  const lecturesBatch = writeBatch(db);
  const lec1Date = new Date(now - 5 * dayMs);
  const lec2Date = new Date(now - 3 * dayMs);
  const lec3Date = new Date(now - 1 * dayMs);
  const lec4Date = new Date(now + 2 * dayMs);

  lecturesBatch.set(doc(db, 'lectures', 'lec_z3_aqeedah_1'), {
    cohortId: 'cohort_zulfi_3',
    title: 'المحاضرة الأولى: مدخل إلى علم العقيدة وأصول الإيمان',
    subject: 'العقيدة',
    lecturerName: 'فضيلة الشيخ د. عبد الرحمن الزلفي',
    orderIndex: 1,
    releaseAt: lec1Date.toISOString(),
    releaseTimestamp: Timestamp.fromDate(lec1Date),
    durationMinutes: 48,
    videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    audioUrl: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3',
    summary:
      'تتناول هذه المحاضرة التأسيسية تعريف العقيدة الإسلامية، ومصادر التلقي عند أهل السنة والجماعة، وأهمية البدء بتصحيح التوحيد قبل الخوض في الفروع، مع بيان ثمرات الإيمان بالله وملائكته وكتبه ورسله واليوم الآخر والقدر خيره وشره.',
    materials: [
      {
        title: 'ملخص المحاضرة الأولى — أصول العقيدة (PDF)',
        type: 'pdf',
        url: 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf',
      },
      {
        title: 'التسجيل الصوتي للمحاضرة الأولى (MP3)',
        type: 'audio',
        url: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3',
      },
    ],
    isPublished: true,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  lecturesBatch.set(doc(db, 'lectures', 'lec_z3_fiqh_2'), {
    cohortId: 'cohort_zulfi_3',
    title: 'المحاضرة الثانية: فقه الطهارة — أحكام المياه والآنية',
    subject: 'الفقه',
    lecturerName: 'د. صالح بن محمد التميمي',
    orderIndex: 2,
    releaseAt: lec2Date.toISOString(),
    releaseTimestamp: Timestamp.fromDate(lec2Date),
    durationMinutes: 55,
    videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    summary:
      'شرح تفصيلي لكتاب الطهارة من عمدة الفقه: أقسام المياه عند الفقهاء، الفرق بين الماء الطهور والنجس، القواعد الفقهية في إزالة النجاسات، ومسائل معاصرة في الطهارة.',
    materials: [
      {
        title: 'مذكرة فقه الطهارة — الدرس الأول',
        type: 'pdf',
        url: 'https://shamela.ws/',
      },
      {
        title: 'جدول مقارنة أقسام المياه',
        type: 'notes',
        url: 'https://dorar.net/feqhia',
      },
    ],
    isPublished: true,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  lecturesBatch.set(doc(db, 'lectures', 'lec_z3_hadith_3'), {
    cohortId: 'cohort_zulfi_3',
    title: 'المحاضرة الثالثة: شرح الأربعين النووية — حديث إنما الأعمال بالنيات',
    subject: 'الحديث',
    lecturerName: 'فضيلة الشيخ د. عبد الرحمن الزلفي',
    orderIndex: 3,
    releaseAt: lec3Date.toISOString(),
    releaseTimestamp: Timestamp.fromDate(lec3Date),
    durationMinutes: 42,
    videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    summary:
      'وقفة حديثية وفقهية مع الحديث الأول من الأربعين النووية: ترجمة أمير المؤمنين عمر بن الخطاب رضي الله عنه، معنى النية ومحلها، والفرق بين الإخلاص والرياء في طلب العلم الشرعي.',
    materials: [
      {
        title: 'متن الأربعين النووية مشكولاً ومفهرساً',
        type: 'pdf',
        url: 'https://sunnah.com/nawawi40',
      },
    ],
    isPublished: true,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  lecturesBatch.set(doc(db, 'lectures', 'lec_z3_tafseer_4'), {
    cohortId: 'cohort_zulfi_3',
    title: 'المحاضرة الرابعة: مدخل إلى علم التزكية وإصلاح القلوب',
    subject: 'التزكية',
    lecturerName: 'د. ناصر بن علي العتيبي',
    orderIndex: 4,
    releaseAt: lec4Date.toISOString(),
    releaseTimestamp: Timestamp.fromDate(lec4Date),
    durationMinutes: 50,
    videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    audioUrl: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3',
    summary:
      'تُفتح هذه المحاضرة في موعدها المجدول وتتناول مقاصد علم التزكية، وأعمال القلوب، وأثر مراقبة الله في ثبات طالب العلم.',
    materials: [
      {
        title: 'مختصر فوائد التزكية والسلوك (PDF)',
        type: 'pdf',
        url: 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf',
      },
    ],
    isPublished: true,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  // 3. Three quizzes (1 closed, 1 currently open, 1 upcoming)
  const quizzesBatch = writeBatch(db);
  const closedOpen = new Date(now - 5 * dayMs);
  const closedClose = new Date(now - 2 * dayMs);
  const openStart = new Date(now - 12 * 3600_000);
  const openEnd = new Date(now + 48 * 3600_000);
  const upcomingOpen = new Date(now + 2 * dayMs);
  const upcomingClose = new Date(now + 5 * dayMs);

  quizzesBatch.set(doc(db, 'quizzes', 'quiz_z3_aqeedah_1'), {
    cohortId: 'cohort_zulfi_3',
    lectureId: 'lec_z3_aqeedah_1',
    lectureTitle: 'المحاضرة الأولى: مدخل إلى علم العقيدة وأصول الإيمان',
    title: 'اختبار المحاضرة الأولى — أصول العقيدة',
    instructions: 'اختبار تقييمي حول مفاهيم العقيدة ومصادر التلقي، مغلق بعد انتهاء المهلة.',
    openAt: closedOpen.toISOString(),
    closeAt: closedClose.toISOString(),
    openTimestamp: Timestamp.fromDate(closedOpen),
    closeTimestamp: Timestamp.fromDate(closedClose),
    durationMinutes: 15,
    passingScore: 60,
    questions: [
      {
        prompt: 'ما المصدر الأساسي الأول لتلقي العقيدة الإسلامية عند أهل السنة والجماعة؟',
        options: ['القرآن الكريم والسنة الصحيحة', 'القياس العقلي المجرد', 'الإلهام والذوق', 'اجتهادات الفلاسفة'],
        correctIndex: 0,
      },
      {
        prompt: 'كم عدد أركان الإيمان الواردة في حديث جبريل عليه السلام؟',
        options: ['خمسة أركان', 'ستة أركان', 'سبعة أركان', 'أربعة أركان'],
        correctIndex: 1,
      },
    ],
    isPublished: true,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  quizzesBatch.set(doc(db, 'quizzes', 'quiz_z3_fiqh_2'), {
    cohortId: 'cohort_zulfi_3',
    lectureId: 'lec_z3_fiqh_2',
    lectureTitle: 'المحاضرة الثانية: فقه الطهارة — أحكام المياه والآنية',
    title: 'اختبار المحاضرة الثانية — فقه الطهارة والمياه',
    instructions: 'أجب عن جميع الأسئلة قبل موعد إغلاق الاختبار المحدد. يُسمح بمحاولة واحدة فقط.',
    openAt: openStart.toISOString(),
    closeAt: openEnd.toISOString(),
    openTimestamp: Timestamp.fromDate(openStart),
    closeTimestamp: Timestamp.fromDate(openEnd),
    durationMinutes: 20,
    passingScore: 60,
    questions: [
      {
        prompt: 'أي من الآتي ينطبق على الماء الطهور؟',
        options: [
          'طاهر في نفسه مطهر لغيره',
          'طاهر في نفسه غير مطهر لغيره',
          'متغير الطعم واللون والريح بنجاسة',
          'لا يجوز الوضوء به مطلقاً',
        ],
        correctIndex: 0,
      },
      {
        prompt: 'إذا وقع في الماء الكثير نجاسة ولم يتغير أحد أوصافه الثلاثة فحكمه:',
        options: ['ينجس بمجرد الملاقاة', 'يبقى طهوراً على الراجح', 'يُكره استعماله فقط', 'يتحول إلى طاهر غير مطهر'],
        correctIndex: 1,
      },
      {
        prompt: 'ما المقصود بالنية في الطهارة عند جمهور الفقهاء؟',
        options: ['التلفظ باللسان جهراً', 'قصد القلب للعبادة تمييزاً لها عن العادة', 'غسل اليدين قبل الاستيقاظ', 'المضمضة والاستنشاق'],
        correctIndex: 1,
      },
    ],
    isPublished: true,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  quizzesBatch.set(doc(db, 'quizzes', 'quiz_z3_tafseer_4'), {
    cohortId: 'cohort_zulfi_3',
    lectureId: 'lec_z3_tafseer_4',
    lectureTitle: 'المحاضرة الرابعة: مدخل إلى علم التزكية وإصلاح القلوب',
    title: 'اختبار المحاضرة الرابعة — أصول التزكية',
    instructions: 'يُفتح الاختبار فور نزول المحاضرة الرابعة ويغلق بعد ثلاثة أيام.',
    openAt: upcomingOpen.toISOString(),
    closeAt: upcomingClose.toISOString(),
    openTimestamp: Timestamp.fromDate(upcomingOpen),
    closeTimestamp: Timestamp.fromDate(upcomingClose),
    durationMinutes: 15,
    passingScore: 70,
    questions: [
      {
        prompt: 'ما الأساس الأول في تزكية النفس عند أهل السنة والجماعة؟',
        options: ['إخلاص التوحيد والمتابعة الشرعية', 'الاعتماد على المجاهدات غير المشروعة', 'الانعزال التام عن طلب العلم', 'الزهد في الفرائض'],
        correctIndex: 0,
      },
    ],
    isPublished: true,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    await cohortsBatch.commit();
    await lecturesBatch.commit();
    await quizzesBatch.commit();
    return {
      created: true,
      message: 'تمت إضافة دفعتين و ٤ محاضرات و ٣ اختبارات مجدولة بنجاح.',
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'batch_seed');
  }
}
