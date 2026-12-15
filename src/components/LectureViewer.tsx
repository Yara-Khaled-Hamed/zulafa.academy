import { Suspense, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Download,
  ExternalLink,
  Eye,
  FileText,
  ListOrdered,
  Lock,
  Play,
  PlayCircle,
} from 'lucide-react';
import { lazyWithRetry } from '../lib/lazyWithRetry';
import {
  formatArabicDateTime,
  getEmbedVideoInfo,
  getMaterialTypeLabel,
  getPdfUrlInfo,
  getQuizWindowState,
  getTelegramStreamProxyUrl,
  resolveTelegramMediaClient,
  type TelegramResolvedMedia,
} from '../lib/scheduleUtils';
import { AudioRecordingPlayer } from './AudioRecordingPlayer';
import type { Lecture, Quiz, QuizSubmission } from '../types/academy';

const PdfViewerModal = lazyWithRetry(() =>
  import('./PdfViewerModal').then((m) => ({ default: m.PdfViewerModal }))
);

interface LectureViewerProps {
  lecture: Lecture;
  subjectLectures: Lecture[];
  linkedQuiz?: Quiz;
  submission?: QuizSubmission;
  nowMs: number;
  onBack: () => void;
  onSelectLecture: (lectureId: string) => void;
  onOpenQuiz: (quiz: Quiz) => void;
}

export function LectureViewer({
  lecture,
  subjectLectures,
  linkedQuiz,
  submission,
  nowMs,
  onBack,
  onSelectLecture,
  onOpenQuiz,
}: LectureViewerProps) {
  const [pdfPreview, setPdfPreview] = useState<{ title: string; url: string } | null>(null);
  const [showPlaylistMenu, setShowPlaylistMenu] = useState(false);
  const playlistMenuRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastVideoSaveRef = useRef(0);
  const videoPosKey = `zulfi_video_pos_${lecture.id}`;

  const video = getEmbedVideoInfo(lecture.videoUrl);
  const hasVideo = Boolean(lecture.videoUrl && lecture.videoUrl.trim());
  const hasAudio = Boolean(lecture.audioUrl && lecture.audioUrl.trim());
  const quizState = linkedQuiz ? getQuizWindowState(linkedQuiz, nowMs) : null;

  const [resolvingTgVideo, setResolvingTgVideo] = useState(video.kind === 'telegram-embed');
  const [tgVideoMedia, setTgVideoMedia] = useState<TelegramResolvedMedia | null>(null);

  useEffect(() => {
    setShowPlaylistMenu(false);
    return () => {
      const el = videoRef.current;
      if (el && el.currentTime >= 2) {
        try {
          localStorage.setItem(videoPosKey, String(Math.floor(el.currentTime)));
        } catch {
          // Ignore storage error
        }
      }
    };
  }, [lecture.id, videoPosKey]);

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
                            {isCurrent && <Play className="w-3.5 h-3.5 text-[#F3D37A] shrink-0" />}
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
            <div className="space-y-2">
              <h1 className="text-2xl sm:text-3xl font-bold text-[#082E23] text-balance">
                {lecture.title}
              </h1>
              <p className="text-xs text-slate-500 tabular-nums">
                تاريخ النزول: {formatArabicDateTime(lecture.releaseAt)}
              </p>
            </div>

            {/* Video / Media Stage */}
            {(hasVideo || !hasAudio) && (
              resolvingTgVideo ? (
                <div className="aspect-video w-full rounded-lg bg-[#082E23] border border-[#E8DFC8] flex items-center justify-center text-sm text-[#F5EFE0]">
                  جارٍ تجهيز تسجيل المحاضرة للعرض مباشرة داخل الموقع...
                </div>
              ) : resolvedDirectTgVideoUrl ? (
                <div className="aspect-video w-full rounded-lg overflow-hidden bg-[#082E23] border border-[#E8DFC8]">
                  <video
                    ref={videoRef}
                    src={resolvedDirectTgVideoUrl}
                    poster={tgVideoMedia?.posterUrl}
                    controls
                    playsInline
                    onLoadedMetadata={(e) => {
                      try {
                        const raw = localStorage.getItem(videoPosKey);
                        const saved = raw ? Number(raw) : 0;
                        const dur = e.currentTarget.duration || 0;
                        if (saved >= 3 && (dur <= 0 || saved < dur - 3)) {
                          e.currentTarget.currentTime = saved;
                        }
                      } catch {
                        // Ignore
                      }
                    }}
                    onTimeUpdate={(e) => {
                      const now = Date.now();
                      if (now - lastVideoSaveRef.current >= 2000 && e.currentTarget.currentTime >= 2) {
                        lastVideoSaveRef.current = now;
                        try {
                          localStorage.setItem(videoPosKey, String(Math.floor(e.currentTarget.currentTime)));
                        } catch {
                          // Ignore
                        }
                      }
                    }}
                    onPause={(e) => {
                      if (e.currentTarget.currentTime >= 2) {
                        try {
                          localStorage.setItem(videoPosKey, String(Math.floor(e.currentTarget.currentTime)));
                        } catch {
                          // Ignore
                        }
                      }
                    }}
                    onEnded={() => {
                      try {
                        localStorage.removeItem(videoPosKey);
                      } catch {
                        // Ignore
                      }
                    }}
                    className="w-full h-full"
                  />
                </div>
              ) : resolvedDirectTgAudioUrl ? (
                <AudioRecordingPlayer
                  title={`التسجيل الصوتي: ${lecture.title}`}
                  url={lecture.videoUrl}
                  storageKey={`lec_vid_audio_${lecture.id}`}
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
                  ) : video.kind === 'video' && video.src ? (
                    <video
                      ref={videoRef}
                      src={video.src}
                      controls
                      playsInline
                      onLoadedMetadata={(e) => {
                        try {
                          const raw = localStorage.getItem(videoPosKey);
                          const saved = raw ? Number(raw) : 0;
                          const dur = e.currentTarget.duration || 0;
                          if (saved >= 3 && (dur <= 0 || saved < dur - 3)) {
                            e.currentTarget.currentTime = saved;
                          }
                        } catch {
                          // Ignore
                        }
                      }}
                      onTimeUpdate={(e) => {
                        const now = Date.now();
                        if (now - lastVideoSaveRef.current >= 2000 && e.currentTarget.currentTime >= 2) {
                          lastVideoSaveRef.current = now;
                          try {
                            localStorage.setItem(videoPosKey, String(Math.floor(e.currentTarget.currentTime)));
                          } catch {
                            // Ignore
                          }
                        }
                      }}
                      onPause={(e) => {
                        if (e.currentTarget.currentTime >= 2) {
                          try {
                            localStorage.setItem(videoPosKey, String(Math.floor(e.currentTarget.currentTime)));
                          } catch {
                            // Ignore
                          }
                        }
                      }}
                      onEnded={() => {
                        try {
                          localStorage.removeItem(videoPosKey);
                        } catch {
                          // Ignore
                        }
                      }}
                      className="w-full h-full"
                    />
                  ) : video.src ? (
                    <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center text-white space-y-4">
                      <PlayCircle className="w-12 h-12 text-[#F3D37A]" />
                      <p className="text-sm text-[#F5EFE0] max-w-md leading-relaxed">
                        التسجيل متاح عبر الرابط المرفق لهذه المحاضرة.
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-3">
                        <button
                          type="button"
                          onClick={() => setPdfPreview({ title: lecture.title, url: video.openUrl })}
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
                title="التسجيل الصوتي للمحاضرة"
                url={lecture.audioUrl}
                storageKey={`lec_audio_${lecture.id}`}
              />
            )}
          </div>

          {/* Side Column: Materials & Linked Quiz */}
          <aside className="lg:col-span-4 p-6 sm:p-8 space-y-8 bg-[#FBF9F4]/80">
            {/* Materials Section */}
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-[#E8DFC8] pb-3">
                <h2 className="text-lg font-bold text-[#082E23]">المرفقات العلمية</h2>
                <span className="text-xs text-slate-500 tabular-nums">
                  {lecture.materials.length} ملفات
                </span>
              </div>

              {lecture.materials.length === 0 ? (
                <p className="text-sm text-slate-500">لا توجد مرفقات لهذه المحاضرة.</p>
              ) : (
                <ul className="divide-y divide-[#E8DFC8]">
                  {lecture.materials.map((mat, idx) => {
                    if (mat.type === 'audio') {
                      return (
                        <li key={`${mat.title}-${idx}`} className="py-3.5 first:pt-0 last:pb-0">
                          <AudioRecordingPlayer
                            title={mat.title}
                            url={mat.url}
                            storageKey={`lec_${lecture.id}_mat_${idx}`}
                            compact
                          />
                        </li>
                      );
                    }

                    const pdfInfo = getPdfUrlInfo(mat.url);
                    return (
                      <li key={`${mat.title}-${idx}`} className="py-3.5 first:pt-0 last:pb-0 space-y-2.5">
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2 text-sm font-medium text-[#082E23]">
                            <FileText className="w-4 h-4 shrink-0 text-[#C89020]" />
                            <span className="truncate">{mat.title}</span>
                          </div>
                          <p className="text-xs text-slate-500">
                            {getMaterialTypeLabel(mat.type)}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setPdfPreview({ title: mat.title, url: mat.url })}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>عرض داخل الموقع</span>
                          </button>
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
                      {linkedQuiz.questions.length} أسئلة · {linkedQuiz.durationMinutes} دقيقة · النجاح من {linkedQuiz.passingScore}%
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
            onClose={() => setPdfPreview(null)}
          />
        </Suspense>
      )}
    </div>
  );
}
