import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { deleteUser, onAuthStateChanged, signOut, type User } from 'firebase/auth';
import { auth } from './lib/firebase';
import { lazyWithRetry } from './lib/lazyWithRetry';
import {
  clearWorkspaceSnapshot,
  getCompletedLectureIds,
  loadWorkspaceSnapshot,
  markLectureCompleted,
  saveWorkspaceSnapshot,
  subscribeLectureCompletionChanges,
} from './lib/offlineMedia';
import {
  createOrUpdateStudentProfile,
  getPreEnrolledStudent,
  getStudentProfile,
  listCohorts,
  listLecturesForCohort,
  listQuizzesForCohort,
  listSubmissionsForStudent,
  markPreEnrolledClaimed,
  resolveAdminContext,
} from './lib/academyService';
import { ErrorBoundary } from './components/ErrorBoundary';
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

const StudentDashboard = lazyWithRetry(loadStudentDashboard);
const AdminConsole = lazyWithRetry(loadAdminConsole);
const AccountSettingsModal = lazyWithRetry(loadAccountSettingsModal);

import type {
  Cohort,
  Lecture,
  PreEnrolledStudent,
  Quiz,
  QuizSubmission,
  StudentProfile,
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

function buildNavHash(state: ZulfiNavState): string {
  if (state.accountModalOpen) return '#/account';
  if (state.loginViewOpen) return '#/login';
  if (state.quizId) return `#/quiz/${encodeURIComponent(state.quizId)}`;
  if (state.lectureId) return `#/lecture/${encodeURIComponent(state.lectureId)}`;
  if (state.subject) return `#/subject/${encodeURIComponent(state.subject)}`;
  if (state.activeSection !== 'lectures') return `#/${state.activeSection}`;
  return '#/';
}

function ZulfiAcademyApp() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminUnlocked, setAdminUnlocked] = useState(false);
  const [adminPasswordHash, setAdminPasswordHash] = useState<string | null>(null);
  const [adminName, setAdminName] = useState<string | null>(null);

  const [cohorts, setCohorts] = useState<Cohort[]>([]);
  const [supervisorCohortId, setSupervisorCohortId] = useState('');
  const [studentProfile, setStudentProfile] = useState<StudentProfile | null>(null);
  const [preEnrolled, setPreEnrolled] = useState<PreEnrolledStudent | null>(null);
  const [pinUnlocked, setPinUnlocked] = useState(false);

  const [lectures, setLectures] = useState<Lecture[]>([]);
  const [quizzes, setQuizzes] = useState<Quiz[]>([]);
  const [submissions, setSubmissions] = useState<QuizSubmission[]>([]);
  const [completedLectureIds, setCompletedLectureIds] = useState<Set<string>>(() => new Set());
  const [dataLoading, setDataLoading] = useState(false);
  const [externalAuthError, setExternalAuthError] = useState('');

  const [navState, setNavState] = useState<ZulfiNavState>(INITIAL_NAV_STATE);
  const navStateRef = useRef<ZulfiNavState>(INITIAL_NAV_STATE);
  const hydratedUidRef = useRef<string | null>(null);
  const submissionsRef = useRef<QuizSubmission[]>([]);
  submissionsRef.current = submissions;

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
      } else {
        window.history.replaceState(INITIAL_NAV_STATE, '', buildNavHash(INITIAL_NAV_STATE));
      }
    } catch {
      // Ignore history errors
    }

    const handlePopState = (event: PopStateEvent) => {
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
      }
    ) => {
      const silent = Boolean(options?.silent);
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

        // Hop 1: Resolve admin privileges + student profile in parallel
        const [adminCtx, initialProfile] = await Promise.all([
          resolveAdminContext(currentUser.uid, currentUser.email),
          getStudentProfile(currentUser.uid).catch((err) => {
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

        if (adminFlag) {
          void loadAdminConsole();
        }

        let profile = initialProfile;
        let pre: PreEnrolledStudent | null = null;
        let activeCohorts: Cohort[] = [];

        if (adminFlag || (!profile && currentUser.email)) {
          const [fetchedCohorts, fetchedPre] = await Promise.all([
            adminFlag
              ? listCohorts(true).catch(() => [] as Cohort[])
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

          const [lecRes, quizRes, subRes] = await Promise.allSettled([
            listLecturesForCohort(profile.cohortId, false),
            listQuizzesForCohort(profile.cohortId, false),
            listSubmissionsForStudent(currentUser.uid),
          ]);

          if (lecRes.status === 'fulfilled') setLectures(lecRes.value);
          if (quizRes.status === 'fulfilled') setQuizzes(quizRes.value);
          if (subRes.status === 'fulfilled') setSubmissions(subRes.value);

          if (
            lecRes.status === 'fulfilled' &&
            quizRes.status === 'fulfilled' &&
            verifiedSession &&
            (!adminFlag || adminSession)
          ) {
            saveWorkspaceSnapshot(currentUser.uid, {
              studentProfile: profile,
              lectures: lecRes.value,
              quizzes: quizRes.value,
              submissions: subRes.status === 'fulfilled' ? subRes.value : submissionsRef.current,
              isAdmin: adminFlag,
              adminName: adminCtx.adminName,
            });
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

          if (adminFlag && adminSession && activeCohorts.length > 0) {
            const targetCohortId =
              (preferredSupervisorCohortId &&
                activeCohorts.some((c) => c.id === preferredSupervisorCohortId) &&
                preferredSupervisorCohortId) ||
              activeCohorts[0].id;
            setSupervisorCohortId(targetCohortId);
            const [lecRes, quizRes] = await Promise.allSettled([
              listLecturesForCohort(targetCohortId, false),
              listQuizzesForCohort(targetCohortId, false),
            ]);
            if (lecRes.status === 'fulfilled') setLectures(lecRes.value);
            if (quizRes.status === 'fulfilled') setQuizzes(quizRes.value);
            setSubmissions([]);

            if (lecRes.status === 'fulfilled' && quizRes.status === 'fulfilled') {
              saveWorkspaceSnapshot(currentUser.uid, {
                studentProfile: null,
                lectures: lecRes.value,
                quizzes: quizRes.value,
                submissions: [],
                isAdmin: true,
                adminName: adminCtx.adminName,
              });
              hydratedUidRef.current = currentUser.uid;
            }

            if (!silent) {
              replaceNavState((prev) => ({
                activeSection: prev.activeSection === 'lectures' ? 'admin' : prev.activeSection,
              }));
            }
          } else {
            if (hydratedUidRef.current !== currentUser.uid) {
              setLectures([]);
              setQuizzes([]);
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
          setPinUnlocked(canHydrateStudent);
          setLectures(snapshot.lectures);
          setQuizzes(snapshot.quizzes);
          setSubmissions(snapshot.submissions);
          setDataLoading(false);
          setAuthReady(true);

          if (snapshot.isAdmin) {
            void loadAdminConsole();
          }

          // Background refresh without blocking the UI
          void loadWorkspaceData(nextUser, { silent: true });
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
        hydratedUidRef.current = null;
        setUser(null);
        setIsAdmin(false);
        setAdminUnlocked(false);
        setAdminPasswordHash(null);
        setAdminName(null);
        setStudentProfile(null);
        setPreEnrolled(null);
        setPinUnlocked(false);
        setLectures([]);
        setQuizzes([]);
        setSubmissions([]);
        setDataLoading(false);
        setAuthReady(true);
      }
    });
    return unsubscribe;
  }, [loadWorkspaceData, replaceNavState]);

  const handleSupervisorSelectCohort = async (nextCohortId: string) => {
    setSupervisorCohortId(nextCohortId);
    const [lecList, quizList] = await Promise.all([
      listLecturesForCohort(nextCohortId, false).catch(() => [] as Lecture[]),
      listQuizzesForCohort(nextCohortId, false).catch(() => [] as Quiz[]),
    ]);
    setLectures(lecList);
    setQuizzes(quizList);
  };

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
    await loadWorkspaceData(user, { silent: true });
  };

  const handleAuthAction = async () => {
    if (user) {
      sessionStorage.removeItem(`zulfi_pin_verified_${user.uid}`);
      sessionStorage.removeItem(`zulfi_admin_unlocked_${user.uid}`);
      sessionStorage.removeItem('zulfi_verified_initial_pw');
      clearWorkspaceSnapshot(user.uid);
      hydratedUidRef.current = null;
      setAdminUnlocked(false);
      setAdminPasswordHash(null);
      setAdminName(null);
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
        {!authReady || dataLoading ? (
          <div className="max-w-7xl mx-auto px-4 sm:px-8 py-20 text-center text-sm text-slate-600">
            جارٍ تجهيز بوابة أكاديمية زلفى للعلم الشرعي...
          </div>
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
              setStudentProfile(profile);
              if (user) {
                await loadWorkspaceData(user, { silent: true });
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
          <Suspense
            fallback={
              <div className="max-w-7xl mx-auto px-4 sm:px-8 py-20 text-center text-sm text-slate-600">
                جارٍ تحميل لوحة الإدارة...
              </div>
            }
          >
            <AdminConsole
              onDataChanged={() => {
                if (user) {
                  void loadWorkspaceData(user, {
                    preferredSupervisorCohortId: supervisorCohortId,
                    silent: true,
                  });
                }
              }}
            />
          </Suspense>
        ) : effectiveStudentViewProfile ? (
          <Suspense
            fallback={
              <div className="max-w-7xl mx-auto px-4 sm:px-8 py-20 text-center text-sm text-slate-600">
                جارٍ تحميل البوابة العلمية...
              </div>
            }
          >
            <StudentDashboard
              student={effectiveStudentViewProfile}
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
                pushNavState(() => ({
                  lectureId: lecId,
                  quizId: null,
                }));
                window.scrollTo({ top: 0, behavior: 'auto' });
              }}
              onSelectQuizId={(qId) => {
                pushNavState(() => ({
                  quizId: qId,
                }));
                window.scrollTo({ top: 0, behavior: 'auto' });
              }}
              onOpenQuizFromLecture={(qId) => {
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
                      isAdmin,
                      adminName,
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
            isAdmin={isAdmin}
            adminUnlocked={adminUnlocked}
            adminName={adminName}
            onProfileUpdated={(updated) => setStudentProfile(updated)}
            onAdminPasswordUpdated={(newHash) => setAdminPasswordHash(newHash)}
            onAdminNameUpdated={(nextName) => setAdminName(nextName)}
            onClose={() => goBackNav(() => ({ accountModalOpen: false }))}
          />
        </Suspense>
      )}

      <footer className="border-t border-[#E8DFC8] bg-[#FFFDF8] mt-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-8 py-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-600">
          <span>أكاديمية زلفى للعلم الشرعي — منصة الطلبة والمحاضرات المجدولة</span>
          <span>جميع الحقوق محفوظة للأكاديمية</span>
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
