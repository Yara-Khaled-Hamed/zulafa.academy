# Security Specification — Zulfi Sharia Academy (أكاديمية زلفى للعلم الشرعي)

## 1. Data Invariants
1. **Identity & Anti-Spoofing**: Every write requires `request.auth != null`. A user cannot set `uid`, `studentId`, or `createdBy` to another UID.
2. **Primary Admin vs. Follow-Up Supervisor Isolation**:
   - Primary admins (`role: 'primary'` or bootstrapped owner `yarakhaledweschool@gmail.com`) have full read/write access across cohorts, lectures, quizzes, students, pre-enrolled entries, quiz submissions, notifications, and social settings.
   - Follow-up supervisors (`role: 'supervisor'`) are strictly **read-only** on `students`, `preEnrolledStudents`, and `quizSubmissions`, and can ONLY access documents whose numeric `studentNumber` lies within `[assignedRangeStart, assignedRangeEnd]` (and whose `cohortId` matches `assignedCohortId` when configured).
   - The authoritative role and assigned range come from `/adminEmails/{email}` (writable only by the bootstrapped owner); supervisors cannot self-elevate or widen their own range in `/admins/{uid}`.
3. **Student Self-Update Lock**: Students can update only `['fullName', 'phone', 'pinHash', 'mustChangePassword', 'updatedAt']` on their own `/students/{uid}` record. They cannot alter `cohortId`, `cohortName`, `studentNumber`, or `status`.
4. **Safe URL Validation**: Lecture media URLs (`videoUrl`, `audioUrl`, `materials[0].url`), optional quiz `externalUrl`, and public social links (`/settings/social`) must be empty or begin with `http://` or `https://` (`<= 500` chars).
5. **Optional External Quiz Links & Silent Publish**: A quiz may omit built-in questions (`questions: []`) **only** when a valid `externalUrl` is set. Otherwise, at least one valid question is required. Both lectures and quizzes accept an optional boolean `notifyStudents` flag (defaults to `true` when omitted; `false` suppresses push, in-app bell, cron, and Cloud Function alerts).
6. **Public Social Settings Protection**: `/settings/social` allows public `get` (never `list`) for displaying Facebook and YouTube links on the landing page, while writes require `isPrimaryAdmin()` and valid HTTP/HTTPS URLs.
7. **Server-Enforced Quiz Window**: Students can create `/quizSubmissions/{submissionId}` only inside `[openTimestamp, closeTimestamp]`, scoped to their active cohort, with `submittedAt == request.time`, and cannot modify or delete submissions afterward.
8. **Push Token & Notification Log Isolation**: `/pushSubscriptions/{id}` are isolated per owner `uid` or `isPrimaryAdmin()`. `/notificationLogs/{id}` are read-only for `isPrimaryAdmin()` (`allow write: if false`).
9. **Cross-Device Sync State Isolation**: `/userStates/{userId}` allows owner-only `get`/write with `allow list: if false`.

## 2. Adversarial Scenarios (Expected: PERMISSION_DENIED)
1. **Unauthenticated Write**: Anonymous user attempts to write to `/cohorts`, `/lectures`, or `/settings/social`.
2. **Student Privilege Escalation**: Student writes extra field `isAdmin: true` or creates `/admins/{uid}`.
3. **Follow-Up Supervisor Self-Elevation**: Supervisor tries to update their own `/admins/{uid}` document to change `role` to `'primary'` or widen `assignedRangeEnd`.
4. **Follow-Up Supervisor Out-of-Range Read**: Supervisor assigned `1..50` tries to `get` a student or submission with `studentNumber: 51` or missing `studentNumber`.
5. **Follow-Up Supervisor Write Attempt**: Supervisor tries to delete/edit a student, cohort, lecture, quiz, or `/settings/social`.
6. **Student Cohort Hijack**: Active student tries to update their own `cohortId` or `studentNumber` in `/students/{uid}`.
7. **Unsafe URL Injection**: Admin or attacker submits `javascript:alert(1)` in `lecture.videoUrl`, `quiz.externalUrl`, or `settings/social.facebookUrl`.
8. **Empty Built-In Quiz Without External Link**: Admin tries to create a quiz with `questions: []` and no `externalUrl`.
9. **Cross-Student PII Read**: Student A tries to `get` `/students/{studentB_uid}` or `list` `/students`.
10. **Cross-Cohort Lecture Scrape / Unpublished Access**: Student in `cohort-1` tries to read `cohort-2` or unpublished lectures.
11. **Quiz Submission Outside Window or Timestamp Forgery**: Student submits before `openTimestamp`, after `closeTimestamp`, or with backdated `submittedAt`.
12. **Cross-User Push Token / Sync State Hijack**: Student A tries to read/overwrite Student B's `/pushSubscriptions` or `/userStates`.
