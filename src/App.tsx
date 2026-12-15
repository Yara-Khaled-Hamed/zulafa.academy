import { Suspense, useCallback, useEffect, useState } from 'react';
import { deleteUser, onAuthStateChanged, signOut, type User } from 'firebase/auth';
import { auth } from './lib/firebase';
import { lazyWithRetry } from './lib/lazyWithRetry';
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
  const [accountModalOpen, setAccountModalOpen] = useState(false);

  const [lectures, setLectures] = useState<Lecture[]>([]);
  const [quizzes, setQuizzes] = useState<Quiz[]>([]);
  const [submissions, setSubmissions] = useState<QuizSubmission[]>([]);
  const [dataLoading, setDataLoading] = useState(false);
  const [activeSection, setActiveSection] = useState<ActiveSection>('lectures');
  const [navTick, setNavTick] = useState(0);
  const [loginViewOpen, setLoginViewOpen] = useState(false);
  const [externalAuthError, setExternalAuthError] = useState('');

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
            adminFlag ? listCohorts(true).catch(() => [] as Cohort[]) : Promise.resolve([] as Cohort[]),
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
            setLoginViewOpen(true);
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
              setLoginViewOpen(true);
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
              setLoginViewOpen(true);
              await deleteUser(currentUser).catch(() => signOut(auth));
              return;
            }
            if (pendingHash !== pre.defaultPinHash) {
              sessionStorage.removeItem('zulfi_verified_initial_pw');
              setExternalAuthError('كلمة المرور غير مطابقة لكلمة المرور المسجلة لهذا البريد.');
              setLoginViewOpen(true);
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

          const [lecList, quizList, subList] = await Promise.all([
            listLecturesForCohort(profile.cohortId, false).catch(() => [] as Lecture[]),
            listQuizzesForCohort(profile.cohortId, false).catch(() => [] as Quiz[]),
            listSubmissionsForStudent(currentUser.uid).catch(() => [] as QuizSubmission[]),
          ]);
          setLectures(lecList);
          setQuizzes(quizList);
          setSubmissions(subList);

          if (!silent && adminSession && !verifiedSession) {
            setActiveSection('admin');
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
            const [lecList, quizList] = await Promise.all([
              listLecturesForCohort(targetCohortId, false).catch(() => [] as Lecture[]),
              listQuizzesForCohort(targetCohortId, false).catch(() => [] as Quiz[]),
            ]);
            setLectures(lecList);
            setQuizzes(quizList);
            setSubmissions([]);
            if (!silent) {
              setActiveSection((prev) => (prev === 'lectures' ? 'admin' : prev));
            }
          } else {
            setLectures([]);
            setQuizzes([]);
            setSubmissions([]);
            if (!silent && adminSession) {
              setActiveSection('admin');
            }
          }
        }
      } finally {
        if (!silent) {
          setDataLoading(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      if (nextUser) {
        setDataLoading(true);
        setUser(nextUser);
        setLoginViewOpen(false);
        // Preload portal code in parallel with Firestore queries
        void loadStudentDashboard();
        try {
          await loadWorkspaceData(nextUser);
        } catch {
          setDataLoading(false);
        } finally {
          setAuthReady(true);
        }
      } else {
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
  }, [loadWorkspaceData]);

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
      setAdminUnlocked(false);
      setAdminPasswordHash(null);
      setAdminName(null);
      setPreEnrolled(null);
      setAccountModalOpen(false);
      setExternalAuthError('');
      await signOut(auth);
      setActiveSection('lectures');
      setLoginViewOpen(false);
    } else {
      setExternalAuthError('');
      setLoginViewOpen(true);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const isVerifiedUser = Boolean(user);
  const studentReady = Boolean(
    studentProfile && !studentProfile.mustChangePassword && pinUnlocked
  );
  // Supervisors who unlocked admin gate can access both AdminConsole and StudentDashboard seamlessly
  const canViewPortal =
    isVerifiedUser &&
    (isAdmin ? adminUnlocked : studentReady);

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
        activeSection={activeSection}
        onNavigate={(section) => {
          if (user) {
            setActiveSection(section);
            setNavTick((t) => t + 1);
          } else {
            setLoginViewOpen(false);
          }
        }}
        onOpenAccount={() => setAccountModalOpen(true)}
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
            loginViewOpen={loginViewOpen}
            externalError={externalAuthError}
            onClearExternalError={() => setExternalAuthError('')}
            onSetLoginView={setLoginViewOpen}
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
              setActiveSection('admin');
              if (user) {
                await loadWorkspaceData(user);
              }
            }}
            onSignOut={handleAuthAction}
          />
        ) : activeSection === 'admin' && isAdmin && adminUnlocked ? (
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
              activeSection={activeSection === 'admin' ? 'lectures' : activeSection}
              navTick={navTick}
              onNavigate={(sec) => {
                setActiveSection(sec);
                setNavTick((t) => t + 1);
              }}
              onSubmissionAdded={(sub) =>
                setSubmissions((prev) => [...prev.filter((p) => p.id !== sub.id), sub])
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

      {accountModalOpen && user && (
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
            onClose={() => setAccountModalOpen(false)}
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
