import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  CloudDownload,
  Download,
  ExternalLink,
  Eye,
  FileText,
  ListOrdered,
  Lock,
  Play,
  PlayCircle,
  RotateCcw,
  RotateCw,
  Trash2,
} from 'lucide-react';
import { lazyWithRetry } from '../lib/lazyWithRetry';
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
  toVideoMediaKey,
  type OfflineMediaRecord,
} from '../lib/offlineMedia';
import {
  formatArabicDateTime,
  getEmbedVideoInfo,
  getMaterialTypeLabel,
  getPdfUrlInfo,
  getQuizWindowState,
  getTelegramStreamProxyUrl,
  isExternalQuiz,
  isSafeHttpUrl,
  resolveTelegramMediaClient,
  type TelegramResolvedMedia,
} from '../lib/scheduleUtils';
import { AudioRecordingPlayer } from './AudioRecordingPlayer';
import type { Lecture, Quiz, QuizSubmission } from '../types/academy';

const PdfViewerModal = lazyWithRetry(() =>
  import('./PdfViewerModal').then((m) => ({ default: m.PdfViewerModal }))
);

interface LectureViewerProps {
  uid?: string;
  lecture: Lecture;
  subjectLectures: Lecture[];
  linkedQuiz?: Quiz;
  submission?: QuizSubmission;
  nowMs: number;
  isCompleted: boolean;
  completedLectureIds: Set<string>;
  onToggleCompleted: (lectureId: string, completed: boolean) => void;
  isExternalQuizCompleted?: boolean;
  onToggleExternalQuizCompleted?: (quizId: string, completed: boolean) => void;
  onBack: () => void;
  onSelectLecture: (lectureId: string) => void;
  onOpenQuiz: (quiz: Quiz) => void;
}

export function LectureViewer({
  uid,
  lecture,
  subjectLectures,
  linkedQuiz,
  submission,
  nowMs,
  isCompleted,
  completedLectureIds,
  onToggleCompleted,
  isExternalQuizCompleted,
  onToggleExternalQuizCompleted,
  onBack,
  onSelectLecture,
  onOpenQuiz,
}: LectureViewerProps) {
  const effectiveUid = uid || getLastActiveUid() || '';
  const [pdfPreview, setPdfPreview] = useState<{ title: string; url: string } | null>(null);
  const [showPlaylistMenu, setShowPlaylistMenu] = useState(false);
  const playlistMenuRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastVideoSaveRef = useRef(0);
  const videoCompletedFiredRef = useRef(false);
  const videoPosKey = `zulfi_video_pos_${lecture.id}`;
  const syncVideoKey = toVideoMediaKey(lecture.id);

  const video = getEmbedVideoInfo(lecture.videoUrl);
  const hasVideo = Boolean(lecture.videoUrl && lecture.videoUrl.trim());
  const hasAudio = Boolean(lecture.audioUrl && lecture.audioUrl.trim());
  const quizState = linkedQuiz ? getQuizWindowState(linkedQuiz, nowMs) : null;

  const [resolvingTgVideo, setResolvingTgVideo] = useState(video.kind === 'telegram-embed');
  const [tgVideoMedia, setTgVideoMedia] = useState<TelegramResolvedMedia | null>(null);

  const [offlineVideoBlobUrl, setOfflineVideoBlobUrl] = useState<string | null>(null);
  const [offlineRecordsTick, setOfflineRecordsTick] = useState(0);
  const [savingMaterialUrl, setSavingMaterialUrl] = useState<string | null>(null);
  const [savingAllMaterials, setSavingAllMaterials] = useState(false);
  const [materialError, setMaterialError] = useState('');

  const handleAutoCompletedByMedia = useCallback(() => {
    onToggleCompleted(lecture.id, true);
  }, [lecture.id, onToggleCompleted]);

  useEffect(() => {
    videoCompletedFiredRef.current = false;
    setMaterialError('');
  }, [lecture.id]);

  // Sync PDF modal with browser/PWA History API so mobile Back closes the PDF instead of leaving the lecture
  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      if (!event.state?.zulfiPdf) {
        setPdfPreview(null);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const openPdfPreview = useCallback((item: { title: string; url: string }) => {
    const currentState = (window.history.state || {}) as Record<string, unknown>;
    const currentDepth = typeof currentState.depth === 'number' ? currentState.depth : 0;
    window.history.pushState(
      { ...currentState, zulfiNav: true, zulfiPdf: true, depth: currentDepth + 1 },
      ''
    );
    setPdfPreview(item);
  }, []);

  const closePdfPreview = useCallback(() => {
    if (window.history.state?.zulfiPdf) {
      window.history.back();
    } else {
      setPdfPreview(null);
    }
  }, []);

  // Load offline video blob if cached & subscribe to offline cache changes
  useEffect(() => {
    let active = true;
    let currentBlobUrl: string | null = null;

    const refreshOffline = async () => {
      if (active) setOfflineRecordsTick((t) => t + 1);
      if (!lecture.videoUrl) {
        if (active) setOfflineVideoBlobUrl(null);
        return;
      }
      const cached = await getOfflineMediaBlobUrl(lecture.videoUrl);
      if (!active) {
        if (cached?.blobUrl) URL.revokeObjectURL(cached.blobUrl);
        return;
      }
      if (currentBlobUrl && currentBlobUrl !== cached?.blobUrl) {
        URL.revokeObjectURL(currentBlobUrl);
      }
      currentBlobUrl = cached?.blobUrl || null;
      setOfflineVideoBlobUrl(currentBlobUrl);
    };

    void refreshOffline();
    const unsub = subscribeOfflineMediaChanges(() => {
      void refreshOffline();
    });

    return () => {
      active = false;
      unsub();
      if (currentBlobUrl) {
        URL.revokeObjectURL(currentBlobUrl);
      }
    };
  }, [lecture.videoUrl]);

  useEffect(() => {
    setShowPlaylistMenu(false);
    return () => {
      const el = videoRef.current;
      if (el && el.currentTime >= 2) {
        saveUserMediaPosition(effectiveUid, syncVideoKey, el.currentTime, {
          legacyLocalKey: videoPosKey,
          flushCloud: true,
        });
      }
    };
  }, [effectiveUid, lecture.id, syncVideoKey, videoPosKey]);

  useEffect(() => {
    if (!effectiveUid) return;
    return subscribeMediaPositionChanges((detail) => {
      if (!detail?.fromRemote) return;
      if (detail.uid && detail.uid !== effectiveUid) return;
      const el = videoRef.current;
      if (!el || !el.paused) return;
      const saved = getUserMediaPosition(effectiveUid, syncVideoKey, videoPosKey);
      const dur = el.duration || 0;
      if (
        Number.isFinite(saved) &&
        saved >= 3 &&
        (dur <= 0 || saved < dur - 3) &&
        Math.abs((el.currentTime || 0) - saved) >= 2
      ) {
        el.currentTime = saved;
      }
    });
  }, [effectiveUid, syncVideoKey, videoPosKey]);

  useEffect(() => {
    if (!showPlaylistMenu) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (
        playlistMenuRef.current &&
        !playlistMenuRef.current.contains(event.target as Node)
      ) {
        setShowPlaylistMenu(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowPlaylistMenu(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showPlaylistMenu]);

  useEffect(() => {
    let active = true;
    if (video.kind === 'telegram-embed' && lecture.videoUrl) {
      setResolvingTgVideo(true);
      resolveTelegramMediaClient(lecture.videoUrl)
        .then((res) => {
          if (active) setTgVideoMedia(res);
        })
        .finally(() => {
          if (active) setResolvingTgVideo(false);
        });
    } else {
      setResolvingTgVideo(false);
      setTgVideoMedia(null);
    }

    return () => {
      active = false;
    };
  }, [lecture.videoUrl, video.kind]);

  const currentIdx = subjectLectures.findIndex((l) => l.id === lecture.id);
  const prevLecture = currentIdx > 0 ? subjectLectures[currentIdx - 1] : null;
  const nextLecture =
    currentIdx >= 0 && currentIdx < subjectLectures.length - 1
      ? subjectLectures[currentIdx + 1]
      : null;

  const resolvedDirectTgVideoUrl = tgVideoMedia?.videoUrl
    ? getTelegramStreamProxyUrl(tgVideoMedia.videoUrl)
    : '';
  const resolvedDirectTgAudioUrl =
    !resolvedDirectTgVideoUrl && tgVideoMedia?.audioUrl
      ? getTelegramStreamProxyUrl(tgVideoMedia.audioUrl)
      : '';

  const activeVideoSrc = offlineVideoBlobUrl || resolvedDirectTgVideoUrl || (video.kind === 'video' ? video.src : '');

  const handleSaveSingleMaterial = async (
    url: string,
    title: string,
    kindHint: 'audio' | 'video' | 'pdf' | 'file'
  ) => {
    setMaterialError('');
    setSavingMaterialUrl(url);
    try {
      await saveMediaForOffline({ url, title, kindHint });
    } catch (err: unknown) {
      setMaterialError(
        err instanceof Error ? err.message : `تعذر حفظ "${title}" للتشغيل بدون إنترنت.`
      );
    } finally {
      setSavingMaterialUrl(null);
    }
  };

  const handleSaveAllLectureMaterials = async () => {
    setMaterialError('');
    setSavingAllMaterials(true);
    const items: Array<{ url: string; title: string; kindHint: 'audio' | 'video' | 'pdf' | 'file' }> = [];
    if (lecture.audioUrl?.trim()) {
      items.push({ url: lecture.audioUrl, title: `التسجيل الصوتي: ${lecture.title}`, kindHint: 'audio' });
    }
    lecture.materials.forEach((mat) => {
      if (mat.url?.trim()) {
        items.push({
          url: mat.url,
          title: mat.title,
          kindHint: mat.type === 'audio' ? 'audio' : mat.type === 'pdf' ? 'pdf' : 'file',
        });
      }
    });

    let failedCount = 0;
    for (const item of items) {
      if (getOfflineMediaRecord(item.url)) continue;
      try {
        await saveMediaForOffline(item);
      } catch {
        failedCount += 1;
      }
    }
    if (failedCount > 0) {
      setMaterialError(
        `تم حفظ المرفقات القابلة للتنزيل، وتعذر حفظ ${failedCount} عنصر قد يكون رابطاً خارجياً غير مباشر.`
      );
    }
    setSavingAllMaterials(false);
  };

  // Used to trigger re-read of getOfflineMediaRecord when offlineRecordsTick changes
  void offlineRecordsTick;
  const hasUnsavedMaterials =
    (Boolean(lecture.audioUrl?.trim()) && !getOfflineMediaRecord(lecture.audioUrl || '')) ||
    lecture.materials.some((m) => Boolean(m.url?.trim()) && !getOfflineMediaRecord(m.url));

  const handleVideoProgressCheck = (el: HTMLVideoElement) => {
    const dur = el.duration || 0;
    const t = el.currentTime || 0;
    if (!videoCompletedFiredRef.current && dur >= 10 && (t >= dur - 3 || t / dur >= 0.97)) {
      videoCompletedFiredRef.current = true;
      onToggleCompleted(lecture.id, true);
    }
  };

  const seekVideoBy = (deltaSeconds: number) => {
    const el = videoRef.current;
    if (!el) return;
    const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : Infinity;
    const nextTime = Math.max(0, Math.min(dur, (el.currentTime || 0) + deltaSeconds));
    el.currentTime = nextTime;
    if (Number.isFinite(dur) && nextTime < dur * 0.5) {
      videoCompletedFiredRef.current = false;
    }
    if (nextTime >= 2) {
      saveUserMediaPosition(effectiveUid, syncVideoKey, nextTime, {
        legacyLocalKey: videoPosKey,
        flushCloud: true,
      });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-[#0F5A45] transition-colors cursor-pointer"
        >
          <ArrowRight className="w-4 h-4" />
          <span>العودة إلى قائمة المحاضرات</span>
        </button>

        <div className="flex flex-wrap items-center gap-3">
          <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2 tabular-nums">
            <span>{lecture.subject}</span>
            <span aria-hidden="true">·</span>
            <span>{lecture.lecturerName}</span>
            <span aria-hidden="true">·</span>
            <span>{lecture.durationMinutes} دقيقة</span>
          </div>

          {subjectLectures.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={!prevLecture}
                onClick={() => prevLecture && onSelectLecture(prevLecture.id)}
                className="inline-flex items-center gap-1 px-3 py-1.5 border border-[#DDD2B5] bg-white text-xs font-medium text-[#082E23] rounded-lg hover:bg-[#F5EFE0] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
              >
                <ChevronRight className="w-3.5 h-3.5" />
                <span>السابقة</span>
              </button>

              <div className="relative" ref={playlistMenuRef}>
                <button
                  type="button"
                  aria-expanded={showPlaylistMenu}
                  onClick={() => setShowPlaylistMenu((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#DDD2B5] bg-white text-xs font-semibold text-[#082E23] rounded-lg hover:bg-[#F5EFE0] transition-colors cursor-pointer whitespace-nowrap tabular-nums"
                >
                  <ListOrdered className="w-3.5 h-3.5 text-[#C89020]" />
                  <span>
                    فهرس الدروس ({currentIdx >= 0 ? currentIdx + 1 : 1}/{subjectLectures.length})
                  </span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-slate-500 transition-transform ${
                      showPlaylistMenu ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {showPlaylistMenu && (
                  <div className="absolute right-0 sm:right-auto sm:left-0 mt-2 w-72 sm:w-80 max-w-[calc(100vw-2rem)] bg-white border border-[#E8DFC8] rounded-xl shadow-lg z-30 overflow-hidden">
                    <div className="px-4 py-2.5 bg-[#FBF9F4] border-b border-[#E8DFC8] flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[#082E23]">
                        محاضرات مادة {lecture.subject}
                      </span>
                      <span className="text-[11px] text-slate-500 tabular-nums">
                        {subjectLectures.length} دروس
                      </span>
                    </div>
                    <div className="max-h-72 overflow-y-auto divide-y divide-[#EFE8D5]">
                      {subjectLectures.map((item, idx) => {
                        const isCurrent = item.id === lecture.id;
                        const itemDone = completedLectureIds.has(item.id);
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              setShowPlaylistMenu(false);
                              onSelectLecture(item.id);
                            }}
                            className={`w-full text-right px-4 py-2.5 flex items-center gap-2.5 transition-colors cursor-pointer ${
                              isCurrent
                                ? 'bg-[#0F5A45] text-white'
                                : 'hover:bg-[#FBF9F4] text-[#082E23]'
                            }`}
                          >
                            <span
                              className={`text-xs font-mono tabular-nums shrink-0 ${
                                isCurrent ? 'text-[#F3D37A]' : 'text-slate-400'
                              }`}
                            >
                              {String(idx + 1).padStart(2, '0')}
                            </span>
                            <div className="flex-1 min-w-0">
                              <p className="text-xs font-medium truncate">{item.title}</p>
                              <p
                                className={`text-[11px] tabular-nums ${
                                  isCurrent ? 'text-[#E8DFC8]' : 'text-slate-500'
                                }`}
                              >
                                {item.durationMinutes} دقيقة
                              </p>
                            </div>
                            {itemDone && (
                              <CheckCircle2
                                className={`w-4 h-4 shrink-0 ${
                                  isCurrent ? 'text-[#F3D37A]' : 'text-[#0F5A45]'
                                }`}
                              />
                            )}
                            {isCurrent && !itemDone && (
                              <Play className="w-3.5 h-3.5 text-[#F3D37A] shrink-0" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={!nextLecture}
                onClick={() => nextLecture && onSelectLecture(nextLecture.id)}
                className="inline-flex items-center gap-1 px-3 py-1.5 border border-[#DDD2B5] bg-white text-xs font-medium text-[#082E23] rounded-lg hover:bg-[#F5EFE0] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
              >
                <span>التالية</span>
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="bg-white border border-[#E8DFC8] rounded-xl overflow-hidden">
        <div className="grid grid-cols-1 lg:grid-cols-12">
          {/* Primary Video, Audio & Summary Column */}
          <div className="lg:col-span-8 p-6 sm:p-8 space-y-6 border-b lg:border-b-0 lg:border-l border-[#E8DFC8]">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-2 min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  {isCompleted && (
                    <CheckCircle2
                      className="w-6 h-6 text-[#0F5A45] shrink-0"
                      aria-label="تم الاستماع للمحاضرة كاملة"
                    />
                  )}
                  <h1 className="text-2xl sm:text-3xl font-bold text-[#082E23] text-balance">
                    {lecture.title}
                  </h1>
                </div>
                <p className="text-xs text-slate-500 tabular-nums">
                  تاريخ النزول: {formatArabicDateTime(lecture.releaseAt)}
                </p>
              </div>

              <button
                type="button"
                onClick={() => {
                  onToggleCompleted(lecture.id, !isCompleted);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer shrink-0 ${
                  isCompleted
                    ? 'bg-[#0F5A45]/10 border-[#0F5A45]/30 text-[#0F5A45] hover:bg-[#0F5A45]/15'
                    : 'bg-[#FBF9F4] border-[#DDD2B5] text-slate-700 hover:border-[#0F5A45] hover:text-[#0F5A45]'
                }`}
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{isCompleted ? 'مكتملة ✓' : 'تمييز كمكتملة'}</span>
              </button>
            </div>

            {/* Video / Media Stage */}
            {(hasVideo || !hasAudio) && (
              resolvingTgVideo && !offlineVideoBlobUrl ? (
                <div className="aspect-video w-full rounded-lg bg-[#082E23] border border-[#E8DFC8] flex flex-col items-center justify-center gap-3 p-6 text-center text-sm text-[#F5EFE0]">
                  <img
                    src="/assets/zulfi-emblem.webp"
                    alt=""
                    width={48}
                    height={48}
                    className="w-12 h-12 rounded-xl object-cover border border-[#C89020]/60 bg-[#FBF9F4]"
                  />
                  <span>جارٍ تجهيز تسجيل المحاضرة للعرض مباشرة داخل الموقع...</span>
                  <div className="w-40 h-1.5 rounded-full bg-white/15 overflow-hidden relative">
                    <div className="zulfi-progress-sweep absolute inset-y-0 right-0 w-2/5 rounded-full bg-gradient-to-l from-[#C89020] to-[#F3D37A]" />
                  </div>
                </div>
              ) : activeVideoSrc ? (
                <div className="space-y-2">
                  <div className="aspect-video w-full rounded-lg overflow-hidden bg-[#082E23] border border-[#E8DFC8]">
                    <video
                      ref={videoRef}
                      src={activeVideoSrc}
                      poster={tgVideoMedia?.posterUrl}
                      controls
                      playsInline
                      onLoadedMetadata={(e) => {
                        const saved = getUserMediaPosition(effectiveUid, syncVideoKey, videoPosKey);
                        const dur = e.currentTarget.duration || 0;
                        if (saved >= 3 && (dur <= 0 || saved < dur - 3)) {
                          e.currentTarget.currentTime = saved;
                        }
                      }}
                      onTimeUpdate={(e) => {
                        handleVideoProgressCheck(e.currentTarget);
                        const now = Date.now();
                        if (now - lastVideoSaveRef.current >= 2000 && e.currentTarget.currentTime >= 2) {
                          lastVideoSaveRef.current = now;
                          saveUserMediaPosition(effectiveUid, syncVideoKey, e.currentTarget.currentTime, {
                            legacyLocalKey: videoPosKey,
                            flushCloud: false,
                          });
                        }
                      }}
                      onPause={(e) => {
                        if (e.currentTarget.currentTime >= 2) {
                          saveUserMediaPosition(effectiveUid, syncVideoKey, e.currentTarget.currentTime, {
                            legacyLocalKey: videoPosKey,
                            flushCloud: true,
                          });
                        }
                      }}
                      onEnded={() => {
                        clearUserMediaPosition(effectiveUid, syncVideoKey, videoPosKey);
                        if (!videoCompletedFiredRef.current) {
                          videoCompletedFiredRef.current = true;
                          handleAutoCompletedByMedia();
                        }
                      }}
                      className="w-full h-full"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => seekVideoBy(-10)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#DDD2B5] bg-[#FBF9F4] text-[#082E23] text-xs font-semibold rounded-lg hover:bg-[#F5EFE0] transition-colors cursor-pointer tabular-nums"
                        title="تأخير ١٠ ثوانٍ"
                      >
                        <RotateCcw className="w-3.5 h-3.5 text-[#0F5A45]" />
                        <span>تأخير 10 ث</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => seekVideoBy(10)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#DDD2B5] bg-[#FBF9F4] text-[#082E23] text-xs font-semibold rounded-lg hover:bg-[#F5EFE0] transition-colors cursor-pointer tabular-nums"
                        title="تقديم ١٠ ثوانٍ"
                      >
                        <span>تقديم 10 ث</span>
                        <RotateCw className="w-3.5 h-3.5 text-[#0F5A45]" />
                      </button>
                    </div>

                    {lecture.videoUrl && (
                      <div className="flex flex-wrap items-center gap-2">
                        {getOfflineMediaRecord(lecture.videoUrl) ? (
                          <button
                            type="button"
                            onClick={() => void removeOfflineMedia(lecture.videoUrl)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#0F5A45]/30 bg-[#0F5A45]/5 text-[#0F5A45] text-xs font-medium rounded-lg hover:bg-red-50 hover:text-red-700 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>الفيديو متاح بدون نت (اضغط للحذف)</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={savingMaterialUrl === lecture.videoUrl}
                            onClick={() =>
                              void handleSaveSingleMaterial(lecture.videoUrl, lecture.title, 'video')
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#C89020]/60 bg-white text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] disabled:opacity-60 cursor-pointer"
                          >
                            <CloudDownload className="w-3.5 h-3.5 text-[#0F5A45]" />
                            <span>
                              {savingMaterialUrl === lecture.videoUrl
                                ? 'جارٍ حفظ الفيديو...'
                                : 'حفظ الفيديو بدون نت'}
                            </span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              ) : resolvedDirectTgAudioUrl ? (
                <AudioRecordingPlayer
                  uid={effectiveUid}
                  title={`التسجيل الصوتي: ${lecture.title}`}
                  url={lecture.videoUrl}
                  storageKey={`lec_vid_audio_${lecture.id}`}
                  onCompleted={handleAutoCompletedByMedia}
                />
              ) : video.kind === 'telegram-embed' && video.src ? (
                <div className="border border-[#E8DFC8] rounded-lg p-4 bg-[#FBF9F4] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#082E23]">
                      تسجيل المحاضرة مضمّن داخل الموقع
                    </span>
                    <a
                      href={video.openUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#0F5A45] hover:underline"
                    >
                      <span>فتح في تليجرام عند الحاجة</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>
                  <iframe
                    src={video.src}
                    title={lecture.title}
                    className="w-full h-96 rounded-md border border-[#E8DFC8] bg-white"
                  />
                </div>
              ) : (
                <div className="aspect-video w-full rounded-lg overflow-hidden bg-[#082E23] border border-[#E8DFC8]">
                  {video.kind === 'iframe' && video.src ? (
                    <iframe
                      src={video.src}
                      title={lecture.title}
                      className="w-full h-full"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                      allowFullScreen
                    />
                  ) : video.kind === 'terabox' && video.openUrl ? (
                    <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center text-white space-y-4">
                      <PlayCircle className="w-12 h-12 text-[#F3D37A]" />
                      <div className="space-y-1.5 max-w-md">
                        <p className="text-base font-bold text-white">تسجيل المحاضرة عبر TeraBox</p>
                        <p className="text-xs sm:text-sm text-[#F5EFE0] leading-relaxed">
                          روابط تيرابوكس تُفتح مباشرة في موقع أو تطبيق TeraBox للمشاهدة أو التحميل بجودة كاملة.
                        </p>
                      </div>
                      <a
                        href={video.openUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#C89020] text-[#082E23] text-sm font-semibold rounded-lg hover:bg-[#D9A22E]"
                      >
                        <span>فتح المحاضرة على TeraBox</span>
                        <ExternalLink className="w-4 h-4" />
                      </a>
                    </div>
                  ) : video.src ? (
                    <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center text-white space-y-4">
                      <PlayCircle className="w-12 h-12 text-[#F3D37A]" />
                      <p className="text-sm text-[#F5EFE0] max-w-md leading-relaxed">
                        التسجيل متاح عبر الرابط المرفق لهذه المحاضرة.
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-3">
                        <button
                          type="button"
                          onClick={() => openPdfPreview({ title: lecture.title, url: video.openUrl })}
                          className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#C89020] text-[#082E23] text-sm font-semibold rounded-lg hover:bg-[#D9A22E] cursor-pointer"
                        >
                          <Eye className="w-4 h-4" />
                          <span>فتح داخل الموقع</span>
                        </button>
                        <a
                          href={video.openUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-2 px-4 py-2.5 border border-white/30 text-white text-sm font-medium rounded-lg hover:bg-white/10"
                        >
                          <span>فتح في نافذة جديدة</span>
                          <ExternalLink className="w-4 h-4" />
                        </a>
                      </div>
                    </div>
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-[#E8DFC8]/70 text-sm">
                      لم يُضف رابط فيديو لهذه المحاضرة بعد.
                    </div>
                  )}
                </div>
              )
            )}

            {/* Dedicated Voice/Recording Audio Player */}
            {hasAudio && lecture.audioUrl && (
              <AudioRecordingPlayer
                uid={effectiveUid}
                title="التسجيل الصوتي للمحاضرة"
                url={lecture.audioUrl}
                storageKey={`lec_audio_${lecture.id}`}
                onCompleted={handleAutoCompletedByMedia}
              />
            )}
          </div>

          {/* Side Column: Materials & Linked Quiz */}
          <aside className="lg:col-span-4 p-6 sm:p-8 space-y-8 bg-[#FBF9F4]/80">
            {/* Materials Section */}
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E8DFC8] pb-3">
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-bold text-[#082E23]">المرفقات العلمية</h2>
                  <span className="text-xs text-slate-500 tabular-nums">
                    ({lecture.materials.length})
                  </span>
                </div>

                {(lecture.materials.length > 0 || hasAudio) && hasUnsavedMaterials && (
                  <button
                    type="button"
                    disabled={savingAllMaterials}
                    onClick={() => void handleSaveAllLectureMaterials()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 border border-[#C89020]/60 bg-white text-[#082E23] text-[11px] font-semibold rounded-lg hover:bg-[#F5EFE0] disabled:opacity-60 cursor-pointer"
                  >
                    <CloudDownload className="w-3.5 h-3.5 text-[#0F5A45]" />
                    <span>{savingAllMaterials ? 'جارٍ الحفظ...' : 'حفظ الكل بدون نت'}</span>
                  </button>
                )}
              </div>

              {materialError && (
                <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                  {materialError}
                </p>
              )}

              {lecture.materials.length === 0 ? (
                <p className="text-sm text-slate-500">لا توجد مرفقات لهذه المحاضرة.</p>
              ) : (
                <ul className="divide-y divide-[#E8DFC8]">
                  {lecture.materials.map((mat, idx) => {
                    if (mat.type === 'audio') {
                      return (
                        <li key={`${mat.title}-${idx}`} className="py-3.5 first:pt-0 last:pb-0">
                          <AudioRecordingPlayer
                            uid={effectiveUid}
                            title={mat.title}
                            url={mat.url}
                            storageKey={`lec_${lecture.id}_mat_${idx}`}
                            compact
                            onCompleted={handleAutoCompletedByMedia}
                          />
                        </li>
                      );
                    }

                    const pdfInfo = getPdfUrlInfo(mat.url);
                    const offlineRec: OfflineMediaRecord | null = getOfflineMediaRecord(mat.url);
                    const isSavingThis = savingMaterialUrl === mat.url;

                    return (
                      <li key={`${mat.title}-${idx}`} className="py-3.5 first:pt-0 last:pb-0 space-y-2.5">
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2 text-sm font-medium text-[#082E23]">
                            <FileText className="w-4 h-4 shrink-0 text-[#C89020]" />
                            <span className="truncate">{mat.title}</span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                            <span>{getMaterialTypeLabel(mat.type)}</span>
                            {offlineRec && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#0F5A45]/10 text-[#0F5A45] text-[11px] font-semibold">
                                <CheckCircle2 className="w-3 h-3" />
                                <span>
                                  متاح بدون نت{' '}
                                  {offlineRec.sizeBytes ? `(${formatBytesArabic(offlineRec.sizeBytes)})` : ''}
                                </span>
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => openPdfPreview({ title: mat.title, url: mat.url })}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>عرض داخل الموقع</span>
                          </button>

                          {offlineRec ? (
                            <button
                              type="button"
                              onClick={() => void removeOfflineMedia(mat.url)}
                              title="حذف النسخة المحفوظة بدون نت"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-[#DDD2B5] bg-white text-slate-600 text-xs font-medium rounded-lg hover:bg-red-50 hover:text-red-700 hover:border-red-200 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>حذف المحفوظ</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={isSavingThis}
                              onClick={() =>
                                void handleSaveSingleMaterial(
                                  mat.url,
                                  mat.title,
                                  mat.type === 'pdf' ? 'pdf' : 'file'
                                )
                              }
                              className="inline-flex items-center gap-1 px-3 py-1.5 border border-[#C89020]/60 bg-white text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] disabled:opacity-60 cursor-pointer"
                            >
                              <CloudDownload className="w-3.5 h-3.5 text-[#0F5A45]" />
                              <span>{isSavingThis ? 'جارٍ الحفظ...' : 'حفظ بدون نت'}</span>
                            </button>
                          )}

                          <a
                            href={pdfInfo.downloadUrl}
                            download
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-3 py-1.5 border border-[#DDD2B5] bg-white text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0]"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>تحميل</span>
                          </a>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Linked Lecture Quiz Section */}
            <div className="space-y-4 pt-4 border-t border-[#E8DFC8]">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-bold text-[#082E23]">اختبار المحاضرة</h2>
              </div>

              {!linkedQuiz ? (
                <p className="text-sm text-slate-500">لم يُنشر اختبار مرتبط بهذه المحاضرة بعد.</p>
              ) : (
                <div className="space-y-4">
                  <div className="space-y-1">
                    <h3 className="text-sm font-semibold text-[#082E23]">{linkedQuiz.title}</h3>
                    <p className="text-xs text-slate-500 tabular-nums">
                      {isExternalQuiz(linkedQuiz)
                        ? `اختبار خارجي · ${linkedQuiz.durationMinutes} دقيقة`
                        : `${linkedQuiz.questions.length} أسئلة · ${linkedQuiz.durationMinutes} دقيقة`}
                    </p>
                  </div>

                  <div className="space-y-1.5 text-xs text-slate-600 tabular-nums">
                    <div className="flex items-center gap-2">
                      <CalendarClock className="w-4 h-4 text-[#C89020] shrink-0" />
                      <span>يفتح: {formatArabicDateTime(linkedQuiz.openAt)}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <CalendarClock className="w-4 h-4 text-[#C89020] shrink-0" />
                      <span>يغلق: {formatArabicDateTime(linkedQuiz.closeAt)}</span>
                    </div>
                  </div>

                  {submission ? (
                    <div className="space-y-3 pt-1">
                      <div className="flex items-center gap-2 text-sm font-semibold text-[#0F5A45]">
                        <CheckCircle2 className="w-4 h-4 shrink-0 text-[#C89020]" />
                        <span className="tabular-nums">
                          تم تسليم الاختبار · درجتك {submission.score}% ({submission.correctCount}/{submission.totalQuestions})
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenQuiz(linkedQuiz)}
                        className="w-full py-2.5 px-4 border border-[#DDD2B5] bg-white text-[#082E23] text-sm font-medium rounded-lg hover:bg-[#F5EFE0] transition-colors cursor-pointer"
                      >
                        مراجعة إجاباتي
                      </button>
                    </div>
                  ) : isExternalQuiz(linkedQuiz) &&
                    linkedQuiz.externalUrl &&
                    isSafeHttpUrl(linkedQuiz.externalUrl) ? (
                    isExternalQuizCompleted ? (
                      <div className="space-y-2.5 pt-1">
                        <div className="flex items-center gap-2 text-sm font-semibold text-[#0F5A45]">
                          <CheckCircle2 className="w-4 h-4 shrink-0 text-[#C89020]" />
                          <span>تم أداء هذا الاختبار</span>
                        </div>
                        <div className="flex flex-col gap-2">
                          {quizState === 'open' && (
                            <a
                              href={linkedQuiz.externalUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="w-full py-2 px-4 border border-[#DDD2B5] bg-white text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] transition-colors inline-flex items-center justify-center gap-2"
                            >
                              <ExternalLink className="w-3.5 h-3.5 text-[#0F5A45]" />
                              <span>فتح رابط الاختبار مجدداً</span>
                            </a>
                          )}
                          {onToggleExternalQuizCompleted && (
                            <button
                              type="button"
                              onClick={() => onToggleExternalQuizCompleted(linkedQuiz.id, false)}
                              className="w-full py-1.5 px-3 text-xs font-medium text-slate-600 hover:text-[#082E23] hover:bg-[#F5EFE0] rounded-lg transition-colors cursor-pointer"
                            >
                              إلغاء علامة الإكمال
                            </button>
                          )}
                        </div>
                      </div>
                    ) : quizState === 'open' ? (
                      <div className="space-y-2.5">
                        <a
                          href={linkedQuiz.externalUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="w-full py-2.5 px-4 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] transition-colors inline-flex items-center justify-center gap-2"
                        >
                          <ExternalLink className="w-4 h-4" />
                          <span>بدء الاختبار الآن</span>
                        </a>
                        {onToggleExternalQuizCompleted && (
                          <button
                            type="button"
                            onClick={() => onToggleExternalQuizCompleted(linkedQuiz.id, true)}
                            className="w-full py-2 px-4 border border-[#0F5A45]/35 bg-white text-[#0F5A45] text-xs font-semibold rounded-lg hover:bg-[#0F5A45]/5 transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>تم الاختبار</span>
                          </button>
                        )}
                      </div>
                    ) : quizState === 'upcoming' ? (
                      <div className="flex items-center gap-2 text-xs font-medium text-[#9E6B0D]">
                        <Lock className="w-4 h-4 shrink-0" />
                        <span>الاختبار مجدول ولم يفتح بعد</span>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        <div className="flex items-center gap-2 text-xs font-medium text-red-700">
                          <Lock className="w-4 h-4 shrink-0" />
                          <span>انتهى موعد إغلاق الاختبار</span>
                        </div>
                        {onToggleExternalQuizCompleted && (
                          <button
                            type="button"
                            onClick={() => onToggleExternalQuizCompleted(linkedQuiz.id, true)}
                            className="w-full py-2 px-4 border border-[#0F5A45]/35 bg-white text-[#0F5A45] text-xs font-semibold rounded-lg hover:bg-[#0F5A45]/5 transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>تم الاختبار</span>
                          </button>
                        )}
                      </div>
                    )
                  ) : quizState === 'open' ? (
                    <button
                      type="button"
                      onClick={() => onOpenQuiz(linkedQuiz)}
                      className="w-full py-2.5 px-4 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <ClipboardCheck className="w-4 h-4" />
                      <span>بدء الاختبار الآن</span>
                    </button>
                  ) : quizState === 'upcoming' ? (
                    <div className="flex items-center gap-2 text-xs font-medium text-[#9E6B0D]">
                      <Lock className="w-4 h-4 shrink-0" />
                      <span>الاختبار مجدول ولم يفتح بعد</span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 text-xs font-medium text-red-700">
                      <Lock className="w-4 h-4 shrink-0" />
                      <span>انتهى موعد إغلاق الاختبار</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </aside>
        </div>
      </div>

      {pdfPreview && (
        <Suspense fallback={null}>
          <PdfViewerModal
            title={pdfPreview.title}
            url={pdfPreview.url}
            onClose={closePdfPreview}
          />
        </Suspense>
      )}
    </div>
  );
}
