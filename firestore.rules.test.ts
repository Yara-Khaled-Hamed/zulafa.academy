import { readFileSync } from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';

/**
 * Security verification suite for Zulfi Sharia Academy firestore.rules.
 * Run with Firebase Emulator Suite:
 *   firebase emulators:exec --only firestore "npx tsx firestore.rules.test.ts"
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
    await db.doc('adminEmails/followup@gmail.com').set({
      email: 'followup@gmail.com',
      name: 'مشرف متابعة',
      note: '1-50',
      role: 'supervisor',
      assignedRangeStart: 1,
      assignedRangeEnd: 50,
      addedBy: 'owner-1',
      createdAt: now,
      updatedAt: now,
    });
    await db.doc('students/student-a').set({
      uid: 'student-a',
      fullName: 'أحمد محمد',
      email: 'ahmed@gmail.com',
      studentNumber: 12,
      cohortId: 'cohort-1',
      cohortName: 'الدفعة الأولى',
      pinHash: 'a'.repeat(64),
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });
    await db.doc('students/student-out').set({
      uid: 'student-out',
      fullName: 'خالد علي',
      email: 'khaled@gmail.com',
      studentNumber: 55,
      cohortId: 'cohort-1',
      cohortName: 'الدفعة الأولى',
      pinHash: 'b'.repeat(64),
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
      videoUrl: 'https://terabox.com/s/demo123',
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
    await db.doc('settings/social').set({
      facebookUrl: 'https://facebook.com/example',
      youtubeUrl: 'https://youtube.com/@example',
      updatedBy: 'owner-1',
      updatedAt: now,
    });
  });

  const ownerCtx = env
    .authenticatedContext('owner-1', { email: 'yarakhaledweschool@gmail.com', email_verified: true })
    .firestore();
  const supervisorCtx = env
    .authenticatedContext('sup-1', { email: 'followup@gmail.com', email_verified: true })
    .firestore();
  const studentA = env
    .authenticatedContext('student-a', { email: 'ahmed@gmail.com', email_verified: true })
    .firestore();
  const unauth = env.unauthenticatedContext().firestore();

  // 1. Public social settings: get allowed, list & non-owner write denied
  await assertSucceeds(unauth.doc('settings/social').get());
  await assertFails(unauth.collection('settings').get());
  await assertFails(studentA.doc('settings/social').set({
    facebookUrl: 'https://facebook.com/bad',
    youtubeUrl: '',
    updatedBy: 'student-a',
    updatedAt: now,
  }));
  await assertFails(ownerCtx.doc('settings/social').set({
    facebookUrl: 'javascript:alert(1)',
    youtubeUrl: '',
    updatedBy: 'owner-1',
    updatedAt: now,
  }));

  // 2. Follow-up supervisor range isolation & read-only enforcement
  await assertSucceeds(supervisorCtx.doc('students/student-a').get());
  await assertFails(supervisorCtx.doc('students/student-out').get());
  await assertFails(supervisorCtx.doc('students/student-a').delete());
  await assertFails(supervisorCtx.doc('settings/social').update({ facebookUrl: '' }));
  await assertFails(
    supervisorCtx.doc('admins/sup-1').set({
      uid: 'sup-1',
      email: 'followup@gmail.com',
      name: 'مشرف متابعة',
      role: 'primary',
      createdAt: now,
    })
  );

  // 3. Student self-update lock (cannot change cohortId or studentNumber)
  await assertFails(studentA.doc('students/student-a').update({ cohortId: 'cohort-2', updatedAt: now }));
  await assertFails(studentA.doc('students/student-a').update({ studentNumber: 1, updatedAt: now }));
  await assertSucceeds(studentA.doc('students/student-a').get());

  // 4. Cross-student PII read & cross-cohort lecture access denied
  await assertFails(studentA.doc('students/student-out').get());
  await assertFails(studentA.doc('lectures/lec-1').get());

  // 5. Unsafe quiz external URL & empty questions without URL denied
  await assertFails(
    ownerCtx.doc('quizzes/bad-quiz').set({
      cohortId: 'cohort-1',
      lectureId: 'lec-1',
      lectureTitle: 'درس',
      title: 'اختبار غير صالح',
      instructions: 'أجب',
      openAt: future.toISOString(),
      closeAt: farFuture.toISOString(),
      openTimestamp: future,
      closeTimestamp: farFuture,
      durationMinutes: 15,
      passingScore: 0,
      questions: [],
      externalUrl: 'javascript:alert(1)',
      isPublished: true,
      createdBy: 'owner-1',
      createdAt: now,
      updatedAt: now,
    })
  );
  await assertFails(
    ownerCtx.doc('quizzes/empty-quiz').set({
      cohortId: 'cohort-1',
      lectureId: 'lec-1',
      lectureTitle: 'درس',
      title: 'اختبار فارغ',
      instructions: 'أجب',
      openAt: future.toISOString(),
      closeAt: farFuture.toISOString(),
      openTimestamp: future,
      closeTimestamp: farFuture,
      durationMinutes: 15,
      passingScore: 0,
      questions: [],
      isPublished: true,
      createdBy: 'owner-1',
      createdAt: now,
      updatedAt: now,
    })
  );
  await assertSucceeds(
    ownerCtx.doc('lectures/lec-silent').set({
      cohortId: 'cohort-1',
      title: 'محاضرة صامتة',
      subject: 'العقيدة',
      lecturerName: 'د. صالح',
      orderIndex: 2,
      releaseAt: past.toISOString(),
      releaseTimestamp: past,
      durationMinutes: 30,
      videoUrl: '',
      summary: '',
      materials: [],
      isPublished: true,
      notifyStudents: false,
      createdBy: 'owner-1',
      createdAt: now,
      updatedAt: now,
    })
  );
  await assertFails(
    ownerCtx.doc('lectures/lec-bad-notify').set({
      cohortId: 'cohort-1',
      title: 'محاضرة غير صالحة',
      subject: 'العقيدة',
      lecturerName: 'د. صالح',
      orderIndex: 3,
      releaseAt: past.toISOString(),
      releaseTimestamp: past,
      durationMinutes: 30,
      videoUrl: '',
      summary: '',
      materials: [],
      isPublished: true,
      notifyStudents: 'false',
      createdBy: 'owner-1',
      createdAt: now,
      updatedAt: now,
    })
  );

  // 6. Quiz submission before openTimestamp denied
  await assertFails(
    studentA.doc('quizSubmissions/quiz-future_student-a').set({
      quizId: 'quiz-future',
      lectureId: 'lec-1',
      cohortId: 'cohort-1',
      studentId: 'student-a',
      studentName: 'أحمد',
      studentEmail: 'ahmed@gmail.com',
      answers: [0],
      score: 100,
      correctCount: 1,
      totalQuestions: 1,
      submittedAt: now,
    })
  );

  // 7. Push token & notificationLogs isolation
  await assertFails(
    studentA.doc('pushSubscriptions/student-a_dev1').set({
      uid: 'student-a',
      cohortId: 'cohort-2',
      token: 't'.repeat(40),
      platform: 'android-pwa',
      enabled: true,
      createdAt: now,
      updatedAt: now,
    })
  );
  await assertFails(
    studentA.doc('notificationLogs/lec_1').set({
      kind: 'lecture',
      refId: 'lec-1',
      cohortId: 'cohort-1',
      sentCount: 1,
      sentAt: now,
    })
  );

  await env.cleanup();
}

export { runSecurityTests };
