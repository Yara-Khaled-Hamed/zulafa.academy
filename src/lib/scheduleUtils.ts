import type { Lecture, Quiz } from '../types/academy';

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
  const releaseMs = lecture.releaseTimestamp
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
  const releaseMs = lecture.releaseTimestamp
    ? lecture.releaseTimestamp.toMillis()
    : Date.parse(lecture.releaseAt);
  if (Number.isNaN(releaseMs) || releaseMs > nowMs) return false;
  const { startMs, endMs } = getAcademicWeekBounds(nowMs);
  return releaseMs >= startMs && releaseMs <= endMs;
}

export type QuizWindowState = 'upcoming' | 'open' | 'closed';

export function getQuizWindowState(quiz: Quiz, nowMs: number): QuizWindowState {
  const openMs = quiz.openTimestamp ? quiz.openTimestamp.toMillis() : Date.parse(quiz.openAt);
  const closeMs = quiz.closeTimestamp ? quiz.closeTimestamp.toMillis() : Date.parse(quiz.closeAt);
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

export function normalizeExternalUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^(t\.me|telegram\.me|youtube\.com|youtu\.be|drive\.google\.com|docs\.google\.com|dropbox\.com|www\.dropbox\.com)/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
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

function readTelegramLocalCache(key: string): TelegramResolvedMedia | null {
  try {
    const raw = localStorage.getItem(TG_LOCAL_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<
      string,
      { expiresAt: number; payload: TelegramResolvedMedia }
    >;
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
    const raw = localStorage.getItem(TG_LOCAL_CACHE_KEY);
    const parsed = raw
      ? (JSON.parse(raw) as Record<string, { expiresAt: number; payload: TelegramResolvedMedia }>)
      : {};
    const keys = Object.keys(parsed);
    if (keys.length >= 150) {
      delete parsed[keys[0]];
    }
    parsed[key] = {
      expiresAt: Date.now() + TG_LOCAL_CACHE_TTL_MS,
      payload,
    };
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
  kind: 'iframe' | 'video' | 'telegram-embed' | 'telegram-link' | 'link';
  src: string;
  openUrl: string;
} {
  const normalized = normalizeDropboxRawUrl(normalizeExternalUrl(rawUrl));
  if (!normalized) return { kind: 'link', src: '', openUrl: '' };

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
  kind: 'audio' | 'drive' | 'telegram-embed' | 'telegram-link';
  streamUrl: string;
  downloadUrl: string;
  embedUrl: string;
  isDriveIframe: boolean;
  drivePreviewUrl: string;
  driveId?: string;
}

export function getAudioUrlInfo(rawUrl: string): AudioUrlInfo {
  const normalized = normalizeDropboxRawUrl(normalizeExternalUrl(rawUrl));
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
} {
  const normalized = normalizeDropboxRawUrl(normalizeExternalUrl(rawUrl));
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
