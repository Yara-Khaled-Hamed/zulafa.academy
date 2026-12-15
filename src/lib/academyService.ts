import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  auth,
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
  handleFirestoreError,
  OperationType,
  sha256Hex,
} from './firebase';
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

function isPermissionDeniedError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  const code = ((error as { code?: string })?.code || '').toLowerCase();
  return (
    code.includes('permission-denied') ||
    msg.includes('missing or insufficient permissions') ||
    msg.includes('permission-denied') ||
    msg.includes('permission_denied')
  );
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
  email?: string | null
): Promise<ResolvedAdminContext> {
  const normalizedEmail = email?.trim().toLowerCase() || '';
  const isBootstrapped = normalizedEmail === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();
  let permissionDenied = false;

  const [emailSnap, adminSnap] = await Promise.all([
    normalizedEmail && !isBootstrapped
      ? getDoc(doc(db, 'adminEmails', normalizedEmail)).catch((error) => {
          if (isPermissionDeniedError(error)) {
            permissionDenied = true;
          }
          return null;
        })
      : Promise.resolve(null),
    getDoc(doc(db, 'admins', uid)).catch((error) => {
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

export async function listCohorts(onlyActive = true): Promise<Cohort[]> {
  const path = 'cohorts';
  try {
    const q = onlyActive
      ? query(collection(db, path), where('isActive', '==', true), limit(50))
      : query(collection(db, path), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Cohort, 'id'>) }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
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
      await updateDoc(doc(db, 'cohorts', cohortId), {
        name: clampString(input.name, FIELD_LIMITS.cohortNameMax),
        description: clampString(input.description, FIELD_LIMITS.cohortDescMax),
        termLabel: clampString(input.termLabel, FIELD_LIMITS.termLabelMax),
        isActive: input.isActive,
        requiresCode: input.requiresCode,
        accessCodeHash,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, 'cohorts', cohortId), {
        name: clampString(input.name, FIELD_LIMITS.cohortNameMax),
        description: clampString(input.description, FIELD_LIMITS.cohortDescMax),
        termLabel: clampString(input.termLabel, FIELD_LIMITS.termLabelMax),
        isActive: input.isActive,
        requiresCode: input.requiresCode,
        accessCodeHash,
        createdBy: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return cohortId;
  } catch (error) {
    handleFirestoreError(error, input.id ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteCohort(cohortId: string): Promise<void> {
  const path = `cohorts/${cohortId}`;
  try {
    await deleteDoc(doc(db, 'cohorts', cohortId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function getStudentProfile(uid: string): Promise<StudentProfile | null> {
  const path = `students/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'students', uid));
    if (!snap.exists()) return null;
    return { id: snap.id, ...(snap.data() as Omit<StudentProfile, 'id'>) };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function createOrUpdateStudentProfile(input: {
  uid: string;
  fullName: string;
  email: string;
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

  try {
    if (input.isUpdate) {
      const updatePayload: Record<string, unknown> = {
        fullName: clampString(input.fullName, FIELD_LIMITS.studentNameMax),
        cohortId: input.cohortId,
        cohortName: clampString(input.cohortName, FIELD_LIMITS.cohortNameMax),
        pinHash,
        updatedAt: serverTimestamp(),
      };
      if (typeof input.mustChangePassword === 'boolean') {
        updatePayload.mustChangePassword = input.mustChangePassword;
      }
      await updateDoc(doc(db, 'students', input.uid), updatePayload);
    } else {
      const createPayload: Record<string, unknown> = {
        uid: input.uid,
        fullName: clampString(input.fullName, FIELD_LIMITS.studentNameMax),
        email: clampString(input.email.toLowerCase(), FIELD_LIMITS.emailMax),
        cohortId: input.cohortId,
        cohortName: clampString(input.cohortName, FIELD_LIMITS.cohortNameMax),
        pinHash,
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (input.mustChangePassword) {
        createPayload.mustChangePassword = true;
      }
      await setDoc(doc(db, 'students', input.uid), createPayload);
    }
    const fresh = await getStudentProfile(input.uid);
    if (!fresh) throw new Error('تعذر تحميل بيانات الطالب بعد الحفظ.');
    return fresh;
  } catch (error) {
    handleFirestoreError(error, input.isUpdate ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function updateStudentOwnAccount(input: {
  uid: string;
  fullName: string;
  newPinPlain?: string;
  clearMustChangePassword?: boolean;
}): Promise<StudentProfile> {
  const path = `students/${input.uid}`;
  try {
    const payload: Record<string, unknown> = {
      fullName: clampString(input.fullName, FIELD_LIMITS.studentNameMax),
      updatedAt: serverTimestamp(),
    };
    if (input.clearMustChangePassword) {
      payload.mustChangePassword = false;
    }
    if (input.newPinPlain && input.newPinPlain.trim()) {
      payload.pinHash = await sha256Hex(input.newPinPlain.trim());
    }
    await updateDoc(doc(db, 'students', input.uid), payload);
    const fresh = await getStudentProfile(input.uid);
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
    const snap = await getDoc(doc(db, 'preEnrolledStudents', normalizedEmail));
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
    await updateDoc(doc(db, 'preEnrolledStudents', normalizedEmail), {
      status: 'claimed',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function listPreEnrolledStudents(): Promise<PreEnrolledStudent[]> {
  const path = 'preEnrolledStudents';
  try {
    const q = query(collection(db, path), limit(2000));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PreEnrolledStudent, 'id'>) }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function deletePreEnrolledStudent(emailId: string): Promise<void> {
  const path = `preEnrolledStudents/${emailId}`;
  try {
    await deleteDoc(doc(db, 'preEnrolledStudents', emailId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function deleteStudentRecord(input: {
  studentDocId?: string;
  preEnrolledId?: string;
}): Promise<void> {
  if (input.studentDocId) {
    const path = `students/${input.studentDocId}`;
    try {
      await deleteDoc(doc(db, 'students', input.studentDocId));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }
  if (input.preEnrolledId) {
    const path = `preEnrolledStudents/${input.preEnrolledId}`;
    try {
      await deleteDoc(doc(db, 'preEnrolledStudents', input.preEnrolledId));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }
}

export async function bulkImportPreEnrolledStudents(input: {
  cohortId: string;
  cohortName: string;
  mustChangePassword?: boolean;
  rows: Array<{ fullName: string; email: string; password?: string; mustChangePassword?: boolean }>;
}): Promise<{ importedCount: number; skippedCount: number }> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('يجب تسجيل الدخول كمشرف أولاً.');

  const emailPattern = /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/;
  const defaultPinHash = await sha256Hex('123456');

  const uniqueMap = new Map<
    string,
    { fullName: string; email: string; password?: string; mustChangePassword?: boolean }
  >();
  let skippedCount = 0;

  for (const row of input.rows) {
    const cleanEmail = sanitizeEmailInput(row.email).toLowerCase();
    const cleanName = clampString(row.fullName, FIELD_LIMITS.studentNameMax);
    const cleanPass = row.password?.trim() || '';
    if (!emailPattern.test(cleanEmail) || cleanName.length < 2) {
      skippedCount += 1;
      continue;
    }
    uniqueMap.set(cleanEmail, {
      fullName: cleanName,
      email: cleanEmail,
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
      await batch.commit();
    }
    return { importedCount: validRows.length, skippedCount };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'preEnrolledStudents/bulk');
  }
}

export async function listAllStudents(cohortId?: string): Promise<StudentProfile[]> {
  const path = 'students';
  try {
    const q = cohortId
      ? query(collection(db, path), where('cohortId', '==', cohortId), limit(2000))
      : query(collection(db, path), limit(2000));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<StudentProfile, 'id'>) }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function updateStudentStatus(
  studentId: string,
  status: 'active' | 'suspended'
): Promise<void> {
  const path = `students/${studentId}`;
  try {
    await updateDoc(doc(db, 'students', studentId), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateStudentProfileAdmin(input: {
  studentDocId?: string;
  preEnrolledId?: string;
  fullName: string;
  cohortId: string;
  cohortName: string;
}): Promise<void> {
  const safeName = clampString(input.fullName, FIELD_LIMITS.studentNameMax);
  const safeCohortName = clampString(input.cohortName, FIELD_LIMITS.cohortNameMax);
  if (safeName.length < 2) {
    throw new Error('يجب أن يتكون اسم الطالب من حرفين على الأقل.');
  }

  if (input.studentDocId) {
    const path = `students/${input.studentDocId}`;
    try {
      await updateDoc(doc(db, 'students', input.studentDocId), {
        fullName: safeName,
        cohortId: input.cohortId,
        cohortName: safeCohortName,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }

  if (input.preEnrolledId) {
    const path = `preEnrolledStudents/${input.preEnrolledId}`;
    try {
      await updateDoc(doc(db, 'preEnrolledStudents', input.preEnrolledId), {
        fullName: safeName,
        cohortId: input.cohortId,
        cohortName: safeCohortName,
        updatedAt: serverTimestamp(),
      });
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
    await updateDoc(doc(db, 'preEnrolledStudents', input.preEnrolledId), {
      defaultPinHash,
      mustChangePassword: input.mustChangePassword,
      updatedAt: serverTimestamp(),
    });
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
    await updateDoc(doc(db, 'students', studentId), {
      mustChangePassword,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function listLecturesForCohort(
  cohortId: string,
  includeUnpublished = false
): Promise<Lecture[]> {
  const path = 'lectures';
  try {
    const q = includeUnpublished
      ? query(collection(db, path), where('cohortId', '==', cohortId), limit(500))
      : query(
          collection(db, path),
          where('cohortId', '==', cohortId),
          where('isPublished', '==', true),
          limit(500)
        );
    const snap = await getDocs(q);
    const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Lecture, 'id'>) }));
    return list.sort((a, b) => a.orderIndex - b.orderIndex);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function listAllLectures(): Promise<Lecture[]> {
  const path = 'lectures';
  try {
    const q = query(collection(db, path), orderBy('orderIndex', 'asc'), limit(1500));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Lecture, 'id'>) }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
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

      await batch.commit();
      totalImported += slice.length;
    }

    return { importedCount: totalImported };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'lectures/bulk');
  }
}

export async function deleteLecture(lectureId: string): Promise<void> {
  const path = `lectures/${lectureId}`;
  try {
    await deleteDoc(doc(db, 'lectures', lectureId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listQuizzesForCohort(
  cohortId: string,
  includeUnpublished = false
): Promise<Quiz[]> {
  const path = 'quizzes';
  try {
    const q = includeUnpublished
      ? query(collection(db, path), where('cohortId', '==', cohortId), limit(500))
      : query(
          collection(db, path),
          where('cohortId', '==', cohortId),
          where('isPublished', '==', true),
          limit(500)
        );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Quiz, 'id'>) }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function listAllQuizzes(): Promise<Quiz[]> {
  const path = 'quizzes';
  try {
    const q = query(collection(db, path), limit(1500));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Quiz, 'id'>) }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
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
    return quizId;
  } catch (error) {
    handleFirestoreError(error, input.id ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteQuiz(quizId: string): Promise<void> {
  const path = `quizzes/${quizId}`;
  try {
    await deleteDoc(doc(db, 'quizzes', quizId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listSubmissionsForStudent(uid: string): Promise<QuizSubmission[]> {
  const path = 'quizSubmissions';
  try {
    const q = query(collection(db, path), where('studentId', '==', uid), limit(300));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<QuizSubmission, 'id'>) }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function listAllSubmissions(cohortId?: string): Promise<QuizSubmission[]> {
  const path = 'quizSubmissions';
  try {
    const q = cohortId
      ? query(collection(db, path), where('cohortId', '==', cohortId), limit(5000))
      : query(collection(db, path), limit(5000));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<QuizSubmission, 'id'>) }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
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

  try {
    await setDoc(doc(db, 'quizSubmissions', submissionId), {
      quizId: input.quiz.id,
      lectureId: input.quiz.lectureId,
      cohortId: input.quiz.cohortId,
      studentId: input.student.uid,
      studentName: clampString(input.student.fullName, FIELD_LIMITS.studentNameMax),
      studentEmail: clampString(input.student.email, FIELD_LIMITS.emailMax),
      answers: input.answers.map((a) => Math.round(a)),
      score,
      correctCount,
      totalQuestions,
      submittedAt: serverTimestamp(),
    });
    const snap = await getDoc(doc(db, 'quizSubmissions', submissionId));
    return { id: snap.id, ...(snap.data() as Omit<QuizSubmission, 'id'>) };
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
