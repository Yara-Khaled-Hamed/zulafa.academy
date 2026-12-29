import { Timestamp } from 'firebase/firestore';
import {
  getAudioUrlInfo,
  getDriveStreamProxyUrl,
  getPdfUrlInfo,
  getTelegramStreamProxyUrl,
  normalizeExternalUrl,
  resolveTelegramMediaClient,
} from './scheduleUtils';
import type {
  Cohort,
  CohortLevelSchedulesMap,
  CohortNotificationMeta,
  Lecture,
  Quiz,
  QuizSubmission,
  StudentProfile,
} from '../types/academy';

const OFFLINE_CACHE_NAME = 'zulfi-offline-media-v1';
const OFFLINE_INDEX_KEY = 'zulfi_offline_media_index_v1';
const OFFLINE_MEDIA_EVENT = 'zulfi:offline-media-changed';
const COMPLETION_EVENT = 'zulfi:lecture-completion-changed';
const MEDIA_POS_EVENT = 'zulfi:media-position-changed';
const LAST_LECTURE_EVENT = 'zulfi:last-lecture-changed';
const QUIZ_DRAFT_EVENT = 'zulfi:quiz-draft-changed';
const WORKSPACE_CACHE_PREFIX = 'zulfi_workspace_snapshot_v1_';
const COHORT_CATALOG_PREFIX = 'zulfi_cohort_catalog_v1_';
const QUIZ_DRAFT_PREFIX = 'zulfi_quiz_draft_v1_';
const MEDIA_POS_PREFIX = 'zulfi_media_pos_v1_';
const LAST_ACTIVE_UID_KEY = 'zulfi_last_active_uid_v1';
const DEVICE_SESSION_ID_KEY = 'zulfi_device_session_id_v1';

export function getDeviceSessionId(): string {
  try {
    const existing = sessionStorage.getItem(DEVICE_SESSION_ID_KEY);
    if (existing && existing.length <= 80) return existing;
    const generated = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    sessionStorage.setItem(DEVICE_SESSION_ID_KEY, generated);
    return generated;
  } catch {
    return `dev_${Date.now().toString(36)}`;
  }
}

export interface OfflineMediaRecord {
  key: string;
  originalUrl: string;
  title: string;
  kind: 'audio' | 'video' | 'pdf' | 'file';
  mimeType: string;
  sizeBytes: number;
  savedAt: number;
}

let offlineIndexCache: Record<string, OfflineMediaRecord> | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === OFFLINE_INDEX_KEY) {
      offlineIndexCache = null;
    }
  });
}

function hashOfflineKey(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function getCanonicalMediaKey(rawUrl: string): string {
  const normalized = normalizeExternalUrl(rawUrl) || rawUrl.trim();
  return `https://zulfi-offline.local/media/${hashOfflineKey(normalized)}`;
}

function readOfflineIndex(): Record<string, OfflineMediaRecord> {
  if (offlineIndexCache) return offlineIndexCache;
  try {
    const raw = localStorage.getItem(OFFLINE_INDEX_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, OfflineMediaRecord>) : {};
    offlineIndexCache = parsed;
    return parsed;
  } catch {
    offlineIndexCache = {};
    return offlineIndexCache;
  }
}

function writeOfflineIndex(index: Record<string, OfflineMediaRecord>): void {
  offlineIndexCache = index;
  try {
    localStorage.setItem(OFFLINE_INDEX_KEY, JSON.stringify(index));
  } catch {
    // Ignore storage quota errors
  }
  window.dispatchEvent(new CustomEvent(OFFLINE_MEDIA_EVENT));
}

export function getOfflineMediaRecord(rawUrl: string): OfflineMediaRecord | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  const key = getCanonicalMediaKey(rawUrl);
  const index = readOfflineIndex();
  return index[key] || null;
}

export function isMediaSavedOffline(rawUrl: string): boolean {
  return Boolean(getOfflineMediaRecord(rawUrl));
}

export function listOfflineMediaRecords(): OfflineMediaRecord[] {
  return Object.values(readOfflineIndex()).sort((a, b) => b.savedAt - a.savedAt);
}

export function subscribeOfflineMediaChanges(callback: () => void): () => void {
  const handler = () => callback();
  window.addEventListener(OFFLINE_MEDIA_EVENT, handler);
  return () => window.removeEventListener(OFFLINE_MEDIA_EVENT, handler);
}

export function formatBytesArabic(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} ك.ب`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} م.ب`;
}

async function resolveDownloadableFetchUrl(
  rawUrl: string,
  kindHint: 'audio' | 'video' | 'pdf' | 'file'
): Promise<{ fetchUrl: string; fallbackProxyUrl?: string; detectedKind: OfflineMediaRecord['kind'] }> {
  const audioInfo = getAudioUrlInfo(rawUrl);
  const pdfInfo = getPdfUrlInfo(rawUrl);

  if (audioInfo.kind === 'telegram-embed' || pdfInfo.isTelegramEmbed) {
    const tg = await resolveTelegramMediaClient(rawUrl);
    if (tg?.resolved) {
      if (kindHint === 'video' && tg.videoUrl) {
        return { fetchUrl: getTelegramStreamProxyUrl(tg.videoUrl), detectedKind: 'video' };
      }
      if (tg.audioUrl) {
        return { fetchUrl: getTelegramStreamProxyUrl(tg.audioUrl), detectedKind: 'audio' };
      }
      if (tg.documentUrl) {
        return {
          fetchUrl: getTelegramStreamProxyUrl(tg.documentUrl),
          detectedKind: kindHint === 'pdf' || tg.mediaKind === 'pdf' ? 'pdf' : kindHint,
        };
      }
      if (tg.videoUrl) {
        return { fetchUrl: getTelegramStreamProxyUrl(tg.videoUrl), detectedKind: 'video' };
      }
    }
    throw new Error('تعذر استخراج رابط الملف المباشر من تليجرام للحفظ بدون إنترنت.');
  }

  if (audioInfo.kind === 'drive' && audioInfo.driveId) {
    return {
      fetchUrl: getDriveStreamProxyUrl(audioInfo.driveId),
      detectedKind: kindHint,
    };
  }

  const directUrl = kindHint === 'pdf' ? pdfInfo.downloadUrl : audioInfo.downloadUrl || rawUrl;
  const normalizedDirect = normalizeExternalUrl(directUrl) || directUrl;
  const proxyUrl = `/api/media/proxy?url=${encodeURIComponent(normalizedDirect)}`;

  if (normalizedDirect.startsWith('/') || normalizedDirect.startsWith(window.location.origin)) {
    return { fetchUrl: normalizedDirect, detectedKind: kindHint };
  }

  return {
    fetchUrl: normalizedDirect,
    fallbackProxyUrl: proxyUrl,
    detectedKind: kindHint,
  };
}

export async function saveMediaForOffline(input: {
  url: string;
  title: string;
  kindHint: 'audio' | 'video' | 'pdf' | 'file';
  onProgress?: (percent: number | null) => void;
}): Promise<OfflineMediaRecord> {
  if (typeof caches === 'undefined') {
    throw new Error('المتصفح الحالي لا يدعم الحفظ للتشغيل بدون إنترنت.');
  }

  const { fetchUrl, fallbackProxyUrl, detectedKind } = await resolveDownloadableFetchUrl(
    input.url,
    input.kindHint
  );

  let response: Response | null = null;
  try {
    const directRes = await fetch(fetchUrl);
    if (directRes.ok) {
      response = directRes;
    }
  } catch {
    response = null;
  }

  if (!response && fallbackProxyUrl) {
    const proxiedRes = await fetch(fallbackProxyUrl);
    if (proxiedRes.ok) {
      response = proxiedRes;
    } else {
      throw new Error('تعذر تحميل الملف للحفظ بدون إنترنت. تأكد من صلاحية الرابط.');
    }
  }

  if (!response || !response.ok) {
    throw new Error('تعذر تنزيل الملف للحفظ بدون إنترنت.');
  }

  const contentType = response.headers.get('content-type') || 'application/octet-stream';
  if (/text\/html/i.test(contentType)) {
    throw new Error('هذا الرابط يشير إلى صفحة ويب وليس إلى ملف قابل للتشغيل بدون إنترنت.');
  }

  const totalHeader = response.headers.get('content-length');
  const totalBytes = totalHeader ? Number(totalHeader) : 0;

  let blob: Blob;
  if (response.body && totalBytes > 0 && input.onProgress) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loaded += value.byteLength;
        input.onProgress(Math.min(99, Math.round((loaded / totalBytes) * 100)));
      }
    }
    blob = new Blob(chunks as BlobPart[], { type: contentType });
  } else {
    input.onProgress?.(null);
    blob = await response.blob();
  }

  const cache = await caches.open(OFFLINE_CACHE_NAME);
  const key = getCanonicalMediaKey(input.url);
  const storedResponse = new Response(blob, {
    status: 200,
    headers: {
      'Content-Type': blob.type || contentType,
      'Content-Length': String(blob.size),
    },
  });
  await cache.put(key, storedResponse);

  const record: OfflineMediaRecord = {
    key,
    originalUrl: input.url,
    title: input.title,
    kind: detectedKind,
    mimeType: blob.type || contentType,
    sizeBytes: blob.size,
    savedAt: Date.now(),
  };

  const index = readOfflineIndex();
  index[key] = record;
  writeOfflineIndex(index);
  input.onProgress?.(100);
  return record;
}

export async function removeOfflineMedia(rawUrl: string): Promise<void> {
  const key = getCanonicalMediaKey(rawUrl);
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(OFFLINE_CACHE_NAME);
      await cache.delete(key);
    } catch {
      // Ignore cache delete errors
    }
  }
  const index = readOfflineIndex();
  if (index[key]) {
    delete index[key];
    writeOfflineIndex(index);
  }
}

export async function getOfflineMediaBlobUrl(
  rawUrl: string
): Promise<{ blobUrl: string; mimeType: string } | null> {
  if (!rawUrl || typeof caches === 'undefined') return null;
  const key = getCanonicalMediaKey(rawUrl);
  try {
    const cache = await caches.open(OFFLINE_CACHE_NAME);
    const match = await cache.match(key);
    if (!match) return null;
    const blob = await match.blob();
    if (!blob || blob.size === 0) return null;
    return {
      blobUrl: URL.createObjectURL(blob),
      mimeType: blob.type || match.headers.get('content-type') || 'application/octet-stream',
    };
  } catch {
    return null;
  }
}

// --- Lecture & External Quiz Completion Tracking (Signed ms: >0 completed, <0 unchecked) ---

export const EXTERNAL_QUIZ_COMPLETION_PREFIX = 'extquiz_';

export function toExternalQuizCompletionKey(quizId: string): string {
  return `${EXTERNAL_QUIZ_COMPLETION_PREFIX}${quizId}`;
}

function getCompletionStorageKey(uid: string): string {
  return `zulfi_completed_lectures_v1_${uid}`;
}

export function getCompletedLecturesRawMap(uid: string): Record<string, number> {
  if (!uid) return {};
  try {
    const raw = localStorage.getItem(getCompletionStorageKey(uid));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v) && v !== 0) {
        out[k] = Math.trunc(v);
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function getCompletedLecturesMap(uid: string): Record<string, number> {
  const raw = getCompletedLecturesRawMap(uid);
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v > 0) out[k] = v;
  }
  return out;
}

export function getCompletedLectureIds(uid: string): Set<string> {
  return new Set(Object.keys(getCompletedLecturesMap(uid)));
}

export function isLectureCompleted(uid: string, lectureId: string): boolean {
  if (!uid || !lectureId) return false;
  const map = getCompletedLecturesRawMap(uid);
  return (map[lectureId] || 0) > 0;
}

export function markLectureCompleted(
  uid: string,
  lectureId: string,
  completed = true
): void {
  if (!uid || !lectureId) return;
  const map = getCompletedLecturesRawMap(uid);
  const currentlyCompleted = (map[lectureId] || 0) > 0;
  if (currentlyCompleted === completed) return;

  map[lectureId] = completed ? Date.now() : -Date.now();

  try {
    localStorage.setItem(getCompletionStorageKey(uid), JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
  window.dispatchEvent(
    new CustomEvent(COMPLETION_EVENT, {
      detail: { uid, lectureId, completed, fromRemote: false },
    })
  );
}

export function mergeRemoteCompletedLectures(
  uid: string,
  remoteMap: Record<string, number> | undefined | null
): { changedLocal: boolean; needsUpload: boolean; mergedMap: Record<string, number> } {
  const localMap = getCompletedLecturesRawMap(uid);
  const remote = remoteMap && typeof remoteMap === 'object' ? remoteMap : {};
  const allKeys = new Set([...Object.keys(localMap), ...Object.keys(remote)]);
  const mergedEntries: Array<[string, number]> = [];
  let changedLocal = false;
  let needsUpload = false;

  for (const k of allKeys) {
    const lVal = typeof localMap[k] === 'number' && Number.isFinite(localMap[k]) ? Math.trunc(localMap[k]) : 0;
    const rVal = typeof remote[k] === 'number' && Number.isFinite(remote[k]) ? Math.trunc(remote[k]) : 0;
    if (lVal === 0 && rVal === 0) continue;

    if (Math.abs(rVal) > Math.abs(lVal)) {
      mergedEntries.push([k, rVal]);
      if (lVal !== rVal) changedLocal = true;
    } else if (Math.abs(lVal) > Math.abs(rVal)) {
      mergedEntries.push([k, lVal]);
      needsUpload = true;
    } else {
      mergedEntries.push([k, rVal || lVal]);
    }
  }

  mergedEntries.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  const capped = mergedEntries.slice(0, 600);
  const mergedMap: Record<string, number> = {};
  for (const [k, v] of capped) {
    mergedMap[k] = v;
  }

  if (changedLocal) {
    try {
      localStorage.setItem(getCompletionStorageKey(uid), JSON.stringify(mergedMap));
    } catch {
      // Ignore storage errors
    }
    window.dispatchEvent(
      new CustomEvent(COMPLETION_EVENT, { detail: { uid, fromRemote: true } })
    );
  }

  return { changedLocal, needsUpload, mergedMap };
}

export function subscribeLectureCompletionChanges(
  callback: (detail?: { uid?: string; lectureId?: string; completed?: boolean; fromRemote?: boolean }) => void
): () => void {
  const handler = (event: Event) => {
    callback((event as CustomEvent).detail);
  };
  window.addEventListener(COMPLETION_EVENT, handler);
  return () => window.removeEventListener(COMPLETION_EVENT, handler);
}

// --- Per-User Synced Media Playback Positions ---

export function toVideoMediaKey(lectureId: string): string {
  return `video_${lectureId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 70)}`;
}

export function toAudioMediaKey(storageKey?: string, url?: string): string {
  const base = storageKey || (url ? `h_${hashOfflineKey(url)}` : 'audio');
  return base.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 75);
}

export interface UserMediaState {
  positions: Record<string, number>;
  updatedAt: Record<string, number>;
}

function getMediaPosStorageKey(uid: string): string {
  return `${MEDIA_POS_PREFIX}${uid}`;
}

export function getUserMediaState(uid: string): UserMediaState {
  if (!uid) return { positions: {}, updatedAt: {} };
  try {
    const raw = localStorage.getItem(getMediaPosStorageKey(uid));
    if (!raw) return { positions: {}, updatedAt: {} };
    const parsed = JSON.parse(raw) as Partial<UserMediaState>;
    const positions: Record<string, number> = {};
    const updatedAt: Record<string, number> = {};
    if (parsed.positions && typeof parsed.positions === 'object') {
      for (const [k, v] of Object.entries(parsed.positions)) {
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
          positions[k] = Math.floor(v);
        }
      }
    }
    if (parsed.updatedAt && typeof parsed.updatedAt === 'object') {
      for (const [k, v] of Object.entries(parsed.updatedAt)) {
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
          updatedAt[k] = Math.trunc(v);
        }
      }
    }
    return { positions, updatedAt };
  } catch {
    return { positions: {}, updatedAt: {} };
  }
}

function writeUserMediaState(uid: string, state: UserMediaState): UserMediaState {
  const entries = Object.keys(state.positions)
    .map((k) => ({
      k,
      pos: Math.max(0, Math.floor(state.positions[k] || 0)),
      ts: Math.max(0, Math.trunc(state.updatedAt[k] || 0)),
    }))
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 150);

  const nextState: UserMediaState = { positions: {}, updatedAt: {} };
  for (const item of entries) {
    nextState.positions[item.k] = item.pos;
    nextState.updatedAt[item.k] = item.ts || Date.now();
  }
  try {
    localStorage.setItem(getMediaPosStorageKey(uid), JSON.stringify(nextState));
  } catch {
    // Ignore storage quota errors
  }
  return nextState;
}

export function getUserMediaPosition(
  uid: string,
  mediaKey: string,
  legacyLocalKey?: string
): number {
  if (!mediaKey) return 0;
  if (uid) {
    const state = getUserMediaState(uid);
    if (Object.prototype.hasOwnProperty.call(state.positions, mediaKey)) {
      return state.positions[mediaKey] || 0;
    }
  }
  if (legacyLocalKey) {
    try {
      const raw = localStorage.getItem(legacyLocalKey);
      const parsed = raw ? Number(raw) : 0;
      if (Number.isFinite(parsed) && parsed > 0) {
        const sec = Math.floor(parsed);
        if (uid) {
          const state = getUserMediaState(uid);
          state.positions[mediaKey] = sec;
          state.updatedAt[mediaKey] = Date.now();
          writeUserMediaState(uid, state);
        }
        return sec;
      }
    } catch {
      // Ignore storage errors
    }
  }
  return 0;
}

export function saveUserMediaPosition(
  uid: string,
  mediaKey: string,
  seconds: number,
  options?: { legacyLocalKey?: string; flushCloud?: boolean }
): void {
  if (!Number.isFinite(seconds) || seconds < 2) return;
  const cleanSec = Math.floor(seconds);
  if (options?.legacyLocalKey) {
    try {
      localStorage.setItem(options.legacyLocalKey, String(cleanSec));
    } catch {
      // Ignore
    }
  }
  if (!uid || !mediaKey) return;
  const state = getUserMediaState(uid);
  state.positions[mediaKey] = cleanSec;
  state.updatedAt[mediaKey] = Date.now();
  writeUserMediaState(uid, state);
  window.dispatchEvent(
    new CustomEvent(MEDIA_POS_EVENT, {
      detail: {
        uid,
        mediaKey,
        seconds: cleanSec,
        fromRemote: false,
        flushCloud: Boolean(options?.flushCloud),
      },
    })
  );
}

export function clearUserMediaPosition(
  uid: string,
  mediaKey: string,
  legacyLocalKey?: string
): void {
  if (legacyLocalKey) {
    try {
      localStorage.removeItem(legacyLocalKey);
    } catch {
      // Ignore
    }
  }
  if (!uid || !mediaKey) return;
  const state = getUserMediaState(uid);
  state.positions[mediaKey] = 0;
  state.updatedAt[mediaKey] = Date.now();
  writeUserMediaState(uid, state);
  window.dispatchEvent(
    new CustomEvent(MEDIA_POS_EVENT, {
      detail: { uid, mediaKey, seconds: 0, fromRemote: false, flushCloud: true },
    })
  );
}

export function mergeRemoteMediaPositions(
  uid: string,
  remotePositions: Record<string, number> | undefined | null,
  remoteUpdatedAt: Record<string, number> | undefined | null
): { changedLocal: boolean; needsUpload: boolean; positions: Record<string, number>; updatedAt: Record<string, number> } {
  const local = getUserMediaState(uid);
  const rPos = remotePositions && typeof remotePositions === 'object' ? remotePositions : {};
  const rAt = remoteUpdatedAt && typeof remoteUpdatedAt === 'object' ? remoteUpdatedAt : {};
  const allKeys = new Set([
    ...Object.keys(local.positions),
    ...Object.keys(rPos),
  ]);

  const merged: UserMediaState = { positions: {}, updatedAt: {} };
  let changedLocal = false;
  let needsUpload = false;

  for (const key of allKeys) {
    const lPos = typeof local.positions[key] === 'number' ? Math.max(0, Math.floor(local.positions[key])) : undefined;
    const lTs = typeof local.updatedAt[key] === 'number' ? Math.trunc(local.updatedAt[key]) : 0;
    const rPosVal = typeof rPos[key] === 'number' ? Math.max(0, Math.floor(rPos[key])) : undefined;
    const rTs = typeof rAt[key] === 'number' ? Math.trunc(rAt[key]) : 0;

    if (rPosVal !== undefined && rTs > lTs) {
      merged.positions[key] = rPosVal;
      merged.updatedAt[key] = rTs;
      if (lPos !== rPosVal || lTs !== rTs) {
        changedLocal = true;
      }
    } else if (lPos !== undefined && (rPosVal === undefined || lTs > rTs)) {
      merged.positions[key] = lPos;
      merged.updatedAt[key] = lTs || Date.now();
      needsUpload = true;
    } else if (rPosVal !== undefined) {
      merged.positions[key] = rPosVal;
      merged.updatedAt[key] = rTs || lTs;
    }
  }

  const finalState = changedLocal ? writeUserMediaState(uid, merged) : merged;
  if (changedLocal) {
    window.dispatchEvent(
      new CustomEvent(MEDIA_POS_EVENT, { detail: { uid, fromRemote: true } })
    );
  }
  return {
    changedLocal,
    needsUpload,
    positions: finalState.positions,
    updatedAt: finalState.updatedAt,
  };
}

export function subscribeMediaPositionChanges(
  callback: (detail?: { uid?: string; mediaKey?: string; seconds?: number; fromRemote?: boolean; flushCloud?: boolean }) => void
): () => void {
  const handler = (event: Event) => {
    callback((event as CustomEvent).detail);
  };
  window.addEventListener(MEDIA_POS_EVENT, handler);
  return () => window.removeEventListener(MEDIA_POS_EVENT, handler);
}

// --- Last Studied Lecture Tracking ---

function getLastLectureKey(uid: string, cohortId: string): string {
  return `zulfi_last_lecture_${uid}_${cohortId || 'default'}`;
}

export function getLastStudiedLecture(
  uid: string,
  cohortId: string
): { lectureId: string; updatedAt: number } | null {
  if (!uid) return null;
  try {
    const raw = localStorage.getItem(getLastLectureKey(uid, cohortId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { lectureId?: string; updatedAt?: number };
    if (typeof parsed?.lectureId === 'string' && parsed.lectureId) {
      return {
        lectureId: parsed.lectureId,
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function setLastStudiedLecture(
  uid: string,
  cohortId: string,
  lectureId: string,
  options?: { fromRemote?: boolean; updatedAt?: number }
): void {
  if (!uid || !lectureId) return;
  const ts = options?.updatedAt ?? Date.now();
  try {
    localStorage.setItem(
      getLastLectureKey(uid, cohortId),
      JSON.stringify({ lectureId, updatedAt: ts })
    );
  } catch {
    // Ignore storage quota errors
  }
  window.dispatchEvent(
    new CustomEvent(LAST_LECTURE_EVENT, {
      detail: { uid, cohortId, lectureId, updatedAt: ts, fromRemote: Boolean(options?.fromRemote) },
    })
  );
}

export function subscribeLastLectureChanges(
  callback: (detail?: { uid?: string; cohortId?: string; lectureId?: string; fromRemote?: boolean }) => void
): () => void {
  const handler = (event: Event) => {
    callback((event as CustomEvent).detail);
  };
  window.addEventListener(LAST_LECTURE_EVENT, handler);
  return () => window.removeEventListener(LAST_LECTURE_EVENT, handler);
}

// --- Fast Cohort Catalog & Workspace Snapshot Cache (Zero-Waste Startup & Offline Support) ---

interface SerializedLecture extends Omit<Lecture, 'releaseTimestamp' | 'createdAt' | 'updatedAt'> {
  releaseTimestampMs?: number;
}

interface SerializedQuiz
  extends Omit<Quiz, 'openTimestamp' | 'closeTimestamp' | 'createdAt' | 'updatedAt'> {
  openTimestampMs?: number;
  closeTimestampMs?: number;
}

interface SerializedSubmission extends Omit<QuizSubmission, 'submittedAt'> {
  submittedAtMs?: number;
}

interface SerializedStudentProfile extends Omit<StudentProfile, 'createdAt' | 'updatedAt'> {
  createdAtMs?: number;
}

interface SerializedCohort extends Omit<Cohort, 'createdAt' | 'updatedAt'> {}

export interface CohortCatalogSnapshot {
  cohortId: string;
  cohort?: Cohort | null;
  lectures: Lecture[];
  quizzes: Quiz[];
  levelSchedules?: CohortLevelSchedulesMap;
  notifMeta?: CohortNotificationMeta;
  cachedAt: number;
}

interface StoredCohortCatalog {
  cohortId: string;
  cohort?: SerializedCohort | null;
  lectures: SerializedLecture[];
  quizzes: SerializedQuiz[];
  levelSchedules?: CohortLevelSchedulesMap;
  notifMeta?: CohortNotificationMeta;
  cachedAt: number;
}

export interface WorkspaceSnapshot {
  studentProfile: StudentProfile | null;
  cohort?: Cohort | null;
  lectures: Lecture[];
  quizzes: Quiz[];
  levelSchedules?: CohortLevelSchedulesMap;
  notifMeta?: CohortNotificationMeta;
  studentEnrolledAtMs?: number;
  submissions: QuizSubmission[];
  submissionsCachedAt?: number;
  isAdmin: boolean;
  adminName: string | null;
  adminCheckedAt?: number;
  supervisorCohortId?: string;
  catalogCachedAt?: number;
  cachedAt: number;
}

interface StoredWorkspaceSnapshot {
  studentProfile: SerializedStudentProfile | null;
  cohort?: SerializedCohort | null;
  lectures?: SerializedLecture[];
  quizzes?: SerializedQuiz[];
  levelSchedules?: CohortLevelSchedulesMap;
  notifMeta?: CohortNotificationMeta;
  studentEnrolledAtMs?: number;
  submissions: SerializedSubmission[];
  submissionsCachedAt?: number;
  isAdmin: boolean;
  adminName: string | null;
  adminCheckedAt?: number;
  supervisorCohortId?: string;
  cachedAt: number;
}

function serializeCohort(cohort?: Cohort | null): SerializedCohort | null | undefined {
  if (cohort === undefined) return undefined;
  if (cohort === null) return null;
  const { createdAt: _c, updatedAt: _u, ...rest } = cohort;
  return rest;
}

function serializeLectures(lectures: Lecture[]): SerializedLecture[] {
  return lectures.map((l) => {
    const { releaseTimestamp, createdAt: _c, updatedAt: _u, ...rest } = l;
    return {
      ...rest,
      releaseTimestampMs: releaseTimestamp ? releaseTimestamp.toMillis() : undefined,
    };
  });
}

function deserializeLectures(lectures: SerializedLecture[] | undefined): Lecture[] {
  return (lectures || []).map(({ releaseTimestampMs, ...rest }) => ({
    ...rest,
    ...(typeof releaseTimestampMs === 'number'
      ? { releaseTimestamp: Timestamp.fromMillis(releaseTimestampMs) }
      : {}),
  }));
}

function serializeQuizzes(quizzes: Quiz[]): SerializedQuiz[] {
  return quizzes.map((q) => {
    const { openTimestamp, closeTimestamp, createdAt: _c, updatedAt: _u, ...rest } = q;
    return {
      ...rest,
      openTimestampMs: openTimestamp ? openTimestamp.toMillis() : undefined,
      closeTimestampMs: closeTimestamp ? closeTimestamp.toMillis() : undefined,
    };
  });
}

function deserializeQuizzes(quizzes: SerializedQuiz[] | undefined): Quiz[] {
  return (quizzes || []).map(({ openTimestampMs, closeTimestampMs, ...rest }) => ({
    ...rest,
    ...(typeof openTimestampMs === 'number'
      ? { openTimestamp: Timestamp.fromMillis(openTimestampMs) }
      : {}),
    ...(typeof closeTimestampMs === 'number'
      ? { closeTimestamp: Timestamp.fromMillis(closeTimestampMs) }
      : {}),
  }));
}

export function saveCohortCatalog(
  cohortId: string,
  catalog: {
    cohort?: Cohort | null;
    lectures: Lecture[];
    quizzes: Quiz[];
    levelSchedules?: CohortLevelSchedulesMap;
    notifMeta?: CohortNotificationMeta;
  }
): void {
  if (!cohortId) return;
  try {
    const prevCatalog = loadCohortCatalog(cohortId);
    const existingCohort = catalog.cohort !== undefined ? catalog.cohort : prevCatalog?.cohort;
    const existingSchedules =
      catalog.levelSchedules !== undefined ? catalog.levelSchedules : prevCatalog?.levelSchedules;
    const existingNotifMeta =
      catalog.notifMeta !== undefined ? catalog.notifMeta : prevCatalog?.notifMeta;
    const payload: StoredCohortCatalog = {
      cohortId,
      cohort: serializeCohort(existingCohort),
      lectures: serializeLectures(catalog.lectures),
      quizzes: serializeQuizzes(catalog.quizzes),
      ...(existingSchedules ? { levelSchedules: existingSchedules } : {}),
      ...(existingNotifMeta ? { notifMeta: existingNotifMeta } : {}),
      cachedAt: Date.now(),
    };
    localStorage.setItem(`${COHORT_CATALOG_PREFIX}${cohortId}`, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadCohortCatalog(cohortId: string): CohortCatalogSnapshot | null {
  if (!cohortId) return null;
  try {
    const raw = localStorage.getItem(`${COHORT_CATALOG_PREFIX}${cohortId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredCohortCatalog;
    return {
      cohortId: parsed.cohortId || cohortId,
      cohort: parsed.cohort ?? null,
      lectures: deserializeLectures(parsed.lectures),
      quizzes: deserializeQuizzes(parsed.quizzes),
      levelSchedules: parsed.levelSchedules,
      notifMeta: parsed.notifMeta,
      cachedAt: parsed.cachedAt || 0,
    };
  } catch {
    return null;
  }
}

export function invalidateCohortCatalog(cohortId?: string): void {
  try {
    if (cohortId) {
      localStorage.removeItem(`${COHORT_CATALOG_PREFIX}${cohortId}`);
      return;
    }
    const keysToDelete: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(COHORT_CATALOG_PREFIX)) {
        keysToDelete.push(k);
      }
    }
    keysToDelete.forEach((k) => localStorage.removeItem(k));
  } catch {
    // Ignore storage errors
  }
}

export function saveWorkspaceSnapshot(
  uid: string,
  snapshot: Omit<WorkspaceSnapshot, 'cachedAt' | 'catalogCachedAt'> & {
    cohortId?: string;
    skipCatalogSave?: boolean;
  }
): void {
  if (!uid) return;
  try {
    const targetCohortId =
      snapshot.cohortId || snapshot.studentProfile?.cohortId || snapshot.supervisorCohortId || '';

    if (targetCohortId && !snapshot.skipCatalogSave) {
      saveCohortCatalog(targetCohortId, {
        cohort: snapshot.cohort,
        lectures: snapshot.lectures,
        quizzes: snapshot.quizzes,
        levelSchedules: snapshot.levelSchedules,
        ...(snapshot.notifMeta !== undefined ? { notifMeta: snapshot.notifMeta } : {}),
      });
    }

    const serializedProfile: SerializedStudentProfile | null = snapshot.studentProfile
      ? {
          id: snapshot.studentProfile.id,
          uid: snapshot.studentProfile.uid,
          fullName: snapshot.studentProfile.fullName,
          email: snapshot.studentProfile.email,
          cohortId: snapshot.studentProfile.cohortId,
          cohortName: snapshot.studentProfile.cohortName,
          pinHash: snapshot.studentProfile.pinHash,
          mustChangePassword: snapshot.studentProfile.mustChangePassword,
          status: snapshot.studentProfile.status,
          ...(snapshot.studentProfile.createdAt
            ? { createdAtMs: snapshot.studentProfile.createdAt.toMillis() }
            : {}),
        }
      : null;

    let resolvedEnrolledAtMs = snapshot.studentEnrolledAtMs;
    if (resolvedEnrolledAtMs === undefined) {
      try {
        const prevRaw = localStorage.getItem(`${WORKSPACE_CACHE_PREFIX}${uid}`);
        if (prevRaw) {
          const prevParsed = JSON.parse(prevRaw) as Partial<StoredWorkspaceSnapshot>;
          if (typeof prevParsed.studentEnrolledAtMs === 'number') {
            resolvedEnrolledAtMs = prevParsed.studentEnrolledAtMs;
          }
        }
      } catch {
        // Ignore storage read errors
      }
    }

    const now = Date.now();
    const payload: StoredWorkspaceSnapshot = {
      studentProfile: serializedProfile,
      ...(snapshot.cohort !== undefined ? { cohort: serializeCohort(snapshot.cohort) } : {}),
      ...(typeof resolvedEnrolledAtMs === 'number'
        ? { studentEnrolledAtMs: resolvedEnrolledAtMs }
        : {}),
      // Store lectures/quizzes inline only if no cohortId exists; otherwise cohort catalog holds them cleanly
      ...(targetCohortId
        ? {}
        : {
            lectures: serializeLectures(snapshot.lectures),
            quizzes: serializeQuizzes(snapshot.quizzes),
            ...(snapshot.levelSchedules ? { levelSchedules: snapshot.levelSchedules } : {}),
            ...(snapshot.notifMeta ? { notifMeta: snapshot.notifMeta } : {}),
          }),
      submissions: snapshot.submissions.map((s) => {
        const { submittedAt, ...rest } = s;
        return {
          ...rest,
          submittedAtMs: submittedAt ? submittedAt.toMillis() : undefined,
        };
      }),
      submissionsCachedAt: snapshot.submissionsCachedAt ?? now,
      isAdmin: snapshot.isAdmin,
      adminName: snapshot.adminName,
      adminCheckedAt: snapshot.adminCheckedAt ?? now,
      supervisorCohortId: snapshot.supervisorCohortId,
      cachedAt: now,
    };

    localStorage.setItem(`${WORKSPACE_CACHE_PREFIX}${uid}`, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadWorkspaceSnapshot(uid: string): WorkspaceSnapshot | null {
  if (!uid) return null;
  try {
    const raw = localStorage.getItem(`${WORKSPACE_CACHE_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredWorkspaceSnapshot;
    const targetCohortId =
      parsed.studentProfile?.cohortId || parsed.supervisorCohortId || '';
    const cohortCatalog = targetCohortId ? loadCohortCatalog(targetCohortId) : null;

    const lectures = cohortCatalog
      ? cohortCatalog.lectures
      : deserializeLectures(parsed.lectures);
    const quizzes = cohortCatalog
      ? cohortCatalog.quizzes
      : deserializeQuizzes(parsed.quizzes);

    let hydratedProfile: StudentProfile | null = null;
    if (parsed.studentProfile) {
      const { createdAtMs, ...profileRest } = parsed.studentProfile;
      hydratedProfile = {
        ...profileRest,
        ...(typeof createdAtMs === 'number' && createdAtMs > 0
          ? { createdAt: Timestamp.fromMillis(createdAtMs) }
          : {}),
      };
    }

    return {
      studentProfile: hydratedProfile,
      cohort: cohortCatalog?.cohort ?? parsed.cohort ?? null,
      lectures,
      quizzes,
      levelSchedules: cohortCatalog?.levelSchedules ?? parsed.levelSchedules,
      notifMeta: cohortCatalog?.notifMeta ?? parsed.notifMeta,
      studentEnrolledAtMs: parsed.studentEnrolledAtMs,
      submissions: (parsed.submissions || []).map(({ submittedAtMs, ...rest }) => ({
        ...rest,
        ...(typeof submittedAtMs === 'number'
          ? { submittedAt: Timestamp.fromMillis(submittedAtMs) }
          : {}),
      })),
      submissionsCachedAt: parsed.submissionsCachedAt ?? parsed.cachedAt ?? 0,
      isAdmin: Boolean(parsed.isAdmin),
      adminName: parsed.adminName ?? null,
      adminCheckedAt: parsed.adminCheckedAt ?? parsed.cachedAt ?? 0,
      supervisorCohortId: parsed.supervisorCohortId,
      catalogCachedAt: cohortCatalog?.cachedAt ?? parsed.cachedAt ?? 0,
      cachedAt: parsed.cachedAt || 0,
    };
  } catch {
    return null;
  }
}

export function clearWorkspaceSnapshot(uid: string): void {
  if (!uid) return;
  try {
    localStorage.removeItem(`${WORKSPACE_CACHE_PREFIX}${uid}`);
  } catch {
    // Ignore
  }
}

export function getLastActiveUid(): string | null {
  try {
    return localStorage.getItem(LAST_ACTIVE_UID_KEY);
  } catch {
    return null;
  }
}

export function setLastActiveUid(uid: string): void {
  if (!uid) return;
  try {
    localStorage.setItem(LAST_ACTIVE_UID_KEY, uid);
  } catch {
    // Ignore
  }
}

export function clearLastActiveUid(): void {
  try {
    localStorage.removeItem(LAST_ACTIVE_UID_KEY);
  } catch {
    // Ignore
  }
}

// --- Local Quiz Draft Auto-Save (Zero Firestore Writes Until Final Submit) ---

export interface QuizDraft {
  quizId: string;
  uid: string;
  answers: number[];
  startedAtMs: number;
  updatedAtMs: number;
}

function getQuizDraftKey(quizId: string, uid: string): string {
  return `${QUIZ_DRAFT_PREFIX}${quizId}_${uid}`;
}

export function saveQuizDraft(
  quizId: string,
  uid: string,
  answers: number[],
  startedAtMs: number,
  options?: { fromRemote?: boolean; updatedAtMs?: number }
): void {
  if (!quizId || !uid) return;
  const updatedAtMs = options?.updatedAtMs ?? Date.now();
  try {
    const payload: QuizDraft = {
      quizId,
      uid,
      answers,
      startedAtMs,
      updatedAtMs,
    };
    localStorage.setItem(getQuizDraftKey(quizId, uid), JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
  window.dispatchEvent(
    new CustomEvent(QUIZ_DRAFT_EVENT, {
      detail: {
        uid,
        quizId,
        answers,
        startedAtMs,
        active: true,
        fromRemote: Boolean(options?.fromRemote),
      },
    })
  );
}

export function loadQuizDraft(quizId: string, uid: string): QuizDraft | null {
  if (!quizId || !uid) return null;
  try {
    const raw = localStorage.getItem(getQuizDraftKey(quizId, uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as QuizDraft;
    if (!Array.isArray(parsed.answers) || typeof parsed.startedAtMs !== 'number') {
      return null;
    }
    // Discard drafts older than 14 days
    if (Date.now() - (parsed.updatedAtMs || parsed.startedAtMs) > 14 * 86_400_000) {
      localStorage.removeItem(getQuizDraftKey(quizId, uid));
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearQuizDraft(
  quizId: string,
  uid: string,
  options?: { fromRemote?: boolean }
): void {
  if (!quizId || !uid) return;
  try {
    localStorage.removeItem(getQuizDraftKey(quizId, uid));
  } catch {
    // Ignore
  }
  window.dispatchEvent(
    new CustomEvent(QUIZ_DRAFT_EVENT, {
      detail: { uid, quizId, active: false, fromRemote: Boolean(options?.fromRemote) },
    })
  );
}

export function subscribeQuizDraftChanges(
  callback: (detail?: {
    uid?: string;
    quizId?: string;
    answers?: number[];
    startedAtMs?: number;
    active?: boolean;
    fromRemote?: boolean;
  }) => void
): () => void {
  const handler = (event: Event) => {
    callback((event as CustomEvent).detail);
  };
  window.addEventListener(QUIZ_DRAFT_EVENT, handler);
  return () => window.removeEventListener(QUIZ_DRAFT_EVENT, handler);
}
