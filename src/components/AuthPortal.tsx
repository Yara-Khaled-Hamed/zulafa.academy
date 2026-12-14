import { useState, type FormEvent } from 'react';
import {
  createUserWithEmailAndPassword,
  EmailAuthProvider,
  reauthenticateWithCredential,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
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
import { auth, googleProvider, sha256Hex } from '../lib/firebase';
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
import type { PreEnrolledStudent, StudentProfile } from '../types/academy';

interface AuthPortalProps {
  user: User | null;
  existingProfile: StudentProfile | null;
  pinUnlocked: boolean;
  isAdmin: boolean;
  adminUnlocked: boolean;
  adminPasswordHash: string | null;
  preEnrolled: PreEnrolledStudent | null;
  loginViewOpen?: boolean;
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
  preEnrolled,
  loginViewOpen = false,
  onSetLoginView,
  onPinUnlocked,
  onProfileSaved,
  onAdminUnlocked,
  onSignOut,
}: AuthPortalProps) {
  const [authMode, setAuthMode] = useState<'google' | 'password'>('password');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [showPopupRetry, setShowPopupRetry] = useState(false);
  const [infoMsg, setInfoMsg] = useState('');

  const isInIframe = typeof window !== 'undefined' && window.self !== window.top;

  const classifyOperationFailure = (err: unknown, fallbackMsg: string) => {
    const rawMsg = (err instanceof Error ? err.message : String(err)).toLowerCase();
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
  const [defaultPinVerify, setDefaultPinVerify] = useState('123456');
  const [newPersonalPass, setNewPersonalPass] = useState('');
  const [confirmPersonalPass, setConfirmPersonalPass] = useState('');

  const handleGoogleSignIn = async () => {
    setErrorMsg('');
    setShowPopupRetry(false);
    setInfoMsg('');
    setBusy(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-closed-by-user') {
        setErrorMsg('تم إغلاق نافذة تسجيل الدخول قبل إتمام العملية. يمكنك المحاولة مرة أخرى.');
      } else if (code === 'auth/popup-blocked' || code === 'auth/cancelled-popup-request') {
        setShowPopupRetry(!isInIframe);
        setErrorMsg(
          'حظر المتصفح نافذة تسجيل الدخول المنبثقة. يمكنك السماح بالنوافذ المنبثقة أو تسجيل الدخول عبر البريد الإلكتروني وكلمة المرور.'
        );
      } else if (code === 'auth/unauthorized-domain' || code === 'auth/operation-not-allowed') {
        setErrorMsg(
          'الدخول السريع عبر Google غير متاح على هذا الرابط حالياً. يمكنك الدخول باستخدام البريد الإلكتروني وكلمة المرور.'
        );
      } else if (code === 'auth/network-request-failed') {
        setErrorMsg('تعذر الاتصال بالخدمة حالياً. يرجى التحقق من اتصال الإنترنت والمحاولة مرة أخرى.');
      } else {
        setErrorMsg('تعذر إتمام تسجيل الدخول عبر Google حالياً. يرجى المحاولة مرة أخرى أو استخدام البريد وكلمة المرور.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleRedirectFallback = async () => {
    setErrorMsg('');
    setShowPopupRetry(false);
    setBusy(true);
    try {
      await signInWithRedirect(auth, googleProvider);
    } catch {
      setErrorMsg('تعذر إتمام تسجيل الدخول حالياً. يرجى المحاولة باستخدام البريد وكلمة المرور.');
      setBusy(false);
    }
  };

  const handleEmailPasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setShowPopupRetry(false);
    setInfoMsg('');
    const trimmedEmail = emailInput.trim();
    if (!trimmedEmail || !passwordInput) {
      setErrorMsg('يرجى إدخال البريد الإلكتروني وكلمة المرور.');
      return;
    }
    setBusy(true);
    try {
      try {
        await signInWithEmailAndPassword(auth, trimmedEmail, passwordInput);
      } catch (loginErr: unknown) {
        const loginCode = (loginErr as { code?: string })?.code || '';
        // First-time login for pre-enrolled Excel roster students using default 123456 password
        if (
          (loginCode === 'auth/invalid-credential' || loginCode === 'auth/user-not-found') &&
          passwordInput.trim() === '123456'
        ) {
          try {
            await createUserWithEmailAndPassword(auth, trimmedEmail, '123456');
            return;
          } catch (createErr: unknown) {
            const createCode = (createErr as { code?: string })?.code || '';
            if (createCode === 'auth/email-already-in-use') {
              throw loginErr;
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
        setErrorMsg('البريد الإلكتروني أو كلمة المرور غير صحيحة. يرجى التحقق والمحاولة مرة أخرى.');
      } else if (code === 'auth/invalid-email') {
        setErrorMsg('صيغة البريد الإلكتروني غير صحيحة.');
      } else if (code === 'auth/too-many-requests') {
        setErrorMsg('تم إجراء عدة محاولات متتالية خلال وقت قصير. يرجى الانتظار قليلاً ثم المحاولة مرة أخرى.');
      } else if (code === 'auth/network-request-failed') {
        setErrorMsg('تعذر الاتصال بالخادم حالياً. يرجى التحقق من اتصال الإنترنت والمحاولة مرة أخرى.');
      } else if (code === 'auth/operation-not-allowed') {
        setErrorMsg('تسجيل الدخول عبر البريد غير متاح حالياً. يمكنك الدخول باستخدام حساب Google.');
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
      if (code === 'auth/requires-recent-login' && fallbackCurrentPass) {
        try {
          const cred = EmailAuthProvider.credential(user.email, fallbackCurrentPass);
          await reauthenticateWithCredential(user, cred);
          await updatePassword(user, newPass);
        } catch {
          // Keep Firestore pinHash updated even if Auth reauth could not complete silently
        }
      }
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
          name: user.displayName || 'مشرف الأكاديمية',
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
      await syncAuthPasswordIfPresent(cleanNew, '123456');
      const updated = await updateStudentOwnAccount({
        uid: user.uid,
        fullName: existingProfile.fullName,
        newPinPlain: cleanNew,
        clearMustChangePassword: true,
      });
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
        cohortId: preEnrolled.cohortId,
        cohortName: preEnrolled.cohortName,
        pinPlain: cleanNew,
        mustChangePassword: false,
      });
      await markPreEnrolledClaimed(preEnrolled.email);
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
              <span>حساب إداري مصرح له</span>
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
            src="/assets/aistudio/Emerald_and_Gold_Islamic_Academy_Emblem_8f65a89c.png"
            alt="شعار أكاديمية زلفى للعلم الشرعي"
            className="w-20 h-20 rounded-xl object-cover border border-[#E8DFC8] mx-auto"
          />
          <div className="space-y-2">
            <p className="text-xs font-mono text-[#9E6B0D]" dir="ltr">
              {user.email}
            </p>
            <h1 className="text-2xl font-bold text-[#082E23]">
              البريد غير مسجل في قوائم الأكاديمية
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              الدخول إلى منصة أكاديمية زلفى مقتصر على الطلبة والمشرفين المدرجة بياناتهم لدى إدارة الأكاديمية فقط. إذا كنت من طلبة الأكاديمية، يُرجى التواصل مع مشرف دفعتك أو الإدارة لإدراج بريدك الإلكتروني.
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
                src="/assets/aistudio/Emerald_and_Gold_Islamic_Academy_Emblem_8f65a89c.png"
                alt="شعار أكاديمية زلفى للعلم الشرعي"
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
            الدخول مخصص للطلبة والمشرفين المسجلين في قوائم الأكاديمية فقط.
          </p>

          {/* Segmented Mode Control */}
          <div className="grid grid-cols-2 gap-1 p-1 bg-[#F5EFE0] rounded-lg">
            <button
              type="button"
              onClick={() => {
                setAuthMode('password');
                setErrorMsg('');
                setShowPopupRetry(false);
              }}
              className={`py-2 px-3 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                authMode === 'password'
                  ? 'bg-white text-[#0F5A45] shadow-sm'
                  : 'text-slate-600 hover:text-[#082E23]'
              }`}
            >
              البريد وكلمة المرور
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode('google');
                setErrorMsg('');
                setShowPopupRetry(false);
              }}
              className={`py-2 px-3 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                authMode === 'google'
                  ? 'bg-white text-[#0F5A45] shadow-sm'
                  : 'text-slate-600 hover:text-[#082E23]'
              }`}
            >
              حساب Google
            </button>
          </div>

          {authMode === 'password' ? (
            <form onSubmit={handleEmailPasswordSubmit} className="space-y-4">
              <div className="space-y-1">
                <label htmlFor="auth-email" className="block text-xs font-medium text-slate-700">
                  البريد الإلكتروني المسجل
                </label>
                <input
                  id="auth-email"
                  type="email"
                  dir="ltr"
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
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
                  للدخول الأول بعد تسجيل الإدارة لبياناتك: كلمة المرور الافتراضية هي 123456.
                </p>
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full py-2.5 px-5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 transition-colors cursor-pointer"
              >
                {busy ? 'جارٍ التحقق...' : 'دخول إلى المنصة'}
              </button>
            </form>
          ) : (
            <div className="space-y-4 pt-1">
              <p className="text-sm text-slate-600 leading-relaxed">
                سجّل الدخول بحساب Google المعتمد لك لدى الأكاديمية للوصول المباشر إلى دفعتك وموادك العلمية.
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={handleGoogleSignIn}
                className="w-full py-3 px-5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 transition-colors flex items-center justify-center gap-2.5 cursor-pointer"
              >
                <ShieldCheck className="w-5 h-5 text-[#F3D37A]" />
                <span>{busy ? 'جارٍ الاتصال...' : 'تسجيل الدخول بحساب Google'}</span>
              </button>
            </div>
          )}

          {errorMsg && (
            <div className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg p-3.5 space-y-2 leading-relaxed">
              <p>{errorMsg}</p>
              {showPopupRetry && !isInIframe && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleGoogleRedirectFallback}
                  className="px-3 py-1.5 bg-white border border-red-300 text-red-900 rounded-md font-medium hover:bg-red-100/60 cursor-pointer"
                >
                  المحاولة بطريقة الدخول البديلة
                </button>
              )}
            </div>
          )}
          {infoMsg && (
            <p className="text-xs text-[#0F5A45] bg-[#F5EFE0] border border-[#C89020]/50 rounded-lg p-3 leading-relaxed">
              {infoMsg}
            </p>
          )}

          <div className="pt-4 border-t border-[#EFE8D5] text-xs text-slate-600 flex items-center gap-2">
            <Lock className="w-3.5 h-3.5 text-[#C89020] shrink-0" />
            <span>بوابة محمية ومخصصة للطلبة والمشرفين المعتمدين في الأكاديمية.</span>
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
          src="/src/assets/images/hero_zulfi_academy_1797191165439.jpg"
          alt="مكتبة أكاديمية زلفى للعلم الشرعي"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#082E23]/65 via-[#082E23]/15 to-transparent" />
        <div className="relative z-10 p-8 sm:p-10 space-y-4 text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.55)]">
          <div className="flex items-center gap-3.5">
            <img
              src="/assets/aistudio/Emerald_and_Gold_Islamic_Academy_Emblem_8f65a89c.png"
              alt="شعار أكاديمية زلفى للعلم الشرعي"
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
          <div className="pt-1">
            <button
              type="button"
              onClick={() => onSetLoginView?.(true)}
              className="inline-flex items-center gap-2 px-6 py-3 bg-[#C89020] hover:bg-[#B07D18] text-white text-sm font-semibold rounded-lg transition-colors shadow-sm cursor-pointer"
            >
              <Lock className="w-4 h-4" />
              <span>تسجيل الدخول إلى البوابة</span>
            </button>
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

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
            {ACADEMY_CURRICULUM_SUBJECTS.map((subj) => (
              <div
                key={subj.title}
                className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg px-4 py-3 flex items-start gap-2.5"
              >
                <BookOpen className="w-4 h-4 text-[#C89020] shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-sm font-bold text-[#082E23]">{subj.title}</p>
                  {subj.detail && (
                    <p className="text-[11px] text-slate-600 mt-0.5 leading-snug">{subj.detail}</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>
    </main>
  );
}
