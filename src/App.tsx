import { useCallback, useEffect, useState } from 'react';
import { getRedirectResult, onAuthStateChanged, signOut, type User } from 'firebase/auth';
import { auth } from './lib/firebase';
import {
  checkIsAdmin,
  createOrUpdateStudentProfile,
  getAdminPasswordHash,
  getPreEnrolledStudent,
  getStudentProfile,
  listCohorts,
  listLecturesForCohort,
  listQuizzesForCohort,
  listSubmissionsForStudent,
} from './lib/academyService';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Navbar, type ActiveSection } from './components/Navbar';
import { AuthPortal } from './components/AuthPortal';
import { StudentDashboard } from './components/StudentDashboard';
import { AdminConsole } from './components/AdminConsole';
import { AccountSettingsModal } from './components/AccountSettingsModal';
import { AcademyChatbot, type ChatbotSessionContext } from './components/AcademyChatbot';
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

  const loadWorkspaceData = useCallback(
    async (currentUser: User, adminFlag: boolean, preferredSupervisorCohortId?: string) => {
      setDataLoading(true);
      try {
        const [activeCohorts, profile, adminHash] = await Promise.all([
          listCohorts(true).catch(() => [] as Cohort[]),
          getStudentProfile(currentUser.uid).catch(() => null),
          adminFlag
            ? getAdminPasswordHash(currentUser.uid, currentUser.email).catch(() => null)
            : Promise.resolve(null),
        ]);
        setCohorts(activeCohorts);
        setStudentProfile(profile);
        setAdminPasswordHash(adminHash);

        let adminSession = false;
        if (adminFlag) {
          adminSession =
            Boolean(adminHash) &&
            sessionStorage.getItem(`zulfi_admin_unlocked_${currentUser.uid}`) === '1';
          setAdminUnlocked(adminSession);
        } else {
          setAdminUnlocked(false);
        }

        if (profile) {
          setPreEnrolled(null);
          const pinKey = `zulfi_pin_verified_${currentUser.uid}`;
          const signedInWithPassword = currentUser.providerData.some(
            (p) => p.providerId === 'password'
          );
          // Users who signed in via email+password or unlocked admins do not need a second PIN prompt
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

          if (adminSession && !verifiedSession) {
            setActiveSection('admin');
          }
        } else {
          setPinUnlocked(false);
          let pre: PreEnrolledStudent | null = null;
          if (currentUser.email) {
            try {
              pre = await getPreEnrolledStudent(currentUser.email);
            } catch {
              pre = null;
            }
          }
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
            setActiveSection((prev) => (prev === 'lectures' ? 'admin' : prev));
          } else {
            setLectures([]);
            setQuizzes([]);
            setSubmissions([]);
            if (adminSession) {
              setActiveSection('admin');
            }
          }
        }
      } finally {
        setDataLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    void getRedirectResult(auth).catch(() => {
      // Handled within AuthPortal when redirect flow is triggered
    });

    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      try {
        if (nextUser) {
          setLoginViewOpen(false);
          const adminFlag = await checkIsAdmin(nextUser.uid, nextUser.email);
          setIsAdmin(adminFlag);
          await loadWorkspaceData(nextUser, adminFlag);
        } else {
          setIsAdmin(false);
          setAdminUnlocked(false);
          setAdminPasswordHash(null);
          setStudentProfile(null);
          setPreEnrolled(null);
          setPinUnlocked(false);
          setLectures([]);
          setQuizzes([]);
          setSubmissions([]);
        }
      } catch {
        // Keep portal accessible even if initial Firestore check encounters a mismatch
      } finally {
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
      fullName: user.displayName || 'مشرف الأكاديمية',
      email: user.email,
      cohortId: cohort.id,
      cohortName: cohort.name,
      pinPlain: `supervisor_${user.uid.slice(0, 8)}`,
      mustChangePassword: false,
    });
    sessionStorage.setItem(`zulfi_pin_verified_${user.uid}`, '1');
    setStudentProfile(saved);
    setPinUnlocked(true);
    await loadWorkspaceData(user, isAdmin);
  };

  const handleAuthAction = async () => {
    if (user) {
      sessionStorage.removeItem(`zulfi_pin_verified_${user.uid}`);
      sessionStorage.removeItem(`zulfi_admin_unlocked_${user.uid}`);
      setAdminUnlocked(false);
      setAdminPasswordHash(null);
      setPreEnrolled(null);
      setAccountModalOpen(false);
      await signOut(auth);
      setActiveSection('lectures');
      setLoginViewOpen(false);
    } else {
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
          fullName: user.displayName || 'مشرف الأكاديمية',
          email: user.email || '',
          cohortId: selectedSupervisorCohort?.id || '',
          cohortName: selectedSupervisorCohort?.name || 'معاينة الدفعات',
          pinHash: '',
          status: 'active',
        }
      : null);

  const chatbotContext: ChatbotSessionContext | undefined =
    canViewPortal && effectiveStudentViewProfile
      ? {
          studentName: effectiveStudentViewProfile.fullName,
          roleLabel: isAdmin ? 'مشرف وطالب' : 'طالب',
          cohortName: effectiveStudentViewProfile.cohortName,
          availableSubjects: Array.from(new Set(lectures.map((l) => l.subject))),
          upcomingSummary: `عدد المحاضرات في الدفعة الحالية: ${lectures.length}، وعدد الاختبارات المجدولة: ${quizzes.length}.`,
        }
      : undefined;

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
            preEnrolled={preEnrolled}
            loginViewOpen={loginViewOpen}
            onSetLoginView={setLoginViewOpen}
            onPinUnlocked={() => setPinUnlocked(true)}
            onProfileSaved={async (profile) => {
              setStudentProfile(profile);
              if (user) {
                await loadWorkspaceData(user, isAdmin);
              }
            }}
            onAdminUnlocked={async (newHash) => {
              if (newHash) setAdminPasswordHash(newHash);
              setAdminUnlocked(true);
              setActiveSection('admin');
              if (user) {
                await loadWorkspaceData(user, isAdmin);
              }
            }}
            onSignOut={handleAuthAction}
          />
        ) : activeSection === 'admin' && isAdmin && adminUnlocked ? (
          <AdminConsole
            onDataChanged={() => {
              if (user) void loadWorkspaceData(user, isAdmin, supervisorCohortId);
            }}
          />
        ) : effectiveStudentViewProfile ? (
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
        ) : null}
      </div>

      {accountModalOpen && user && (
        <AccountSettingsModal
          user={user}
          studentProfile={studentProfile}
          isAdmin={isAdmin}
          adminUnlocked={adminUnlocked}
          onProfileUpdated={(updated) => setStudentProfile(updated)}
          onAdminPasswordUpdated={(newHash) => setAdminPasswordHash(newHash)}
          onClose={() => setAccountModalOpen(false)}
        />
      )}

      <AcademyChatbot context={chatbotContext} />

      <footer className="border-t border-[#E8DFC8] bg-[#FFFDF8] mt-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-8 py-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-600">
          <span>أكاديمية زلفى للعلم الشرعي — منصة الطلبة والمحاضرات المجدولة</span>
          <span>جميع الحقوق محفوظة للأكاديمية</span>
        </div>
      </footer>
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
