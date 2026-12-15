import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type TouchEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  HardDriveDownload,
  Lock,
  Play,
  RefreshCw,
  Search,
  UserPlus,
  X,
} from 'lucide-react';
import {
  ACADEMY_INFO,
  INTRO_LECTURES_SCHEDULE,
  INTRO_QUIZZES_SCHEDULE,
  getSubjectDetailInfo,
} from '../lib/academyInfo';
import { lazyWithRetry } from '../lib/lazyWithRetry';
import { isMediaSavedOffline, subscribeOfflineMediaChanges } from '../lib/offlineMedia';
import {
  formatArabicDateShort,
  formatRemainingTime,
  formatTwoPartName,
  getLectureAvailability,
  getMaterialTypeLabel,
  getQuizWindowState,
  isLectureReleasedThisWeek,
} from '../lib/scheduleUtils';
import { LoadingPortalScreen } from './LoadingPortalScreen';
import type { ActiveSection } from './Navbar';
import {
  SUBJECT_OPTIONS,
  type Cohort,
  type Lecture,
  type Quiz,
  type QuizSubmission,
  type StudentProfile,
} from '../types/academy';

const loadLectureViewer = () =>
  import('./LectureViewer').then((m) => ({ default: m.LectureViewer }));
const loadQuizRunner = () =>
  import('./QuizRunner').then((m) => ({ default: m.QuizRunner }));

const LectureViewer = lazyWithRetry(loadLectureViewer);
const QuizRunner = lazyWithRetry(loadQuizRunner);

interface StudentDashboardProps {
  student: StudentProfile;
  lectures: Lecture[];
  quizzes: Quiz[];
  submissions: QuizSubmission[];
  activeSection: Exclude<ActiveSection, 'admin'>;
  selectedSubjectPage: string | null;
  selectedLectureId: string | null;
  selectedQuizId: string | null;
  completedLectureIds: Set<string>;
  onToggleLectureCompleted: (lectureId: string, completed: boolean) => void;
  onSelectSubjectPage: (subject: string | null) => void;
  onSelectLectureId: (lectureId: string | null) => void;
  onSelectQuizId: (quizId: string | null) => void;
  onOpenQuizFromLecture: (quizId: string) => void;
  onBack: () => void;
  onNavigate: (section: ActiveSection) => void;
  onSubmissionAdded: (sub: QuizSubmission) => void;
  onRefreshData?: () => void;
  refreshingData?: boolean;
  supervisorCohortMode?: {
    cohorts: Cohort[];
    selectedCohortId: string;
    onSelectCohort: (cohortId: string) => void;
    onJoinCohortAsStudent: (cohortId: string) => Promise<void>;
  };
}

export function StudentDashboard({
  student,
  lectures,
  quizzes,
  submissions,
  activeSection,
  selectedSubjectPage,
  selectedLectureId,
  selectedQuizId,
  completedLectureIds,
  onToggleLectureCompleted,
  onSelectSubjectPage,
  onSelectLectureId,
  onSelectQuizId,
  onOpenQuizFromLecture,
  onBack,
  onNavigate,
  onSubmissionAdded,
  onRefreshData,
  refreshingData = false,
  supervisorCohortMode,
}: StudentDashboardProps) {
  const [lectureSearch, setLectureSearch] = useState('');
  const [subjectSearch, setSubjectSearch] = useState('');
  const [subjectVisibleCount, setSubjectVisibleCount] = useState(16);
  const [quizzesVisibleCount, setQuizzesVisibleCount] = useState(24);
  const [joiningCohort, setJoiningCohort] = useState(false);
  const [showWeeklySchedule, setShowWeeklySchedule] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [offlineTick, setOfflineTick] = useState(0);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setSubjectVisibleCount(16);
    setSubjectSearch('');
  }, [selectedSubjectPage, activeSection]);

  useEffect(() => {
    setQuizzesVisibleCount(24);
  }, [activeSection]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    return subscribeOfflineMediaChanges(() => {
      setOfflineTick((t) => t + 1);
    });
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadLectureViewer();
      void loadQuizRunner();
    }, 300);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      if (!event.state?.zulfiSchedule) {
        setShowWeeklySchedule(false);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const openWeeklyScheduleModal = useCallback(() => {
    const currentState = (window.history.state || {}) as Record<string, unknown>;
    const currentDepth = typeof currentState.depth === 'number' ? currentState.depth : 0;
    try {
      window.history.pushState(
        { ...currentState, zulfiNav: true, zulfiSchedule: true, depth: currentDepth + 1 },
        ''
      );
    } catch {
      // Ignore history restrictions
    }
    setShowWeeklySchedule(true);
  }, []);

  const closeWeeklyScheduleModal = useCallback(() => {
    if (window.history.state?.zulfiSchedule) {
      window.history.back();
    } else {
      setShowWeeklySchedule(false);
    }
  }, []);

  useEffect(() => {
    if (!showWeeklySchedule) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeWeeklyScheduleModal();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [showWeeklySchedule, closeWeeklyScheduleModal]);

  const handleMainTouchStart = (e: TouchEvent<HTMLElement>) => {
    if (e.touches.length !== 1) {
      touchStartRef.current = null;
      return;
    }
    const target = e.target as HTMLElement | null;
    if (target) {
      if (target.closest('input, textarea, select, audio, video, [data-no-swipe]')) {
        touchStartRef.current = null;
        return;
      }
      let cur: HTMLElement | null = target;
      while (cur && cur !== e.currentTarget) {
        if (cur.scrollWidth > cur.clientWidth + 8) {
          const ov = window.getComputedStyle(cur).overflowX;
          if (ov === 'auto' || ov === 'scroll') {
            touchStartRef.current = null;
            return;
          }
        }
        cur = cur.parentElement;
      }
    }
    touchStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
    };
  };

  const handleMainTouchEnd = (e: TouchEvent<HTMLElement>) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start || e.changedTouches.length !== 1) return;

    const dx = e.changedTouches[0].clientX - start.x;
    const dy = e.changedTouches[0].clientY - start.y;

    if (Math.abs(dx) < 65 || Math.abs(dx) < Math.abs(dy) * 1.6 || Math.abs(dy) > 90) {
      return;
    }

    const sectionsOrder: Array<Exclude<ActiveSection, 'admin'>> = ['lectures', 'quizzes', 'grades'];
    const currentIdx = sectionsOrder.indexOf(activeSection);
    if (currentIdx === -1) return;

    // RTL tab layout: lectures (right) -> quizzes (center) -> grades (left)
    const nextIdx = dx > 0 ? currentIdx + 1 : currentIdx - 1;
    if (nextIdx >= 0 && nextIdx < sectionsOrder.length) {
      onNavigate(sectionsOrder[nextIdx]);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const submissionByQuizId = useMemo(() => {
    const map = new Map<string, QuizSubmission>();
    submissions.forEach((s) => map.set(s.quizId, s));
    return map;
  }, [submissions]);

  const quizByLectureId = useMemo(() => {
    const map = new Map<string, Quiz>();
    quizzes.forEach((q) => map.set(q.lectureId, q));
    return map;
  }, [quizzes]);

  const releasedLectures = useMemo(
    () => lectures.filter((l) => getLectureAvailability(l, nowMs) === 'released'),
    [lectures, nowMs]
  );

  const thisWeekLectures = useMemo(
    () => lectures.filter((l) => isLectureReleasedThisWeek(l, nowMs)),
    [lectures, nowMs]
  );

  const quickJumpSubjects = useMemo(() => {
    const introCoreSubjects = SUBJECT_OPTIONS.slice(0, 4);
    const activeSubjectsList = SUBJECT_OPTIONS.filter(
      (subj, idx) => idx < 4 || releasedLectures.some((l) => l.subject === subj)
    );
    return activeSubjectsList.length > 0 ? activeSubjectsList : [...introCoreSubjects];
  }, [releasedLectures]);

  const subjectCountsMap = useMemo(() => {
    const map = new Map<string, { released: number; thisWeek: number }>();
    for (const lec of releasedLectures) {
      const entry = map.get(lec.subject) || { released: 0, thisWeek: 0 };
      entry.released += 1;
      if (isLectureReleasedThisWeek(lec, nowMs)) {
        entry.thisWeek += 1;
      }
      map.set(lec.subject, entry);
    }
    return map;
  }, [releasedLectures, nowMs]);

  const subjectAllLectures = useMemo(
    () =>
      selectedSubjectPage
        ? releasedLectures.filter((l) => l.subject === selectedSubjectPage)
        : [],
    [releasedLectures, selectedSubjectPage]
  );

  const subjectQuizzes = useMemo(() => {
    if (!selectedSubjectPage) return [];
    const subjectLectureIds = new Set(subjectAllLectures.map((l) => l.id));
    return quizzes.filter((q) => subjectLectureIds.has(q.lectureId));
  }, [selectedSubjectPage, subjectAllLectures, quizzes]);

  const avgScore = useMemo(
    () =>
      submissions.length > 0
        ? Math.round(submissions.reduce((sum, s) => sum + s.score, 0) / submissions.length)
        : 0,
    [submissions]
  );

  const twoPartStudentName = useMemo(
    () => formatTwoPartName(student.fullName) || student.fullName,
    [student.fullName]
  );

  const normalizedSubjectSearch = subjectSearch.trim().toLowerCase();

  const subjectFilteredLectures = useMemo(() => {
    if (!normalizedSubjectSearch) return subjectAllLectures;
    return subjectAllLectures.filter(
      (l) =>
        l.title.toLowerCase().includes(normalizedSubjectSearch) ||
        l.lecturerName.toLowerCase().includes(normalizedSubjectSearch) ||
        l.materials.some(
          (m) =>
            m.title.toLowerCase().includes(normalizedSubjectSearch) ||
            getMaterialTypeLabel(m.type).toLowerCase().includes(normalizedSubjectSearch)
        )
    );
  }, [normalizedSubjectSearch, subjectAllLectures]);

  const normalizedSearch = lectureSearch.trim().toLowerCase();

  const filteredLectures = useMemo(() => {
    const base = normalizedSearch ? releasedLectures : thisWeekLectures;
    if (!normalizedSearch) return base;
    return base.filter(
      (l) =>
        l.title.toLowerCase().includes(normalizedSearch) ||
        l.lecturerName.toLowerCase().includes(normalizedSearch) ||
        l.subject.toLowerCase().includes(normalizedSearch) ||
        l.materials.some(
          (m) =>
            m.title.toLowerCase().includes(normalizedSearch) ||
            getMaterialTypeLabel(m.type).toLowerCase().includes(normalizedSearch)
        )
    );
  }, [normalizedSearch, releasedLectures, thisWeekLectures]);

  const subjectGroupsToShow = useMemo(
    () =>
      SUBJECT_OPTIONS.map((subj) => ({
        subject: subj,
        items: filteredLectures.filter((l) => l.subject === subj),
      })).filter((g) => g.items.length > 0),
    [filteredLectures]
  );

  // Trigger memo/render refresh when offline media changes
  void offlineTick;

  if (student.status === 'suspended') {
    return (
      <main className="max-w-3xl mx-auto px-4 py-16">
        <div className="bg-white border border-[#E8DFC8] rounded-xl p-8 space-y-3 text-center">
          <Lock className="w-8 h-8 text-red-700 mx-auto" />
          <h1 className="text-2xl font-bold text-[#082E23]">الحساب موقوف مؤقتاً</h1>
          <p className="text-sm text-slate-600">
            حسابك في {student.cohortName} موقوف حالياً من قبل إدارة الأكاديمية. يرجى التواصل مع المشرف.
          </p>
        </div>
      </main>
    );
  }

  const selectedLecture = selectedLectureId
    ? releasedLectures.find((l) => l.id === selectedLectureId) || null
    : null;
  const selectedQuiz = selectedQuizId
    ? quizzes.find((q) => q.id === selectedQuizId) || null
    : null;

  if (selectedQuiz) {
    return (
      <main className="max-w-7xl mx-auto px-4 sm:px-8 py-8">
        <Suspense fallback={<LoadingPortalScreen variant="quiz" />}>
          <QuizRunner
            quiz={selectedQuiz}
            student={student}
            existingSubmission={submissionByQuizId.get(selectedQuiz.id)}
            nowMs={nowMs}
            onBack={onBack}
            onSubmitted={(sub) => onSubmissionAdded(sub)}
          />
        </Suspense>
      </main>
    );
  }

  if (selectedLecture) {
    const linkedQuiz = quizByLectureId.get(selectedLecture.id);
    const sameSubjectLectures = releasedLectures.filter(
      (l) => l.subject === selectedLecture.subject
    );
    return (
      <main className="max-w-7xl mx-auto px-4 sm:px-8 py-8">
        <Suspense fallback={<LoadingPortalScreen variant="lecture" />}>
          <LectureViewer
            lecture={selectedLecture}
            subjectLectures={sameSubjectLectures}
            linkedQuiz={linkedQuiz}
            submission={linkedQuiz ? submissionByQuizId.get(linkedQuiz.id) : undefined}
            nowMs={nowMs}
            isCompleted={completedLectureIds.has(selectedLecture.id)}
            completedLectureIds={completedLectureIds}
            onToggleCompleted={onToggleLectureCompleted}
            onBack={onBack}
            onSelectLecture={(nextId) => onSelectLectureId(nextId)}
            onOpenQuiz={(q) => onOpenQuizFromLecture(q.id)}
          />
        </Suspense>
      </main>
    );
  }

  const renderLectureCard = (lecture: Lecture, indexInGroup: number) => {
    const availability = getLectureAvailability(lecture, nowMs);
    const isReleased = availability === 'released';
    const linkedQuiz = quizByLectureId.get(lecture.id);
    const quizSub = linkedQuiz ? submissionByQuizId.get(linkedQuiz.id) : undefined;
    const quizState = linkedQuiz ? getQuizWindowState(linkedQuiz, nowMs) : null;
    const isCompleted = completedLectureIds.has(lecture.id);
    const hasOfflineSaved = Boolean(
      (lecture.audioUrl && isMediaSavedOffline(lecture.audioUrl)) ||
        (lecture.videoUrl && isMediaSavedOffline(lecture.videoUrl)) ||
        lecture.materials.some((m) => isMediaSavedOffline(m.url))
    );

    return (
      <article
        key={lecture.id}
        className={`bg-white border rounded-xl p-6 flex flex-col justify-between gap-5 ${
          isCompleted ? 'border-[#0F5A45]/45' : 'border-[#E8DFC8]'
        }`}
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 tabular-nums">
            <span>
              {String(indexInGroup + 1).padStart(2, '0')} · {lecture.subject} ·{' '}
              {lecture.durationMinutes} دقيقة · {lecture.materials.length} مرفقات
            </span>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {hasOfflineSaved && (
                <span className="inline-flex items-center gap-1 text-[#0F5A45] font-medium">
                  <HardDriveDownload className="w-3.5 h-3.5" />
                  <span>متاحة بدون نت</span>
                </span>
              )}
              {isCompleted ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#0F5A45]/10 text-[#0F5A45] font-semibold">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#0F5A45]" />
                  <span>مكتملة</span>
                </span>
              ) : isReleased ? (
                <span className="inline-flex items-center gap-1 text-[#0F5A45] font-medium">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#C89020]" />
                  <span>متاحة الآن</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[#9E6B0D] font-medium">
                  <Lock className="w-3.5 h-3.5" />
                  <span>تُفتح قريباً</span>
                </span>
              )}
            </div>
          </div>

          <div className="flex items-start gap-2">
            {isCompleted && (
              <CheckCircle2
                className="w-5 h-5 text-[#0F5A45] shrink-0 mt-1"
                aria-label="تمت مشاهدة أو سماع المحاضرة كاملة"
              />
            )}
            <h3 className="text-xl font-bold text-[#082E23] leading-snug">{lecture.title}</h3>
          </div>

          <p className="text-xs text-slate-500">المحاضر: {lecture.lecturerName}</p>
        </div>

        <div className="pt-4 border-t border-[#EFE8D5] flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-slate-500 tabular-nums">
            {isReleased
              ? `نزلت في: ${formatArabicDateShort(lecture.releaseAt)}`
              : `موعد النزول: ${formatArabicDateShort(lecture.releaseAt)}`}
          </span>

          <div className="flex items-center gap-2">
            {isReleased ? (
              <button
                type="button"
                onClick={() => onSelectLectureId(lecture.id)}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] transition-colors cursor-pointer whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" />
                <span>مشاهدة المحاضرة والمرفقات</span>
              </button>
            ) : (
              <span className="text-xs text-[#9E6B0D] font-medium">محجوبة حتى موعد النزول</span>
            )}

            {isReleased && linkedQuiz && (
              <button
                type="button"
                onClick={() => onSelectQuizId(linkedQuiz.id)}
                className="px-3 py-2 border border-[#DDD2B5] text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] transition-colors cursor-pointer whitespace-nowrap"
              >
                {quizSub
                  ? `الاختبار (${quizSub.score}%)`
                  : quizState === 'open'
                  ? 'بدء الاختبار'
                  : 'حالة الاختبار'}
              </button>
            )}
          </div>
        </div>
      </article>
    );
  };

  // DEDICATED SUBJECT DETAIL PAGE
  if (activeSection === 'lectures' && selectedSubjectPage) {
    const subjectInfo = getSubjectDetailInfo(selectedSubjectPage);
    const visibleSubjectLectures = subjectFilteredLectures.slice(0, subjectVisibleCount);
    const hasMoreSubjectLectures = subjectFilteredLectures.length > subjectVisibleCount;

    return (
      <main className="max-w-7xl mx-auto px-4 sm:px-8 py-8 space-y-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-2 text-sm font-semibold text-[#0F5A45] hover:text-[#082E23] transition-colors cursor-pointer"
          >
            <ArrowRight className="w-4 h-4" />
            <span>العودة إلى صفحة المحاضرات</span>
          </button>

          <div className="flex flex-wrap items-center gap-1.5">
            {quickJumpSubjects.map((subj) => (
              <button
                key={subj}
                type="button"
                onClick={() => onSelectSubjectPage(subj)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                  selectedSubjectPage === subj
                    ? 'bg-[#0F5A45] border-[#0F5A45] text-white'
                    : 'bg-white border-[#DDD2B5] text-[#082E23] hover:bg-[#F5EFE0]'
                }`}
              >
                {subj}
              </button>
            ))}
          </div>
        </div>

        {/* Compact Subject Overview & Schedule Strip */}
        <section className="bg-white border border-[#E8DFC8] rounded-xl px-5 py-4 sm:px-6 sm:py-5 space-y-2.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h1 className="text-xl sm:text-2xl font-bold text-[#082E23]">
              مادة {subjectInfo.title}
            </h1>
            <span className="text-xs font-medium text-[#9E6B0D]">
              {student.cohortName} · {subjectInfo.subtitle}
            </span>
          </div>

          {(subjectInfo.lectureDay || subjectInfo.quizDay || subjectInfo.bookOrReference) && (
            <div className="pt-2 border-t border-[#EFE8D5] flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
              {subjectInfo.lectureDay && (
                <span>
                  <strong className="text-[#0F5A45]">المحاضرة:</strong> {subjectInfo.lectureDay}
                </span>
              )}
              {subjectInfo.quizDay && (
                <span>
                  <strong className="text-[#9E6B0D]">الاختبار:</strong> {subjectInfo.quizDay}
                </span>
              )}
              {subjectInfo.bookOrReference && (
                <span>
                  <strong className="text-[#082E23]">المرجع:</strong> {subjectInfo.bookOrReference}
                </span>
              )}
            </div>
          )}
        </section>

        {/* All Lectures in This Subject */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E8DFC8] pb-3">
            <div className="flex items-center gap-3">
              <h2 className="text-xl font-bold text-[#082E23]">
                جميع محاضرات مادة {subjectInfo.title}
              </h2>
              <span className="text-xs text-slate-500 tabular-nums">
                ({subjectFilteredLectures.length} محاضرات)
              </span>
            </div>

            {subjectAllLectures.length > 0 && (
              <div className="relative min-w-[240px] w-full sm:w-80">
                <Search className="w-4 h-4 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
                <input
                  type="text"
                  value={subjectSearch}
                  onChange={(e) => setSubjectSearch(e.target.value)}
                  placeholder={`ابحث في محاضرات ومرفقات ${subjectInfo.title}...`}
                  className="w-full pr-9 pl-8 py-2 border border-[#DDD2B5] rounded-lg text-xs text-[#082E23] bg-white focus:outline-none focus:border-[#0F5A45]"
                />
                {subjectSearch && (
                  <button
                    type="button"
                    onClick={() => setSubjectSearch('')}
                    aria-label="مسح البحث"
                    className="absolute left-2.5 top-2.5 text-slate-400 hover:text-[#082E23] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>

          {subjectFilteredLectures.length === 0 ? (
            <div className="bg-white border border-[#E8DFC8] rounded-xl p-10 text-center space-y-3">
              <BookOpen className="w-8 h-8 text-[#C89020] mx-auto" />
              <p className="text-slate-700 font-medium">
                {normalizedSubjectSearch
                  ? `لا توجد محاضرات أو مرفقات مطابقة لبحثك في مادة ${subjectInfo.title}.`
                  : `لم تُنشر محاضرات في مادة ${subjectInfo.title} لهذه الدفعة بعد.`}
              </p>
              {normalizedSubjectSearch && (
                <button
                  type="button"
                  onClick={() => setSubjectSearch('')}
                  className="px-4 py-2 border border-[#DDD2B5] bg-[#FBF9F4] text-xs font-medium text-[#082E23] rounded-lg hover:bg-[#F5EFE0] cursor-pointer"
                >
                  عرض جميع محاضرات المادة
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {visibleSubjectLectures.map((lec, idx) => renderLectureCard(lec, idx))}
              </div>
              {hasMoreSubjectLectures && (
                <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setSubjectVisibleCount((prev) => prev + 16)}
                    className="px-5 py-2.5 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] transition-colors cursor-pointer"
                  >
                    عرض المزيد ({Math.min(16, subjectFilteredLectures.length - subjectVisibleCount)} إضافية)
                  </button>
                  <button
                    type="button"
                    onClick={() => setSubjectVisibleCount(subjectFilteredLectures.length)}
                    className="px-4 py-2.5 border border-[#DDD2B5] bg-white text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] transition-colors cursor-pointer tabular-nums"
                  >
                    عرض الكل ({subjectFilteredLectures.length})
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Subject Linked Quizzes */}
        {subjectQuizzes.length > 0 && (
          <section className="space-y-4">
            <div className="flex items-center justify-between border-b border-[#E8DFC8] pb-3">
              <h2 className="text-xl font-bold text-[#082E23]">
                الاختبارات الخاصة بمادة {subjectInfo.title}
              </h2>
              <span className="text-xs text-slate-500 tabular-nums">
                {subjectQuizzes.length} اختبارات
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {subjectQuizzes.map((quiz) => {
                const state = getQuizWindowState(quiz, nowMs);
                const sub = submissionByQuizId.get(quiz.id);
                return (
                  <article
                    key={quiz.id}
                    className="bg-white border border-[#E8DFC8] rounded-xl p-5 flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-500 tabular-nums">
                          {quiz.questions.length} أسئلة · {quiz.durationMinutes} دقيقة
                        </span>
                        <span
                          className={`font-semibold ${
                            sub || state === 'open'
                              ? 'text-[#0F5A45]'
                              : state === 'upcoming'
                              ? 'text-[#9E6B0D]'
                              : 'text-red-700'
                          }`}
                        >
                          {sub
                            ? `تم التسليم (${sub.score}%)`
                            : state === 'open'
                            ? 'متاح الآن'
                            : state === 'upcoming'
                            ? 'لم يفتح بعد'
                            : 'مغلق'}
                        </span>
                      </div>
                      <h3 className="text-base font-bold text-[#082E23]">{quiz.title}</h3>
                      <p className="text-xs text-slate-500">{quiz.lectureTitle}</p>
                    </div>
                    <div className="pt-3 border-t border-[#EFE8D5] flex justify-end">
                      {sub ? (
                        <button
                          type="button"
                          onClick={() => onSelectQuizId(quiz.id)}
                          className="px-4 py-2 border border-[#DDD2B5] text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] cursor-pointer"
                        >
                          مراجعة الإجابات ({sub.score}%)
                        </button>
                      ) : state === 'open' && !supervisorCohortMode ? (
                        <button
                          type="button"
                          onClick={() => onSelectQuizId(quiz.id)}
                          className="px-4 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] cursor-pointer"
                        >
                          دخول الاختبار
                        </button>
                      ) : (
                        <span className="text-xs text-slate-500">
                          يفتح: {formatArabicDateShort(quiz.openAt)}
                        </span>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        )}
      </main>
    );
  }

  const visibleQuizzes = quizzes.slice(0, quizzesVisibleCount);
  const hasMoreQuizzes = quizzes.length > quizzesVisibleCount;

  return (
    <main
      onTouchStart={handleMainTouchStart}
      onTouchEnd={handleMainTouchEnd}
      className="max-w-7xl mx-auto px-4 sm:px-8 py-6 sm:py-8 space-y-6 sm:space-y-8"
    >
      {/* Supervisor-Student Mode Bar when supervisor hasn't enrolled in a cohort yet */}
      {supervisorCohortMode && (
        <section className="bg-[#FFFDF8] border border-[#C89020]/50 rounded-xl p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="text-xs font-semibold text-[#9E6B0D]">وضع المشرف الدارس</p>
            <p className="text-sm text-[#082E23]">
              تستعرض الآن محتوى الدفعة كما يظهر للطلبة. يمكنك تصفح أي دفعة أو تسجيل حسابك كطالب منتظم في الدفعة لتسليم الاختبارات وحفظ درجاتك.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {supervisorCohortMode.cohorts.length > 0 && (
              <select
                aria-label="اختيار الدفعة للمعاينة أو الدراسة"
                value={supervisorCohortMode.selectedCohortId}
                onChange={(e) => {
                  supervisorCohortMode.onSelectCohort(e.target.value);
                }}
                className="px-3 py-2 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
              >
                {supervisorCohortMode.cohorts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}
            {supervisorCohortMode.selectedCohortId && (
              <button
                type="button"
                disabled={joiningCohort}
                onClick={async () => {
                  setJoiningCohort(true);
                  try {
                    await supervisorCohortMode.onJoinCohortAsStudent(
                      supervisorCohortMode.selectedCohortId
                    );
                  } finally {
                    setJoiningCohort(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer whitespace-nowrap"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>{joiningCohort ? 'جارٍ التسجيل...' : 'اعتماد هذه الدفعة لدراستي'}</span>
              </button>
            )}
          </div>
        </section>
      )}

      {/* Compact Student Greeting & Side Grade Average */}
      <section className="bg-white border border-[#E8DFC8] rounded-xl px-5 py-4 sm:px-6 sm:py-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <p className="text-xs font-medium text-[#9E6B0D] truncate">
            {student.cohortName} · {student.email}
          </p>
          <h1 className="text-xl sm:text-2xl font-bold text-[#082E23] truncate">
            أهلاً بك يا {twoPartStudentName}
          </h1>
        </div>

        <div className="flex items-center gap-3 sm:gap-4 shrink-0">
          {onRefreshData && (
            <button
              type="button"
              onClick={onRefreshData}
              disabled={refreshingData}
              title="تحديث المحاضرات والاختبارات"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E8DFC8] bg-[#FFFDF8] hover:bg-[#F5EFE0] text-xs font-medium text-[#0F5A45] transition-colors disabled:opacity-60 cursor-pointer whitespace-nowrap"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${refreshingData ? 'animate-spin' : ''}`}
              />
              <span>{refreshingData ? 'جارٍ التحديث...' : 'تحديث البيانات'}</span>
            </button>
          )}

          <div className="border-r border-[#E8DFC8] pr-4 sm:pr-6 text-center shrink-0">
            <p className="text-[11px] text-slate-500 whitespace-nowrap">متوسط الدرجات</p>
            <p className="text-xl sm:text-2xl font-bold text-[#0F5A45] tabular-nums mt-0.5">
              {submissions.length > 0 ? `${avgScore}%` : '—'}
            </p>
          </div>
        </div>
      </section>

      {/* SECTION 1: LECTURES */}
      {activeSection === 'lectures' && (
        <section className="space-y-6">
          {/* Subjects Directory — Click any subject to open its dedicated detail page */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <h2 className="text-lg font-bold text-[#082E23]">
                  المواد الدراسية
                </h2>
                <p className="text-xs text-slate-500">
                  اختر أي مادة للانتقال إلى صفحتها الخاصة وعرض تفاصيلها وكافة محاضراتها
                </p>
              </div>

              <button
                type="button"
                onClick={openWeeklyScheduleModal}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#DDD2B5] bg-white hover:bg-[#F5EFE0] text-xs font-semibold text-[#0F5A45] transition-colors cursor-pointer shrink-0"
              >
                <Clock className="w-3.5 h-3.5 text-[#C89020]" />
                <span>جدول المحاضرات</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
              {quickJumpSubjects.map((subj) => {
                const counts = subjectCountsMap.get(subj) || { released: 0, thisWeek: 0 };
                const info = getSubjectDetailInfo(subj);
                return (
                  <button
                    key={subj}
                    type="button"
                    onClick={() => onSelectSubjectPage(subj)}
                    className="group text-right rounded-xl border border-[#E8DFC8] bg-white hover:border-[#0F5A45] hover:bg-[#FFFDF8] p-4 transition-colors cursor-pointer flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-base font-bold text-[#082E23] group-hover:text-[#0F5A45]">
                          {subj}
                        </span>
                        <BookOpen className="w-4 h-4 text-[#C89020] shrink-0" />
                      </div>
                      <p className="text-[11px] text-slate-500 line-clamp-1">{info.subtitle}</p>
                    </div>

                    <div className="pt-2.5 border-t border-[#EFE8D5] flex items-center justify-between gap-2 text-xs">
                      <span className="text-slate-600 tabular-nums">
                        هذا الأسبوع: <strong className="text-[#0F5A45]">{counts.thisWeek}</strong> · الكل:{' '}
                        {counts.released}
                      </span>
                      <span className="inline-flex items-center gap-1 text-[#0F5A45] font-semibold shrink-0">
                        <span>عرض المادة</span>
                        <ArrowLeft className="w-3.5 h-3.5" />
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Search Bar Across Subjects, Lectures, Lecturers & Materials */}
          <div className="bg-white border border-[#E8DFC8] rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base sm:text-lg font-bold text-[#082E23]">
              {normalizedSearch ? 'نتائج البحث' : 'المحاضرات خلال الأسبوع الحالي'}
            </h2>

            <div className="relative min-w-[240px] w-full sm:w-80">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
              <input
                type="text"
                value={lectureSearch}
                onChange={(e) => setLectureSearch(e.target.value)}
                placeholder="ابحث في المواد أو المحاضرات أو المرفقات..."
                className="w-full pr-9 pl-8 py-2 border border-[#DDD2B5] rounded-lg text-xs text-[#082E23] bg-[#FFFDF8] focus:outline-none focus:border-[#0F5A45]"
              />
              {lectureSearch && (
                <button
                  type="button"
                  onClick={() => setLectureSearch('')}
                  aria-label="مسح البحث"
                  className="absolute left-2.5 top-2.5 text-slate-400 hover:text-[#082E23] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {filteredLectures.length === 0 ? (
            <div className="bg-white border border-[#E8DFC8] rounded-xl p-10 text-center space-y-2">
              <BookOpen className="w-8 h-8 text-[#C89020] mx-auto" />
              <p className="text-slate-700 font-medium">
                {normalizedSearch
                  ? 'لا توجد محاضرات مطابقة لبحثك حالياً.'
                  : 'لم تنزل محاضرات جديدة خلال هذا الأسبوع بعد.'}
              </p>
              {!normalizedSearch && (
                <p className="text-xs text-slate-500">
                  اضغط على أي مادة بالأعلى للانتقال إلى صفحتها واستعراض جميع المحاضرات السابقة المتاحة.
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-8">
              {subjectGroupsToShow.map((group) => (
                <div key={group.subject} className="space-y-4">
                  <div className="flex items-center justify-between border-b border-[#E8DFC8] pb-2.5">
                    <button
                      type="button"
                      onClick={() => onSelectSubjectPage(group.subject)}
                      className="text-xl font-bold text-[#082E23] hover:text-[#0F5A45] inline-flex items-center gap-2 cursor-pointer"
                    >
                      <span>مادة {group.subject}</span>
                      <ArrowLeft className="w-4 h-4 text-[#C89020]" />
                    </button>
                    <span className="text-xs text-slate-500 tabular-nums">
                      {group.items.length} محاضرات {normalizedSearch ? '' : 'هذا الأسبوع'}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    {group.items.map((lecture, idx) => renderLectureCard(lecture, idx))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* SECTION 2: QUIZZES */}
      {activeSection === 'quizzes' && (
        <section className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <h2 className="text-2xl font-bold text-[#082E23]">الاختبارات الدورية والمواعيد</h2>
              <p className="text-xs text-slate-500">
                يُفتح كل اختبار في يومه المحدد ويُغلق تلقائياً عند انتهاء المهلة
              </p>
            </div>
            <button
              type="button"
              onClick={openWeeklyScheduleModal}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#DDD2B5] bg-white hover:bg-[#F5EFE0] text-xs font-semibold text-[#0F5A45] transition-colors cursor-pointer shrink-0"
            >
              <Clock className="w-3.5 h-3.5 text-[#C89020]" />
              <span>جدول الاختبارات</span>
            </button>
          </div>

          {quizzes.length === 0 ? (
            <div className="bg-white border border-[#E8DFC8] rounded-xl p-10 text-center space-y-2">
              <ClipboardCheck className="w-8 h-8 text-[#C89020] mx-auto" />
              <p className="text-slate-700 font-medium">لا توجد اختبارات مجدولة لدفعتك حالياً.</p>
            </div>
          ) : (
            <div className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {visibleQuizzes.map((quiz) => {
                  const state = getQuizWindowState(quiz, nowMs);
                  const sub = submissionByQuizId.get(quiz.id);
                  const openMs = quiz.openTimestamp
                    ? quiz.openTimestamp.toMillis()
                    : Date.parse(quiz.openAt);
                  const closeMs = quiz.closeTimestamp
                    ? quiz.closeTimestamp.toMillis()
                    : Date.parse(quiz.closeAt);

                  return (
                    <article
                      key={quiz.id}
                      className="bg-white border border-[#E8DFC8] rounded-xl p-6 flex flex-col justify-between gap-5"
                    >
                      <div className="space-y-3">
                        <div className="flex items-center justify-between gap-3 text-xs tabular-nums">
                          <span className="text-slate-500">
                            {quiz.questions.length} أسئلة · {quiz.durationMinutes} دقيقة
                          </span>
                          {sub ? (
                            <span className="inline-flex items-center gap-1 text-[#0F5A45] font-semibold">
                              <CheckCircle2 className="w-3.5 h-3.5 text-[#C89020]" />
                              <span>تم التسليم ({sub.score}%)</span>
                            </span>
                          ) : state === 'open' ? (
                            <span className="inline-flex items-center gap-1 text-[#0F5A45] font-semibold">
                              <CalendarClock className="w-3.5 h-3.5 text-[#C89020]" />
                              <span>متاح الآن</span>
                            </span>
                          ) : state === 'upcoming' ? (
                            <span className="inline-flex items-center gap-1 text-[#9E6B0D] font-medium">
                              <Lock className="w-3.5 h-3.5" />
                              <span>لم يفتح بعد</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-red-700 font-medium">
                              <Lock className="w-3.5 h-3.5" />
                              <span>مغلق</span>
                            </span>
                          )}
                        </div>

                        <h3 className="text-xl font-bold text-[#082E23]">{quiz.title}</h3>
                        <p className="text-xs text-slate-500">{quiz.lectureTitle}</p>

                        <div className="text-xs text-slate-600 space-y-1 tabular-nums pt-1">
                          <p>يفتح: {formatArabicDateShort(quiz.openAt)}</p>
                          <p>يغلق: {formatArabicDateShort(quiz.closeAt)}</p>
                          {!sub && state === 'open' && (
                            <p className="text-[#0F5A45] font-medium">
                              متبقي على الإغلاق: {formatRemainingTime(closeMs, nowMs)}
                            </p>
                          )}
                          {!sub && state === 'upcoming' && (
                            <p className="text-[#9E6B0D] font-medium">
                              يفتح بعد: {formatRemainingTime(openMs, nowMs)}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="pt-4 border-t border-[#EFE8D5] flex items-center justify-end">
                        {sub ? (
                          <button
                            type="button"
                            onClick={() => onSelectQuizId(quiz.id)}
                            className="px-4 py-2 border border-[#DDD2B5] text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] transition-colors cursor-pointer"
                          >
                            عرض الدرجة ومراجعة الإجابات
                          </button>
                        ) : supervisorCohortMode ? (
                          <span className="text-xs text-slate-500">
                            اعتمد الدفعة لدراستك بالأعلى لإرسال الإجابات
                          </span>
                        ) : state === 'open' ? (
                          <button
                            type="button"
                            onClick={() => onSelectQuizId(quiz.id)}
                            className="px-5 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] transition-colors cursor-pointer"
                          >
                            دخول الاختبار
                          </button>
                        ) : (
                          <span className="text-xs text-slate-500">
                            {state === 'upcoming' ? 'انتظر موعد الفتح' : 'انتهت فترة التقديم'}
                          </span>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>

              {hasMoreQuizzes && (
                <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setQuizzesVisibleCount((prev) => prev + 24)}
                    className="px-5 py-2.5 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] transition-colors cursor-pointer"
                  >
                    عرض المزيد ({Math.min(24, quizzes.length - quizzesVisibleCount)} إضافية)
                  </button>
                  <button
                    type="button"
                    onClick={() => setQuizzesVisibleCount(quizzes.length)}
                    className="px-4 py-2.5 border border-[#DDD2B5] bg-white text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] transition-colors cursor-pointer tabular-nums"
                  >
                    عرض الكل ({quizzes.length})
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* SECTION 3: STUDENT GRADES */}
      {activeSection === 'grades' && (
        <section className="space-y-6">
          <h2 className="text-2xl font-bold text-[#082E23]">سجل الدرجات والاختبارات المنجزة</h2>

          {submissions.length === 0 ? (
            <div className="bg-white border border-[#E8DFC8] rounded-xl p-10 text-center space-y-3">
              <CheckCircle2 className="w-8 h-8 text-[#C89020] mx-auto" />
              <p className="text-slate-700 font-medium">لم تقم بتسليم أي اختبار بعد.</p>
              <button
                type="button"
                onClick={() => onNavigate('quizzes')}
                className="px-4 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] cursor-pointer"
              >
                استعراض الاختبارات المتاحة
              </button>
            </div>
          ) : (
            <div className="bg-white border border-[#E8DFC8] rounded-xl overflow-x-auto">
              <table className="w-full text-right text-sm">
                <thead className="bg-[#FBF9F4] border-b border-[#E8DFC8] text-xs text-slate-600">
                  <tr>
                    <th className="py-3.5 px-5 font-semibold">الاختبار</th>
                    <th className="py-3.5 px-5 font-semibold">الإجابات الصحيحة</th>
                    <th className="py-3.5 px-5 font-semibold">النسبة</th>
                    <th className="py-3.5 px-5 font-semibold">التقييم</th>
                    <th className="py-3.5 px-5 font-semibold">المراجعة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFE8D5]">
                  {submissions.map((sub) => {
                    const quiz = quizzes.find((q) => q.id === sub.quizId);
                    const passed = quiz ? sub.score >= quiz.passingScore : sub.score >= 60;
                    return (
                      <tr key={sub.id} className="hover:bg-[#FBF9F4]/70">
                        <td className="py-4 px-5 font-medium text-[#082E23]">
                          {quiz?.title || sub.quizId}
                        </td>
                        <td className="py-4 px-5 tabular-nums text-slate-700">
                          {sub.correctCount} / {sub.totalQuestions}
                        </td>
                        <td className="py-4 px-5 tabular-nums font-bold text-[#082E23]">
                          {sub.score}%
                        </td>
                        <td className="py-4 px-5">
                          <span
                            className={`text-xs font-medium ${
                              passed ? 'text-[#0F5A45]' : 'text-[#9E6B0D]'
                            }`}
                          >
                            {passed ? 'ناجح' : 'يحتاج مراجعة'}
                          </span>
                        </td>
                        <td className="py-4 px-5">
                          {quiz && (
                            <button
                              type="button"
                              onClick={() => onSelectQuizId(quiz.id)}
                              className="text-xs font-medium text-[#0F5A45] hover:underline cursor-pointer"
                            >
                              مراجعة الأسئلة
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Weekly Schedule Modal (section-specific: lectures only or quizzes only) */}
      {showWeeklySchedule && (
        <div
          className="fixed inset-0 z-50 bg-[#082E23]/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={
            activeSection === 'quizzes'
              ? 'جدول اختبارات المستوى التمهيدي'
              : 'جدول محاضرات المستوى التمهيدي'
          }
          onClick={closeWeeklyScheduleModal}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white border border-[#E8DFC8] rounded-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-5 sm:p-6 space-y-5"
          >
            <div className="flex items-center justify-between gap-3 border-b border-[#E8DFC8] pb-3.5">
              <div className="flex items-center gap-2.5">
                <Clock className="w-5 h-5 text-[#C89020] shrink-0" />
                <div>
                  <h2 className="text-lg font-bold text-[#082E23]">
                    {activeSection === 'quizzes'
                      ? 'جدول اختبارات المستوى التمهيدي'
                      : 'جدول محاضرات المستوى التمهيدي'}
                  </h2>
                  <p className="text-xs text-slate-500">{ACADEMY_INFO.broadcastTime}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeWeeklyScheduleModal}
                aria-label="إغلاق الجدول"
                className="p-2 border border-[#E8DFC8] rounded-lg text-slate-500 hover:text-[#082E23] hover:bg-[#F5EFE0] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {activeSection === 'quizzes' ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-bold text-[#0F5A45]">{ACADEMY_INFO.openingPhrase}</p>
                  <span className="text-xs font-medium text-[#9E6B0D]">
                    {ACADEMY_INFO.quizzesBroadcastNote}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {INTRO_QUIZZES_SCHEDULE.map((item) => (
                    <div
                      key={item.day}
                      className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-2"
                    >
                      <span className="text-xs font-bold text-[#082E23]">{item.day}</span>
                      <span className="text-xs font-semibold text-[#9E6B0D]">{item.subject}</span>
                    </div>
                  ))}
                </div>

                <div className="bg-[#FFFDF8] border border-[#C89020]/50 rounded-lg p-3.5 space-y-1.5">
                  <div className="flex items-center gap-2 text-xs font-bold text-[#9E6B0D]">
                    <Bell className="w-4 h-4 shrink-0" />
                    <span>{ACADEMY_INFO.combinedExamTitle}:</span>
                  </div>
                  <p className="text-xs text-[#082E23] leading-relaxed">
                    {ACADEMY_INFO.combinedExamNote}
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-bold text-[#0F5A45]">{ACADEMY_INFO.openingPhrase}</p>
                  <span className="text-xs font-medium text-[#9E6B0D]">
                    {ACADEMY_INFO.lecturesBroadcastNote}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {INTRO_LECTURES_SCHEDULE.map((item) => (
                    <div
                      key={item.day}
                      className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg px-4 py-2.5 flex items-center justify-between gap-2"
                    >
                      <span className="text-xs font-bold text-[#082E23]">{item.day}</span>
                      <span className="text-xs font-semibold text-[#0F5A45]">{item.subject}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="pt-3 border-t border-[#EFE8D5] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-600 leading-relaxed">
              <p>
                {ACADEMY_INFO.stabilityNote}{' '}
                <span className="font-semibold text-[#082E23]">
                  {ACADEMY_INFO.closingBlessing}
                </span>
              </p>
              <div className="flex flex-wrap items-center gap-2 text-[#0F5A45] font-medium shrink-0">
                {ACADEMY_INFO.hashtags.map((tag) => (
                  <span key={tag}>{tag}</span>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
