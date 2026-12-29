import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { sendPasswordResetEmail } from 'firebase/auth';
import {
  BarChart3,
  Bell,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Edit3,
  FileSpreadsheet,
  FileText,
  KeyRound,
  Layers,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { AdminLecturesExcelImport } from './AdminLecturesExcelImport';
import { AdminNotificationsTab } from './AdminNotificationsTab';
import { AdminResultsExplorer, type UnifiedStudentRow } from './AdminResultsExplorer';
import { auth, BOOTSTRAPPED_ADMIN_EMAIL } from '../lib/firebase';
import {
  addAdminEmail,
  assignSequentialStudentNumbers,
  bulkImportPreEnrolledStudents,
  deleteCohort,
  deleteLecture,
  deleteQuiz,
  deleteStudentRecord,
  extractAdminDisplayInfo,
  fetchSocialSettings,
  flagStudentMustChangePassword,
  getAllCachedLevelSchedules,
  getCachedSocialSettings,
  getCohortLevels,
  getFriendlyFirestoreErrorMessage,
  listAdminEmails,
  listAdminRecords,
  listAllLectures,
  listAllQuizzes,
  listAllStudents,
  listAllSubmissions,
  listCohorts,
  listPreEnrolledByRange,
  listPreEnrolledStudents,
  listStudentsByRange,
  listSubmissionsByRange,
  removeAdminEmail,
  renameCohortLevel,
  resetPreEnrolledStudentPassword,
  resolveLectureLevel,
  saveAdminDisplayName,
  saveCohort,
  saveCohortLevelSchedule,
  saveLecture,
  saveQuiz,
  saveSocialSettings,
  updateAdminEmailInfo,
  updateAdminEmailPassword,
  updateCohortLevels,
  updateStudentProfileAdmin,
  updateStudentStatus,
} from '../lib/academyService';
import {
  dispatchDueBatchInBackground,
  dispatchLectureNotificationIfDue,
  dispatchQuizNotificationIfDue,
} from '../lib/pushNotifications';
import { parseQuizFromWordFile } from '../lib/wordQuizParser';
import {
  ARABIC_WEEKDAYS,
  buildCohortWeeklySchedule,
  compareArabicNames,
  formatArabicDateShort,
  fromLocalDateTimeInput,
  isExternalQuiz,
  isSafeHttpUrl,
  normalizeArabicNameForSort,
  normalizeExternalUrl,
  sanitizeEmailInput,
  toLocalDateTimeInput,
} from '../lib/scheduleUtils';
import {
  FIELD_LIMITS,
  SUBJECT_OPTIONS,
  type AcademySocialSettings,
  type AdminEmailEntry,
  type AdminRecord,
  type AdminRole,
  type Cohort,
  type CohortLevelSchedulesMap,
  type Lecture,
  type LectureMaterial,
  type LevelScheduleSlot,
  type MaterialType,
  type PreEnrolledStudent,
  type Quiz,
  type QuizQuestion,
  type QuizSubmission,
  type StudentProfile,
  type SubjectName,
} from '../types/academy';

export interface AdminContextInfo {
  role: AdminRole;
  assignedRangeStart?: number;
  assignedRangeEnd?: number;
  assignedCohortId?: string;
}

interface AdminConsoleProps {
  onDataChanged: (scope?: 'cohorts' | 'lectures' | 'quizzes' | 'admins' | 'schedules') => void;
  adminContext?: AdminContextInfo;
  onSocialSettingsChanged?: (settings: AcademySocialSettings) => void;
}

type AdminTab =
  | 'cohorts'
  | 'lectures'
  | 'quizzes'
  | 'students'
  | 'results'
  | 'notifications'
  | 'admins';

export function AdminConsole({
  onDataChanged,
  adminContext,
  onSocialSettingsChanged,
}: AdminConsoleProps) {
  const isBootstrappedOwner =
    auth.currentUser?.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();
  const isSupervisor = adminContext?.role === 'supervisor';
  const isPrimaryAdmin = !isSupervisor;
  const supervisorRangeStart = adminContext?.assignedRangeStart ?? 1;
  const supervisorRangeEnd = adminContext?.assignedRangeEnd ?? 50;
  const supervisorAssignedCohortId = adminContext?.assignedCohortId || '';
  const supervisorRangeLabel = isSupervisor
    ? `مشرف متابعة — نطاق الطلاب المخصص لك: من رقم ${supervisorRangeStart} إلى ${supervisorRangeEnd}`
    : '';

  const [tab, setTab] = useState<AdminTab>(() => (isSupervisor ? 'students' : 'cohorts'));
  const [loading, setLoading] = useState(true);
  const [studentsLoading, setStudentsLoading] = useState(false);
  const [studentsLoaded, setStudentsLoaded] = useState(false);
  const loadedStudentCohortsRef = useRef<Set<string>>(new Set());
  const allCohortsLoadedRef = useRef(false);
  const inFlightCohortLoadsRef = useRef<Map<string, Promise<void>>>(new Map());
  const [studentsVisibleCount, setStudentsVisibleCount] = useState(100);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [cohorts, setCohorts] = useState<Cohort[]>([]);
  const [lectures, setLectures] = useState<Lecture[]>([]);
  const [quizzes, setQuizzes] = useState<Quiz[]>([]);
  const [students, setStudents] = useState<StudentProfile[]>([]);
  const [preEnrolledList, setPreEnrolledList] = useState<PreEnrolledStudent[]>([]);
  const [submissions, setSubmissions] = useState<QuizSubmission[]>([]);
  const [adminEmails, setAdminEmails] = useState<AdminEmailEntry[]>([]);
  const [adminRecords, setAdminRecords] = useState<AdminRecord[]>([]);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Admin Email & Display Name Form State
  const [newAdminName, setNewAdminName] = useState('');
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [newAdminNote, setNewAdminNote] = useState('');
  const [newAdminPassword, setNewAdminPassword] = useState('');
  const [newAdminRole, setNewAdminRole] = useState<AdminRole>('primary');
  const [newAdminRangeStart, setNewAdminRangeStart] = useState('1');
  const [newAdminRangeEnd, setNewAdminRangeEnd] = useState('50');
  const [newAdminCohortId, setNewAdminCohortId] = useState('');
  const [editingAdminEmail, setEditingAdminEmail] = useState<string | null>(null);
  const [editingAdminPass, setEditingAdminPass] = useState('');
  const [editingAdminInfoEmail, setEditingAdminInfoEmail] = useState<string | null>(null);
  const [editAdminNameInput, setEditAdminNameInput] = useState('');
  const [editAdminNoteInput, setEditAdminNoteInput] = useState('');
  const [editAdminRoleInput, setEditAdminRoleInput] = useState<AdminRole>('primary');
  const [editAdminRangeStartInput, setEditAdminRangeStartInput] = useState('1');
  const [editAdminRangeEndInput, setEditAdminRangeEndInput] = useState('50');
  const [editAdminCohortIdInput, setEditAdminCohortIdInput] = useState('');
  const [editingPrimaryAdminName, setEditingPrimaryAdminName] = useState(false);
  const [primaryAdminNameInput, setPrimaryAdminNameInput] = useState('');

  // Social Links Settings State (Primary Admin Only)
  const [socialFacebookInput, setSocialFacebookInput] = useState(
    () => getCachedSocialSettings().facebookUrl || ''
  );
  const [socialYoutubeInput, setSocialYoutubeInput] = useState(
    () => getCachedSocialSettings().youtubeUrl || ''
  );
  const [savingSocial, setSavingSocial] = useState(false);

  // Excel & Single Student Registration State
  const [showSingleStudentForm, setShowSingleStudentForm] = useState(false);
  const [showExcelImportForm, setShowExcelImportForm] = useState(false);
  const [importCohortId, setImportCohortId] = useState('');
  const [singleStudentName, setSingleStudentName] = useState('');
  const [singleStudentEmail, setSingleStudentEmail] = useState('');
  const [singleStudentPhone, setSingleStudentPhone] = useState('');
  const [singleStudentPassword, setSingleStudentPassword] = useState('123456');
  const [singleStudentMustChange, setSingleStudentMustChange] = useState(true);
  const [parsedExcelRows, setParsedExcelRows] = useState<
    Array<{ fullName: string; email: string; phone?: string; password?: string }>
  >([]);
  const [excelInvalidCount, setExcelInvalidCount] = useState(0);
  const [excelFileName, setExcelFileName] = useState('');
  const [excelImportProgress, setExcelImportProgress] = useState<{
    processed: number;
    total: number;
  } | null>(null);
  const [studentRosterCohortFilter, setStudentRosterCohortFilter] = useState<string>('all');
  const [studentRosterSearch, setStudentRosterSearch] = useState('');
  const [editingStudentKey, setEditingStudentKey] = useState<string | null>(null);
  const [editStudentName, setEditStudentName] = useState('');
  const [editStudentPhone, setEditStudentPhone] = useState('');
  const [editStudentCohortId, setEditStudentCohortId] = useState('');
  const [editStudentNumber, setEditStudentNumber] = useState('');
  const [resettingStudentKey, setResettingStudentKey] = useState<string | null>(null);
  const [resetStudentPassInput, setResetStudentPassInput] = useState('123456');
  const [resetStudentMustChange, setResetStudentMustChange] = useState(true);

  // Lectures & Quizzes Filter State
  const [lecFilterCohortId, setLecFilterCohortId] = useState<string>('all');
  const [lecFilterLevel, setLecFilterLevel] = useState<string>('all');
  const [lecFilterSubject, setLecFilterSubject] = useState<string>('all');
  const [lecFilterDate, setLecFilterDate] = useState<string>('');
  const [lecFilterSearch, setLecFilterSearch] = useState<string>('');

  const [quizFilterCohortId, setQuizFilterCohortId] = useState<string>('all');
  const [quizFilterLevel, setQuizFilterLevel] = useState<string>('all');
  const [quizFilterSubject, setQuizFilterSubject] = useState<string>('all');
  const [quizFilterDate, setQuizFilterDate] = useState<string>('');
  const [quizFilterSearch, setQuizFilterSearch] = useState<string>('');

  // Cohort Form & Per-Cohort Multi-Level State
  const [editingCohortId, setEditingCohortId] = useState<string | undefined>();
  const [cohortName, setCohortName] = useState('');
  const [cohortDesc, setCohortDesc] = useState('');
  const [cohortTerm, setCohortTerm] = useState('المستوى التمهيدي — ١٤٤٨ هـ');
  const [cohortActive, setCohortActive] = useState(true);
  const [cohortRequiresCode, setCohortRequiresCode] = useState(false);
  const [cohortCodePlain, setCohortCodePlain] = useState('');
  const [newLevelDrafts, setNewLevelDrafts] = useState<Record<string, string>>({});
  const [confirmDeleteLevelKey, setConfirmDeleteLevelKey] = useState<string | null>(null);
  const [renamingLevelKey, setRenamingLevelKey] = useState<string | null>(null);
  const [renameLevelInput, setRenameLevelInput] = useState('');

  // Per-Level Weekly Schedule Editor State
  const [levelSchedulesMap, setLevelSchedulesMap] = useState<Record<string, CohortLevelSchedulesMap>>({});
  const [editingScheduleTarget, setEditingScheduleTarget] = useState<{
    cohort: Cohort;
    levelName: string;
  } | null>(null);
  const [scheduleLectureDraft, setScheduleLectureDraft] = useState<LevelScheduleSlot[]>([]);
  const [scheduleQuizDraft, setScheduleQuizDraft] = useState<LevelScheduleSlot[]>([]);
  const [schedulePreviewAutoFilled, setSchedulePreviewAutoFilled] = useState(false);
  const [scheduleSaving, setScheduleSaving] = useState(false);

  // Lecture Form State
  const [showLectureForm, setShowLectureForm] = useState(false);
  const [editingLectureId, setEditingLectureId] = useState<string | undefined>();
  const [lecCohortId, setLecCohortId] = useState('');
  const [lecLevelName, setLecLevelName] = useState('');
  const [lecTitle, setLecTitle] = useState('');
  const [lecSubject, setLecSubject] = useState<SubjectName>('العقيدة');
  const [lecLecturer, setLecLecturer] = useState('');
  const [lecOrder, setLecOrder] = useState(1);
  const [lecReleaseLocal, setLecReleaseLocal] = useState(() =>
    toLocalDateTimeInput(new Date().toISOString())
  );
  const [lecDuration, setLecDuration] = useState(45);
  const [lecVideoUrl, setLecVideoUrl] = useState('');
  const [lecAudioUrl, setLecAudioUrl] = useState('');
  const [lecPublished, setLecPublished] = useState(true);
  const [lecNotifyStudents, setLecNotifyStudents] = useState(true);
  const [lecMaterials, setLecMaterials] = useState<LectureMaterial[]>([
    { title: '', type: 'pdf', url: '' },
  ]);

  // Quiz Form State
  const [showQuizForm, setShowQuizForm] = useState(false);
  const [editingQuizId, setEditingQuizId] = useState<string | undefined>();
  const [quizCohortId, setQuizCohortId] = useState('');
  const [quizFormLevel, setQuizFormLevel] = useState('');
  const [quizFormSubject, setQuizFormSubject] = useState<string>('all');
  const [quizLectureId, setQuizLectureId] = useState('');
  const [quizInstructions, setQuizInstructions] = useState(
    'أجب عن جميع الأسئلة قبل انتهاء الوقت المحدد.'
  );
  const [quizOpenLocal, setQuizOpenLocal] = useState(() =>
    toLocalDateTimeInput(new Date().toISOString())
  );
  const [quizCloseLocal, setQuizCloseLocal] = useState(() =>
    toLocalDateTimeInput(new Date(Date.now() + 2 * 86_400_000).toISOString())
  );
  const [quizDuration, setQuizDuration] = useState(20);
  const [quizPublished, setQuizPublished] = useState(true);
  const [quizNotifyStudents, setQuizNotifyStudents] = useState(true);
  const [quizMode, setQuizMode] = useState<'questions' | 'link'>('questions');
  const [quizExternalUrl, setQuizExternalUrl] = useState('');
  const [quizQuestions, setQuizQuestions] = useState<QuizQuestion[]>([
    { prompt: '', options: ['', '', '', ''], correctIndex: 0 },
  ]);
  const [wordFileName, setWordFileName] = useState('');
  const [wordImporting, setWordImporting] = useState(false);
  const [wordImportInfo, setWordImportInfo] = useState<{
    count: number;
    autoAnswers: number;
    warnings: string[];
  } | null>(null);

  const refreshCohorts = async () => {
    const cList = await listCohorts(false, true);
    setCohorts(cList);
  };

  const refreshLectures = async () => {
    const lList = await listAllLectures(true);
    setLectures(lList);
    setLevelSchedulesMap(getAllCachedLevelSchedules());
    return lList;
  };

  const refreshAdmins = async () => {
    if (!isBootstrappedOwner) return;
    const [emailList, recList] = await Promise.all([
      listAdminEmails(),
      listAdminRecords(),
    ]);
    setAdminEmails(emailList);
    setAdminRecords(recList);
  };

  const ensureCohortDataLoaded = useCallback(
    async (cohortScope?: string, force = false) => {
      const targetScope =
        cohortScope === 'all'
          ? 'all'
          : cohortScope || cohorts.find((c) => c.isActive)?.id || cohorts[0]?.id || '';
      if (!targetScope) return;

      if (!force) {
        if (allCohortsLoadedRef.current) return;
        if (targetScope !== 'all' && loadedStudentCohortsRef.current.has(targetScope)) return;
        const existingInFlight = inFlightCohortLoadsRef.current.get(targetScope);
        if (existingInFlight) {
          await existingInFlight;
          return;
        }
      }

      const runLoad = async () => {
        setStudentsLoading(true);
        try {
          const queryCohortId = isSupervisor
            ? supervisorAssignedCohortId || (targetScope === 'all' ? undefined : targetScope)
            : targetScope === 'all'
            ? undefined
            : targetScope;
          const [studentsRes, preEnrolledRes, submissionsRes] = await Promise.allSettled(
            isSupervisor
              ? [
                  listStudentsByRange(
                    supervisorRangeStart,
                    supervisorRangeEnd,
                    queryCohortId,
                    force
                  ),
                  listPreEnrolledByRange(
                    supervisorRangeStart,
                    supervisorRangeEnd,
                    queryCohortId,
                    force
                  ),
                  listSubmissionsByRange(
                    supervisorRangeStart,
                    supervisorRangeEnd,
                    queryCohortId,
                    force
                  ),
                ]
              : [
                  listAllStudents(queryCohortId, force),
                  listPreEnrolledStudents(force, queryCohortId),
                  listAllSubmissions(queryCohortId, force),
                ]
          );

          const failedLabels: string[] = [];
          let firstErr: unknown = null;

          if (studentsRes.status === 'fulfilled') {
            const sList = studentsRes.value;
            if (targetScope === 'all') {
              setStudents(sList);
            } else {
              setStudents((prev) => [...prev.filter((s) => s.cohortId !== targetScope), ...sList]);
            }
          } else {
            failedLabels.push('الطلبة المفعّلين');
            firstErr = firstErr || studentsRes.reason;
          }

          if (preEnrolledRes.status === 'fulfilled') {
            const preList = preEnrolledRes.value;
            if (targetScope === 'all') {
              setPreEnrolledList(preList);
            } else {
              setPreEnrolledList((prev) => [
                ...prev.filter((p) => p.cohortId !== targetScope),
                ...preList,
              ]);
            }
          } else {
            failedLabels.push('المسجلين مسبقاً');
            firstErr = firstErr || preEnrolledRes.reason;
          }

          if (submissionsRes.status === 'fulfilled') {
            const subList = submissionsRes.value;
            if (targetScope === 'all') {
              setSubmissions(subList);
            } else {
              setSubmissions((prev) => [
                ...prev.filter((s) => s.cohortId !== targetScope),
                ...subList,
              ]);
            }
          } else {
            failedLabels.push('نتائج الاختبارات');
            firstErr = firstErr || submissionsRes.reason;
          }

          if (failedLabels.length === 0) {
            if (targetScope === 'all') {
              allCohortsLoadedRef.current = true;
              cohorts.forEach((c) => loadedStudentCohortsRef.current.add(c.id));
            } else {
              loadedStudentCohortsRef.current.add(targetScope);
            }
          } else {
            const baseMsg = getFriendlyFirestoreErrorMessage(
              firstErr,
              'تعذر الاتصال بقاعدة البيانات.'
            );
            setFeedback({
              type: 'err',
              text: `تعذر تحميل (${failedLabels.join(' و ')}) حالياً: ${baseMsg}`,
            });
          }

          setStudentsLoaded(true);
        } finally {
          setStudentsLoading(false);
        }
      };

      const promise = runLoad().finally(() => {
        if (inFlightCohortLoadsRef.current.get(targetScope) === promise) {
          inFlightCohortLoadsRef.current.delete(targetScope);
        }
      });
      inFlightCohortLoadsRef.current.set(targetScope, promise);
      await promise;
    },
    [cohorts, isSupervisor, supervisorAssignedCohortId, supervisorRangeStart, supervisorRangeEnd]
  );

  const loadAllAdminData = async () => {
    setLoading(true);
    try {
      const [cList, lList, qList, adminList, adminRecs, socialRes] = await Promise.all([
        listCohorts(false),
        listAllLectures(),
        listAllQuizzes(),
        isBootstrappedOwner ? listAdminEmails() : Promise.resolve([]),
        isBootstrappedOwner ? listAdminRecords() : Promise.resolve([]),
        isBootstrappedOwner ? fetchSocialSettings().catch(() => null) : Promise.resolve(null),
      ]);
      setCohorts(cList);
      setLectures(lList);
      setLevelSchedulesMap(getAllCachedLevelSchedules());
      setQuizzes(qList);
      setAdminEmails(adminList);
      setAdminRecords(adminRecs);
      if (socialRes) {
        setSocialFacebookInput(socialRes.facebookUrl || '');
        setSocialYoutubeInput(socialRes.youtubeUrl || '');
      }
      if (isPrimaryAdmin) {
        void dispatchDueBatchInBackground(lList, qList, 12 * 60 * 60 * 1000).catch(() => {});
      }
      const preferredCohort = cList.find((c) => c.isActive) || cList[0];
      if (!lecCohortId && cList[0]) {
        setLecCohortId(cList[0].id);
        setLecLevelName(cList[0].termLabel);
      }
      if (!quizCohortId && cList[0]) {
        setQuizCohortId(cList[0].id);
        setQuizFormLevel(cList[0].termLabel);
      }
      if (!importCohortId && preferredCohort) setImportCohortId(preferredCohort.id);
      if (studentRosterCohortFilter === 'all' && preferredCohort) {
        setStudentRosterCohortFilter(preferredCohort.id);
      }
      if (!editingLectureId && cList[0]) {
        const targetCId = lecCohortId || cList[0].id;
        const targetCohortObj = cList.find((c) => c.id === targetCId) || cList[0];
        const targetLvl = lecLevelName || targetCohortObj.termLabel;
        const maxOrd = lList
          .filter(
            (l) =>
              l.cohortId === targetCId &&
              l.subject === lecSubject &&
              resolveLectureLevel(l, targetCohortObj) === targetLvl
          )
          .reduce((m, l) => Math.max(m, l.orderIndex || 0), 0);
        setLecOrder(maxOrd + 1);
      }
      if (!quizLectureId && lList[0]) {
        const firstCohortId = quizCohortId || cList[0]?.id;
        const firstCohortObj = cList.find((c) => c.id === firstCohortId) || cList[0] || null;
        const firstLevel = firstCohortObj?.termLabel || '';
        const firstCohortLec =
          lList.find(
            (l) =>
              l.cohortId === firstCohortId &&
              (!firstLevel || resolveLectureLevel(l, firstCohortObj) === firstLevel)
          ) ||
          lList.find((l) => l.cohortId === firstCohortId) ||
          lList[0];
        if (firstCohortLec) {
          setQuizFormSubject(firstCohortLec.subject);
          setQuizLectureId(firstCohortLec.id);
        }
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: getFriendlyFirestoreErrorMessage(
          err,
          'تعذر تحميل بيانات لوحة الإدارة حالياً.'
        ),
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAllAdminData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isPrimaryAdmin || loading || (lectures.length === 0 && quizzes.length === 0)) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void dispatchDueBatchInBackground(lectures, quizzes, 12 * 60 * 60 * 1000).catch(() => {});
      }
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [isPrimaryAdmin, loading, lectures, quizzes]);

  useEffect(() => {
    if (tab === 'students' && cohorts.length > 0) {
      void ensureCohortDataLoaded(studentRosterCohortFilter, false);
    }
  }, [tab, cohorts.length, studentRosterCohortFilter, ensureCohortDataLoaded]);

  useEffect(() => {
    setStudentsVisibleCount(100);
  }, [studentRosterCohortFilter, studentRosterSearch]);

  // --- Cohort Handlers ---
  const resetCohortForm = () => {
    setEditingCohortId(undefined);
    setCohortName('');
    setCohortDesc('');
    setCohortTerm('المستوى التمهيدي — ١٤٤٨ هـ');
    setCohortActive(true);
    setCohortRequiresCode(false);
    setCohortCodePlain('');
  };

  const handleSaveCohort = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const existing = cohorts.find((c) => c.id === editingCohortId);
      const cleanTerm = cohortTerm.trim();
      const termRenamed = Boolean(
        editingCohortId && existing && cleanTerm && existing.termLabel !== cleanTerm
      );

      if (termRenamed && existing) {
        await renameCohortLevel({
          cohort: existing,
          oldLevel: existing.termLabel,
          newLevel: cleanTerm,
        });
      }

      const nextLevels = existing
        ? getCohortLevels(existing).map((lvl) => (lvl === existing.termLabel ? cleanTerm : lvl))
        : cleanTerm
        ? [cleanTerm]
        : [];
      await saveCohort({
        id: editingCohortId,
        name: cohortName,
        description: cohortDesc,
        termLabel: cohortTerm,
        levels: nextLevels,
        isActive: cohortActive,
        requiresCode: cohortRequiresCode,
        plainAccessCode: cohortCodePlain,
        existingAccessCodeHash: existing?.accessCodeHash,
      });
      setFeedback({ type: 'ok', text: editingCohortId ? 'تم تحديث بيانات الدفعة.' : 'تمت إضافة الدفعة بنجاح.' });
      resetCohortForm();
      await refreshCohorts();
      if (termRenamed) {
        await refreshLectures();
        onDataChanged('lectures');
      }
      onDataChanged('cohorts');
    } catch (err) {
      setFeedback({
        type: 'err',
        text: getFriendlyFirestoreErrorMessage(err, 'تعذر حفظ الدفعة. تحقق من صحة الحقول.'),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRenameCohortLevel = async (cohort: Cohort, oldLevel: string) => {
    const cleanNew = renameLevelInput.trim();
    if (cleanNew.length < 2) {
      setFeedback({ type: 'err', text: 'يجب أن يتكون اسم المستوى من حرفين على الأقل.' });
      return;
    }
    if (cleanNew === oldLevel) {
      setRenamingLevelKey(null);
      setRenameLevelInput('');
      return;
    }

    setBusy(true);
    setFeedback(null);
    try {
      await renameCohortLevel({
        cohort,
        oldLevel,
        newLevel: cleanNew,
      });
      setRenamingLevelKey(null);
      setRenameLevelInput('');
      if (lecCohortId === cohort.id && lecLevelName === oldLevel) setLecLevelName(cleanNew);
      if (quizCohortId === cohort.id && quizFormLevel === oldLevel) setQuizFormLevel(cleanNew);
      if (lecFilterCohortId === cohort.id && lecFilterLevel === oldLevel) setLecFilterLevel(cleanNew);
      if (quizFilterCohortId === cohort.id && quizFilterLevel === oldLevel) setQuizFilterLevel(cleanNew);

      await Promise.all([refreshCohorts(), refreshLectures()]);
      setFeedback({
        type: 'ok',
        text: `تم تعديل اسم المستوى إلى "${cleanNew}" وربط محاضراته وجدوله بالاسم الجديد.`,
      });
      onDataChanged('cohorts');
      onDataChanged('lectures');
    } catch (err) {
      setFeedback({
        type: 'err',
        text: getFriendlyFirestoreErrorMessage(
          err,
          err instanceof Error ? err.message : 'تعذر تعديل اسم المستوى.'
        ),
      });
    } finally {
      setBusy(false);
    }
  };

  const buildAutoScheduleFromLevelContent = useCallback(
    (cohort: Cohort, levelName: string): { lectureItems: LevelScheduleSlot[]; quizItems: LevelScheduleSlot[] } => {
      const lvlLectures = lectures.filter(
        (l) => l.cohortId === cohort.id && resolveLectureLevel(l, cohort) === levelName
      );
      const lvlLectureIds = new Set(lvlLectures.map((l) => l.id));
      const lvlQuizzes = quizzes.filter(
        (q) => q.cohortId === cohort.id && lvlLectureIds.has(q.lectureId)
      );
      const derived = buildCohortWeeklySchedule(lvlLectures, lvlQuizzes);
      return {
        lectureItems: derived.lectureSchedule.map((item) => ({
          day: item.day,
          label: item.label.replace(/^مادة\s+/, '').trim(),
          time: item.time || '٠٨:٠٠ م',
        })),
        quizItems: derived.quizSchedule.map((item) => ({
          day: item.day,
          label: item.label,
          time: item.time || '٠٩:٠٠ م',
        })),
      };
    },
    [lectures, quizzes]
  );

  const openLevelScheduleModal = (cohort: Cohort, levelName: string) => {
    const saved = levelSchedulesMap[cohort.id]?.[levelName];
    if (saved && (saved.lectureItems.length > 0 || saved.quizItems.length > 0)) {
      setScheduleLectureDraft(saved.lectureItems.map((i) => ({ ...i })));
      setScheduleQuizDraft(saved.quizItems.map((i) => ({ ...i })));
      setSchedulePreviewAutoFilled(false);
    } else {
      const derived = buildAutoScheduleFromLevelContent(cohort, levelName);
      setScheduleLectureDraft(derived.lectureItems);
      setScheduleQuizDraft(derived.quizItems);
      setSchedulePreviewAutoFilled(
        derived.lectureItems.length > 0 || derived.quizItems.length > 0
      );
    }
    setEditingScheduleTarget({ cohort, levelName });
  };

  const handleSaveLevelScheduleModal = async (clearCustom = false) => {
    if (!editingScheduleTarget) return;
    setScheduleSaving(true);
    setFeedback(null);
    try {
      const { cohort, levelName } = editingScheduleTarget;
      const nextCohortMap = await saveCohortLevelSchedule({
        cohort,
        levelName,
        schedule: clearCustom
          ? { lectureItems: [], quizItems: [] }
          : {
              lectureItems: scheduleLectureDraft,
              quizItems: scheduleQuizDraft,
            },
      });
      setLevelSchedulesMap((prev) => ({
        ...prev,
        [cohort.id]: nextCohortMap,
      }));
      setEditingScheduleTarget(null);
      setFeedback({
        type: 'ok',
        text: clearCustom
          ? `تم مسح الجدول المخصص لـ "${levelName}"؛ وسيُبنى تلقائياً من مواعيد محاضراته واختباراته.`
          : `تم حفظ الجدول الأسبوعي لمستوى "${levelName}" (${cohort.name}) بنجاح.`,
      });
      onDataChanged('schedules');
    } catch (err) {
      setFeedback({
        type: 'err',
        text: getFriendlyFirestoreErrorMessage(err, 'تعذر حفظ الجدول الأسبوعي للمستوى.'),
      });
    } finally {
      setScheduleSaving(false);
    }
  };

  const handleAddCohortLevel = async (cohort: Cohort, activateImmediately: boolean) => {
    const rawDraft = (newLevelDrafts[cohort.id] || '').trim();
    if (rawDraft.length < 2) {
      setFeedback({ type: 'err', text: 'اكتب اسم المستوى الجديد أولاً (مثل: المستوى الثاني).' });
      return;
    }
    const existingLevels = getCohortLevels(cohort);
    if (existingLevels.includes(rawDraft)) {
      setFeedback({
        type: 'err',
        text: `المستوى "${rawDraft}" موجود بالفعل داخل "${cohort.name}".`,
      });
      return;
    }

    setBusy(true);
    setFeedback(null);
    try {
      const nextLevels = [...existingLevels, rawDraft];
      const nextActive = activateImmediately ? rawDraft : cohort.termLabel || rawDraft;
      await updateCohortLevels({
        cohort,
        levels: nextLevels,
        activeLevel: nextActive,
      });
      setNewLevelDrafts((prev) => ({ ...prev, [cohort.id]: '' }));
      setFeedback({
        type: 'ok',
        text: activateImmediately
          ? `تمت إضافة "${rawDraft}" وتفعيله كمستوى حالي لطلبة "${cohort.name}". يمكنك الآن إضافة مواده ومحاضراته وجدوله.`
          : `تمت إضافة "${rawDraft}" إلى "${cohort.name}". يمكنك تجهيز محاضراته الآن ثم تفعيله للطلبة لاحقاً.`,
      });
      await refreshCohorts();
      onDataChanged('cohorts');
    } catch (err) {
      setFeedback({
        type: 'err',
        text: getFriendlyFirestoreErrorMessage(err, 'تعذر إضافة المستوى للدفعة.'),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleActivateCohortLevel = async (cohort: Cohort, targetLevel: string) => {
    setBusy(true);
    setFeedback(null);
    try {
      const levels = getCohortLevels(cohort);
      await updateCohortLevels({
        cohort,
        levels,
        activeLevel: targetLevel,
      });
      setConfirmDeleteLevelKey(null);
      setFeedback({
        type: 'ok',
        text: `تم تحويل طلبة "${cohort.name}" إلى "${targetLevel}". أضف الآن مواد ومحاضرات وجدول هذا المستوى.`,
      });
      await refreshCohorts();
      onDataChanged('cohorts');
    } catch (err) {
      setFeedback({
        type: 'err',
        text: getFriendlyFirestoreErrorMessage(err, 'تعذر تفعيل المستوى المختار.'),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteCohortLevel = async (cohort: Cohort, targetLevel: string) => {
    const levels = getCohortLevels(cohort);
    if (levels.length <= 1 || targetLevel === cohort.termLabel) {
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const remaining = levels.filter((l) => l !== targetLevel);
      await updateCohortLevels({
        cohort,
        levels: remaining,
        activeLevel: cohort.termLabel,
      });
      setConfirmDeleteLevelKey(null);
      setFeedback({ type: 'ok', text: `تم حذف "${targetLevel}" من مستويات "${cohort.name}".` });
      await refreshCohorts();
      onDataChanged('cohorts');
    } catch (err) {
      setFeedback({
        type: 'err',
        text: getFriendlyFirestoreErrorMessage(err, 'تعذر حذف المستوى.'),
      });
    } finally {
      setBusy(false);
    }
  };

  // --- Lecture Handlers ---
  const getNextOrderForSubject = useCallback(
    (
      cohortId: string,
      subject: SubjectName,
      levelName?: string,
      sourceLectures = lectures
    ): number => {
      const targetCId = cohortId || cohorts[0]?.id || '';
      const cohortObj = cohorts.find((c) => c.id === targetCId) || null;
      const targetLvl = levelName || cohortObj?.termLabel || '';
      const maxOrder = sourceLectures
        .filter((l) => {
          if (l.cohortId !== targetCId || l.subject !== subject) return false;
          if (!targetLvl) return true;
          return resolveLectureLevel(l, cohortObj) === targetLvl;
        })
        .reduce((max, l) => Math.max(max, l.orderIndex || 0), 0);
      return maxOrder + 1;
    },
    [lectures, cohorts]
  );

  const resetLectureForm = (
    overrideLectures?: Lecture[],
    nextCohortId?: string,
    nextSubject?: SubjectName,
    nextLevelName?: string
  ) => {
    const targetCId = nextCohortId || lecCohortId || cohorts[0]?.id || '';
    const targetCohortObj = cohorts.find((c) => c.id === targetCId) || null;
    const targetLvl = nextLevelName || lecLevelName || targetCohortObj?.termLabel || '';
    const targetSubj = nextSubject || 'العقيدة';
    setEditingLectureId(undefined);
    setLecTitle('');
    setLecSubject(targetSubj);
    if (targetLvl) setLecLevelName(targetLvl);
    setLecLecturer('');
    setLecOrder(getNextOrderForSubject(targetCId, targetSubj, targetLvl, overrideLectures || lectures));
    setLecReleaseLocal(toLocalDateTimeInput(new Date().toISOString()));
    setLecDuration(45);
    setLecVideoUrl('');
    setLecAudioUrl('');
    setLecPublished(true);
    setLecNotifyStudents(true);
    setLecMaterials([{ title: '', type: 'pdf', url: '' }]);
  };

  const handleSaveLecture = async (e: FormEvent) => {
    e.preventDefault();
    const targetCohortId = lecCohortId || cohorts[0]?.id;
    if (!targetCohortId) {
      setFeedback({ type: 'err', text: 'أنشئ دفعة أولاً قبل إضافة المحاضرات.' });
      return;
    }
    const targetCohortObj = cohorts.find((c) => c.id === targetCohortId) || null;
    const availableLevels = getCohortLevels(targetCohortObj);
    const resolvedLevel = availableLevels.includes(lecLevelName)
      ? lecLevelName
      : targetCohortObj?.termLabel || availableLevels[0] || '';

    setBusy(true);
    setFeedback(null);
    try {
      const savedLecture = await saveLecture({
        id: editingLectureId,
        cohortId: targetCohortId,
        levelName: resolvedLevel,
        title: lecTitle,
        subject: lecSubject,
        lecturerName: lecLecturer,
        orderIndex: Number(lecOrder) || 1,
        releaseAt: fromLocalDateTimeInput(lecReleaseLocal),
        durationMinutes: Number(lecDuration) || 45,
        videoUrl: normalizeExternalUrl(lecVideoUrl),
        audioUrl: normalizeExternalUrl(lecAudioUrl),
        summary: '',
        materials: lecMaterials.map((m) => ({
          ...m,
          url: normalizeExternalUrl(m.url),
        })),
        isPublished: lecPublished,
        notifyStudents: lecPublished ? lecNotifyStudents : false,
      });
      setFeedback({
        type: 'ok',
        text: editingLectureId
          ? 'تم تحديث المحاضرة.'
          : lecPublished && !lecNotifyStudents
          ? 'تمت إضافة ونشر المحاضرة بدون إرسال إشعار للطلبة.'
          : 'تمت إضافة المحاضرة والمرفقات العلمية.',
      });
      const nextLectures = [...lectures.filter((l) => l.id !== savedLecture.id), savedLecture].sort(
        (a, b) => a.orderIndex - b.orderIndex || a.releaseAt.localeCompare(b.releaseAt)
      );
      setLectures(nextLectures);
      resetLectureForm(nextLectures, targetCohortId, lecSubject, resolvedLevel);
      onDataChanged('lectures');
      if (savedLecture.isPublished && savedLecture.notifyStudents !== false) {
        void dispatchLectureNotificationIfDue(savedLecture)
          .then((pushRes) => {
            if (pushRes.dispatched && pushRes.sentCount > 0) {
              setFeedback({
                type: 'ok',
                text: `${editingLectureId ? 'تم تحديث المحاضرة' : 'تمت إضافة المحاضرة والمرفقات العلمية'}، وتم إرسال إشعارها فوراً إلى ${pushRes.sentCount} جهاز مفعّل.`,
              });
            }
          })
          .catch(() => {});
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: getFriendlyFirestoreErrorMessage(err, 'تعذر حفظ المحاضرة. تأكد من جميع الحقول.'),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleExcelFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setExcelFileName(file.name);
    setFeedback(null);
    try {
      const XLSX = await import('xlsx');
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array' });
      const firstSheetName = workbook.SheetNames[0];
      if (!firstSheetName) {
        setFeedback({ type: 'err', text: 'ملف الإكسل فارغ.' });
        return;
      }
      const sheet = workbook.Sheets[firstSheetName];
      const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });
      if (rows.length === 0) {
        setFeedback({ type: 'err', text: 'لا توجد بيانات داخل ملف الإكسل.' });
        return;
      }

      let nameIdx = -1;
      let emailIdx = -1;
      let phoneIdx = -1;
      let passIdx = -1;
      let startRow = 0;
      const firstRow = (rows[0] || []).map((c) => String(c || '').trim().toLowerCase());
      firstRow.forEach((cell, idx) => {
        if (
          nameIdx === -1 &&
          (cell.includes('اسم') ||
            cell.includes('الاسم') ||
            cell.includes('name') ||
            cell.includes('student') ||
            cell.includes('طالب'))
        ) {
          nameIdx = idx;
        }
        if (
          emailIdx === -1 &&
          (cell.includes('ايميل') ||
            cell.includes('إيميل') ||
            cell.includes('بريد') ||
            cell.includes('email') ||
            cell.includes('mail') ||
            cell.includes('gmail'))
        ) {
          emailIdx = idx;
        }
        if (
          passIdx === -1 &&
          (cell.includes('كلمة') ||
            cell.includes('مرور') ||
            cell.includes('سري') ||
            cell.includes('باسورد') ||
            cell.includes('pass') ||
            cell.includes('pin'))
        ) {
          passIdx = idx;
        }
        if (
          phoneIdx === -1 &&
          idx !== passIdx &&
          idx !== emailIdx &&
          (cell.includes('هاتف') ||
            cell.includes('تليفون') ||
            cell.includes('موبايل') ||
            cell.includes('جوال') ||
            cell.includes('واتس') ||
            cell.includes('رقم') ||
            cell.includes('phone') ||
            cell.includes('mobile') ||
            cell.includes('tel') ||
            cell.includes('whatsapp'))
        ) {
          phoneIdx = idx;
        }
      });
      if (nameIdx !== -1 || emailIdx !== -1 || phoneIdx !== -1 || passIdx !== -1) {
        startRow = 1;
      }

      const emailRegex = /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/i;
      const phoneFallbackRegex = /^\+?[0-9٠-٩][0-9٠-٩\s\-()]{7,19}$/;
      const valid: Array<{ fullName: string; email: string; phone?: string; password?: string }> = [];
      let invalid = 0;

      for (let r = startRow; r < rows.length; r++) {
        const row = rows[r] || [];
        const cells = row.map((c) => String(c || '').trim());
        if (cells.every((c) => !c)) continue;

        let detectedEmail = emailIdx !== -1 ? cells[emailIdx] || '' : '';
        if (!detectedEmail || !emailRegex.test(detectedEmail)) {
          detectedEmail = cells.find((c) => emailRegex.test(c)) || '';
        }

        let detectedPhone = phoneIdx !== -1 ? (cells[phoneIdx] || '').trim() : '';
        if (!detectedPhone) {
          detectedPhone =
            cells.find(
              (c, cIdx) =>
                cIdx !== emailIdx &&
                cIdx !== nameIdx &&
                cIdx !== passIdx &&
                phoneFallbackRegex.test(c)
            ) || '';
        }
        const normalizedPhone = detectedPhone
          .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
          .trim()
          .slice(0, FIELD_LIMITS.phoneMax);

        let detectedName = nameIdx !== -1 ? cells[nameIdx] || '' : '';
        if (!detectedName || emailRegex.test(detectedName)) {
          detectedName =
            cells.find(
              (c) =>
                c &&
                c !== detectedEmail &&
                c !== detectedPhone &&
                !emailRegex.test(c) &&
                !phoneFallbackRegex.test(c)
            ) || '';
        }

        const detectedPass = passIdx !== -1 ? (cells[passIdx] || '').trim() : '';

        if (emailRegex.test(sanitizeEmailInput(detectedEmail)) && detectedName.length >= 2) {
          valid.push({
            fullName: detectedName,
            email: sanitizeEmailInput(detectedEmail).toLowerCase(),
            phone: normalizedPhone || undefined,
            password: detectedPass.length >= 6 ? detectedPass : undefined,
          });
        } else {
          invalid += 1;
        }
      }

      setParsedExcelRows(valid);
      setExcelInvalidCount(invalid);
      if (valid.length === 0) {
        setFeedback({
          type: 'err',
          text: 'لم يتم العثور على صفوف صالحة تحتوي على الاسم والبريد الإلكتروني داخل الملف.',
        });
      }
    } catch {
      setFeedback({
        type: 'err',
        text: 'تعذر قراءة الملف. تأكد من رفع ملف بصيغة .xlsx أو .xls أو .csv.',
      });
    }
  };

  const handleConfirmExcelImport = async () => {
    const targetCohort = cohorts.find((c) => c.id === (importCohortId || cohorts[0]?.id));
    if (!targetCohort) {
      setFeedback({ type: 'err', text: 'يرجى إنشاء واختيار الدفعة المستهدفة أولاً.' });
      return;
    }
    if (parsedExcelRows.length === 0) {
      setFeedback({ type: 'err', text: 'ارفع ملف إكسل يحتوي على أسماء وبريد الطلبة أولاً.' });
      return;
    }

    setBusy(true);
    setFeedback(null);
    setExcelImportProgress({ processed: 0, total: parsedExcelRows.length });
    try {
      const res = await bulkImportPreEnrolledStudents({
        cohortId: targetCohort.id,
        cohortName: targetCohort.name,
        rows: parsedExcelRows,
        onProgress: (progress) => setExcelImportProgress(progress),
      });
      setFeedback({
        type: 'ok',
        text: `تم تسجيل ${res.importedCount} طالب في "${targetCohort.name}" بكلمة المرور الافتراضية (123456).${
          res.skippedCount > 0 ? ` تم تجاوز ${res.skippedCount} صف غير مكتمل.` : ''
        }`,
      });
      setParsedExcelRows([]);
      setExcelInvalidCount(0);
      setExcelFileName('');
      const importedIds = new Set(res.importedEntries.map((entry) => entry.id));
      setPreEnrolledList((prev) => [
        ...prev.filter((p) => !importedIds.has(p.id)),
        ...res.importedEntries,
      ]);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: getFriendlyFirestoreErrorMessage(
          err,
          'تعذر استيراد بيانات الطلبة. يرجى المحاولة مرة أخرى.'
        ),
      });
    } finally {
      setExcelImportProgress(null);
      setBusy(false);
    }
  };

  const handleAddSingleStudent = async (e: FormEvent) => {
    e.preventDefault();
    const targetCohort = cohorts.find((c) => c.id === (importCohortId || cohorts[0]?.id));
    if (!targetCohort) {
      setFeedback({ type: 'err', text: 'يرجى إنشاء واختيار الدفعة المستهدفة أولاً.' });
      return;
    }
    const cleanName = singleStudentName.trim();
    const cleanEmail = sanitizeEmailInput(singleStudentEmail).toLowerCase();
    const cleanPass = singleStudentPassword.trim() || '123456';
    const emailRegex = /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/i;
    if (cleanName.length < 2 || !emailRegex.test(cleanEmail)) {
      setFeedback({ type: 'err', text: 'يرجى إدخال اسم الطالب وبريده الإلكتروني بصورة صحيحة.' });
      return;
    }
    if (cleanPass.length < 6) {
      setFeedback({
        type: 'err',
        text: 'يجب أن تتكون كلمة المرور المسجلة للطالب من ٦ خانات على الأقل.',
      });
      return;
    }

    setBusy(true);
    setFeedback(null);
    try {
      const res = await bulkImportPreEnrolledStudents({
        cohortId: targetCohort.id,
        cohortName: targetCohort.name,
        rows: [
          {
            fullName: cleanName,
            email: cleanEmail,
            phone: singleStudentPhone.trim() || undefined,
            password: cleanPass,
            mustChangePassword: singleStudentMustChange,
          },
        ],
      });
      setSingleStudentName('');
      setSingleStudentEmail('');
      setSingleStudentPhone('');
      setSingleStudentPassword('123456');
      setSingleStudentMustChange(true);
      setFeedback({
        type: 'ok',
        text: `تم إدراج الطالب "${cleanName}" في "${targetCohort.name}" بكلمة المرور المحددة في قاعدة البيانات.`,
      });
      if (res.importedEntries.length > 0) {
        const importedIds = new Set(res.importedEntries.map((entry) => entry.id));
        setPreEnrolledList((prev) => [
          ...prev.filter((p) => !importedIds.has(p.id)),
          ...res.importedEntries,
        ]);
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: getFriendlyFirestoreErrorMessage(
          err,
          'تعذر تسجيل بيانات الطالب. يرجى المحاولة مرة أخرى.'
        ),
      });
    } finally {
      setBusy(false);
    }
  };

  // --- Quiz Handlers ---
  const resetQuizForm = () => {
    setEditingQuizId(undefined);
    setQuizInstructions('أجب عن جميع الأسئلة قبل انتهاء الوقت المحدد.');
    setQuizOpenLocal(toLocalDateTimeInput(new Date().toISOString()));
    setQuizCloseLocal(toLocalDateTimeInput(new Date(Date.now() + 2 * 86_400_000).toISOString()));
    setQuizDuration(20);
    setQuizPublished(true);
    setQuizNotifyStudents(true);
    setQuizMode('questions');
    setQuizExternalUrl('');
    setQuizQuestions([{ prompt: '', options: ['', '', '', ''], correctIndex: 0 }]);
    setWordFileName('');
    setWordImportInfo(null);
  };

  const handleQuizWordFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setWordFileName(file.name);
    setWordImporting(true);
    setWordImportInfo(null);
    setFeedback(null);
    try {
      const parsed = await parseQuizFromWordFile(file);
      if (parsed.questions.length === 0) {
        setFeedback({
          type: 'err',
          text: 'لم يتم التعرف على أسئلة داخل الملف. تأكد من ترقيم الأسئلة (1. ثم الخيارات أ. ب. ج. د. أو صح/خطأ) ووجود نص قابل للقراءة.',
        });
        return;
      }
      setQuizQuestions(parsed.questions);
      setWordImportInfo({
        count: parsed.questions.length,
        autoAnswers: parsed.autoDetectedAnswersCount,
        warnings: parsed.warnings,
      });
      setFeedback({
        type: 'ok',
        text: `تم استخراج ${parsed.questions.length} سؤالاً من الملف وتعبئتها بالأسفل. راجعها ثم اضغط "${
          editingQuizId ? 'حفظ تعديلات الاختبار' : 'اعتماد ونشر الاختبار'
        }".`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text:
          err instanceof Error
            ? err.message
            : 'تعذر قراءة الملف. تأكد من رفع ملف بصيغة .docx أو .pdf أو .txt.',
      });
    } finally {
      setWordImporting(false);
      e.target.value = '';
    }
  };

  const handleSaveQuiz = async (e: FormEvent) => {
    e.preventDefault();
    const targetCohort = quizCohortId || cohorts[0]?.id;
    const cohortLectures = lectures.filter((l) => l.cohortId === targetCohort);
    const subjectScopedLectures =
      quizFormSubject === 'all'
        ? cohortLectures
        : cohortLectures.filter((l) => l.subject === quizFormSubject);
    const targetLecture =
      cohortLectures.find((l) => l.id === quizLectureId) ||
      subjectScopedLectures[0] ||
      cohortLectures[0];
    if (!targetCohort || !targetLecture) {
      setFeedback({ type: 'err', text: 'اختر دفعة ومحاضرة مرتبطة بالاختبار أولاً.' });
      return;
    }
    let normalizedExternalUrl = '';
    let preparedQuestions: QuizQuestion[] = [];
    if (quizMode === 'link') {
      normalizedExternalUrl = normalizeExternalUrl(quizExternalUrl);
      if (!normalizedExternalUrl || !isSafeHttpUrl(normalizedExternalUrl)) {
        setFeedback({
          type: 'err',
          text: 'يرجى إدخال رابط صحيح يبدأ بـ https:// أو http:// للاختبار الخارجي.',
        });
        return;
      }
    } else {
      const validQuestions = quizQuestions.filter(
        (q) => q.prompt.trim().length >= 2 && q.options.filter((o) => o.trim()).length >= 2
      );
      if (validQuestions.length === 0) {
        setFeedback({ type: 'err', text: 'أضف سؤالاً واحداً على الأقل مع خيارين للإجابة أو اختر وضع رابط اختبار خارجي.' });
        return;
      }
      preparedQuestions = validQuestions.map((q) => ({
        prompt: q.prompt,
        options: q.options.filter((o) => o.trim()),
        correctIndex: Math.min(q.correctIndex, q.options.filter((o) => o.trim()).length - 1),
      }));
    }

    const derivedQuizTitle = `اختبار ${targetLecture.subject} — ${targetLecture.title}`.slice(
      0,
      FIELD_LIMITS.quizTitleMax
    );

    setBusy(true);
    setFeedback(null);
    try {
      const savedQuiz = await saveQuiz({
        id: editingQuizId,
        cohortId: targetCohort,
        lectureId: targetLecture.id,
        lectureTitle: targetLecture.title,
        title: derivedQuizTitle,
        instructions: quizInstructions,
        openAt: fromLocalDateTimeInput(quizOpenLocal),
        closeAt: fromLocalDateTimeInput(quizCloseLocal),
        durationMinutes: Number(quizDuration) || 20,
        passingScore: 0,
        questions: preparedQuestions,
        externalUrl: quizMode === 'link' ? normalizedExternalUrl : undefined,
        isPublished: quizPublished,
        notifyStudents: quizPublished ? quizNotifyStudents : false,
      });
      setFeedback({
        type: 'ok',
        text: editingQuizId
          ? 'تم تحديث الاختبار.'
          : quizPublished && !quizNotifyStudents
          ? 'تم نشر الاختبار بدون إرسال إشعار للطلبة.'
          : 'تم إنشاء الاختبار المجدول.',
      });
      setQuizzes((prev) => [...prev.filter((q) => q.id !== savedQuiz.id), savedQuiz]);
      resetQuizForm();
      onDataChanged('quizzes');
      if (savedQuiz.isPublished && savedQuiz.notifyStudents !== false) {
        void dispatchQuizNotificationIfDue(savedQuiz)
          .then((pushRes) => {
            if (pushRes.dispatched && pushRes.sentCount > 0) {
              setFeedback({
                type: 'ok',
                text: `${editingQuizId ? 'تم تحديث الاختبار' : 'تم إنشاء الاختبار المجدول'}، وتم إرسال إشعاره فوراً إلى ${pushRes.sentCount} جهاز مفعّل.`,
              });
            }
          })
          .catch(() => {});
      }
    } catch (err: unknown) {
      const raw = err instanceof Error ? err.message : '';
      if (raw.includes('موعد إغلاق الاختبار')) {
        setFeedback({ type: 'err', text: 'يجب أن يكون موعد إغلاق الاختبار بعد موعد الفتح.' });
      } else {
        setFeedback({
          type: 'err',
          text: getFriendlyFirestoreErrorMessage(
            err,
            'تعذر حفظ الاختبار. تأكد من مواعيد الفتح والإغلاق وصحة الأسئلة.'
          ),
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const cohortById = useMemo(() => new Map(cohorts.map((c) => [c.id, c])), [cohorts]);
  const cohortMap = new Map(cohorts.map((c) => [c.id, c.name]));

  const adminRecordByEmail = useMemo(() => {
    const map = new Map<string, AdminRecord>();
    adminRecords.forEach((rec) => {
      if (rec.email) {
        map.set(rec.email.trim().toLowerCase(), rec);
      }
    });
    return map;
  }, [adminRecords]);

  const primaryAdminRecord = useMemo(() => {
    const uid = auth.currentUser?.uid;
    return (
      adminRecords.find((r) => r.uid === uid || r.id === uid) ||
      adminRecordByEmail.get(BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()) ||
      null
    );
  }, [adminRecords, adminRecordByEmail]);

  const primaryAdminDisplayName = useMemo(() => {
    const raw = (primaryAdminRecord?.name || '').trim();
    return raw && raw !== 'مشرف الأكاديمية' ? raw : '';
  }, [primaryAdminRecord]);

  const lectureById = useMemo(() => {
    const map = new Map<string, Lecture>();
    lectures.forEach((l) => map.set(l.id, l));
    return map;
  }, [lectures]);

  const activeLecCohortId = lecCohortId || cohorts[0]?.id || '';
  const selectedLecCohort = cohortById.get(activeLecCohortId) || null;
  const lecCohortLevels = useMemo(
    () => getCohortLevels(selectedLecCohort),
    [selectedLecCohort]
  );
  const effectiveLecLevel = lecCohortLevels.includes(lecLevelName)
    ? lecLevelName
    : selectedLecCohort?.termLabel || lecCohortLevels[0] || '';

  const activeQuizCohortId = quizCohortId || cohorts[0]?.id || '';
  const selectedQuizCohort = cohortById.get(activeQuizCohortId) || null;
  const quizCohortLevels = useMemo(
    () => getCohortLevels(selectedQuizCohort),
    [selectedQuizCohort]
  );
  const effectiveQuizFormLevel = quizCohortLevels.includes(quizFormLevel)
    ? quizFormLevel
    : selectedQuizCohort?.termLabel || quizCohortLevels[0] || '';

  const quizCohortLectures = useMemo(() => {
    return lectures
      .filter((l) => {
        if (l.cohortId !== activeQuizCohortId) return false;
        if (quizCohortLevels.length > 1 && effectiveQuizFormLevel) {
          return resolveLectureLevel(l, selectedQuizCohort) === effectiveQuizFormLevel;
        }
        return true;
      })
      .sort((a, b) => a.orderIndex - b.orderIndex || a.releaseAt.localeCompare(b.releaseAt));
  }, [lectures, activeQuizCohortId, quizCohortLevels.length, effectiveQuizFormLevel, selectedQuizCohort]);

  const quizSubjectStats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const lec of quizCohortLectures) {
      counts.set(lec.subject, (counts.get(lec.subject) || 0) + 1);
    }
    const ordered: Array<{ subject: string; count: number }> = [];
    for (const subj of SUBJECT_OPTIONS) {
      const c = counts.get(subj);
      if (c) ordered.push({ subject: subj, count: c });
    }
    counts.forEach((c, subj) => {
      if (!ordered.some((o) => o.subject === subj)) {
        ordered.push({ subject: subj, count: c });
      }
    });
    return ordered;
  }, [quizCohortLectures]);

  const quizFilteredFormLectures = useMemo(() => {
    if (quizFormSubject === 'all') return quizCohortLectures;
    const matches = quizCohortLectures.filter((l) => l.subject === quizFormSubject);
    return matches.length > 0 ? matches : quizCohortLectures;
  }, [quizCohortLectures, quizFormSubject]);

  const lecFilterCohortLevels = useMemo(() => {
    if (lecFilterCohortId === 'all') return [];
    return getCohortLevels(cohortById.get(lecFilterCohortId) || null);
  }, [lecFilterCohortId, cohortById]);

  const quizFilterCohortLevels = useMemo(() => {
    if (quizFilterCohortId === 'all') return [];
    return getCohortLevels(cohortById.get(quizFilterCohortId) || null);
  }, [quizFilterCohortId, cohortById]);

  const filteredAdminLectures = useMemo(() => {
    const q = lecFilterSearch.trim().toLowerCase();
    return lectures.filter((lec) => {
      if (lecFilterCohortId !== 'all' && lec.cohortId !== lecFilterCohortId) return false;
      if (
        lecFilterCohortId !== 'all' &&
        lecFilterLevel !== 'all' &&
        lecFilterCohortLevels.length > 1
      ) {
        const cObj = cohortById.get(lec.cohortId) || null;
        if (resolveLectureLevel(lec, cObj) !== lecFilterLevel) return false;
      }
      if (lecFilterSubject !== 'all' && lec.subject !== lecFilterSubject) return false;
      if (lecFilterDate) {
        const localDate = toLocalDateTimeInput(lec.releaseAt).slice(0, 10);
        if (localDate !== lecFilterDate) return false;
      }
      if (q) {
        const hit =
          lec.title.toLowerCase().includes(q) ||
          lec.lecturerName.toLowerCase().includes(q) ||
          lec.subject.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [
    lectures,
    cohortById,
    lecFilterCohortId,
    lecFilterLevel,
    lecFilterCohortLevels.length,
    lecFilterSubject,
    lecFilterDate,
    lecFilterSearch,
  ]);

  const filteredAdminQuizzes = useMemo(() => {
    const q = quizFilterSearch.trim().toLowerCase();
    return quizzes.filter((quiz) => {
      if (quizFilterCohortId !== 'all' && quiz.cohortId !== quizFilterCohortId) return false;
      const linkedLec = lectureById.get(quiz.lectureId);
      if (
        quizFilterCohortId !== 'all' &&
        quizFilterLevel !== 'all' &&
        quizFilterCohortLevels.length > 1
      ) {
        const cObj = cohortById.get(quiz.cohortId) || null;
        if (resolveLectureLevel(linkedLec, cObj) !== quizFilterLevel) return false;
      }
      const quizSubject = linkedLec?.subject || '';
      if (quizFilterSubject !== 'all' && quizSubject !== quizFilterSubject) return false;
      if (quizFilterDate) {
        const openDate = toLocalDateTimeInput(quiz.openAt).slice(0, 10);
        const closeDate = toLocalDateTimeInput(quiz.closeAt).slice(0, 10);
        if (openDate !== quizFilterDate && closeDate !== quizFilterDate) return false;
      }
      if (q) {
        const hit =
          quiz.title.toLowerCase().includes(q) ||
          quiz.lectureTitle.toLowerCase().includes(q) ||
          quizSubject.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [
    quizzes,
    lectureById,
    cohortById,
    quizFilterCohortId,
    quizFilterLevel,
    quizFilterCohortLevels.length,
    quizFilterSubject,
    quizFilterDate,
    quizFilterSearch,
  ]);

  const unifiedStudents = useMemo<UnifiedStudentRow[]>(() => {
    const byEmail = new Map<string, UnifiedStudentRow>();

    for (const st of students) {
      const normEmail = st.email.trim().toLowerCase();
      byEmail.set(normEmail, {
        key: `st_${st.id}`,
        uid: st.uid || st.id,
        studentDocId: st.id,
        studentNumber: st.studentNumber,
        fullName: st.fullName,
        email: st.email,
        phone: st.phone || '',
        cohortId: st.cohortId,
        cohortName: cohortMap.get(st.cohortId) || st.cohortName || st.cohortId,
        status: st.status === 'suspended' ? 'suspended' : 'active',
        isActivated: true,
      });
    }

    for (const entry of preEnrolledList) {
      const normEmail = entry.email.trim().toLowerCase();
      const existing = byEmail.get(normEmail);
      if (existing) {
        existing.preEnrolledId = entry.id;
        if (!existing.phone && entry.phone) {
          existing.phone = entry.phone;
        }
        if (!existing.studentNumber && entry.studentNumber) {
          existing.studentNumber = entry.studentNumber;
        }
        continue;
      }
      byEmail.set(normEmail, {
        key: `pre_${entry.id}`,
        preEnrolledId: entry.id,
        studentNumber: entry.studentNumber,
        fullName: entry.fullName,
        email: entry.email,
        phone: entry.phone || '',
        cohortId: entry.cohortId,
        cohortName: cohortMap.get(entry.cohortId) || entry.cohortName || entry.cohortId,
        status: entry.status === 'claimed' ? 'active' : 'pending',
        isActivated: entry.status === 'claimed',
      });
    }

    return Array.from(byEmail.values()).sort((a, b) => {
      const na = a.studentNumber;
      const nb = b.studentNumber;
      if (na && nb && na !== nb) return na - nb;
      if (na && !nb) return -1;
      if (!na && nb) return 1;
      return compareArabicNames(a.fullName, b.fullName);
    });
  }, [students, preEnrolledList, cohorts]);

  const filteredUnifiedStudents = useMemo(() => {
    const q = studentRosterSearch.trim().toLowerCase();
    const normalizedQuery = normalizeArabicNameForSort(studentRosterSearch);
    return unifiedStudents.filter((row) => {
      if (studentRosterCohortFilter !== 'all' && row.cohortId !== studentRosterCohortFilter) {
        return false;
      }
      if (!q) return true;
      return (
        normalizeArabicNameForSort(row.fullName).includes(normalizedQuery) ||
        row.email.toLowerCase().includes(q) ||
        (row.phone || '').toLowerCase().includes(q) ||
        String(row.studentNumber || '').includes(q) ||
        normalizeArabicNameForSort(row.cohortName).includes(normalizedQuery)
      );
    });
  }, [unifiedStudents, studentRosterCohortFilter, studentRosterSearch]);

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-8 py-8 space-y-8">
      {/* Header */}
      <section className="bg-white border border-[#E8DFC8] rounded-xl p-6 sm:p-8">
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-[#9E6B0D]">
            {isSupervisor ? 'لوحة مشرف المتابعة — أكاديمية زلفى' : 'لوحة إشراف أكاديمية زلفى'}
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#082E23]">
            {isSupervisor ? 'متابعة الطلاب المخصصين ونتائجهم' : 'إدارة الدفعات والمحاضرات والاختبارات'}
          </h1>
          <p className="text-sm text-slate-600">
            {isSupervisor
              ? supervisorRangeLabel
              : 'أنشئ الدفعات، سجّل الطلبة، حدد أيام نزول المحاضرات المسجلة والمرفقات، واضبط أوقات فتح وإغلاق الاختبارات.'}
          </p>
        </div>
      </section>

      {feedback && (
        <div
          className={`p-4 rounded-xl border text-sm ${
            feedback.type === 'ok'
              ? 'bg-[#F5EFE0] border-[#C89020]/50 text-[#0F5A45] font-medium'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Segmented Admin Tabs */}
      <div className="flex items-center gap-1 p-1 bg-[#F5EFE0] border border-[#E8DFC8] rounded-lg w-fit max-w-full overflow-x-auto">
        {isPrimaryAdmin && (
          <>
            <button
              type="button"
              onClick={() => setTab('cohorts')}
              className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                tab === 'cohorts' ? 'bg-white text-[#0F5A45] shadow-sm' : 'text-slate-600 hover:text-[#082E23]'
              }`}
            >
              <Users className="w-4 h-4" />
              <span>الدفعات ({cohorts.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('lectures')}
              className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                tab === 'lectures' ? 'bg-white text-[#0F5A45] shadow-sm' : 'text-slate-600 hover:text-[#082E23]'
              }`}
            >
              <BookOpen className="w-4 h-4" />
              <span>المحاضرات والمرفقات ({lectures.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('quizzes')}
              className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                tab === 'quizzes' ? 'bg-white text-[#0F5A45] shadow-sm' : 'text-slate-600 hover:text-[#082E23]'
              }`}
            >
              <CalendarClock className="w-4 h-4" />
              <span>الاختبارات ({quizzes.length})</span>
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => setTab('students')}
          className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
            tab === 'students' ? 'bg-white text-[#0F5A45] shadow-sm' : 'text-slate-600 hover:text-[#082E23]'
          }`}
        >
          <UserPlus className="w-4 h-4" />
          <span>الطلبة{studentsLoaded ? ` (${unifiedStudents.length})` : ''}</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('results')}
          className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
            tab === 'results' ? 'bg-white text-[#0F5A45] shadow-sm' : 'text-slate-600 hover:text-[#082E23]'
          }`}
        >
          <BarChart3 className="w-4 h-4" />
          <span>نتائج الاختبارات{studentsLoaded ? ` (${submissions.length})` : ''}</span>
        </button>
        {isPrimaryAdmin && (
          <button
            type="button"
            onClick={() => setTab('notifications')}
            className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
              tab === 'notifications'
                ? 'bg-white text-[#0F5A45] shadow-sm'
                : 'text-slate-600 hover:text-[#082E23]'
            }`}
          >
            <Bell className="w-4 h-4" />
            <span>الإشعارات</span>
          </button>
        )}
        {isBootstrappedOwner && (
          <button
            type="button"
            onClick={() => setTab('admins')}
            className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
              tab === 'admins' ? 'bg-white text-[#0F5A45] shadow-sm' : 'text-slate-600 hover:text-[#082E23]'
            }`}
          >
            <ShieldCheck className="w-4 h-4" />
            <span>المشرفون والإعدادات ({adminEmails.length + 1})</span>
          </button>
        )}
      </div>

      {loading ? (
        <div className="bg-white border border-[#E8DFC8] rounded-xl p-10 text-center text-sm text-slate-500">
          جارٍ تحميل بيانات الأكاديمية...
        </div>
      ) : (
        <>
          {/* TAB 1: COHORTS */}
          {tab === 'cohorts' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
              <form
                onSubmit={handleSaveCohort}
                className="lg:col-span-5 bg-white border border-[#E8DFC8] rounded-xl p-6 space-y-4"
              >
                <div className="flex items-center justify-between">
                  <h2 className="text-xl font-bold text-[#082E23]">
                    {editingCohortId ? 'تعديل الدفعة' : 'إضافة دفعة جديدة'}
                  </h2>
                  {editingCohortId && (
                    <button
                      type="button"
                      onClick={resetCohortForm}
                      className="text-xs text-slate-500 hover:text-[#0F5A45] cursor-pointer"
                    >
                      إلغاء التعديل
                    </button>
                  )}
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">اسم الدفعة</label>
                  <input
                    type="text"
                    value={cohortName}
                    onChange={(e) => setCohortName(e.target.value)}
                    placeholder="مثال: الدفعة السادسة عشر — أكاديمية زلفى"
                    className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">
                    {editingCohortId ? 'المستوى الحالي النشط للدفعة' : 'المستوى الابتدائي للدفعة'}
                  </label>
                  <input
                    type="text"
                    value={cohortTerm}
                    onChange={(e) => setCohortTerm(e.target.value)}
                    placeholder="مثال: المستوى التمهيدي — ١٤٤٨ هـ"
                    className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">وصف الدفعة</label>
                  <textarea
                    rows={3}
                    value={cohortDesc}
                    onChange={(e) => setCohortDesc(e.target.value)}
                    placeholder="نبذة مختصرة عن الدفعة"
                    className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                  />
                </div>

                <div className="flex items-center gap-6 pt-1 text-xs font-medium text-slate-700">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={cohortActive}
                      onChange={(e) => setCohortActive(e.target.checked)}
                    />
                    <span>دفعة نشطة (متاحة للتسجيل)</span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={cohortRequiresCode}
                      onChange={(e) => setCohortRequiresCode(e.target.checked)}
                    />
                    <span>تتطلب كود انضمام</span>
                  </label>
                </div>

                {cohortRequiresCode && (
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">
                      كود الانضمام للدفعة{' '}
                      {editingCohortId ? '(اتركه فارغاً للإبقاء على الكود الحالي)' : ''}
                    </label>
                    <input
                      type="text"
                      value={cohortCodePlain}
                      onChange={(e) => setCohortCodePlain(e.target.value)}
                      placeholder="مثال: ZULFI-404"
                      className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm font-mono"
                      required={!editingCohortId}
                    />
                  </div>
                )}

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full py-2.5 px-5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer"
                >
                  {editingCohortId ? 'حفظ التعديلات' : 'إنشاء الدفعة'}
                </button>
              </form>

              <div className="lg:col-span-7 space-y-6">
                <div className="bg-white border border-[#E8DFC8] rounded-xl divide-y divide-[#E8DFC8]">
                  {cohorts.length === 0 ? (
                    <p className="p-8 text-center text-sm text-slate-500">
                      لا توجد دفعات بعد. أنشئ دفعة جديدة من النموذج المجاور.
                    </p>
                  ) : (
                    cohorts.map((cohort) => {
                      const cohortLevels = getCohortLevels(cohort);
                      const levelDraft = newLevelDrafts[cohort.id] || '';
                      return (
                        <div key={cohort.id} className="p-5 space-y-4">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                                <span className="font-semibold text-[#9E6B0D]">
                                  المستوى الحالي: {cohort.termLabel}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span
                                  className={
                                    cohort.isActive ? 'text-[#0F5A45] font-medium' : 'text-slate-400'
                                  }
                                >
                                  {cohort.isActive ? 'نشطة' : 'مؤرشفة'}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span>{cohort.requiresCode ? 'بكود انضمام' : 'تسجيل مفتوح'}</span>
                              </div>
                              <h3 className="text-base font-bold text-[#082E23]">{cohort.name}</h3>
                              {cohort.description && (
                                <p className="text-xs text-slate-600">{cohort.description}</p>
                              )}
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingCohortId(cohort.id);
                                  setCohortName(cohort.name);
                                  setCohortDesc(cohort.description);
                                  setCohortTerm(cohort.termLabel);
                                  setCohortActive(cohort.isActive);
                                  setCohortRequiresCode(cohort.requiresCode);
                                  setCohortCodePlain('');
                                }}
                                className="p-2 border border-[#E8DFC8] rounded-lg text-slate-600 hover:text-[#0F5A45] hover:bg-[#F5EFE0] cursor-pointer"
                                title="تعديل"
                              >
                                <Edit3 className="w-4 h-4" />
                              </button>
                              {confirmDeleteId === cohort.id ? (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await deleteCohort(cohort.id);
                                    setConfirmDeleteId(null);
                                    await refreshCohorts();
                                    onDataChanged('cohorts');
                                  }}
                                  className="px-3 py-1.5 bg-red-600 text-white text-xs rounded-lg cursor-pointer"
                                >
                                  تأكيد الحذف
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(cohort.id)}
                                  className="p-2 border border-[#E8DFC8] rounded-lg text-red-600 hover:bg-red-50 cursor-pointer"
                                  title="حذف"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Per-Cohort Levels Manager */}
                          <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl p-4 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 text-xs font-bold text-[#082E23]">
                                <Layers className="w-4 h-4 text-[#C89020]" />
                                <span>مستويات هذه الدفعة ({cohortLevels.length})</span>
                              </div>
                              <span className="text-[11px] text-slate-500">
                                الطلبة يبقون في الدفعة؛ فعّل أي مستوى لعرض مواده وجدوله لهم
                              </span>
                            </div>

                            <div className="space-y-2">
                              {cohortLevels.map((lvl, idx) => {
                                const isCurrent = lvl === cohort.termLabel;
                                const levelKey = `${cohort.id}::${lvl}`;
                                const isRenaming = renamingLevelKey === levelKey;
                                const levelLecCount = lectures.filter(
                                  (l) =>
                                    l.cohortId === cohort.id &&
                                    resolveLectureLevel(l, cohort) === lvl
                                ).length;
                                const customSched = levelSchedulesMap[cohort.id]?.[lvl];
                                const customSlotsCount =
                                  (customSched?.lectureItems.length || 0) +
                                  (customSched?.quizItems.length || 0);

                                return (
                                  <div
                                    key={lvl}
                                    className={`flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg border text-xs ${
                                      isCurrent
                                        ? 'bg-white border-[#0F5A45]/50'
                                        : 'bg-white/70 border-[#E8DFC8]'
                                    }`}
                                  >
                                    {isRenaming ? (
                                      <div className="flex flex-wrap items-center gap-2 w-full">
                                        <span className="text-[11px] font-bold text-slate-400 tabular-nums">
                                          {idx + 1}.
                                        </span>
                                        <input
                                          type="text"
                                          value={renameLevelInput}
                                          onChange={(e) => setRenameLevelInput(e.target.value)}
                                          onKeyDown={(e) => {
                                            if (e.key === 'Enter') {
                                              e.preventDefault();
                                              void handleRenameCohortLevel(cohort, lvl);
                                            } else if (e.key === 'Escape') {
                                              setRenamingLevelKey(null);
                                              setRenameLevelInput('');
                                            }
                                          }}
                                          className="flex-1 min-w-[180px] px-3 py-1.5 border border-[#0F5A45] rounded-md bg-white text-xs text-[#082E23]"
                                          placeholder="اكتب اسم المستوى الجديد"
                                          autoFocus
                                        />
                                        <button
                                          type="button"
                                          disabled={busy || renameLevelInput.trim().length < 2}
                                          onClick={() => void handleRenameCohortLevel(cohort, lvl)}
                                          className="px-3 py-1.5 bg-[#0F5A45] text-white text-[11px] font-semibold rounded-md hover:bg-[#0B4635] disabled:opacity-50 cursor-pointer"
                                        >
                                          حفظ
                                        </button>
                                        <button
                                          type="button"
                                          disabled={busy}
                                          onClick={() => {
                                            setRenamingLevelKey(null);
                                            setRenameLevelInput('');
                                          }}
                                          className="px-2.5 py-1.5 border border-[#DDD2B5] bg-white text-slate-600 text-[11px] rounded-md hover:bg-[#F5EFE0] cursor-pointer"
                                        >
                                          إلغاء
                                        </button>
                                      </div>
                                    ) : (
                                      <>
                                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                                          <span className="text-[11px] font-bold text-slate-400 tabular-nums">
                                            {idx + 1}.
                                          </span>
                                          <span className="font-bold text-[#082E23]">{lvl}</span>
                                          <span className="text-[11px] text-slate-500 tabular-nums">
                                            ({levelLecCount} محاضرة)
                                          </span>
                                          {isCurrent && (
                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#0F5A45]/10 text-[#0F5A45] text-[11px] font-semibold">
                                              <CheckCircle2 className="w-3 h-3" />
                                              <span>المستوى الحالي للطلبة</span>
                                            </span>
                                          )}
                                        </div>

                                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                          <button
                                            type="button"
                                            onClick={() => openLevelScheduleModal(cohort, lvl)}
                                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer ${
                                              customSlotsCount > 0
                                                ? 'border-[#C89020]/60 bg-[#FBF6EA] text-[#8E5B08] hover:bg-[#F5EBD4]'
                                                : 'border-[#DDD2B5] bg-white text-[#082E23] hover:bg-[#F5EFE0]'
                                            }`}
                                            title="إعداد الجدول الأسبوعي للمستوى"
                                          >
                                            <CalendarClock className="w-3.5 h-3.5" />
                                            <span>
                                              {customSlotsCount > 0
                                                ? `الجدول (${customSlotsCount})`
                                                : 'الجدول الأسبوعي'}
                                            </span>
                                          </button>

                                          <button
                                            type="button"
                                            disabled={busy}
                                            onClick={() => {
                                              setConfirmDeleteLevelKey(null);
                                              setRenamingLevelKey(levelKey);
                                              setRenameLevelInput(lvl);
                                            }}
                                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-[#E8DFC8] bg-white rounded-md text-slate-700 hover:text-[#0F5A45] hover:bg-[#F5EFE0] text-[11px] font-medium cursor-pointer"
                                            title="تعديل اسم المستوى"
                                          >
                                            <Edit3 className="w-3 h-3" />
                                            <span>تعديل الاسم</span>
                                          </button>

                                          {!isCurrent && (
                                            <>
                                              <button
                                                type="button"
                                                disabled={busy}
                                                onClick={() => void handleActivateCohortLevel(cohort, lvl)}
                                                className="px-3 py-1 bg-[#0F5A45] text-white text-[11px] font-semibold rounded-md hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer"
                                              >
                                                تفعيل للطلبة
                                              </button>
                                              {cohortLevels.length > 1 &&
                                                (confirmDeleteLevelKey === levelKey ? (
                                                  <button
                                                    type="button"
                                                    disabled={busy}
                                                    onClick={() => void handleDeleteCohortLevel(cohort, lvl)}
                                                    className="px-2.5 py-1 bg-red-600 text-white text-[11px] rounded-md cursor-pointer"
                                                  >
                                                    تأكيد
                                                  </button>
                                                ) : (
                                                  <button
                                                    type="button"
                                                    onClick={() => setConfirmDeleteLevelKey(levelKey)}
                                                    className="p-1 border border-[#E8DFC8] rounded-md text-red-600 hover:bg-red-50 cursor-pointer"
                                                    title="حذف المستوى"
                                                  >
                                                    <Trash2 className="w-3.5 h-3.5" />
                                                  </button>
                                                ))}
                                            </>
                                          )}
                                        </div>
                                      </>
                                    )}
                                  </div>
                                );
                              })}
                            </div>

                            <div className="flex flex-col sm:flex-row gap-2 pt-1">
                              <input
                                type="text"
                                value={levelDraft}
                                onChange={(e) =>
                                  setNewLevelDrafts((prev) => ({
                                    ...prev,
                                    [cohort.id]: e.target.value,
                                  }))
                                }
                                placeholder="اسم المستوى التالي (مثال: المستوى الثاني)"
                                className="flex-1 px-3 py-2 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
                              />
                              <div className="flex items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  disabled={busy || levelDraft.trim().length < 2}
                                  onClick={() => void handleAddCohortLevel(cohort, false)}
                                  className="px-3 py-2 border border-[#DDD2B5] bg-white text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] disabled:opacity-50 cursor-pointer"
                                >
                                  إضافة مستوى
                                </button>
                                <button
                                  type="button"
                                  disabled={busy || levelDraft.trim().length < 2}
                                  onClick={() => void handleAddCohortLevel(cohort, true)}
                                  className="px-3 py-2 bg-[#0F5A45] text-white text-xs font-semibold rounded-lg hover:bg-[#0B4635] disabled:opacity-50 cursor-pointer"
                                >
                                  إضافة وتفعيل للطلبة
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: LECTURES & MATERIALS */}
          {tab === 'lectures' && (
            <div className="space-y-8">
              <AdminLecturesExcelImport
                cohorts={cohorts}
                existingLectures={lectures}
                onImported={(msg, importedLectures) => {
                  setFeedback({ type: 'ok', text: msg });
                  const nextLectures = [...lectures, ...importedLectures].sort(
                    (a, b) => a.orderIndex - b.orderIndex || a.releaseAt.localeCompare(b.releaseAt)
                  );
                  setLectures(nextLectures);
                  if (!editingLectureId) {
                    setLecOrder(
                      getNextOrderForSubject(
                        activeLecCohortId,
                        lecSubject,
                        effectiveLecLevel,
                        nextLectures
                      )
                    );
                  }
                  onDataChanged('lectures');
                  const notifiableImports = importedLectures.filter(
                    (l) => l.isPublished && l.notifyStudents !== false
                  );
                  if (notifiableImports.length > 0) {
                    void dispatchDueBatchInBackground(notifiableImports, [], 48 * 60 * 60 * 1000)
                      .then((sentItems) => {
                        if (sentItems > 0) {
                          setFeedback({
                            type: 'ok',
                            text: `${msg} (تم إرسال إشعار الجوال للمحاضرات المتاحة فوراً).`,
                          });
                        }
                      })
                      .catch(() => {});
                  }
                }}
                onError={(msg) => setFeedback({ type: 'err', text: msg })}
              />

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
                <div
                  className={`${
                    showLectureForm ? 'lg:col-span-6' : 'lg:col-span-12'
                  } bg-white border border-[#E8DFC8] rounded-xl overflow-hidden`}
                >
                  <button
                    type="button"
                    aria-expanded={showLectureForm}
                    onClick={() => setShowLectureForm((prev) => !prev)}
                    className="w-full p-5 sm:p-6 flex items-center justify-between gap-3 text-right hover:bg-[#FBF9F4] transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-9 h-9 rounded-lg bg-[#0F5A45]/10 text-[#0F5A45] flex items-center justify-center shrink-0">
                        <Plus className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <h2 className="text-lg sm:text-xl font-bold text-[#082E23]">
                          {editingLectureId ? 'تعديل المحاضرة' : 'إضافة محاضرة مجدولة'}
                        </h2>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {showLectureForm
                            ? 'اضغط لإغلاق نموذج الإضافة وتوسيع قائمة المحاضرات'
                            : 'اضغط هنا لفتح نموذج إضافة محاضرة مجدولة ومرفقات جديدة'}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      {editingLectureId && (
                        <span
                          role="button"
                          tabIndex={0}
                          onClick={(e) => {
                            e.stopPropagation();
                            resetLectureForm();
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              e.stopPropagation();
                              resetLectureForm();
                            }
                          }}
                          className="text-xs font-medium text-slate-500 hover:text-[#0F5A45] cursor-pointer"
                        >
                          إلغاء التعديل
                        </span>
                      )}
                      <ChevronDown
                        className={`w-5 h-5 text-[#0F5A45] transition-transform ${
                          showLectureForm ? 'rotate-180' : ''
                        }`}
                      />
                    </div>
                  </button>

                  {showLectureForm && (
                    <form
                      onSubmit={handleSaveLecture}
                      className="px-6 pb-6 pt-4 border-t border-[#EFE8D5] space-y-4"
                    >

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">الدفعة</label>
                    <select
                      value={activeLecCohortId}
                      onChange={(e) => {
                        const nextCId = e.target.value;
                        const nextCohort = cohorts.find((c) => c.id === nextCId) || null;
                        const nextLvl = nextCohort?.termLabel || '';
                        setLecCohortId(nextCId);
                        setLecLevelName(nextLvl);
                        if (!editingLectureId) {
                          setLecOrder(getNextOrderForSubject(nextCId, lecSubject, nextLvl));
                        }
                      }}
                      className="w-full px-3 py-2 border border-[#DDD2B5] rounded-lg bg-white text-sm"
                    >
                      {cohorts.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <label className="block text-xs font-medium text-slate-700">المستوى</label>
                      {selectedLecCohort && effectiveLecLevel && (
                        <button
                          type="button"
                          onClick={() => openLevelScheduleModal(selectedLecCohort, effectiveLecLevel)}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0F5A45] hover:underline cursor-pointer"
                        >
                          <CalendarClock className="w-3 h-3" />
                          <span>جدول المستوى</span>
                        </button>
                      )}
                    </div>
                    <select
                      value={effectiveLecLevel}
                      onChange={(e) => {
                        const nextLvl = e.target.value;
                        setLecLevelName(nextLvl);
                        if (!editingLectureId) {
                          setLecOrder(
                            getNextOrderForSubject(activeLecCohortId, lecSubject, nextLvl)
                          );
                        }
                      }}
                      className="w-full px-3 py-2 border border-[#DDD2B5] rounded-lg bg-white text-sm"
                    >
                      {lecCohortLevels.length === 0 ? (
                        <option value="">المستوى الافتراضي</option>
                      ) : (
                        lecCohortLevels.map((lvl) => (
                          <option key={lvl} value={lvl}>
                            {lvl}
                            {lvl === selectedLecCohort?.termLabel ? ' (الحالي)' : ''}
                          </option>
                        ))
                      )}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">المادة الشرعية</label>
                    <select
                      value={lecSubject}
                      onChange={(e) => {
                        const nextSubj = e.target.value as SubjectName;
                        setLecSubject(nextSubj);
                        if (!editingLectureId) {
                          setLecOrder(
                            getNextOrderForSubject(activeLecCohortId, nextSubj, effectiveLecLevel)
                          );
                        }
                      }}
                      className="w-full px-3 py-2 border border-[#DDD2B5] rounded-lg bg-white text-sm"
                    >
                      {SUBJECT_OPTIONS.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">عنوان المحاضرة</label>
                  <input
                    type="text"
                    value={lecTitle}
                    onChange={(e) => setLecTitle(e.target.value)}
                    placeholder="مثال: شرح كتاب التوحيد — الدرس الأول"
                    className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                    required
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">اسم المحاضر</label>
                    <input
                      type="text"
                      value={lecLecturer}
                      onChange={(e) => setLecLecturer(e.target.value)}
                      placeholder="د. صالح التميمي"
                      className="w-full px-3 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                      required
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">الترتيب بالمادة</label>
                    <input
                      type="number"
                      min={1}
                      max={500}
                      value={lecOrder}
                      onChange={(e) => setLecOrder(Number(e.target.value))}
                      className="w-full px-3 py-2 border border-[#DDD2B5] rounded-lg text-sm tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">المدة (دقيقة)</label>
                    <input
                      type="number"
                      min={1}
                      max={600}
                      value={lecDuration}
                      onChange={(e) => setLecDuration(Number(e.target.value))}
                      className="w-full px-3 py-2 border border-[#DDD2B5] rounded-lg text-sm tabular-nums"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">موعد نزول المحاضرة</label>
                    <input
                      type="datetime-local"
                      value={lecReleaseLocal}
                      onChange={(e) => setLecReleaseLocal(e.target.value)}
                      className="w-full px-3 py-2 border border-[#DDD2B5] rounded-lg text-sm font-mono"
                      required
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">
                      رابط الفيديو المسجل — يوتيوب / تليجرام / درايف / TeraBox (اختياري)
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={lecVideoUrl}
                      onChange={(e) => setLecVideoUrl(e.target.value)}
                      placeholder="https://youtube.com/... أو https://terabox.com/..."
                      className="w-full px-3 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">
                    رابط التسجيل الصوتي للمحاضرة (MP3 / تليجرام / Drive / TeraBox — يظهر كمشغّل صوتي)
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={lecAudioUrl}
                    onChange={(e) => setLecAudioUrl(e.target.value)}
                    placeholder="https://t.me/channel/124 أو https://terabox.com/..."
                    className="w-full px-3 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                  />
                  <p className="text-[11px] text-slate-500">
                    يدعم روابط YouTube وTelegram وGoogle Drive وTeraBox (تيرابوكس) وروابط MP3/PDF المباشرة.
                  </p>
                </div>

                {/* Materials Attachment List */}
                <div className="space-y-3 pt-2 border-t border-[#EFE8D5]">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#082E23]">المرفقات والملخصات العلمية</span>
                    <button
                      type="button"
                      onClick={() =>
                        setLecMaterials((prev) =>
                          prev.length < 10 ? [...prev, { title: '', type: 'pdf', url: '' }] : prev
                        )
                      }
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#0F5A45] cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>إضافة مرفق</span>
                    </button>
                  </div>

                  {lecMaterials.map((mat, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                      <input
                        type="text"
                        value={mat.title}
                        onChange={(e) =>
                          setLecMaterials((prev) =>
                            prev.map((m, i) => (i === idx ? { ...m, title: e.target.value } : m))
                          )
                        }
                        placeholder="اسم المرفق"
                        className="col-span-5 px-2.5 py-1.5 border border-[#DDD2B5] rounded-lg text-xs"
                      />
                      <select
                        value={mat.type}
                        onChange={(e) =>
                          setLecMaterials((prev) =>
                            prev.map((m, i) =>
                              i === idx ? { ...m, type: e.target.value as MaterialType } : m
                            )
                          )
                        }
                        className="col-span-2 px-2 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs"
                      >
                        <option value="pdf">PDF</option>
                        <option value="slides">عرض</option>
                        <option value="audio">صوت</option>
                        <option value="notes">ملاحظات</option>
                      </select>
                      <input
                        type="text"
                        dir="ltr"
                        value={mat.url}
                        onChange={(e) =>
                          setLecMaterials((prev) =>
                            prev.map((m, i) => (i === idx ? { ...m, url: e.target.value } : m))
                          )
                        }
                        placeholder="https://t.me/... أو https://terabox.com/... أو PDF"
                        className="col-span-4 px-2.5 py-1.5 border border-[#DDD2B5] rounded-lg text-xs"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setLecMaterials((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="col-span-1 text-red-600 text-xs flex justify-center cursor-pointer"
                        title="حذف المرفق"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="space-y-2 pt-1">
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={lecPublished}
                      onChange={(e) => setLecPublished(e.target.checked)}
                      className="accent-[#0F5A45]"
                    />
                    <span>نشر المحاضرة لطلبة الدفعة (ستظهر حسب موعد النزول)</span>
                  </label>
                  <label
                    className={`flex items-center gap-2 text-xs font-medium ${
                      lecPublished ? 'text-slate-700 cursor-pointer' : 'text-slate-400 cursor-not-allowed'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={lecPublished && lecNotifyStudents}
                      disabled={!lecPublished}
                      onChange={(e) => setLecNotifyStudents(e.target.checked)}
                      className="accent-[#0F5A45]"
                    />
                    <span>إرسال إشعار للطلبة عند نزول المحاضرة (أزل العلامة للنشر بدون إشعار)</span>
                  </label>
                </div>

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full py-2.5 px-5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer"
                >
                  {editingLectureId
                    ? 'حفظ تعديلات المحاضرة'
                    : !lecPublished
                    ? 'حفظ المحاضرة كمسودة'
                    : !lecNotifyStudents
                    ? 'نشر المحاضرة بدون إشعار'
                    : 'حفظ المحاضرة والمرفقات'}
                </button>
                    </form>
                  )}
                </div>

              <div
                className={`${
                  showLectureForm ? 'lg:col-span-6' : 'lg:col-span-12'
                } bg-white border border-[#E8DFC8] rounded-xl overflow-hidden`}
              >
                {/* Filter Bar for Lectures */}
                <div className="p-4 bg-[#FBF9F4] border-b border-[#E8DFC8] space-y-3">
                    <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-[#082E23]">
                      المحاضرات المضافة ({filteredAdminLectures.length} من {lectures.length})
                    </h3>
                    {(lecFilterCohortId !== 'all' ||
                      lecFilterLevel !== 'all' ||
                      lecFilterSubject !== 'all' ||
                      lecFilterDate ||
                      lecFilterSearch) && (
                      <button
                        type="button"
                        onClick={() => {
                          setLecFilterCohortId('all');
                          setLecFilterLevel('all');
                          setLecFilterSubject('all');
                          setLecFilterDate('');
                          setLecFilterSearch('');
                        }}
                        className="text-xs font-medium text-[#0F5A45] hover:underline cursor-pointer"
                      >
                        مسح الفلاتر
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <select
                      aria-label="تصفية المحاضرات حسب المادة"
                      value={lecFilterSubject}
                      onChange={(e) => setLecFilterSubject(e.target.value)}
                      className="px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
                    >
                      <option value="all">جميع المواد</option>
                      {SUBJECT_OPTIONS.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>

                    <input
                      type="date"
                      aria-label="تصفية المحاضرات حسب التاريخ"
                      value={lecFilterDate}
                      onChange={(e) => setLecFilterDate(e.target.value)}
                      className="px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
                    />

                    <select
                      aria-label="تصفية المحاضرات حسب الدفعة"
                      value={lecFilterCohortId}
                      onChange={(e) => {
                        setLecFilterCohortId(e.target.value);
                        setLecFilterLevel('all');
                      }}
                      className="px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
                    >
                      <option value="all">جميع الدفعات</option>
                      {cohorts.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>

                    {lecFilterCohortId !== 'all' && lecFilterCohortLevels.length > 1 && (
                      <select
                        aria-label="تصفية المحاضرات حسب المستوى"
                        value={lecFilterLevel}
                        onChange={(e) => setLecFilterLevel(e.target.value)}
                        className="px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
                      >
                        <option value="all">جميع المستويات</option>
                        {lecFilterCohortLevels.map((lvl) => (
                          <option key={lvl} value={lvl}>
                            {lvl}
                          </option>
                        ))}
                      </select>
                    )}

                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-2 pointer-events-none" />
                      <input
                        type="text"
                        value={lecFilterSearch}
                        onChange={(e) => setLecFilterSearch(e.target.value)}
                        placeholder="بحث بعنوان المحاضرة أو المحاضر..."
                        className="w-full pr-8 pl-7 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
                      />
                      {lecFilterSearch && (
                        <button
                          type="button"
                          onClick={() => setLecFilterSearch('')}
                          className="absolute left-2 top-2 text-slate-400 hover:text-[#082E23] cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="divide-y divide-[#E8DFC8]">
                  {filteredAdminLectures.length === 0 ? (
                    <p className="p-8 text-center text-sm text-slate-500">
                      {lectures.length === 0
                        ? 'لا توجد محاضرات مضافة بعد.'
                        : 'لا توجد محاضرات مطابقة للفلتر المختار.'}
                    </p>
                  ) : (
                    filteredAdminLectures.map((lec) => {
                      const lecCohortObj = cohortById.get(lec.cohortId) || null;
                      const lecLvl = resolveLectureLevel(lec, lecCohortObj);
                      return (
                      <div key={lec.id} className="p-5 flex items-start justify-between gap-4">
                        <div className="space-y-1">
                          <p className="text-xs text-slate-500 tabular-nums">
                            {cohortMap.get(lec.cohortId) || lec.cohortId}
                            {lecLvl ? ` (${lecLvl})` : ''} ·{' '}
                            <span className="font-semibold text-[#0F5A45]">{lec.subject}</span> ·{' '}
                            المحاضرة {lec.orderIndex || 1} · {lec.materials.length} مرفقات
                          </p>
                          <h3 className="text-sm font-bold text-[#082E23]">{lec.title}</h3>
                          <p className="text-xs text-slate-600 tabular-nums">
                            موعد النزول: {formatArabicDateShort(lec.releaseAt)} · {lec.lecturerName}
                            {lec.isPublished && lec.notifyStudents === false && (
                              <span className="text-[#9E6B0D]"> · بدون إشعار</span>
                            )}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingLectureId(lec.id);
                              setLecCohortId(lec.cohortId);
                              setLecLevelName(resolveLectureLevel(lec, lecCohortObj));
                              setLecTitle(lec.title);
                              setLecSubject(lec.subject);
                              setLecLecturer(lec.lecturerName);
                              setLecOrder(lec.orderIndex);
                              setLecReleaseLocal(toLocalDateTimeInput(lec.releaseAt));
                              setLecDuration(lec.durationMinutes);
                              setLecVideoUrl(lec.videoUrl);
                              setLecAudioUrl(lec.audioUrl || '');
                              setLecPublished(lec.isPublished);
                              setLecNotifyStudents(lec.notifyStudents !== false);
                              setLecMaterials(
                                lec.materials.length > 0
                                  ? lec.materials
                                  : [{ title: '', type: 'pdf', url: '' }]
                              );
                              setShowLectureForm(true);
                              window.scrollTo({ top: 180, behavior: 'smooth' });
                            }}
                            className="p-2 border border-[#E8DFC8] rounded-lg text-slate-600 hover:bg-[#F5EFE0] cursor-pointer"
                            title="تعديل المحاضرة"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>
                          {confirmDeleteId === lec.id ? (
                            <button
                              type="button"
                              onClick={async () => {
                                await deleteLecture(lec.id);
                                setConfirmDeleteId(null);
                                setLectures((prev) => prev.filter((item) => item.id !== lec.id));
                                onDataChanged('lectures');
                              }}
                              className="px-3 py-1.5 bg-red-600 text-white text-xs rounded-lg cursor-pointer"
                            >
                              تأكيد
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(lec.id)}
                              className="p-2 border border-[#E8DFC8] rounded-lg text-red-600 hover:bg-red-50 cursor-pointer"
                              title="حذف المحاضرة"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>
                      );
                    })
                  )}
                </div>
              </div>
              </div>
            </div>
          )}

          {/* TAB 3: QUIZZES */}
          {tab === 'quizzes' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
              <div
                className={`${
                  showQuizForm ? 'lg:col-span-6' : 'lg:col-span-12'
                } bg-white border border-[#E8DFC8] rounded-xl overflow-hidden`}
              >
                <button
                  type="button"
                  aria-expanded={showQuizForm}
                  onClick={() => setShowQuizForm((prev) => !prev)}
                  className="w-full p-5 sm:p-6 flex items-center justify-between gap-3 text-right hover:bg-[#FBF9F4] transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-lg bg-[#0F5A45]/10 text-[#0F5A45] flex items-center justify-center shrink-0">
                      <Plus className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-lg sm:text-xl font-bold text-[#082E23]">
                        {editingQuizId ? 'تعديل الاختبار' : 'إضافة اختبار لمحاضرة'}
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {showQuizForm
                          ? 'اضغط لإغلاق نموذج الاختبار وتوسيع قائمة الاختبارات'
                          : 'اضغط هنا لفتح نموذج إضافة اختبار أو استيراد أسئلة من وورد/PDF'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    {editingQuizId && (
                      <span
                        role="button"
                        tabIndex={0}
                        onClick={(e) => {
                          e.stopPropagation();
                          resetQuizForm();
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            e.stopPropagation();
                            resetQuizForm();
                          }
                        }}
                        className="text-xs font-medium text-slate-500 hover:text-[#0F5A45] cursor-pointer"
                      >
                        إلغاء التعديل
                      </span>
                    )}
                    <ChevronDown
                      className={`w-5 h-5 text-[#0F5A45] transition-transform ${
                        showQuizForm ? 'rotate-180' : ''
                      }`}
                    />
                  </div>
                </button>

                {showQuizForm && (
                  <form
                    onSubmit={handleSaveQuiz}
                    className="px-6 pb-6 pt-4 border-t border-[#EFE8D5] space-y-4"
                  >

                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-slate-700">1. الدفعة</label>
                      <select
                        value={activeQuizCohortId}
                        onChange={(e) => {
                          const nextCohortId = e.target.value;
                          const nextCohort = cohorts.find((c) => c.id === nextCohortId) || null;
                          const nextLevel = nextCohort?.termLabel || '';
                          setQuizCohortId(nextCohortId);
                          setQuizFormLevel(nextLevel);
                          const cohortLecs = lectures
                            .filter(
                              (l) =>
                                l.cohortId === nextCohortId &&
                                (!nextLevel || resolveLectureLevel(l, nextCohort) === nextLevel)
                            )
                            .sort(
                              (a, b) =>
                                a.orderIndex - b.orderIndex || a.releaseAt.localeCompare(b.releaseAt)
                            );
                          const sameSubjLec =
                            quizFormSubject !== 'all'
                              ? cohortLecs.find((l) => l.subject === quizFormSubject)
                              : undefined;
                          const target = sameSubjLec || cohortLecs[0];
                          if (target) {
                            setQuizFormSubject(target.subject);
                            setQuizLectureId(target.id);
                          } else {
                            setQuizFormSubject('all');
                            setQuizLectureId('');
                          }
                        }}
                        className="w-full px-3 py-2 border border-[#DDD2B5] rounded-lg bg-white text-sm"
                      >
                        {cohorts.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-slate-700">المستوى</label>
                      <select
                        value={effectiveQuizFormLevel}
                        onChange={(e) => {
                          const nextLvl = e.target.value;
                          setQuizFormLevel(nextLvl);
                          const lvlLecs = lectures
                            .filter(
                              (l) =>
                                l.cohortId === activeQuizCohortId &&
                                resolveLectureLevel(l, selectedQuizCohort) === nextLvl
                            )
                            .sort(
                              (a, b) =>
                                a.orderIndex - b.orderIndex || a.releaseAt.localeCompare(b.releaseAt)
                            );
                          const firstLec = lvlLecs[0];
                          if (firstLec) {
                            setQuizFormSubject(firstLec.subject);
                            setQuizLectureId(firstLec.id);
                          } else {
                            setQuizFormSubject('all');
                            setQuizLectureId('');
                          }
                        }}
                        className="w-full px-3 py-2 border border-[#DDD2B5] rounded-lg bg-white text-sm"
                      >
                        {quizCohortLevels.length === 0 ? (
                          <option value="">المستوى الافتراضي</option>
                        ) : (
                          quizCohortLevels.map((lvl) => (
                            <option key={lvl} value={lvl}>
                              {lvl}
                              {lvl === selectedQuizCohort?.termLabel ? ' (الحالي)' : ''}
                            </option>
                          ))
                        )}
                      </select>
                    </div>
                  </div>

                  {quizSubjectStats.length > 0 && (
                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-700">
                        2. اختر المادة أولاً
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {quizSubjectStats.map(({ subject, count }) => {
                          const isSelected = quizFormSubject === subject;
                          return (
                            <button
                              key={subject}
                              type="button"
                              onClick={() => {
                                setQuizFormSubject(subject);
                                const firstInSubj = quizCohortLectures.find((l) => l.subject === subject);
                                if (firstInSubj) {
                                  setQuizLectureId(firstInSubj.id);
                                }
                              }}
                              className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                                isSelected
                                  ? 'bg-[#0F5A45] border-[#0F5A45] text-white'
                                  : 'bg-[#FBF9F4] border-[#DDD2B5] text-[#082E23] hover:bg-[#F5EFE0]'
                              }`}
                            >
                              {subject}{' '}
                              <span className={isSelected ? 'text-white/85' : 'text-slate-500'}>
                                ({count})
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">
                      3. المحاضرة المرتبطة{' '}
                      {quizFormSubject !== 'all' && (
                        <span className="text-[#0F5A45] font-semibold">({quizFormSubject})</span>
                      )}
                    </label>
                    <select
                      value={
                        quizFilteredFormLectures.some((l) => l.id === quizLectureId)
                          ? quizLectureId
                          : quizFilteredFormLectures[0]?.id || ''
                      }
                      onChange={(e) => {
                        setQuizLectureId(e.target.value);
                        const chosen = quizCohortLectures.find((l) => l.id === e.target.value);
                        if (chosen) setQuizFormSubject(chosen.subject);
                      }}
                      className="w-full px-3 py-2 border border-[#DDD2B5] rounded-lg bg-white text-sm"
                    >
                      {quizFilteredFormLectures.length === 0 ? (
                        <option value="">لا توجد محاضرات في هذه الدفعة بعد</option>
                      ) : (
                        quizFilteredFormLectures.map((l, idx) => (
                          <option key={l.id} value={l.id}>
                            {idx + 1}. {l.title}
                            {quizFormSubject === 'all' ? ` (${l.subject})` : ''}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">موعد فتح الاختبار</label>
                    <input
                      type="datetime-local"
                      value={quizOpenLocal}
                      onChange={(e) => setQuizOpenLocal(e.target.value)}
                      className="w-full px-3 py-2 border border-[#DDD2B5] rounded-lg text-sm font-mono"
                      required
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">موعد إغلاق الاختبار</label>
                    <input
                      type="datetime-local"
                      value={quizCloseLocal}
                      onChange={(e) => setQuizCloseLocal(e.target.value)}
                      className="w-full px-3 py-2 border border-[#DDD2B5] rounded-lg text-sm font-mono"
                      required
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">مدة الحل (دقيقة)</label>
                  <input
                    type="number"
                    min={1}
                    max={300}
                    value={quizDuration}
                    onChange={(e) => setQuizDuration(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-[#DDD2B5] rounded-lg text-sm tabular-nums"
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">تعليمات الاختبار</label>
                  <input
                    type="text"
                    value={quizInstructions}
                    onChange={(e) => setQuizInstructions(e.target.value)}
                    className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                  />
                </div>

                {/* Quiz Mode Toggle: In-App Questions vs External Quiz Link */}
                <div className="space-y-2 pt-2 border-t border-[#EFE8D5]">
                  <span className="block text-xs font-semibold text-[#082E23]">طريقة الاختبار</span>
                  <div className="grid grid-cols-2 gap-2 p-1 bg-[#F5EFE0] border border-[#E8DFC8] rounded-lg">
                    <button
                      type="button"
                      onClick={() => setQuizMode('questions')}
                      className={`py-2 px-3 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                        quizMode === 'questions'
                          ? 'bg-white text-[#0F5A45] shadow-sm'
                          : 'text-slate-600 hover:text-[#082E23]'
                      }`}
                    >
                      أسئلة داخل المنصة
                    </button>
                    <button
                      type="button"
                      onClick={() => setQuizMode('link')}
                      className={`py-2 px-3 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                        quizMode === 'link'
                          ? 'bg-white text-[#0F5A45] shadow-sm'
                          : 'text-slate-600 hover:text-[#082E23]'
                      }`}
                    >
                      رابط اختبار خارجي
                    </button>
                  </div>
                </div>

                {quizMode === 'link' ? (
                  <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl p-4 space-y-2">
                    <label className="block text-xs font-bold text-[#082E23]">
                      رابط الاختبار الخارجي (Google Forms / Microsoft Forms / أي رابط اختبار)
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={quizExternalUrl}
                      onChange={(e) => setQuizExternalUrl(e.target.value)}
                      placeholder="https://docs.google.com/forms/..."
                      className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg bg-white text-sm"
                      required
                    />
                    <p className="text-[11px] text-slate-600">
                      عند استخدام رابط خارجي يظهر للطالب زر فتح الاختبار مباشرة خلال موعد الفتح والإغلاق المحدد دون الحاجة لإدخال الأسئلة هنا.
                    </p>
                  </div>
                ) : (
                <>
                {/* Word / PDF Auto-Import Questions */}
                <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-start gap-2.5">
                      <FileText className="w-4 h-4 text-[#C89020] shrink-0 mt-0.5" />
                      <div className="space-y-0.5">
                        <p className="text-xs font-bold text-[#082E23]">
                          استيراد الأسئلة تلقائياً من ملف وورد أو PDF
                        </p>
                        <p className="text-[11px] text-slate-600 leading-relaxed">
                          يدعم الاختيار من متعدد والصح والخطأ: اكتب السؤال مرقماً (<span className="font-mono">1.</span>) وحدد الإجابة بـ{' '}
                          <span className="font-mono font-bold">*</span> أو <span className="font-semibold">(صح)/(خطأ)</span> أو سطر{' '}
                          <span className="font-semibold">الإجابة: ب</span> أو <span className="font-semibold">الإجابة: صح</span> وسيتم تجهيز الأسئلة فوراً.
                        </p>
                      </div>
                    </div>
                  </div>

                  <label className="flex items-center justify-between gap-3 px-3.5 py-2 border border-dashed border-[#C89020]/70 rounded-lg bg-white hover:bg-[#F5EFE0]/70 cursor-pointer text-xs text-slate-700">
                    <span className="inline-flex items-center gap-2 truncate">
                      <Upload className="w-4 h-4 text-[#0F5A45] shrink-0" />
                      <span className="truncate">
                        {wordImporting
                          ? 'جارٍ تحليل الملف واستخراج الأسئلة...'
                          : wordFileName
                          ? `تم تحميل: ${wordFileName}`
                          : 'اضغط لاختيار ملف الأسئلة (.docx أو .pdf أو .txt)'}
                      </span>
                    </span>
                    <span className="text-[#0F5A45] font-semibold shrink-0">
                      {wordImporting ? 'جارٍ القراءة...' : 'رفع وورد أو PDF'}
                    </span>
                    <input
                      type="file"
                      accept=".docx,.pdf,.txt,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/pdf,text/plain"
                      onChange={handleQuizWordFileChange}
                      disabled={wordImporting}
                      className="sr-only"
                    />
                  </label>

                  {wordImportInfo && (
                    <div className="text-[11px] bg-white border border-[#E8DFC8] rounded-lg p-3 space-y-1">
                      <p className="font-semibold text-[#0F5A45]">
                        تم تجهيز {wordImportInfo.count} سؤالاً (تم رصد {wordImportInfo.autoAnswers} إجابة صحيحة تلقائياً).
                      </p>
                      {wordImportInfo.warnings.map((w, i) => (
                        <p key={i} className="text-[#9E6B0D] leading-relaxed">
                          • {w}
                        </p>
                      ))}
                    </div>
                  )}
                </div>

                {/* Questions Builder */}
                <div className="space-y-4 pt-3 border-t border-[#EFE8D5]">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#082E23]">
                      أسئلة الاختبار ({quizQuestions.length})
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setQuizQuestions((prev) =>
                          prev.length < 25
                            ? [...prev, { prompt: '', options: ['', '', '', ''], correctIndex: 0 }]
                            : prev
                        )
                      }
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#0F5A45] cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>إضافة سؤال</span>
                    </button>
                  </div>

                  {quizQuestions.map((q, qIdx) => (
                    <div key={qIdx} className="p-4 bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[#0F5A45] tabular-nums">
                          سؤال {qIdx + 1}
                        </span>
                        <div className="flex items-center gap-3">
                          {q.options.length < 6 && (
                            <button
                              type="button"
                              onClick={() =>
                                setQuizQuestions((prev) =>
                                  prev.map((item, i) =>
                                    i === qIdx ? { ...item, options: [...item.options, ''] } : item
                                  )
                                )
                              }
                              className="text-[11px] text-[#0F5A45] hover:underline cursor-pointer"
                            >
                              + خيار
                            </button>
                          )}
                          {quizQuestions.length > 1 && (
                            <button
                              type="button"
                              onClick={() =>
                                setQuizQuestions((prev) => prev.filter((_, i) => i !== qIdx))
                              }
                              className="text-xs text-red-600 cursor-pointer"
                            >
                              حذف السؤال
                            </button>
                          )}
                        </div>
                      </div>
                      <input
                        type="text"
                        value={q.prompt}
                        onChange={(e) =>
                          setQuizQuestions((prev) =>
                            prev.map((item, i) =>
                              i === qIdx ? { ...item, prompt: e.target.value } : item
                            )
                          )
                        }
                        placeholder="نص السؤال"
                        className="w-full px-3 py-2 border border-[#DDD2B5] rounded-lg bg-white text-xs"
                        required
                      />
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {q.options.map((opt, optIdx) => (
                          <div key={optIdx} className="flex items-center gap-2">
                            <input
                              type="radio"
                              name={`correct-${qIdx}`}
                              checked={q.correctIndex === optIdx}
                              onChange={() =>
                                setQuizQuestions((prev) =>
                                  prev.map((item, i) =>
                                    i === qIdx ? { ...item, correctIndex: optIdx } : item
                                  )
                                )
                              }
                              title="تحديد كإجابة صحيحة"
                            />
                            <input
                              type="text"
                              value={opt}
                              onChange={(e) =>
                                setQuizQuestions((prev) =>
                                  prev.map((item, i) =>
                                    i === qIdx
                                      ? {
                                          ...item,
                                          options: item.options.map((o, oi) =>
                                            oi === optIdx ? e.target.value : o
                                          ),
                                        }
                                      : item
                                  )
                                )
                              }
                              placeholder={`الخيار ${optIdx + 1}`}
                              className="w-full px-2.5 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs"
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
                </>
                )}

                <div className="space-y-2 pt-1">
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={quizPublished}
                      onChange={(e) => setQuizPublished(e.target.checked)}
                      className="accent-[#0F5A45]"
                    />
                    <span>نشر الاختبار وفق مواعيد الفتح والإغلاق</span>
                  </label>
                  <label
                    className={`flex items-center gap-2 text-xs font-medium ${
                      quizPublished ? 'text-slate-700 cursor-pointer' : 'text-slate-400 cursor-not-allowed'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={quizPublished && quizNotifyStudents}
                      disabled={!quizPublished}
                      onChange={(e) => setQuizNotifyStudents(e.target.checked)}
                      className="accent-[#0F5A45]"
                    />
                    <span>إرسال إشعار للطلبة عند فتح الاختبار (أزل العلامة للنشر بدون إشعار)</span>
                  </label>
                </div>

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full py-2.5 px-5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer"
                >
                  {editingQuizId
                    ? 'حفظ تعديلات الاختبار'
                    : !quizPublished
                    ? 'حفظ الاختبار كمسودة'
                    : !quizNotifyStudents
                    ? 'نشر الاختبار بدون إشعار'
                    : 'اعتماد ونشر الاختبار'}
                </button>
                  </form>
                )}
              </div>

              <div
                className={`${
                  showQuizForm ? 'lg:col-span-6' : 'lg:col-span-12'
                } bg-white border border-[#E8DFC8] rounded-xl overflow-hidden`}
              >
                {/* Filter Bar for Quizzes */}
                <div className="p-4 bg-[#FBF9F4] border-b border-[#E8DFC8] space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-[#082E23]">
                      الاختبارات المضافة ({filteredAdminQuizzes.length} من {quizzes.length})
                    </h3>
                    {(quizFilterCohortId !== 'all' ||
                      quizFilterLevel !== 'all' ||
                      quizFilterSubject !== 'all' ||
                      quizFilterDate ||
                      quizFilterSearch) && (
                      <button
                        type="button"
                        onClick={() => {
                          setQuizFilterCohortId('all');
                          setQuizFilterLevel('all');
                          setQuizFilterSubject('all');
                          setQuizFilterDate('');
                          setQuizFilterSearch('');
                        }}
                        className="text-xs font-medium text-[#0F5A45] hover:underline cursor-pointer"
                      >
                        مسح الفلاتر
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <select
                      aria-label="تصفية الاختبارات حسب المادة"
                      value={quizFilterSubject}
                      onChange={(e) => setQuizFilterSubject(e.target.value)}
                      className="px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
                    >
                      <option value="all">جميع المواد</option>
                      {SUBJECT_OPTIONS.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>

                    <input
                      type="date"
                      aria-label="تصفية الاختبارات حسب التاريخ"
                      value={quizFilterDate}
                      onChange={(e) => setQuizFilterDate(e.target.value)}
                      className="px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
                    />

                    <select
                      aria-label="تصفية الاختبارات حسب الدفعة"
                      value={quizFilterCohortId}
                      onChange={(e) => {
                        setQuizFilterCohortId(e.target.value);
                        setQuizFilterLevel('all');
                      }}
                      className="px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
                    >
                      <option value="all">جميع الدفعات</option>
                      {cohorts.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>

                    {quizFilterCohortId !== 'all' && quizFilterCohortLevels.length > 1 && (
                      <select
                        aria-label="تصفية الاختبارات حسب المستوى"
                        value={quizFilterLevel}
                        onChange={(e) => setQuizFilterLevel(e.target.value)}
                        className="px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
                      >
                        <option value="all">جميع المستويات</option>
                        {quizFilterCohortLevels.map((lvl) => (
                          <option key={lvl} value={lvl}>
                            {lvl}
                          </option>
                        ))}
                      </select>
                    )}

                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-2 pointer-events-none" />
                      <input
                        type="text"
                        value={quizFilterSearch}
                        onChange={(e) => setQuizFilterSearch(e.target.value)}
                        placeholder="بحث بعنوان الاختبار أو المحاضرة..."
                        className="w-full pr-8 pl-7 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
                      />
                      {quizFilterSearch && (
                        <button
                          type="button"
                          onClick={() => setQuizFilterSearch('')}
                          className="absolute left-2 top-2 text-slate-400 hover:text-[#082E23] cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="divide-y divide-[#E8DFC8]">
                  {filteredAdminQuizzes.length === 0 ? (
                    <p className="p-8 text-center text-sm text-slate-500">
                      {quizzes.length === 0
                        ? 'لا توجد اختبارات مضافة بعد.'
                        : 'لا توجد اختبارات مطابقة للفلتر المختار.'}
                    </p>
                  ) : (
                    filteredAdminQuizzes.map((q) => {
                      const linkedLec = lectureById.get(q.lectureId);
                      const linkedSubject = linkedLec?.subject;
                      const qCohortObj = cohortById.get(q.cohortId) || null;
                      const linkedLvl = linkedLec
                        ? resolveLectureLevel(linkedLec, qCohortObj)
                        : '';
                      return (
                        <div key={q.id} className="p-5 flex items-start justify-between gap-4">
                          <div className="space-y-1">
                            <p className="text-xs text-slate-500 tabular-nums">
                              {cohortMap.get(q.cohortId) || q.cohortId}
                              {linkedLvl ? ` (${linkedLvl})` : ''}
                              {linkedSubject ? (
                                <>
                                  {' · '}
                                  <span className="font-semibold text-[#0F5A45]">
                                    {linkedSubject}
                                  </span>
                                </>
                              ) : null}
                              {' · '}
                              {isExternalQuiz(q) ? (
                                <span className="font-semibold text-[#9E6B0D]">رابط خارجي</span>
                              ) : (
                                `${q.questions.length} أسئلة`
                              )}
                            </p>
                            <h3 className="text-sm font-bold text-[#082E23]">{q.title}</h3>
                            <p className="text-xs text-slate-600 tabular-nums">
                              يفتح: {formatArabicDateShort(q.openAt)} — يغلق:{' '}
                              {formatArabicDateShort(q.closeAt)}
                              {q.isPublished && q.notifyStudents === false && (
                                <span className="text-[#9E6B0D]"> · بدون إشعار</span>
                              )}
                            </p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                const editCohortObj = cohortById.get(q.cohortId) || null;
                                setEditingQuizId(q.id);
                                setQuizCohortId(q.cohortId);
                                setQuizFormLevel(
                                  linkedLec
                                    ? resolveLectureLevel(linkedLec, editCohortObj)
                                    : editCohortObj?.termLabel || ''
                                );
                                setQuizFormSubject(linkedLec?.subject || 'all');
                                setQuizLectureId(q.lectureId);
                                setQuizInstructions(q.instructions);
                                setQuizOpenLocal(toLocalDateTimeInput(q.openAt));
                                setQuizCloseLocal(toLocalDateTimeInput(q.closeAt));
                                setQuizDuration(q.durationMinutes);
                                setQuizPublished(q.isPublished);
                                setQuizNotifyStudents(q.notifyStudents !== false);
                                if (isExternalQuiz(q)) {
                                  setQuizMode('link');
                                  setQuizExternalUrl(q.externalUrl || '');
                                  setQuizQuestions([{ prompt: '', options: ['', '', '', ''], correctIndex: 0 }]);
                                } else {
                                  setQuizMode('questions');
                                  setQuizExternalUrl('');
                                  setQuizQuestions(q.questions);
                                }
                                setWordFileName('');
                                setWordImportInfo(null);
                                setShowQuizForm(true);
                                window.scrollTo({ top: 180, behavior: 'smooth' });
                              }}
                              className="p-2 border border-[#E8DFC8] rounded-lg text-slate-600 hover:bg-[#F5EFE0] cursor-pointer"
                              title="تعديل الاختبار"
                            >
                              <Edit3 className="w-4 h-4" />
                            </button>
                            {confirmDeleteId === q.id ? (
                              <button
                                type="button"
                                onClick={async () => {
                                  await deleteQuiz(q.id);
                                  setConfirmDeleteId(null);
                                  setQuizzes((prev) => prev.filter((item) => item.id !== q.id));
                                  setSubmissions((prev) => prev.filter((s) => s.quizId !== q.id));
                                  setFeedback({
                                    type: 'ok',
                                    text: 'تم حذف الاختبار وجميع نتائجه المسجلة.',
                                  });
                                  onDataChanged('quizzes');
                                }}
                                className="px-3 py-1.5 bg-red-600 text-white text-xs rounded-lg cursor-pointer"
                              >
                                تأكيد
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(q.id)}
                                className="p-2 border border-[#E8DFC8] rounded-lg text-red-600 hover:bg-red-50 cursor-pointer"
                                title="حذف الاختبار"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: STUDENTS & SUBMISSIONS */}
          {tab === 'students' && (
            <div className="space-y-8">
              {/* Single Student Quick Registration + Bulk Excel Import (Primary Admin Only) */}
              {isPrimaryAdmin && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                <div className="lg:col-span-5 bg-white border border-[#E8DFC8] rounded-xl overflow-hidden">
                  <button
                    type="button"
                    aria-expanded={showSingleStudentForm}
                    onClick={() => setShowSingleStudentForm((prev) => !prev)}
                    className="w-full p-5 sm:p-6 flex items-center justify-between gap-3 text-right hover:bg-[#FBF9F4] transition-colors cursor-pointer"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <UserPlus className="w-5 h-5 text-[#0F5A45] shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <h2 className="text-base font-bold text-[#082E23]">
                          تسجيل طالب فردي بالاسم والبريد
                        </h2>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {showSingleStudentForm
                            ? 'اضغط لإغلاق نموذج التسجيل الفردي'
                            : 'اضغط لفتح نموذج إضافة طالب فردي بالاسم والبريد'}
                        </p>
                      </div>
                    </div>
                    <ChevronDown
                      className={`w-5 h-5 text-[#0F5A45] shrink-0 transition-transform ${
                        showSingleStudentForm ? 'rotate-180' : ''
                      }`}
                    />
                  </button>

                  {showSingleStudentForm && (
                    <form
                      onSubmit={handleAddSingleStudent}
                      className="px-6 pb-6 pt-4 border-t border-[#EFE8D5] space-y-4"
                    >

                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">الدفعة</label>
                    <select
                      value={importCohortId || cohorts[0]?.id || ''}
                      onChange={(e) => setImportCohortId(e.target.value)}
                      className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg bg-white text-sm"
                    >
                      {cohorts.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.termLabel})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">اسم الطالب الكامل</label>
                    <input
                      type="text"
                      value={singleStudentName}
                      onChange={(e) => setSingleStudentName(e.target.value)}
                      placeholder="مثال: عبد الرحمن بن صالح"
                      className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                      required
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">البريد الإلكتروني</label>
                    <input
                      type="email"
                      inputMode="email"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      dir="ltr"
                      value={singleStudentEmail}
                      onChange={(e) => setSingleStudentEmail(sanitizeEmailInput(e.target.value))}
                      placeholder="student@gmail.com"
                      className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                      required
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">
                      رقم الهاتف / الواتساب (اختياري)
                    </label>
                    <input
                      type="tel"
                      dir="ltr"
                      value={singleStudentPhone}
                      onChange={(e) => setSingleStudentPhone(e.target.value)}
                      placeholder="01012345678"
                      className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm font-mono"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">
                      كلمة المرور الخاصة بالبريد (٦ خانات فأكثر)
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={singleStudentPassword}
                      onChange={(e) => {
                        const nextVal = e.target.value;
                        setSingleStudentPassword(nextVal);
                        setSingleStudentMustChange(nextVal.trim() === '123456');
                      }}
                      placeholder="123456"
                      className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm font-mono"
                      required
                    />
                  </div>

                  <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={singleStudentMustChange}
                      onChange={(e) => setSingleStudentMustChange(e.target.checked)}
                      className="rounded border-[#DDD2B5] text-[#0F5A45] focus:ring-[#0F5A45]"
                    />
                    <span>طلب تغيير كلمة المرور في أول تسجيل دخول فقط</span>
                  </label>

                  <button
                    type="submit"
                    disabled={busy || cohorts.length === 0}
                    className="w-full py-2.5 px-5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer"
                  >
                    {busy ? 'جارٍ التسجيل...' : 'إدراج الطالب في الدفعة'}
                  </button>
                    </form>
                  )}
                </div>

                {/* Bulk Excel Import Card */}
                <div className="lg:col-span-7 bg-white border border-[#E8DFC8] rounded-xl overflow-hidden">
                  <button
                    type="button"
                    aria-expanded={showExcelImportForm}
                    onClick={() => setShowExcelImportForm((prev) => !prev)}
                    className="w-full p-5 sm:p-6 flex items-center justify-between gap-3 text-right hover:bg-[#FBF9F4] transition-colors cursor-pointer"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <FileSpreadsheet className="w-5 h-5 text-[#C89020] shrink-0 mt-0.5" />
                      <div className="min-w-0 space-y-1">
                        <h2 className="text-base font-bold text-[#082E23]">
                          استيراد جماعي من شيت إكسل (Excel / CSV)
                        </h2>
                        <p className="text-xs text-slate-500">
                          {showExcelImportForm
                            ? 'اضغط لإغلاق نافذة استيراد ملف الإكسل'
                            : 'اضغط لفتح أداة استيراد الطلبة من شيت إكسل أو CSV'}
                        </p>
                      </div>
                    </div>
                    <ChevronDown
                      className={`w-5 h-5 text-[#0F5A45] shrink-0 transition-transform ${
                        showExcelImportForm ? 'rotate-180' : ''
                      }`}
                    />
                  </button>

                  {showExcelImportForm && (
                    <div className="px-6 pb-6 pt-4 border-t border-[#EFE8D5] space-y-5">
                      <p className="text-xs text-slate-600 leading-relaxed">
                        ارفع ملفاً يحتوي على عمود <span className="font-semibold text-slate-800">الاسم</span> وعمود{' '}
                        <span className="font-semibold text-slate-800">البريد الإلكتروني</span> وأعمدة اختيارية لـ{' '}
                        <span className="font-semibold text-slate-800">رقم الهاتف</span> و{' '}
                        <span className="font-semibold text-slate-800">كلمة المرور</span> (وإلا تُعيَّن{' '}
                        <span className="font-mono font-semibold text-slate-900" dir="ltr">123456</span>{' '}
                        مع طلب تغييرها في أول دخول فقط).
                      </p>

                  <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
                    <div className="md:col-span-5 space-y-1">
                      <label className="block text-xs font-medium text-slate-700">الدفعة المستهدفة</label>
                      <select
                        value={importCohortId || cohorts[0]?.id || ''}
                        onChange={(e) => setImportCohortId(e.target.value)}
                        className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg bg-white text-sm"
                      >
                        {cohorts.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name} ({c.termLabel})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="md:col-span-7 space-y-1">
                      <label className="block text-xs font-medium text-slate-700">
                        ملف الطلبة (.xlsx / .xls / .csv)
                      </label>
                      <label className="flex items-center justify-between gap-3 px-4 py-2 border border-dashed border-[#DDD2B5] rounded-lg bg-[#FBF9F4] hover:bg-[#F5EFE0] cursor-pointer text-xs text-slate-700">
                        <span className="inline-flex items-center gap-2 truncate">
                          <Upload className="w-4 h-4 text-[#C89020] shrink-0" />
                          <span className="truncate">
                            {excelFileName || 'اضغط لاختيار ملف الإكسل من جهازك'}
                          </span>
                        </span>
                        <span className="text-[#0F5A45] font-medium shrink-0">استعراض</span>
                        <input
                          type="file"
                          accept=".xlsx,.xls,.csv"
                          onChange={handleExcelFileChange}
                          className="sr-only"
                        />
                      </label>
                    </div>
                  </div>

                  {parsedExcelRows.length > 0 && (
                    <div className="border border-[#E8DFC8] rounded-lg overflow-hidden space-y-3 bg-[#FBF9F4] p-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <p className="text-xs font-medium text-[#082E23]">
                          تمت قراءة <span className="font-bold text-[#0F5A45] tabular-nums">{parsedExcelRows.length}</span> طالب صالح للتسجيل
                          {excelInvalidCount > 0 && (
                            <span className="text-[#9E6B0D] mr-2">
                              (وتجاوز {excelInvalidCount} صف غير مكتمل)
                            </span>
                          )}
                        </p>
                        <button
                          type="button"
                          disabled={busy || cohorts.length === 0}
                          onClick={handleConfirmExcelImport}
                          className="px-4 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer tabular-nums"
                        >
                          {busy && excelImportProgress
                            ? `جارٍ تسجيل الطلبة (${excelImportProgress.processed} / ${excelImportProgress.total})...`
                            : busy
                            ? 'جارٍ تسجيل الطلبة...'
                            : `اعتماد وتسجيل ${parsedExcelRows.length} طالب بالباسورد (123456)`}
                        </button>
                      </div>

                      <div className="bg-white border border-[#E8DFC8] rounded-lg overflow-x-auto">
                        <table className="w-full text-right text-xs">
                          <thead className="bg-[#FBF9F4] border-b border-[#E8DFC8] text-slate-600">
                            <tr>
                              <th className="py-2 px-3 font-semibold">#</th>
                              <th className="py-2 px-3 font-semibold">اسم الطالب</th>
                              <th className="py-2 px-3 font-semibold">رقم الهاتف</th>
                              <th className="py-2 px-3 font-semibold">البريد الإلكتروني</th>
                              <th className="py-2 px-3 font-semibold">كلمة المرور</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#EFE8D5]">
                            {parsedExcelRows.slice(0, 8).map((row, idx) => (
                              <tr key={`${row.email}-${idx}`}>
                                <td className="py-2 px-3 text-slate-500 tabular-nums">{idx + 1}</td>
                                <td className="py-2 px-3 font-medium text-[#082E23]">{row.fullName}</td>
                                <td className="py-2 px-3 font-mono text-slate-600" dir="ltr">
                                  {row.phone || '—'}
                                </td>
                                <td className="py-2 px-3 font-mono text-slate-600" dir="ltr">
                                  {row.email}
                                </td>
                                <td className="py-2 px-3 text-slate-600">
                                  {row.password ? 'محددة بالملف' : '123456'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {parsedExcelRows.length > 8 && (
                          <p className="px-3 py-2 text-[11px] text-slate-500 border-t border-[#EFE8D5]">
                            ... و {parsedExcelRows.length - 8} طالب آخر سيتم تسجيلهم في نفس الدفعة.
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                    </div>
                  )}
                </div>
              </div>
              )}

              {/* Unified Students Roster (Excel pre-enrolled + Active/Suspended Students) */}
              <div className="bg-white border border-[#E8DFC8] rounded-xl overflow-hidden">
                <div className="px-6 py-4 border-b border-[#E8DFC8] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-bold text-[#082E23]">الطلبة المسجلون</h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      تشمل القائمة جميع الطلبة المضافين عبر ملف الإكسل أو التسجيل الفردي أو الدخول المباشر.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="تصفية الطلبة حسب الدفعة"
                      value={studentRosterCohortFilter}
                      onChange={(e) => {
                        const nextScope = e.target.value;
                        setStudentRosterCohortFilter(nextScope);
                        void ensureCohortDataLoaded(nextScope, false);
                      }}
                      className="px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-[#FFFDF8] text-xs text-[#082E23]"
                    >
                      {cohorts.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                      <option value="all">جميع الدفعات (تحميل الكل)</option>
                    </select>

                    <div className="relative min-w-[200px]">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
                      <input
                        type="text"
                        value={studentRosterSearch}
                        onChange={(e) => setStudentRosterSearch(e.target.value)}
                        placeholder="بحث بالرقم أو الاسم أو البريد أو الهاتف..."
                        className="w-full pr-8 pl-7 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
                      />
                      {studentRosterSearch && (
                        <button
                          type="button"
                          onClick={() => setStudentRosterSearch('')}
                          className="absolute left-2 top-2 text-slate-400 hover:text-[#082E23] cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    <span className="text-xs text-slate-500 tabular-nums px-1">
                      {filteredUnifiedStudents.length} طالب
                    </span>

                    {isPrimaryAdmin && unifiedStudents.length > 0 && (
                      <button
                        type="button"
                        disabled={busy || studentsLoading}
                        onClick={async () => {
                          setBusy(true);
                          setFeedback(null);
                          try {
                            const scopedCohortId =
                              studentRosterCohortFilter === 'all'
                                ? undefined
                                : studentRosterCohortFilter;
                            const res = await assignSequentialStudentNumbers({
                              students,
                              preEnrolled: preEnrolledList,
                              submissions,
                              cohortId: scopedCohortId,
                            });
                            setFeedback({
                              type: 'ok',
                              text: `تم ترقيم ${res.assignedCount} طالباً بالتسلسل (من 1 إلى ${res.assignedCount}).`,
                            });
                            await ensureCohortDataLoaded(studentRosterCohortFilter, true);
                          } catch (err) {
                            setFeedback({
                              type: 'err',
                              text: getFriendlyFirestoreErrorMessage(
                                err,
                                'تعذر ترقيم الطلاب تلقائياً.'
                              ),
                            });
                          } finally {
                            setBusy(false);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#C89020]/60 bg-[#FBF9F4] hover:bg-[#F5EFE0] text-xs font-medium text-[#9E6B0D] disabled:opacity-60 cursor-pointer"
                        title="ترقيم الطلبة بالتسلسل من 1 ليسهل تقسيمهم على مشرفي المتابعة"
                      >
                        <Layers className="w-3.5 h-3.5" />
                        <span>ترقيم تلقائي</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={studentsLoading}
                      onClick={() => void ensureCohortDataLoaded(studentRosterCohortFilter, true)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#DDD2B5] bg-[#FFFDF8] hover:bg-[#F5EFE0] text-xs font-medium text-[#0F5A45] disabled:opacity-60 cursor-pointer"
                      title="تحديث قائمة طلبة الدفعة المختارة من قاعدة البيانات"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${studentsLoading ? 'animate-spin' : ''}`}
                      />
                      <span>{studentsLoading ? 'جارٍ التحديث...' : 'تحديث القائمة'}</span>
                    </button>
                  </div>
                </div>

                {studentsLoading && unifiedStudents.length === 0 ? (
                  <p className="p-8 text-center text-sm text-slate-500">
                    جارٍ تحميل قائمة الطلبة والنتائج...
                  </p>
                ) : filteredUnifiedStudents.length === 0 ? (
                  <p className="p-8 text-center text-sm text-slate-500">
                    {unifiedStudents.length === 0
                      ? 'لا يوجد طلبة مسجلون بعد.'
                      : 'لا توجد نتائج مطابقة للبحث أو الدفعة المختارة.'}
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-right text-sm">
                      <thead className="bg-[#FBF9F4] border-b border-[#E8DFC8] text-xs text-slate-600">
                        <tr>
                          <th className="py-3 px-4 font-semibold">#</th>
                          <th className="py-3 px-4 font-semibold">الاسم</th>
                          <th className="py-3 px-4 font-semibold">رقم الهاتف</th>
                          <th className="py-3 px-4 font-semibold">البريد الإلكتروني</th>
                          <th className="py-3 px-4 font-semibold">الدفعة</th>
                          <th className="py-3 px-4 font-semibold">الحالة</th>
                          {isPrimaryAdmin && <th className="py-3 px-4 font-semibold">إجراء</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EFE8D5]">
                        {filteredUnifiedStudents.slice(0, studentsVisibleCount).map((st) => {
                          const isEditingThis = editingStudentKey === st.key;
                          const isResettingThis = resettingStudentKey === st.key;
                          return (
                            <Fragment key={st.key}>
                              <tr className="hover:bg-[#FBF9F4]/60">
                                <td className="py-3.5 px-4 text-xs font-semibold text-[#0F5A45] tabular-nums">
                                  {st.studentNumber ?? '—'}
                                </td>
                                <td className="py-3.5 px-4 font-medium text-[#082E23]">{st.fullName}</td>
                                <td className="py-3.5 px-4 font-mono text-xs text-slate-600 tabular-nums" dir="ltr">
                                  {st.phone || '—'}
                                </td>
                                <td className="py-3.5 px-4 font-mono text-xs text-slate-600" dir="ltr">
                                  {st.email}
                                </td>
                                <td className="py-3.5 px-4 text-slate-700">{st.cohortName}</td>
                                <td className="py-3.5 px-4 text-xs">
                                  {st.status === 'active' ? (
                                    <span className="font-medium text-[#0F5A45]">نشط</span>
                                  ) : st.status === 'suspended' ? (
                                    <span className="font-medium text-red-700">موقوف</span>
                                  ) : (
                                    <span className="font-medium text-[#9E6B0D]">
                                      مسجّل (بانتظار أول دخول)
                                    </span>
                                  )}
                                </td>
                                {isPrimaryAdmin && (
                                <td className="py-3.5 px-4">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (isEditingThis) {
                                          setEditingStudentKey(null);
                                        } else {
                                          setEditingStudentKey(st.key);
                                          setEditStudentName(st.fullName);
                                          setEditStudentPhone(st.phone || '');
                                          setEditStudentCohortId(st.cohortId);
                                          setEditStudentNumber(
                                            st.studentNumber ? String(st.studentNumber) : ''
                                          );
                                          setResettingStudentKey(null);
                                        }
                                      }}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 border border-[#DDD2B5] rounded-lg text-xs font-medium text-[#082E23] hover:bg-[#F5EFE0] cursor-pointer"
                                      title="تعديل بيانات الطالب أو رقمه أو الدفعة"
                                    >
                                      <Edit3 className="w-3.5 h-3.5 text-[#0F5A45]" />
                                      <span>تعديل</span>
                                    </button>

                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (isResettingThis) {
                                          setResettingStudentKey(null);
                                        } else {
                                          setResettingStudentKey(st.key);
                                          setResetStudentPassInput('123456');
                                          setResetStudentMustChange(true);
                                          setEditingStudentKey(null);
                                        }
                                      }}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 border border-[#DDD2B5] rounded-lg text-xs font-medium text-[#082E23] hover:bg-[#F5EFE0] cursor-pointer"
                                      title="إعادة تعيين كلمة المرور"
                                    >
                                      <KeyRound className="w-3.5 h-3.5 text-[#C89020]" />
                                      <span>كلمة المرور</span>
                                    </button>

                                    {st.studentDocId && (
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          const nextStatus =
                                            st.status === 'active' ? 'suspended' : 'active';
                                          await updateStudentStatus(st.studentDocId!, nextStatus);
                                          setStudents((prev) =>
                                            prev.map((s) =>
                                              s.id === st.studentDocId
                                                ? { ...s, status: nextStatus }
                                                : s
                                            )
                                          );
                                        }}
                                        className="text-xs font-medium text-slate-700 hover:text-[#0F5A45] underline cursor-pointer"
                                      >
                                        {st.status === 'active' ? 'إيقاف مؤقت' : 'تفعيل الحساب'}
                                      </button>
                                    )}

                                    {(st.studentDocId || st.preEnrolledId) &&
                                      (confirmDeleteId === st.key ? (
                                        <div className="inline-flex items-center gap-1.5">
                                          <button
                                            type="button"
                                            disabled={busy}
                                            onClick={async () => {
                                              setBusy(true);
                                              setFeedback(null);
                                              try {
                                                await deleteStudentRecord({
                                                  studentDocId: st.studentDocId,
                                                  preEnrolledId: st.preEnrolledId,
                                                });
                                                setConfirmDeleteId(null);
                                                if (st.studentDocId) {
                                                  setStudents((prev) =>
                                                    prev.filter((s) => s.id !== st.studentDocId)
                                                  );
                                                }
                                                if (st.preEnrolledId) {
                                                  setPreEnrolledList((prev) =>
                                                    prev.filter((p) => p.id !== st.preEnrolledId)
                                                  );
                                                }
                                                setFeedback({
                                                  type: 'ok',
                                                  text: `تم حذف الطالب "${st.fullName}" من قوائم الأكاديمية.`,
                                                });
                                              } catch {
                                                setFeedback({
                                                  type: 'err',
                                                  text: 'تعذر حذف الطالب حالياً. يرجى المحاولة مرة أخرى.',
                                                });
                                              } finally {
                                                setBusy(false);
                                              }
                                            }}
                                            className="px-2.5 py-1 bg-red-600 text-white text-xs rounded-lg hover:bg-red-700 disabled:opacity-60 cursor-pointer"
                                          >
                                            تأكيد الحذف
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setConfirmDeleteId(null)}
                                            className="px-2 py-1 border border-[#DDD2B5] bg-white text-xs text-slate-700 rounded-lg hover:bg-[#F5EFE0] cursor-pointer"
                                          >
                                            إلغاء
                                          </button>
                                        </div>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() => setConfirmDeleteId(st.key)}
                                          className="inline-flex items-center gap-1 px-2.5 py-1 border border-[#E8DFC8] rounded-lg text-xs text-red-600 hover:bg-red-50 cursor-pointer"
                                          title="حذف الطالب"
                                        >
                                          <Trash2 className="w-3.5 h-3.5" />
                                          <span>حذف</span>
                                        </button>
                                      ))}
                                  </div>
                                </td>
                                )}
                              </tr>

                              {isPrimaryAdmin && isEditingThis && (
                                <tr className="bg-[#FBF9F4]">
                                  <td colSpan={7} className="px-5 py-4">
                                    <form
                                      onSubmit={async (e) => {
                                        e.preventDefault();
                                        const cleanName = editStudentName.trim();
                                        const cleanPhone = editStudentPhone.trim();
                                        const targetCohort =
                                          cohorts.find((c) => c.id === editStudentCohortId) ||
                                          cohorts[0];
                                        if (cleanName.length < 2 || !targetCohort) {
                                          setFeedback({
                                            type: 'err',
                                            text: 'يرجى إدخال اسم الطالب الكامل (حرفان على الأقل) واختيار الدفعة.',
                                          });
                                          return;
                                        }
                                        setBusy(true);
                                        setFeedback(null);
                                        try {
                                          const phoneChanged = cleanPhone !== (st.phone || '');
                                          const parsedNum = editStudentNumber.trim()
                                            ? Math.floor(Number(editStudentNumber))
                                            : undefined;
                                          const validStudentNumber =
                                            parsedNum &&
                                            Number.isFinite(parsedNum) &&
                                            parsedNum >= 1 &&
                                            parsedNum <= FIELD_LIMITS.maxStudentNumber
                                              ? parsedNum
                                              : undefined;
                                          await updateStudentProfileAdmin({
                                            studentDocId: st.studentDocId,
                                            preEnrolledId: st.preEnrolledId,
                                            fullName: cleanName,
                                            phone: phoneChanged ? cleanPhone : undefined,
                                            cohortId: targetCohort.id,
                                            cohortName: targetCohort.name,
                                            studentNumber: validStudentNumber,
                                          });
                                          if (st.studentDocId) {
                                            setStudents((prev) =>
                                              prev.map((s) =>
                                                s.id === st.studentDocId
                                                  ? {
                                                      ...s,
                                                      fullName: cleanName,
                                                      ...(phoneChanged ? { phone: cleanPhone } : {}),
                                                      ...(validStudentNumber
                                                        ? { studentNumber: validStudentNumber }
                                                        : {}),
                                                      cohortId: targetCohort.id,
                                                      cohortName: targetCohort.name,
                                                    }
                                                  : s
                                              )
                                            );
                                          }
                                          if (st.preEnrolledId) {
                                            setPreEnrolledList((prev) =>
                                              prev.map((p) =>
                                                p.id === st.preEnrolledId
                                                  ? {
                                                      ...p,
                                                      fullName: cleanName,
                                                      ...(phoneChanged ? { phone: cleanPhone } : {}),
                                                      ...(validStudentNumber
                                                        ? { studentNumber: validStudentNumber }
                                                        : {}),
                                                      cohortId: targetCohort.id,
                                                      cohortName: targetCohort.name,
                                                    }
                                                  : p
                                              )
                                            );
                                          }
                                          setEditingStudentKey(null);
                                          setFeedback({
                                            type: 'ok',
                                            text: `تم تحديث بيانات الطالب "${cleanName}" بنجاح.`,
                                          });
                                        } catch {
                                          setFeedback({
                                            type: 'err',
                                            text: 'تعذر تحديث بيانات الطالب. يرجى المحاولة مرة أخرى.',
                                          });
                                        } finally {
                                          setBusy(false);
                                        }
                                      }}
                                      className="flex flex-wrap items-end gap-3"
                                    >
                                      <div className="w-24 space-y-1">
                                        <label className="block text-xs font-medium text-slate-700">
                                          رقم الطالب
                                        </label>
                                        <input
                                          type="number"
                                          min={1}
                                          max={FIELD_LIMITS.maxStudentNumber}
                                          value={editStudentNumber}
                                          onChange={(e) => setEditStudentNumber(e.target.value)}
                                          placeholder="1"
                                          className="w-full px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs font-mono tabular-nums text-[#082E23]"
                                        />
                                      </div>

                                      <div className="flex-1 min-w-[180px] space-y-1">
                                        <label className="block text-xs font-medium text-slate-700">
                                          الاسم الكامل للطالب
                                        </label>
                                        <input
                                          type="text"
                                          value={editStudentName}
                                          onChange={(e) => setEditStudentName(e.target.value)}
                                          className="w-full px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
                                          required
                                        />
                                      </div>

                                      <div className="min-w-[160px] space-y-1">
                                        <label className="block text-xs font-medium text-slate-700">
                                          رقم الهاتف
                                        </label>
                                        <input
                                          type="tel"
                                          dir="ltr"
                                          value={editStudentPhone}
                                          onChange={(e) => setEditStudentPhone(e.target.value)}
                                          placeholder="01012345678"
                                          className="w-full px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs font-mono text-[#082E23]"
                                        />
                                      </div>

                                      <div className="min-w-[180px] space-y-1">
                                        <label className="block text-xs font-medium text-slate-700">
                                          الدفعة
                                        </label>
                                        <select
                                          value={editStudentCohortId}
                                          onChange={(e) => setEditStudentCohortId(e.target.value)}
                                          className="w-full px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
                                        >
                                          {cohorts.map((c) => (
                                            <option key={c.id} value={c.id}>
                                              {c.name}
                                            </option>
                                          ))}
                                        </select>
                                      </div>

                                      <div className="flex items-center gap-2">
                                        <button
                                          type="submit"
                                          disabled={busy}
                                          className="px-4 py-1.5 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer"
                                        >
                                          حفظ التعديل
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setEditingStudentKey(null)}
                                          className="px-3 py-1.5 border border-[#DDD2B5] bg-white text-xs text-slate-700 rounded-lg hover:bg-[#F5EFE0] cursor-pointer"
                                        >
                                          إلغاء
                                        </button>
                                      </div>
                                    </form>
                                  </td>
                                </tr>
                              )}

                              {isResettingThis && (
                                <tr className="bg-[#FBF9F4]">
                                  <td colSpan={7} className="px-5 py-4">
                                    {!st.studentDocId && st.preEnrolledId ? (
                                      <form
                                        onSubmit={async (e) => {
                                          e.preventDefault();
                                          if (resetStudentPassInput.trim().length < 6) {
                                            setFeedback({
                                              type: 'err',
                                              text: 'يجب أن تتكون كلمة المرور من ٦ خانات على الأقل.',
                                            });
                                            return;
                                          }
                                          setBusy(true);
                                          setFeedback(null);
                                          try {
                                            await resetPreEnrolledStudentPassword({
                                              preEnrolledId: st.preEnrolledId!,
                                              plainPassword: resetStudentPassInput,
                                              mustChangePassword: resetStudentMustChange,
                                            });
                                            setPreEnrolledList((prev) =>
                                              prev.map((p) =>
                                                p.id === st.preEnrolledId
                                                  ? {
                                                      ...p,
                                                      mustChangePassword: resetStudentMustChange,
                                                    }
                                                  : p
                                              )
                                            );
                                            setResettingStudentKey(null);
                                            setFeedback({
                                              type: 'ok',
                                              text: `تم إعادة تعيين كلمة المرور للطالب "${st.fullName}" إلى (${resetStudentPassInput.trim()}) بنجاح.`,
                                            });
                                          } catch {
                                            setFeedback({
                                              type: 'err',
                                              text: 'تعذر تحديث كلمة المرور. يرجى المحاولة مرة أخرى.',
                                            });
                                          } finally {
                                            setBusy(false);
                                          }
                                        }}
                                        className="flex flex-wrap items-end gap-3"
                                      >
                                        <div className="min-w-[210px] space-y-1">
                                          <label className="block text-xs font-medium text-slate-700">
                                            كلمة المرور الجديدة (٦ خانات فأكثر)
                                          </label>
                                          <input
                                            type="text"
                                            dir="ltr"
                                            value={resetStudentPassInput}
                                            onChange={(e) =>
                                              setResetStudentPassInput(e.target.value)
                                            }
                                            className="w-full px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
                                            required
                                          />
                                        </div>

                                        <label className="inline-flex items-center gap-2 text-xs text-slate-700 pb-1.5 cursor-pointer">
                                          <input
                                            type="checkbox"
                                            checked={resetStudentMustChange}
                                            onChange={(e) =>
                                              setResetStudentMustChange(e.target.checked)
                                            }
                                            className="accent-[#0F5A45]"
                                          />
                                          <span>إلزام الطالب بتغييرها عند أول دخول</span>
                                        </label>

                                        <div className="flex items-center gap-2">
                                          <button
                                            type="submit"
                                            disabled={busy}
                                            className="px-4 py-1.5 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer"
                                          >
                                            اعتماد كلمة المرور
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setResettingStudentKey(null)}
                                            className="px-3 py-1.5 border border-[#DDD2B5] bg-white text-xs text-slate-700 rounded-lg hover:bg-[#F5EFE0] cursor-pointer"
                                          >
                                            إلغاء
                                          </button>
                                        </div>
                                      </form>
                                    ) : (
                                      <div className="flex flex-wrap items-center justify-between gap-3">
                                        <p className="text-xs text-slate-700 leading-relaxed">
                                          حساب الطالب <span className="font-bold">{st.fullName}</span> مفعّل بالفعل. يمكنك إرسال رابط تعيين كلمة مرور جديدة لبريده الإلكتروني فوراً، أو إلزامه بتغيير كلمة المرور عند دخوله القادم:
                                        </p>
                                        <div className="flex flex-wrap items-center gap-2">
                                          <button
                                            type="button"
                                            disabled={busy}
                                            onClick={async () => {
                                              setBusy(true);
                                              setFeedback(null);
                                              try {
                                                await sendPasswordResetEmail(auth, st.email);
                                                setResettingStudentKey(null);
                                                setFeedback({
                                                  type: 'ok',
                                                  text: `تم إرسال رابط إعادة تعيين كلمة المرور إلى البريد الإلكتروني (${st.email}) بنجاح.`,
                                                });
                                              } catch {
                                                setFeedback({
                                                  type: 'err',
                                                  text: 'تعذر إرسال رابط إعادة تعيين كلمة المرور. تأكد من تفعيل الحساب أو أعد المحاولة بعد قليل.',
                                                });
                                              } finally {
                                                setBusy(false);
                                              }
                                            }}
                                            className="px-4 py-1.5 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer"
                                          >
                                            إرسال رابط إعادة تعيين للبريد
                                          </button>

                                          {st.studentDocId && (
                                            <button
                                              type="button"
                                              disabled={busy}
                                              onClick={async () => {
                                                setBusy(true);
                                                setFeedback(null);
                                                try {
                                                  await flagStudentMustChangePassword(
                                                    st.studentDocId!,
                                                    true
                                                  );
                                                  setStudents((prev) =>
                                                    prev.map((s) =>
                                                      s.id === st.studentDocId
                                                        ? { ...s, mustChangePassword: true }
                                                        : s
                                                    )
                                                  );
                                                  setResettingStudentKey(null);
                                                  setFeedback({
                                                    type: 'ok',
                                                    text: `سيُطلب من الطالب "${st.fullName}" تعيين كلمة مرور جديدة عند دخوله القادم.`,
                                                  });
                                                } catch {
                                                  setFeedback({
                                                    type: 'err',
                                                    text: 'تعذر تحديث إعدادات كلمة المرور للطالب.',
                                                  });
                                                } finally {
                                                  setBusy(false);
                                                }
                                              }}
                                              className="px-3 py-1.5 border border-[#DDD2B5] bg-white text-xs font-medium text-[#082E23] rounded-lg hover:bg-[#F5EFE0] disabled:opacity-60 cursor-pointer"
                                            >
                                              إلزام بتغييرها عند الدخول القادم
                                            </button>
                                          )}

                                          <button
                                            type="button"
                                            onClick={() => setResettingStudentKey(null)}
                                            className="px-3 py-1.5 border border-[#DDD2B5] bg-white text-xs text-slate-700 rounded-lg hover:bg-[#F5EFE0] cursor-pointer"
                                          >
                                            إغلاق
                                          </button>
                                        </div>
                                      </div>
                                    )}
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>

                    {filteredUnifiedStudents.length > studentsVisibleCount && (
                      <div className="px-5 py-3.5 bg-[#FBF9F4] border-t border-[#E8DFC8] flex flex-wrap items-center justify-between gap-3">
                        <span className="text-xs text-slate-600 tabular-nums">
                          عرض {Math.min(studentsVisibleCount, filteredUnifiedStudents.length)} من أصل {filteredUnifiedStudents.length} طالب
                        </span>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setStudentsVisibleCount((prev) => prev + 100)}
                            className="px-3.5 py-1.5 bg-white border border-[#DDD2B5] rounded-lg text-xs font-medium text-[#0F5A45] hover:bg-[#F5EFE0] cursor-pointer"
                          >
                            عرض المزيد (+100)
                          </button>
                          {filteredUnifiedStudents.length - studentsVisibleCount > 250 && (
                            <button
                              type="button"
                              onClick={() => setStudentsVisibleCount((prev) => prev + 250)}
                              className="px-3.5 py-1.5 bg-white border border-[#DDD2B5] rounded-lg text-xs font-medium text-[#082E23] hover:bg-[#F5EFE0] cursor-pointer"
                            >
                              +250 طالب
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setStudentsVisibleCount(filteredUnifiedStudents.length)}
                            className="px-3.5 py-1.5 bg-[#0F5A45] text-white rounded-lg text-xs font-medium hover:bg-[#0B4635] cursor-pointer"
                          >
                            عرض الكل ({filteredUnifiedStudents.length})
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 5: QUIZ RESULTS & LEADERBOARD (SEPARATED FROM STUDENTS) */}
          {tab === 'results' && (
            <div className="space-y-4">
              <AdminResultsExplorer
                cohorts={cohorts}
                lectures={lectures}
                quizzes={quizzes}
                submissions={submissions}
                unifiedStudents={unifiedStudents}
                loadingCohortData={studentsLoading}
                isSupervisor={isSupervisor}
                supervisorRangeLabel={supervisorRangeLabel}
                onCohortSelected={(cId) => {
                  void ensureCohortDataLoaded(cId, false);
                }}
                onRefreshCohortData={(cId) => {
                  void ensureCohortDataLoaded(cId, true);
                }}
              />
            </div>
          )}

          {/* TAB 5: ALLOWED ADMIN EMAILS & SOCIAL SETTINGS (PRIMARY OWNER ONLY) */}
          {tab === 'admins' && isBootstrappedOwner && (
            <div className="space-y-8">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const cleanName = newAdminName.trim();
                  const emailVal = sanitizeEmailInput(newAdminEmail).toLowerCase();
                  if (cleanName.length < 2) {
                    setFeedback({
                      type: 'err',
                      text: 'يرجى كتابة اسم المشرف (حرفان على الأقل).',
                    });
                    return;
                  }
                  if (!emailVal || !emailVal.includes('@')) return;
                  if (newAdminPassword.trim().length < 6) {
                    setFeedback({
                      type: 'err',
                      text: 'يرجى تحديد كلمة مرور خاصة بهذا المشرف لا تقل عن ٦ خانات.',
                    });
                    return;
                  }
                  setBusy(true);
                  setFeedback(null);
                  try {
                    const rangeStartNum =
                      newAdminRole === 'supervisor'
                        ? Math.max(1, Math.floor(Number(newAdminRangeStart) || 1))
                        : undefined;
                    const rangeEndNum =
                      newAdminRole === 'supervisor'
                        ? Math.max(rangeStartNum || 1, Math.floor(Number(newAdminRangeEnd) || 50))
                        : undefined;
                    await addAdminEmail(emailVal, cleanName, newAdminNote, newAdminPassword, {
                      role: newAdminRole,
                      assignedRangeStart: rangeStartNum,
                      assignedRangeEnd: rangeEndNum,
                      assignedCohortId:
                        newAdminRole === 'supervisor' ? newAdminCohortId || undefined : undefined,
                    });
                    setNewAdminName('');
                    setNewAdminEmail('');
                    setNewAdminNote('');
                    setNewAdminPassword('');
                    setNewAdminRole('primary');
                    setNewAdminRangeStart('1');
                    setNewAdminRangeEnd('50');
                    setNewAdminCohortId('');
                    setFeedback({
                      type: 'ok',
                      text:
                        newAdminRole === 'supervisor'
                          ? `تمت إضافة مشرف المتابعة "${cleanName}" للطلاب من رقم ${rangeStartNum} إلى ${rangeEndNum}.`
                          : `تمت إضافة المشرف الرئيسي "${cleanName}" (${emailVal}) وتعيين كلمة المرور الخاصة به.`,
                    });
                    await refreshAdmins();
                  } catch {
                    setFeedback({ type: 'err', text: 'تعذر إضافة المشرف. تأكد من صحة البيانات.' });
                  } finally {
                    setBusy(false);
                  }
                }}
                className="lg:col-span-5 bg-white border border-[#E8DFC8] rounded-xl p-6 space-y-4"
              >
                <h2 className="text-xl font-bold text-[#082E23]">إضافة مشرف جديد بالبريد</h2>
                <p className="text-xs text-slate-600 leading-relaxed">
                  فقط المشرف الأساسي والمشرفون المدرجون في هذه القائمة يُسمح لهم بالدخول إلى لوحة الإدارة بكلمة المرور المحددة لكل مشرف.
                </p>

                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">اسم المشرف</label>
                  <input
                    type="text"
                    value={newAdminName}
                    onChange={(e) => setNewAdminName(e.target.value)}
                    placeholder="مثال: أ. سارة المنصور"
                    className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">البريد الإلكتروني</label>
                  <input
                    type="email"
                    inputMode="email"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    dir="ltr"
                    value={newAdminEmail}
                    onChange={(e) => setNewAdminEmail(sanitizeEmailInput(e.target.value))}
                    placeholder="supervisor@gmail.com"
                    className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">
                    كلمة المرور الخاصة بهذا البريد الإداري (٦ خانات فأكثر)
                  </label>
                  <input
                    type="password"
                    value={newAdminPassword}
                    onChange={(e) => setNewAdminPassword(e.target.value)}
                    placeholder="كلمة مرور فتح تبويب الإدارة"
                    className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">الصفة / الملاحظة (اختياري)</label>
                  <input
                    type="text"
                    value={newAdminNote}
                    onChange={(e) => setNewAdminNote(e.target.value)}
                    placeholder="مثال: مشرف الدفعة الثانية"
                    className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                  />
                </div>

                <div className="space-y-2 pt-2 border-t border-[#EFE8D5]">
                  <label className="block text-xs font-semibold text-[#082E23]">نوع الصلاحية</label>
                  <select
                    value={newAdminRole}
                    onChange={(e) => setNewAdminRole(e.target.value as AdminRole)}
                    className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg bg-white text-sm"
                  >
                    <option value="primary">مشرف رئيسي (كامل الصلاحيات وجميع الطلبة)</option>
                    <option value="supervisor">مشرف متابعة (نطاق أرقام طلاب محدد فقط)</option>
                  </select>
                  {newAdminRole === 'supervisor' && (
                    <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg p-3 space-y-2.5">
                      <div className="grid grid-cols-2 gap-2.5">
                        <div className="space-y-1">
                          <label className="block text-[11px] font-medium text-slate-600">من رقم طالب</label>
                          <input
                            type="number"
                            min={1}
                            max={FIELD_LIMITS.maxStudentNumber}
                            value={newAdminRangeStart}
                            onChange={(e) => setNewAdminRangeStart(e.target.value)}
                            className="w-full px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs tabular-nums"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="block text-[11px] font-medium text-slate-600">إلى رقم طالب</label>
                          <input
                            type="number"
                            min={1}
                            max={FIELD_LIMITS.maxStudentNumber}
                            value={newAdminRangeEnd}
                            onChange={(e) => setNewAdminRangeEnd(e.target.value)}
                            className="w-full px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs tabular-nums"
                          />
                        </div>
                      </div>
                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-slate-600">تخصيص دفعة (اختياري)</label>
                        <select
                          value={newAdminCohortId}
                          onChange={(e) => setNewAdminCohortId(e.target.value)}
                          className="w-full px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs"
                        >
                          <option value="">جميع الدفعات ضمن هذا النطاق</option>
                          {cohorts.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full py-2.5 px-5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer"
                >
                  إضافة إلى قائمة المشرفين
                </button>
              </form>

              <div className="lg:col-span-7 bg-white border border-[#E8DFC8] rounded-xl divide-y divide-[#E8DFC8]">
                <div className="p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-bold text-[#082E23]">
                          {primaryAdminDisplayName || 'المشرف الأساسي'}
                        </p>
                        <span className="text-xs font-medium text-[#9E6B0D]">المشرف الأساسي (دائم)</span>
                      </div>
                      <p className="text-xs font-mono text-slate-600" dir="ltr">
                        {BOOTSTRAPPED_ADMIN_EMAIL}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setEditingPrimaryAdminName(!editingPrimaryAdminName);
                        setPrimaryAdminNameInput(primaryAdminDisplayName);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#E8DFC8] rounded-lg text-xs font-medium text-[#082E23] hover:bg-[#F5EFE0] cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5 text-[#0F5A45]" />
                      <span>تعديل الاسم</span>
                    </button>
                  </div>

                  {editingPrimaryAdminName && auth.currentUser && (
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#EFE8D5]">
                      <input
                        type="text"
                        value={primaryAdminNameInput}
                        onChange={(e) => setPrimaryAdminNameInput(e.target.value)}
                        placeholder="اكتب اسم المشرف الأساسي"
                        className="flex-1 min-w-[200px] px-3 py-1.5 border border-[#DDD2B5] rounded-lg text-xs"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          if (!auth.currentUser) return;
                          if (primaryAdminNameInput.trim().length < 2) {
                            setFeedback({
                              type: 'err',
                              text: 'يجب أن يتكون اسم المشرف من حرفين على الأقل.',
                            });
                            return;
                          }
                          setBusy(true);
                          try {
                            const saved = await saveAdminDisplayName({
                              uid: auth.currentUser.uid,
                              email: BOOTSTRAPPED_ADMIN_EMAIL,
                              name: primaryAdminNameInput,
                            });
                            setEditingPrimaryAdminName(false);
                            setFeedback({
                              type: 'ok',
                              text: `تم حفظ اسم المشرف الأساسي "${saved}".`,
                            });
                            await refreshAdmins();
                            onDataChanged('admins');
                          } catch (err) {
                            setFeedback({
                              type: 'err',
                              text: getFriendlyFirestoreErrorMessage(err, 'تعذر حفظ اسم المشرف.'),
                            });
                          } finally {
                            setBusy(false);
                          }
                        }}
                        className="px-3.5 py-1.5 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] cursor-pointer"
                      >
                        حفظ
                      </button>
                    </div>
                  )}
                </div>

                {adminEmails.length === 0 ? (
                  <p className="p-6 text-sm text-slate-500">
                    لا توجد إيميلات إضافية مضافة حالياً غير البريد الأساسي.
                  </p>
                ) : (
                  adminEmails.map((entry) => {
                    const matchingAdmin = adminRecordByEmail.get(entry.email.trim().toLowerCase());
                    const { name: displayName, note: displayNote } = extractAdminDisplayInfo(
                      entry,
                      matchingAdmin
                    );
                    const isEditingInfo = editingAdminInfoEmail === entry.email;
                    const isEditingPass = editingAdminEmail === entry.email;

                    return (
                      <div key={entry.id} className="p-5 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-4">
                          <div className="space-y-0.5">
                            <p className="text-sm font-bold text-[#082E23]">
                              {displayName || 'مشرف بدون اسم محدد'}
                            </p>
                            <p className="text-xs font-mono text-slate-600" dir="ltr">
                              {entry.email}
                            </p>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                              <span
                                className={
                                  (entry.role || matchingAdmin?.role) === 'supervisor'
                                    ? 'font-semibold text-[#9E6B0D]'
                                    : 'font-semibold text-[#0F5A45]'
                                }
                              >
                                {(entry.role || matchingAdmin?.role) === 'supervisor'
                                  ? `مشرف متابعة (${entry.assignedRangeStart ?? matchingAdmin?.assignedRangeStart ?? 1}–${entry.assignedRangeEnd ?? matchingAdmin?.assignedRangeEnd ?? 50})`
                                  : 'مشرف رئيسي'}
                              </span>
                              <span aria-hidden="true">·</span>
                              {displayNote && <span>{displayNote}</span>}
                              {displayNote && <span aria-hidden="true">·</span>}
                              <span className={entry.passwordHash ? 'text-[#0F5A45]' : 'text-[#9E6B0D]'}>
                                {entry.passwordHash ? 'كلمة مرور معيّنة' : 'بدون كلمة مرور (سيُنشئها عند الدخول)'}
                              </span>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                if (isEditingInfo) {
                                  setEditingAdminInfoEmail(null);
                                } else {
                                  setEditingAdminInfoEmail(entry.email);
                                  setEditAdminNameInput(displayName);
                                  setEditAdminNoteInput(displayNote);
                                  const resolvedRole =
                                    entry.role || matchingAdmin?.role || 'primary';
                                  setEditAdminRoleInput(resolvedRole);
                                  setEditAdminRangeStartInput(
                                    String(
                                      entry.assignedRangeStart ??
                                        matchingAdmin?.assignedRangeStart ??
                                        1
                                    )
                                  );
                                  setEditAdminRangeEndInput(
                                    String(
                                      entry.assignedRangeEnd ??
                                        matchingAdmin?.assignedRangeEnd ??
                                        50
                                    )
                                  );
                                  setEditAdminCohortIdInput(
                                    entry.assignedCohortId || matchingAdmin?.assignedCohortId || ''
                                  );
                                  setEditingAdminEmail(null);
                                }
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#E8DFC8] rounded-lg text-xs font-medium text-[#082E23] hover:bg-[#F5EFE0] cursor-pointer"
                              title="تعديل بيانات المشرف وصلاحياته"
                            >
                              <Edit3 className="w-3.5 h-3.5 text-[#0F5A45]" />
                              <span>الاسم والصفة</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingAdminEmail(isEditingPass ? null : entry.email);
                                setEditingAdminPass('');
                                setEditingAdminInfoEmail(null);
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#E8DFC8] rounded-lg text-xs font-medium text-[#082E23] hover:bg-[#F5EFE0] cursor-pointer"
                              title="تعيين أو تغيير كلمة المرور"
                            >
                              <KeyRound className="w-3.5 h-3.5 text-[#C89020]" />
                              <span>كلمة المرور</span>
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await removeAdminEmail(entry.email);
                                await refreshAdmins();
                              }}
                              className="p-2 border border-[#E8DFC8] rounded-lg text-red-600 hover:bg-red-50 cursor-pointer"
                              title="إزالة الصلاحية"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>

                        {isEditingInfo && (
                          <div className="flex flex-wrap items-end gap-2 pt-2 border-t border-[#EFE8D5]">
                            <div className="flex-1 min-w-[160px] space-y-1">
                              <label className="block text-[11px] font-medium text-slate-600">
                                اسم المشرف
                              </label>
                              <input
                                type="text"
                                value={editAdminNameInput}
                                onChange={(e) => setEditAdminNameInput(e.target.value)}
                                placeholder="مثال: أ. سارة المنصور"
                                className="w-full px-3 py-1.5 border border-[#DDD2B5] rounded-lg text-xs"
                              />
                            </div>
                            <div className="flex-1 min-w-[160px] space-y-1">
                              <label className="block text-[11px] font-medium text-slate-600">
                                الصفة / الملاحظة (اختياري)
                              </label>
                              <input
                                type="text"
                                value={editAdminNoteInput}
                                onChange={(e) => setEditAdminNoteInput(e.target.value)}
                                placeholder="مثال: مشرف الدفعة الثانية"
                                className="w-full px-3 py-1.5 border border-[#DDD2B5] rounded-lg text-xs"
                              />
                            </div>
                            <div className="flex-1 min-w-[160px] space-y-1">
                              <label className="block text-[11px] font-medium text-slate-600">
                                الصفحات / الصلاحية
                              </label>
                              <select
                                value={editAdminRoleInput}
                                onChange={(e) => setEditAdminRoleInput(e.target.value as AdminRole)}
                                className="w-full px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs"
                              >
                                <option value="primary">مشرف رئيسي</option>
                                <option value="supervisor">مشرف متابعة</option>
                              </select>
                            </div>
                            {editAdminRoleInput === 'supervisor' && (
                              <>
                                <div className="w-24 space-y-1">
                                  <label className="block text-[11px] font-medium text-slate-600">من رقم</label>
                                  <input
                                    type="number"
                                    min={1}
                                    max={FIELD_LIMITS.maxStudentNumber}
                                    value={editAdminRangeStartInput}
                                    onChange={(e) => setEditAdminRangeStartInput(e.target.value)}
                                    className="w-full px-2.5 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs tabular-nums"
                                  />
                                </div>
                                <div className="w-24 space-y-1">
                                  <label className="block text-[11px] font-medium text-slate-600">إلى رقم</label>
                                  <input
                                    type="number"
                                    min={1}
                                    max={FIELD_LIMITS.maxStudentNumber}
                                    value={editAdminRangeEndInput}
                                    onChange={(e) => setEditAdminRangeEndInput(e.target.value)}
                                    className="w-full px-2.5 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs tabular-nums"
                                  />
                                </div>
                                <div className="min-w-[150px] space-y-1">
                                  <label className="block text-[11px] font-medium text-slate-600">الدفعة</label>
                                  <select
                                    value={editAdminCohortIdInput}
                                    onChange={(e) => setEditAdminCohortIdInput(e.target.value)}
                                    className="w-full px-2.5 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs"
                                  >
                                    <option value="">كل الدفعات</option>
                                    {cohorts.map((c) => (
                                      <option key={c.id} value={c.id}>
                                        {c.name}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              </>
                            )}
                            <button
                              type="button"
                              disabled={busy}
                              onClick={async () => {
                                const cleanName = editAdminNameInput.trim();
                                if (cleanName.length < 2) {
                                  setFeedback({
                                    type: 'err',
                                    text: 'يجب أن يتكون اسم المشرف من حرفين على الأقل.',
                                  });
                                  return;
                                }
                                setBusy(true);
                                try {
                                  const rStart =
                                    editAdminRoleInput === 'supervisor'
                                      ? Math.max(1, Math.floor(Number(editAdminRangeStartInput) || 1))
                                      : undefined;
                                  const rEnd =
                                    editAdminRoleInput === 'supervisor'
                                      ? Math.max(
                                          rStart || 1,
                                          Math.floor(Number(editAdminRangeEndInput) || 50)
                                        )
                                      : undefined;
                                  await updateAdminEmailInfo({
                                    email: entry.email,
                                    name: cleanName,
                                    note: editAdminNoteInput,
                                    adminDocId: matchingAdmin?.id,
                                    role: editAdminRoleInput,
                                    assignedRangeStart: rStart,
                                    assignedRangeEnd: rEnd,
                                    assignedCohortId:
                                      editAdminRoleInput === 'supervisor'
                                        ? editAdminCohortIdInput || undefined
                                        : undefined,
                                  });
                                  setEditingAdminInfoEmail(null);
                                  setFeedback({
                                    type: 'ok',
                                    text: `تم تحديث بيانات المشرف "${cleanName}" بنجاح.`,
                                  });
                                  await refreshAdmins();
                                  onDataChanged('admins');
                                } catch (err) {
                                  setFeedback({
                                    type: 'err',
                                    text: getFriendlyFirestoreErrorMessage(err, 'تعذر تحديث اسم المشرف.'),
                                  });
                                } finally {
                                  setBusy(false);
                                }
                              }}
                              className="px-3.5 py-1.5 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] cursor-pointer"
                            >
                              حفظ
                            </button>
                          </div>
                        )}

                        {isEditingPass && (
                          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#EFE8D5]">
                            <input
                              type="password"
                              value={editingAdminPass}
                              onChange={(e) => setEditingAdminPass(e.target.value)}
                              placeholder="كلمة مرور جديدة (٦ خانات فأكثر)"
                              className="flex-1 min-w-[200px] px-3 py-1.5 border border-[#DDD2B5] rounded-lg text-xs"
                            />
                            <button
                              type="button"
                              disabled={busy}
                              onClick={async () => {
                                if (editingAdminPass.trim().length < 6) {
                                  setFeedback({
                                    type: 'err',
                                    text: 'يجب أن تتكون كلمة مرور المشرف من ٦ خانات على الأقل.',
                                  });
                                  return;
                                }
                                setBusy(true);
                                try {
                                  await updateAdminEmailPassword(entry.email, editingAdminPass);
                                  setEditingAdminEmail(null);
                                  setEditingAdminPass('');
                                  setFeedback({
                                    type: 'ok',
                                    text: `تم تحديث كلمة مرور المشرف ${displayName || entry.email}.`,
                                  });
                                  await refreshAdmins();
                                } catch {
                                  setFeedback({ type: 'err', text: 'تعذر تحديث كلمة مرور المشرف.' });
                                } finally {
                                  setBusy(false);
                                }
                              }}
                              className="px-3.5 py-1.5 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] cursor-pointer"
                            >
                              حفظ
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Social Media Links Settings Card */}
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setSavingSocial(true);
                setFeedback(null);
                try {
                  const saved = await saveSocialSettings({
                    facebookUrl: socialFacebookInput,
                    youtubeUrl: socialYoutubeInput,
                  });
                  setSocialFacebookInput(saved.facebookUrl || '');
                  setSocialYoutubeInput(saved.youtubeUrl || '');
                  onSocialSettingsChanged?.(saved);
                  setFeedback({
                    type: 'ok',
                    text: 'تم حفظ روابط صفحات فيسبوك ويوتيوب بنجاح وستظهر للطلبة والزوار.',
                  });
                } catch (err) {
                  setFeedback({
                    type: 'err',
                    text: getFriendlyFirestoreErrorMessage(
                      err,
                      'تعذر حفظ روابط التواصل. تأكد أن الروابط تبدأ بـ https://.'
                    ),
                  });
                } finally {
                  setSavingSocial(false);
                }
              }}
              className="bg-white border border-[#E8DFC8] rounded-xl p-6 space-y-4"
            >
              <div>
                <h2 className="text-lg font-bold text-[#082E23]">
                  صفحات الأكاديمية (فيسبوك ويوتيوب)
                </h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  أضف الروابط الرسمية لصفحة الفيسبوك وقناة اليوتيوب ليظهرا بهدوء في الشريط العلوي وتذييل المنصة.
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">
                    رابط صفحة فيسبوك (اختياري)
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={socialFacebookInput}
                    onChange={(e) => setSocialFacebookInput(e.target.value)}
                    placeholder="https://facebook.com/yourpage"
                    className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">
                    رابط قناة يوتيوب (اختياري)
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={socialYoutubeInput}
                    onChange={(e) => setSocialYoutubeInput(e.target.value)}
                    placeholder="https://youtube.com/@yourchannel"
                    className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={savingSocial}
                className="px-5 py-2 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer"
              >
                {savingSocial ? 'جارٍ الحفظ...' : 'حفظ روابط فيسبوك ويوتيوب'}
              </button>
            </form>
            </div>
          )}

          {tab === 'notifications' && (
            <AdminNotificationsTab
              cohorts={cohorts}
              onFeedback={setFeedback}
              onDataChanged={() => onDataChanged?.('lectures')}
            />
          )}
        </>
      )}

      {/* Per-Level Weekly Schedule Editor Modal */}
      {editingScheduleTarget && (
        <div
          className="fixed inset-0 z-50 bg-[#082E23]/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="إعداد الجدول الأسبوعي للمستوى"
          onClick={() => !scheduleSaving && setEditingScheduleTarget(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white border border-[#E8DFC8] rounded-xl w-full max-w-3xl max-h-[90vh] overflow-y-auto p-5 sm:p-6 space-y-5"
          >
            <div className="flex items-start justify-between gap-3 border-b border-[#E8DFC8] pb-3.5">
              <div className="flex items-center gap-2.5">
                <CalendarClock className="w-5 h-5 text-[#C89020] shrink-0" />
                <div>
                  <h2 className="text-lg font-bold text-[#082E23]">
                    الجدول الأسبوعي للمستوى
                  </h2>
                  <p className="text-xs text-slate-600">
                    {editingScheduleTarget.cohort.name} —{' '}
                    <span className="font-semibold text-[#0F5A45]">
                      {editingScheduleTarget.levelName}
                    </span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={scheduleSaving}
                onClick={() => setEditingScheduleTarget(null)}
                aria-label="إغلاق"
                className="p-2 border border-[#E8DFC8] rounded-lg text-slate-500 hover:text-[#082E23] hover:bg-[#F5EFE0] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
              <span>
                {schedulePreviewAutoFilled
                  ? 'تمت تعبئة هذا النموذج مبدئياً من مواعيد المحاضرات والاختبارات الحالية في هذا المستوى. عدّله كما تشاء ثم اضغط حفظ.'
                  : 'حدد أيام ومواعيد المحاضرات والاختبارات الأسبوعية لهذا المستوى. يظهر للطلبة فور تفعيل المستوى.'}
              </span>
              <button
                type="button"
                onClick={() => {
                  const derived = buildAutoScheduleFromLevelContent(
                    editingScheduleTarget.cohort,
                    editingScheduleTarget.levelName
                  );
                  setScheduleLectureDraft(derived.lectureItems);
                  setScheduleQuizDraft(derived.quizItems);
                  setSchedulePreviewAutoFilled(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#DDD2B5] bg-white text-[#082E23] font-medium rounded-lg hover:bg-[#F5EFE0] cursor-pointer shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>تعبئة من مواعيد المحاضرات والاختبارات</span>
              </button>
            </div>

            {/* Lectures Schedule Rows */}
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-[#082E23]">جدول المحاضرات الأسبوعي</h3>
                <button
                  type="button"
                  onClick={() =>
                    setScheduleLectureDraft((prev) => [
                      ...prev,
                      { day: 'السبت', label: SUBJECT_OPTIONS[0], time: '٠٨:٠٠ م' },
                    ])
                  }
                  className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#0F5A45]/10 text-[#0F5A45] text-xs font-semibold rounded-lg hover:bg-[#0F5A45]/15 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>إضافة موعد محاضرة</span>
                </button>
              </div>

              {scheduleLectureDraft.length === 0 ? (
                <p className="text-xs text-slate-500 bg-[#FBF9F4] border border-dashed border-[#DDD2B5] rounded-lg p-4 text-center">
                  لا توجد مواعيد محاضرات مخصصة بعد. اضغط «إضافة موعد محاضرة» لتحديد الأيام والمواد.
                </p>
              ) : (
                <div className="space-y-2">
                  {scheduleLectureDraft.map((slot, idx) => {
                    const isKnownSubject = (SUBJECT_OPTIONS as readonly string[]).includes(slot.label);
                    return (
                      <div
                        key={`lec-slot-${idx}`}
                        className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg p-2.5"
                      >
                        <select
                          value={slot.day}
                          onChange={(e) =>
                            setScheduleLectureDraft((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, day: e.target.value } : item
                              )
                            )
                          }
                          className="sm:col-span-3 px-2.5 py-1.5 border border-[#DDD2B5] rounded-md bg-white text-xs text-[#082E23]"
                        >
                          {ARABIC_WEEKDAYS.map((day) => (
                            <option key={day} value={day}>
                              {day}
                            </option>
                          ))}
                        </select>

                        <select
                          value={isKnownSubject ? slot.label : '__custom__'}
                          onChange={(e) => {
                            const val = e.target.value;
                            setScheduleLectureDraft((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? { ...item, label: val === '__custom__' ? '' : val }
                                  : item
                              )
                            );
                          }}
                          className="sm:col-span-4 px-2.5 py-1.5 border border-[#DDD2B5] rounded-md bg-white text-xs text-[#082E23]"
                        >
                          {SUBJECT_OPTIONS.map((subj) => (
                            <option key={subj} value={subj}>
                              مادة {subj}
                            </option>
                          ))}
                          <option value="__custom__">عنوان مخصص...</option>
                        </select>

                        {!isKnownSubject ? (
                          <input
                            type="text"
                            value={slot.label}
                            onChange={(e) =>
                              setScheduleLectureDraft((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, label: e.target.value } : item
                                )
                              )
                            }
                            placeholder="اسم المادة أو البيان"
                            className="sm:col-span-2 px-2.5 py-1.5 border border-[#DDD2B5] rounded-md bg-white text-xs"
                          />
                        ) : null}

                        <input
                          type="text"
                          value={slot.time || ''}
                          onChange={(e) =>
                            setScheduleLectureDraft((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, time: e.target.value } : item
                              )
                            )
                          }
                          placeholder="الساعة (مثال: 08:00 م)"
                          className={`${
                            isKnownSubject ? 'sm:col-span-4' : 'sm:col-span-2'
                          } px-2.5 py-1.5 border border-[#DDD2B5] rounded-md bg-white text-xs`}
                        />

                        <button
                          type="button"
                          onClick={() =>
                            setScheduleLectureDraft((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="sm:col-span-1 justify-self-end p-1.5 border border-[#E8DFC8] bg-white rounded-md text-red-600 hover:bg-red-50 cursor-pointer"
                          title="حذف الموعد"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Quizzes Schedule Rows */}
            <div className="space-y-3 pt-2 border-t border-[#EFE8D5]">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-[#9E6B0D]">جدول الاختبارات الأسبوعي</h3>
                <button
                  type="button"
                  onClick={() =>
                    setScheduleQuizDraft((prev) => [
                      ...prev,
                      {
                        day: 'الخميس',
                        label: `اختبار مادة ${SUBJECT_OPTIONS[0]}`,
                        time: '٠٩:٠٠ م',
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#C89020]/15 text-[#8E5B08] text-xs font-semibold rounded-lg hover:bg-[#C89020]/25 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>إضافة موعد اختبار</span>
                </button>
              </div>

              {scheduleQuizDraft.length === 0 ? (
                <p className="text-xs text-slate-500 bg-[#FBF9F4] border border-dashed border-[#DDD2B5] rounded-lg p-4 text-center">
                  لا توجد مواعيد اختبارات مخصصة بعد. اضغط «إضافة موعد اختبار» أو اتركه ليُستخرج تلقائياً.
                </p>
              ) : (
                <div className="space-y-2">
                  {scheduleQuizDraft.map((slot, idx) => (
                    <div
                      key={`quiz-slot-${idx}`}
                      className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg p-2.5"
                    >
                      <select
                        value={slot.day}
                        onChange={(e) =>
                          setScheduleQuizDraft((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, day: e.target.value } : item
                            )
                          )
                        }
                        className="sm:col-span-3 px-2.5 py-1.5 border border-[#DDD2B5] rounded-md bg-white text-xs text-[#082E23]"
                      >
                        {ARABIC_WEEKDAYS.map((day) => (
                          <option key={day} value={day}>
                            {day}
                          </option>
                        ))}
                      </select>

                      <input
                        type="text"
                        list="zulfi-quiz-schedule-subjects"
                        value={slot.label}
                        onChange={(e) =>
                          setScheduleQuizDraft((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, label: e.target.value } : item
                            )
                          )
                        }
                        placeholder="مثال: اختبار مادة العقيدة"
                        className="sm:col-span-5 px-2.5 py-1.5 border border-[#DDD2B5] rounded-md bg-white text-xs text-[#082E23]"
                      />

                      <input
                        type="text"
                        value={slot.time || ''}
                        onChange={(e) =>
                          setScheduleQuizDraft((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, time: e.target.value } : item
                            )
                          )
                        }
                        placeholder="الساعة (مثال: 09:00 م)"
                        className="sm:col-span-3 px-2.5 py-1.5 border border-[#DDD2B5] rounded-md bg-white text-xs"
                      />

                      <button
                        type="button"
                        onClick={() =>
                          setScheduleQuizDraft((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="sm:col-span-1 justify-self-end p-1.5 border border-[#E8DFC8] bg-white rounded-md text-red-600 hover:bg-red-50 cursor-pointer"
                        title="حذف الموعد"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                  <datalist id="zulfi-quiz-schedule-subjects">
                    {SUBJECT_OPTIONS.map((subj) => (
                      <option key={subj} value={`اختبار مادة ${subj}`} />
                    ))}
                  </datalist>
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-[#E8DFC8] flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                disabled={scheduleSaving}
                onClick={() => void handleSaveLevelScheduleModal(true)}
                className="px-3.5 py-2 border border-[#DDD2B5] text-slate-600 text-xs font-medium rounded-lg hover:bg-red-50 hover:text-red-700 disabled:opacity-50 cursor-pointer"
              >
                استخدام الجدول التلقائي من المواعيد
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={scheduleSaving}
                  onClick={() => setEditingScheduleTarget(null)}
                  className="px-4 py-2 border border-[#DDD2B5] bg-white text-slate-700 text-xs font-medium rounded-lg hover:bg-[#F5EFE0] cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="button"
                  disabled={scheduleSaving}
                  onClick={() => void handleSaveLevelScheduleModal(false)}
                  className="px-5 py-2 bg-[#0F5A45] text-white text-xs font-semibold rounded-lg hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer"
                >
                  {scheduleSaving ? 'جارٍ الحفظ...' : 'حفظ الجدول الأسبوعي'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
