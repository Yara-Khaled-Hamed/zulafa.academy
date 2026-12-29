import { useEffect, useState, type FormEvent } from 'react';
import {
  EmailAuthProvider,
  reauthenticateWithCredential,
  updatePassword,
  type User,
} from 'firebase/auth';
import { Bell, KeyRound, ShieldCheck, Smartphone, UserCog, X } from 'lucide-react';
import {
  saveAdminDisplayName,
  saveAdminOwnPassword,
  updateStudentOwnAccount,
} from '../lib/academyService';
import {
  diagnoseAndTestDevicePush,
  disableStudentPushNotifications,
  enableStudentPushNotifications,
  getMyDevicePushStatus,
  getPushSupportInfo,
  readLocalPushSyncState,
  syncPushSubscriptionIfGranted,
} from '../lib/pushNotifications';
import type { StudentProfile } from '../types/academy';

interface AccountSettingsModalProps {
  user: User;
  studentProfile: StudentProfile | null;
  fallbackCohortId?: string;
  isAdmin: boolean;
  adminUnlocked: boolean;
  adminName?: string | null;
  onProfileUpdated: (profile: StudentProfile) => void;
  onAdminPasswordUpdated: (newHash: string) => void;
  onAdminNameUpdated?: (name: string) => void;
  onClose: () => void;
}

export function AccountSettingsModal({
  user,
  studentProfile,
  fallbackCohortId,
  isAdmin,
  adminUnlocked,
  adminName,
  onProfileUpdated,
  onAdminPasswordUpdated,
  onAdminNameUpdated,
  onClose,
}: AccountSettingsModalProps) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const [fullName, setFullName] = useState(studentProfile?.fullName || user.displayName || '');
  const [phone, setPhone] = useState(studentProfile?.phone || '');
  const [currentAuthPassword, setCurrentAuthPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [needsReauth, setNeedsReauth] = useState(false);

  const [supervisorDisplayName, setSupervisorDisplayName] = useState(
    adminName || user.displayName || ''
  );
  const [newAdminPass, setNewAdminPass] = useState('');
  const [confirmAdminPass, setConfirmAdminPass] = useState('');

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const effectivePushCohortId = studentProfile?.cohortId || fallbackCohortId || '';
  const [pushSupport, setPushSupport] = useState(() => getPushSupportInfo());
  const [pushEnabled, setPushEnabled] = useState(() => {
    const localSync = readLocalPushSyncState(user.uid);
    return Boolean(
      localSync?.enabled &&
        localSync?.webPushActive &&
        getPushSupportInfo().permission === 'granted'
    );
  });
  const [pushBusy, setPushBusy] = useState(false);
  const [pushDiagBusy, setPushDiagBusy] = useState(false);
  const [pushChecked, setPushChecked] = useState(false);
  const [otherActivePushCount, setOtherActivePushCount] = useState(0);

  useEffect(() => {
    let active = true;
    const initialSupport = getPushSupportInfo();
    if (!initialSupport.isStandalone) {
      setPushChecked(true);
      return;
    }
    const loadPush = async () => {
      const localSync = readLocalPushSyncState(user.uid);
      if (
        effectivePushCohortId &&
        initialSupport.permission === 'granted' &&
        !localSync?.explicitlyDisabled
      ) {
        await syncPushSubscriptionIfGranted({
          uid: user.uid,
          cohortId: effectivePushCohortId,
        }).catch(() => {});
      }
      const status = await getMyDevicePushStatus(user.uid);
      if (!active) return;
      setPushSupport({
        supported: status.supported,
        pushManagerSupported: status.pushManagerSupported,
        isStandalone: status.isStandalone,
        needsIosInstall: status.needsIosInstall,
        inAppBrowser: status.inAppBrowser,
        permission: status.permission,
        vapidConfigured: status.vapidConfigured,
      });
      setPushEnabled(status.readyForBackgroundPush);
      setOtherActivePushCount(status.otherActiveCount);
      setPushChecked(true);
    };
    void loadPush();
    return () => {
      active = false;
    };
  }, [effectivePushCohortId, user.uid]);

  const hasPasswordProvider = user.providerData.some((p) => p.providerId === 'password');

  const handleSaveStudent = async (e: FormEvent) => {
    e.preventDefault();
    if (!studentProfile) return;
    setErrorMsg('');
    setSuccessMsg('');

    const cleanName = fullName.trim();
    if (cleanName.length < 2) {
      setErrorMsg('يرجى إدخال الاسم الكامل (حرفين على الأقل).');
      return;
    }

    const wantsPasswordChange = newPassword.trim().length > 0;
    if (wantsPasswordChange) {
      if (newPassword.trim().length < 6) {
        setErrorMsg('يجب أن تتكون كلمة المرور الجديدة من 6 أحرف أو أرقام على الأقل.');
        return;
      }
      if (newPassword.trim() !== confirmPassword.trim()) {
        setErrorMsg('كلمتا المرور غير متطابقتين.');
        return;
      }
    }

    setBusy(true);
    try {
      if (wantsPasswordChange && hasPasswordProvider && user.email) {
        try {
          if (needsReauth && currentAuthPassword) {
            const cred = EmailAuthProvider.credential(user.email, currentAuthPassword);
            await reauthenticateWithCredential(user, cred);
          }
          await updatePassword(user, newPassword.trim());
        } catch (authErr: unknown) {
          const code = (authErr as { code?: string })?.code;
          if (code === 'auth/requires-recent-login') {
            setNeedsReauth(true);
            setErrorMsg('لتحديث كلمة مرور تسجيل الدخول، يرجى إدخال كلمة المرور الحالية أولاً ثم إعادة الحفظ.');
            setBusy(false);
            return;
          }
          if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
            setErrorMsg('كلمة المرور الحالية غير صحيحة.');
            setBusy(false);
            return;
          }
        }
      }

      const updated = await updateStudentOwnAccount({
        uid: studentProfile.uid,
        fullName: cleanName,
        ...(phone.trim() !== (studentProfile.phone || '') ? { phone: phone.trim() } : {}),
        newPinPlain: wantsPasswordChange ? newPassword.trim() : undefined,
        clearMustChangePassword: Boolean(studentProfile.mustChangePassword),
        currentProfile: studentProfile,
      });
      onProfileUpdated(updated);
      setNewPassword('');
      setConfirmPassword('');
      setCurrentAuthPassword('');
      setNeedsReauth(false);
      setSuccessMsg('تم تحديث بيانات الحساب وكلمة المرور بنجاح.');
    } catch (err: unknown) {
      const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      if (msg.includes('permission')) {
        setErrorMsg('تعذر حفظ التعديلات حالياً. يرجى المحاولة بعد قليل أو التواصل مع إدارة الأكاديمية.');
      } else {
        setErrorMsg('تعذر تحديث بيانات الحساب. حاول مرة أخرى.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSaveAdminSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!user.email) return;
    setErrorMsg('');
    setSuccessMsg('');

    const cleanAdminName = supervisorDisplayName.trim();
    const wantsPassChange = newAdminPass.trim().length > 0;
    const wantsNameChange = cleanAdminName.length > 0 && cleanAdminName !== (adminName || '');

    if (!wantsPassChange && !wantsNameChange) {
      if (cleanAdminName.length > 0 && cleanAdminName.length < 2) {
        setErrorMsg('يجب أن يتكون اسم المشرف من حرفين على الأقل.');
      } else {
        setErrorMsg('أدخل اسم المشرف أو كلمة المرور الجديدة للحفظ.');
      }
      return;
    }

    if (cleanAdminName.length > 0 && cleanAdminName.length < 2) {
      setErrorMsg('يجب أن يتكون اسم المشرف من حرفين على الأقل.');
      return;
    }

    if (wantsPassChange) {
      if (newAdminPass.trim().length < 4) {
        setErrorMsg('يجب أن تتكون كلمة مرور المشرف من 4 خانات على الأقل.');
        return;
      }
      if (newAdminPass.trim() !== confirmAdminPass.trim()) {
        setErrorMsg('كلمتا مرور المشرف غير متطابقتين.');
        return;
      }
    }

    setBusy(true);
    try {
      const effectiveName = cleanAdminName || adminName || user.displayName || studentProfile?.fullName || 'مشرف الأكاديمية';
      if (wantsPassChange) {
        const cleanAdminPass = newAdminPass.trim();
        if (hasPasswordProvider && cleanAdminPass.length >= 6) {
          try {
            await updatePassword(user, cleanAdminPass);
          } catch {
            // Proceed updating admin hash even if recent-login reauth is required
          }
        }
        const nextHash = await saveAdminOwnPassword({
          uid: user.uid,
          email: user.email,
          name: effectiveName,
          plainPassword: cleanAdminPass,
        });
        onAdminPasswordUpdated(nextHash);
        setNewAdminPass('');
        setConfirmAdminPass('');
      } else if (wantsNameChange) {
        await saveAdminDisplayName({
          uid: user.uid,
          email: user.email,
          name: cleanAdminName,
        });
      }

      if (cleanAdminName.length >= 2) {
        onAdminNameUpdated?.(cleanAdminName);
      }

      setSuccessMsg(
        wantsPassChange
          ? 'تم تحديث بيانات المشرف وكلمة المرور بنجاح.'
          : 'تم تحديث اسم المشرف بنجاح.'
      );
    } catch {
      setErrorMsg('تعذر تحديث بيانات المشرف.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#082E23]/60 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="إعدادات الحساب"
    >
      <div className="bg-white border border-[#E8DFC8] rounded-xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-6 space-y-6">
        <div className="flex items-center justify-between border-b border-[#E8DFC8] pb-4">
          <div className="flex items-center gap-2.5">
            <UserCog className="w-5 h-5 text-[#C89020]" />
            <div>
              <h2 className="text-lg font-bold text-[#082E23]">إعدادات الحساب وكلمة المرور</h2>
              <p className="text-xs text-slate-500 font-mono" dir="ltr">
                {user.email}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 border border-[#E8DFC8] rounded-lg text-slate-500 hover:text-[#082E23] hover:bg-[#F5EFE0] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {errorMsg && (
          <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-3 leading-relaxed">
            {errorMsg}
          </p>
        )}
        {successMsg && (
          <p className="text-xs text-[#0F5A45] bg-[#F5EFE0] border border-[#C89020]/50 rounded-lg p-3 leading-relaxed font-medium">
            {successMsg}
          </p>
        )}

        {studentProfile && (
          <form onSubmit={handleSaveStudent} className="space-y-4">
            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-700">الاسم الكامل للطالب</label>
              <input
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                required
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-700">الدفعة الدراسية</label>
              <input
                type="text"
                value={studentProfile.cohortName}
                disabled
                className="w-full px-3.5 py-2 border border-[#E8DFC8] bg-[#FBF9F4] text-slate-600 rounded-lg text-sm"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-700">
                رقم الهاتف / الواتساب (اختياري)
              </label>
              <input
                type="tel"
                dir="ltr"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="مثال: 01012345678 أو +9665..."
                className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm font-mono"
              />
            </div>

            {needsReauth && (
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">كلمة المرور الحالية</label>
                <input
                  type="password"
                  value={currentAuthPassword}
                  onChange={(e) => setCurrentAuthPassword(e.target.value)}
                  placeholder="أدخل كلمة المرور الحالية"
                  className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                  required
                />
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">
                  كلمة مرور جديدة (اختياري)
                </label>
                <div className="relative">
                  <input
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="٦ خانات فأكثر"
                    className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                  />
                  <KeyRound className="w-3.5 h-3.5 text-[#C89020] absolute left-3 top-3" />
                </div>
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">تأكيد كلمة المرور</label>
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="أعد كتابة كلمة المرور"
                  className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 px-5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer"
            >
              {busy ? 'جارٍ الحفظ...' : 'حفظ بيانات الطالب'}
            </button>
          </form>
        )}

        {effectivePushCohortId &&
          pushSupport.isStandalone &&
          pushSupport.supported && (
            <div
              className={`space-y-3 ${studentProfile ? 'pt-4 border-t border-[#E8DFC8]' : ''}`}
            >
              <div className="flex items-start gap-2">
                <Bell className="w-4 h-4 text-[#C89020] shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <p className="text-xs font-bold text-[#082E23]">
                    إشعارات هذا الجهاز (الجوال / المتصفح)
                  </p>
                  <p className="text-[11px] text-slate-600 leading-relaxed">
                    {pushSupport.inAppBrowser
                      ? 'تفتحين المنصة من متصفح داخلي (مثل واتساب أو تيليجرام). افتحي الرابط في Chrome أو Safari لتصلك الإشعارات خارج التطبيق.'
                      : pushSupport.needsIosInstall
                      ? 'على الآيفون والآيباد: أضيفي التطبيق إلى «الشاشة الرئيسية» ثم افتحيه من الأيقونة لتفعيل الإشعارات.'
                      : !pushChecked
                      ? 'جارٍ التحقق من حالة ربط هذا الجهاز...'
                      : pushEnabled
                      ? 'هذا الجهاز مفعّل ومربوط بقاعدة البيانات — ستصلك التنبيهات خارج التطبيق.'
                      : otherActivePushCount > 0
                      ? `إشعارات حسابك مفعّلة بالفعل (${otherActivePushCount} متصفح/تطبيق)، وستصلك التنبيهات بشكل طبيعي دون الحاجة لتفعيلهما معاً.`
                      : 'هذا الجهاز غير مربوط لاستقبال إشعارات الخلفية بعد.'}
                  </p>
                </div>
              </div>

              {!pushSupport.needsIosInstall && !pushSupport.inAppBrowser && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={pushBusy || pushDiagBusy}
                    onClick={async () => {
                      setPushBusy(true);
                      setErrorMsg('');
                      setSuccessMsg('');
                      try {
                        if (pushEnabled) {
                          await disableStudentPushNotifications(user.uid);
                          setPushEnabled(false);
                          setSuccessMsg('تم إيقاف إشعارات هذا الجهاز.');
                        } else {
                          const res = await enableStudentPushNotifications({
                            uid: user.uid,
                            cohortId: effectivePushCohortId,
                          });
                          const verified = await getMyDevicePushStatus(user.uid);
                          setPushSupport({
                            supported: verified.supported,
                            pushManagerSupported: verified.pushManagerSupported,
                            isStandalone: verified.isStandalone,
                            needsIosInstall: verified.needsIosInstall,
                            inAppBrowser: verified.inAppBrowser,
                            permission: verified.permission,
                            vapidConfigured: verified.vapidConfigured,
                          });
                          setOtherActivePushCount(verified.otherActiveCount);
                          if (res.status === 'enabled' && verified.readyForBackgroundPush) {
                            setPushEnabled(true);
                            setSuccessMsg('تم تفعيل وربط هذا الجهاز لإشعارات الخلفية بنجاح.');
                          } else if (res.status === 'enabled') {
                            setPushEnabled(false);
                            setErrorMsg(
                              res.errorReason ||
                                'تعذر تسجيل هذا الجهاز لاستقبال الإشعارات في الخلفية.'
                            );
                          } else if (res.status === 'denied') {
                            setErrorMsg('تم حظر إذن الإشعارات في المتصفح. اسمحي بالإشعارات من إعدادات الموقع أولاً.');
                          } else {
                            setErrorMsg('المتصفح الحالي لا يدعم إشعارات الويب.');
                          }
                        }
                      } catch {
                        setErrorMsg('تعذر تحديث إعدادات الإشعارات حالياً.');
                      } finally {
                        setPushBusy(false);
                      }
                    }}
                    className={`px-3.5 py-2 text-xs font-semibold rounded-lg border cursor-pointer shrink-0 disabled:opacity-60 ${
                      pushEnabled
                        ? 'border-[#DDD2B5] bg-white text-slate-700 hover:bg-[#F5EFE0]'
                        : 'border-[#0F5A45] bg-[#0F5A45] text-white hover:bg-[#0B4635]'
                    }`}
                  >
                    {pushBusy
                      ? 'جارٍ التنفيذ...'
                      : pushEnabled
                      ? 'إيقاف الإشعارات'
                      : otherActivePushCount > 0
                      ? 'ربط هذا المتصفح أيضاً'
                      : 'تفعيل الإشعارات'}
                  </button>

                  <button
                    type="button"
                    disabled={pushDiagBusy || pushBusy}
                    onClick={async () => {
                      setPushDiagBusy(true);
                      setErrorMsg('');
                      setSuccessMsg('');
                      try {
                        const diag = await diagnoseAndTestDevicePush({
                          uid: user.uid,
                          cohortId: effectivePushCohortId,
                        });
                        setPushEnabled(diag.readyForBackgroundPush);
                        if (diag.ok) {
                          setSuccessMsg(diag.message);
                        } else {
                          setErrorMsg(diag.message);
                        }
                      } catch {
                        setErrorMsg('تعذر فحص حالة إشعارات هذا الجهاز.');
                      } finally {
                        setPushDiagBusy(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-[#C89020] bg-[#FFFDF8] text-[#082E23] hover:bg-[#F5EFE0] cursor-pointer disabled:opacity-60"
                  >
                    <Smartphone className="w-3.5 h-3.5 text-[#C89020]" />
                    <span>{pushDiagBusy ? 'جارٍ الفحص والتجربة...' : 'فحص وتجربة إشعار هذا الهاتف'}</span>
                  </button>
                </div>
              )}
            </div>
          )}

        {isAdmin && adminUnlocked && (
          <form
            onSubmit={handleSaveAdminSettings}
            className={`space-y-4 ${studentProfile ? 'pt-5 border-t border-[#E8DFC8]' : ''}`}
          >
            <div className="flex items-center gap-2 text-sm font-bold text-[#082E23]">
              <ShieldCheck className="w-4 h-4 text-[#C89020]" />
              <span>بيانات المشرف وكلمة المرور الإدارية</span>
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-700">اسم المشرف</label>
              <input
                type="text"
                value={supervisorDisplayName}
                onChange={(e) => setSupervisorDisplayName(e.target.value)}
                placeholder="مثال: أ. يارا خالد"
                className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">
                  كلمة مرور المشرف الجديدة (اختياري)
                </label>
                <input
                  type="password"
                  value={newAdminPass}
                  onChange={(e) => setNewAdminPass(e.target.value)}
                  placeholder="٤ خانات فأكثر"
                  className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">تأكيد كلمة مرور المشرف</label>
                <input
                  type="password"
                  value={confirmAdminPass}
                  onChange={(e) => setConfirmAdminPass(e.target.value)}
                  placeholder="أعد كتابة الكلمة"
                  className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 px-5 border border-[#0F5A45] text-[#0F5A45] text-sm font-medium rounded-lg hover:bg-[#0F5A45]/5 disabled:opacity-60 cursor-pointer"
            >
              {busy ? 'جارٍ الحفظ...' : 'حفظ بيانات المشرف'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
