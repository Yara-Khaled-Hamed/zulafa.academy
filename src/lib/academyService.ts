import {
  collection,
  deleteDoc,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from 'firebase/firestore';
import {
  auth,
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
  handleFirestoreError,
  OperationType,
  sha256Hex,
} from './firebase';
import { invalidateCohortCatalog } from './offlineMedia';
import { sanitizeEmailInput } from './scheduleUtils';
import {
  FIELD_LIMITS,
  type AdminEmailEntry,
  type AdminRecord,
  type Cohort,
  type Lecture,
  type LectureMaterial,
  type PreEnrolledStudent,
  type Quiz,
  type QuizQuestion,
  type QuizSubmission,
  type StudentProfile,
  type SubjectName,
} from '../types/academy';

function clampString(val: string, max: number): string {
  return val.trim().slice(0, max);
}

function clampPhone(val?: string): string {
  return (val || '').trim().slice(0, FIELD_LIMITS.phoneMax);
}

export function isPermissionDeniedError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  const code = ((error as { code?: string })?.code || '').toLowerCase();
  return (
    code.includes('permission-denied') ||
    msg.includes('missing or insufficient permissions') ||
    msg.includes('permission-denied') ||
    msg.includes('permission_denied')
  );
}

export function isQuotaExceededError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  const code = ((error as { code?: string })?.code || '').toLowerCase();
  return (
    code.includes('resource-exhausted') ||
    msg.includes('resource-exhausted') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota exceeded') ||
    msg.includes('quota_exceeded')
  );
}

export function isTransientFirestoreError(error: unknown): boolean {
  if (isPermissionDeniedError(error) || isQuotaExceededError(error)) {
    return false;
  }
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  const code = ((error as { code?: string })?.code || '').toLowerCase();
  return (
    code.includes('unavailable') ||
    code.includes('deadline-exceeded') ||
    code.includes('aborted') ||
    code.includes('internal') ||
    msg.includes('unavailable') ||
    msg.includes('deadline-exceeded') ||
    msg.includes('failed to fetch') ||
    msg.includes('network') ||
    msg.includes('timeout')
  );
}

export function getFriendlyFirestoreErrorMessage(error: unknown, fallback: string): string {
  if (isQuotaExceededError(error)) {
    return 'تشهد المنصة ضغطاً كبيراً حالياً وتم بلوغ الحد اليومي المؤقت للطلبات. يرجى المحاولة لاحقاً.';
  }
  if (isPermissionDeniedError(error)) {
    return 'تعذر إتمام الطلب: قد تكون صلاحية الإجراء منتهية أو تم التنفيذ مسبقاً.';
  }
  if (isTransientFirestoreError(error)) {
    return 'تعذر الاتصال بالخادم حالياً بسبب ضغط الشبكة أو ضعف الإنترنت. يرجى المحاولة مرة أخرى.';
  }
  return fallback;
}

async function withFirestoreRetry<T>(operation: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt >= maxRetries || !isTransientFirestoreError(error)) {
        throw error;
      }
      const backoffMs = 250 * 2 ** attempt + Math.floor(Math.random() * 350);
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }
  throw lastError;
}

// --- In-Memory Request Deduplication & Short TTL Cache ---
const memoryCache = new Map<string, { value: unknown; expiresAt: number }>();
const inFlightReads = new Map<string, Promise<unknown>>();

const MEMORY_CACHE_SHORT_MS = 60_000;
const MEMORY_CACHE_CATALOG_MS = 3 * 60_000;

async function cachedRead<T>(
  key: string,
  ttlMs: number,
  fetcher: () => Promise<T>,
  forceRefresh = false
): Promise<T> {
  if (!forceRefresh) {
    const cached = memoryCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value as T;
    }
  }

  const inflight = inFlightReads.get(key);
  if (inflight) {
    return inflight as Promise<T>;
  }

  const promise = (async () => {
    const result = await fetcher();
    memoryCache.set(key, { value: result, expiresAt: Date.now() + ttlMs });
    return result;
  })();

  inFlightReads.set(key, promise);
  try {
    return await promise;
  } finally {
    inFlightReads.delete(key);
  }
}

function invalidateMemoryPrefix(prefix: string): void {
  for (const key of Array.from(memoryCache.keys())) {
    if (key.startsWith(prefix)) {
      memoryCache.delete(key);
    }
  }
}

export function clearAcademyMemoryCache(): void {
  memoryCache.clear();
  inFlightReads.clear();
}

async function fetchAllCollectionDocsPaginated<T>(
  collectionName: string,
  pageSize = 1500,
  maxDocs = 25000
): Promise<Array<T & { id: string }>> {
  const results: Array<T & { id: string }> = [];
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;

  while (results.length < maxDocs) {
    const remaining = maxDocs - results.length;
    const batchLimit = Math.min(pageSize, remaining);
    const q: Query<DocumentData> = cursor
      ? query(
          collection(db, collectionName),
          orderBy(documentId()),
          startAfter(cursor),
          limit(batchLimit)
        )
      : query(collection(db, collectionName), orderBy(documentId()), limit(batchLimit));

    const snap: QuerySnapshot<DocumentData> = await withFirestoreRetry(() => getDocs(q));
    if (snap.empty) break;

    for (const d of snap.docs) {
      results.push({ id: d.id, ...(d.data() as T) });
    }

    if (snap.docs.length < batchLimit) break;
    cursor = snap.docs[snap.docs.length - 1];
  }

  return results;
}

export function extractAdminDisplayInfo(
  entry: Pick<AdminEmailEntry, 'name' | 'note'>,
  matchingAdmin?: Pick<AdminRecord, 'name'> | null
): { name: string; note: string } {
  const explicitName = (entry.name || '').trim();
  const explicitNote = (entry.note || '').trim();
  if (explicitName) {
    return { name: explicitName, note: explicitNote };
  }
  if (explicitNote.includes(' | ')) {
    const [firstPart, ...restParts] = explicitNote.split(' | ');
    const parsedName = firstPart.trim();
    const parsedNote = restParts.join(' | ').trim();
    if (parsedName) {
      return { name: parsedName, note: parsedNote };
    }
  }
  const fallbackAdminName = (matchingAdmin?.name || '').trim();
  if (fallbackAdminName && fallbackAdminName !== 'مشرف الأكاديمية') {
    return { name: fallbackAdminName, note: explicitNote };
  }
  return { name: '', note: explicitNote };
}

function packAdminNoteFallback(name: string, note: string): string {
  const cleanName = clampString(name, 70);
  const cleanNote = clampString(note, 60);
  if (cleanName && cleanNote) {
    return clampString(`${cleanName} | ${cleanNote}`, 120);
  }
  if (cleanName) {
    return clampString(`${cleanName} | `, 120);
  }
  return clampString(cleanNote, 120);
}

export interface ResolvedAdminContext {
  isAdmin: boolean;
  permissionDenied: boolean;
  passwordHash: string | null;
  adminName: string | null;
}

export async function resolveAdminContext(
  uid: string,
  email?: string | null,
  forceRefresh = false
): Promise<ResolvedAdminContext> {
  const normalizedEmail = email?.trim().toLowerCase() || '';
  return cachedRead(
    `adminCtx:${uid}:${normalizedEmail}`,
    MEMORY_CACHE_CATALOG_MS,
    async () => {
      const isBootstrapped = normalizedEmail === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();
      let permissionDenied = false;

      const [emailSnap, adminSnap] = await Promise.all([
        normalizedEmail && !isBootstrapped
          ? withFirestoreRetry(() => getDoc(doc(db, 'adminEmails', normalizedEmail))).catch((error) => {
              if (isPermissionDeniedError(error)) {
                permissionDenied = true;
              }
              return null;
            })
          : Promise.resolve(null),
        withFirestoreRetry(() => getDoc(doc(db, 'admins', uid))).catch((error) => {
          if (isPermissionDeniedError(error)) {
            permissionDenied = true;
          }
          return null;
        }),
      ]);

      const emailExists = Boolean(emailSnap && emailSnap.exists());
      const adminExists = Boolean(adminSnap && adminSnap.exists());
      const isAdmin = isBootstrapped || emailExists || adminExists;

      const emailData = emailExists ? (emailSnap!.data() as Omit<AdminEmailEntry, 'id'>) : null;
      const adminData = adminExists ? (adminSnap!.data() as Omit<AdminRecord, 'id'>) : null;

      const passwordHash = emailData?.passwordHash || adminData?.passwordHash || null;
      const displayInfo = emailData ? extractAdminDisplayInfo(emailData, adminData) : null;
      const rawAdminName = (displayInfo?.name || adminData?.name || '').trim();
      const adminName = rawAdminName && rawAdminName !== 'مشرف الأكاديمية' ? rawAdminName : null;

      return {
        isAdmin,
        permissionDenied: isAdmin ? false : permissionDenied,
        passwordHash,
        adminName,
      };
    },
    forceRefresh
  );
}

export async function checkAdminAccess(
  uid: string,
  email?: string | null
): Promise<{ isAdmin: boolean; permissionDenied: boolean }> {
  const res = await resolveAdminContext(uid, email);
  return { isAdmin: res.isAdmin, permissionDenied: res.permissionDenied };
}

export async function checkIsAdmin(uid: string, email?: string | null): Promise<boolean> {
  const res = await resolveAdminContext(uid, email);
  return res.isAdmin;
}

export async function getAdminPasswordHash(uid: string, email?: string | null): Promise<string | null> {
  const res = await resolveAdminContext(uid, email);
  return res.passwordHash;
}

export async function saveAdminOwnPassword(input: {
  uid: string;
  email: string;
  name: string;
  plainPassword: string;
}): Promise<string> {
  const normalizedEmail = input.email.trim().toLowerCase();
  const passwordHash = await sha256Hex(input.plainPassword.trim());
  const rawName = (input.name || '').trim();
  const safeName = clampString(
    rawName.length >= 2 ? rawName : 'مشرف الأكاديمية',
    FIELD_LIMITS.studentNameMax
  );
  const adminRef = doc(db, 'admins', input.uid);
  try {
    const existingAdmin = await getDoc(adminRef);
    if (existingAdmin.exists()) {
      await updateDoc(adminRef, {
        email: clampString(normalizedEmail, FIELD_LIMITS.emailMax),
        name: safeName,
        passwordHash,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(adminRef, {
        uid: input.uid,
        email: clampString(normalizedEmail, FIELD_LIMITS.emailMax),
        name: safeName,
        passwordHash,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    if (normalizedEmail !== BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()) {
      const emailRef = doc(db, 'adminEmails', normalizedEmail);
      const emailSnap = await getDoc(emailRef);
      if (emailSnap.exists()) {
        await updateDoc(emailRef, {
          passwordHash,
          updatedAt: serverTimestamp(),
        });
      }
    }
    return passwordHash;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `admins/${input.uid}`);
  }
}

export async function saveAdminDisplayName(input: {
  uid: string;
  email: string;
  name: string;
}): Promise<string> {
  const normalizedEmail = input.email.trim().toLowerCase();
  const cleanName = clampString(input.name, FIELD_LIMITS.studentNameMax);
  if (cleanName.length < 2) {
    throw new Error('يجب أن يتكون اسم المشرف من حرفين على الأقل.');
  }

  const adminRef = doc(db, 'admins', input.uid);
  try {
    const existingAdmin = await getDoc(adminRef);
    if (existingAdmin.exists()) {
      await updateDoc(adminRef, {
        email: clampString(normalizedEmail, FIELD_LIMITS.emailMax),
        name: cleanName,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(adminRef, {
        uid: input.uid,
        email: clampString(normalizedEmail, FIELD_LIMITS.emailMax),
        name: cleanName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    if (normalizedEmail !== BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()) {
      const emailRef = doc(db, 'adminEmails', normalizedEmail);
      const emailSnap = await getDoc(emailRef).catch(() => null);
      if (emailSnap && emailSnap.exists()) {
        await updateDoc(emailRef, {
          name: cleanName,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
    }
    return cleanName;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `admins/${input.uid}`);
  }
}

export async function listAdminRecords(): Promise<AdminRecord[]> {
  const path = 'admins';
  try {
    const q = query(collection(db, path), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AdminRecord, 'id'>) }));
  } catch (error) {
    if (isPermissionDeniedError(error)) return [];
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function listAdminEmails(): Promise<AdminEmailEntry[]> {
  const path = 'adminEmails';
  try {
    const q = query(collection(db, path), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AdminEmailEntry, 'id'>) }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function addAdminEmail(
  email: string,
  name: string,
  note: string,
  plainPassword: string
): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('يجب تسجيل الدخول أولاً.');
  const normalizedEmail = sanitizeEmailInput(email).toLowerCase();
  const cleanName = clampString(name, FIELD_LIMITS.studentNameMax);
  const cleanNote = clampString(note, 120);
  const passwordHash = plainPassword.trim() ? await sha256Hex(plainPassword.trim()) : '';
  const path = `adminEmails/${normalizedEmail}`;
  const docRef = doc(db, 'adminEmails', normalizedEmail);
  try {
    await setDoc(docRef, {
      email: clampString(normalizedEmail, FIELD_LIMITS.emailMax),
      ...(cleanName ? { name: cleanName } : {}),
      note: cleanNote,
      passwordHash,
      addedBy: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    if (isPermissionDeniedError(error) && cleanName) {
      try {
        await setDoc(docRef, {
          email: clampString(normalizedEmail, FIELD_LIMITS.emailMax),
          note: packAdminNoteFallback(cleanName, cleanNote),
          passwordHash,
          addedBy: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return;
      } catch (fallbackErr) {
        handleFirestoreError(fallbackErr, OperationType.CREATE, path);
      }
    }
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateAdminEmailInfo(input: {
  email: string;
  name: string;
  note: string;
  adminDocId?: string;
}): Promise<void> {
  const normalizedEmail = sanitizeEmailInput(input.email).toLowerCase();
  const cleanName = clampString(input.name, FIELD_LIMITS.studentNameMax);
  const cleanNote = clampString(input.note, 120);
  const path = `adminEmails/${normalizedEmail}`;
  const docRef = doc(db, 'adminEmails', normalizedEmail);

  try {
    await updateDoc(docRef, {
      name: cleanName,
      note: cleanNote,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    if (isPermissionDeniedError(error)) {
      try {
        await updateDoc(docRef, {
          note: packAdminNoteFallback(cleanName, cleanNote),
          updatedAt: serverTimestamp(),
        });
      } catch (fallbackErr) {
        handleFirestoreError(fallbackErr, OperationType.UPDATE, path);
      }
    } else {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }

  if (input.adminDocId && cleanName.length >= 2) {
    await updateDoc(doc(db, 'admins', input.adminDocId), {
      name: cleanName,
      updatedAt: serverTimestamp(),
    }).catch(() => {});
  }
}

export async function updateAdminEmailPassword(email: string, plainPassword: string): Promise<void> {
  const normalizedEmail = sanitizeEmailInput(email).toLowerCase();
  const passwordHash = await sha256Hex(plainPassword.trim());
  const path = `adminEmails/${normalizedEmail}`;
  try {
    await updateDoc(doc(db, 'adminEmails', normalizedEmail), {
      passwordHash,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function removeAdminEmail(email: string): Promise<void> {
  const normalizedEmail = sanitizeEmailInput(email).toLowerCase();
  const path = `adminEmails/${normalizedEmail}`;
  try {
    await deleteDoc(doc(db, 'adminEmails', normalizedEmail));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listCohorts(onlyActive = true, forceRefresh = false): Promise<Cohort[]> {
  const path = 'cohorts';
  return cachedRead(
    `cohorts:${onlyActive ? 'active' : 'all'}`,
    MEMORY_CACHE_CATALOG_MS,
    async () => {
      try {
        const q = onlyActive
          ? query(collection(db, path), where('isActive', '==', true), limit(100))
          : query(collection(db, path), limit(100));
        const snap = await withFirestoreRetry(() => getDocs(q));
        return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Cohort, 'id'>) }));
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function saveCohort(input: {
  id?: string;
  name: string;
  description: string;
  termLabel: string;
  isActive: boolean;
  requiresCode: boolean;
  plainAccessCode?: string;
  existingAccessCodeHash?: string;
}): Promise<string> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('يجب تسجيل الدخول أولاً.');

  const cohortId = input.id || `cohort_${Date.now()}`;
  const path = `cohorts/${cohortId}`;

  let accessCodeHash = input.existingAccessCodeHash || '';
  if (!input.requiresCode) {
    accessCodeHash = '';
  } else if (input.plainAccessCode && input.plainAccessCode.trim().length > 0) {
    accessCodeHash = await sha256Hex(input.plainAccessCode.trim());
  }

  try {
    if (input.id) {
      await withFirestoreRetry(() =>
        updateDoc(doc(db, 'cohorts', cohortId), {
          name: clampString(input.name, FIELD_LIMITS.cohortNameMax),
          description: clampString(input.description, FIELD_LIMITS.cohortDescMax),
          termLabel: clampString(input.termLabel, FIELD_LIMITS.termLabelMax),
          isActive: input.isActive,
          requiresCode: input.requiresCode,
          accessCodeHash,
          updatedAt: serverTimestamp(),
        })
      );
    } else {
      await withFirestoreRetry(() =>
        setDoc(doc(db, 'cohorts', cohortId), {
          name: clampString(input.name, FIELD_LIMITS.cohortNameMax),
          description: clampString(input.description, FIELD_LIMITS.cohortDescMax),
          termLabel: clampString(input.termLabel, FIELD_LIMITS.termLabelMax),
          isActive: input.isActive,
          requiresCode: input.requiresCode,
          accessCodeHash,
          createdBy: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    }
    invalidateMemoryPrefix('cohorts:');
    return cohortId;
  } catch (error) {
    handleFirestoreError(error, input.id ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteCohort(cohortId: string): Promise<void> {
  const path = `cohorts/${cohortId}`;
  try {
    await withFirestoreRetry(() => deleteDoc(doc(db, 'cohorts', cohortId)));
    invalidateMemoryPrefix('cohorts:');
    invalidateCohortCatalog(cohortId);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function getStudentProfile(
  uid: string,
  forceRefresh = false
): Promise<StudentProfile | null> {
  const path = `students/${uid}`;
  return cachedRead(
    `student:${uid}`,
    MEMORY_CACHE_SHORT_MS,
    async () => {
      try {
        const snap = await withFirestoreRetry(() => getDoc(doc(db, 'students', uid)));
        if (!snap.exists()) return null;
        return { id: snap.id, ...(snap.data() as Omit<StudentProfile, 'id'>) };
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, path);
      }
    },
    forceRefresh
  );
}

export async function createOrUpdateStudentProfile(input: {
  uid: string;
  fullName: string;
  email: string;
  phone?: string;
  cohortId: string;
  cohortName: string;
  pinPlain?: string;
  existingPinHash?: string;
  mustChangePassword?: boolean;
  isUpdate?: boolean;
}): Promise<StudentProfile> {
  const path = `students/${input.uid}`;
  const pinHash = input.pinPlain
    ? await sha256Hex(input.pinPlain)
    : input.existingPinHash || '';
  const cleanFullName = clampString(input.fullName, FIELD_LIMITS.studentNameMax);
  const cleanEmail = clampString(input.email.toLowerCase(), FIELD_LIMITS.emailMax);
  const cleanCohortName = clampString(input.cohortName, FIELD_LIMITS.cohortNameMax);
  const cleanPhone = input.phone !== undefined ? clampPhone(input.phone) : undefined;

  try {
    if (input.isUpdate) {
      const updatePayload: Record<string, unknown> = {
        fullName: cleanFullName,
        cohortId: input.cohortId,
        cohortName: cleanCohortName,
        pinHash,
        updatedAt: serverTimestamp(),
      };
      if (cleanPhone !== undefined) {
        updatePayload.phone = cleanPhone;
      }
      if (typeof input.mustChangePassword === 'boolean') {
        updatePayload.mustChangePassword = input.mustChangePassword;
      }
      await withFirestoreRetry(() => updateDoc(doc(db, 'students', input.uid), updatePayload));
    } else {
      const createPayload: Record<string, unknown> = {
        uid: input.uid,
        fullName: cleanFullName,
        email: cleanEmail,
        ...(cleanPhone ? { phone: cleanPhone } : {}),
        cohortId: input.cohortId,
        cohortName: cleanCohortName,
        pinHash,
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (input.mustChangePassword) {
        createPayload.mustChangePassword = true;
      }
      await withFirestoreRetry(() => setDoc(doc(db, 'students', input.uid), createPayload));
    }

    const nowTs = Timestamp.now();
    const cachedExisting = memoryCache.get(`student:${input.uid}`)?.value as StudentProfile | null | undefined;
    const effectivePhone =
      cleanPhone !== undefined ? cleanPhone : cachedExisting?.phone;
    const constructed: StudentProfile = {
      id: input.uid,
      uid: input.uid,
      fullName: cleanFullName,
      email: cleanEmail,
      ...(effectivePhone ? { phone: effectivePhone } : {}),
      cohortId: input.cohortId,
      cohortName: cleanCohortName,
      pinHash,
      ...(typeof input.mustChangePassword === 'boolean'
        ? { mustChangePassword: input.mustChangePassword }
        : {}),
      status: cachedExisting?.status || 'active',
      createdAt: cachedExisting?.createdAt || nowTs,
      updatedAt: nowTs,
    };
    memoryCache.set(`student:${input.uid}`, {
      value: constructed,
      expiresAt: Date.now() + MEMORY_CACHE_SHORT_MS,
    });
    invalidateMemoryPrefix('studentsList:');
    return constructed;
  } catch (error) {
    handleFirestoreError(error, input.isUpdate ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function updateStudentOwnAccount(input: {
  uid: string;
  fullName: string;
  phone?: string;
  newPinPlain?: string;
  clearMustChangePassword?: boolean;
  currentProfile?: StudentProfile | null;
}): Promise<StudentProfile> {
  const path = `students/${input.uid}`;
  const cleanName = clampString(input.fullName, FIELD_LIMITS.studentNameMax);
  const cleanPhone = input.phone !== undefined ? clampPhone(input.phone) : undefined;
  try {
    const payload: Record<string, unknown> = {
      fullName: cleanName,
      updatedAt: serverTimestamp(),
    };
    if (cleanPhone !== undefined) {
      payload.phone = cleanPhone;
    }
    if (input.clearMustChangePassword) {
      payload.mustChangePassword = false;
    }
    let nextPinHash: string | undefined;
    if (input.newPinPlain && input.newPinPlain.trim()) {
      nextPinHash = await sha256Hex(input.newPinPlain.trim());
      payload.pinHash = nextPinHash;
    }
    await withFirestoreRetry(() => updateDoc(doc(db, 'students', input.uid), payload));

    const baseProfile =
      input.currentProfile ||
      ((memoryCache.get(`student:${input.uid}`)?.value as StudentProfile | null | undefined) ?? null);

    if (baseProfile) {
      const updatedProfile: StudentProfile = {
        ...baseProfile,
        fullName: cleanName,
        ...(cleanPhone !== undefined ? { phone: cleanPhone } : {}),
        ...(nextPinHash ? { pinHash: nextPinHash } : {}),
        ...(input.clearMustChangePassword ? { mustChangePassword: false } : {}),
        updatedAt: Timestamp.now(),
      };
      memoryCache.set(`student:${input.uid}`, {
        value: updatedProfile,
        expiresAt: Date.now() + MEMORY_CACHE_SHORT_MS,
      });
      return updatedProfile;
    }

    const fresh = await getStudentProfile(input.uid, true);
    if (!fresh) throw new Error('تعذر تحديث بيانات الطالب.');
    return fresh;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function getPreEnrolledStudent(email: string): Promise<PreEnrolledStudent | null> {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) return null;
  const path = `preEnrolledStudents/${normalizedEmail}`;
  try {
    const snap = await withFirestoreRetry(() =>
      getDoc(doc(db, 'preEnrolledStudents', normalizedEmail))
    );
    if (!snap.exists()) return null;
    return { id: snap.id, ...(snap.data() as Omit<PreEnrolledStudent, 'id'>) };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function markPreEnrolledClaimed(email: string): Promise<void> {
  const normalizedEmail = email.trim().toLowerCase();
  const path = `preEnrolledStudents/${normalizedEmail}`;
  try {
    await withFirestoreRetry(() =>
      updateDoc(doc(db, 'preEnrolledStudents', normalizedEmail), {
        status: 'claimed',
        updatedAt: serverTimestamp(),
      })
    );
    invalidateMemoryPrefix('preEnrolled:');
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function listPreEnrolledStudents(
  forceRefresh = false
): Promise<PreEnrolledStudent[]> {
  const path = 'preEnrolledStudents';
  return cachedRead(
    'preEnrolled:all',
    MEMORY_CACHE_SHORT_MS,
    async () => {
      try {
        return await fetchAllCollectionDocsPaginated<Omit<PreEnrolledStudent, 'id'>>(path, 1500);
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function deletePreEnrolledStudent(emailId: string): Promise<void> {
  const path = `preEnrolledStudents/${emailId}`;
  try {
    await withFirestoreRetry(() => deleteDoc(doc(db, 'preEnrolledStudents', emailId)));
    invalidateMemoryPrefix('preEnrolled:');
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function deleteStudentRecord(input: {
  studentDocId?: string;
  preEnrolledId?: string;
}): Promise<void> {
  const studentDocId = input.studentDocId;
  if (studentDocId) {
    const path = `students/${studentDocId}`;
    try {
      await withFirestoreRetry(() => deleteDoc(doc(db, 'students', studentDocId)));
      memoryCache.delete(`student:${studentDocId}`);
      invalidateMemoryPrefix('studentsList:');
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }
  const preEnrolledId = input.preEnrolledId;
  if (preEnrolledId) {
    const path = `preEnrolledStudents/${preEnrolledId}`;
    try {
      await withFirestoreRetry(() => deleteDoc(doc(db, 'preEnrolledStudents', preEnrolledId)));
      invalidateMemoryPrefix('preEnrolled:');
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }
}

export async function bulkImportPreEnrolledStudents(input: {
  cohortId: string;
  cohortName: string;
  mustChangePassword?: boolean;
  rows: Array<{ fullName: string; email: string; phone?: string; password?: string; mustChangePassword?: boolean }>;
}): Promise<{ importedCount: number; skippedCount: number }> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('يجب تسجيل الدخول كمشرف أولاً.');

  const emailPattern = /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/;
  const defaultPinHash = await sha256Hex('123456');

  const uniqueMap = new Map<
    string,
    { fullName: string; email: string; phone?: string; password?: string; mustChangePassword?: boolean }
  >();
  let skippedCount = 0;

  for (const row of input.rows) {
    const cleanEmail = sanitizeEmailInput(row.email).toLowerCase();
    const cleanName = clampString(row.fullName, FIELD_LIMITS.studentNameMax);
    const cleanPhone = clampPhone(row.phone);
    const cleanPass = row.password?.trim() || '';
    if (!emailPattern.test(cleanEmail) || cleanName.length < 2) {
      skippedCount += 1;
      continue;
    }
    uniqueMap.set(cleanEmail, {
      fullName: cleanName,
      email: cleanEmail,
      phone: cleanPhone || undefined,
      password: cleanPass.length >= 6 ? cleanPass : undefined,
      mustChangePassword: row.mustChangePassword,
    });
  }

  const validRows = Array.from(uniqueMap.values());
  const chunkSize = 200;

  try {
    for (let i = 0; i < validRows.length; i += chunkSize) {
      const slice = validRows.slice(i, i + chunkSize);
      const hashedRows = await Promise.all(
        slice.map(async (entry) => {
          const pinHash = entry.password ? await sha256Hex(entry.password) : defaultPinHash;
          const requiresChange =
            typeof entry.mustChangePassword === 'boolean'
              ? entry.mustChangePassword
              : typeof input.mustChangePassword === 'boolean'
              ? input.mustChangePassword
              : !entry.password || entry.password === '123456';
          return { ...entry, pinHash, requiresChange };
        })
      );

      const batch = writeBatch(db);
      for (const entry of hashedRows) {
        batch.set(doc(db, 'preEnrolledStudents', entry.email), {
          email: entry.email,
          fullName: entry.fullName,
          ...(entry.phone ? { phone: entry.phone } : {}),
          cohortId: input.cohortId,
          cohortName: clampString(input.cohortName, FIELD_LIMITS.cohortNameMax),
          defaultPinHash: entry.pinHash,
          mustChangePassword: entry.requiresChange,
          status: 'pending',
          importedBy: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await withFirestoreRetry(() => batch.commit());
    }
    invalidateMemoryPrefix('preEnrolled:');
    return { importedCount: validRows.length, skippedCount };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'preEnrolledStudents/bulk');
  }
}

export async function listAllStudents(
  cohortId?: string,
  forceRefresh = false
): Promise<StudentProfile[]> {
  const path = 'students';
  return cachedRead(
    `studentsList:${cohortId || 'all'}`,
    MEMORY_CACHE_SHORT_MS,
    async () => {
      try {
        if (cohortId) {
          const q = query(collection(db, path), where('cohortId', '==', cohortId), limit(5000));
          const snap = await withFirestoreRetry(() => getDocs(q));
          return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<StudentProfile, 'id'>) }));
        }
        return await fetchAllCollectionDocsPaginated<Omit<StudentProfile, 'id'>>(path, 1500);
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function updateStudentStatus(
  studentId: string,
  status: 'active' | 'suspended'
): Promise<void> {
  const path = `students/${studentId}`;
  try {
    await withFirestoreRetry(() =>
      updateDoc(doc(db, 'students', studentId), {
        status,
        updatedAt: serverTimestamp(),
      })
    );
    memoryCache.delete(`student:${studentId}`);
    invalidateMemoryPrefix('studentsList:');
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateStudentProfileAdmin(input: {
  studentDocId?: string;
  preEnrolledId?: string;
  fullName: string;
  phone?: string;
  cohortId: string;
  cohortName: string;
}): Promise<void> {
  const safeName = clampString(input.fullName, FIELD_LIMITS.studentNameMax);
  const safeCohortName = clampString(input.cohortName, FIELD_LIMITS.cohortNameMax);
  const safePhone = input.phone !== undefined ? clampPhone(input.phone) : undefined;
  if (safeName.length < 2) {
    throw new Error('يجب أن يتكون اسم الطالب من حرفين على الأقل.');
  }

  if (input.studentDocId) {
    const path = `students/${input.studentDocId}`;
    try {
      await withFirestoreRetry(() =>
        updateDoc(doc(db, 'students', input.studentDocId!), {
          fullName: safeName,
          ...(safePhone !== undefined ? { phone: safePhone } : {}),
          cohortId: input.cohortId,
          cohortName: safeCohortName,
          updatedAt: serverTimestamp(),
        })
      );
      memoryCache.delete(`student:${input.studentDocId}`);
      invalidateMemoryPrefix('studentsList:');
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }

  if (input.preEnrolledId) {
    const path = `preEnrolledStudents/${input.preEnrolledId}`;
    try {
      await withFirestoreRetry(() =>
        updateDoc(doc(db, 'preEnrolledStudents', input.preEnrolledId!), {
          fullName: safeName,
          ...(safePhone !== undefined ? { phone: safePhone } : {}),
          cohortId: input.cohortId,
          cohortName: safeCohortName,
          updatedAt: serverTimestamp(),
        })
      );
      invalidateMemoryPrefix('preEnrolled:');
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }
}

export async function resetPreEnrolledStudentPassword(input: {
  preEnrolledId: string;
  plainPassword: string;
  mustChangePassword: boolean;
}): Promise<void> {
  const cleanPass = input.plainPassword.trim();
  if (cleanPass.length < 6) {
    throw new Error('يجب أن تتكون كلمة المرور من 6 خانات على الأقل.');
  }
  const defaultPinHash = await sha256Hex(cleanPass);
  const path = `preEnrolledStudents/${input.preEnrolledId}`;
  try {
    await withFirestoreRetry(() =>
      updateDoc(doc(db, 'preEnrolledStudents', input.preEnrolledId), {
        defaultPinHash,
        mustChangePassword: input.mustChangePassword,
        updatedAt: serverTimestamp(),
      })
    );
    invalidateMemoryPrefix('preEnrolled:');
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function flagStudentMustChangePassword(
  studentId: string,
  mustChangePassword: boolean
): Promise<void> {
  const path = `students/${studentId}`;
  try {
    await withFirestoreRetry(() =>
      updateDoc(doc(db, 'students', studentId), {
        mustChangePassword,
        updatedAt: serverTimestamp(),
      })
    );
    memoryCache.delete(`student:${studentId}`);
    invalidateMemoryPrefix('studentsList:');
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function listLecturesForCohort(
  cohortId: string,
  includeUnpublished = false,
  forceRefresh = false
): Promise<Lecture[]> {
  const path = 'lectures';
  return cachedRead(
    `lectures:cohort:${cohortId}:${includeUnpublished ? 'all' : 'pub'}`,
    MEMORY_CACHE_CATALOG_MS,
    async () => {
      try {
        const q = includeUnpublished
          ? query(collection(db, path), where('cohortId', '==', cohortId), limit(1000))
          : query(
              collection(db, path),
              where('cohortId', '==', cohortId),
              where('isPublished', '==', true),
              limit(1000)
            );
        const snap = await withFirestoreRetry(() => getDocs(q));
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Lecture, 'id'>) }));
        return list.sort((a, b) => a.orderIndex - b.orderIndex);
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function listAllLectures(forceRefresh = false): Promise<Lecture[]> {
  const path = 'lectures';
  return cachedRead(
    'lectures:all',
    MEMORY_CACHE_CATALOG_MS,
    async () => {
      try {
        const list = await fetchAllCollectionDocsPaginated<Omit<Lecture, 'id'>>(path, 1500);
        return list.sort((a, b) => a.orderIndex - b.orderIndex);
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function saveLecture(input: {
  id?: string;
  cohortId: string;
  title: string;
  subject: SubjectName;
  lecturerName: string;
  orderIndex: number;
  releaseAt: string;
  durationMinutes: number;
  videoUrl: string;
  audioUrl?: string;
  summary: string;
  materials: LectureMaterial[];
  isPublished: boolean;
}): Promise<string> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('يجب تسجيل الدخول أولاً.');

  const lectureId = input.id || `lec_${Date.now()}`;
  const path = `lectures/${lectureId}`;
  const releaseDate = new Date(input.releaseAt);
  const releaseTimestamp = Timestamp.fromDate(
    Number.isNaN(releaseDate.getTime()) ? new Date() : releaseDate
  );

  const sanitizedMaterials = input.materials
    .slice(0, FIELD_LIMITS.maxMaterials)
    .filter((m) => m.title.trim() && m.url.trim())
    .map((m) => ({
      title: clampString(m.title, FIELD_LIMITS.materialTitleMax),
      type: m.type,
      url: clampString(m.url, FIELD_LIMITS.materialUrlMax),
    }));

  const safeAudioUrl = clampString(input.audioUrl || '', FIELD_LIMITS.videoUrlMax);

  try {
    if (input.id) {
      await updateDoc(doc(db, 'lectures', lectureId), {
        cohortId: input.cohortId,
        title: clampString(input.title, FIELD_LIMITS.lectureTitleMax),
        subject: input.subject,
        lecturerName: clampString(input.lecturerName, FIELD_LIMITS.lecturerNameMax),
        orderIndex: Math.max(0, Math.min(500, Math.round(input.orderIndex))),
        releaseAt: releaseDate.toISOString(),
        releaseTimestamp,
        durationMinutes: Math.max(1, Math.min(600, Math.round(input.durationMinutes))),
        videoUrl: clampString(input.videoUrl, FIELD_LIMITS.videoUrlMax),
        audioUrl: safeAudioUrl,
        summary: clampString(input.summary, FIELD_LIMITS.summaryMax),
        materials: sanitizedMaterials,
        isPublished: input.isPublished,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, 'lectures', lectureId), {
        cohortId: input.cohortId,
        title: clampString(input.title, FIELD_LIMITS.lectureTitleMax),
        subject: input.subject,
        lecturerName: clampString(input.lecturerName, FIELD_LIMITS.lecturerNameMax),
        orderIndex: Math.max(0, Math.min(500, Math.round(input.orderIndex))),
        releaseAt: releaseDate.toISOString(),
        releaseTimestamp,
        durationMinutes: Math.max(1, Math.min(600, Math.round(input.durationMinutes))),
        videoUrl: clampString(input.videoUrl, FIELD_LIMITS.videoUrlMax),
        audioUrl: safeAudioUrl,
        summary: clampString(input.summary, FIELD_LIMITS.summaryMax),
        materials: sanitizedMaterials,
        isPublished: input.isPublished,
        createdBy: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    invalidateMemoryPrefix('lectures:');
    invalidateCohortCatalog(input.cohortId);
    return lectureId;
  } catch (error) {
    handleFirestoreError(error, input.id ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function bulkImportLectures(input: {
  cohortId: string;
  rows: Array<{
    title: string;
    subject: SubjectName;
    lecturerName: string;
    orderIndex: number;
    releaseAt: string;
    durationMinutes: number;
    videoUrl: string;
    audioUrl: string;
    summary: string;
    materials: LectureMaterial[];
    isPublished: boolean;
  }>;
}): Promise<{ importedCount: number }> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('يجب تسجيل الدخول أولاً.');
  if (!input.cohortId || input.rows.length === 0) {
    return { importedCount: 0 };
  }

  const chunkSize = 200;
  const baseStamp = Date.now();
  let totalImported = 0;

  try {
    for (let i = 0; i < input.rows.length; i += chunkSize) {
      const slice = input.rows.slice(i, i + chunkSize);
      const batch = writeBatch(db);

      slice.forEach((row, offset) => {
        const globalIdx = i + offset;
        const lectureId = `lec_${baseStamp}_${globalIdx}`;
        const parsedDate = new Date(row.releaseAt);
        const safeDate = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;
        const releaseTimestamp = Timestamp.fromDate(safeDate);
        const cleanTitle = clampString(row.title, FIELD_LIMITS.lectureTitleMax);
        const rawLecturer = row.lecturerName.trim();
        const cleanLecturer = clampString(
          rawLecturer.length >= 2 ? rawLecturer : 'الشيخ المحاضر',
          FIELD_LIMITS.lecturerNameMax
        );
        const sanitizedMaterials = row.materials
          .slice(0, FIELD_LIMITS.maxMaterials)
          .filter((m) => m.title.trim() && m.url.trim())
          .map((m) => ({
            title: clampString(m.title, FIELD_LIMITS.materialTitleMax),
            type: m.type,
            url: clampString(m.url, FIELD_LIMITS.materialUrlMax),
          }));

        batch.set(doc(db, 'lectures', lectureId), {
          cohortId: input.cohortId,
          title: cleanTitle,
          subject: row.subject,
          lecturerName: cleanLecturer,
          orderIndex: Math.max(0, Math.min(500, Math.round(row.orderIndex))),
          releaseAt: safeDate.toISOString(),
          releaseTimestamp,
          durationMinutes: Math.max(1, Math.min(600, Math.round(row.durationMinutes || 45))),
          videoUrl: clampString(row.videoUrl || '', FIELD_LIMITS.videoUrlMax),
          audioUrl: clampString(row.audioUrl || '', FIELD_LIMITS.videoUrlMax),
          summary: clampString(row.summary || '', FIELD_LIMITS.summaryMax),
          materials: sanitizedMaterials,
          isPublished: row.isPublished,
          createdBy: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });

      await withFirestoreRetry(() => batch.commit());
      totalImported += slice.length;
    }

    invalidateMemoryPrefix('lectures:');
    invalidateCohortCatalog(input.cohortId);
    return { importedCount: totalImported };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'lectures/bulk');
  }
}

export async function deleteLecture(lectureId: string): Promise<void> {
  const path = `lectures/${lectureId}`;
  try {
    await withFirestoreRetry(() => deleteDoc(doc(db, 'lectures', lectureId)));
    invalidateMemoryPrefix('lectures:');
    invalidateCohortCatalog();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listQuizzesForCohort(
  cohortId: string,
  includeUnpublished = false,
  forceRefresh = false
): Promise<Quiz[]> {
  const path = 'quizzes';
  return cachedRead(
    `quizzes:cohort:${cohortId}:${includeUnpublished ? 'all' : 'pub'}`,
    MEMORY_CACHE_CATALOG_MS,
    async () => {
      try {
        const q = includeUnpublished
          ? query(collection(db, path), where('cohortId', '==', cohortId), limit(1000))
          : query(
              collection(db, path),
              where('cohortId', '==', cohortId),
              where('isPublished', '==', true),
              limit(1000)
            );
        const snap = await withFirestoreRetry(() => getDocs(q));
        return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Quiz, 'id'>) }));
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function listAllQuizzes(forceRefresh = false): Promise<Quiz[]> {
  const path = 'quizzes';
  return cachedRead(
    'quizzes:all',
    MEMORY_CACHE_CATALOG_MS,
    async () => {
      try {
        return await fetchAllCollectionDocsPaginated<Omit<Quiz, 'id'>>(path, 1500);
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function saveQuiz(input: {
  id?: string;
  cohortId: string;
  lectureId: string;
  lectureTitle: string;
  title: string;
  instructions: string;
  openAt: string;
  closeAt: string;
  durationMinutes: number;
  passingScore: number;
  questions: QuizQuestion[];
  isPublished: boolean;
}): Promise<string> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('يجب تسجيل الدخول أولاً.');

  const quizId = input.id || `quiz_${Date.now()}`;
  const path = `quizzes/${quizId}`;
  const openDate = new Date(input.openAt);
  const closeDate = new Date(input.closeAt);
  if (closeDate.getTime() <= openDate.getTime()) {
    throw new Error('يجب أن يكون موعد إغلاق الاختبار بعد موعد الفتح.');
  }

  const sanitizedQuestions = input.questions
    .slice(0, FIELD_LIMITS.maxQuestions)
    .map((q) => ({
      prompt: clampString(q.prompt, FIELD_LIMITS.questionPromptMax),
      options: q.options.slice(0, 6).map((opt) => clampString(opt, 200)),
      correctIndex: Math.max(0, Math.min(q.options.length - 1, Math.round(q.correctIndex))),
    }));

  try {
    if (input.id) {
      await updateDoc(doc(db, 'quizzes', quizId), {
        cohortId: input.cohortId,
        lectureId: input.lectureId,
        lectureTitle: clampString(input.lectureTitle, FIELD_LIMITS.lectureTitleMax),
        title: clampString(input.title, FIELD_LIMITS.quizTitleMax),
        instructions: clampString(input.instructions, FIELD_LIMITS.quizInstructionsMax),
        openAt: openDate.toISOString(),
        closeAt: closeDate.toISOString(),
        openTimestamp: Timestamp.fromDate(openDate),
        closeTimestamp: Timestamp.fromDate(closeDate),
        durationMinutes: Math.max(1, Math.min(300, Math.round(input.durationMinutes))),
        passingScore: Math.max(0, Math.min(100, Math.round(input.passingScore))),
        questions: sanitizedQuestions,
        isPublished: input.isPublished,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, 'quizzes', quizId), {
        cohortId: input.cohortId,
        lectureId: input.lectureId,
        lectureTitle: clampString(input.lectureTitle, FIELD_LIMITS.lectureTitleMax),
        title: clampString(input.title, FIELD_LIMITS.quizTitleMax),
        instructions: clampString(input.instructions, FIELD_LIMITS.quizInstructionsMax),
        openAt: openDate.toISOString(),
        closeAt: closeDate.toISOString(),
        openTimestamp: Timestamp.fromDate(openDate),
        closeTimestamp: Timestamp.fromDate(closeDate),
        durationMinutes: Math.max(1, Math.min(300, Math.round(input.durationMinutes))),
        passingScore: Math.max(0, Math.min(100, Math.round(input.passingScore))),
        questions: sanitizedQuestions,
        isPublished: input.isPublished,
        createdBy: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    invalidateMemoryPrefix('quizzes:');
    invalidateCohortCatalog(input.cohortId);
    return quizId;
  } catch (error) {
    handleFirestoreError(error, input.id ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteQuiz(quizId: string): Promise<void> {
  const path = `quizzes/${quizId}`;
  try {
    await withFirestoreRetry(() => deleteDoc(doc(db, 'quizzes', quizId)));
    invalidateMemoryPrefix('quizzes:');
    invalidateCohortCatalog();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listSubmissionsForStudent(
  uid: string,
  forceRefresh = false
): Promise<QuizSubmission[]> {
  const path = 'quizSubmissions';
  return cachedRead(
    `submissions:student:${uid}`,
    MEMORY_CACHE_SHORT_MS,
    async () => {
      try {
        const q = query(collection(db, path), where('studentId', '==', uid), limit(500));
        const snap = await withFirestoreRetry(() => getDocs(q));
        return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<QuizSubmission, 'id'>) }));
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function listAllSubmissions(
  cohortId?: string,
  forceRefresh = false
): Promise<QuizSubmission[]> {
  const path = 'quizSubmissions';
  return cachedRead(
    `submissions:all:${cohortId || 'all'}`,
    MEMORY_CACHE_SHORT_MS,
    async () => {
      try {
        if (cohortId) {
          const q = query(collection(db, path), where('cohortId', '==', cohortId), limit(15000));
          const snap = await withFirestoreRetry(() => getDocs(q));
          return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<QuizSubmission, 'id'>) }));
        }
        return await fetchAllCollectionDocsPaginated<Omit<QuizSubmission, 'id'>>(path, 2000, 50000);
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    forceRefresh
  );
}

export async function submitQuizAttempt(input: {
  quiz: Quiz;
  student: StudentProfile;
  answers: number[];
}): Promise<QuizSubmission> {
  const submissionId = `${input.quiz.id}_${input.student.uid}`;
  const path = `quizSubmissions/${submissionId}`;

  const totalQuestions = input.quiz.questions.length;
  let correctCount = 0;
  input.quiz.questions.forEach((q, idx) => {
    if (input.answers[idx] === q.correctIndex) {
      correctCount += 1;
    }
  });
  const score = Math.round((correctCount / Math.max(1, totalQuestions)) * 100);
  const studentName = clampString(input.student.fullName, FIELD_LIMITS.studentNameMax);
  const studentEmail = clampString(input.student.email, FIELD_LIMITS.emailMax);
  const roundedAnswers = input.answers.map((a) => Math.round(a));

  try {
    // Single atomic write on submit — zero post-write getDoc read
    await withFirestoreRetry(() =>
      setDoc(doc(db, 'quizSubmissions', submissionId), {
        quizId: input.quiz.id,
        lectureId: input.quiz.lectureId,
        cohortId: input.quiz.cohortId,
        studentId: input.student.uid,
        studentName,
        studentEmail,
        answers: roundedAnswers,
        score,
        correctCount,
        totalQuestions,
        submittedAt: serverTimestamp(),
      })
    );

    const result: QuizSubmission = {
      id: submissionId,
      quizId: input.quiz.id,
      lectureId: input.quiz.lectureId,
      cohortId: input.quiz.cohortId,
      studentId: input.student.uid,
      studentName,
      studentEmail,
      answers: roundedAnswers,
      score,
      correctCount,
      totalQuestions,
      submittedAt: Timestamp.now(),
    };

    // Update cached submissions in memory cleanly so no re-fetch is needed
    const cacheKey = `submissions:student:${input.student.uid}`;
    const existingCache = memoryCache.get(cacheKey);
    if (existingCache && Array.isArray(existingCache.value)) {
      const list = existingCache.value as QuizSubmission[];
      memoryCache.set(cacheKey, {
        value: [...list.filter((s) => s.id !== result.id), result],
        expiresAt: Date.now() + MEMORY_CACHE_SHORT_MS,
      });
    }
    invalidateMemoryPrefix('submissions:all:');

    return result;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

/**
 * Explicit admin-only curriculum seeder (9 docs total <= 10 cap, idempotent).
 */
export async function seedSampleCurriculum(): Promise<{ created: boolean; message: string }> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('يجب تسجيل الدخول كمشرف أولاً.');

  const existingCohort = await getDoc(doc(db, 'cohorts', 'cohort_zulfi_3'));
  if (existingCohort.exists()) {
    return { created: false, message: 'الدفعات والمحاضرات التجريبية مضافة مسبقاً.' };
  }

  const now = Date.now();
  const dayMs = 86_400_000;
  const codeHash2 = await sha256Hex('ZULFI-202');
  const codeHash3 = await sha256Hex('ZULFI-303');

  const cohortsBatch = writeBatch(db);

  // 1. Two cohorts
  cohortsBatch.set(doc(db, 'cohorts', 'cohort_zulfi_2'), {
    name: 'الدفعة الثانية — المستوى المتوسط',
    description: 'مسار متابعة دراسة المتون الفقهية وأصول التفسير للدفعة الثانية.',
    termLabel: 'الفصل الدراسي الأول ١٤٤٨ هـ',
    isActive: true,
    requiresCode: true,
    accessCodeHash: codeHash2,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  cohortsBatch.set(doc(db, 'cohorts', 'cohort_zulfi_3'), {
    name: 'الدفعة الثالثة — برنامج التأصيل الشرعي',
    description: 'البرنامج التأسيسي الشامل في العقيدة والفقه والحديث والتزكية لطلبة الدفعة الثالثة.',
    termLabel: 'العام الدراسي ١٤٤٨ هـ',
    isActive: true,
    requiresCode: false,
    accessCodeHash: codeHash3,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  // 2. Four lectures (3 released, 1 upcoming in 2 days)
  const lecturesBatch = writeBatch(db);
  const lec1Date = new Date(now - 5 * dayMs);
  const lec2Date = new Date(now - 3 * dayMs);
  const lec3Date = new Date(now - 1 * dayMs);
  const lec4Date = new Date(now + 2 * dayMs);

  lecturesBatch.set(doc(db, 'lectures', 'lec_z3_aqeedah_1'), {
    cohortId: 'cohort_zulfi_3',
    title: 'المحاضرة الأولى: مدخل إلى علم العقيدة وأصول الإيمان',
    subject: 'العقيدة',
    lecturerName: 'فضيلة الشيخ د. عبد الرحمن الزلفي',
    orderIndex: 1,
    releaseAt: lec1Date.toISOString(),
    releaseTimestamp: Timestamp.fromDate(lec1Date),
    durationMinutes: 48,
    videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    audioUrl: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3',
    summary:
      'تتناول هذه المحاضرة التأسيسية تعريف العقيدة الإسلامية، ومصادر التلقي عند أهل السنة والجماعة، وأهمية البدء بتصحيح التوحيد قبل الخوض في الفروع، مع بيان ثمرات الإيمان بالله وملائكته وكتبه ورسله واليوم الآخر والقدر خيره وشره.',
    materials: [
      {
        title: 'ملخص المحاضرة الأولى — أصول العقيدة (PDF)',
        type: 'pdf',
        url: 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf',
      },
      {
        title: 'التسجيل الصوتي للمحاضرة الأولى (MP3)',
        type: 'audio',
        url: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3',
      },
    ],
    isPublished: true,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  lecturesBatch.set(doc(db, 'lectures', 'lec_z3_fiqh_2'), {
    cohortId: 'cohort_zulfi_3',
    title: 'المحاضرة الثانية: فقه الطهارة — أحكام المياه والآنية',
    subject: 'الفقه',
    lecturerName: 'د. صالح بن محمد التميمي',
    orderIndex: 2,
    releaseAt: lec2Date.toISOString(),
    releaseTimestamp: Timestamp.fromDate(lec2Date),
    durationMinutes: 55,
    videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    summary:
      'شرح تفصيلي لكتاب الطهارة من عمدة الفقه: أقسام المياه عند الفقهاء، الفرق بين الماء الطهور والنجس، القواعد الفقهية في إزالة النجاسات، ومسائل معاصرة في الطهارة.',
    materials: [
      {
        title: 'مذكرة فقه الطهارة — الدرس الأول',
        type: 'pdf',
        url: 'https://shamela.ws/',
      },
      {
        title: 'جدول مقارنة أقسام المياه',
        type: 'notes',
        url: 'https://dorar.net/feqhia',
      },
    ],
    isPublished: true,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  lecturesBatch.set(doc(db, 'lectures', 'lec_z3_hadith_3'), {
    cohortId: 'cohort_zulfi_3',
    title: 'المحاضرة الثالثة: شرح الأربعين النووية — حديث إنما الأعمال بالنيات',
    subject: 'الحديث',
    lecturerName: 'فضيلة الشيخ د. عبد الرحمن الزلفي',
    orderIndex: 3,
    releaseAt: lec3Date.toISOString(),
    releaseTimestamp: Timestamp.fromDate(lec3Date),
    durationMinutes: 42,
    videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    summary:
      'وقفة حديثية وفقهية مع الحديث الأول من الأربعين النووية: ترجمة أمير المؤمنين عمر بن الخطاب رضي الله عنه، معنى النية ومحلها، والفرق بين الإخلاص والرياء في طلب العلم الشرعي.',
    materials: [
      {
        title: 'متن الأربعين النووية مشكولاً ومفهرساً',
        type: 'pdf',
        url: 'https://sunnah.com/nawawi40',
      },
    ],
    isPublished: true,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  lecturesBatch.set(doc(db, 'lectures', 'lec_z3_tafseer_4'), {
    cohortId: 'cohort_zulfi_3',
    title: 'المحاضرة الرابعة: مدخل إلى علم التزكية وإصلاح القلوب',
    subject: 'التزكية',
    lecturerName: 'د. ناصر بن علي العتيبي',
    orderIndex: 4,
    releaseAt: lec4Date.toISOString(),
    releaseTimestamp: Timestamp.fromDate(lec4Date),
    durationMinutes: 50,
    videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    audioUrl: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3',
    summary:
      'تُفتح هذه المحاضرة في موعدها المجدول وتتناول مقاصد علم التزكية، وأعمال القلوب، وأثر مراقبة الله في ثبات طالب العلم.',
    materials: [
      {
        title: 'مختصر فوائد التزكية والسلوك (PDF)',
        type: 'pdf',
        url: 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf',
      },
    ],
    isPublished: true,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  // 3. Three quizzes (1 closed, 1 currently open, 1 upcoming)
  const quizzesBatch = writeBatch(db);
  const closedOpen = new Date(now - 5 * dayMs);
  const closedClose = new Date(now - 2 * dayMs);
  const openStart = new Date(now - 12 * 3600_000);
  const openEnd = new Date(now + 48 * 3600_000);
  const upcomingOpen = new Date(now + 2 * dayMs);
  const upcomingClose = new Date(now + 5 * dayMs);

  quizzesBatch.set(doc(db, 'quizzes', 'quiz_z3_aqeedah_1'), {
    cohortId: 'cohort_zulfi_3',
    lectureId: 'lec_z3_aqeedah_1',
    lectureTitle: 'المحاضرة الأولى: مدخل إلى علم العقيدة وأصول الإيمان',
    title: 'اختبار المحاضرة الأولى — أصول العقيدة',
    instructions: 'اختبار تقييمي حول مفاهيم العقيدة ومصادر التلقي، مغلق بعد انتهاء المهلة.',
    openAt: closedOpen.toISOString(),
    closeAt: closedClose.toISOString(),
    openTimestamp: Timestamp.fromDate(closedOpen),
    closeTimestamp: Timestamp.fromDate(closedClose),
    durationMinutes: 15,
    passingScore: 60,
    questions: [
      {
        prompt: 'ما المصدر الأساسي الأول لتلقي العقيدة الإسلامية عند أهل السنة والجماعة؟',
        options: ['القرآن الكريم والسنة الصحيحة', 'القياس العقلي المجرد', 'الإلهام والذوق', 'اجتهادات الفلاسفة'],
        correctIndex: 0,
      },
      {
        prompt: 'كم عدد أركان الإيمان الواردة في حديث جبريل عليه السلام؟',
        options: ['خمسة أركان', 'ستة أركان', 'سبعة أركان', 'أربعة أركان'],
        correctIndex: 1,
      },
    ],
    isPublished: true,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  quizzesBatch.set(doc(db, 'quizzes', 'quiz_z3_fiqh_2'), {
    cohortId: 'cohort_zulfi_3',
    lectureId: 'lec_z3_fiqh_2',
    lectureTitle: 'المحاضرة الثانية: فقه الطهارة — أحكام المياه والآنية',
    title: 'اختبار المحاضرة الثانية — فقه الطهارة والمياه',
    instructions: 'أجب عن جميع الأسئلة قبل موعد إغلاق الاختبار المحدد. يُسمح بمحاولة واحدة فقط.',
    openAt: openStart.toISOString(),
    closeAt: openEnd.toISOString(),
    openTimestamp: Timestamp.fromDate(openStart),
    closeTimestamp: Timestamp.fromDate(openEnd),
    durationMinutes: 20,
    passingScore: 60,
    questions: [
      {
        prompt: 'أي من الآتي ينطبق على الماء الطهور؟',
        options: [
          'طاهر في نفسه مطهر لغيره',
          'طاهر في نفسه غير مطهر لغيره',
          'متغير الطعم واللون والريح بنجاسة',
          'لا يجوز الوضوء به مطلقاً',
        ],
        correctIndex: 0,
      },
      {
        prompt: 'إذا وقع في الماء الكثير نجاسة ولم يتغير أحد أوصافه الثلاثة فحكمه:',
        options: ['ينجس بمجرد الملاقاة', 'يبقى طهوراً على الراجح', 'يُكره استعماله فقط', 'يتحول إلى طاهر غير مطهر'],
        correctIndex: 1,
      },
      {
        prompt: 'ما المقصود بالنية في الطهارة عند جمهور الفقهاء؟',
        options: ['التلفظ باللسان جهراً', 'قصد القلب للعبادة تمييزاً لها عن العادة', 'غسل اليدين قبل الاستيقاظ', 'المضمضة والاستنشاق'],
        correctIndex: 1,
      },
    ],
    isPublished: true,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  quizzesBatch.set(doc(db, 'quizzes', 'quiz_z3_tafseer_4'), {
    cohortId: 'cohort_zulfi_3',
    lectureId: 'lec_z3_tafseer_4',
    lectureTitle: 'المحاضرة الرابعة: مدخل إلى علم التزكية وإصلاح القلوب',
    title: 'اختبار المحاضرة الرابعة — أصول التزكية',
    instructions: 'يُفتح الاختبار فور نزول المحاضرة الرابعة ويغلق بعد ثلاثة أيام.',
    openAt: upcomingOpen.toISOString(),
    closeAt: upcomingClose.toISOString(),
    openTimestamp: Timestamp.fromDate(upcomingOpen),
    closeTimestamp: Timestamp.fromDate(upcomingClose),
    durationMinutes: 15,
    passingScore: 70,
    questions: [
      {
        prompt: 'ما الأساس الأول في تزكية النفس عند أهل السنة والجماعة؟',
        options: ['إخلاص التوحيد والمتابعة الشرعية', 'الاعتماد على المجاهدات غير المشروعة', 'الانعزال التام عن طلب العلم', 'الزهد في الفرائض'],
        correctIndex: 0,
      },
    ],
    isPublished: true,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    await cohortsBatch.commit();
    await lecturesBatch.commit();
    await quizzesBatch.commit();
    return {
      created: true,
      message: 'تمت إضافة دفعتين و ٤ محاضرات و ٣ اختبارات مجدولة بنجاح.',
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'batch_seed');
  }
}
