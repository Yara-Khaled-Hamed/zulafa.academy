import { useState, type FormEvent } from 'react';
import {
  createUserWithEmailAndPassword,
  EmailAuthProvider,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  updatePassword,
  type User,
} from 'firebase/auth';
import {
  ArrowRight,
  BookOpen,
  GraduationCap,
  KeyRound,
  Lock,
  LogOut,
  ShieldCheck,
} from 'lucide-react';
import { auth, sha256Hex } from '../lib/firebase';
import { isSafeHttpUrl, sanitizeEmailInput } from '../lib/scheduleUtils';
import {
  ACADEMY_CURRICULUM_SUBJECTS,
  ACADEMY_INFO,
} from '../lib/academyInfo';
import {
  createOrUpdateStudentProfile,
  markPreEnrolledClaimed,
  saveAdminOwnPassword,
  updateStudentOwnAccount,
} from '../lib/academyService';
import type {
  AcademySocialSettings,
  PreEnrolledStudent,
  StudentProfile,
} from '../types/academy';

interface AuthPortalProps {
  user: User | null;
  existingProfile: StudentProfile | null;
  pinUnlocked: boolean;
  isAdmin: boolean;
  adminUnlocked: boolean;
  adminPasswordHash: string | null;
  adminName?: string | null;
  preEnrolled: PreEnrolledStudent | null;
  socialSettings?: AcademySocialSettings;
  loginViewOpen?: boolean;
  externalError?: string;
  onClearExternalError?: () => void;
  onSetLoginView?: (open: boolean) => void;
  onPinUnlocked: () => void;
  onProfileSaved: (profile: StudentProfile) => void;
  onAdminUnlocked: (newHash?: string) => void;
  onSignOut: () => void;
}

export function AuthPortal({
  user,
  existingProfile,
  pinUnlocked,
  isAdmin,
  adminUnlocked,
  adminPasswordHash,
  adminName,
  preEnrolled,
  socialSettings,
  loginViewOpen = false,
  externalError = '',
  onClearExternalError,
  onSetLoginView,
  onPinUnlocked,
  onProfileSaved,
  onAdminUnlocked,
  onSignOut,
}: AuthPortalProps) {
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');

  const classifyOperationFailure = (err: unknown, fallbackMsg: string) => {
    const rawMsg = (err instanceof Error ? err.message : String(err)).toLowerCase();
    if (
      rawMsg.includes('resource-exhausted') ||
      rawMsg.includes('resource_exhausted') ||
      rawMsg.includes('quota')
    ) {
      return 'تشهد المنصة ضغطاً كبيراً حالياً وتم بلوغ الحد اليومي المؤقت للطلبات. يرجى المحاولة لاحقاً.';
    }
    if (
      rawMsg.includes('missing or insufficient permissions') ||
      rawMsg.includes('permission-denied') ||
      rawMsg.includes('permission_denied')
    ) {
      return 'تعذر إتمام الطلب بهذا الحساب حالياً. يرجى التأكد من إدراج الحساب لدى إدارة الأكاديمية أو المحاولة لاحقاً.';
    }
    if (rawMsg.includes('the client is offline') || rawMsg.includes('unavailable')) {
      return 'تعذر الاتصال بالمنصة حالياً. يرجى التحقق من اتصال الإنترنت وإعادة المحاولة.';
    }
    return fallbackMsg;
  };

  // Pre-enrolled / Mandatory Password Change State
  const [fullName, setFullName] = useState(user?.displayName || preEnrolled?.fullName || '');
  const [unlockPin, setUnlockPin] = useState('');
  const [adminPinInput, setAdminPinInput] = useState('');
  const [adminPinConfirm, setAdminPinConfirm] = useState('');
  const [defaultPinVerify, setDefaultPinVerify] = useState(
    () => sessionStorage.getItem('zulfi_verified_initial_pw') || '123456'
  );
  const [newPersonalPass, setNewPersonalPass] = useState('');
  const [confirmPersonalPass, setConfirmPersonalPass] = useState('');

  const [emailAlreadyInUse, setEmailAlreadyInUse] = useState(false);

  const handleSendPasswordReset = async () => {
    const trimmedEmail = sanitizeEmailInput(emailInput).toLowerCase();
    setEmailInput(trimmedEmail);
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMsg('يرجى كتابة بريدك الإلكتروني أولاً ثم الضغط على تعيين / استعادة كلمة المرور.');
      return;
    }
    setErrorMsg('');
    setInfoMsg('');
    setBusy(true);
    try {
      await sendPasswordResetEmail(auth, trimmedEmail);
      setEmailAlreadyInUse(false);
      setInfoMsg(
        'تم إرسال رابط تعيين كلمة المرور إلى بريدك الإلكتروني. يرجى مراجعة رسائلك ثم العودة لتسجيل الدخول بكلمة المرور الجديدة.'
      );
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/invalid-email') {
        setErrorMsg('صيغة البريد الإلكتروني غير صحيحة.');
      } else if (code === 'auth/user-not-found') {
        setErrorMsg(
          'هذا البريد لم يُفعَّل بعد؛ إذا كان مسجلاً لدى الأكاديمية فادخل أولاً بكلمة المرور المسجلة لك.'
        );
      } else if (code === 'auth/too-many-requests') {
        setErrorMsg('تم إرسال عدة طلبات خلال وقت قصير. يرجى الانتظار قليلاً ثم المحاولة مرة أخرى.');
      } else {
        setErrorMsg('تعذر إرسال رابط كلمة المرور حالياً. تأكد من كتابة البريد المسجل بشكل صحيح.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleEmailPasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    onClearExternalError?.();
    setInfoMsg('');
    setEmailAlreadyInUse(false);
    const trimmedEmail = sanitizeEmailInput(emailInput).toLowerCase();
    setEmailInput(trimmedEmail);
    const cleanPass = passwordInput.trim();
    if (!trimmedEmail || !cleanPass) {
      setErrorMsg('يرجى إدخال البريد الإلكتروني وكلمة المرور.');
      return;
    }
    if (!/^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/i.test(trimmedEmail)) {
      setErrorMsg('صيغة البريد الإلكتروني غير صحيحة. تأكد من كتابة البريد بحروف إنجليزية صحيحة.');
      return;
    }
    setBusy(true);
    try {
      try {
        await signInWithEmailAndPassword(auth, trimmedEmail, cleanPass);
        sessionStorage.setItem('zulfi_verified_initial_pw', cleanPass);
        setDefaultPinVerify(cleanPass);
      } catch (loginErr: unknown) {
        const loginCode = (loginErr as { code?: string })?.code || '';
        // First-time login for pre-enrolled students or pre-added admin emails using their DB password
        if (
          (loginCode === 'auth/invalid-credential' || loginCode === 'auth/user-not-found') &&
          cleanPass.length >= 6
        ) {
          const passHash = await sha256Hex(cleanPass);
          sessionStorage.setItem('zulfi_pending_signup_email', trimmedEmail.toLowerCase());
          sessionStorage.setItem('zulfi_pending_signup_hash', passHash);
          sessionStorage.setItem('zulfi_verified_initial_pw', cleanPass);
          setDefaultPinVerify(cleanPass);
          try {
            await createUserWithEmailAndPassword(auth, trimmedEmail, cleanPass);
            return;
          } catch (createErr: unknown) {
            sessionStorage.removeItem('zulfi_pending_signup_email');
            sessionStorage.removeItem('zulfi_pending_signup_hash');
            sessionStorage.removeItem('zulfi_verified_initial_pw');
            const createCode = (createErr as { code?: string })?.code || '';
            if (createCode === 'auth/email-already-in-use') {
              setEmailAlreadyInUse(true);
              setErrorMsg(
                'هذا البريد مسجل مسبقاً في النظام بكلمة مرور أخرى أو يحتاج تعيين كلمة مرور. تأكد من كلمة المرور أو اضغط بالأسفل لإرسال رابط تعيين كلمة مرور لبريدك.'
              );
              return;
            }
            throw createErr;
          }
        }
        throw loginErr;
      }
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (
        code === 'auth/invalid-credential' ||
        code === 'auth/wrong-password' ||
        code === 'auth/user-not-found'
      ) {
        setErrorMsg(
          cleanPass.length < 6
            ? 'كلمة المرور قصيرة (يجب أن تكون 6 خانات على الأقل) أو البريد غير مسجل.'
            : 'البريد الإلكتروني أو كلمة المرور غير صحيحة. يرجى التحقق والمحاولة مرة أخرى.'
        );
      } else if (code === 'auth/invalid-email') {
        setErrorMsg('صيغة البريد الإلكتروني غير صحيحة.');
      } else if (code === 'auth/weak-password') {
        setErrorMsg('يجب أن تتكون كلمة المرور من 6 أحرف أو أرقام على الأقل.');
      } else if (code === 'auth/too-many-requests') {
        setErrorMsg('تم إجراء عدة محاولات متتالية خلال وقت قصير. يرجى الانتظار قليلاً ثم المحاولة مرة أخرى.');
      } else if (code === 'auth/network-request-failed') {
        setErrorMsg('تعذر الاتصال حالياً. يرجى التحقق من اتصال الإنترنت والمحاولة مرة أخرى.');
      } else if (
        code === 'auth/operation-not-allowed' ||
        code === 'auth/admin-restricted-operation'
      ) {
        setErrorMsg(
          'تعذر تسجيل الدخول في الوقت الحالي. يرجى المحاولة لاحقاً أو مراجعة إدارة الأكاديمية.'
        );
      } else {
        setErrorMsg('تعذر تسجيل الدخول في الوقت الحالي. يرجى المحاولة مرة أخرى أو مراجعة إدارة الأكاديمية.');
      }
    } finally {
      setBusy(false);
    }
  };

  const syncAuthPasswordIfPresent = async (newPass: string, fallbackCurrentPass?: string) => {
    if (!user || !user.email) return;
    const hasPasswordProvider = user.providerData.some((p) => p.providerId === 'password');
    if (!hasPasswordProvider) return;

    try {
      await updatePassword(user, newPass);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      const currentPass = fallbackCurrentPass || sessionStorage.getItem('zulfi_verified_initial_pw') || '';
      if (code === 'auth/requires-recent-login' && currentPass) {
        const cred = EmailAuthProvider.credential(user.email, currentPass);
        await reauthenticateWithCredential(user, cred);
        await updatePassword(user, newPass);
        return;
      }
      throw err;
    }
  };

  const handleAdminGateSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user || !user.email) return;
    setErrorMsg('');

    const entered = adminPinInput.trim();
    if (!entered) {
      setErrorMsg('يرجى إدخال كلمة مرور المشرف الخاصة بهذا البريد.');
      return;
    }

    setBusy(true);
    try {
      if (!adminPasswordHash) {
        if (entered.length < 4) {
          setErrorMsg('يجب أن تتكون كلمة مرور المشرف من 4 خانات على الأقل.');
          setBusy(false);
          return;
        }
        if (entered !== adminPinConfirm.trim()) {
          setErrorMsg('كلمتا المرور غير متطابقتين.');
          setBusy(false);
          return;
        }
        const savedHash = await saveAdminOwnPassword({
          uid: user.uid,
          email: user.email,
          name: adminName || user.displayName || 'مشرف الأكاديمية',
          plainPassword: entered,
        });
        sessionStorage.setItem(`zulfi_admin_unlocked_${user.uid}`, '1');
        onAdminUnlocked(savedHash);
      } else {
        const enteredHash = await sha256Hex(entered);
        if (enteredHash !== adminPasswordHash) {
          setErrorMsg('كلمة مرور المشرف غير صحيحة لهذا البريد.');
          setBusy(false);
          return;
        }
        sessionStorage.setItem(`zulfi_admin_unlocked_${user.uid}`, '1');
        onAdminUnlocked();
      }
    } catch (err: unknown) {
      setErrorMsg(
        classifyOperationFailure(err, 'تعذر التحقق من كلمة مرور المشرف حالياً. يرجى المحاولة مرة أخرى.')
      );
    } finally {
      setBusy(false);
    }
  };

  const handleForceChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!user || !existingProfile) return;
    setErrorMsg('');

    const cleanNew = newPersonalPass.trim();
    if (cleanNew.length < 6) {
      setErrorMsg('يجب أن تتكون كلمة المرور الجديدة من 6 خانات على الأقل.');
      return;
    }
    if (cleanNew === '123456') {
      setErrorMsg('يرجى اختيار كلمة مرور جديدة مختلفة عن كلمة المرور الافتراضية.');
      return;
    }
    if (cleanNew !== confirmPersonalPass.trim()) {
      setErrorMsg('كلمتا المرور غير متطابقتين.');
      return;
    }

    setBusy(true);
    try {
      await syncAuthPasswordIfPresent(
        cleanNew,
        sessionStorage.getItem('zulfi_verified_initial_pw') || '123456'
      );
      const updated = await updateStudentOwnAccount({
        uid: user.uid,
        fullName: existingProfile.fullName,
        newPinPlain: cleanNew,
        clearMustChangePassword: true,
        currentProfile: existingProfile,
      });
      sessionStorage.removeItem('zulfi_verified_initial_pw');
      sessionStorage.setItem(`zulfi_pin_verified_${user.uid}`, '1');
      onProfileSaved(updated);
      onPinUnlocked();
    } catch (err: unknown) {
      setErrorMsg(
        classifyOperationFailure(err, 'تعذر تحديث كلمة المرور حالياً. يرجى المحاولة مرة أخرى.')
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCompletePreEnrolled = async (e: FormEvent) => {
    e.preventDefault();
    if (!user || !user.email || !preEnrolled) return;
    setErrorMsg('');

    const enteredDefault = defaultPinVerify.trim();
    const cleanNew = newPersonalPass.trim();
    const cleanName = (fullName || preEnrolled.fullName).trim();

    if (cleanName.length < 2) {
      setErrorMsg('يرجى التحقق من كتابة الاسم الكامل.');
      return;
    }
    if (!enteredDefault) {
      setErrorMsg('يرجى إدخال كلمة المرور الافتراضية الحالية (123456).');
      return;
    }
    if (cleanNew.length < 6) {
      setErrorMsg('يجب أن تتكون كلمة المرور الجديدة من 6 خانات على الأقل.');
      return;
    }
    if (cleanNew === '123456') {
      setErrorMsg('لا يمكن الإبقاء على كلمة المرور الافتراضية. يرجى اختيار كلمة مرور شخصية جديدة.');
      return;
    }
    if (cleanNew !== confirmPersonalPass.trim()) {
      setErrorMsg('كلمتا المرور الجديدتان غير متطابقتين.');
      return;
    }

    setBusy(true);
    try {
      const enteredDefaultHash = await sha256Hex(enteredDefault);
      if (enteredDefaultHash !== preEnrolled.defaultPinHash) {
        setErrorMsg('كلمة المرور الافتراضية غير صحيحة.');
        setBusy(false);
        return;
      }

      await syncAuthPasswordIfPresent(cleanNew, enteredDefault);

      const saved = await createOrUpdateStudentProfile({
        uid: user.uid,
        fullName: cleanName,
        email: user.email,
        phone: preEnrolled.phone,
        cohortId: preEnrolled.cohortId,
        cohortName: preEnrolled.cohortName,
        pinPlain: cleanNew,
        mustChangePassword: false,
      });
      await markPreEnrolledClaimed(preEnrolled.email);
      sessionStorage.removeItem('zulfi_verified_initial_pw');
      sessionStorage.setItem(`zulfi_pin_verified_${user.uid}`, '1');
      onProfileSaved(saved);
      onPinUnlocked();
    } catch (err: unknown) {
      setErrorMsg(
        classifyOperationFailure(
          err,
          'تعذر تفعيل حساب الطالب حالياً. يرجى المحاولة مرة أخرى أو مراجعة إدارة الأكاديمية.'
        )
      );
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyPin = async (e: FormEvent) => {
    e.preventDefault();
    if (!user || !existingProfile) return;
    setErrorMsg('');
    if (!unlockPin.trim()) {
      setErrorMsg('يرجى إدخال الرقم السري الخاص بك للمتابعة.');
      return;
    }
    setBusy(true);
    try {
      const enteredHash = await sha256Hex(unlockPin.trim());
      if (enteredHash === existingProfile.pinHash) {
        sessionStorage.setItem(`zulfi_pin_verified_${user.uid}`, '1');
        onPinUnlocked();
      } else {
        setErrorMsg('الرقم السري غير مطابق. يرجى المحاولة مرة أخرى.');
      }
    } finally {
      setBusy(false);
    }
  };

  // Case A2: Authorized Admin Email -> must unlock with email-specific admin password
  if (user && isAdmin && !adminUnlocked) {
    const isSettingInitial = !adminPasswordHash;
    return (
      <section className="max-w-lg mx-auto px-4 py-16">
        <div className="bg-white border border-[#E8DFC8] rounded-xl p-8 space-y-6">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs font-medium text-[#0F5A45]">
              <ShieldCheck className="w-4 h-4 text-[#C89020]" />
              <span>{adminName ? `مرحباً يا ${adminName}` : 'حساب إداري مصرح له'}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono" dir="ltr">{user.email}</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold text-[#082E23]">
              {isSettingInitial ? 'تعيين كلمة مرور جديدة للوحة الإدارة' : 'تأكيد كلمة مرور المشرف'}
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              {isSettingInitial
                ? 'نظراً لأن هذا البريد مخوّل لإدارة الأكاديمية وهذه المرة الأولى للدخول، اختر كلمة مرور جديدة من اختيارك (٤ خانات فأكثر) لحماية لوحة الإدارة والوصول إليها لاحقاً.'
                : 'لا تظهر لوحة إدارة الأكاديمية إلا بعد إدخال كلمة المرور الخاصة بهذا البريد الإداري.'}
            </p>
          </div>

          <form onSubmit={handleAdminGateSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="admin-pin-input" className="block text-sm font-medium text-slate-700">
                {isSettingInitial ? 'كلمة المرور الإدارية الجديدة (٤ خانات فأكثر)' : 'كلمة مرور المشرف'}
              </label>
              <div className="relative">
                <input
                  id="admin-pin-input"
                  type="password"
                  value={adminPinInput}
                  onChange={(e) => setAdminPinInput(e.target.value)}
                  placeholder={isSettingInitial ? 'اختر كلمة مرور جديدة' : 'أدخل كلمة المرور الخاصة بالإدارة'}
                  className="w-full px-4 py-2.5 border border-[#DDD2B5] rounded-lg text-[#082E23] focus:outline-none focus:ring-2 focus:ring-[#0F5A45]/20 focus:border-[#0F5A45]"
                  required
                />
                <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-3.5" />
              </div>
            </div>

            {isSettingInitial && (
              <div className="space-y-1.5">
                <label htmlFor="admin-pin-confirm" className="block text-sm font-medium text-slate-700">
                  تأكيد كلمة المرور الإدارية
                </label>
                <input
                  id="admin-pin-confirm"
                  type="password"
                  value={adminPinConfirm}
                  onChange={(e) => setAdminPinConfirm(e.target.value)}
                  placeholder="أعد كتابة كلمة المرور"
                  className="w-full px-4 py-2.5 border border-[#DDD2B5] rounded-lg text-[#082E23] focus:outline-none focus:ring-2 focus:ring-[#0F5A45]/20 focus:border-[#0F5A45]"
                  required
                />
              </div>
            )}

            {errorMsg && (
              <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-3.5 leading-relaxed">
                {errorMsg}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 px-5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 transition-colors cursor-pointer"
            >
              {busy
                ? 'جارٍ التحقق...'
                : isSettingInitial
                ? 'حفظ كلمة المرور وفتح المنصة'
                : 'فتح المنصة ولوحة الإدارة'}
            </button>
          </form>
        </div>
      </section>
    );
  }

  // Case B1: Existing student profile flagged to change default password
  if (user && existingProfile && existingProfile.mustChangePassword) {
    return (
      <section className="max-w-lg mx-auto px-4 py-16">
        <div className="bg-white border border-[#E8DFC8] rounded-xl p-8 space-y-6">
          <div className="space-y-2">
            <p className="text-xs font-medium text-[#0F5A45]">
              {existingProfile.cohortName} · {existingProfile.email}
            </p>
            <h1 className="text-2xl sm:text-3xl font-bold text-[#082E23]">
              تغيير كلمة المرور الافتراضية
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              مرحباً يا {existingProfile.fullName}. لحماية حسابك، يرجى استبدال كلمة المرور الافتراضية بكلمة مرور شخصية جديدة قبل الدخول إلى البوابة.
            </p>
          </div>

          <form onSubmit={handleForceChangePassword} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="force-new-pass" className="block text-sm font-medium text-slate-700">
                كلمة المرور الجديدة (٦ خانات فأكثر)
              </label>
              <input
                id="force-new-pass"
                type="password"
                value={newPersonalPass}
                onChange={(e) => setNewPersonalPass(e.target.value)}
                placeholder="أدخل كلمة مرور شخصية جديدة"
                className="w-full px-4 py-2.5 border border-[#DDD2B5] rounded-lg text-[#082E23] focus:outline-none focus:ring-2 focus:ring-[#0F5A45]/20 focus:border-[#0F5A45]"
                required
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="force-confirm-pass" className="block text-sm font-medium text-slate-700">
                تأكيد كلمة المرور الجديدة
              </label>
              <input
                id="force-confirm-pass"
                type="password"
                value={confirmPersonalPass}
                onChange={(e) => setConfirmPersonalPass(e.target.value)}
                placeholder="أعد كتابة كلمة المرور الجديدة"
                className="w-full px-4 py-2.5 border border-[#DDD2B5] rounded-lg text-[#082E23] focus:outline-none focus:ring-2 focus:ring-[#0F5A45]/20 focus:border-[#0F5A45]"
                required
              />
            </div>

            {errorMsg && (
              <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-3.5 leading-relaxed">
                {errorMsg}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 px-5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 transition-colors cursor-pointer"
            >
              {busy ? 'جارٍ التحديث...' : 'اعتماد كلمة المرور الجديدة ودخول المنصة'}
            </button>
          </form>
        </div>
      </section>
    );
  }

  // Case B2: User verified, profile exists, needs personal secret PIN to unlock portal
  if (user && existingProfile && !pinUnlocked) {
    return (
      <section className="max-w-lg mx-auto px-4 py-16">
        <div className="bg-white border border-[#E8DFC8] rounded-xl p-8 space-y-6">
          <div className="space-y-2">
            <p className="text-xs font-medium text-[#0F5A45]">
              {existingProfile.cohortName} · {existingProfile.email}
            </p>
            <h1 className="text-3xl font-bold text-[#082E23]">
              مرحباً يا {existingProfile.fullName}
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              أدخل الرقم السري الخاص بك لفتح المحاضرات المسجلة والمرفقات العلمية والاختبارات.
            </p>
          </div>

          <form onSubmit={handleVerifyPin} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="unlock-pin" className="block text-sm font-medium text-slate-700">
                الرقم السري للطالب
              </label>
              <div className="relative">
                <input
                  id="unlock-pin"
                  type="password"
                  value={unlockPin}
                  onChange={(e) => setUnlockPin(e.target.value)}
                  placeholder="أدخل الرقم السري"
                  className="w-full px-4 py-2.5 border border-[#DDD2B5] rounded-lg text-[#082E23] focus:outline-none focus:ring-2 focus:ring-[#0F5A45]/20 focus:border-[#0F5A45]"
                  required
                />
                <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-3.5" />
              </div>
            </div>

            {errorMsg && (
              <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">
                {errorMsg}
              </p>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 px-5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 transition-colors cursor-pointer"
            >
              {busy ? 'جارٍ التحقق...' : 'فتح البوابة العلمية'}
            </button>
          </form>
        </div>
      </section>
    );
  }

  // Case C1: Pre-enrolled student from academy roster -> first login -> forced password change from 123456
  if (user && !existingProfile && preEnrolled) {
    return (
      <section className="max-w-xl mx-auto px-4 py-12">
        <div className="bg-white border border-[#E8DFC8] rounded-xl p-8 space-y-6">
          <div className="space-y-2 border-b border-[#EFE8D5] pb-5">
            <p className="text-xs font-medium text-[#0F5A45]">
              مسجّل في {preEnrolled.cohortName} · {user.email}
            </p>
            <h1 className="text-2xl sm:text-3xl font-bold text-[#082E23]">
              مرحباً يا {preEnrolled.fullName}
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              أدرجت إدارة الأكاديمية اسمك وبريدك ضمن الدفعة بكلمة المرور الافتراضية (<span className="font-mono font-semibold text-[#082E23]" dir="ltr">123456</span>). يرجى تعيين كلمة مرور شخصية خاصة بك لإتمام التفعيل.
            </p>
          </div>

          <form onSubmit={handleCompletePreEnrolled} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">الاسم المسجل</label>
                <input
                  type="text"
                  value={fullName || preEnrolled.fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm text-[#082E23]"
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">الدفعة المعينة</label>
                <input
                  type="text"
                  value={preEnrolled.cohortName}
                  disabled
                  className="w-full px-3.5 py-2 border border-[#E8DFC8] bg-[#FBF9F4] text-slate-700 rounded-lg text-sm"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="default-pin-verify" className="block text-xs font-medium text-slate-700">
                كلمة المرور الافتراضية الحالية (من ١ إلى ٦)
              </label>
              <input
                id="default-pin-verify"
                type="password"
                value={defaultPinVerify}
                onChange={(e) => setDefaultPinVerify(e.target.value)}
                className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm text-[#082E23]"
                required
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="pre-new-pass" className="block text-xs font-medium text-slate-700">
                  كلمة المرور الجديدة (٦ خانات فأكثر)
                </label>
                <input
                  id="pre-new-pass"
                  type="password"
                  value={newPersonalPass}
                  onChange={(e) => setNewPersonalPass(e.target.value)}
                  placeholder="اختر كلمة مرور جديدة"
                  className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm text-[#082E23]"
                  required
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="pre-confirm-pass" className="block text-xs font-medium text-slate-700">
                  تأكيد كلمة المرور الجديدة
                </label>
                <input
                  id="pre-confirm-pass"
                  type="password"
                  value={confirmPersonalPass}
                  onChange={(e) => setConfirmPersonalPass(e.target.value)}
                  placeholder="أعد كتابة كلمة المرور"
                  className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm text-[#082E23]"
                  required
                />
              </div>
            </div>

            {errorMsg && (
              <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-3.5 leading-relaxed">
                {errorMsg}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 px-5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 transition-colors cursor-pointer"
            >
              {busy ? 'جارٍ التفعيل...' : 'تغيير كلمة المرور ودخول الدفعة'}
            </button>
          </form>
        </div>
      </section>
    );
  }

  // Case C2 (Restricted Access): Signed-in email NOT registered as student or supervisor
  if (user && !isAdmin && !existingProfile && !preEnrolled) {
    return (
      <section className="max-w-lg mx-auto px-4 py-16">
        <div className="bg-white border border-[#E8DFC8] rounded-xl p-8 space-y-6 text-center">
          <img
            src="/assets/zulfi-emblem.webp"
            alt="شعار أكاديمية زلفى للعلم الشرعي"
            width={80}
            height={80}
            decoding="async"
            className="w-20 h-20 rounded-xl object-cover border border-[#E8DFC8] mx-auto"
          />
          <div className="space-y-2">
            <p className="text-xs font-mono text-[#9E6B0D]" dir="ltr">
              {user.email}
            </p>
            <h1 className="text-2xl font-bold text-[#082E23]">
              {externalError ? 'تعذر إتمام تسجيل الدخول' : 'البريد غير مسجل في قوائم الأكاديمية'}
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              {externalError ||
                'الدخول إلى منصة أكاديمية زلفى مقتصر على الطلبة والمشرفين المدرجة بياناتهم لدى إدارة الأكاديمية فقط. إذا كنت من طلبة الأكاديمية، يُرجى التواصل مع مشرف دفعتك أو الإدارة لإدراج بريدك الإلكتروني.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onSignOut}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>تسجيل الخروج والدخول بحساب آخر</span>
          </button>
        </div>
      </section>
    );
  }

  // Case D1: Dedicated clean login view (no dark hero photo)
  if (loginViewOpen) {
    return (
      <main className="max-w-md mx-auto px-4 py-12">
        <div
          id="login-gate"
          className="bg-white border border-[#E8DFC8] rounded-xl p-7 sm:p-8 space-y-6 shadow-sm"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <img
                src="/assets/zulfi-emblem.webp"
                alt="شعار أكاديمية زلفى للعلم الشرعي"
                width={48}
                height={48}
                decoding="async"
                className="w-12 h-12 rounded-xl object-cover border border-[#E8DFC8]"
              />
              <div>
                <h1 className="text-2xl font-bold text-[#0F5A45]">تسجيل الدخول</h1>
                <p className="text-xs text-slate-500">أكاديمية زلفى للعلوم الشرعية</p>
              </div>
            </div>
            {onSetLoginView && (
              <button
                type="button"
                onClick={() => onSetLoginView(false)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0F5A45] hover:text-[#082E23] px-2.5 py-1.5 rounded-lg hover:bg-[#F5EFE0] transition-colors cursor-pointer"
              >
                <ArrowRight className="w-3.5 h-3.5" />
                <span>الرئيسية</span>
              </button>
            )}
          </div>

          <p className="text-sm text-slate-600 leading-relaxed">
            أدخل البريد الإلكتروني وكلمة المرور المسجلين لك في قوائم الأكاديمية للدخول إلى بوابتك العلمية.
          </p>

          <form onSubmit={handleEmailPasswordSubmit} noValidate className="space-y-4">
            <div className="space-y-1">
              <label htmlFor="auth-email" className="block text-xs font-medium text-slate-700">
                البريد الإلكتروني المسجل
              </label>
              <input
                id="auth-email"
                type="email"
                inputMode="email"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                dir="ltr"
                value={emailInput}
                onChange={(e) => setEmailInput(sanitizeEmailInput(e.target.value))}
                placeholder="student@gmail.com"
                className="w-full px-3.5 py-2.5 border border-[#DDD2B5] rounded-lg text-sm text-[#082E23] focus:outline-none focus:ring-2 focus:ring-[#0F5A45]/20 focus:border-[#0F5A45]"
                required
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="auth-password" className="block text-xs font-medium text-slate-700">
                كلمة المرور
              </label>
              <input
                id="auth-password"
                type="password"
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                placeholder="••••••••"
                className="w-full px-3.5 py-2.5 border border-[#DDD2B5] rounded-lg text-sm text-[#082E23] focus:outline-none focus:ring-2 focus:ring-[#0F5A45]/20 focus:border-[#0F5A45]"
                required
              />
              <p className="text-[11px] text-slate-500 pt-1">
                للدخول الأول إذا تم إدراج بريدك بكلمة مرور افتراضية: استخدم 123456 ثم عيّن كلمة مرورك الخاصة.
              </p>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 px-5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 transition-colors cursor-pointer"
            >
              {busy ? 'جارٍ التحقق...' : 'دخول إلى المنصة'}
            </button>

            <div className="flex justify-end">
              <button
                type="button"
                disabled={busy}
                onClick={handleSendPasswordReset}
                className="text-xs font-medium text-[#0F5A45] hover:underline disabled:opacity-60 cursor-pointer"
              >
                نسيت كلمة المرور؟ إرسال رابط تعيين كلمة مرور إلى البريد
              </button>
            </div>
          </form>

          {(errorMsg || externalError) && (
            <div className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg p-3.5 leading-relaxed space-y-2">
              <p>{errorMsg || externalError}</p>
              {emailAlreadyInUse && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleSendPasswordReset}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-red-300 text-red-800 font-semibold rounded-md hover:bg-red-100 cursor-pointer"
                >
                  إرسال رابط تعيين كلمة مرور إلى البريد الآن
                </button>
              )}
            </div>
          )}
          {infoMsg && (
            <p className="text-xs text-[#0F5A45] bg-[#F5EFE0] border border-[#C89020]/50 rounded-lg p-3 leading-relaxed">
              {infoMsg}
            </p>
          )}

          <div className="pt-4 border-t border-[#EFE8D5] space-y-3">
            <div className="text-xs text-slate-600 flex items-center gap-2">
              <Lock className="w-3.5 h-3.5 text-[#C89020] shrink-0" />
              <span>بوابة محمية ومخصصة للطلبة والمشرفين المعتمدين في الأكاديمية.</span>
            </div>
            {((socialSettings?.facebookUrl && isSafeHttpUrl(socialSettings.facebookUrl)) ||
              (socialSettings?.youtubeUrl && isSafeHttpUrl(socialSettings.youtubeUrl))) && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {socialSettings?.facebookUrl && isSafeHttpUrl(socialSettings.facebookUrl) && (
                  <a
                    href={socialSettings.facebookUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#DDD2B5] bg-[#FFFDF8] text-[#1877F2] hover:bg-[#F5EFE0] text-xs font-medium transition-colors"
                  >
                    <svg className="w-3.5 h-3.5 fill-current" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M22 12c0-5.52-4.48-10-10-10S2 6.48 2 12c0 4.84 3.44 8.87 8 9.8V15H8v-3h2V9.5C10 7.57 11.57 6 13.5 6H16v3h-2c-.55 0-1 .45-1 1v2h3v3h-3v6.95c5.05-.5 9-4.76 9-9.95z" />
                    </svg>
                    <span>صفحة فيسبوك</span>
                  </a>
                )}
                {socialSettings?.youtubeUrl && isSafeHttpUrl(socialSettings.youtubeUrl) && (
                  <a
                    href={socialSettings.youtubeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#DDD2B5] bg-[#FFFDF8] text-[#DC2626] hover:bg-[#F5EFE0] text-xs font-medium transition-colors"
                  >
                    <svg className="w-3.5 h-3.5 fill-current" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M23.5 6.2a3.02 3.02 0 0 0-2.12-2.14C19.52 3.55 12 3.55 12 3.55s-7.52 0-9.38.51A3.02 3.02 0 0 0 .5 6.2 31.3 31.3 0 0 0 0 12a31.3 31.3 0 0 0 .5 5.8 3.02 3.02 0 0 0 2.12 2.14c1.86.51 9.38.51 9.38.51s7.52 0 9.38-.51a3.02 3.02 0 0 0 2.12-2.14A31.3 31.3 0 0 0 24 12a31.3 31.3 0 0 0-.5-5.8zM9.6 15.6V8.4L15.8 12l-6.2 3.6z" />
                    </svg>
                    <span>قناة يوتيوب</span>
                  </a>
                )}
              </div>
            )}
          </div>
        </div>
      </main>
    );
  }

  // Case D2: Public Home Page (Unauthenticated)
  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-8 py-10 space-y-12">
      {/* Full-Width Hero Banner with lighter green gradient */}
      <section className="relative rounded-xl overflow-hidden border border-[#C89020]/50 min-h-[380px] flex flex-col justify-end bg-[#0F5A45]">
        <img
          src="/assets/hero-zulfi.webp"
          alt="مكتبة أكاديمية زلفى للعلم الشرعي"
          referrerPolicy="no-referrer"
          fetchPriority="high"
          decoding="async"
          className="absolute inset-0 w-full h-full object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#082E23]/65 via-[#082E23]/15 to-transparent" />
        <div className="relative z-10 p-8 sm:p-10 space-y-4 text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.55)]">
          <div className="flex items-center gap-3.5">
            <img
              src="/assets/zulfi-emblem.webp"
              alt="شعار أكاديمية زلفى للعلم الشرعي"
              width={56}
              height={56}
              decoding="async"
              className="w-14 h-14 rounded-xl object-cover border border-[#F3D37A]/70 bg-[#FBF9F4] shrink-0"
            />
            <p className="text-xs sm:text-sm font-medium text-[#F3D37A]">
              تأصيل علمي منهجي · دفعات منتظمة · اختبارات مجدولة
            </p>
          </div>
          <h1 className="text-3xl sm:text-5xl font-bold leading-tight text-balance">
            بوابة أكاديمية زلفى للعلم الشرعي
          </h1>
          <p className="text-sm sm:text-base text-[#FBF9F4] max-w-2xl leading-relaxed">
            منصة الطلبة والمشرفين لمتابعة المحاضرات المسجلة وفق خطة كل دفعة، واستعراض المرفقات والملخصات العلمية، وأداء الاختبارات في مواعيدها المحددة.
          </p>
          <div className="pt-1 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => onSetLoginView?.(true)}
              className="inline-flex items-center gap-2 px-6 py-3 bg-[#C89020] hover:bg-[#B07D18] text-white text-sm font-semibold rounded-lg transition-colors shadow-sm cursor-pointer"
            >
              <Lock className="w-4 h-4" />
              <span>تسجيل الدخول إلى البوابة</span>
            </button>
            {socialSettings?.facebookUrl && isSafeHttpUrl(socialSettings.facebookUrl) && (
              <a
                href={socialSettings.facebookUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-4 py-3 bg-white/95 hover:bg-white text-[#1877F2] text-sm font-semibold rounded-lg transition-colors shadow-sm"
              >
                <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M22 12c0-5.52-4.48-10-10-10S2 6.48 2 12c0 4.84 3.44 8.87 8 9.8V15H8v-3h2V9.5C10 7.57 11.57 6 13.5 6H16v3h-2c-.55 0-1 .45-1 1v2h3v3h-3v6.95c5.05-.5 9-4.76 9-9.95z" />
                </svg>
                <span>فيسبوك</span>
              </a>
            )}
            {socialSettings?.youtubeUrl && isSafeHttpUrl(socialSettings.youtubeUrl) && (
              <a
                href={socialSettings.youtubeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-4 py-3 bg-white/95 hover:bg-white text-[#DC2626] text-sm font-semibold rounded-lg transition-colors shadow-sm"
              >
                <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M23.5 6.2a3.02 3.02 0 0 0-2.12-2.14C19.52 3.55 12 3.55 12 3.55s-7.52 0-9.38.51A3.02 3.02 0 0 0 .5 6.2 31.3 31.3 0 0 0 0 12a31.3 31.3 0 0 0 .5 5.8 3.02 3.02 0 0 0 2.12 2.14c1.86.51 9.38.51 9.38.51s7.52 0 9.38-.51a3.02 3.02 0 0 0 2.12-2.14A31.3 31.3 0 0 0 24 12a31.3 31.3 0 0 0-.5-5.8zM9.6 15.6V8.4L15.8 12l-6.2 3.6z" />
                </svg>
                <span>يوتيوب</span>
              </a>
            )}
          </div>
        </div>
      </section>

      {/* Academy Overview & Key Facts (without schedule — schedule is per-cohort inside student portal) */}
      <section
        id="academy-overview"
        aria-label="نبذة عن أكاديمية زلفى للعلوم الشرعية"
        className="bg-white border border-[#E8DFC8] rounded-xl p-6 sm:p-8 space-y-8"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6 border-b border-[#EFE8D5] pb-6">
          <div className="space-y-2 max-w-2xl">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#9E6B0D]">
              <GraduationCap className="w-4 h-4 text-[#C89020]" />
              <span>منهجية الأكاديمية ونظام الدراسة</span>
            </div>
            <h2 className="text-2xl sm:text-3xl font-bold text-[#082E23]">
              {ACADEMY_INFO.name}
            </h2>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
              {ACADEMY_INFO.mission} {ACADEMY_INFO.progressionNote}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-4 sm:gap-6 shrink-0 bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl p-4 sm:px-6">
            <div>
              <p className="text-xs text-slate-500">الرسوم الدراسية</p>
              <p className="text-sm sm:text-base font-bold text-[#0F5A45] mt-1">مجانية بالكامل</p>
            </div>
            <div className="border-r border-[#E8DFC8] pr-4 sm:pr-6">
              <p className="text-xs text-slate-500">مدة الدراسة</p>
              <p className="text-sm sm:text-base font-bold text-[#082E23] mt-1">
                {ACADEMY_INFO.duration}
              </p>
            </div>
          </div>
        </div>

        {/* Full Academy Curriculum Across Levels */}
        <div id="curriculum-subjects" className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-lg font-bold text-[#082E23]">
                المواد التي يتم دراستها بالأكاديمية
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">{ACADEMY_INFO.introLevelNote}</p>
            </div>
            <span className="text-xs font-medium text-[#0F5A45] shrink-0">
              منهج متدرّج على مدار عامين
            </span>
          </div>

          <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl overflow-hidden">
            <div className="grid grid-cols-2 gap-px bg-[#E8DFC8]">
              {ACADEMY_CURRICULUM_SUBJECTS.map((subj) => (
                <div
                  key={subj.title}
                  className="bg-[#FBF9F4] p-3 sm:p-4 flex items-start gap-2 sm:gap-2.5"
                >
                  <BookOpen className="w-3.5 h-3.5 text-[#C89020] shrink-0 mt-1" />
                  <div className="min-w-0">
                    <p className="text-xs sm:text-sm font-bold text-[#082E23] leading-snug">
                      {subj.title}
                    </p>
                    <p className="text-[11px] sm:text-xs text-slate-600 mt-0.5 leading-relaxed">
                      {subj.detail}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
