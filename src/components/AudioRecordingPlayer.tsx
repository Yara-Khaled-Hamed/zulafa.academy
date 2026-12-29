import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  CloudDownload,
  ExternalLink,
  Headphones,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  clearUserMediaPosition,
  formatBytesArabic,
  getLastActiveUid,
  getOfflineMediaBlobUrl,
  getOfflineMediaRecord,
  getUserMediaPosition,
  removeOfflineMedia,
  saveMediaForOffline,
  saveUserMediaPosition,
  subscribeMediaPositionChanges,
  subscribeOfflineMediaChanges,
  toAudioMediaKey,
  type OfflineMediaRecord,
} from '../lib/offlineMedia';
import {
  getAudioUrlInfo,
  getDriveStreamProxyUrl,
  getTelegramStreamProxyUrl,
  resolveTelegramMediaClient,
  type TelegramResolvedMedia,
} from '../lib/scheduleUtils';

interface AudioRecordingPlayerProps {
  uid?: string;
  title: string;
  url: string;
  storageKey?: string;
  compact?: boolean;
  onCompleted?: () => void;
}

function hashMediaKey(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function formatAudioTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function AudioRecordingPlayer({
  uid,
  title,
  url,
  storageKey,
  compact = false,
  onCompleted,
}: AudioRecordingPlayerProps) {
  const effectiveUid = uid || getLastActiveUid() || '';
  const audioInfo = getAudioUrlInfo(url);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const lastSavedAtRef = useRef(0);
  const restoredForUrlRef = useRef('');
  const completedFiredRef = useRef(false);

  const persistenceKey = useMemo(
    () => `zulfi_audio_pos_${storageKey || hashMediaKey(url)}`,
    [storageKey, url]
  );
  const syncMediaKey = useMemo(
    () => toAudioMediaKey(storageKey, url),
    [storageKey, url]
  );

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [streamError, setStreamError] = useState(false);
  const [resumedFrom, setResumedFrom] = useState<number | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const [resolvingTg, setResolvingTg] = useState(audioInfo.kind === 'telegram-embed');
  const [tgMedia, setTgMedia] = useState<TelegramResolvedMedia | null>(null);

  const [offlineRecord, setOfflineRecord] = useState<OfflineMediaRecord | null>(() =>
    getOfflineMediaRecord(url)
  );
  const [offlineBlobUrl, setOfflineBlobUrl] = useState<string | null>(null);
  const [savingOffline, setSavingOffline] = useState(false);
  const [saveProgress, setSaveProgress] = useState<number | null>(null);
  const [offlineError, setOfflineError] = useState('');

  const persistPosition = useCallback(
    (timeVal: number, flushCloud = false) => {
      if (!Number.isFinite(timeVal) || timeVal < 2) return;
      saveUserMediaPosition(effectiveUid, syncMediaKey, timeVal, {
        legacyLocalKey: persistenceKey,
        flushCloud,
      });
    },
    [effectiveUid, persistenceKey, syncMediaKey]
  );

  const clearPosition = useCallback(() => {
    clearUserMediaPosition(effectiveUid, syncMediaKey, persistenceKey);
  }, [effectiveUid, persistenceKey, syncMediaKey]);

  useEffect(() => {
    completedFiredRef.current = false;
  }, [url]);

  useEffect(() => {
    if (!effectiveUid) return;
    return subscribeMediaPositionChanges((detail) => {
      if (!detail?.fromRemote) return;
      if (detail.uid && detail.uid !== effectiveUid) return;
      const el = audioRef.current;
      if (!el || !el.paused) return;
      const remoteSec = getUserMediaPosition(effectiveUid, syncMediaKey, persistenceKey);
      const dur = el.duration || 0;
      if (
        Number.isFinite(remoteSec) &&
        remoteSec >= 3 &&
        (dur <= 0 || remoteSec < dur - 3) &&
        Math.abs((el.currentTime || 0) - remoteSec) >= 2
      ) {
        el.currentTime = remoteSec;
        setCurrentTime(remoteSec);
        setResumedFrom(remoteSec);
      }
    });
  }, [effectiveUid, persistenceKey, syncMediaKey]);

  useEffect(() => {
    let active = true;
    let currentBlobUrl: string | null = null;

    const loadOffline = async () => {
      const rec = getOfflineMediaRecord(url);
      if (active) setOfflineRecord(rec);
      const cached = await getOfflineMediaBlobUrl(url);
      if (!active) {
        if (cached?.blobUrl) URL.revokeObjectURL(cached.blobUrl);
        return;
      }
      if (currentBlobUrl && currentBlobUrl !== cached?.blobUrl) {
        URL.revokeObjectURL(currentBlobUrl);
      }
      currentBlobUrl = cached?.blobUrl || null;
      setOfflineBlobUrl(currentBlobUrl);
    };

    void loadOffline();
    const unsub = subscribeOfflineMediaChanges(() => {
      void loadOffline();
    });

    return () => {
      active = false;
      unsub();
      if (currentBlobUrl) {
        URL.revokeObjectURL(currentBlobUrl);
      }
    };
  }, [url]);

  useEffect(() => {
    let active = true;
    restoredForUrlRef.current = '';
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setStreamError(false);
    setResumedFrom(null);

    if (audioInfo.kind === 'telegram-embed') {
      setResolvingTg(true);
      resolveTelegramMediaClient(url, retryNonce > 0)
        .then((res) => {
          if (active) setTgMedia(res);
        })
        .finally(() => {
          if (active) setResolvingTg(false);
        });
    } else {
      setResolvingTg(false);
      setTgMedia(null);
    }

    return () => {
      active = false;
    };
  }, [url, audioInfo.kind, retryNonce]);

  useEffect(() => {
    const handlePageHide = () => {
      const el = audioRef.current;
      if (el && el.currentTime >= 2) {
        persistPosition(el.currentTime);
      }
    };
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      handlePageHide();
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [persistPosition]);

  const isAudioDocument =
    Boolean(tgMedia?.documentUrl) &&
    (tgMedia?.mediaKind === 'audio' ||
      /\.(mp3|m4a|ogg|oga|opus|wav|aac|flac|weba)(\?|$)/i.test(
        `${tgMedia?.documentTitle || ''} ${tgMedia?.documentUrl || ''}`
      ));

  const directTelegramCdnUrl =
    tgMedia?.audioUrl ||
    tgMedia?.videoUrl ||
    (isAudioDocument ? tgMedia?.documentUrl : '') ||
    '';

  const baseStreamUrl = offlineBlobUrl
    ? offlineBlobUrl
    : directTelegramCdnUrl
    ? getTelegramStreamProxyUrl(directTelegramCdnUrl)
    : audioInfo.kind === 'drive' && audioInfo.driveId
    ? getDriveStreamProxyUrl(audioInfo.driveId)
    : audioInfo.kind === 'audio'
    ? audioInfo.streamUrl
    : '';

  const effectiveStreamUrl = offlineBlobUrl
    ? offlineBlobUrl
    : baseStreamUrl && retryNonce > 0
    ? `${baseStreamUrl}${baseStreamUrl.includes('?') ? '&' : '?'}retry=${retryNonce}`
    : baseStreamUrl;

  useEffect(() => {
    setStreamError(false);
  }, [effectiveStreamUrl]);

  const useNativePlayer = Boolean(effectiveStreamUrl);

  const handleRetry = () => {
    setStreamError(false);
    setRetryNonce((n) => n + 1);
  };

  const handleSaveOffline = async () => {
    setOfflineError('');
    setSavingOffline(true);
    setSaveProgress(null);
    try {
      await saveMediaForOffline({
        url,
        title,
        kindHint: 'audio',
        onProgress: (pct) => setSaveProgress(pct),
      });
    } catch (err: unknown) {
      setOfflineError(
        err instanceof Error ? err.message : 'تعذر حفظ التسجيل للتشغيل بدون إنترنت.'
      );
    } finally {
      setSavingOffline(false);
      setSaveProgress(null);
    }
  };

  const handleRemoveOffline = async () => {
    setOfflineError('');
    await removeOfflineMedia(url);
  };

  const togglePlay = async () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      try {
        setStreamError(false);
        await el.play();
        setIsPlaying(true);
      } catch {
        setStreamError(true);
      }
    } else {
      el.pause();
      setIsPlaying(false);
    }
  };

  const handleSeek = (nextTime: number) => {
    const el = audioRef.current;
    const maxDur = duration || el?.duration || 0;
    const clamped = Math.max(0, maxDur > 0 ? Math.min(maxDur, nextTime) : nextTime);
    if (el) {
      el.currentTime = clamped;
    }
    if (maxDur > 0 && clamped < maxDur * 0.5) {
      completedFiredRef.current = false;
    }
    setCurrentTime(clamped);
    persistPosition(clamped);
  };

  const seekBy = (deltaSeconds: number) => {
    const baseTime = audioRef.current?.currentTime ?? currentTime;
    handleSeek(baseTime + deltaSeconds);
  };

  const cycleRate = () => {
    const rates = [1, 1.25, 1.5, 2];
    const next = rates[(rates.indexOf(playbackRate) + 1) % rates.length];
    setPlaybackRate(next);
    if (audioRef.current) {
      audioRef.current.playbackRate = next;
    }
  };

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    if (audioRef.current) {
      audioRef.current.muted = next;
    }
  };

  const progressPercent = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;

  return (
    <div
      data-no-swipe="true"
      className={`border border-[#E8DFC8] rounded-lg bg-[#FBF9F4] ${
        compact ? 'p-3.5 space-y-2.5' : 'p-4 sm:p-5 space-y-3.5'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-bold text-[#082E23] min-w-0">
          <Headphones className="w-4 h-4 text-[#0F5A45] shrink-0" />
          <span className="truncate">{title}</span>
          {offlineRecord && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#0F5A45]/10 text-[#0F5A45] text-[11px] font-semibold shrink-0">
              <CheckCircle2 className="w-3 h-3" />
              <span>متاح بدون نت</span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {offlineRecord ? (
            <button
              type="button"
              onClick={handleRemoveOffline}
              title={`محفوظ بدون نت (${formatBytesArabic(offlineRecord.sizeBytes)}) — اضغط للحذف من الجهاز`}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-[#0F5A45]/30 bg-white text-[#0F5A45] text-xs font-medium rounded-lg hover:bg-red-50 hover:text-red-700 hover:border-red-200 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>حذف من الجهاز</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={savingOffline}
              onClick={handleSaveOffline}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#C89020]/60 bg-white text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] disabled:opacity-60 transition-colors cursor-pointer"
            >
              <CloudDownload className="w-3.5 h-3.5 text-[#0F5A45]" />
              <span>
                {savingOffline
                  ? saveProgress !== null
                    ? `جارٍ الحفظ ${saveProgress}%`
                    : 'جارٍ الحفظ...'
                  : 'حفظ بدون نت'}
              </span>
            </button>
          )}
        </div>
      </div>

      {offlineError && (
        <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2">
          {offlineError}
        </p>
      )}

      {resolvingTg && !offlineBlobUrl ? (
        <div className="bg-white border border-[#E8DFC8] rounded-lg px-4 py-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-xs text-slate-600">
            <span>جارٍ تجهيز التسجيل الصوتي...</span>
          </div>
          <div className="h-2 w-full rounded-full bg-[#EFE8D5] overflow-hidden relative">
            <div className="zulfi-progress-sweep absolute inset-y-0 right-0 w-1/3 rounded-full bg-gradient-to-l from-[#0F5A45] to-[#C89020]" />
          </div>
        </div>
      ) : useNativePlayer ? (
        <div className="bg-white border border-[#E8DFC8] rounded-lg px-3.5 py-3 space-y-3">
          <audio
            ref={audioRef}
            src={effectiveStreamUrl}
            preload="metadata"
            onCanPlay={() => setStreamError(false)}
            onLoadedMetadata={(e) => {
              const el = e.currentTarget;
              const metaDuration = el.duration || 0;
              setDuration(metaDuration);
              setStreamError(false);

              if (restoredForUrlRef.current !== baseStreamUrl) {
                restoredForUrlRef.current = baseStreamUrl;
                const savedSec = getUserMediaPosition(effectiveUid, syncMediaKey, persistenceKey);
                if (
                  Number.isFinite(savedSec) &&
                  savedSec >= 3 &&
                  (metaDuration <= 0 || savedSec < metaDuration - 3)
                ) {
                  el.currentTime = savedSec;
                  setCurrentTime(savedSec);
                  setResumedFrom(savedSec);
                }
              }
            }}
            onTimeUpdate={(e) => {
              const el = e.currentTarget;
              const t = el.currentTime || 0;
              const dur = el.duration || duration || 0;
              setCurrentTime(t);
              const now = Date.now();
              if (now - lastSavedAtRef.current >= 2000) {
                lastSavedAtRef.current = now;
                persistPosition(t, false);
              }
              if (
                !completedFiredRef.current &&
                dur >= 10 &&
                (t >= dur - 3 || t / dur >= 0.97)
              ) {
                completedFiredRef.current = true;
                onCompleted?.();
              }
            }}
            onEnded={() => {
              setIsPlaying(false);
              setCurrentTime(0);
              setResumedFrom(null);
              clearPosition();
              if (!completedFiredRef.current) {
                completedFiredRef.current = true;
                onCompleted?.();
              }
            }}
            onPause={(e) => {
              setIsPlaying(false);
              persistPosition(e.currentTarget.currentTime || 0, true);
            }}
            onPlay={(e) => {
              setIsPlaying(true);
              setStreamError(false);
              const el = e.currentTarget;
              const dur = el.duration || duration || 0;
              if (dur <= 0 || el.currentTime < dur * 0.5) {
                completedFiredRef.current = false;
              }
            }}
            onError={() => setStreamError(true)}
            className="hidden"
          />

          {resumedFrom !== null && (
            <p className="text-[11px] font-medium text-[#0F5A45] tabular-nums">
              تم الاستئناف من موضع التوقف السابق ({formatAudioTime(resumedFrom)})
            </p>
          )}

          {/* Full-width touch-friendly timeline scrubber */}
          <div className="space-y-1" dir="ltr">
            <input
              type="range"
              min={0}
              max={duration || 100}
              step={1}
              value={duration ? currentTime : 0}
              onChange={(e) => handleSeek(Number(e.target.value))}
              disabled={!duration}
              aria-label="شريط التقدم الصوتي"
              style={{
                backgroundColor: 'transparent',
                backgroundImage: `linear-gradient(to right, #0F5A45 ${progressPercent}%, #E8DFC8 ${progressPercent}%)`,
                backgroundSize: '100% 8px',
                backgroundRepeat: 'no-repeat',
                backgroundPosition: 'center',
              }}
              className="w-full zulfi-audio-range cursor-pointer"
            />
            <div className="flex items-center justify-between text-xs font-mono text-slate-600 tabular-nums px-0.5">
              <span>{formatAudioTime(currentTime)}</span>
              <span>{formatAudioTime(duration)}</span>
            </div>
          </div>

          {/* Spacious mobile & desktop playback controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5" dir="ltr">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => seekBy(-10)}
                aria-label="تأخير 10 ثوانٍ"
                title="تأخير ١٠ ثوانٍ"
                className="min-h-[40px] px-2.5 rounded-lg border border-[#DDD2B5] bg-[#FBF9F4] text-[#082E23] hover:bg-[#F5EFE0] transition-colors inline-flex items-center gap-1 text-xs font-mono font-semibold tabular-nums shrink-0 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#0F5A45]" />
                <span>10-</span>
              </button>

              <button
                type="button"
                onClick={togglePlay}
                aria-label={isPlaying ? 'إيقاف مؤقت' : 'تشغيل التسجيل'}
                className="w-11 h-11 rounded-full bg-[#0F5A45] text-white flex items-center justify-center hover:bg-[#0B4635] transition-colors shrink-0 cursor-pointer"
              >
                {isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 ml-0.5" />}
              </button>

              <button
                type="button"
                onClick={() => seekBy(10)}
                aria-label="تقديم 10 ثوانٍ"
                title="تقديم ١٠ ثوانٍ"
                className="min-h-[40px] px-2.5 rounded-lg border border-[#DDD2B5] bg-[#FBF9F4] text-[#082E23] hover:bg-[#F5EFE0] transition-colors inline-flex items-center gap-1 text-xs font-mono font-semibold tabular-nums shrink-0 cursor-pointer"
              >
                <span>10+</span>
                <RotateCw className="w-3.5 h-3.5 text-[#0F5A45]" />
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={cycleRate}
                className="min-h-[40px] px-2.5 border border-[#DDD2B5] rounded-lg text-xs font-mono font-semibold text-[#082E23] hover:bg-[#F5EFE0] shrink-0 cursor-pointer"
                title="سرعة التشغيل"
              >
                {playbackRate}x
              </button>

              <button
                type="button"
                onClick={toggleMute}
                aria-label={muted ? 'إلغاء كتم الصوت' : 'كتم الصوت'}
                className="w-10 h-10 flex items-center justify-center rounded-lg border border-[#E8DFC8] text-slate-600 hover:text-[#0F5A45] hover:bg-[#FBF9F4] shrink-0 cursor-pointer"
              >
                {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {streamError && !offlineBlobUrl && (
            <div className="space-y-2.5 pt-2 border-t border-[#EFE8D5]">
              {audioInfo.kind === 'telegram-embed' && audioInfo.embedUrl ? (
                <div className="space-y-2">
                  <iframe
                    src={audioInfo.embedUrl}
                    title={title}
                    className="w-full h-44 rounded-md border border-[#E8DFC8] bg-white"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                    <button
                      type="button"
                      onClick={handleRetry}
                      className="inline-flex items-center gap-1.5 font-semibold text-[#0F5A45] hover:underline cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>إعادة تحميل المشغّل</span>
                    </button>
                    <a
                      href={audioInfo.downloadUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-[#0F5A45] underline shrink-0"
                    >
                      <span>فتح في تليجرام</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>
              ) : audioInfo.kind === 'drive' && audioInfo.drivePreviewUrl ? (
                <div className="space-y-2">
                  <iframe
                    src={audioInfo.drivePreviewUrl}
                    title={title}
                    allow="autoplay"
                    className="w-full h-36 rounded-md border border-[#E8DFC8] bg-white"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                    <button
                      type="button"
                      onClick={handleRetry}
                      className="inline-flex items-center gap-1.5 font-semibold text-[#0F5A45] hover:underline cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>إعادة المحاولة في المشغّل</span>
                    </button>
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-[#0F5A45] underline shrink-0"
                    >
                      <span>فتح الملف في نافذة جديدة</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 bg-[#FBF9F4] border border-[#E8DFC8] rounded-md p-3">
                  <span>تعذر تشغيل الملف الصوتي مباشرة الآن.</span>
                  <div className="flex items-center gap-3 shrink-0">
                    <button
                      type="button"
                      onClick={handleRetry}
                      className="inline-flex items-center gap-1 font-semibold text-[#0F5A45] hover:underline cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>إعادة المحاولة</span>
                    </button>
                    <a
                      href={audioInfo.downloadUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-[#0F5A45] underline shrink-0"
                    >
                      <span>فتح في نافذة جديدة</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      ) : audioInfo.kind === 'drive' ? (
        <div className="space-y-2">
          {audioInfo.drivePreviewUrl ? (
            <iframe
              src={audioInfo.drivePreviewUrl}
              title={title}
              allow="autoplay"
              className="w-full h-36 rounded-md border border-[#E8DFC8] bg-white"
            />
          ) : null}
          <div className="bg-white border border-[#E8DFC8] rounded-lg p-3 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={handleRetry}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F5A45] hover:underline cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>إعادة تحميل التسجيل</span>
            </button>
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] shrink-0"
            >
              <span>فتح التسجيل</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>
      ) : audioInfo.kind === 'telegram-embed' ? (
        <div className="space-y-2">
          <iframe
            src={audioInfo.embedUrl}
            title={title}
            className="w-full h-44 rounded-md border border-[#E8DFC8] bg-white"
          />
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
            <span>اضغط زر التشغيل داخل المشغل أعلاه للاستماع مباشرة دون مغادرة الموقع.</span>
            <button
              type="button"
              onClick={handleRetry}
              className="inline-flex items-center gap-1 font-semibold text-[#0F5A45] hover:underline cursor-pointer shrink-0"
            >
              <RefreshCw className="w-3 h-3" />
              <span>تحديث المشغّل</span>
            </button>
          </div>
        </div>
      ) : audioInfo.kind === 'terabox' ? (
        <div className="bg-white border border-[#E8DFC8] rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-slate-600 leading-relaxed">
            التسجيل الصوتي محفوظ على <span className="font-semibold text-[#082E23]">TeraBox</span> — اضغط لفتحه أو تحميله مباشرة.
          </p>
          <a
            href={audioInfo.downloadUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] shrink-0"
          >
            <span>فتح على TeraBox</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      ) : (
        <div className="bg-white border border-[#E8DFC8] rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-slate-600 leading-relaxed">
            التسجيل الصوتي متاح للاستماع عبر الرابط المرفق.
          </p>
          <a
            href={audioInfo.downloadUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] shrink-0"
          >
            <Play className="w-3.5 h-3.5" />
            <span>الاستماع للتسجيل</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      )}
    </div>
  );
}
