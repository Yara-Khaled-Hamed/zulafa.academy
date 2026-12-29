import type { Timestamp } from 'firebase/firestore';

export const SUBJECT_OPTIONS = [
  'الفقه',
  'العقيدة',
  'الحديث',
  'التزكية',
  'الأربعون النووية',
  'علوم القرآن',
  'التفسير',
  'أصول الفقه',
  'مدخل لأصول الفقه وقواعده',
  'النحو',
  'المنظومة البيقونية',
  'أصول الدعوة',
  'شبهات وردود',
  'مادة المنهج',
] as const;

export type SubjectName = (typeof SUBJECT_OPTIONS)[number];

export type AdminRole = 'primary' | 'supervisor';

export interface AdminRecord {
  id: string;
  uid: string;
  email: string;
  name: string;
  passwordHash?: string;
  role?: AdminRole;
  assignedRangeStart?: number;
  assignedRangeEnd?: number;
  assignedCohortId?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface AdminEmailEntry {
  id: string;
  email: string;
  name?: string;
  note: string;
  passwordHash?: string;
  role?: AdminRole;
  assignedRangeStart?: number;
  assignedRangeEnd?: number;
  assignedCohortId?: string;
  addedBy: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface AcademySocialSettings {
  facebookUrl?: string;
  youtubeUrl?: string;
  updatedBy?: string;
  updatedAt?: Timestamp;
}

export type MaterialType = 'pdf' | 'slides' | 'audio' | 'notes';

export interface LectureMaterial {
  title: string;
  type: MaterialType;
  url: string;
}

export interface Cohort {
  id: string;
  name: string;
  description: string;
  termLabel: string;
  levels?: string[];
  isActive: boolean;
  requiresCode: boolean;
  accessCodeHash: string;
  createdBy: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface StudentProfile {
  id: string;
  uid: string;
  fullName: string;
  email: string;
  phone?: string;
  studentNumber?: number;
  cohortId: string;
  cohortName: string;
  pinHash: string;
  mustChangePassword?: boolean;
  status: 'active' | 'suspended';
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface PreEnrolledStudent {
  id: string;
  email: string;
  fullName: string;
  phone?: string;
  studentNumber?: number;
  cohortId: string;
  cohortName: string;
  defaultPinHash: string;
  mustChangePassword: boolean;
  status: 'pending' | 'claimed';
  importedBy: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface Lecture {
  id: string;
  cohortId: string;
  levelName?: string;
  title: string;
  subject: SubjectName;
  lecturerName: string;
  orderIndex: number;
  releaseAt: string;
  releaseTimestamp?: Timestamp;
  durationMinutes: number;
  videoUrl: string;
  audioUrl?: string;
  summary: string;
  materials: LectureMaterial[];
  isPublished: boolean;
  notifyStudents?: boolean;
  createdBy: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface QuizQuestion {
  prompt: string;
  options: string[];
  correctIndex: number;
}

export interface Quiz {
  id: string;
  cohortId: string;
  lectureId: string;
  lectureTitle: string;
  title: string;
  instructions: string;
  openAt: string;
  closeAt: string;
  openTimestamp?: Timestamp;
  closeTimestamp?: Timestamp;
  durationMinutes: number;
  passingScore: number;
  questions: QuizQuestion[];
  externalUrl?: string;
  isPublished: boolean;
  notifyStudents?: boolean;
  createdBy: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface QuizSubmission {
  id: string;
  quizId: string;
  lectureId: string;
  cohortId: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  studentNumber?: number;
  answers: number[];
  score: number;
  correctCount: number;
  totalQuestions: number;
  submittedAt?: Timestamp;
}

export interface LevelScheduleSlot {
  day: string;
  label: string;
  time?: string;
}

export interface LevelWeeklySchedule {
  lectureItems: LevelScheduleSlot[];
  quizItems: LevelScheduleSlot[];
}

export type CohortLevelSchedulesMap = Record<string, LevelWeeklySchedule>;

export interface PushSubscriptionRecord {
  id: string;
  uid: string;
  cohortId: string;
  token: string;
  platform: 'web' | 'ios-pwa' | 'android-pwa';
  enabled: boolean;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface CohortNotificationConfig {
  ntfyTopic?: string;
  telegramChatId?: string;
  telegramInviteUrl?: string;
}

export interface AcademyAnnouncement {
  id: string;
  cohortId: string;
  title: string;
  body: string;
  url: string;
  createdAt: string;
}

export interface CohortNotificationMeta {
  config: CohortNotificationConfig;
  announcements: AcademyAnnouncement[];
  sentRefs?: string[];
}

export interface AppNotificationItem {
  id: string;
  pushTag?: string;
  kind: 'lecture' | 'quiz' | 'announcement';
  title: string;
  body: string;
  url: string;
  timestampMs: number;
}

export interface UserSyncState {
  uid: string;
  lastSection: 'lectures' | 'quizzes' | 'grades' | 'admin';
  lastSubject: string;
  lastLectureId: string;
  lastQuizId: string;
  lastCohortId: string;
  lastCourseLectureId: string;
  supervisorCohortId: string;
  navUpdatedAt: number;
  completedLectures: Record<string, number>;
  mediaPositions: Record<string, number>;
  mediaUpdatedAt: Record<string, number>;
  seenNotificationIds: string[];
  activeQuizId?: string;
  activeQuizAnswers?: number[];
  activeQuizStartedAtMs?: number;
  lastDeviceId: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export const FIELD_LIMITS = {
  idPattern: /^[a-zA-Z0-9_-]+$/,
  maxIdLength: 128,
  cohortNameMax: 120,
  cohortDescMax: 600,
  termLabelMax: 80,
  studentNameMax: 100,
  phoneMax: 40,
  emailMax: 160,
  lectureTitleMax: 160,
  lecturerNameMax: 100,
  videoUrlMax: 500,
  summaryMax: 4000,
  maxMaterials: 10,
  materialTitleMax: 120,
  materialUrlMax: 500,
  quizTitleMax: 160,
  quizInstructionsMax: 1000,
  externalQuizUrlMax: 500,
  socialUrlMax: 500,
  maxQuestions: 25,
  questionPromptMax: 500,
  maxStudentNumber: 100000,
} as const;
