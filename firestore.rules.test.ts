import { readFileSync } from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';

/**
 * Security TDD verification suite for the Dirty Dozen payloads against firestore.rules.
 * Run with Firebase Emulator Suite (`firebase emulators:exec --only firestore "npx tsx firestore.rules.test.ts"`).
 */
async function runSecurityTests() {
  const env = await initializeTestEnvironment({
    projectId: 'zulfi-academy-test',
    firestore: {
      rules: readFileSync('firestore.rules', 'utf8'),
    },
  });

  const now = new Date();
  const past = new Date(now.getTime() - 3600_000);
  const future = new Date(now.getTime() + 3600_000);
  const farFuture = new Date(now.getTime() + 7200_000);

  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await db.doc('cohorts/cohort-1').set({
      name: 'الدفعة الأولى',
      description: 'تأصيل شرعي',
      termLabel: '1448 هـ',
      isActive: true,
      requiresCode: false,
      accessCodeHash: '',
      createdBy: 'admin-1',
      createdAt: now,
      updatedAt: now,
    });
    await db.doc('cohorts/cohort-2').set({
      name: 'الدفعة الثانية',
      description: 'تأصيل متقدم',
      termLabel: '1448 هـ',
      isActive: true,
      requiresCode: false,
      accessCodeHash: '',
      createdBy: 'admin-1',
      createdAt: now,
      updatedAt: now,
    });
    await db.doc('students/student-a').set({
      uid: 'student-a',
      fullName: 'أحمد محمد',
      email: 'ahmed@gmail.com',
      cohortId: 'cohort-1',
      cohortName: 'الدفعة الأولى',
      pinHash: 'a'.repeat(64),
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });
    await db.doc('lectures/lec-1').set({
      cohortId: 'cohort-2',
      title: 'درس العقيدة',
      subject: 'العقيدة',
      lecturerName: 'د. صالح',
      orderIndex: 1,
      releaseAt: past.toISOString(),
      releaseTimestamp: past,
      durationMinutes: 45,
      videoUrl: 'https://example.com/v1',
      summary: 'ملخص',
      materials: [],
      isPublished: true,
      createdBy: 'admin-1',
      createdAt: now,
      updatedAt: now,
    });
    await db.doc('quizzes/quiz-future').set({
      cohortId: 'cohort-1',
      lectureId: 'lec-1',
      lectureTitle: 'درس',
      title: 'اختبار قادم',
      instructions: 'أجب',
      openAt: future.toISOString(),
      closeAt: farFuture.toISOString(),
      openTimestamp: future,
      closeTimestamp: farFuture,
      durationMinutes: 15,
      passingScore: 60,
      questions: [{ prompt: 'س1', options: ['أ', 'ب'], correctIndex: 0 }],
      isPublished: true,
      createdBy: 'admin-1',
      createdAt: now,
      updatedAt: now,
    });
  });

  // 1. Unverified email spoof
  const spoofAdmin = env.authenticatedContext('spoof', { email: 'mustafa.social.try@gmail.com', email_verified: false }).firestore();
  await assertFails(spoofAdmin.doc('cohorts/c-new').set({ name: 'test' }));

  // 2. Privilege escalation on student signup
  const studentNew = env.authenticatedContext('student-new', { email: 'new@gmail.com', email_verified: true }).firestore();
  await assertFails(studentNew.doc('students/student-new').set({
    uid: 'student-new', fullName: 'سالم', email: 'new@gmail.com', cohortId: 'cohort-1',
    cohortName: 'الدفعة الأولى', pinHash: 'a'.repeat(64), status: 'active', isAdmin: true, createdAt: now, updatedAt: now,
  }));

  // 3. Self-creation of admin doc
  const studentA = env.authenticatedContext('student-a', { email: 'ahmed@gmail.com', email_verified: true }).firestore();
  await assertFails(studentA.doc('admins/student-a').set({ uid: 'student-a', email: 'ahmed@gmail.com', name: 'Ahmed', createdAt: now }));

  // 4. Cross-student PII read
  await assertFails(studentA.doc('students/student-b').get());

  // 5. Cross-cohort lecture access
  await assertFails(studentA.doc('lectures/lec-1').get());

  // 7. Quiz submission before openTimestamp
  await assertFails(studentA.doc('quizSubmissions/quiz-future_student-a').set({
    quizId: 'quiz-future', lectureId: 'lec-1', cohortId: 'cohort-1', studentId: 'student-a',
    studentName: 'أحمد', studentEmail: 'ahmed@gmail.com', answers: [0], score: 100, correctCount: 1, totalQuestions: 1, submittedAt: now,
  }));

  // 8. Push subscription cross-cohort write & client notificationLog write denial
  await assertFails(studentA.doc('pushSubscriptions/student-a_dev1').set({
    uid: 'student-a', cohortId: 'cohort-2', token: 't'.repeat(40), platform: 'web',
    enabled: true, createdAt: now, updatedAt: now,
  }));
  await assertFails(studentA.doc('notificationLogs/lec_1').set({
    kind: 'lecture', refId: 'lec-1', cohortId: 'cohort-1', title: 'اختراق', sentCount: 1, sentAt: now,
  }));
  await assertSucceeds(studentA.doc('pushSubscriptions/student-a_dev1').set({
    uid: 'student-a', cohortId: 'cohort-1', token: 't'.repeat(40), platform: 'web',
    enabled: true, createdAt: now, updatedAt: now,
  }));

  await assertSucceeds(studentA.doc('students/student-a').get());

  // 9. Cross-device userStates owner isolation
  await assertFails(studentA.doc('userStates/student-b').get());
  await assertFails(studentA.doc('userStates/student-b').set({
    uid: 'student-b', lastSection: 'lectures', lastSubject: '', lastLectureId: '', lastQuizId: '',
    lastCohortId: 'cohort-1', lastCourseLectureId: '', supervisorCohortId: '', navUpdatedAt: 1,
    completedLectures: {}, mediaPositions: {}, mediaUpdatedAt: {}, seenNotificationIds: [],
    lastDeviceId: 'dev1', createdAt: now, updatedAt: now,
  }));
  await assertSucceeds(studentA.doc('userStates/student-a').set({
    uid: 'student-a', lastSection: 'lectures', lastSubject: '', lastLectureId: '', lastQuizId: '',
    lastCohortId: 'cohort-1', lastCourseLectureId: '', supervisorCohortId: '', navUpdatedAt: 1,
    completedLectures: {}, mediaPositions: {}, mediaUpdatedAt: {}, seenNotificationIds: [],
    lastDeviceId: 'dev1', createdAt: now, updatedAt: now,
  }));
  await assertSucceeds(studentA.doc('userStates/student-a').get());

  await env.cleanup();
}

export { runSecurityTests };
