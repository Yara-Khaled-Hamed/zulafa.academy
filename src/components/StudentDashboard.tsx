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
  ExternalLink,
  HardDriveDownload,
  Lock,
  Play,
  Search,
  UserPlus,
  X,
} from 'lucide-react';
import {
  diagnoseAndTestDevicePush,
  enableStudentPushNotifications,
  getMyDevicePushStatus,
  getPushSupportInfo,
  readLocalPushSyncState,
  syncPushSubscriptionIfGranted,
} from '../lib/pushNotifications';
import { ACADEMY_INFO, getSubjectDetailInfo } from '../lib/academyInfo';
import { resolveLectureLevel } from '../lib/academyService';
import { lazyWithRetry } from '../lib/lazyWithRetry';
import {
  getLastStudiedLecture,
  getUserMediaPosition,
  isMediaSavedOffline,
  setLastStudiedLecture,
  subscribeLastLectureChanges,
  subscribeMediaPositionChanges,
  subscribeOfflineMediaChanges,
  toAudioMediaKey,
  toExternalQuizCompletionKey,
  toVideoMediaKey,
} from '../lib/offlineMedia';
import {
  buildCohortWeeklySchedule,
  formatArabicDateShort,
  formatRemainingTime,
  formatTwoPartName,
  getLectureAvailability,
  getMaterialTypeLabel,
  getQuizWindowState,
  isExternalQuiz,
  isLectureReleasedThisWeek,
  isSafeHttpUrl,
} from '../lib/scheduleUtils';
import { LoadingPortalScreen } from './LoadingPortalScreen';
import type { ActiveSection } from './Navbar';
import {
  SUBJECT_OPTIONS,
  type Cohort,
  type CohortLevelSchedulesMap,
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
  cohort?: Cohort | null;
  levelSchedules?: CohortLevelSchedulesMap;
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
  supervisorCohortMode?: {
    cohorts: Cohort[];
    selectedCohortId: string;
    onSelectCohort: (cohortId: string) => void;
    onJoinCohortAsStudent: (cohortId: string) => Promise<void>;
  };
}

function formatResumeSeconds(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function readSavedLecturePlaybackSeconds(uid: string, lectureId: string): number {
  try {
    const candidates = [
      getUserMediaPosition(uid, toVideoMediaKey(lectureId), `zulfi_video_pos_${lectureId}`),
      getUserMediaPosition(
        uid,
        toAudioMediaKey(`lec_audio_${lectureId}`),
        `zulfi_audio_pos_lec_audio_${lectureId}`
      ),
      getUserMediaPosition(
        uid,
        toAudioMediaKey(`lec_vid_audio_${lectureId}`),
        `zulfi_audio_pos_lec_vid_audio_${lectureId}`
      ),
    ];
    const best = Math.max(0, ...candidates);
    return best > 5 ? best : 0;
  } catch {
    return 0;
  }
}

export function StudentDashboard({
  student,
  cohort,
  levelSchedules,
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
  supervisorCohortMode,
}: StudentDashboardProps) {
  const [subjectSearch, setSubjectSearch] = useState('');
  const [subjectVisibleCount, setSubjectVisibleCount] = useState(16);
  const [quizzesVisibleCount, setQuizzesVisibleCount] = useState(24);
  const [quizSubjectFilter, setQuizSubjectFilter] = useState<string>('all');
  const [joiningCohort, setJoiningCohort] = useState(false);
  const [showWeeklySchedule, setShowWeeklySchedule] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [offlineTick, setOfflineTick] = useState(0);
  const [pushSupport, setPushSupport] = useState(() => getPushSupportInfo());
  const [pushEnabledLocally, setPushEnabledLocally] = useState(() => {
    const localSync = readLocalPushSyncState(student.uid);
    return Boolean(
      localSync?.enabled &&
        localSync?.webPushActive &&
        getPushSupportInfo().permission === 'granted'
    );
  });
  const [pushDismissed, setPushDismissed] = useState(() => {
    try {
      const raw = localStorage.getItem(`zulfi_push_prompt_dismissed_${student.uid}`);
      if (!raw) return false;
      const ts = Number(raw);
      return Number.isFinite(ts) && ts > 1 && Date.now() - ts < 3 * 24 * 60 * 60 * 1000;
    } catch {
      return false;
    }
  });
  const [pushBusy, setPushBusy] = useState(false);
  const [pushDiagBusy, setPushDiagBusy] = useState(false);
  const [pushNoticeMsg, setPushNoticeMsg] = useState('');
  const [hasAccountPush, setHasAccountPush] = useState(false);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (supervisorCohortMode || !student.uid || !student.cohortId) return;
    const initialSupport = getPushSupportInfo();
    if (!initialSupport.isStandalone) {
      setPushSupport(initialSupport);
      return;
    }
    let active = true;
    const checkStatus = async () => {
      const localSync = readLocalPushSyncState(student.uid);
      if (
        initialSupport.permission === 'granted' &&
        !localSync?.explicitlyDisabled
      ) {
        await syncPushSubscriptionIfGranted({
          uid: student.uid,
          cohortId: student.cohortId,
        }).catch(() => {});
      }
      const status = await getMyDevicePushStatus(student.uid);
      if (!active) return;
      setPushSupport({
        supported: status.supported,
        pushManagerSupported: status.pushManagerSupported,
        isStandalone: status.isStandalone,
        needsIosInstall: status.needsIosInstall,
        inAppBrowser: status.inAppBrowser,
        permission: status.permission,
        vapidConfigured: status.vapidConfigured,
      });
      setPushEnabledLocally(status.readyForBackgroundPush);
      setHasAccountPush(status.hasAnyActiveSubscription);
      if (!status.readyForBackgroundPush && !status.hasAnyActiveSubscription) {
        setPushDismissed(false);
      }
    };
    void checkStatus();
    return () => {
      active = false;
    };
  }, [supervisorCohortMode, student.uid, student.cohortId]);

  useEffect(() => {
    setSubjectVisibleCount(16);
    setSubjectSearch('');
  }, [selectedSubjectPage, activeSection]);

  useEffect(() => {
    setQuizzesVisibleCount(24);
  }, [activeSection, quizSubjectFilter]);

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
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const preload = () => {
      void loadLectureViewer();
      void loadQuizRunner();
    };
    if (typeof win.requestIdleCallback === 'function') {
      const idleId = win.requestIdleCallback(preload, { timeout: 1200 });
      return () => win.cancelIdleCallback?.(idleId);
    }
    const timer = window.setTimeout(preload, 700);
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

  const activeLevelName = cohort?.termLabel || '';

  const allLectureById = useMemo(() => {
    const map = new Map<string, Lecture>();
    lectures.forEach((l) => map.set(l.id, l));
    return map;
  }, [lectures]);

  const levelLectures = useMemo(() => {
    if (!cohort || !activeLevelName) return lectures;
    return lectures.filter((l) => resolveLectureLevel(l, cohort) === activeLevelName);
  }, [lectures, cohort, activeLevelName]);

  const levelLectureIds = useMemo(
    () => new Set(levelLectures.map((l) => l.id)),
    [levelLectures]
  );

  const levelQuizzes = useMemo(() => {
    if (!cohort || !activeLevelName) return quizzes;
    return quizzes.filter((q) => {
      const linked = allLectureById.get(q.lectureId);
      if (!linked) return true;
      return levelLectureIds.has(linked.id);
    });
  }, [quizzes, cohort, activeLevelName, allLectureById, levelLectureIds]);

  const quizById = useMemo(() => {
    const map = new Map<string, Quiz>();
    quizzes.forEach((q) => map.set(q.id, q));
    return map;
  }, [quizzes]);

  const activeSubmissions = useMemo(
    () => submissions.filter((s) => quizById.has(s.quizId)),
    [submissions, quizById]
  );

  const submissionByQuizId = useMemo(() => {
    const map = new Map<string, QuizSubmission>();
    activeSubmissions.forEach((s) => map.set(s.quizId, s));
    return map;
  }, [activeSubmissions]);

  const quizByLectureId = useMemo(() => {
    const map = new Map<string, Quiz>();
    levelQuizzes.forEach((q) => map.set(q.lectureId, q));
    return map;
  }, [levelQuizzes]);

  const isExternalQuizDone = useCallback(
    (quizId: string) => completedLectureIds.has(toExternalQuizCompletionKey(quizId)),
    [completedLectureIds]
  );

  const handleToggleExternalQuizCompleted = useCallback(
    (quizId: string, completed: boolean) => {
      onToggleLectureCompleted(toExternalQuizCompletionKey(quizId), completed);
    },
    [onToggleLectureCompleted]
  );

  const pendingQuizzes = useMemo(
    () =>
      levelQuizzes.filter((q) => {
        if (submissionByQuizId.has(q.id)) return false;
        if (isExternalQuiz(q) && isExternalQuizDone(q.id)) return false;
        return true;
      }),
    [levelQuizzes, submissionByQuizId, isExternalQuizDone]
  );

  const quizSubjectCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const q of pendingQuizzes) {
      const subj = allLectureById.get(q.lectureId)?.subject?.trim();
      if (!subj) continue;
      counts.set(subj, (counts.get(subj) || 0) + 1);
    }
    const ordered: Array<{ subject: string; count: number }> = [];
    for (const subj of SUBJECT_OPTIONS) {
      const count = counts.get(subj);
      if (count) {
        ordered.push({ subject: subj, count });
        counts.delete(subj);
      }
    }
    counts.forEach((count, subject) => {
      ordered.push({ subject, count });
    });
    return ordered;
  }, [pendingQuizzes, allLectureById]);

  const filteredPendingQuizzes = useMemo(() => {
    if (quizSubjectFilter === 'all') return pendingQuizzes;
    return pendingQuizzes.filter((q) => {
      const subj = allLectureById.get(q.lectureId)?.subject?.trim() || '';
      return subj === quizSubjectFilter;
    });
  }, [pendingQuizzes, quizSubjectFilter, allLectureById]);

  const releasedLectures = useMemo(
    () => levelLectures.filter((l) => getLectureAvailability(l, nowMs) === 'released'),
    [levelLectures, nowMs]
  );

  const thisWeekLectures = useMemo(
    () => levelLectures.filter((l) => isLectureReleasedThisWeek(l, nowMs)),
    [levelLectures, nowMs]
  );

  const activeCustomLevelSchedule = useMemo(
    () => (activeLevelName && levelSchedules ? levelSchedules[activeLevelName] || null : null),
    [activeLevelName, levelSchedules]
  );

  const weeklySchedule = useMemo(
    () => buildCohortWeeklySchedule(levelLectures, levelQuizzes, activeCustomLevelSchedule),
    [levelLectures, levelQuizzes, activeCustomLevelSchedule]
  );

  const quickJumpSubjects = useMemo(() => {
    const present = new Set<string>();
    for (const lec of levelLectures) {
      if (lec.subject) present.add(lec.subject);
    }
    const ordered: string[] = [];
    for (const subj of SUBJECT_OPTIONS) {
      if (present.has(subj)) {
        ordered.push(subj);
        present.delete(subj);
      }
    }
    present.forEach((subj) => ordered.push(subj));
    return ordered;
  }, [levelLectures]);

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
        ? releasedLectures
            .filter((l) => l.subject === selectedSubjectPage)
            .sort((a, b) => a.orderIndex - b.orderIndex || a.releaseAt.localeCompare(b.releaseAt))
        : [],
    [releasedLectures, selectedSubjectPage]
  );

  const subjectQuizzes = useMemo(() => {
    if (!selectedSubjectPage) return [];
    const subjectLectureIds = new Set(subjectAllLectures.map((l) => l.id));
    return levelQuizzes.filter((q) => subjectLectureIds.has(q.lectureId));
  }, [selectedSubjectPage, subjectAllLectures, levelQuizzes]);

  const avgScore = useMemo(
    () =>
      activeSubmissions.length > 0
        ? Math.round(
            activeSubmissions.reduce((sum, s) => sum + s.score, 0) / activeSubmissions.length
          )
        : 0,
    [activeSubmissions]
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

  const subjectGroupsToShow = useMemo(() => {
    const groupsMap = new Map<string, Lecture[]>();
    for (const lec of thisWeekLectures) {
      const arr = groupsMap.get(lec.subject) || [];
      arr.push(lec);
      groupsMap.set(lec.subject, arr);
    }
    const groups: Array<{ subject: string; items: Lecture[] }> = [];
    for (const subj of SUBJECT_OPTIONS) {
      const items = groupsMap.get(subj);
      if (items && items.length > 0) {
        groups.push({
          subject: subj,
          items: items.sort(
            (a, b) => a.orderIndex - b.orderIndex || a.releaseAt.localeCompare(b.releaseAt)
          ),
        });
        groupsMap.delete(subj);
      }
    }
    groupsMap.forEach((items, subj) => {
      if (items.length > 0) {
        groups.push({
          subject: subj,
          items: items.sort(
            (a, b) => a.orderIndex - b.orderIndex || a.releaseAt.localeCompare(b.releaseAt)
          ),
        });
      }
    });
    return groups;
  }, [thisWeekLectures]);

  const selectedLecture = useMemo(
    () =>
      selectedLectureId
        ? releasedLectures.find((l) => l.id === selectedLectureId) || null
        : null,
    [releasedLectures, selectedLectureId]
  );

  useEffect(() => {
    if (!student.uid) return;
    const unsubMedia = subscribeMediaPositionChanges(() => {
      setOfflineTick((t) => t + 1);
    });
    const unsubLast = subscribeLastLectureChanges(() => {
      setOfflineTick((t) => t + 1);
    });
    return () => {
      unsubMedia();
      unsubLast();
    };
  }, [student.uid]);

  useEffect(() => {
    if (!selectedLecture || !student.uid) return;
    setLastStudiedLecture(student.uid, student.cohortId, selectedLecture.id);
  }, [selectedLecture, student.uid, student.cohortId]);

  const continueLectureInfo = useMemo(() => {
    void offlineTick;
    if (selectedLectureId || releasedLectures.length === 0) return null;

    let targetLecture: Lecture | null = null;
    const savedLast = getLastStudiedLecture(student.uid, student.cohortId);
    if (savedLast?.lectureId && !completedLectureIds.has(savedLast.lectureId)) {
      targetLecture = releasedLectures.find((l) => l.id === savedLast.lectureId) || null;
    }

    if (!targetLecture) {
      targetLecture =
        releasedLectures.find(
          (l) =>
            !completedLectureIds.has(l.id) &&
            readSavedLecturePlaybackSeconds(student.uid, l.id) > 0
        ) || null;
    }

    if (!targetLecture || completedLectureIds.has(targetLecture.id)) return null;
    return {
      lecture: targetLecture,
      resumeSeconds: readSavedLecturePlaybackSeconds(student.uid, targetLecture.id),
    };
  }, [
    releasedLectures,
    student.uid,
    student.cohortId,
    completedLectureIds,
    offlineTick,
    selectedLectureId,
  ]);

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
            isExternalCompleted={isExternalQuizDone(selectedQuiz.id)}
            onToggleExternalCompleted={handleToggleExternalQuizCompleted}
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
    const sameSubjectLectures = releasedLectures
      .filter((l) => l.subject === selectedLecture.subject)
      .sort((a, b) => a.orderIndex - b.orderIndex || a.releaseAt.localeCompare(b.releaseAt));
    return (
      <main className="max-w-7xl mx-auto px-4 sm:px-8 py-8">
        <Suspense fallback={<LoadingPortalScreen variant="lecture" />}>
          <LectureViewer
            uid={student.uid}
            lecture={selectedLecture}
            subjectLectures={sameSubjectLectures}
            linkedQuiz={linkedQuiz}
            submission={linkedQuiz ? submissionByQuizId.get(linkedQuiz.id) : undefined}
            nowMs={nowMs}
            isCompleted={completedLectureIds.has(selectedLecture.id)}
            completedLectureIds={completedLectureIds}
            onToggleCompleted={onToggleLectureCompleted}
            isExternalQuizCompleted={linkedQuiz ? isExternalQuizDone(linkedQuiz.id) : false}
            onToggleExternalQuizCompleted={
              supervisorCohortMode ? undefined : handleToggleExternalQuizCompleted
            }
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
              {String(lecture.orderIndex > 0 ? lecture.orderIndex : indexInGroup + 1).padStart(
                2,
                '0'
              )}{' '}
              · {lecture.subject} · {lecture.durationMinutes} دقيقة · {lecture.materials.length}{' '}
              مرفقات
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

            {isReleased && linkedQuiz && (() => {
              const linkedExternalSafeUrl =
                isExternalQuiz(linkedQuiz) &&
                linkedQuiz.externalUrl &&
                isSafeHttpUrl(linkedQuiz.externalUrl)
                  ? linkedQuiz.externalUrl
                  : null;
              const linkedExtDone = linkedExternalSafeUrl ? isExternalQuizDone(linkedQuiz.id) : false;

              if (linkedExternalSafeUrl && !linkedExtDone && quizState === 'open' && !supervisorCohortMode) {
                return (
                  <a
                    href={linkedExternalSafeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-3 py-2 border border-[#DDD2B5] text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] transition-colors whitespace-nowrap"
                  >
                    <span>بدء الاختبار</span>
                    <ExternalLink className="w-3 h-3 text-[#0F5A45]" />
                  </a>
                );
              }

              if (linkedExtDone) {
                return (
                  <span className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-[#0F5A45]/10 text-[#0F5A45] text-xs font-semibold whitespace-nowrap">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>تم الاختبار</span>
                  </span>
                );
              }

              return (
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
              );
            })()}
          </div>
        </div>
      </article>
    );
  };

  // DEDICATED SUBJECT DETAIL PAGE
  if (activeSection === 'lectures' && selectedSubjectPage) {
    const subjectInfo = getSubjectDetailInfo(selectedSubjectPage);
    const dynamicLectureDay =
      weeklySchedule.subjectLectureScheduleMap.get(selectedSubjectPage) || subjectInfo.lectureDay;
    const dynamicQuizDay =
      weeklySchedule.subjectQuizScheduleMap.get(selectedSubjectPage) || subjectInfo.quizDay;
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
              {student.cohortName}
              {cohort?.termLabel ? ` · ${cohort.termLabel}` : ''} · {subjectInfo.subtitle}
            </span>
          </div>

          {(dynamicLectureDay || dynamicQuizDay || subjectInfo.bookOrReference) && (
            <div className="pt-2 border-t border-[#EFE8D5] flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
              {dynamicLectureDay && (
                <span>
                  <strong className="text-[#0F5A45]">موعد المحاضرة:</strong> {dynamicLectureDay}
                </span>
              )}
              {dynamicQuizDay && (
                <span>
                  <strong className="text-[#9E6B0D]">موعد الاختبار:</strong> {dynamicQuizDay}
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
                const extMode = isExternalQuiz(quiz);
                const extSafeUrl =
                  extMode && quiz.externalUrl && isSafeHttpUrl(quiz.externalUrl)
                    ? quiz.externalUrl
                    : null;
                const extDone = extMode && isExternalQuizDone(quiz.id);
                return (
                  <article
                    key={quiz.id}
                    className="bg-white border border-[#E8DFC8] rounded-xl p-5 flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-500 tabular-nums">
                          {extMode
                            ? `اختبار خارجي · ${quiz.durationMinutes} دقيقة`
                            : `${quiz.questions.length} أسئلة · ${quiz.durationMinutes} دقيقة`}
                        </span>
                        <span
                          className={`font-semibold ${
                            sub || extDone || state === 'open'
                              ? 'text-[#0F5A45]'
                              : state === 'upcoming'
                              ? 'text-[#9E6B0D]'
                              : 'text-red-700'
                          }`}
                        >
                          {sub
                            ? `تم التسليم (${sub.score}%)`
                            : extDone
                            ? 'تم الاختبار'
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
                    <div className="pt-3 border-t border-[#EFE8D5] flex flex-wrap items-center justify-end gap-2">
                      {sub ? (
                        <button
                          type="button"
                          onClick={() => onSelectQuizId(quiz.id)}
                          className="px-4 py-2 border border-[#DDD2B5] text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] cursor-pointer"
                        >
                          مراجعة الإجابات ({sub.score}%)
                        </button>
                      ) : extDone && !supervisorCohortMode ? (
                        <>
                          {extSafeUrl && state === 'open' && (
                            <a
                              href={extSafeUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-3 py-2 border border-[#DDD2B5] text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0]"
                            >
                              <span>فتح الرابط</span>
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => handleToggleExternalQuizCompleted(quiz.id, false)}
                            className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-[#082E23] hover:bg-[#F5EFE0] rounded-lg cursor-pointer"
                          >
                            إلغاء الإكمال
                          </button>
                        </>
                      ) : extSafeUrl && state === 'open' && !supervisorCohortMode ? (
                        <>
                          <button
                            type="button"
                            onClick={() => handleToggleExternalQuizCompleted(quiz.id, true)}
                            className="inline-flex items-center gap-1 px-3.5 py-2 border border-[#0F5A45]/40 bg-white text-[#0F5A45] text-xs font-semibold rounded-lg hover:bg-[#0F5A45]/5 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>تم الاختبار</span>
                          </button>
                          <a
                            href={extSafeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635]"
                          >
                            <span>دخول الاختبار</span>
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        </>
                      ) : state === 'open' && !supervisorCohortMode ? (
                        <button
                          type="button"
                          onClick={() => onSelectQuizId(quiz.id)}
                          className="px-4 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] cursor-pointer"
                        >
                          دخول الاختبار
                        </button>
                      ) : (
                        <>
                          {extSafeUrl && state === 'closed' && !supervisorCohortMode && (
                            <button
                              type="button"
                              onClick={() => handleToggleExternalQuizCompleted(quiz.id, true)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 border border-[#0F5A45]/40 bg-white text-[#0F5A45] text-xs font-semibold rounded-lg hover:bg-[#0F5A45]/5 cursor-pointer"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>تم الاختبار</span>
                            </button>
                          )}
                          <span className="text-xs text-slate-500">
                            {state === 'upcoming'
                              ? `يفتح: ${formatArabicDateShort(quiz.openAt)}`
                              : 'انتهت فترة التقديم'}
                          </span>
                        </>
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

  const visibleQuizzes = filteredPendingQuizzes.slice(0, quizzesVisibleCount);
  const hasMoreQuizzes = filteredPendingQuizzes.length > quizzesVisibleCount;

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
      <section className="bg-white border border-[#E8DFC8] rounded-xl px-5 py-4 sm:px-6 sm:py-5 flex items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <p className="text-xs font-medium text-[#9E6B0D] truncate">
            {student.cohortName}
            {cohort?.termLabel ? ` · ${cohort.termLabel}` : ''} · {student.email}
          </p>
          <h1 className="text-xl sm:text-2xl font-bold text-[#082E23] truncate">
            أهلاً بك يا {twoPartStudentName}
          </h1>
        </div>

        <div className="border-r border-[#E8DFC8] pr-4 sm:pr-6 text-center shrink-0">
          <p className="text-[11px] text-slate-500 whitespace-nowrap">متوسط الدرجات</p>
          <p className="text-xl sm:text-2xl font-bold text-[#0F5A45] tabular-nums mt-0.5">
            {activeSubmissions.length > 0 ? `${avgScore}%` : '—'}
          </p>
        </div>
      </section>

      {/* SECTION 1: LECTURES */}
      {activeSection === 'lectures' && (
        <section className="space-y-6">
          {!supervisorCohortMode &&
            student.cohortId &&
            pushSupport.isStandalone &&
            !pushDismissed &&
            ((!pushEnabledLocally && !hasAccountPush) || Boolean(pushNoticeMsg)) &&
            pushSupport.supported && (
              <div className="bg-[#FFFDF8] border border-[#E8DFC8] rounded-xl p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <Bell className="w-5 h-5 text-[#C89020] shrink-0 mt-0.5" />
                  <div className="space-y-0.5 min-w-0">
                    <p className="text-sm font-bold text-[#082E23]">
                      إشعارات المحاضرات والاختبارات
                    </p>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      {pushNoticeMsg
                        ? pushNoticeMsg
                        : pushSupport.inAppBrowser
                        ? 'تفتحين المنصة الآن من متصفح داخلي (مثل واتساب أو تيليجرام). افتحي الرابط في متصفح Chrome أو Safari لتصلك الإشعارات خارج التطبيق.'
                        : pushSupport.needsIosInstall
                        ? 'على الآيفون والآيباد: أضف المنصة إلى «الشاشة الرئيسية» ثم افتحها من الأيقونة لتفعيل تنبيهات التطبيق على جوالك.'
                        : pushSupport.permission === 'denied'
                        ? 'تم حظر إشعارات المتصفح في إعدادات الموقع. اسمح بها من إعدادات المتصفح لتصلك إشعارات المحاضرات والاختبارات على جوالك.'
                        : `فعّل التنبيهات ليصلك إشعار فور نزول أي محاضرة جديدة أو فتح اختبار في ${student.cohortName} حتى لو كانت الشاشة مغلقة.`}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {!pushSupport.needsIosInstall &&
                    !pushSupport.inAppBrowser &&
                    !pushEnabledLocally &&
                    pushSupport.supported && (
                      <button
                        type="button"
                        disabled={pushBusy || pushDiagBusy}
                        onClick={async () => {
                          setPushBusy(true);
                          setPushNoticeMsg('');
                          try {
                            const res = await enableStudentPushNotifications({
                              uid: student.uid,
                              cohortId: student.cohortId,
                            });
                            const verified = await getMyDevicePushStatus(student.uid);
                            setPushSupport({
                              supported: verified.supported,
                              pushManagerSupported: verified.pushManagerSupported,
                              isStandalone: verified.isStandalone,
                              needsIosInstall: verified.needsIosInstall,
                              inAppBrowser: verified.inAppBrowser,
                              permission: verified.permission,
                              vapidConfigured: verified.vapidConfigured,
                            });
                            if (res.status === 'enabled') {
                              if (res.backgroundPush && verified.readyForBackgroundPush) {
                                setPushEnabledLocally(true);
                                setHasAccountPush(true);
                                setPushNoticeMsg('تم تفعيل الإشعارات لهذا الجهاز بنجاح — يكفي تفعيلها مرة واحدة من المتصفح أو التطبيق وستصل الإشعارات تلقائياً.');
                              } else {
                                setPushEnabledLocally(false);
                                setHasAccountPush(verified.hasAnyActiveSubscription);
                                setPushNoticeMsg(
                                  res.errorReason ||
                                    'تم السماح بالإشعارات داخل المتصفح فقط، لكن تعذر تسجيل هذا الجهاز لاستقبال إشعارات الخلفية.'
                                );
                              }
                            } else if (res.status === 'denied') {
                              setPushNoticeMsg('تم رفض إذن الإشعارات من المتصفح.');
                            } else if (res.status === 'needs_ios_install') {
                              setPushNoticeMsg(
                                'يرجى إضافة التطبيق إلى الشاشة الرئيسية أولاً لتفعيل إشعارات الآيفون.'
                              );
                            } else {
                              setPushNoticeMsg('المتصفح الحالي لا يدعم تنبيهات الويب.');
                            }
                          } catch {
                            setPushNoticeMsg('تعذر تفعيل الإشعارات حالياً. حاول مرة أخرى.');
                          } finally {
                            setPushBusy(false);
                          }
                        }}
                        className="px-4 py-2 bg-[#0F5A45] text-white text-xs font-semibold rounded-lg hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer whitespace-nowrap"
                      >
                        {pushBusy ? 'جارٍ التفعيل...' : 'تفعيل الإشعارات'}
                      </button>
                    )}
                  {!pushSupport.needsIosInstall && !pushSupport.inAppBrowser && pushEnabledLocally && (
                    <button
                      type="button"
                      disabled={pushDiagBusy || pushBusy}
                      onClick={async () => {
                        setPushDiagBusy(true);
                        try {
                          const diag = await diagnoseAndTestDevicePush({
                            uid: student.uid,
                            cohortId: student.cohortId,
                          });
                          setPushEnabledLocally(diag.readyForBackgroundPush);
                          setPushNoticeMsg(diag.message);
                        } catch {
                          setPushNoticeMsg('تعذر فحص إشعارات هذا الجهاز حالياً.');
                        } finally {
                          setPushDiagBusy(false);
                        }
                      }}
                      className="px-3.5 py-2 border border-[#C89020] bg-white text-[#082E23] text-xs font-semibold rounded-lg hover:bg-[#F5EFE0] disabled:opacity-60 cursor-pointer whitespace-nowrap"
                    >
                      {pushDiagBusy ? 'جارٍ التجربة...' : 'تجربة إشعار هذا الهاتف'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setPushDismissed(true);
                      try {
                        localStorage.setItem(
                          `zulfi_push_prompt_dismissed_${student.uid}`,
                          String(Date.now())
                        );
                      } catch {
                        // Ignore storage errors
                      }
                    }}
                    className="px-3 py-2 border border-[#DDD2B5] bg-white text-slate-600 text-xs font-medium rounded-lg hover:bg-[#F5EFE0] cursor-pointer whitespace-nowrap"
                  >
                    لاحقاً
                  </button>
                </div>
              </div>
            )}

          {continueLectureInfo && (
            <div className="bg-[#FFFDF8] border border-[#E8DFC8] rounded-xl p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#9E6B0D]">
                  <Play className="w-3.5 h-3.5 text-[#C89020]" />
                  <span>متابعة آخر درس</span>
                </div>
                <p className="text-base font-bold text-[#082E23] truncate">
                  {continueLectureInfo.lecture.title}
                </p>
                <p className="text-xs text-slate-600 tabular-nums">
                  {continueLectureInfo.lecture.subject} · المحاضرة{' '}
                  {continueLectureInfo.lecture.orderIndex || 1}
                  {continueLectureInfo.resumeSeconds > 0
                    ? ` · توقفت عند ${formatResumeSeconds(continueLectureInfo.resumeSeconds)}`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectLectureId(continueLectureInfo.lecture.id)}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 bg-[#0F5A45] text-white text-xs font-semibold rounded-lg hover:bg-[#0B4635] transition-colors cursor-pointer shrink-0 whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" />
                <span>متابعة الدرس</span>
              </button>
            </div>
          )}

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

            {quickJumpSubjects.length === 0 ? (
              <div className="bg-white border border-[#E8DFC8] rounded-xl p-6 text-center text-xs text-slate-500">
                لم تُضف مواد دراسية لهذه الدفعة أو المستوى بعد.
              </div>
            ) : (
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
            )}
          </div>

          {/* Current Week Lectures — Unified directly with weekly subject groups */}
          <div className="space-y-5 pt-2">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E8DFC8] pb-3">
              <div className="space-y-0.5">
                <h2 className="text-lg font-bold text-[#082E23]">
                  المحاضرات خلال الأسبوع الحالي
                </h2>
                <p className="text-xs text-slate-500">
                  أحدث المحاضرات المنشورة هذا الأسبوع مرتبة حسب المادة
                </p>
              </div>
              <span className="text-xs font-medium text-[#0F5A45] tabular-nums">
                {thisWeekLectures.length > 0
                  ? `${thisWeekLectures.length} ${thisWeekLectures.length === 1 ? 'محاضرة' : 'محاضرات'}`
                  : 'لا توجد محاضرات هذا الأسبوع'}
              </span>
            </div>

            {thisWeekLectures.length === 0 ? (
              <div className="bg-white border border-[#E8DFC8] rounded-xl p-10 text-center space-y-2">
                <BookOpen className="w-8 h-8 text-[#C89020] mx-auto" />
                <p className="text-slate-700 font-medium">
                  لم تنزل محاضرات جديدة خلال هذا الأسبوع بعد.
                </p>
                <p className="text-xs text-slate-500">
                  اضغط على أي مادة بالأعلى للانتقال إلى صفحتها واستعراض جميع المحاضرات السابقة المتاحة.
                </p>
              </div>
            ) : (
              <div className="space-y-8">
                {subjectGroupsToShow.map((group) => (
                  <div key={group.subject} className="space-y-4">
                    <div className="flex items-center justify-between">
                      <button
                        type="button"
                        onClick={() => onSelectSubjectPage(group.subject)}
                        className="text-lg font-bold text-[#082E23] hover:text-[#0F5A45] inline-flex items-center gap-2 cursor-pointer"
                      >
                        <span>مادة {group.subject}</span>
                        <ArrowLeft className="w-4 h-4 text-[#C89020]" />
                      </button>
                      <span className="text-xs text-slate-500 tabular-nums">
                        {group.items.length} محاضرات هذا الأسبوع
                      </span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                      {group.items.map((lecture, idx) => renderLectureCard(lecture, idx))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* SECTION 2: QUIZZES */}
      {activeSection === 'quizzes' && (
        <section className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <h2 className="text-2xl font-bold text-[#082E23]">الاختبارات الدورية والمواعيد</h2>
              <p className="text-xs text-slate-500">
                تظهر هنا الاختبارات التي لم يتم أداؤها بعد، ويمكنك تعليم الاختبارات الخارجية بـ «تم الاختبار» بعد حلّها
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

          {(quizSubjectCounts.length > 1 || quizSubjectFilter !== 'all') && (
            <div
              className="flex flex-wrap items-center gap-2"
              role="group"
              aria-label="تصفية الاختبارات حسب المادة"
            >
              <button
                type="button"
                onClick={() => setQuizSubjectFilter('all')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                  quizSubjectFilter === 'all'
                    ? 'bg-[#0F5A45] border-[#0F5A45] text-white'
                    : 'bg-white border-[#DDD2B5] text-[#082E23] hover:bg-[#F5EFE0]'
                }`}
              >
                <span>الكل</span>
                <span
                  className={`tabular-nums text-[11px] ${
                    quizSubjectFilter === 'all' ? 'text-white/85' : 'text-slate-500'
                  }`}
                >
                  ({pendingQuizzes.length})
                </span>
              </button>
              {quizSubjectCounts.map(({ subject, count }) => {
                const isSelected = quizSubjectFilter === subject;
                return (
                  <button
                    key={subject}
                    type="button"
                    onClick={() => setQuizSubjectFilter(subject)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#0F5A45] border-[#0F5A45] text-white'
                        : 'bg-white border-[#DDD2B5] text-[#082E23] hover:bg-[#F5EFE0]'
                    }`}
                  >
                    <span>{subject}</span>
                    <span
                      className={`tabular-nums text-[11px] ${
                        isSelected ? 'text-white/85' : 'text-slate-500'
                      }`}
                    >
                      ({count})
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {pendingQuizzes.length === 0 ? (
            <div className="bg-white border border-[#E8DFC8] rounded-xl p-10 text-center space-y-2">
              {levelQuizzes.length === 0 ? (
                <ClipboardCheck className="w-8 h-8 text-[#C89020] mx-auto" />
              ) : (
                <CheckCircle2 className="w-8 h-8 text-[#0F5A45] mx-auto" />
              )}
              <p className="text-slate-700 font-medium">
                {levelQuizzes.length === 0
                  ? 'لا توجد اختبارات مجدولة لهذا المستوى حالياً.'
                  : 'أحسنت! لا توجد اختبارات متبقية عليك حالياً.'}
              </p>
            </div>
          ) : filteredPendingQuizzes.length === 0 ? (
            <div className="bg-white border border-[#E8DFC8] rounded-xl p-10 text-center space-y-3">
              <CheckCircle2 className="w-8 h-8 text-[#0F5A45] mx-auto" />
              <p className="text-slate-700 font-medium">
                لا توجد اختبارات متبقية في مادة «{quizSubjectFilter}» حالياً.
              </p>
              <button
                type="button"
                onClick={() => setQuizSubjectFilter('all')}
                className="px-4 py-2 border border-[#DDD2B5] bg-white text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] transition-colors cursor-pointer"
              >
                عرض جميع المواد
              </button>
            </div>
          ) : (
            <div className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {visibleQuizzes.map((quiz) => {
                  const state = getQuizWindowState(quiz, nowMs);
                  const quizSubject = allLectureById.get(quiz.lectureId)?.subject?.trim() || '';
                  const extMode = isExternalQuiz(quiz);
                  const extSafeUrl =
                    extMode && quiz.externalUrl && isSafeHttpUrl(quiz.externalUrl)
                      ? quiz.externalUrl
                      : null;
                  const openMs =
                    typeof quiz.openTimestamp?.toMillis === 'function'
                      ? quiz.openTimestamp.toMillis()
                      : Date.parse(quiz.openAt);
                  const closeMs =
                    typeof quiz.closeTimestamp?.toMillis === 'function'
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
                            {extMode
                              ? `اختبار خارجي · ${quiz.durationMinutes} دقيقة`
                              : `${quiz.questions.length} أسئلة · ${quiz.durationMinutes} دقيقة`}
                          </span>
                          {state === 'open' ? (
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
                        <p className="text-xs text-slate-500">
                          {quizSubject ? `مادة ${quizSubject} · ` : ''}
                          {quiz.lectureTitle}
                        </p>

                        <div className="text-xs text-slate-600 space-y-1 tabular-nums pt-1">
                          <p>يفتح: {formatArabicDateShort(quiz.openAt)}</p>
                          <p>يغلق: {formatArabicDateShort(quiz.closeAt)}</p>
                          {state === 'open' && (
                            <p className="text-[#0F5A45] font-medium">
                              متبقي على الإغلاق: {formatRemainingTime(closeMs, nowMs)}
                            </p>
                          )}
                          {state === 'upcoming' && (
                            <p className="text-[#9E6B0D] font-medium">
                              يفتح بعد: {formatRemainingTime(openMs, nowMs)}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="pt-4 border-t border-[#EFE8D5] flex flex-wrap items-center justify-end gap-2.5">
                        {supervisorCohortMode ? (
                          <span className="text-xs text-slate-500">
                            اعتمد الدفعة لدراستك بالأعلى لإرسال الإجابات
                          </span>
                        ) : state === 'open' ? (
                          extSafeUrl ? (
                            <>
                              <button
                                type="button"
                                onClick={() => handleToggleExternalQuizCompleted(quiz.id, true)}
                                className="inline-flex items-center gap-1.5 px-4 py-2 border border-[#0F5A45]/40 bg-white text-[#0F5A45] text-xs font-semibold rounded-lg hover:bg-[#0F5A45]/5 transition-colors cursor-pointer"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>تم الاختبار</span>
                              </button>
                              <a
                                href={extSafeUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 px-5 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] transition-colors"
                              >
                                <span>دخول الاختبار</span>
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onSelectQuizId(quiz.id)}
                              className="px-5 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] transition-colors cursor-pointer"
                            >
                              دخول الاختبار
                            </button>
                          )
                        ) : (
                          <>
                            {extMode && state === 'closed' && (
                              <button
                                type="button"
                                onClick={() => handleToggleExternalQuizCompleted(quiz.id, true)}
                                className="inline-flex items-center gap-1.5 px-4 py-2 border border-[#0F5A45]/40 bg-white text-[#0F5A45] text-xs font-semibold rounded-lg hover:bg-[#0F5A45]/5 transition-colors cursor-pointer"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>تم الاختبار</span>
                              </button>
                            )}
                            <span className="text-xs text-slate-500">
                              {state === 'upcoming' ? 'انتظر موعد الفتح' : 'انتهت فترة التقديم'}
                            </span>
                          </>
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
                    عرض المزيد ({Math.min(24, filteredPendingQuizzes.length - quizzesVisibleCount)} إضافية)
                  </button>
                  <button
                    type="button"
                    onClick={() => setQuizzesVisibleCount(filteredPendingQuizzes.length)}
                    className="px-4 py-2.5 border border-[#DDD2B5] bg-white text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] transition-colors cursor-pointer tabular-nums"
                  >
                    عرض الكل ({filteredPendingQuizzes.length})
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

          {activeSubmissions.length === 0 ? (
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
                    <th className="py-3.5 px-5 font-semibold">المراجعة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFE8D5]">
                  {activeSubmissions.map((sub) => {
                    const quiz = quizById.get(sub.quizId);
                    return (
                      <tr key={sub.id} className="hover:bg-[#FBF9F4]/70">
                        <td className="py-4 px-5 font-medium text-[#082E23]">
                          {quiz?.title || sub.quizId}
                        </td>
                        <td className="py-4 px-5 tabular-nums text-slate-700">
                          {sub.correctCount} / {sub.totalQuestions}
                        </td>
                        <td className="py-4 px-5 tabular-nums font-bold text-[#0F5A45]">
                          {sub.score}%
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

      {/* Weekly Schedule Modal (section-specific & dynamically derived per cohort/level) */}
      {showWeeklySchedule && (
        <div
          className="fixed inset-0 z-50 bg-[#082E23]/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={
            activeSection === 'quizzes'
              ? 'جدول الاختبارات الأسبوعي'
              : 'جدول المحاضرات الأسبوعي'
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
                      ? 'جدول الاختبارات الأسبوعي'
                      : 'جدول المحاضرات الأسبوعي'}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {student.cohortName}
                    {cohort?.termLabel ? ` — ${cohort.termLabel}` : ''}
                  </p>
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
                    مواعيد الاختبارات حسب جدول هذه الدفعة
                  </span>
                </div>
                {weeklySchedule.quizSchedule.length === 0 ? (
                  <p className="text-xs text-slate-500 bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg p-4 text-center">
                    لا توجد اختبارات مجدولة لهذه الدفعة حالياً.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {weeklySchedule.quizSchedule.map((item) => (
                      <div
                        key={`${item.day}-${item.label}`}
                        className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-2"
                      >
                        <div>
                          <p className="text-xs font-bold text-[#082E23]">{item.day}</p>
                          {item.time && (
                            <p className="text-[11px] text-slate-500 tabular-nums">{item.time}</p>
                          )}
                        </div>
                        <span className="text-xs font-semibold text-[#9E6B0D] text-left">
                          {item.label}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-bold text-[#0F5A45]">{ACADEMY_INFO.openingPhrase}</p>
                  <span className="text-xs font-medium text-[#9E6B0D]">
                    مواعيد المحاضرات حسب جدول هذه الدفعة
                  </span>
                </div>
                {weeklySchedule.lectureSchedule.length === 0 ? (
                  <p className="text-xs text-slate-500 bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg p-4 text-center">
                    لا توجد محاضرات مجدولة لهذه الدفعة حالياً.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {weeklySchedule.lectureSchedule.map((item) => (
                      <div
                        key={`${item.day}-${item.label}`}
                        className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg px-4 py-2.5 flex items-center justify-between gap-2"
                      >
                        <div>
                          <p className="text-xs font-bold text-[#082E23]">{item.day}</p>
                          {item.time && (
                            <p className="text-[11px] text-slate-500 tabular-nums">{item.time}</p>
                          )}
                        </div>
                        <span className="text-xs font-semibold text-[#0F5A45] text-left">
                          {item.label}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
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
