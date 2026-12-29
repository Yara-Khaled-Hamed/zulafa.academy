import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, X } from 'lucide-react';
import { deleteUser, onAuthStateChanged, signOut, type User } from 'firebase/auth';
import { auth } from './lib/firebase';
import {
  dispatchDueBatchInBackground,
  EXISTING_STUDENTS_NOTIF_CUTOFF_MS,
  isInstalledPwaApp,
  readLocalPushSyncState,
  showLocalBrowserNotification,
  subscribeForegroundPushMessages,
  syncPushSubscriptionIfGranted,
  type ForegroundPushPayload,
} from './lib/pushNotifications';
import { lazyWithRetry } from './lib/lazyWithRetry';
import {
  clearAcademyMemoryCache,
  createOrUpdateStudentProfile,
  fetchCohortNotificationMeta,
  fetchSocialSettings,
  getCachedCohortLevelSchedules,
  getCachedCohortNotificationMeta,
  getCachedSocialSettings,
  getCohortById,
  getPreEnrolledStudent,
  getStudentProfile,
  listCohorts,
  listLecturesForCohort,
  listQuizzesForCohort,
  listSubmissionsForStudent,
  markPreEnrolledClaimed,
  resolveAdminContext,
  saveUserSyncState,
  subscribeUserSyncState,
} from './lib/academyService';
import { isExternalQuiz, isSafeHttpUrl } from './lib/scheduleUtils';
import {
  clearLastActiveUid,
  clearQuizDraft,
  clearWorkspaceSnapshot,
  getCompletedLectureIds,
  getCompletedLecturesRawMap,
  getDeviceSessionId,
  getLastActiveUid,
  getLastStudiedLecture,
  getUserMediaState,
  loadCohortCatalog,
  loadQuizDraft,
  loadWorkspaceSnapshot,
  markLectureCompleted,
  mergeRemoteCompletedLectures,
  mergeRemoteMediaPositions,
  saveCohortCatalog,
  saveQuizDraft,
  saveWorkspaceSnapshot,
  setLastActiveUid,
  setLastStudiedLecture,
  subscribeLastLectureChanges,
  subscribeLectureCompletionChanges,
  subscribeMediaPositionChanges,
  subscribeQuizDraftChanges,
  toExternalQuizCompletionKey,
  type WorkspaceSnapshot,
} from './lib/offlineMedia';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoadingPortalScreen } from './components/LoadingPortalScreen';
import { Navbar, type ActiveSection } from './components/Navbar';
import { AuthPortal } from './components/AuthPortal';
import { OfflineIndicator } from './components/OfflineIndicator';

const loadStudentDashboard = () =>
  import('./components/StudentDashboard').then((m) => ({ default: m.StudentDashboard }));
const loadAdminConsole = () =>
  import('./components/AdminConsole').then((m) => ({ default: m.AdminConsole }));
const loadAccountSettingsModal = () =>
  import('./components/AccountSettingsModal').then((m) => ({
    default: m.AccountSettingsModal,
  }));

if (typeof window !== 'undefined' && getLastActiveUid()) {
  void loadStudentDashboard();
}

const StudentDashboard = lazyWithRetry(loadStudentDashboard);
const AdminConsole = lazyWithRetry(loadAdminConsole);
const AccountSettingsModal = lazyWithRetry(loadAccountSettingsModal);

import type {
  AcademySocialSettings,
  AdminRole,
  AppNotificationItem,
  Cohort,
  CohortLevelSchedulesMap,
  CohortNotificationMeta,
  Lecture,
  PreEnrolledStudent,
  Quiz,
  QuizSubmission,
  StudentProfile,
  UserSyncState,
} from './types/academy';

interface ZulfiNavState {
  zulfiNav: true;
  depth: number;
  loginViewOpen: boolean;
  activeSection: ActiveSection;
  subject: string | null;
  lectureId: string | null;
  quizId: string | null;
  accountModalOpen: boolean;
}

const INITIAL_NAV_STATE: ZulfiNavState = {
  zulfiNav: true,
  depth: 0,
  loginViewOpen: false,
  activeSection: 'lectures',
  subject: null,
  lectureId: null,
  quizId: null,
  accountModalOpen: false,
};

function safeToMillis(ts: unknown): number | null {
  if (!ts) return null;
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
  if (typeof (ts as { toMillis?: unknown }).toMillis === 'function') {
    try {
      const ms = (ts as { toMillis: () => number }).toMillis();
      return typeof ms === 'number' && Number.isFinite(ms) ? ms : null;
    } catch {
      return null;
    }
  }
  if (typeof (ts as { seconds?: unknown }).seconds === 'number') {
    return (ts as { seconds: number }).seconds * 1000;
  }
  return null;
}

function buildNavHash(state: ZulfiNavState): string {
  if (state.accountModalOpen) return '#/account';
  if (state.loginViewOpen) return '#/login';
  if (state.quizId) return `#/quiz/${encodeURIComponent(state.quizId)}`;
  if (state.lectureId) return `#/lecture/${encodeURIComponent(state.lectureId)}`;
  if (state.subject) return `#/subject/${encodeURIComponent(state.subject)}`;
  if (state.activeSection !== 'lectures') return `#/${state.activeSection}`;
  return '#/';
}

function parseNavHashTarget(hashOrUrl: string): Partial<ZulfiNavState> | null {
  const hashIdx = hashOrUrl.indexOf('#');
  const rawHash = hashIdx >= 0 ? hashOrUrl.slice(hashIdx) : hashOrUrl;
  if (!rawHash.startsWith('#/')) return null;
  const pathPart = rawHash.slice(2);
  if (!pathPart) {
    return { activeSection: 'lectures', subject: null, lectureId: null, quizId: null };
  }
  const [seg, ...rest] = pathPart.split('/');
  const param = rest.length > 0 ? decodeURIComponent(rest.join('/')) : '';
  if (seg === 'lecture' && param) {
    return { activeSection: 'lectures', subject: null, lectureId: param, quizId: null };
  }
  if (seg === 'quiz' && param) {
    return { activeSection: 'quizzes', lectureId: null, quizId: param };
  }
  if (seg === 'subject' && param) {
    return { activeSection: 'lectures', subject: param, lectureId: null, quizId: null };
  }
  if (seg === 'quizzes' || seg === 'grades' || seg === 'lectures') {
    return { activeSection: seg, subject: null, lectureId: null, quizId: null };
  }
  return null;
}

const CATALOG_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours
const SUBMISSIONS_TTL_MS = CATALOG_TTL_MS; // 4 hours
const ADMIN_CATALOG_TTL_MS = 30 * 60 * 1000; // 30 minutes
const ADMIN_ROLE_CHECK_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const PROFILE_REVALIDATE_TTL_MS = 5 * 60 * 1000; // 5 minutes

function ZulfiAcademyApp() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminUnlocked, setAdminUnlocked] = useState(false);
  const [adminPasswordHash, setAdminPasswordHash] = useState<string | null>(null);
  const [adminName, setAdminName] = useState<string | null>(null);
  const [adminRole, setAdminRole] = useState<AdminRole>('primary');
  const [adminRangeStart, setAdminRangeStart] = useState<number | undefined>(undefined);
  const [adminRangeEnd, setAdminRangeEnd] = useState<number | undefined>(undefined);
  const [adminAssignedCohortId, setAdminAssignedCohortId] = useState<string | undefined>(undefined);
  const [socialSettings, setSocialSettings] = useState<AcademySocialSettings>(() =>
    getCachedSocialSettings()
  );

  const [cohorts, setCohorts] = useState<Cohort[]>([]);
  const [activeCohort, setActiveCohort] = useState<Cohort | null>(null);
  const [supervisorCohortId, setSupervisorCohortId] = useState('');
  const [studentProfile, setStudentProfile] = useState<StudentProfile | null>(null);
  const [preEnrolled, setPreEnrolled] = useState<PreEnrolledStudent | null>(null);
  const [pinUnlocked, setPinUnlocked] = useState(false);

  const [lectures, setLectures] = useState<Lecture[]>([]);
  const [quizzes, setQuizzes] = useState<Quiz[]>([]);
  const [cohortLevelSchedules, setCohortLevelSchedules] = useState<CohortLevelSchedulesMap>({});
  const [cohortNotifMetaState, setCohortNotifMetaState] = useState<CohortNotificationMeta>({
    config: {},
    announcements: [],
  });
  const [studentEnrolledAtMs, setStudentEnrolledAtMs] = useState<number | null>(null);
  const [submissions, setSubmissions] = useState<QuizSubmission[]>([]);
  const [completedLectureIds, setCompletedLectureIds] = useState<Set<string>>(() => new Set());
  const [dataLoading, setDataLoading] = useState(false);
  const [externalAuthError, setExternalAuthError] = useState('');
  const [foregroundNotice, setForegroundNotice] = useState<ForegroundPushPayload | null>(null);
  const [notifNowMs, setNotifNowMs] = useState(() => Date.now());
  const [seenNotificationIds, setSeenNotificationIds] = useState<Set<string>>(() => new Set());

  const [navState, setNavState] = useState<ZulfiNavState>(INITIAL_NAV_STATE);
  const navStateRef = useRef<ZulfiNavState>(INITIAL_NAV_STATE);
  const hydratedUidRef = useRef<string | null>(null);
  const submissionsRef = useRef<QuizSubmission[]>([]);
  submissionsRef.current = submissions;

  const deviceSessionIdRef = useRef<string>(
    typeof window !== 'undefined' ? getDeviceSessionId() : 'dev'
  );
  const openedWithExplicitHashRef = useRef<boolean>(false);
  const userNavigatedManuallyRef = useRef<boolean>(false);
  const restoredCloudNavForUidRef = useRef<string | null>(null);
  const userStateDocExistsRef = useRef<boolean | undefined>(undefined);
  const userStateSyncDisabledRef = useRef<boolean>(false);
  const applyingRemoteSyncRef = useRef<boolean>(false);
  const lastNavUpdatedAtRef = useRef<number>(0);
  const lastUploadedDigestRef = useRef<string>('');
  const lastActiveQuizIdRef = useRef<string>('');
  const syncFlushTimerRef = useRef<number | null>(null);
  const lastMediaFlushAtRef = useRef<number>(0);
  const pendingImmediateFlushRef = useRef<boolean>(false);

  const seenNotificationIdsRef = useRef<Set<string>>(seenNotificationIds);
  seenNotificationIdsRef.current = seenNotificationIds;
  const supervisorCohortIdRef = useRef(supervisorCohortId);
  supervisorCohortIdRef.current = supervisorCohortId;
  const studentProfileRef = useRef(studentProfile);
  studentProfileRef.current = studentProfile;
  const cohortsRef = useRef(cohorts);
  cohortsRef.current = cohorts;
  const isAdminRef = useRef(isAdmin);
  isAdminRef.current = isAdmin;
  const adminUnlockedRef = useRef(adminUnlocked);
  adminUnlockedRef.current = adminUnlocked;
  const handleSupervisorSelectCohortRef = useRef<
    ((nextCohortId: string) => Promise<void>) | null
  >(null);

  const replaceNavState = useCallback(
    (updater: (prev: ZulfiNavState) => Partial<ZulfiNavState>) => {
      const prev = navStateRef.current;
      const next: ZulfiNavState = {
        ...prev,
        ...updater(prev),
        zulfiNav: true,
      };
      navStateRef.current = next;
      setNavState(next);
      try {
        window.history.replaceState(next, '', buildNavHash(next));
      } catch {
        // Ignore history restrictions
      }
    },
    []
  );

  const pushNavState = useCallback(
    (updater: (prev: ZulfiNavState) => Partial<ZulfiNavState>) => {
      const prev = navStateRef.current;
      const next: ZulfiNavState = {
        ...prev,
        ...updater(prev),
        zulfiNav: true,
      };
      if (
        next.loginViewOpen === prev.loginViewOpen &&
        next.activeSection === prev.activeSection &&
        next.subject === prev.subject &&
        next.lectureId === prev.lectureId &&
        next.quizId === prev.quizId &&
        next.accountModalOpen === prev.accountModalOpen
      ) {
        return;
      }
      next.depth = prev.depth + 1;
      navStateRef.current = next;
      if (!applyingRemoteSyncRef.current && !next.loginViewOpen && !next.accountModalOpen) {
        userNavigatedManuallyRef.current = true;
        lastNavUpdatedAtRef.current = Date.now();
      }
      setNavState(next);
      try {
        window.history.pushState(next, '', buildNavHash(next));
      } catch {
        // Ignore history restrictions
      }
    },
    []
  );

  const goBackNav = useCallback(
    (fallbackUpdater?: (prev: ZulfiNavState) => Partial<ZulfiNavState>) => {
      if (!applyingRemoteSyncRef.current) {
        userNavigatedManuallyRef.current = true;
        lastNavUpdatedAtRef.current = Date.now();
      }
      if (navStateRef.current.depth > 0) {
        window.history.back();
        return;
      }
      if (fallbackUpdater) {
        replaceNavState(fallbackUpdater);
      }
    },
    [replaceNavState]
  );

  useEffect(() => {
    try {
      const existing = window.history.state as Partial<ZulfiNavState> | null;
      if (existing && existing.zulfiNav) {
        const restored: ZulfiNavState = {
          zulfiNav: true,
          depth: typeof existing.depth === 'number' ? existing.depth : 0,
          loginViewOpen: Boolean(existing.loginViewOpen),
          activeSection: existing.activeSection || 'lectures',
          subject: existing.subject ?? null,
          lectureId: existing.lectureId ?? null,
          quizId: existing.quizId ?? null,
          accountModalOpen: Boolean(existing.accountModalOpen),
        };
        navStateRef.current = restored;
        setNavState(restored);
        if (
          restored.lectureId ||
          restored.quizId ||
          restored.subject ||
          restored.activeSection !== 'lectures'
        ) {
          openedWithExplicitHashRef.current = true;
        }
      } else {
        const hashOverrides = parseNavHashTarget(window.location.hash);
        if (
          hashOverrides &&
          (hashOverrides.lectureId ||
            hashOverrides.quizId ||
            hashOverrides.subject ||
            (hashOverrides.activeSection && hashOverrides.activeSection !== 'lectures'))
        ) {
          openedWithExplicitHashRef.current = true;
        }
        const initial: ZulfiNavState = {
          ...INITIAL_NAV_STATE,
          ...(hashOverrides || {}),
        };
        navStateRef.current = initial;
        setNavState(initial);
        window.history.replaceState(initial, '', buildNavHash(initial));
      }
    } catch {
      // Ignore history errors
    }

    const handlePopState = (event: PopStateEvent) => {
      if (!applyingRemoteSyncRef.current) {
        userNavigatedManuallyRef.current = true;
        lastNavUpdatedAtRef.current = Date.now();
      }
      const st = event.state as Partial<ZulfiNavState> | null;
      if (st && st.zulfiNav) {
        const restored: ZulfiNavState = {
          zulfiNav: true,
          depth: typeof st.depth === 'number' ? st.depth : 0,
          loginViewOpen: Boolean(st.loginViewOpen),
          activeSection: st.activeSection || 'lectures',
          subject: st.subject ?? null,
          lectureId: st.lectureId ?? null,
          quizId: st.quizId ?? null,
          accountModalOpen: Boolean(st.accountModalOpen),
        };
        navStateRef.current = restored;
        setNavState(restored);
      } else {
        const rootState: ZulfiNavState = {
          ...INITIAL_NAV_STATE,
          activeSection: navStateRef.current.activeSection,
        };
        navStateRef.current = rootState;
        setNavState(rootState);
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    if (!user?.uid) {
      setCompletedLectureIds(new Set());
      return;
    }
    setCompletedLectureIds(getCompletedLectureIds(user.uid));
    return subscribeLectureCompletionChanges(() => {
      setCompletedLectureIds(getCompletedLectureIds(user.uid));
    });
  }, [user?.uid]);

  const handleToggleLectureCompleted = useCallback(
    (lectureId: string, completed: boolean) => {
      if (!user?.uid) return;
      markLectureCompleted(user.uid, lectureId, completed);
      setCompletedLectureIds(getCompletedLectureIds(user.uid));
    },
    [user?.uid]
  );

  const loadWorkspaceData = useCallback(
    async (
      currentUser: User,
      options?: {
        preferredSupervisorCohortId?: string;
        silent?: boolean;
        forceRefresh?: boolean;
        snapshotHint?: WorkspaceSnapshot | null;
        knownProfile?: StudentProfile | null;
        skipAdminCheck?: boolean;
      }
    ) => {
      const silent = Boolean(options?.silent);
      const forceRefresh = Boolean(options?.forceRefresh);
      const preferredSupervisorCohortId = options?.preferredSupervisorCohortId;
      if (!silent) {
        setDataLoading(true);
      }

      try {
        const pendingEmail = sessionStorage.getItem('zulfi_pending_signup_email') || '';
        const pendingHash = sessionStorage.getItem('zulfi_pending_signup_hash') || '';
        const isPendingFirstSignup =
          Boolean(pendingHash) &&
          pendingEmail === (currentUser.email || '').trim().toLowerCase();
        if (isPendingFirstSignup) {
          sessionStorage.removeItem('zulfi_pending_signup_email');
          sessionStorage.removeItem('zulfi_pending_signup_hash');
        }

        const signedInWithPassword = currentUser.providerData.some(
          (p) => p.providerId === 'password'
        );

        let firestorePermissionError = false;
        let profileOfflineError = false;
        const capturePermErr = (err: unknown) => {
          const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
          const code = ((err as { code?: string })?.code || '').toLowerCase();
          if (
            code.includes('permission-denied') ||
            msg.includes('missing or insufficient permissions') ||
            msg.includes('permission-denied') ||
            msg.includes('permission_denied')
          ) {
            firestorePermissionError = true;
          } else if (
            code.includes('unavailable') ||
            msg.includes('offline') ||
            msg.includes('network')
          ) {
            profileOfflineError = true;
          }
        };

        const snapshot = options?.snapshotHint ?? loadWorkspaceSnapshot(currentUser.uid);
        const now = Date.now();
        const canTrustCachedNonAdmin =
          !isPendingFirstSignup &&
          (options?.skipAdminCheck ||
            (!forceRefresh &&
              Boolean(
                snapshot &&
                  !snapshot.isAdmin &&
                  snapshot.studentProfile &&
                  now - (snapshot.adminCheckedAt || 0) < ADMIN_ROLE_CHECK_TTL_MS
              )));
        const canTrustCachedProfile =
          !forceRefresh &&
          !isPendingFirstSignup &&
          Boolean(
            snapshot?.studentProfile &&
              snapshot.studentProfile.createdAt &&
              !snapshot.studentProfile.mustChangePassword &&
              now - (snapshot.cachedAt || 0) < PROFILE_REVALIDATE_TTL_MS
          );

        // Hop 1: Resolve admin privileges (skipped for verified students within 24h) + student profile
        const [adminCtx, initialProfile] = await Promise.all([
          canTrustCachedNonAdmin
            ? Promise.resolve({
                isAdmin: false,
                permissionDenied: false,
                passwordHash: null,
                adminName: null,
                role: 'primary' as AdminRole,
                assignedRangeStart: undefined,
                assignedRangeEnd: undefined,
                assignedCohortId: undefined,
              })
            : resolveAdminContext(currentUser.uid, currentUser.email, forceRefresh),
          options?.knownProfile
            ? Promise.resolve(options.knownProfile)
            : canTrustCachedProfile && snapshot?.studentProfile
            ? Promise.resolve(snapshot.studentProfile)
            : getStudentProfile(currentUser.uid, forceRefresh).catch((err) => {
                capturePermErr(err);
                return null;
              }),
        ]);

        // If client is offline and we already hydrated from local workspace snapshot, preserve cached data
        if (
          !initialProfile &&
          !adminCtx.isAdmin &&
          (profileOfflineError || !navigator.onLine) &&
          hydratedUidRef.current === currentUser.uid
        ) {
          return;
        }

        const adminFlag = adminCtx.isAdmin;
        const adminHash = adminCtx.passwordHash;
        if (adminCtx.permissionDenied) {
          firestorePermissionError = true;
        }

        setIsAdmin(adminFlag);
        setAdminName(adminCtx.adminName);
        setAdminRole(adminCtx.role || 'primary');
        setAdminRangeStart(adminCtx.assignedRangeStart);
        setAdminRangeEnd(adminCtx.assignedRangeEnd);
        setAdminAssignedCohortId(adminCtx.assignedCohortId);

        if (adminFlag) {
          void loadAdminConsole();
        }

        let profile = initialProfile;
        let pre: PreEnrolledStudent | null = null;
        let claimedPreCreatedAtMs: number | undefined;
        let activeCohorts: Cohort[] = [];

        if (adminFlag || (!profile && currentUser.email)) {
          const [fetchedCohorts, fetchedPre] = await Promise.all([
            adminFlag
              ? listCohorts(true, forceRefresh).catch(() => [] as Cohort[])
              : Promise.resolve([] as Cohort[]),
            !profile && currentUser.email
              ? getPreEnrolledStudent(currentUser.email).catch((err) => {
                  capturePermErr(err);
                  return null;
                })
              : Promise.resolve(null),
          ]);
          activeCohorts = fetchedCohorts;
          pre = fetchedPre;
        }

        const permErrorMessage =
          'تعذر إتمام تسجيل الدخول في الوقت الحالي. يرجى المحاولة مرة أخرى لاحقاً أو التواصل مع إدارة الأكاديمية.';

        if (firestorePermissionError && !profile && !pre && !adminFlag) {
          sessionStorage.removeItem('zulfi_verified_initial_pw');
          setExternalAuthError(permErrorMessage);
          if (isPendingFirstSignup) {
            replaceNavState(() => ({ loginViewOpen: true }));
            await deleteUser(currentUser).catch(() => signOut(auth));
            return;
          }
        }

        // Validate brand-new Email+Password account creation against DB lists & passwords
        if (isPendingFirstSignup) {
          if (adminFlag) {
            if (adminHash && pendingHash !== adminHash) {
              sessionStorage.removeItem('zulfi_verified_initial_pw');
              setExternalAuthError('كلمة المرور غير صحيحة لهذا البريد.');
              replaceNavState(() => ({ loginViewOpen: true }));
              await deleteUser(currentUser).catch(() => signOut(auth));
              return;
            }
          } else if (!profile) {
            if (!pre) {
              sessionStorage.removeItem('zulfi_verified_initial_pw');
              setExternalAuthError(
                firestorePermissionError
                  ? permErrorMessage
                  : 'هذا البريد غير مسجل في قوائم الأكاديمية. يُرجى مراجعة إدارة الأكاديمية أو مشرف الدفعة.'
              );
              replaceNavState(() => ({ loginViewOpen: true }));
              await deleteUser(currentUser).catch(() => signOut(auth));
              return;
            }
            if (pendingHash !== pre.defaultPinHash) {
              sessionStorage.removeItem('zulfi_verified_initial_pw');
              setExternalAuthError('كلمة المرور غير مطابقة لكلمة المرور المسجلة لهذا البريد.');
              replaceNavState(() => ({ loginViewOpen: true }));
              await deleteUser(currentUser).catch(() => signOut(auth));
              return;
            }
            // If admin assigned a personal password with no forced change, activate profile immediately
            if (!pre.mustChangePassword) {
              try {
                claimedPreCreatedAtMs = safeToMillis(pre.createdAt) ?? undefined;
                profile = await createOrUpdateStudentProfile({
                  uid: currentUser.uid,
                  fullName: pre.fullName,
                  email: currentUser.email || pre.email,
                  cohortId: pre.cohortId,
                  cohortName: pre.cohortName,
                  existingPinHash: pre.defaultPinHash,
                  mustChangePassword: false,
                });
                await markPreEnrolledClaimed(pre.email).catch(() => {});
                pre = null;
                sessionStorage.removeItem('zulfi_verified_initial_pw');
              } catch {
                // Fall back to pre-enrolled flow if immediate activation failed
              }
            }
          }
        }

        setCohorts(activeCohorts);
        setStudentProfile(profile);
        setAdminPasswordHash(adminHash);

        let adminSession = false;
        if (adminFlag) {
          const unlockedKey = `zulfi_admin_unlocked_${currentUser.uid}`;
          adminSession =
            Boolean(adminHash) &&
            (signedInWithPassword || sessionStorage.getItem(unlockedKey) === '1');
          if (adminSession) {
            sessionStorage.setItem(unlockedKey, '1');
          }
          setAdminUnlocked(adminSession);
        } else {
          setAdminUnlocked(false);
        }

        if (profile) {
          setPreEnrolled(null);
          const pinKey = `zulfi_pin_verified_${currentUser.uid}`;
          const verifiedSession =
            !profile.mustChangePassword &&
            (adminSession || signedInWithPassword || sessionStorage.getItem(pinKey) === '1');
          if (verifiedSession) {
            sessionStorage.setItem(pinKey, '1');
          }
          setPinUnlocked(verifiedSession);

          const existingCatalog = !forceRefresh ? loadCohortCatalog(profile.cohortId) : null;
          const catalogFresh = Boolean(
            existingCatalog &&
              now - existingCatalog.cachedAt <
                (adminFlag ? ADMIN_CATALOG_TTL_MS : CATALOG_TTL_MS)
          );
          const submissionsFresh = Boolean(
            !forceRefresh &&
              snapshot?.submissions &&
              now - (snapshot.submissionsCachedAt ?? snapshot.cachedAt) < SUBMISSIONS_TTL_MS
          );

          const profileCreatedMs = safeToMillis(profile.createdAt) ?? undefined;
          const shouldLookupPreCreatedAt =
            typeof profileCreatedMs === 'number' &&
            profileCreatedMs > EXISTING_STUDENTS_NOTIF_CUTOFF_MS &&
            typeof claimedPreCreatedAtMs !== 'number' &&
            (forceRefresh || typeof snapshot?.studentEnrolledAtMs !== 'number');

          const [lecList, quizList, subList, cohortObj, fetchedNotifMeta, preRecordForDate] =
            await Promise.all([
              catalogFresh && existingCatalog
                ? Promise.resolve(existingCatalog.lectures)
                : listLecturesForCohort(profile.cohortId, false, forceRefresh),
              catalogFresh && existingCatalog
                ? Promise.resolve(existingCatalog.quizzes)
                : listQuizzesForCohort(profile.cohortId, false, forceRefresh),
              submissionsFresh && snapshot
                ? Promise.resolve(snapshot.submissions)
                : listSubmissionsForStudent(currentUser.uid, forceRefresh),
              catalogFresh && existingCatalog?.cohort
                ? Promise.resolve(existingCatalog.cohort)
                : activeCohorts.find((c) => c.id === profile.cohortId)
                ? Promise.resolve(activeCohorts.find((c) => c.id === profile.cohortId)!)
                : getCohortById(profile.cohortId, forceRefresh).catch(() => null),
              fetchCohortNotificationMeta(profile.cohortId, forceRefresh).catch(
                () =>
                  existingCatalog?.notifMeta ?? getCachedCohortNotificationMeta(profile.cohortId)
              ),
              shouldLookupPreCreatedAt && profile.email
                ? getPreEnrolledStudent(profile.email).catch(() => null)
                : Promise.resolve(null),
            ]);

          const nextSchedules =
            (catalogFresh && existingCatalog?.levelSchedules) ||
            getCachedCohortLevelSchedules(profile.cohortId);

          const nextNotifMeta =
            fetchedNotifMeta.announcements.length > 0
              ? fetchedNotifMeta
              : existingCatalog?.notifMeta ?? fetchedNotifMeta;

          let resolvedEnrolledAtMs: number | undefined = snapshot?.studentEnrolledAtMs;
          if (typeof claimedPreCreatedAtMs === 'number') {
            resolvedEnrolledAtMs =
              typeof profileCreatedMs === 'number'
                ? Math.min(profileCreatedMs, claimedPreCreatedAtMs)
                : claimedPreCreatedAtMs;
          } else if (typeof profileCreatedMs === 'number') {
            if (profileCreatedMs <= EXISTING_STUDENTS_NOTIF_CUTOFF_MS) {
              resolvedEnrolledAtMs = profileCreatedMs;
            } else {
              const preMs = safeToMillis(preRecordForDate?.createdAt) ?? undefined;
              const candidateMs =
                typeof preMs === 'number' ? Math.min(profileCreatedMs, preMs) : profileCreatedMs;
              resolvedEnrolledAtMs =
                typeof resolvedEnrolledAtMs === 'number'
                  ? Math.min(resolvedEnrolledAtMs, candidateMs)
                  : candidateMs;
            }
          }

          setActiveCohort(cohortObj);
          setLectures(lecList);
          setQuizzes(quizList);
          setCohortLevelSchedules(nextSchedules);
          setCohortNotifMetaState(nextNotifMeta);
          setStudentEnrolledAtMs(
            typeof resolvedEnrolledAtMs === 'number' ? resolvedEnrolledAtMs : null
          );
          setSubmissions(subList);

          if (verifiedSession && (!adminFlag || adminSession)) {
            const notifMetaChanged =
              JSON.stringify(nextNotifMeta) !== JSON.stringify(existingCatalog?.notifMeta || null);
            const enrolledChanged = resolvedEnrolledAtMs !== snapshot?.studentEnrolledAtMs;
            const snapshotUnchanged =
              canTrustCachedProfile &&
              catalogFresh &&
              submissionsFresh &&
              canTrustCachedNonAdmin &&
              !notifMetaChanged &&
              !enrolledChanged &&
              hydratedUidRef.current === currentUser.uid;
            if (!snapshotUnchanged) {
              saveWorkspaceSnapshot(currentUser.uid, {
                studentProfile: profile,
                cohort: cohortObj,
                lectures: lecList,
                quizzes: quizList,
                levelSchedules: nextSchedules,
                notifMeta: nextNotifMeta,
                studentEnrolledAtMs: resolvedEnrolledAtMs,
                submissions: subList,
                submissionsCachedAt:
                  submissionsFresh && snapshot
                    ? snapshot.submissionsCachedAt ?? snapshot.cachedAt
                    : now,
                isAdmin: adminFlag,
                adminName: adminCtx.adminName,
                adminCheckedAt: canTrustCachedNonAdmin
                  ? snapshot?.adminCheckedAt || now
                  : now,
                skipCatalogSave: catalogFresh && Boolean(existingCatalog?.cohort) && !notifMetaChanged,
              });
            }
            setLastActiveUid(currentUser.uid);
            hydratedUidRef.current = currentUser.uid;
          }

          if (!silent && adminSession && !verifiedSession) {
            replaceNavState(() => ({
              activeSection: 'admin',
              subject: null,
              lectureId: null,
              quizId: null,
            }));
          }
        } else {
          setPinUnlocked(false);
          setPreEnrolled(pre);
          setStudentEnrolledAtMs(safeToMillis(pre?.createdAt));

          if (adminFlag && adminSession && activeCohorts.length > 0) {
            const targetCohortId =
              (preferredSupervisorCohortId &&
                activeCohorts.some((c) => c.id === preferredSupervisorCohortId) &&
                preferredSupervisorCohortId) ||
              activeCohorts[0].id;
            setSupervisorCohortId(targetCohortId);

            const existingCatalog = !forceRefresh ? loadCohortCatalog(targetCohortId) : null;
            const catalogFresh = Boolean(
              existingCatalog && now - existingCatalog.cachedAt < ADMIN_CATALOG_TTL_MS
            );

            const [lecList, quizList, fetchedNotifMeta] = await Promise.all([
              catalogFresh && existingCatalog
                ? Promise.resolve(existingCatalog.lectures)
                : listLecturesForCohort(targetCohortId, false, forceRefresh),
              catalogFresh && existingCatalog
                ? Promise.resolve(existingCatalog.quizzes)
                : listQuizzesForCohort(targetCohortId, false, forceRefresh),
              fetchCohortNotificationMeta(targetCohortId, forceRefresh).catch(
                () => existingCatalog?.notifMeta ?? getCachedCohortNotificationMeta(targetCohortId)
              ),
            ]);
            const nextSchedules =
              (catalogFresh && existingCatalog?.levelSchedules) ||
              getCachedCohortLevelSchedules(targetCohortId);
            const nextNotifMeta =
              fetchedNotifMeta.announcements.length > 0
                ? fetchedNotifMeta
                : existingCatalog?.notifMeta ?? fetchedNotifMeta;

            setLectures(lecList);
            setQuizzes(quizList);
            setCohortLevelSchedules(nextSchedules);
            setCohortNotifMetaState(nextNotifMeta);
            setSubmissions([]);

            const targetCohortObj =
              activeCohorts.find((c) => c.id === targetCohortId) || null;
            const notifMetaChanged =
              JSON.stringify(nextNotifMeta) !== JSON.stringify(existingCatalog?.notifMeta || null);
            saveWorkspaceSnapshot(currentUser.uid, {
              studentProfile: null,
              cohort: targetCohortObj,
              lectures: lecList,
              quizzes: quizList,
              levelSchedules: nextSchedules,
              notifMeta: nextNotifMeta,
              submissions: [],
              isAdmin: true,
              adminName: adminCtx.adminName,
              adminCheckedAt: now,
              supervisorCohortId: targetCohortId,
              skipCatalogSave: catalogFresh && !notifMetaChanged,
            });
            hydratedUidRef.current = currentUser.uid;

            if (!silent) {
              replaceNavState((prev) => ({
                activeSection: prev.activeSection === 'lectures' ? 'admin' : prev.activeSection,
              }));
            }
          } else {
            if (hydratedUidRef.current !== currentUser.uid) {
              setLectures([]);
              setQuizzes([]);
              setCohortLevelSchedules({});
              setCohortNotifMetaState({ config: {}, announcements: [] });
              setSubmissions([]);
            }
            if (!silent && adminSession) {
              replaceNavState(() => ({
                activeSection: 'admin',
                subject: null,
                lectureId: null,
                quizId: null,
              }));
            }
          }
        }
      } finally {
        if (!silent) {
          setDataLoading(false);
        }
      }
    },
    [replaceNavState]
  );

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      if (nextUser) {
        setUser(nextUser);
        setLastActiveUid(nextUser.uid);
        replaceNavState((prev) => (prev.loginViewOpen ? { loginViewOpen: false } : {}));
        // Preload portal code in parallel with Firestore / snapshot hydration
        void loadStudentDashboard();

        const signedInWithPassword = nextUser.providerData.some(
          (p) => p.providerId === 'password'
        );
        const snapshot = loadWorkspaceSnapshot(nextUser.uid);
        const canHydrateStudent = Boolean(
          snapshot?.studentProfile &&
            !snapshot.studentProfile.mustChangePassword &&
            (signedInWithPassword ||
              sessionStorage.getItem(`zulfi_pin_verified_${nextUser.uid}`) === '1' ||
              !navigator.onLine)
        );
        const canHydrateAdmin = Boolean(
          snapshot?.isAdmin &&
            (signedInWithPassword ||
              sessionStorage.getItem(`zulfi_admin_unlocked_${nextUser.uid}`) === '1' ||
              !navigator.onLine)
        );

        if (snapshot && (canHydrateStudent || canHydrateAdmin)) {
          hydratedUidRef.current = nextUser.uid;
          setIsAdmin(snapshot.isAdmin);
          setAdminName(snapshot.adminName);
          setAdminUnlocked(canHydrateAdmin);
          setStudentProfile(snapshot.studentProfile);
          setActiveCohort(snapshot.cohort ?? null);
          setPinUnlocked(canHydrateStudent);
          setLectures(snapshot.lectures);
          setQuizzes(snapshot.quizzes);
          setCohortLevelSchedules(snapshot.levelSchedules || {});
          const hydratedCohortId =
            snapshot.studentProfile?.cohortId || snapshot.supervisorCohortId || '';
          setCohortNotifMetaState(
            snapshot.notifMeta || getCachedCohortNotificationMeta(hydratedCohortId)
          );
          setStudentEnrolledAtMs(
            typeof snapshot.studentEnrolledAtMs === 'number'
              ? snapshot.studentEnrolledAtMs
              : safeToMillis(snapshot.studentProfile?.createdAt)
          );
          setSubmissions(snapshot.submissions);
          if (snapshot.supervisorCohortId) {
            setSupervisorCohortId(snapshot.supervisorCohortId);
          }
          setDataLoading(false);
          setAuthReady(true);

          if (snapshot.isAdmin) {
            void loadAdminConsole();
          }

          if (!navigator.onLine) {
            return;
          }

          const now = Date.now();

          if (!snapshot.isAdmin && snapshot.studentProfile) {
            const skipAdminCheck =
              now - (snapshot.adminCheckedAt || 0) < ADMIN_ROLE_CHECK_TTL_MS;
            void loadWorkspaceData(nextUser, {
              silent: true,
              forceRefresh: false,
              snapshotHint: snapshot,
              skipAdminCheck,
            });
            return;
          }

          if (snapshot.isAdmin) {
            void loadWorkspaceData(nextUser, {
              preferredSupervisorCohortId: snapshot.supervisorCohortId,
              silent: true,
              forceRefresh: false,
              snapshotHint: snapshot,
            });
          }
          return;
        }

        setDataLoading(true);
        try {
          await loadWorkspaceData(nextUser);
        } catch {
          setDataLoading(false);
        } finally {
          setAuthReady(true);
        }
      } else {
        if (syncFlushTimerRef.current !== null) {
          window.clearTimeout(syncFlushTimerRef.current);
          syncFlushTimerRef.current = null;
        }
        restoredCloudNavForUidRef.current = null;
        userStateDocExistsRef.current = undefined;
        userStateSyncDisabledRef.current = false;
        userNavigatedManuallyRef.current = false;
        lastNavUpdatedAtRef.current = 0;
        lastUploadedDigestRef.current = '';
        lastActiveQuizIdRef.current = '';
        clearLastActiveUid();
        hydratedUidRef.current = null;
        setUser(null);
        setIsAdmin(false);
        setAdminUnlocked(false);
        setAdminPasswordHash(null);
        setAdminName(null);
        setAdminRole('primary');
        setAdminRangeStart(undefined);
        setAdminRangeEnd(undefined);
        setAdminAssignedCohortId(undefined);
        setStudentProfile(null);
        setActiveCohort(null);
        setPreEnrolled(null);
        setPinUnlocked(false);
        setLectures([]);
        setQuizzes([]);
        setCohortLevelSchedules({});
        setCohortNotifMetaState({ config: {}, announcements: [] });
        setStudentEnrolledAtMs(null);
        setSubmissions([]);
        setDataLoading(false);
        setAuthReady(true);
      }
    });
    return unsubscribe;
  }, [loadWorkspaceData, replaceNavState]);

  const handleAdminDataChanged = useCallback(
    (scope?: 'cohorts' | 'lectures' | 'quizzes' | 'admins' | 'schedules') => {
      if (!user) return;
      const targetCohortId = studentProfile?.cohortId || supervisorCohortId || cohorts[0]?.id;
      if (scope === 'cohorts') {
        void listCohorts(true, true)
          .then((list) => {
            setCohorts(list);
            const activeId = studentProfile?.cohortId || supervisorCohortId || list[0]?.id;
            const updatedActive = activeId
              ? list.find((c) => c.id === activeId) || null
              : null;
            if (studentProfile?.cohortId && updatedActive) {
              setActiveCohort(updatedActive);
            }
            if (activeId && updatedActive) {
              const latestSched = getCachedCohortLevelSchedules(activeId);
              if (Object.keys(latestSched).length > 0) {
                setCohortLevelSchedules(latestSched);
              }
              saveCohortCatalog(activeId, {
                cohort: updatedActive,
                lectures,
                quizzes,
                levelSchedules: latestSched,
              });
            }
          })
          .catch(() => {});
        return;
      }
      if ((scope === 'lectures' || scope === 'schedules') && targetCohortId) {
        void Promise.all([
          listLecturesForCohort(targetCohortId, false, false),
          fetchCohortNotificationMeta(targetCohortId, true).catch(() =>
            getCachedCohortNotificationMeta(targetCohortId)
          ),
        ])
          .then(([lecList, nextMeta]) => {
            const nextSchedules = getCachedCohortLevelSchedules(targetCohortId);
            setLectures(lecList);
            setCohortLevelSchedules(nextSchedules);
            setCohortNotifMetaState(nextMeta);
            saveCohortCatalog(targetCohortId, {
              cohort: activeCohort,
              lectures: lecList,
              quizzes,
              levelSchedules: nextSchedules,
              notifMeta: nextMeta,
            });
          })
          .catch(() => {});
        return;
      }
      if (scope === 'quizzes' && targetCohortId) {
        void listQuizzesForCohort(targetCohortId, false, false)
          .then((quizList) => {
            setQuizzes(quizList);
            saveCohortCatalog(targetCohortId, {
              cohort: activeCohort,
              lectures,
              quizzes: quizList,
              levelSchedules: cohortLevelSchedules,
            });
          })
          .catch(() => {});
        return;
      }
      void loadWorkspaceData(user, {
        preferredSupervisorCohortId: supervisorCohortId,
        silent: true,
        forceRefresh: true,
      });
    },
    [
      activeCohort,
      cohortLevelSchedules,
      cohorts,
      lectures,
      loadWorkspaceData,
      quizzes,
      studentProfile?.cohortId,
      supervisorCohortId,
      user,
    ]
  );

  const handleSupervisorSelectCohort = async (nextCohortId: string) => {
    setSupervisorCohortId(nextCohortId);
    const nextCohortObj = cohorts.find((c) => c.id === nextCohortId) || null;
    const cached = loadCohortCatalog(nextCohortId);
    if (cached && Date.now() - cached.cachedAt < ADMIN_CATALOG_TTL_MS) {
      setLectures(cached.lectures);
      setQuizzes(cached.quizzes);
      setCohortLevelSchedules(cached.levelSchedules || {});
      const meta =
        cached.notifMeta ||
        (await fetchCohortNotificationMeta(nextCohortId).catch(() =>
          getCachedCohortNotificationMeta(nextCohortId)
        ));
      setCohortNotifMetaState(meta);
      return;
    }
    const [lecList, quizList, nextMeta] = await Promise.all([
      listLecturesForCohort(nextCohortId, false).catch(() => [] as Lecture[]),
      listQuizzesForCohort(nextCohortId, false).catch(() => [] as Quiz[]),
      fetchCohortNotificationMeta(nextCohortId).catch(() =>
        getCachedCohortNotificationMeta(nextCohortId)
      ),
    ]);
    const nextSchedules = getCachedCohortLevelSchedules(nextCohortId);
    setLectures(lecList);
    setQuizzes(quizList);
    setCohortLevelSchedules(nextSchedules);
    setCohortNotifMetaState(nextMeta);
    saveCohortCatalog(nextCohortId, {
      cohort: nextCohortObj,
      lectures: lecList,
      quizzes: quizList,
      levelSchedules: nextSchedules,
      notifMeta: nextMeta,
    });
  };
  handleSupervisorSelectCohortRef.current = handleSupervisorSelectCohort;

  const handleSupervisorJoinCohort = async (cohortId: string) => {
    if (!user || !user.email) return;
    const cohort = cohorts.find((c) => c.id === cohortId);
    if (!cohort) return;
    const saved = await createOrUpdateStudentProfile({
      uid: user.uid,
      fullName: adminName || user.displayName || 'مشرف الأكاديمية',
      email: user.email,
      cohortId: cohort.id,
      cohortName: cohort.name,
      pinPlain: `supervisor_${user.uid.slice(0, 8)}`,
      mustChangePassword: false,
    });
    sessionStorage.setItem(`zulfi_pin_verified_${user.uid}`, '1');
    setStudentProfile(saved);
    setPinUnlocked(true);
    await loadWorkspaceData(user, { silent: true, knownProfile: saved });
  };

  const handleAuthAction = async () => {
    if (user) {
      sessionStorage.removeItem(`zulfi_pin_verified_${user.uid}`);
      sessionStorage.removeItem(`zulfi_admin_unlocked_${user.uid}`);
      sessionStorage.removeItem('zulfi_verified_initial_pw');
      clearWorkspaceSnapshot(user.uid);
      clearLastActiveUid();
      clearAcademyMemoryCache();
      hydratedUidRef.current = null;
      setAdminUnlocked(false);
      setAdminPasswordHash(null);
      setAdminName(null);
      setAdminRole('primary');
      setAdminRangeStart(undefined);
      setAdminRangeEnd(undefined);
      setAdminAssignedCohortId(undefined);
      setPreEnrolled(null);
      setExternalAuthError('');
      await signOut(auth);
      replaceNavState(() => INITIAL_NAV_STATE);
    } else {
      setExternalAuthError('');
      pushNavState(() => ({ loginViewOpen: true }));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const isVerifiedUser = Boolean(user);
  const studentReady = Boolean(
    studentProfile && !studentProfile.mustChangePassword && pinUnlocked
  );
  // Supervisors who unlocked admin gate can access both AdminConsole and StudentDashboard seamlessly
  const canViewPortal =
    isVerifiedUser && (isAdmin ? adminUnlocked : studentReady);

  const selectedSupervisorCohort =
    cohorts.find((c) => c.id === supervisorCohortId) || cohorts[0] || null;
  const selectedSupervisorCohortIdRef = useRef('');
  selectedSupervisorCohortIdRef.current = selectedSupervisorCohort?.id || '';

  const activePushCohortId = studentProfile?.cohortId || selectedSupervisorCohort?.id || '';

  const buildLocalSyncPayload = useCallback(
    (uid: string): Omit<UserSyncState, 'uid' | 'createdAt' | 'updatedAt'> => {
      const curNav = navStateRef.current;
      const effectiveCohortId =
        studentProfileRef.current?.cohortId ||
        supervisorCohortIdRef.current ||
        selectedSupervisorCohortIdRef.current ||
        '';
      const lastLec = getLastStudiedLecture(uid, effectiveCohortId);
      const completedLectures = getCompletedLecturesRawMap(uid);
      const mediaState = getUserMediaState(uid);
      const seenList = Array.from(seenNotificationIdsRef.current).slice(-200);

      let activeQuizId = '';
      let activeQuizAnswers: number[] = [];
      let activeQuizStartedAtMs = 0;
      const candidateQuizId =
        (curNav.quizId && loadQuizDraft(curNav.quizId, uid) ? curNav.quizId : '') ||
        lastActiveQuizIdRef.current ||
        '';
      if (candidateQuizId) {
        const draft = loadQuizDraft(candidateQuizId, uid);
        if (draft) {
          activeQuizId = draft.quizId;
          activeQuizAnswers = draft.answers;
          activeQuizStartedAtMs = draft.startedAtMs;
          lastActiveQuizIdRef.current = draft.quizId;
        }
      }

      const safeSection: ActiveSection =
        curNav.activeSection === 'admin' ||
        curNav.activeSection === 'quizzes' ||
        curNav.activeSection === 'grades'
          ? curNav.activeSection
          : 'lectures';

      return {
        lastSection: safeSection,
        lastSubject: curNav.subject || '',
        lastLectureId: curNav.lectureId || '',
        lastQuizId: curNav.quizId || '',
        lastCohortId: effectiveCohortId,
        lastCourseLectureId: lastLec?.lectureId || '',
        supervisorCohortId: supervisorCohortIdRef.current || '',
        navUpdatedAt: lastNavUpdatedAtRef.current || Date.now(),
        completedLectures,
        mediaPositions: mediaState.positions,
        mediaUpdatedAt: mediaState.updatedAt,
        seenNotificationIds: seenList,
        activeQuizId,
        activeQuizAnswers,
        activeQuizStartedAtMs,
        lastDeviceId: deviceSessionIdRef.current,
      };
    },
    []
  );

  const getSyncPayloadDigest = useCallback(
    (payload: Omit<UserSyncState, 'uid' | 'createdAt' | 'updatedAt'>): string =>
      JSON.stringify({
        lastSection: payload.lastSection,
        lastSubject: payload.lastSubject,
        lastLectureId: payload.lastLectureId,
        lastQuizId: payload.lastQuizId,
        lastCohortId: payload.lastCohortId,
        lastCourseLectureId: payload.lastCourseLectureId,
        supervisorCohortId: payload.supervisorCohortId,
        completedLectures: payload.completedLectures,
        mediaPositions: payload.mediaPositions,
        seenNotificationIds: payload.seenNotificationIds,
        activeQuizId: payload.activeQuizId || '',
        activeQuizAnswers: payload.activeQuizAnswers || [],
        activeQuizStartedAtMs: payload.activeQuizStartedAtMs || 0,
      }),
    []
  );

  const flushCloudSync = useCallback(
    async (uid: string) => {
      if (
        !uid ||
        !navigator.onLine ||
        userStateSyncDisabledRef.current ||
        applyingRemoteSyncRef.current
      ) {
        return;
      }
      const payload = buildLocalSyncPayload(uid);
      const digest = getSyncPayloadDigest(payload);
      if (digest === lastUploadedDigestRef.current) return;

      const status = await saveUserSyncState(uid, payload, userStateDocExistsRef.current);
      if (status === 'ok') {
        userStateDocExistsRef.current = true;
        lastUploadedDigestRef.current = digest;
      } else if (status === 'permission-denied') {
        userStateSyncDisabledRef.current = true;
      }
    },
    [buildLocalSyncPayload, getSyncPayloadDigest]
  );

  const scheduleCloudSync = useCallback(
    (immediate = false) => {
      const uid = user?.uid;
      if (
        !uid ||
        !canViewPortal ||
        applyingRemoteSyncRef.current ||
        userStateSyncDisabledRef.current
      ) {
        return;
      }
      if (immediate) {
        pendingImmediateFlushRef.current = true;
        if (syncFlushTimerRef.current !== null) {
          window.clearTimeout(syncFlushTimerRef.current);
        }
        syncFlushTimerRef.current = window.setTimeout(() => {
          syncFlushTimerRef.current = null;
          pendingImmediateFlushRef.current = false;
          lastMediaFlushAtRef.current = Date.now();
          void flushCloudSync(uid);
        }, 400);
        return;
      }

      if (pendingImmediateFlushRef.current || syncFlushTimerRef.current !== null) {
        return;
      }
      const elapsed = Date.now() - lastMediaFlushAtRef.current;
      const delay = elapsed >= 12_000 ? 800 : 12_000 - elapsed;
      syncFlushTimerRef.current = window.setTimeout(() => {
        syncFlushTimerRef.current = null;
        lastMediaFlushAtRef.current = Date.now();
        void flushCloudSync(uid);
      }, delay);
    },
    [canViewPortal, flushCloudSync, user?.uid]
  );

  useEffect(() => {
    const uid = user?.uid;
    if (!uid || !canViewPortal || userStateSyncDisabledRef.current) return;

    let active = true;
    const unsubscribeCloud = subscribeUserSyncState(
      uid,
      (remote, exists) => {
        if (!active) return;
        userStateDocExistsRef.current = exists;
        const isInitialSnapshot = restoredCloudNavForUidRef.current !== uid;
        restoredCloudNavForUidRef.current = uid;

        if (!exists || !remote) {
          const localPayload = buildLocalSyncPayload(uid);
          const hasLocalData =
            Object.keys(localPayload.completedLectures).length > 0 ||
            Object.keys(localPayload.mediaPositions).length > 0 ||
            localPayload.seenNotificationIds.length > 0 ||
            Boolean(localPayload.lastCourseLectureId) ||
            Boolean(localPayload.activeQuizId);
          if (hasLocalData || userNavigatedManuallyRef.current) {
            scheduleCloudSync(true);
          }
          return;
        }

        applyingRemoteSyncRef.current = true;
        let shouldUploadMerged = false;

        try {
          const fromOtherDevice = remote.lastDeviceId !== deviceSessionIdRef.current;

          const lecMerge = mergeRemoteCompletedLectures(uid, remote.completedLectures);
          if (lecMerge.changedLocal) {
            setCompletedLectureIds(getCompletedLectureIds(uid));
          }
          if (lecMerge.needsUpload) shouldUploadMerged = true;

          const mediaMerge = mergeRemoteMediaPositions(
            uid,
            remote.mediaPositions,
            remote.mediaUpdatedAt
          );
          if (mediaMerge.needsUpload) shouldUploadMerged = true;

          const remoteSeen = Array.isArray(remote.seenNotificationIds)
            ? remote.seenNotificationIds
            : [];
          if (remoteSeen.length > 0) {
            setSeenNotificationIds((prev) => {
              let added = false;
              const next = new Set(prev);
              for (const id of remoteSeen) {
                if (id && !next.has(id)) {
                  next.add(id);
                  added = true;
                }
              }
              if (!added) return prev;
              try {
                localStorage.setItem(
                  `zulfi_seen_notifs_${uid}`,
                  JSON.stringify(Array.from(next).slice(-200))
                );
              } catch {
                // Ignore storage quota errors
              }
              return next;
            });
          }

          const targetCohortId =
            studentProfileRef.current?.cohortId ||
            remote.lastCohortId ||
            supervisorCohortIdRef.current ||
            '';
          if (targetCohortId && remote.lastCourseLectureId) {
            const localLast = getLastStudiedLecture(uid, targetCohortId);
            const remoteNavAt = remote.navUpdatedAt || 0;
            if (!localLast || remoteNavAt > (localLast.updatedAt || 0)) {
              setLastStudiedLecture(uid, targetCohortId, remote.lastCourseLectureId, {
                fromRemote: true,
                updatedAt: remoteNavAt || Date.now(),
              });
            } else if ((localLast.updatedAt || 0) > remoteNavAt) {
              shouldUploadMerged = true;
            }
          }

          if (
            isAdminRef.current &&
            adminUnlockedRef.current &&
            remote.supervisorCohortId &&
            remote.supervisorCohortId !== supervisorCohortIdRef.current &&
            cohortsRef.current.some((c) => c.id === remote.supervisorCohortId)
          ) {
            void handleSupervisorSelectCohortRef.current?.(remote.supervisorCohortId);
          }

          if (remote.activeQuizId && Array.isArray(remote.activeQuizAnswers)) {
            const alreadySubmitted = submissionsRef.current.some(
              (s) => s.quizId === remote.activeQuizId
            );
            if (!alreadySubmitted) {
              const localDraft = loadQuizDraft(remote.activeQuizId, uid);
              const remoteTs = remote.navUpdatedAt || 0;
              if (!localDraft || remoteTs > (localDraft.updatedAtMs || 0)) {
                lastActiveQuizIdRef.current = remote.activeQuizId;
                saveQuizDraft(
                  remote.activeQuizId,
                  uid,
                  remote.activeQuizAnswers,
                  remote.activeQuizStartedAtMs || Date.now(),
                  { fromRemote: true, updatedAtMs: remoteTs || Date.now() }
                );
              }
            }
          } else if (remote.activeQuizId === '' && fromOtherDevice) {
            const draftQuizToClear =
              lastActiveQuizIdRef.current || navStateRef.current.quizId || '';
            if (draftQuizToClear) {
              const localDraft = loadQuizDraft(draftQuizToClear, uid);
              if (localDraft && (remote.navUpdatedAt || 0) > (localDraft.updatedAtMs || 0)) {
                clearQuizDraft(draftQuizToClear, uid, { fromRemote: true });
                lastActiveQuizIdRef.current = '';
                void listSubmissionsForStudent(uid, true)
                  .then((subs) => setSubmissions(subs))
                  .catch(() => {});
              }
            }
          }

          const remoteNavAt = remote.navUpdatedAt || 0;
          const shouldRestoreInitial =
            isInitialSnapshot &&
            !openedWithExplicitHashRef.current &&
            !userNavigatedManuallyRef.current &&
            remoteNavAt > 0;
          const shouldMirrorLiveUpdate =
            !isInitialSnapshot &&
            fromOtherDevice &&
            remoteNavAt > lastNavUpdatedAtRef.current &&
            !navStateRef.current.accountModalOpen &&
            (document.visibilityState === 'hidden' || !navStateRef.current.quizId);

          if (shouldRestoreInitial || shouldMirrorLiveUpdate) {
            const safeSection: ActiveSection =
              remote.lastSection === 'admin'
                ? isAdminRef.current && adminUnlockedRef.current
                  ? 'admin'
                  : 'lectures'
                : remote.lastSection === 'quizzes' || remote.lastSection === 'grades'
                ? remote.lastSection
                : 'lectures';
            lastNavUpdatedAtRef.current = remoteNavAt;
            replaceNavState(() => ({
              activeSection: safeSection,
              subject: remote.lastSubject || null,
              lectureId: remote.lastLectureId || null,
              quizId: remote.lastQuizId || null,
            }));
            if (safeSection === 'grades' || safeSection === 'quizzes') {
              void listSubmissionsForStudent(uid, true)
                .then((subs) => setSubmissions(subs))
                .catch(() => {});
            }
          }
        } finally {
          const settledPayload = buildLocalSyncPayload(uid);
          lastUploadedDigestRef.current = getSyncPayloadDigest(settledPayload);
          window.setTimeout(() => {
            applyingRemoteSyncRef.current = false;
          }, 0);
        }

        if (shouldUploadMerged) {
          window.setTimeout(() => {
            scheduleCloudSync(true);
          }, 50);
        }
      },
      () => {
        userStateSyncDisabledRef.current = true;
      }
    );

    const unsubCompletion = subscribeLectureCompletionChanges((detail) => {
      if (!detail || detail.uid !== uid || detail.fromRemote) return;
      scheduleCloudSync(true);
    });
    const unsubMedia = subscribeMediaPositionChanges((detail) => {
      if (!detail || detail.uid !== uid || detail.fromRemote) return;
      scheduleCloudSync(Boolean(detail.flushCloud));
    });
    const unsubLastLec = subscribeLastLectureChanges((detail) => {
      if (!detail || detail.uid !== uid || detail.fromRemote) return;
      lastNavUpdatedAtRef.current = Date.now();
      scheduleCloudSync(true);
    });
    const unsubQuizDraft = subscribeQuizDraftChanges((detail) => {
      if (!detail || detail.uid !== uid || detail.fromRemote) return;
      if (detail.active === false) {
        if (lastActiveQuizIdRef.current === detail.quizId) {
          lastActiveQuizIdRef.current = '';
        }
      } else if (detail.quizId) {
        lastActiveQuizIdRef.current = detail.quizId;
      }
      lastNavUpdatedAtRef.current = Date.now();
      scheduleCloudSync(true);
    });

    const handlePageFlush = () => {
      if (document.visibilityState && document.visibilityState !== 'hidden') return;
      void flushCloudSync(uid);
    };
    const handlePageHide = () => {
      void flushCloudSync(uid);
    };

    document.addEventListener('visibilitychange', handlePageFlush);
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      active = false;
      unsubscribeCloud();
      unsubCompletion();
      unsubMedia();
      unsubLastLec();
      unsubQuizDraft();
      document.removeEventListener('visibilitychange', handlePageFlush);
      window.removeEventListener('pagehide', handlePageHide);
      if (syncFlushTimerRef.current !== null) {
        window.clearTimeout(syncFlushTimerRef.current);
        syncFlushTimerRef.current = null;
      }
    };
  }, [
    buildLocalSyncPayload,
    canViewPortal,
    flushCloudSync,
    getSyncPayloadDigest,
    replaceNavState,
    scheduleCloudSync,
    user?.uid,
  ]);

  useEffect(() => {
    const uid = user?.uid;
    if (!uid || !canViewPortal || applyingRemoteSyncRef.current) return;
    if (hydratedUidRef.current !== uid) return;
    if (restoredCloudNavForUidRef.current !== uid && !userNavigatedManuallyRef.current) {
      return;
    }
    scheduleCloudSync(true);
  }, [
    canViewPortal,
    navState.activeSection,
    navState.lectureId,
    navState.quizId,
    navState.subject,
    scheduleCloudSync,
    seenNotificationIds,
    supervisorCohortId,
    user?.uid,
  ]);

  useEffect(() => {
    if (!canViewPortal) return;
    setNotifNowMs(Date.now());
    let lastWakeSyncMs = 0;

    const syncNotifMeta = (force = false) => {
      if (!activePushCohortId || !navigator.onLine) return;
      void fetchCohortNotificationMeta(activePushCohortId, force)
        .then((nextMeta) => {
          setCohortNotifMetaState((prev) => {
            if (JSON.stringify(prev) === JSON.stringify(nextMeta)) return prev;
            const cached = loadCohortCatalog(activePushCohortId);
            if (cached) {
              saveCohortCatalog(activePushCohortId, {
                ...cached,
                notifMeta: nextMeta,
              });
            }
            return nextMeta;
          });
        })
        .catch(() => {});
    };

    syncNotifMeta(false);
    const interval = window.setInterval(() => {
      setNotifNowMs(Date.now());
      syncNotifMeta(false);
    }, 30_000);

    const onWake = () => {
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      const now = Date.now();
      setNotifNowMs(now);
      if (now - lastWakeSyncMs >= 10_000) {
        lastWakeSyncMs = now;
        syncNotifMeta(true);
      }
    };

    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, [activePushCohortId, canViewPortal]);

  useEffect(() => {
    if (!isAdmin || !adminUnlocked || navState.activeSection === 'admin') return;
    if (lectures.length === 0 && quizzes.length === 0) return;

    const runAutoDispatch = () => {
      if (!navigator.onLine) return;
      void dispatchDueBatchInBackground(lectures, quizzes, 12 * 60 * 60 * 1000).catch(() => {});
    };

    runAutoDispatch();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        runAutoDispatch();
      }
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [adminUnlocked, isAdmin, lectures, navState.activeSection, quizzes]);

  useEffect(() => {
    if (!user?.uid) {
      setSeenNotificationIds(new Set());
      return;
    }
    try {
      const raw = localStorage.getItem(`zulfi_seen_notifs_${user.uid}`);
      const parsed = raw ? (JSON.parse(raw) as string[]) : [];
      setSeenNotificationIds(new Set(Array.isArray(parsed) ? parsed : []));
    } catch {
      setSeenNotificationIds(new Set());
    }
  }, [user?.uid]);

  const markNotificationsSeen = useCallback(
    (ids: string[]) => {
      if (!user?.uid || ids.length === 0) return;
      setSeenNotificationIds((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.add(id);
        try {
          localStorage.setItem(
            `zulfi_seen_notifs_${user.uid}`,
            JSON.stringify(Array.from(next).slice(-200))
          );
        } catch {
          // Ignore storage quota errors
        }
        return next;
      });
    },
    [user?.uid]
  );

  // Existing students (added before EXISTING_STUDENTS_NOTIF_CUTOFF_MS) receive all notifications;
  // newly added students only receive notifications issued after their addition timestamp.
  const notifStartCutoffMs = useMemo(() => {
    if (isAdmin && !studentProfile) return 0;
    const effectiveAddedMs =
      typeof studentEnrolledAtMs === 'number'
        ? studentEnrolledAtMs
        : safeToMillis(studentProfile?.createdAt);
    if (typeof effectiveAddedMs !== 'number' || effectiveAddedMs <= EXISTING_STUDENTS_NOTIF_CUTOFF_MS) {
      return 0;
    }
    return effectiveAddedMs;
  }, [isAdmin, studentEnrolledAtMs, studentProfile]);

  const appNotifications = useMemo<AppNotificationItem[]>(() => {
    if (!canViewPortal) return [];
    const items: AppNotificationItem[] = [];

    for (const lec of Array.isArray(lectures) ? lectures : []) {
      if (!lec || !lec.isPublished || lec.notifyStudents === false) continue;
      const relMs = Date.parse(lec.releaseAt);
      if (
        Number.isFinite(relMs) &&
        relMs <= notifNowMs &&
        (notifStartCutoffMs === 0 || relMs >= notifStartCutoffMs)
      ) {
        items.push({
          id: `lec_${lec.id}`,
          pushTag: `lecture_${lec.id}`,
          kind: 'lecture',
          title: `محاضرة جديدة في ${lec.subject}`,
          body: `${lec.title} — متاحة الآن للاستماع والمشاهدة.`,
          url: `/#/lecture/${encodeURIComponent(lec.id)}`,
          timestampMs: relMs,
        });
      }
    }

    for (const qz of Array.isArray(quizzes) ? quizzes : []) {
      if (!qz || !qz.isPublished || qz.notifyStudents === false) continue;
      if (isExternalQuiz(qz) && completedLectureIds.has(toExternalQuizCompletionKey(qz.id))) {
        continue;
      }
      const openMs = Date.parse(qz.openAt);
      const closeMs = Date.parse(qz.closeAt);
      if (
        Number.isFinite(openMs) &&
        openMs <= notifNowMs &&
        (!Number.isFinite(closeMs) || closeMs > notifNowMs) &&
        (notifStartCutoffMs === 0 || openMs >= notifStartCutoffMs)
      ) {
        items.push({
          id: `quiz_${qz.id}`,
          pushTag: `quiz_${qz.id}`,
          kind: 'quiz',
          title: 'اختبار متاح الآن',
          body: `${qz.title} — يُرجى الدخول وحل الاختبار قبل إغلاقه.`,
          url: `/#/quiz/${encodeURIComponent(qz.id)}`,
          timestampMs: openMs,
        });
      }
    }

    const announcements = Array.isArray(cohortNotifMetaState?.announcements)
      ? cohortNotifMetaState.announcements
      : [];
    for (const ann of announcements) {
      if (!ann) continue;
      const createdMs = Date.parse(ann.createdAt);
      if (notifStartCutoffMs > 0 && (!Number.isFinite(createdMs) || createdMs < notifStartCutoffMs)) {
        continue;
      }
      items.push({
        id: `ann_${ann.id}`,
        pushTag: ann.id.startsWith('ann_') ? ann.id : `ann_${ann.id}`,
        kind: 'announcement',
        title: ann.title,
        body: ann.body,
        url: ann.url || '/#/',
        timestampMs: Number.isFinite(createdMs) ? createdMs : notifNowMs,
      });
    }

    return items.sort((a, b) => b.timestampMs - a.timestampMs).slice(0, 50);
  }, [
    canViewPortal,
    cohortNotifMetaState?.announcements,
    completedLectureIds,
    lectures,
    notifNowMs,
    notifStartCutoffMs,
    quizzes,
  ]);

  useEffect(() => {
    if (!canViewPortal || !user?.uid || appNotifications.length === 0) return;
    const storageKey = `zulfi_browser_notified_${user.uid}`;
    const osStorageKey = `zulfi_os_notified_${user.uid}`;
    let notifiedSet: Set<string>;
    let osNotifiedSet: Set<string>;
    try {
      const raw = localStorage.getItem(storageKey);
      notifiedSet = new Set(raw ? (JSON.parse(raw) as string[]) : []);
    } catch {
      notifiedSet = new Set();
    }
    try {
      const rawOs = localStorage.getItem(osStorageKey);
      osNotifiedSet = new Set(rawOs ? (JSON.parse(rawOs) as string[]) : []);
    } catch {
      osNotifiedSet = new Set();
    }

    const freshCutoffMs = Math.max(notifNowMs - 48 * 60 * 60 * 1000, notifStartCutoffMs);
    const newlyDueBanner = appNotifications.filter(
      (item) => item.timestampMs >= freshCutoffMs && !notifiedSet.has(item.id)
    );

    if (newlyDueBanner.length > 0) {
      const latest = newlyDueBanner[0];
      setForegroundNotice({
        id: latest.id,
        title: latest.title,
        body: latest.body,
        url: latest.url,
      });

      for (const item of appNotifications) {
        notifiedSet.add(item.id);
      }
      try {
        localStorage.setItem(storageKey, JSON.stringify(Array.from(notifiedSet).slice(-250)));
      } catch {
        // Ignore storage quota errors
      }
    }

    // If background Web Push is already active on this device, skip local OS notification
    // to prevent showing the same alert twice (once from push-sw.js, once from App.tsx).
    const localPushState = readLocalPushSyncState(user.uid);
    if (
      localPushState?.webPushActive &&
      typeof Notification !== 'undefined' &&
      Notification.permission === 'granted'
    ) {
      return undefined;
    }

    const newlyDueOs = appNotifications.filter(
      (item) => item.timestampMs >= freshCutoffMs && !osNotifiedSet.has(item.id)
    );
    if (
      newlyDueOs.length > 0 &&
      typeof window !== 'undefined' &&
      'Notification' in window &&
      Notification.permission === 'granted'
    ) {
      const latestOs = newlyDueOs[0];
      let cancelled = false;
      void showLocalBrowserNotification({
        title: latestOs.title,
        body: latestOs.body,
        url: latestOs.url,
        tag: latestOs.pushTag || latestOs.id,
      }).then((shown) => {
        if (cancelled || !shown) return;
        for (const item of appNotifications) {
          osNotifiedSet.add(item.id);
        }
        try {
          localStorage.setItem(osStorageKey, JSON.stringify(Array.from(osNotifiedSet).slice(-250)));
        } catch {
          // Ignore storage quota errors
        }
      });
      return () => {
        cancelled = true;
      };
    }
    return undefined;
  }, [appNotifications, canViewPortal, notifNowMs, notifStartCutoffMs, user?.uid]);

  useEffect(() => {
    void fetchSocialSettings()
      .then((res) => setSocialSettings(res))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!canViewPortal || !user?.uid || !activePushCohortId) return;
    if (!isInstalledPwaApp()) return;

    let cancelled = false;
    let cleanupForeground: (() => void) | undefined;
    let lastSyncAt = Date.now();

    void syncPushSubscriptionIfGranted({ uid: user.uid, cohortId: activePushCohortId });
    void subscribeForegroundPushMessages((msg) => {
      if (!cancelled) {
        setForegroundNotice(msg);
      }
    }).then((unsub) => {
      if (cancelled) {
        unsub();
      } else {
        cleanupForeground = unsub;
      }
    });

    const handleVisibilityChange = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
      if (Date.now() - lastSyncAt < 60_000) return;
      lastSyncAt = Date.now();
      void syncPushSubscriptionIfGranted({ uid: user.uid, cohortId: activePushCohortId });
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      cancelled = true;
      cleanupForeground?.();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [canViewPortal, user?.uid, activePushCohortId]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const handleSwMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string } | null;
      if (data?.type === 'ZULFI_PUSH_NAVIGATE' && typeof data.url === 'string') {
        const parsed = parseNavHashTarget(data.url);
        if (parsed) {
          pushNavState(() => ({ ...parsed, accountModalOpen: false }));
        }
      }
    };
    navigator.serviceWorker.addEventListener('message', handleSwMessage);
    return () => navigator.serviceWorker.removeEventListener('message', handleSwMessage);
  }, [pushNavState]);

  const effectiveStudentViewProfile: StudentProfile | null =
    studentProfile ||
    (isAdmin && adminUnlocked && user
      ? {
          id: user.uid,
          uid: user.uid,
          fullName: adminName || user.displayName || 'مشرف الأكاديمية',
          email: user.email || '',
          cohortId: selectedSupervisorCohort?.id || '',
          cohortName: selectedSupervisorCohort?.name || 'معاينة الدفعات',
          pinHash: '',
          status: 'active',
        }
      : null);

  return (
    <div className="min-h-screen flex flex-col bg-[#FBF9F4] text-[#082E23]">
      <Navbar
        isAuthenticated={Boolean(user)}
        isAdmin={isAdmin}
        adminUnlocked={adminUnlocked}
        hasProfile={studentReady}
        activeSection={navState.activeSection}
        socialSettings={socialSettings}
        notifications={appNotifications}
        seenNotificationIds={seenNotificationIds}
        onSelectNotification={(item) => {
          markNotificationsSeen([item.id]);
          const parsed = parseNavHashTarget(item.url);
          if (parsed) {
            pushNavState(() => ({ ...parsed, accountModalOpen: false }));
          }
        }}
        onMarkAllNotificationsRead={() => {
          markNotificationsSeen(appNotifications.map((n) => n.id));
        }}
        onNavigate={(section) => {
          if (user) {
            pushNavState(() => ({
              activeSection: section,
              subject: null,
              lectureId: null,
              quizId: null,
              accountModalOpen: false,
            }));
            window.scrollTo({ top: 0, behavior: 'smooth' });
          } else if (navState.loginViewOpen) {
            goBackNav(() => ({ loginViewOpen: false }));
          }
        }}
        onOpenAccount={() => pushNavState(() => ({ accountModalOpen: true }))}
        onAuthAction={handleAuthAction}
      />

      <div className="flex-1">
        {foregroundNotice && (
          <div className="max-w-7xl mx-auto px-4 sm:px-8 pt-4">
            <div className="bg-[#0F5A45] text-white border border-[#C89020]/50 rounded-xl px-4 py-3 flex items-center justify-between gap-3 shadow-sm">
              <div className="flex items-start gap-2.5 min-w-0">
                <Bell className="w-4 h-4 text-[#E6C57B] shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-xs font-bold truncate">{foregroundNotice.title}</p>
                  <p className="text-xs text-[#E8DFC8] truncate">{foregroundNotice.body}</p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    if (foregroundNotice.id) {
                      markNotificationsSeen([foregroundNotice.id]);
                    }
                    const parsed = parseNavHashTarget(foregroundNotice.url);
                    if (parsed) {
                      pushNavState(() => ({ ...parsed, accountModalOpen: false }));
                    }
                    setForegroundNotice(null);
                  }}
                  className="px-3 py-1 bg-white text-[#0F5A45] text-xs font-semibold rounded-md hover:bg-[#F5EFE0] cursor-pointer"
                >
                  عرض
                </button>
                <button
                  type="button"
                  aria-label="إغلاق التنبيه"
                  onClick={() => {
                    if (foregroundNotice.id) {
                      markNotificationsSeen([foregroundNotice.id]);
                    }
                    setForegroundNotice(null);
                  }}
                  className="p-1 text-[#E8DFC8] hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        )}
        {!authReady || dataLoading ? (
          <LoadingPortalScreen variant="portal" />
        ) : !canViewPortal ? (
          <AuthPortal
            user={user}
            existingProfile={studentProfile}
            pinUnlocked={pinUnlocked}
            isAdmin={isAdmin}
            adminUnlocked={adminUnlocked}
            adminPasswordHash={adminPasswordHash}
            adminName={adminName}
            preEnrolled={preEnrolled}
            loginViewOpen={navState.loginViewOpen}
            externalError={externalAuthError}
            onClearExternalError={() => setExternalAuthError('')}
            onSetLoginView={(open) => {
              if (open) {
                pushNavState(() => ({ loginViewOpen: true }));
                window.scrollTo({ top: 0, behavior: 'smooth' });
              } else {
                goBackNav(() => ({ loginViewOpen: false }));
              }
            }}
            onPinUnlocked={() => setPinUnlocked(true)}
            onProfileSaved={async (profile) => {
              const cohortChanged = studentProfile?.cohortId !== profile.cohortId;
              setStudentProfile(profile);
              if (user) {
                if (!cohortChanged && lectures.length > 0 && hydratedUidRef.current === user.uid) {
                  saveWorkspaceSnapshot(user.uid, {
                    studentProfile: profile,
                    lectures,
                    quizzes,
                    submissions,
                    isAdmin,
                    adminName,
                    skipCatalogSave: true,
                  });
                } else {
                  await loadWorkspaceData(user, {
                    silent: true,
                    knownProfile: profile,
                    skipAdminCheck: !isAdmin,
                  });
                }
              }
            }}
            onAdminUnlocked={async (newHash) => {
              if (newHash) setAdminPasswordHash(newHash);
              setAdminUnlocked(true);
              replaceNavState(() => ({
                activeSection: 'admin',
                subject: null,
                lectureId: null,
                quizId: null,
              }));
              if (user) {
                await loadWorkspaceData(user);
              }
            }}
            onSignOut={handleAuthAction}
          />
        ) : navState.activeSection === 'admin' && isAdmin && adminUnlocked ? (
          <Suspense fallback={<LoadingPortalScreen variant="admin" />}>
            <AdminConsole
              onDataChanged={handleAdminDataChanged}
              adminContext={{
                role: adminRole,
                assignedRangeStart: adminRangeStart,
                assignedRangeEnd: adminRangeEnd,
                assignedCohortId: adminAssignedCohortId,
              }}
              onSocialSettingsChanged={(next) => setSocialSettings(next)}
            />
          </Suspense>
        ) : effectiveStudentViewProfile ? (
          <Suspense fallback={<LoadingPortalScreen variant="portal" />}>
            <StudentDashboard
              student={effectiveStudentViewProfile}
              cohort={activeCohort || selectedSupervisorCohort}
              levelSchedules={cohortLevelSchedules}
              lectures={lectures}
              quizzes={quizzes}
              submissions={submissions}
              activeSection={
                navState.activeSection === 'admin' ? 'lectures' : navState.activeSection
              }
              selectedSubjectPage={navState.subject}
              selectedLectureId={navState.lectureId}
              selectedQuizId={navState.quizId}
              completedLectureIds={completedLectureIds}
              onToggleLectureCompleted={handleToggleLectureCompleted}
              onSelectSubjectPage={(subj) => {
                pushNavState(() => ({
                  activeSection: 'lectures',
                  subject: subj,
                  lectureId: null,
                  quizId: null,
                }));
                window.scrollTo({ top: 0, behavior: 'auto' });
              }}
              onSelectLectureId={(lecId) => {
                if (lecId) markNotificationsSeen([`lec_${lecId}`]);
                pushNavState(() => ({
                  lectureId: lecId,
                  quizId: null,
                }));
                window.scrollTo({ top: 0, behavior: 'auto' });
              }}
              onSelectQuizId={(qId) => {
                if (qId) markNotificationsSeen([`quiz_${qId}`]);
                pushNavState(() => ({
                  quizId: qId,
                }));
                window.scrollTo({ top: 0, behavior: 'auto' });
              }}
              onOpenQuizFromLecture={(qId) => {
                if (qId) markNotificationsSeen([`quiz_${qId}`]);
                pushNavState(() => ({
                  quizId: qId,
                }));
                window.scrollTo({ top: 0, behavior: 'auto' });
              }}
              onBack={() =>
                goBackNav((prev) => {
                  if (prev.quizId) return { quizId: null };
                  if (prev.lectureId) return { lectureId: null };
                  if (prev.subject) return { subject: null };
                  if (prev.activeSection !== 'lectures') return { activeSection: 'lectures' };
                  return {};
                })
              }
              onNavigate={(sec) => {
                pushNavState(() => ({
                  activeSection: sec,
                  subject: null,
                  lectureId: null,
                  quizId: null,
                }));
              }}
              onSubmissionAdded={(sub) =>
                setSubmissions((prev) => {
                  const next = [...prev.filter((p) => p.id !== sub.id), sub];
                  if (user?.uid && hydratedUidRef.current === user.uid) {
                    saveWorkspaceSnapshot(user.uid, {
                      studentProfile,
                      lectures,
                      quizzes,
                      submissions: next,
                      submissionsCachedAt: Date.now(),
                      isAdmin,
                      adminName,
                      skipCatalogSave: true,
                    });
                  }
                  return next;
                })
              }
              supervisorCohortMode={
                isAdmin && adminUnlocked && !studentProfile
                  ? {
                      cohorts,
                      selectedCohortId: selectedSupervisorCohort?.id || '',
                      onSelectCohort: (id) => void handleSupervisorSelectCohort(id),
                      onJoinCohortAsStudent: handleSupervisorJoinCohort,
                    }
                  : undefined
              }
            />
          </Suspense>
        ) : null}
      </div>

      {navState.accountModalOpen && user && (
        <Suspense fallback={null}>
          <AccountSettingsModal
            user={user}
            studentProfile={studentProfile}
            fallbackCohortId={activePushCohortId}
            isAdmin={isAdmin}
            adminUnlocked={adminUnlocked}
            adminName={adminName}
            onProfileUpdated={(updated) => {
              setStudentProfile(updated);
              if (user?.uid && hydratedUidRef.current === user.uid) {
                saveWorkspaceSnapshot(user.uid, {
                  studentProfile: updated,
                  lectures,
                  quizzes,
                  submissions,
                  isAdmin,
                  adminName,
                  skipCatalogSave: true,
                });
              }
            }}
            onAdminPasswordUpdated={(newHash) => setAdminPasswordHash(newHash)}
            onAdminNameUpdated={(nextName) => setAdminName(nextName)}
            onClose={() => goBackNav(() => ({ accountModalOpen: false }))}
          />
        </Suspense>
      )}

      <footer className="border-t border-[#E8DFC8] bg-[#FFFDF8] mt-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-8 py-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-600">
          <span>أكاديمية زلفى للعلم الشرعي — منصة الطلبة والمحاضرات المجدولة</span>
          <div className="flex flex-wrap items-center justify-center gap-3">
            {socialSettings.facebookUrl && isSafeHttpUrl(socialSettings.facebookUrl) && (
              <>
                <a
                  href={socialSettings.facebookUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-[#7A5915] hover:text-[#B07D18] transition-colors font-medium"
                >
                  <svg className="w-3.5 h-3.5 fill-current text-[#C89020]" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M22 12c0-5.52-4.48-10-10-10S2 6.48 2 12c0 4.84 3.44 8.87 8 9.8V15H8v-3h2V9.5C10 7.57 11.57 6 13.5 6H16v3h-2c-.55 0-1 .45-1 1v2h3v3h-3v6.95c5.05-.5 9-4.76 9-9.95z" />
                  </svg>
                  <span>فيسبوك</span>
                </a>
                <span className="text-[#D5C9AB]" aria-hidden="true">·</span>
              </>
            )}
            {socialSettings.youtubeUrl && isSafeHttpUrl(socialSettings.youtubeUrl) && (
              <>
                <a
                  href={socialSettings.youtubeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-[#7A5915] hover:text-[#B07D18] transition-colors font-medium"
                >
                  <svg className="w-3.5 h-3.5 fill-current text-[#C89020]" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M23.5 6.2a3.02 3.02 0 0 0-2.12-2.14C19.52 3.55 12 3.55 12 3.55s-7.52 0-9.38.51A3.02 3.02 0 0 0 .5 6.2 31.3 31.3 0 0 0 0 12a31.3 31.3 0 0 0 .5 5.8 3.02 3.02 0 0 0 2.12 2.14c1.86.51 9.38.51 9.38.51s7.52 0 9.38-.51a3.02 3.02 0 0 0 2.12-2.14A31.3 31.3 0 0 0 24 12a31.3 31.3 0 0 0-.5-5.8zM9.6 15.6V8.4L15.8 12l-6.2 3.6z" />
                  </svg>
                  <span>يوتيوب</span>
                </a>
                <span className="text-[#D5C9AB]" aria-hidden="true">·</span>
              </>
            )}
            <span>جميع الحقوق محفوظة للأكاديمية</span>
          </div>
        </div>
      </footer>

      <OfflineIndicator />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ZulfiAcademyApp />
    </ErrorBoundary>
  );
}
