import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Award,
  BarChart3,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  FileSpreadsheet,
  Filter,
  Medal,
  Phone,
  Search,
  Trophy,
  UserX,
  Users,
  X,
} from 'lucide-react';
import { formatArabicDateShort } from '../lib/scheduleUtils';
import {
  SUBJECT_OPTIONS,
  type Cohort,
  type Lecture,
  type Quiz,
  type QuizSubmission,
} from '../types/academy';

export interface UnifiedStudentRow {
  key: string;
  uid?: string;
  studentDocId?: string;
  preEnrolledId?: string;
  fullName: string;
  email: string;
  phone?: string;
  cohortId: string;
  cohortName: string;
  status: 'active' | 'suspended' | 'pending';
  isActivated: boolean;
}

interface AdminResultsExplorerProps {
  cohorts: Cohort[];
  lectures: Lecture[];
  quizzes: Quiz[];
  submissions: QuizSubmission[];
  unifiedStudents: UnifiedStudentRow[];
}

type QuizGradeFilter = 'all' | 'top_85' | 'top_10' | 'submitted' | 'not_submitted';
type QuizGradeSort = 'score_desc' | 'score_asc' | 'name_asc';
type ResultsViewMode = 'subjects' | 'leaderboard';
type LeaderboardFilter = 'all' | 'top_10' | 'avg_90' | 'avg_85' | 'completed_all';
type LeaderboardSort = 'total_desc' | 'avg_desc' | 'score_asc';

function sanitizeFilePart(value: string): string {
  return value.replace(/[\\/:*?"<>|]/g, '_').trim() || 'export';
}

export function AdminResultsExplorer({
  cohorts,
  lectures,
  quizzes,
  submissions,
  unifiedStudents,
}: AdminResultsExplorerProps) {
  const [selectedCohortId, setSelectedCohortId] = useState<string>(cohorts[0]?.id || '');
  const [viewMode, setViewMode] = useState<ResultsViewMode>('subjects');
  const [selectedSubject, setSelectedSubject] = useState<string | null>(null);
  const [selectedQuizId, setSelectedQuizId] = useState<string | null>(null);
  const [gradeFilter, setGradeFilter] = useState<QuizGradeFilter>('all');
  const [gradeSort, setGradeSort] = useState<QuizGradeSort>('score_desc');
  const [studentSearch, setStudentSearch] = useState('');
  const [exportingKey, setExportingKey] = useState<string | null>(null);

  // Per-quiz non-submitters drawer state (strictly inside Level 3 — specific quiz only)
  const [showQuizNonSubmitters, setShowQuizNonSubmitters] = useState(false);
  const [nonSubmitterSearch, setNonSubmitterSearch] = useState('');
  const [phonesCopied, setPhonesCopied] = useState(false);

  // Overall Multi-Subject Leaderboard state
  const [leaderboardSubject, setLeaderboardSubject] = useState<string>('all');
  const [leaderboardFilter, setLeaderboardFilter] = useState<LeaderboardFilter>('all');
  const [leaderboardSort, setLeaderboardSort] = useState<LeaderboardSort>('total_desc');
  const [leaderboardSearch, setLeaderboardSearch] = useState('');

  useEffect(() => {
    if (cohorts.length === 0) return;
    if (!selectedCohortId || !cohorts.some((c) => c.id === selectedCohortId)) {
      setSelectedCohortId(cohorts[0].id);
      setSelectedSubject(null);
      setSelectedQuizId(null);
      setShowQuizNonSubmitters(false);
    }
  }, [cohorts, selectedCohortId]);

  useEffect(() => {
    setShowQuizNonSubmitters(false);
    setNonSubmitterSearch('');
    setPhonesCopied(false);
  }, [selectedQuizId]);

  const selectedCohort = useMemo(
    () => cohorts.find((c) => c.id === selectedCohortId) || null,
    [cohorts, selectedCohortId]
  );

  const lectureById = useMemo(() => {
    const map = new Map<string, Lecture>();
    lectures.forEach((l) => map.set(l.id, l));
    return map;
  }, [lectures]);

  const cohortStudents = useMemo(
    () =>
      unifiedStudents
        .filter((s) => s.cohortId === selectedCohortId)
        .sort((a, b) => a.fullName.localeCompare(b.fullName, 'ar')),
    [unifiedStudents, selectedCohortId]
  );

  const cohortLectures = useMemo(
    () => lectures.filter((l) => l.cohortId === selectedCohortId),
    [lectures, selectedCohortId]
  );

  const cohortQuizzes = useMemo(
    () => quizzes.filter((q) => q.cohortId === selectedCohortId),
    [quizzes, selectedCohortId]
  );

  const submissionsByQuizId = useMemo(() => {
    const map = new Map<string, QuizSubmission[]>();
    for (const sub of submissions) {
      if (sub.cohortId !== selectedCohortId) continue;
      const list = map.get(sub.quizId) || [];
      list.push(sub);
      map.set(sub.quizId, list);
    }
    return map;
  }, [submissions, selectedCohortId]);

  const subjectSummaries = useMemo(() => {
    const subjectsSet = new Set<string>();
    cohortLectures.forEach((l) => subjectsSet.add(l.subject));
    cohortQuizzes.forEach((q) => {
      const lec = lectureById.get(q.lectureId);
      subjectsSet.add(lec?.subject || 'أخرى');
    });

    const orderedSubjects: string[] = [
      ...SUBJECT_OPTIONS.filter((s) => subjectsSet.has(s)),
      ...Array.from(subjectsSet).filter(
        (s) => !(SUBJECT_OPTIONS as readonly string[]).includes(s)
      ),
    ];

    return orderedSubjects.map((subject) => {
      const subjectQuizzes = cohortQuizzes.filter((q) => {
        const lec = lectureById.get(q.lectureId);
        return (lec?.subject || 'أخرى') === subject;
      });
      const subjectSubmissions = subjectQuizzes.flatMap(
        (q) => submissionsByQuizId.get(q.id) || []
      );
      const expectedSubmissions = cohortStudents.length * subjectQuizzes.length;
      const participationRate =
        expectedSubmissions > 0
          ? Math.min(100, Math.round((subjectSubmissions.length / expectedSubmissions) * 100))
          : 0;
      const avgScore =
        subjectSubmissions.length > 0
          ? Math.round(
              subjectSubmissions.reduce((acc, s) => acc + s.score, 0) /
                subjectSubmissions.length
            )
          : 0;
      const passedCount = subjectSubmissions.filter((s) => {
        const q = subjectQuizzes.find((item) => item.id === s.quizId);
        return s.score >= (q?.passingScore ?? 60);
      }).length;
      const passRate =
        subjectSubmissions.length > 0
          ? Math.round((passedCount / subjectSubmissions.length) * 100)
          : 0;
      const highestSub =
        subjectSubmissions.length > 0
          ? [...subjectSubmissions].sort((a, b) => b.score - a.score)[0]
          : null;

      return {
        subject,
        quizzes: subjectQuizzes,
        submissionsCount: subjectSubmissions.length,
        expectedSubmissions,
        participationRate,
        avgScore,
        passedCount,
        passRate,
        highestScore: highestSub?.score ?? 0,
        highestStudentName: highestSub?.studentName || '',
      };
    });
  }, [cohortLectures, cohortQuizzes, cohortStudents.length, lectureById, submissionsByQuizId]);

  const selectedSubjectSummary = useMemo(
    () => subjectSummaries.find((s) => s.subject === selectedSubject) || null,
    [subjectSummaries, selectedSubject]
  );

  const selectedQuiz = useMemo(
    () => cohortQuizzes.find((q) => q.id === selectedQuizId) || null,
    [cohortQuizzes, selectedQuizId]
  );

  // Build full student + submission rows for a given quiz
  const buildQuizRows = (quiz: Quiz) => {
    const quizSubs = submissionsByQuizId.get(quiz.id) || [];
    const subByUid = new Map<string, QuizSubmission>();
    const subByEmail = new Map<string, QuizSubmission>();
    quizSubs.forEach((s) => {
      if (s.studentId) subByUid.set(s.studentId, s);
      if (s.studentEmail) subByEmail.set(s.studentEmail.trim().toLowerCase(), s);
    });

    const matchedSubIds = new Set<string>();
    const rows: Array<{
      key: string;
      fullName: string;
      email: string;
      phone: string;
      cohortName: string;
      studentStatus: UnifiedStudentRow['status'];
      submission: QuizSubmission | null;
    }> = [];

    for (const st of cohortStudents) {
      const sub =
        (st.uid ? subByUid.get(st.uid) : undefined) ||
        subByEmail.get(st.email.trim().toLowerCase()) ||
        null;
      if (sub) matchedSubIds.add(sub.id);
      rows.push({
        key: st.key,
        fullName: st.fullName,
        email: st.email,
        phone: st.phone || '',
        cohortName: st.cohortName,
        studentStatus: st.status,
        submission: sub,
      });
    }

    for (const sub of quizSubs) {
      if (matchedSubIds.has(sub.id)) continue;
      rows.push({
        key: `sub_${sub.id}`,
        fullName: sub.studentName,
        email: sub.studentEmail,
        phone: '',
        cohortName: selectedCohort?.name || sub.cohortId,
        studentStatus: 'active',
        submission: sub,
      });
    }

    return rows;
  };

  const selectedQuizData = useMemo(() => {
    if (!selectedQuiz) return null;
    const allRows = buildQuizRows(selectedQuiz);
    const submittedRows = allRows.filter((r) => r.submission !== null);
    const notSubmittedRows = allRows.filter((r) => r.submission === null);

    const scores = submittedRows.map((r) => r.submission!.score);
    const avgScore =
      scores.length > 0 ? Math.round(scores.reduce((sum, s) => sum + s, 0) / scores.length) : 0;
    const highestRow =
      submittedRows.length > 0
        ? [...submittedRows].sort((a, b) => b.submission!.score - a.submission!.score)[0]
        : null;
    const highestScore = highestRow?.submission?.score ?? 0;
    const passedCount = submittedRows.filter(
      (r) => r.submission!.score >= selectedQuiz.passingScore
    ).length;
    const passRate =
      submittedRows.length > 0 ? Math.round((passedCount / submittedRows.length) * 100) : 0;
    const participationRate =
      allRows.length > 0 ? Math.round((submittedRows.length / allRows.length) * 100) : 0;

    const tiers = {
      excellent: submittedRows.filter((r) => r.submission!.score >= 90).length,
      veryGood: submittedRows.filter(
        (r) => r.submission!.score >= 75 && r.submission!.score < 90
      ).length,
      pass: submittedRows.filter(
        (r) => r.submission!.score >= 60 && r.submission!.score < 75
      ).length,
      below60: submittedRows.filter((r) => r.submission!.score < 60).length,
      notSubmitted: notSubmittedRows.length,
    };

    const top85Count = submittedRows.filter((r) => r.submission!.score >= 85).length;

    const queryText = studentSearch.trim().toLowerCase();
    let filtered = allRows.filter((row) => {
      if (queryText) {
        const hit =
          row.fullName.toLowerCase().includes(queryText) ||
          row.email.toLowerCase().includes(queryText) ||
          row.phone.toLowerCase().includes(queryText);
        if (!hit) return false;
      }
      if (gradeFilter === 'submitted') return row.submission !== null;
      if (gradeFilter === 'not_submitted') return row.submission === null;
      if (gradeFilter === 'top_85') return row.submission !== null && row.submission.score >= 85;
      if (gradeFilter === 'top_10') return row.submission !== null;
      return true;
    });

    if (gradeFilter === 'top_10') {
      filtered = [...filtered]
        .sort((a, b) => {
          const scoreDiff = (b.submission?.score ?? -1) - (a.submission?.score ?? -1);
          if (scoreDiff !== 0) return scoreDiff;
          return (b.submission?.correctCount ?? -1) - (a.submission?.correctCount ?? -1);
        })
        .slice(0, 10);
    } else {
      filtered = [...filtered].sort((a, b) => {
        if (gradeSort === 'name_asc') {
          return a.fullName.localeCompare(b.fullName, 'ar');
        }
        if (gradeSort === 'score_asc') {
          const sa = a.submission ? a.submission.score : 999;
          const sb = b.submission ? b.submission.score : 999;
          if (sa !== sb) return sa - sb;
          return a.fullName.localeCompare(b.fullName, 'ar');
        }
        const sa = a.submission ? a.submission.score : -1;
        const sb = b.submission ? b.submission.score : -1;
        if (sb !== sa) return sb - sa;
        const ca = a.submission ? a.submission.correctCount : -1;
        const cb = b.submission ? b.submission.correctCount : -1;
        if (cb !== ca) return cb - ca;
        return a.fullName.localeCompare(b.fullName, 'ar');
      });
    }

    const missingQuery = nonSubmitterSearch.trim().toLowerCase();
    const filteredNotSubmitted = missingQuery
      ? notSubmittedRows.filter(
          (r) =>
            r.fullName.toLowerCase().includes(missingQuery) ||
            r.email.toLowerCase().includes(missingQuery) ||
            r.phone.toLowerCase().includes(missingQuery)
        )
      : notSubmittedRows;

    return {
      allRows,
      filtered,
      notSubmittedRows,
      filteredNotSubmitted,
      submittedCount: submittedRows.length,
      notSubmittedCount: notSubmittedRows.length,
      top85Count,
      avgScore,
      highestScore,
      highestStudentName: highestRow?.fullName || '',
      passedCount,
      passRate,
      participationRate,
      tiers,
    };
  }, [
    selectedQuiz,
    cohortStudents,
    submissionsByQuizId,
    selectedCohort,
    studentSearch,
    gradeFilter,
    gradeSort,
    nonSubmitterSearch,
  ]);

  // Overall Multi-Subject Leaderboard Data
  const leaderboardData = useMemo(() => {
    const subjectsWithQuizzes = subjectSummaries
      .filter((s) => s.quizzes.length > 0)
      .map((s) => s.subject);

    const activeQuizzes =
      leaderboardSubject === 'all'
        ? cohortQuizzes
        : cohortQuizzes.filter((q) => {
            const subj = lectureById.get(q.lectureId)?.subject || 'أخرى';
            return subj === leaderboardSubject;
          });

    const maxPossiblePoints = activeQuizzes.length * 100;

    type StudentAccum = {
      key: string;
      uid?: string;
      fullName: string;
      email: string;
      phone: string;
      cohortName: string;
      byQuizId: Map<string, QuizSubmission>;
    };

    const studentMap = new Map<string, StudentAccum>();
    const uidToKey = new Map<string, string>();
    const emailToKey = new Map<string, string>();

    for (const st of cohortStudents) {
      const normEmail = st.email.trim().toLowerCase();
      const acc: StudentAccum = {
        key: st.key,
        uid: st.uid,
        fullName: st.fullName,
        email: st.email,
        phone: st.phone || '',
        cohortName: st.cohortName,
        byQuizId: new Map(),
      };
      studentMap.set(st.key, acc);
      if (st.uid) uidToKey.set(st.uid, st.key);
      if (normEmail) emailToKey.set(normEmail, st.key);
    }

    for (const quiz of activeQuizzes) {
      const qSubs = submissionsByQuizId.get(quiz.id) || [];
      for (const sub of qSubs) {
        const normEmail = (sub.studentEmail || '').trim().toLowerCase();
        let targetKey =
          (sub.studentId ? uidToKey.get(sub.studentId) : undefined) ||
          (normEmail ? emailToKey.get(normEmail) : undefined);

        if (!targetKey) {
          targetKey = `sub_${sub.studentId || normEmail || sub.id}`;
          studentMap.set(targetKey, {
            key: targetKey,
            uid: sub.studentId,
            fullName: sub.studentName,
            email: sub.studentEmail,
            phone: '',
            cohortName: selectedCohort?.name || sub.cohortId,
            byQuizId: new Map(),
          });
          if (sub.studentId) uidToKey.set(sub.studentId, targetKey);
          if (normEmail) emailToKey.set(normEmail, targetKey);
        }

        const entry = studentMap.get(targetKey);
        if (entry) {
          entry.byQuizId.set(quiz.id, sub);
        }
      }
    }

    const allRanked = Array.from(studentMap.values()).map((acc) => {
      let totalScorePoints = 0;
      let submittedCount = 0;
      let totalCorrect = 0;
      let totalQuestions = 0;

      for (const quiz of activeQuizzes) {
        const sub = acc.byQuizId.get(quiz.id);
        if (sub) {
          totalScorePoints += sub.score;
          submittedCount += 1;
          totalCorrect += sub.correctCount;
          totalQuestions += sub.totalQuestions;
        }
      }

      const overallAvg = submittedCount > 0 ? Math.round(totalScorePoints / submittedCount) : 0;

      const subjectAvgs: Record<string, { avg: number | null; done: number; total: number }> = {};
      for (const subj of subjectsWithQuizzes) {
        const sQuizzes = cohortQuizzes.filter(
          (q) => (lectureById.get(q.lectureId)?.subject || 'أخرى') === subj
        );
        let sSum = 0;
        let sDone = 0;
        for (const q of sQuizzes) {
          const sub = acc.byQuizId.get(q.id);
          if (sub) {
            sSum += sub.score;
            sDone += 1;
          }
        }
        subjectAvgs[subj] = {
          avg: sDone > 0 ? Math.round(sSum / sDone) : null,
          done: sDone,
          total: sQuizzes.length,
        };
      }

      return {
        key: acc.key,
        fullName: acc.fullName,
        email: acc.email,
        phone: acc.phone,
        cohortName: acc.cohortName,
        submittedCount,
        totalQuizzesCount: activeQuizzes.length,
        totalScorePoints,
        maxPossiblePoints,
        overallAvg,
        totalCorrect,
        totalQuestions,
        subjectAvgs,
      };
    });

    const compareRows = (
      a: (typeof allRanked)[number],
      b: (typeof allRanked)[number],
      mode: LeaderboardSort
    ) => {
      if (mode === 'avg_desc') {
        if (b.submittedCount === 0 && a.submittedCount > 0) return -1;
        if (a.submittedCount === 0 && b.submittedCount > 0) return 1;
        if (b.overallAvg !== a.overallAvg) return b.overallAvg - a.overallAvg;
        if (b.submittedCount !== a.submittedCount) return b.submittedCount - a.submittedCount;
        if (b.totalScorePoints !== a.totalScorePoints) return b.totalScorePoints - a.totalScorePoints;
        return a.fullName.localeCompare(b.fullName, 'ar');
      }
      if (mode === 'score_asc') {
        if (a.submittedCount === 0 && b.submittedCount > 0) return 1;
        if (b.submittedCount === 0 && a.submittedCount > 0) return -1;
        if (a.totalScorePoints !== b.totalScorePoints) return a.totalScorePoints - b.totalScorePoints;
        if (a.overallAvg !== b.overallAvg) return a.overallAvg - b.overallAvg;
        return a.fullName.localeCompare(b.fullName, 'ar');
      }
      // total_desc (default: highest cumulative score across all subjects, then avg, then submitted count)
      if (b.totalScorePoints !== a.totalScorePoints) return b.totalScorePoints - a.totalScorePoints;
      if (b.overallAvg !== a.overallAvg) return b.overallAvg - a.overallAvg;
      if (b.submittedCount !== a.submittedCount) return b.submittedCount - a.submittedCount;
      return a.fullName.localeCompare(b.fullName, 'ar');
    };

    const sortedAll = [...allRanked].sort((a, b) => compareRows(a, b, leaderboardSort));
    const submittedCountAny = allRanked.filter((r) => r.submittedCount > 0).length;
    const count90 = allRanked.filter((r) => r.submittedCount > 0 && r.overallAvg >= 90).length;
    const count85 = allRanked.filter((r) => r.submittedCount > 0 && r.overallAvg >= 85).length;
    const completedAllCount =
      activeQuizzes.length > 0
        ? allRanked.filter((r) => r.submittedCount === activeQuizzes.length).length
        : 0;

    const q = leaderboardSearch.trim().toLowerCase();
    let filtered = sortedAll.filter((r) => {
      if (q) {
        const hit =
          r.fullName.toLowerCase().includes(q) ||
          r.email.toLowerCase().includes(q) ||
          r.phone.toLowerCase().includes(q);
        if (!hit) return false;
      }
      if (leaderboardFilter === 'avg_90') return r.submittedCount > 0 && r.overallAvg >= 90;
      if (leaderboardFilter === 'avg_85') return r.submittedCount > 0 && r.overallAvg >= 85;
      if (leaderboardFilter === 'completed_all') {
        return activeQuizzes.length > 0 && r.submittedCount === activeQuizzes.length;
      }
      if (leaderboardFilter === 'top_10') return r.submittedCount > 0;
      return true;
    });

    if (leaderboardFilter === 'top_10') {
      filtered = filtered.slice(0, 10);
    }

    return {
      subjectsWithQuizzes,
      activeQuizzesCount: activeQuizzes.length,
      maxPossiblePoints,
      allCount: allRanked.length,
      submittedCountAny,
      count90,
      count85,
      completedAllCount,
      rows: filtered,
    };
  }, [
    subjectSummaries,
    cohortQuizzes,
    cohortStudents,
    submissionsByQuizId,
    lectureById,
    selectedCohort,
    leaderboardSubject,
    leaderboardFilter,
    leaderboardSort,
    leaderboardSearch,
  ]);

  const exportSubjectGradesExcel = async (subject: string) => {
    const cohortName = selectedCohort?.name || selectedCohortId;
    const summary = subjectSummaries.find((s) => s.subject === subject);
    if (!summary) return;

    setExportingKey(`subj_${subject}`);
    try {
      const XLSX = await import('xlsx');
      const subjectQuizzes = summary.quizzes;

      const studentMap = new Map<
        string,
        { uid?: string; fullName: string; email: string; phone: string; cohortName: string }
      >();
      cohortStudents.forEach((st) => {
        studentMap.set(st.email.trim().toLowerCase(), {
          uid: st.uid,
          fullName: st.fullName,
          email: st.email,
          phone: st.phone || '',
          cohortName: st.cohortName,
        });
      });

      const subLookupByQuiz = new Map<string, Map<string, QuizSubmission>>();
      subjectQuizzes.forEach((q) => {
        const qSubs = submissionsByQuizId.get(q.id) || [];
        const byIdentity = new Map<string, QuizSubmission>();
        qSubs.forEach((sub) => {
          const normEmail = (sub.studentEmail || '').trim().toLowerCase();
          if (sub.studentId) byIdentity.set(`uid:${sub.studentId}`, sub);
          if (normEmail) byIdentity.set(`email:${normEmail}`, sub);
          if (normEmail && !studentMap.has(normEmail)) {
            studentMap.set(normEmail, {
              uid: sub.studentId,
              fullName: sub.studentName,
              email: sub.studentEmail,
              phone: '',
              cohortName,
            });
          }
        });
        subLookupByQuiz.set(q.id, byIdentity);
      });

      const allParticipants = Array.from(studentMap.values()).sort((a, b) =>
        a.fullName.localeCompare(b.fullName, 'ar')
      );

      const quizColLabels = subjectQuizzes.map((q, idx) => `${idx + 1}. ${q.title} (%)`);

      const excelRows = allParticipants.map((st, idx) => {
        const row: Record<string, string | number> = {
          م: idx + 1,
          'اسم الطالب': st.fullName,
          'رقم الهاتف': st.phone || '—',
          'البريد الإلكتروني': st.email,
          الدفعة: st.cohortName,
        };

        let completed = 0;
        let totalScore = 0;

        subjectQuizzes.forEach((q, qIdx) => {
          const lookup = subLookupByQuiz.get(q.id);
          const sub =
            (st.uid ? lookup?.get(`uid:${st.uid}`) : undefined) ||
            lookup?.get(`email:${st.email.trim().toLowerCase()}`);
          const colName = quizColLabels[qIdx];
          if (sub) {
            row[colName] = sub.score;
            completed += 1;
            totalScore += sub.score;
          } else {
            row[colName] = 'لم يختبر';
          }
        });

        row['الاختبارات المنجزة'] = `${completed} / ${subjectQuizzes.length}`;
        row['المتوسط (%)'] = completed > 0 ? Math.round(totalScore / completed) : '—';
        return row;
      });

      const worksheet = XLSX.utils.json_to_sheet(excelRows);
      worksheet['!views'] = [{ rightToLeft: true }];
      worksheet['!cols'] = [
        { wch: 5 },
        { wch: 28 },
        { wch: 18 },
        { wch: 30 },
        { wch: 26 },
        ...subjectQuizzes.map(() => ({ wch: 24 })),
        { wch: 18 },
        { wch: 14 },
      ];

      const workbook = XLSX.utils.book_new();
      workbook.Workbook = { Views: [{ RTL: true }] };
      XLSX.utils.book_append_sheet(
        workbook,
        worksheet,
        sanitizeFilePart(subject).slice(0, 28)
      );
      XLSX.writeFile(
        workbook,
        `درجات_${sanitizeFilePart(subject)}_${sanitizeFilePart(cohortName)}.xlsx`
      );
    } finally {
      setExportingKey(null);
    }
  };

  const exportSingleQuizExcel = async (quiz: Quiz) => {
    const cohortName = selectedCohort?.name || selectedCohortId;
    setExportingKey(`quiz_${quiz.id}`);
    try {
      const XLSX = await import('xlsx');
      const rows = buildQuizRows(quiz).sort((a, b) => {
        const sa = a.submission ? a.submission.score : -1;
        const sb = b.submission ? b.submission.score : -1;
        if (sb !== sa) return sb - sa;
        return a.fullName.localeCompare(b.fullName, 'ar');
      });

      const excelRows = rows.map((r, idx) => {
        const sub = r.submission;
        const evalLabel = !sub
          ? 'لم يختبر'
          : sub.score >= 90
          ? 'ممتاز'
          : sub.score >= quiz.passingScore
          ? 'ناجح'
          : 'يحتاج مراجعة';

        return {
          م: idx + 1,
          'اسم الطالب': r.fullName,
          'رقم الهاتف': r.phone || '—',
          'البريد الإلكتروني': r.email,
          الدفعة: r.cohortName,
          الحالة: sub ? 'تم التسليم' : 'لم يختبر بعد',
          'الإجابات الصحيحة': sub ? `${sub.correctCount} / ${sub.totalQuestions}` : '—',
          'الدرجة (%)': sub ? sub.score : '—',
          التقييم: evalLabel,
        };
      });

      const worksheet = XLSX.utils.json_to_sheet(excelRows);
      worksheet['!views'] = [{ rightToLeft: true }];
      worksheet['!cols'] = [
        { wch: 5 },
        { wch: 28 },
        { wch: 18 },
        { wch: 30 },
        { wch: 24 },
        { wch: 16 },
        { wch: 18 },
        { wch: 14 },
        { wch: 16 },
      ];

      const workbook = XLSX.utils.book_new();
      workbook.Workbook = { Views: [{ RTL: true }] };
      XLSX.utils.book_append_sheet(
        workbook,
        worksheet,
        sanitizeFilePart(quiz.title).slice(0, 28)
      );
      XLSX.writeFile(
        workbook,
        `نتائج_${sanitizeFilePart(quiz.title)}_${sanitizeFilePart(cohortName)}.xlsx`
      );
    } finally {
      setExportingKey(null);
    }
  };

  const exportNotSubmittedQuizExcel = async (quiz: Quiz) => {
    const cohortName = selectedCohort?.name || selectedCohortId;
    const quizSubject = lectureById.get(quiz.lectureId)?.subject || '—';
    setExportingKey(`missing_${quiz.id}`);
    try {
      const XLSX = await import('xlsx');
      const missingRows = buildQuizRows(quiz)
        .filter((r) => r.submission === null)
        .sort((a, b) => a.fullName.localeCompare(b.fullName, 'ar'));

      const excelRows = missingRows.map((r, idx) => ({
        م: idx + 1,
        'اسم الطالب': r.fullName,
        'رقم الهاتف': r.phone || '—',
        'البريد الإلكتروني': r.email,
        الدفعة: r.cohortName,
        'حالة الحساب':
          r.studentStatus === 'active'
            ? 'نشط'
            : r.studentStatus === 'suspended'
            ? 'موقوف'
            : 'مسجّل (بانتظار أول دخول)',
        'عنوان الاختبار': quiz.title,
        المحاضرة: quiz.lectureTitle,
        المادة: quizSubject,
        'حالة التسليم': 'لم يسلم الاختبار',
        'موعد إغلاق الاختبار': formatArabicDateShort(quiz.closeAt),
      }));

      const worksheet = XLSX.utils.json_to_sheet(
        excelRows.length > 0
          ? excelRows
          : [{ 'تنبيه': 'جميع طلبة الدفعة قاموا بتسليم هذا الاختبار.' }]
      );
      worksheet['!views'] = [{ rightToLeft: true }];
      worksheet['!cols'] = [
        { wch: 5 },
        { wch: 28 },
        { wch: 18 },
        { wch: 30 },
        { wch: 24 },
        { wch: 24 },
        { wch: 32 },
        { wch: 28 },
        { wch: 18 },
        { wch: 18 },
        { wch: 22 },
      ];

      const workbook = XLSX.utils.book_new();
      workbook.Workbook = { Views: [{ RTL: true }] };
      XLSX.utils.book_append_sheet(workbook, worksheet, 'لم يسلموا الاختبار');
      XLSX.writeFile(
        workbook,
        `غير_المسلمين_${sanitizeFilePart(quiz.title)}_${sanitizeFilePart(cohortName)}.xlsx`
      );
    } finally {
      setExportingKey(null);
    }
  };

  const exportLeaderboardExcel = async () => {
    const cohortName = selectedCohort?.name || selectedCohortId;
    const scopeLabel = leaderboardSubject === 'all' ? 'كل_المواد' : leaderboardSubject;
    setExportingKey('leaderboard');
    try {
      const XLSX = await import('xlsx');
      const excelRows = leaderboardData.rows.map((r, idx) => {
        const row: Record<string, string | number> = {
          الترتيب: idx + 1,
          'اسم الطالب': r.fullName,
          'رقم الهاتف': r.phone || '—',
          'البريد الإلكتروني': r.email,
          الدفعة: r.cohortName,
          'الاختبارات المسلّمة': `${r.submittedCount} / ${r.totalQuizzesCount}`,
          'المجموع الكلي': `${r.totalScorePoints} / ${r.maxPossiblePoints}`,
          'المتوسط العام (%)': r.submittedCount > 0 ? r.overallAvg : '—',
        };
        if (leaderboardSubject === 'all') {
          for (const subj of leaderboardData.subjectsWithQuizzes) {
            const info = r.subjectAvgs[subj];
            row[`متوسط ${subj} (%)`] = info && info.avg !== null ? info.avg : '—';
          }
        }
        return row;
      });

      const worksheet = XLSX.utils.json_to_sheet(
        excelRows.length > 0 ? excelRows : [{ تنبيه: 'لا توجد بيانات مطابقة حالياً.' }]
      );
      worksheet['!views'] = [{ rightToLeft: true }];
      worksheet['!cols'] = [
        { wch: 8 },
        { wch: 28 },
        { wch: 18 },
        { wch: 30 },
        { wch: 22 },
        { wch: 18 },
        { wch: 16 },
        { wch: 16 },
        ...(leaderboardSubject === 'all'
          ? leaderboardData.subjectsWithQuizzes.map(() => ({ wch: 18 }))
          : []),
      ];

      const workbook = XLSX.utils.book_new();
      workbook.Workbook = { Views: [{ RTL: true }] };
      XLSX.utils.book_append_sheet(workbook, worksheet, 'الترتيب العام');
      XLSX.writeFile(
        workbook,
        `الترتيب_العام_${sanitizeFilePart(scopeLabel)}_${sanitizeFilePart(cohortName)}.xlsx`
      );
    } finally {
      setExportingKey(null);
    }
  };

  const handleCopyMissingPhones = async () => {
    if (!selectedQuizData) return;
    const phones = selectedQuizData.filteredNotSubmitted
      .map((r) => r.phone.trim())
      .filter(Boolean);
    if (phones.length === 0) return;
    try {
      await navigator.clipboard.writeText(phones.join('\n'));
      setPhonesCopied(true);
      window.setTimeout(() => setPhonesCopied(false), 2500);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <section className="bg-white border border-[#E8DFC8] rounded-xl p-6 space-y-6">
      {/* Explorer Header + View Switch + Cohort Selector */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[#EFE8D5] pb-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#9E6B0D]">
            <BarChart3 className="w-4 h-4 text-[#C89020]" />
            <span>نتائج الاختبارات ولوحة متابعة الدرجات</span>
          </div>
          <h2 className="text-xl font-bold text-[#082E23]">
            {selectedQuiz
              ? selectedQuiz.title
              : selectedSubject
              ? `اختبارات مادة ${selectedSubject}`
              : viewMode === 'leaderboard'
              ? 'الترتيب العام للطلبة في كل المواد'
              : 'النتائج مقسّمة حسب الدفعة والمادة'}
          </h2>
          <p className="text-xs text-slate-600">
            {selectedQuiz
              ? 'متابعة درجات الاختبار، استخراج غير المسلّمين بأرقامهم وتفاصيلهم، وتصدير النتائج.'
              : selectedSubject
              ? 'اضغط على أي اختبار لعرض درجاته وتفاصيله واستخراج غير المسلّمين، أو صدّر شيت المادة كاملة.'
              : viewMode === 'leaderboard'
              ? 'ترتيب جميع طلبة الدفعة من الأعلى درجة في كل المواد مع متوسط كل مادة وإمكانية التصدير لإكسل.'
              : 'اختر الدفعة لعرض المواد والاختبارات أو اعرض الترتيب العام للطلبة في كل المواد.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {!selectedSubject && !selectedQuiz && cohorts.length > 0 && (
            <div className="inline-flex items-center p-1 bg-[#F5EFE0] border border-[#E8DFC8] rounded-lg">
              <button
                type="button"
                onClick={() => setViewMode('subjects')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer transition-colors ${
                  viewMode === 'subjects'
                    ? 'bg-white text-[#0F5A45] shadow-sm'
                    : 'text-slate-600 hover:text-[#082E23]'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>حسب المواد</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('leaderboard')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer transition-colors ${
                  viewMode === 'leaderboard'
                    ? 'bg-white text-[#0F5A45] shadow-sm'
                    : 'text-slate-600 hover:text-[#082E23]'
                }`}
              >
                <Trophy className="w-3.5 h-3.5 text-[#C89020]" />
                <span>أعلى الدرجات (كل المواد)</span>
              </button>
            </div>
          )}

          {cohorts.length > 0 && (
            <div className="flex items-center gap-2">
              <label htmlFor="results-cohort-select" className="text-xs font-medium text-slate-600">
                الدفعة:
              </label>
              <select
                id="results-cohort-select"
                value={selectedCohortId}
                onChange={(e) => {
                  setSelectedCohortId(e.target.value);
                  setSelectedSubject(null);
                  setSelectedQuizId(null);
                  setShowQuizNonSubmitters(false);
                  setStudentSearch('');
                  setGradeFilter('all');
                  setLeaderboardSubject('all');
                }}
                className="px-3.5 py-2 border border-[#DDD2B5] rounded-lg bg-[#FFFDF8] text-xs font-medium text-[#082E23]"
              >
                {cohorts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>

      {cohorts.length === 0 ? (
        <div className="py-10 text-center text-sm text-slate-500">
          أنشئ دفعة أولاً لعرض نتائج الاختبارات.
        </div>
      ) : selectedQuiz && selectedQuizData ? (
        /* LEVEL 3: SPECIFIC QUIZ DETAIL + NON-SUBMITTERS PANEL (ONLY HERE) + GRADES TABLE */
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                setSelectedQuizId(null);
                setStudentSearch('');
                setGradeFilter('all');
                setGradeSort('score_desc');
                setShowQuizNonSubmitters(false);
              }}
              className="inline-flex items-center gap-2 text-xs sm:text-sm font-semibold text-[#0F5A45] hover:text-[#082E23] cursor-pointer"
            >
              <ArrowRight className="w-4 h-4" />
              <span>العودة إلى اختبارات مادة {selectedSubject}</span>
            </button>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowQuizNonSubmitters((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                  showQuizNonSubmitters
                    ? 'bg-[#9E6B0D] border-[#9E6B0D] text-white'
                    : 'bg-[#FFFDF8] border-[#C89020]/70 text-[#9E6B0D] hover:bg-[#F5EFE0]'
                }`}
              >
                <UserX className="w-4 h-4" />
                <span>غير المسلّمين ({selectedQuizData.notSubmittedCount})</span>
              </button>

              <button
                type="button"
                disabled={exportingKey !== null}
                onClick={() => void exportNotSubmittedQuizExcel(selectedQuiz)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 border border-[#DDD2B5] bg-white text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] disabled:opacity-60 cursor-pointer"
              >
                <FileSpreadsheet className="w-4 h-4 text-[#C89020]" />
                <span>
                  {exportingKey === `missing_${selectedQuiz.id}`
                    ? 'جارٍ التصدير...'
                    : 'تصدير غير المسلّمين إكسل'}
                </span>
              </button>

              <button
                type="button"
                disabled={exportingKey !== null}
                onClick={() => void exportSingleQuizExcel(selectedQuiz)}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>
                  {exportingKey === `quiz_${selectedQuiz.id}`
                    ? 'جارٍ التصدير...'
                    : 'استخراج إكسل لهذا الاختبار'}
                </span>
              </button>
            </div>
          </div>

          {/* Non-Submitters Details & Phone Numbers Panel (inside this specific exam only) */}
          {showQuizNonSubmitters && (
            <div className="bg-[#FBF9F4] border border-[#C89020]/50 rounded-xl p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#E8DFC8] pb-3.5">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2 text-sm font-bold text-[#082E23]">
                    <UserX className="w-4 h-4 text-[#C89020]" />
                    <span>
                      الطلبة الذين لم يسلموا هذا الاختبار ({selectedQuizData.filteredNotSubmitted.length})
                    </span>
                  </div>
                  <p className="text-xs text-slate-600">
                    قائمة الطلبة غير المسلّمين بأرقام هواتفهم وتفاصيلهم مع إمكانية النسخ أو التصدير لإكسل.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={selectedQuizData.filteredNotSubmitted.every((r) => !r.phone.trim())}
                    onClick={() => void handleCopyMissingPhones()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#DDD2B5] bg-white text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] disabled:opacity-50 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5 text-[#0F5A45]" />
                    <span>{phonesCopied ? 'تم نسخ الأرقام ✓' : 'نسخ الأرقام'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowQuizNonSubmitters(false)}
                    className="p-1.5 text-slate-500 hover:text-[#082E23] cursor-pointer"
                    aria-label="إغلاق قائمة غير المسلّمين"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="relative max-w-sm">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
                <input
                  type="text"
                  value={nonSubmitterSearch}
                  onChange={(e) => setNonSubmitterSearch(e.target.value)}
                  placeholder="بحث داخل غير المسلّمين بالاسم أو الهاتف أو البريد..."
                  className="w-full pr-8 pl-7 py-2 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
                />
              </div>

              <div className="bg-white border border-[#E8DFC8] rounded-lg overflow-x-auto">
                {selectedQuizData.filteredNotSubmitted.length === 0 ? (
                  <p className="p-6 text-center text-xs text-[#0F5A45] font-medium">
                    {nonSubmitterSearch
                      ? 'لا توجد نتائج مطابقة للبحث ضمن غير المسلّمين.'
                      : 'جميع طلبة الدفعة المسجلين قد سلموا هذا الاختبار بالفعل.'}
                  </p>
                ) : (
                  <table className="w-full text-right text-xs">
                    <thead className="bg-[#FBF9F4] border-b border-[#E8DFC8] text-slate-600">
                      <tr>
                        <th className="py-2.5 px-3 font-semibold">#</th>
                        <th className="py-2.5 px-3 font-semibold">اسم الطالب</th>
                        <th className="py-2.5 px-3 font-semibold">رقم الهاتف</th>
                        <th className="py-2.5 px-3 font-semibold">البريد الإلكتروني</th>
                        <th className="py-2.5 px-3 font-semibold">حالة الحساب</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EFE8D5]">
                      {selectedQuizData.filteredNotSubmitted.slice(0, 100).map((row, idx) => (
                        <tr key={row.key} className="hover:bg-[#FBF9F4]/60">
                          <td className="py-2.5 px-3 text-slate-500 tabular-nums">{idx + 1}</td>
                          <td className="py-2.5 px-3 font-medium text-[#082E23]">{row.fullName}</td>
                          <td className="py-2.5 px-3 font-mono text-[#0F5A45] tabular-nums" dir="ltr">
                            {row.phone ? (
                              <span className="inline-flex items-center gap-1">
                                <Phone className="w-3 h-3 text-[#C89020]" />
                                <span>{row.phone}</span>
                              </span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-slate-600" dir="ltr">
                            {row.email}
                          </td>
                          <td className="py-2.5 px-3">
                            {row.studentStatus === 'active' ? (
                              <span className="text-[#0F5A45] font-medium">نشط</span>
                            ) : row.studentStatus === 'suspended' ? (
                              <span className="text-red-700 font-medium">موقوف</span>
                            ) : (
                              <span className="text-[#9E6B0D] font-medium">بانتظار أول دخول</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {selectedQuizData.filteredNotSubmitted.length > 100 && (
                  <p className="px-4 py-2 text-[11px] text-slate-500 border-t border-[#EFE8D5]">
                    يتم عرض أول ١٠٠ طالب هنا — اضغط «تصدير غير المسلّمين إكسل» لتحميل القائمة الكاملة ({selectedQuizData.filteredNotSubmitted.length} طالب).
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Quick Grades Dashboard */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5">
            <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl p-4 space-y-1">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>إجمالي المسجلين</span>
                <Users className="w-4 h-4 text-[#0F5A45]" />
              </div>
              <p className="text-2xl font-bold text-[#082E23] tabular-nums">
                {selectedQuizData.allRows.length}
              </p>
              <p className="text-[11px] text-slate-500 tabular-nums">
                اختبر {selectedQuizData.submittedCount} · لم يختبر{' '}
                {selectedQuizData.notSubmittedCount}
              </p>
            </div>

            <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl p-4 space-y-1">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>نسبة المشاركة</span>
                <ClipboardCheck className="w-4 h-4 text-[#0F5A45]" />
              </div>
              <p className="text-2xl font-bold text-[#0F5A45] tabular-nums">
                {selectedQuizData.participationRate}%
              </p>
              <p className="text-[11px] text-slate-500">من طلبة الدفعة</p>
            </div>

            <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl p-4 space-y-1">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>متوسط الدرجات</span>
                <BarChart3 className="w-4 h-4 text-[#C89020]" />
              </div>
              <p className="text-2xl font-bold text-[#082E23] tabular-nums">
                {selectedQuizData.submittedCount > 0 ? `${selectedQuizData.avgScore}%` : '—'}
              </p>
              <p className="text-[11px] text-slate-500">درجة النجاح: {selectedQuiz.passingScore}%</p>
            </div>

            <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl p-4 space-y-1">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>أعلى درجة</span>
                <Trophy className="w-4 h-4 text-[#C89020]" />
              </div>
              <p className="text-2xl font-bold text-[#9E6B0D] tabular-nums">
                {selectedQuizData.submittedCount > 0 ? `${selectedQuizData.highestScore}%` : '—'}
              </p>
              <p className="text-[11px] text-slate-600 truncate">
                {selectedQuizData.highestStudentName || 'لا توجد تسليمات بعد'}
              </p>
            </div>

            <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl p-4 space-y-1">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>نسبة النجاح</span>
                <Award className="w-4 h-4 text-[#0F5A45]" />
              </div>
              <p className="text-2xl font-bold text-[#0F5A45] tabular-nums">
                {selectedQuizData.submittedCount > 0 ? `${selectedQuizData.passRate}%` : '—'}
              </p>
              <p className="text-[11px] text-slate-500 tabular-nums">
                ناجح: {selectedQuizData.passedCount} من {selectedQuizData.submittedCount}
              </p>
            </div>
          </div>

          {/* Quick Grade Distribution Bar */}
          {selectedQuizData.allRows.length > 0 && (
            <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl p-4 space-y-3">
              <p className="text-xs font-bold text-[#082E23]">توزيع مستويات الدرجات</p>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                {[
                  {
                    label: 'ممتاز (٩٠%+)',
                    count: selectedQuizData.tiers.excellent,
                    color: 'bg-[#0F5A45]',
                  },
                  {
                    label: 'جيد جداً (٧٥–٨٩%)',
                    count: selectedQuizData.tiers.veryGood,
                    color: 'bg-[#2E856E]',
                  },
                  {
                    label: 'مقبول (٦٠–٧٤%)',
                    count: selectedQuizData.tiers.pass,
                    color: 'bg-[#C89020]',
                  },
                  {
                    label: 'أقل من ٦٠%',
                    count: selectedQuizData.tiers.below60,
                    color: 'bg-red-600',
                  },
                  {
                    label: 'لم يختبر بعد',
                    count: selectedQuizData.tiers.notSubmitted,
                    color: 'bg-slate-400',
                  },
                ].map((tier) => {
                  const pct = Math.round(
                    (tier.count / Math.max(1, selectedQuizData.allRows.length)) * 100
                  );
                  return (
                    <div
                      key={tier.label}
                      className="bg-white border border-[#E8DFC8] rounded-lg p-3 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[11px] text-slate-600">{tier.label}</span>
                        <span className="font-bold text-[#082E23] tabular-nums">{tier.count}</span>
                      </div>
                      <div className="h-1.5 bg-[#EFE8D5] rounded-sm overflow-hidden">
                        <div className={`h-full ${tier.color}`} style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Filters, Top Grades Filter, Sorting, & Search */}
          <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#082E23] ml-1">
                  <Filter className="w-3.5 h-3.5 text-[#C89020]" />
                  <span>فلتر:</span>
                </span>
                {(
                  [
                    { id: 'all', label: `الكل (${selectedQuizData.allRows.length})` },
                    {
                      id: 'top_85',
                      label: `أعلى الدرجات ٨٥%+ (${selectedQuizData.top85Count})`,
                    },
                    {
                      id: 'top_10',
                      label: `أعلى ١٠ طلاب (${Math.min(10, selectedQuizData.submittedCount)})`,
                    },
                    {
                      id: 'submitted',
                      label: `الذين اختبروا (${selectedQuizData.submittedCount})`,
                    },
                    {
                      id: 'not_submitted',
                      label: `لم يختبروا (${selectedQuizData.notSubmittedCount})`,
                    },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setGradeFilter(item.id)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                      gradeFilter === item.id
                        ? 'bg-[#0F5A45] border-[#0F5A45] text-white'
                        : 'bg-white border-[#DDD2B5] text-[#082E23] hover:bg-[#F5EFE0]'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {gradeFilter !== 'top_10' && (
                  <select
                    aria-label="ترتيب الدرجات"
                    value={gradeSort}
                    onChange={(e) => setGradeSort(e.target.value as QuizGradeSort)}
                    className="px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
                  >
                    <option value="score_desc">ترتيب: الأعلى درجة أولاً</option>
                    <option value="score_asc">ترتيب: الأقل درجة أولاً</option>
                    <option value="name_asc">ترتيب: حسب الاسم</option>
                  </select>
                )}

                <div className="relative min-w-[200px]">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
                  <input
                    type="text"
                    value={studentSearch}
                    onChange={(e) => setStudentSearch(e.target.value)}
                    placeholder="بحث بالاسم أو الهاتف أو البريد..."
                    className="w-full pr-8 pl-7 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
                  />
                  {studentSearch && (
                    <button
                      type="button"
                      onClick={() => setStudentSearch('')}
                      className="absolute left-2 top-2 text-slate-400 hover:text-[#082E23] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* All Registered Students & Their Quiz Results Table */}
          <div className="border border-[#E8DFC8] rounded-xl overflow-x-auto">
            {selectedQuizData.filtered.length === 0 ? (
              <p className="p-8 text-center text-sm text-slate-500">
                لا يوجد طلبة مطابقون للفلتر المختار حالياً.
              </p>
            ) : (
              <table className="w-full text-right text-sm">
                <thead className="bg-[#FBF9F4] border-b border-[#E8DFC8] text-xs text-slate-600">
                  <tr>
                    <th className="py-3 px-4 font-semibold">#</th>
                    <th className="py-3 px-4 font-semibold">اسم الطالب</th>
                    <th className="py-3 px-4 font-semibold">رقم الهاتف</th>
                    <th className="py-3 px-4 font-semibold">البريد الإلكتروني</th>
                    <th className="py-3 px-4 font-semibold">حالة الاختبار</th>
                    <th className="py-3 px-4 font-semibold">الإجابات الصحيحة</th>
                    <th className="py-3 px-4 font-semibold">الدرجة</th>
                    <th className="py-3 px-4 font-semibold">التقييم</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFE8D5]">
                  {selectedQuizData.filtered.map((row, idx) => {
                    const sub = row.submission;
                    const passed = sub ? sub.score >= selectedQuiz.passingScore : false;
                    return (
                      <tr key={row.key} className="hover:bg-[#FBF9F4]/60">
                        <td className="py-3.5 px-4 text-xs text-slate-500 tabular-nums">
                          {idx + 1}
                        </td>
                        <td className="py-3.5 px-4 font-medium text-[#082E23]">{row.fullName}</td>
                        <td className="py-3.5 px-4 font-mono text-xs text-slate-600 tabular-nums" dir="ltr">
                          {row.phone || '—'}
                        </td>
                        <td className="py-3.5 px-4 font-mono text-xs text-slate-600" dir="ltr">
                          {row.email}
                        </td>
                        <td className="py-3.5 px-4 text-xs">
                          {sub ? (
                            <span className="inline-flex items-center gap-1 text-[#0F5A45] font-medium">
                              <CheckCircle2 className="w-3.5 h-3.5 text-[#C89020]" />
                              <span>تم التسليم</span>
                            </span>
                          ) : (
                            <span className="text-slate-500">لم يختبر بعد</span>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-xs tabular-nums text-slate-700">
                          {sub ? `${sub.correctCount} / ${sub.totalQuestions}` : '—'}
                        </td>
                        <td className="py-3.5 px-4 tabular-nums font-bold">
                          {sub ? (
                            <span className={passed ? 'text-[#0F5A45]' : 'text-red-700'}>
                              {sub.score}%
                            </span>
                          ) : (
                            <span className="text-slate-400 font-normal">—</span>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-xs font-medium">
                          {!sub ? (
                            <span className="text-slate-400">—</span>
                          ) : sub.score >= 90 ? (
                            <span className="text-[#0F5A45]">ممتاز</span>
                          ) : passed ? (
                            <span className="text-[#0F5A45]">ناجح</span>
                          ) : (
                            <span className="text-[#9E6B0D]">يحتاج مراجعة</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : selectedSubject && selectedSubjectSummary ? (
        /* LEVEL 2: SUBJECT QUICK DASHBOARD + CLICKABLE QUIZ CARDS (NO BULKY BUTTON) */
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                setSelectedSubject(null);
                setSelectedQuizId(null);
              }}
              className="inline-flex items-center gap-2 text-xs sm:text-sm font-semibold text-[#0F5A45] hover:text-[#082E23] cursor-pointer"
            >
              <ArrowRight className="w-4 h-4" />
              <span>العودة إلى قائمة المواد</span>
            </button>

            <button
              type="button"
              disabled={exportingKey !== null || selectedSubjectSummary.quizzes.length === 0}
              onClick={() => void exportSubjectGradesExcel(selectedSubject)}
              className="inline-flex items-center gap-2 px-4 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-50 cursor-pointer"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>
                {exportingKey === `subj_${selectedSubject}`
                  ? 'جارٍ تجهيز الملف...'
                  : `استخراج شيت إكسل درجات مادة ${selectedSubject}`}
              </span>
            </button>
          </div>

          {/* Subject-Level Quick Dashboard */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5">
            <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl p-4 space-y-1">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>طلبة الدفعة</span>
                <Users className="w-4 h-4 text-[#0F5A45]" />
              </div>
              <p className="text-2xl font-bold text-[#082E23] tabular-nums">
                {cohortStudents.length}
              </p>
              <p className="text-[11px] text-slate-500 tabular-nums">
                اختبارات المادة: {selectedSubjectSummary.quizzes.length}
              </p>
            </div>

            <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl p-4 space-y-1">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>عدد التسليمات</span>
                <ClipboardCheck className="w-4 h-4 text-[#0F5A45]" />
              </div>
              <p className="text-2xl font-bold text-[#082E23] tabular-nums">
                {selectedSubjectSummary.submissionsCount}
              </p>
              <p className="text-[11px] text-slate-500 tabular-nums">
                من أصل {selectedSubjectSummary.expectedSubmissions} تسليم متوقع
              </p>
            </div>

            <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl p-4 space-y-1">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>نسبة التسليم (المشاركة)</span>
                <BarChart3 className="w-4 h-4 text-[#C89020]" />
              </div>
              <p className="text-2xl font-bold text-[#0F5A45] tabular-nums">
                {selectedSubjectSummary.expectedSubmissions > 0
                  ? `${selectedSubjectSummary.participationRate}%`
                  : '—'}
              </p>
              <p className="text-[11px] text-slate-500">إجمالي مشاركة الطلبة بالمادة</p>
            </div>

            <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl p-4 space-y-1">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>متوسط الدرجات</span>
                <Trophy className="w-4 h-4 text-[#C89020]" />
              </div>
              <p className="text-2xl font-bold text-[#9E6B0D] tabular-nums">
                {selectedSubjectSummary.submissionsCount > 0
                  ? `${selectedSubjectSummary.avgScore}%`
                  : '—'}
              </p>
              <p className="text-[11px] text-slate-600 truncate">
                {selectedSubjectSummary.submissionsCount > 0
                  ? `أعلى درجة: ${selectedSubjectSummary.highestScore}%`
                  : 'لا توجد تسليمات بعد'}
              </p>
            </div>

            <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl p-4 space-y-1">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>نسبة النجاح</span>
                <Award className="w-4 h-4 text-[#0F5A45]" />
              </div>
              <p className="text-2xl font-bold text-[#0F5A45] tabular-nums">
                {selectedSubjectSummary.submissionsCount > 0
                  ? `${selectedSubjectSummary.passRate}%`
                  : '—'}
              </p>
              <p className="text-[11px] text-slate-500 tabular-nums">
                ناجح: {selectedSubjectSummary.passedCount} من{' '}
                {selectedSubjectSummary.submissionsCount}
              </p>
            </div>
          </div>

          {selectedSubjectSummary.quizzes.length === 0 ? (
            <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl p-10 text-center space-y-2">
              <CalendarClock className="w-8 h-8 text-[#C89020] mx-auto" />
              <p className="text-sm font-medium text-slate-700">
                لا توجد اختبارات مضافة في مادة {selectedSubject} لهذه الدفعة بعد.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {selectedSubjectSummary.quizzes.map((quiz) => {
                const quizSubs = submissionsByQuizId.get(quiz.id) || [];
                const avg =
                  quizSubs.length > 0
                    ? Math.round(quizSubs.reduce((s, item) => s + item.score, 0) / quizSubs.length)
                    : 0;
                const passed = quizSubs.filter((s) => s.score >= quiz.passingScore).length;
                const passPct = quizSubs.length > 0 ? Math.round((passed / quizSubs.length) * 100) : 0;

                return (
                  <div
                    key={quiz.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedQuizId(quiz.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedQuizId(quiz.id);
                      }
                    }}
                    className="group bg-[#FBF9F4] border border-[#E8DFC8] hover:border-[#0F5A45] hover:bg-white rounded-xl p-5 flex flex-col justify-between gap-4 transition-colors cursor-pointer text-right"
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2 text-xs text-slate-500 tabular-nums">
                        <span>
                          {quiz.questions.length} أسئلة · {quiz.durationMinutes} دقيقة
                        </span>
                        <span>النجاح من {quiz.passingScore}%</span>
                      </div>
                      <h3 className="text-base font-bold text-[#082E23] group-hover:text-[#0F5A45] transition-colors">
                        {quiz.title}
                      </h3>
                      <p className="text-xs text-slate-600">{quiz.lectureTitle}</p>
                      <p className="text-[11px] text-slate-500 tabular-nums">
                        يفتح: {formatArabicDateShort(quiz.openAt)} · يغلق:{' '}
                        {formatArabicDateShort(quiz.closeAt)}
                      </p>
                    </div>

                    <div className="pt-3 border-t border-[#E8DFC8] space-y-3">
                      <div className="grid grid-cols-3 gap-2 text-xs bg-white border border-[#E8DFC8] rounded-lg p-2.5 text-center tabular-nums">
                        <div>
                          <p className="text-[10px] text-slate-500">المختبرون</p>
                          <p className="font-bold text-[#082E23]">
                            {quizSubs.length} / {cohortStudents.length}
                          </p>
                        </div>
                        <div className="border-r border-[#E8DFC8]">
                          <p className="text-[10px] text-slate-500">المتوسط</p>
                          <p className="font-bold text-[#0F5A45]">
                            {quizSubs.length > 0 ? `${avg}%` : '—'}
                          </p>
                        </div>
                        <div className="border-r border-[#E8DFC8]">
                          <p className="text-[10px] text-slate-500">نسبة النجاح</p>
                          <p className="font-bold text-[#9E6B0D]">
                            {quizSubs.length > 0 ? `${passPct}%` : '—'}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F5A45]">
                          <span>عرض تفاصيل النتائج والطلبة</span>
                          <ArrowLeft className="w-3.5 h-3.5" />
                        </span>
                        <button
                          type="button"
                          disabled={exportingKey !== null}
                          onClick={(e) => {
                            e.stopPropagation();
                            void exportSingleQuizExcel(quiz);
                          }}
                          className="inline-flex items-center gap-1 py-1.5 px-3 border border-[#DDD2B5] bg-white text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] disabled:opacity-60 cursor-pointer"
                          title="استخراج إكسل للاختبار"
                        >
                          <Download className="w-3.5 h-3.5 text-[#C89020]" />
                          <span>إكسل</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : viewMode === 'leaderboard' ? (
        /* OVERALL MULTI-SUBJECT LEADERBOARD & RANKING FILTER */
        <div className="space-y-5">
          {/* Quick Filter Strip */}
          <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#082E23] ml-1">
                  <Filter className="w-3.5 h-3.5 text-[#C89020]" />
                  <span>ترتيب الطلبة:</span>
                </span>
                {(
                  [
                    { id: 'all', label: `الكل مرتباً (${leaderboardData.allCount})` },
                    {
                      id: 'top_10',
                      label: `أوائل الدفعة — أعلى ١٠ (${Math.min(10, leaderboardData.submittedCountAny)})`,
                    },
                    { id: 'avg_90', label: `متفوقون ٩٠%+ (${leaderboardData.count90})` },
                    { id: 'avg_85', label: `٨٥% فأكثر (${leaderboardData.count85})` },
                    ...(leaderboardData.activeQuizzesCount > 0
                      ? [
                          {
                            id: 'completed_all' as const,
                            label: `أتمّوا كل الاختبارات (${leaderboardData.completedAllCount})`,
                          },
                        ]
                      : []),
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setLeaderboardFilter(item.id)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                      leaderboardFilter === item.id
                        ? 'bg-[#0F5A45] border-[#0F5A45] text-white'
                        : 'bg-white border-[#DDD2B5] text-[#082E23] hover:bg-[#F5EFE0]'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                disabled={exportingKey !== null || leaderboardData.rows.length === 0}
                onClick={() => void exportLeaderboardExcel()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-50 cursor-pointer"
              >
                <FileSpreadsheet className="w-4 h-4" />
                <span>
                  {exportingKey === 'leaderboard'
                    ? 'جارٍ التصدير...'
                    : 'استخراج الترتيب العام إكسل'}
                </span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-[#E8DFC8]">
              <select
                aria-label="نطاق المواد للترتيب"
                value={leaderboardSubject}
                onChange={(e) => setLeaderboardSubject(e.target.value)}
                className="px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs font-medium text-[#082E23]"
              >
                <option value="all">جميع المواد مجتمعة ({cohortQuizzes.length} اختبار)</option>
                {leaderboardData.subjectsWithQuizzes.map((subj) => (
                  <option key={subj} value={subj}>
                    مادة {subj} فقط
                  </option>
                ))}
              </select>

              <select
                aria-label="طريقة الترتيب"
                value={leaderboardSort}
                onChange={(e) => setLeaderboardSort(e.target.value as LeaderboardSort)}
                className="px-3 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs font-medium text-[#082E23]"
              >
                <option value="total_desc">الترتيب: الأعلى مجموعاً في المواد</option>
                <option value="avg_desc">الترتيب: الأعلى متوسطاً (%)</option>
                <option value="score_asc">الترتيب: الأقل درجة أولاً</option>
              </select>

              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
                <input
                  type="text"
                  value={leaderboardSearch}
                  onChange={(e) => setLeaderboardSearch(e.target.value)}
                  placeholder="بحث بالاسم أو رقم الهاتف أو البريد..."
                  className="w-full pr-8 pl-7 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
                />
                {leaderboardSearch && (
                  <button
                    type="button"
                    onClick={() => setLeaderboardSearch('')}
                    className="absolute left-2 top-2 text-slate-400 hover:text-[#082E23] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="border border-[#E8DFC8] rounded-xl overflow-x-auto">
            {leaderboardData.rows.length === 0 ? (
              <p className="p-8 text-center text-sm text-slate-500">
                لا توجد درجات أو طلبة مطابقون للفلتر المختار حالياً.
              </p>
            ) : (
              <table className="w-full text-right text-xs sm:text-sm">
                <thead className="bg-[#FBF9F4] border-b border-[#E8DFC8] text-xs text-slate-600">
                  <tr>
                    <th className="py-3 px-3.5 font-semibold">الترتيب</th>
                    <th className="py-3 px-3.5 font-semibold">اسم الطالب</th>
                    <th className="py-3 px-3.5 font-semibold">رقم الهاتف</th>
                    <th className="py-3 px-3.5 font-semibold">الاختبارات</th>
                    <th className="py-3 px-3.5 font-semibold">المجموع</th>
                    <th className="py-3 px-3.5 font-semibold">المتوسط العام</th>
                    {leaderboardSubject === 'all' &&
                      leaderboardData.subjectsWithQuizzes.map((subj) => (
                        <th key={subj} className="py-3 px-3 font-semibold whitespace-nowrap">
                          {subj}
                        </th>
                      ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFE8D5]">
                  {leaderboardData.rows.map((row, idx) => {
                    const isTopThree =
                      leaderboardSort !== 'score_asc' && row.submittedCount > 0 && idx < 3;
                    return (
                      <tr
                        key={row.key}
                        className={`hover:bg-[#FBF9F4]/70 ${isTopThree ? 'bg-[#FFFDF6]' : ''}`}
                      >
                        <td className="py-3 px-3.5 tabular-nums font-bold">
                          {isTopThree ? (
                            <span className="inline-flex items-center gap-1 text-[#9E6B0D]">
                              <Medal className="w-4 h-4 text-[#C89020]" />
                              <span>{idx + 1}</span>
                            </span>
                          ) : (
                            <span className="text-slate-500 font-normal">{idx + 1}</span>
                          )}
                        </td>
                        <td className="py-3 px-3.5">
                          <div className="font-semibold text-[#082E23]">{row.fullName}</div>
                          <div className="text-[11px] font-mono text-slate-500" dir="ltr">
                            {row.email}
                          </div>
                        </td>
                        <td className="py-3 px-3.5 font-mono text-xs text-slate-600 tabular-nums" dir="ltr">
                          {row.phone || '—'}
                        </td>
                        <td className="py-3 px-3.5 text-xs tabular-nums text-slate-700">
                          {row.submittedCount} / {row.totalQuizzesCount}
                        </td>
                        <td className="py-3 px-3.5 text-xs font-semibold text-[#082E23] tabular-nums">
                          {row.submittedCount > 0
                            ? `${row.totalScorePoints} / ${row.maxPossiblePoints}`
                            : '—'}
                        </td>
                        <td className="py-3 px-3.5 font-bold tabular-nums">
                          {row.submittedCount > 0 ? (
                            <span
                              className={
                                row.overallAvg >= 85
                                  ? 'text-[#0F5A45]'
                                  : row.overallAvg >= 60
                                  ? 'text-[#9E6B0D]'
                                  : 'text-red-700'
                              }
                            >
                              {row.overallAvg}%
                            </span>
                          ) : (
                            <span className="text-slate-400 font-normal">—</span>
                          )}
                        </td>
                        {leaderboardSubject === 'all' &&
                          leaderboardData.subjectsWithQuizzes.map((subj) => {
                            const info = row.subjectAvgs[subj];
                            return (
                              <td
                                key={subj}
                                className="py-3 px-3 text-xs tabular-nums text-slate-700"
                              >
                                {info && info.avg !== null ? `${info.avg}%` : '—'}
                              </td>
                            );
                          })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : (
        /* LEVEL 1: SUBJECT CARDS FOR THE SELECTED COHORT */
        <div className="space-y-5">
          {/* Quick Cohort Overview Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg p-3.5">
              <p className="text-slate-500">طلبة الدفعة</p>
              <p className="text-xl font-bold text-[#082E23] tabular-nums mt-0.5">
                {cohortStudents.length}
              </p>
            </div>
            <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg p-3.5">
              <p className="text-slate-500">المواد بالدفعة</p>
              <p className="text-xl font-bold text-[#0F5A45] tabular-nums mt-0.5">
                {subjectSummaries.length}
              </p>
            </div>
            <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg p-3.5">
              <p className="text-slate-500">اختبارات الدفعة</p>
              <p className="text-xl font-bold text-[#082E23] tabular-nums mt-0.5">
                {cohortQuizzes.length}
              </p>
            </div>
            <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg p-3.5">
              <p className="text-slate-500">إجمالي التسليمات</p>
              <p className="text-xl font-bold text-[#9E6B0D] tabular-nums mt-0.5">
                {subjectSummaries.reduce((sum, s) => sum + s.submissionsCount, 0)}
              </p>
            </div>
          </div>

          {subjectSummaries.length === 0 ? (
            <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl p-10 text-center space-y-2">
              <BookOpen className="w-8 h-8 text-[#C89020] mx-auto" />
              <p className="text-sm font-medium text-slate-700">
                لا توجد محاضرات أو اختبارات مضافة لهذه الدفعة بعد.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {subjectSummaries.map((item) => (
                <div
                  key={item.subject}
                  className="bg-[#FBF9F4] border border-[#E8DFC8] hover:border-[#0F5A45] rounded-xl p-5 flex flex-col justify-between gap-4 transition-colors"
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-lg font-bold text-[#082E23]">مادة {item.subject}</h3>
                      <BookOpen className="w-4 h-4 text-[#C89020] shrink-0" />
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-xs bg-white border border-[#E8DFC8] rounded-lg p-2.5 text-center tabular-nums">
                      <div>
                        <p className="text-[10px] text-slate-500">التسليمات</p>
                        <p className="font-bold text-[#082E23]">
                          {item.submissionsCount}
                          {item.expectedSubmissions > 0 ? ` / ${item.expectedSubmissions}` : ''}
                        </p>
                      </div>
                      <div className="border-r border-[#E8DFC8]">
                        <p className="text-[10px] text-slate-500">نسبة المشاركة</p>
                        <p className="font-bold text-[#0F5A45]">
                          {item.expectedSubmissions > 0 ? `${item.participationRate}%` : '—'}
                        </p>
                      </div>
                      <div className="border-r border-[#E8DFC8]">
                        <p className="text-[10px] text-slate-500">متوسط الدرجات</p>
                        <p className="font-bold text-[#9E6B0D]">
                          {item.submissionsCount > 0 ? `${item.avgScore}%` : '—'}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 tabular-nums">
                      <span>الاختبارات: {item.quizzes.length}</span>
                      {item.submissionsCount > 0 && (
                        <>
                          <span>·</span>
                          <span>نسبة النجاح: {item.passRate}%</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="pt-3 border-t border-[#E8DFC8] flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedSubject(item.subject)}
                      className="flex-1 py-2 px-3 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] cursor-pointer"
                    >
                      عرض اختبارات المادة
                    </button>
                    <button
                      type="button"
                      disabled={exportingKey !== null || item.quizzes.length === 0}
                      onClick={() => void exportSubjectGradesExcel(item.subject)}
                      className="inline-flex items-center gap-1 py-2 px-3 border border-[#DDD2B5] bg-white text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] disabled:opacity-50 cursor-pointer"
                      title="استخراج شيت إكسل بدرجات الطلبة لهذه المادة"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-[#C89020]" />
                      <span>
                        {exportingKey === `subj_${item.subject}` ? 'جارٍ...' : 'شيت إكسل'}
                      </span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
