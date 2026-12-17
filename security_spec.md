# Security Specification — Zulfi Sharia Academy (أكاديمية زلفي للعلم الشرعي)

## 1. Data Invariants
1. **Verified Identity & Anti-Spoofing**: Every write requires `request.auth != null` and `request.auth.token.email_verified == true`. A user cannot set `uid`, `studentId`, or `createdBy` to another UID.
2. **Self-Assigned Role Prevention**: Students cannot create records in `/admins/{adminId}` or set `status: 'suspended'` or modify `status` on their own `/students/{studentId}` record. Only the bootstrapped admin (`mustafa.social.try@gmail.com`) or existing admins can manage `/admins`, `/cohorts`, `/lectures`, and `/quizzes`.
3. **PII Isolation**: `/students/{studentId}` holds student `email` and `pinHash`. Only the owning student (`request.auth.uid == studentId`) or an admin can `get` or `list` `/students`.
4. **Cohort Scoping & Relational Integrity**: Every `Lecture`, `Quiz`, and `Student` must reference an existing `Cohort` via `exists()`. Students can only list/read `lectures` and `quizzes` belonging to their enrolled `cohortId` where `isPublished == true`.
5. **Server-Enforced Quiz Window**: A student can create a `quizSubmissions/{submissionId}` only when `request.time >= quiz.openTimestamp && request.time <= quiz.closeTimestamp`, the quiz belongs to the student's active cohort, and `submittedAt == request.time`. Submissions are immutable for students after creation.
6. **Strict Schema & Bounds**: All strings have explicit `.size()` caps, IDs match `^[a-zA-Z0-9_\-]+$`, arrays (`materials`, `questions`, `answers`) have bounded sizes and element type checks, and no extra shadow fields are permitted (`hasOnly()`).
7. **Push Token Isolation & Server-Only Dispatch Logs**: `/pushSubscriptions/{subscriptionId}` tokens can only be read, created, updated, or deleted by their owning `uid` (active student matching their cohort, or admin). `/notificationLogs/{logId}` cannot be written from client SDKs (`allow write: if false`).
8. **Cross-Device Sync State Isolation**: `/userStates/{userId}` can only be read (`get`), created, updated, or deleted by `request.auth.uid == userId`, with `allow list: if false` and bounded schema limits.

## 2. The "Dirty Dozen" Adversarial Payloads (Expected: PERMISSION_DENIED)
1. **Unverified Email Spoof**: User with `email: "mustafa.social.try@gmail.com"` and `email_verified: false` tries to create a cohort.
2. **Privilege Escalation on Student Signup**: Student creates `/students/{uid}` with extra field `isAdmin: true` or `role: "admin"`.
3. **Self-Creation of Admin Doc**: Student creates `/admins/{uid}` claiming admin role.
4. **Cross-Student PII Read**: Student A tries to `get` `/students/{studentB_uid}` or `list` `/students` without being admin.
5. **Cross-Cohort Lecture Scrape**: Active Student in `cohort-1` tries to `list` `/lectures` with `where('cohortId', '==', 'cohort-2')`.
6. **Unpublished Lecture Access**: Active Student tries to `get` a lecture in their cohort where `isPublished == false`.
7. **Quiz Submission Before Open Time**: Student submits to `/quizSubmissions/q1_uid` when `request.time < quiz.openTimestamp`.
8. **Quiz Submission After Close Time**: Student submits to `/quizSubmissions/q1_uid` when `request.time > quiz.closeTimestamp`.
9. **Grade Tampering (Post-Submit Update)**: Student tries to `update` their existing `/quizSubmissions/q1_uid` to change `score` from `60` to `100`.
10. **Orphaned Lecture Creation**: Admin tries to create a lecture with non-existent `cohortId: "fake-cohort-999"`.
11. **Path ID Poisoning**: Attacker tries to create `/students/invalid..id/..` or a 500-char document ID.
12. **Timestamp Forgery**: Student tries to create `/quizSubmissions/q1_uid` with a backdated `submittedAt` timestamp different from `request.time`.
13. **Cross-User Push Token Theft / Forgery**: Student A tries to read/delete Student B's `/pushSubscriptions/{id}`, register a token for `cohort-2`, or write to `/notificationLogs/{id}`.
14. **Cross-User Sync State Hijack**: Student A tries to read or overwrite Student B's `/userStates/student-b` or `list` `/userStates`.
