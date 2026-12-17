import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  KeyRound,
  RefreshCw,
  Search,
  Send,
  Smartphone,
  Users,
  X,
} from 'lucide-react';
import { auth } from '../lib/firebase';
import {
  countPushSubscriptionsForCohort,
  countRegisteredStudents,
  disableStalePushSubscriptions,
  listAllLectures,
  listAllQuizzes,
  listAllStudents,
  listPushSubscriptionsForCohort,
  saveCohortNotificationMeta,
} from '../lib/academyService';
import {
  dispatchFreeBroadcast,
  enableStudentPushNotifications,
  fetchAdminVapidKeyPair,
  fetchServerVapidPublicKeyDetailed,
  getMyDevicePushStatus,
  getPushSupportInfo,
  isNotificationLoggedOnServer,
  readDispatchedRefs,
  readLocalPushSyncState,
  removeDispatchedRef,
  sendSelfTestWebPushNotification,
  sendTargetTestWebPushNotification,
  syncPushSubscriptionIfGranted,
  writeDispatchedRef,
  type BroadcastProgress,
} from '../lib/pushNotifications';
import type { Cohort, Lecture, PushSubscriptionRecord, Quiz, StudentProfile } from '../types/academy';

interface AdminNotificationsTabProps {
  cohorts: Cohort[];
  onFeedback: (fb: { type: 'ok' | 'err'; text: string } | null) => void;
  onDataChanged?: () => void;
}

export function AdminNotificationsTab({
  cohorts,
  onFeedback,
  onDataChanged,
}: AdminNotificationsTabProps) {
  const [autoBusy, setAutoBusy] = useState(false);
  const [autoResult, setAutoResult] = useState<{
    dueLectures: number;
    dueQuizzes: number;
    dispatchedCount: number;
    skippedAlreadySent: number;
    webPushSent: number;
  } | null>(null);

  const [targetCohortId, setTargetCohortId] = useState('all');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [targetUrl, setTargetUrl] = useState('/#/');
  const [manualBusy, setManualBusy] = useState(false);

  const [registeredCount, setRegisteredCount] = useState<number | null>(null);
  const [targetRegisteredCount, setTargetRegisteredCount] = useState<number | null>(null);
  const [subCount, setSubCount] = useState<number | null>(null);
  const [targetCohortSubCount, setTargetCohortSubCount] = useState<number | null>(null);
  const [serverKeyStatus, setServerKeyStatus] = useState<{
    persistent: boolean;
  } | null>(null);
  const [serverKeyError, setServerKeyError] = useState('');
  const [vapidPair, setVapidPair] = useState<{
    publicKey: string;
    privateKey: string;
    persistent: boolean;
  } | null>(null);
  const [vapidLoading, setVapidLoading] = useState(false);
  const [dispatchProgress, setDispatchProgress] = useState<{
    source: 'auto' | 'manual';
    progress: BroadcastProgress;
  } | null>(null);
  const [myDeviceStatus, setMyDeviceStatus] = useState<Awaited<
    ReturnType<typeof getMyDevicePushStatus>
  > | null>(null);
  const [activatingMyDevice, setActivatingMyDevice] = useState(false);
  const [testingMyDevice, setTestingMyDevice] = useState(false);

  const [showDevicesList, setShowDevicesList] = useState(false);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [registeredDevices, setRegisteredDevices] = useState<PushSubscriptionRecord[]>([]);
  const [studentsByUid, setStudentsByUid] = useState<Map<string, StudentProfile>>(new Map());
  const [devicesVisibleCount, setDevicesVisibleCount] = useState(80);
  const [deviceSearch, setDeviceSearch] = useState('');
  const [testingTargetId, setTestingTargetId] = useState<string | null>(null);
  const manualDispatchLockRef = useRef(false);
  const autoDispatchLockRef = useRef(false);

  const devicePlatformStats = useMemo(() => {
    let androidPwa = 0;
    let iosPwa = 0;
    let web = 0;
    for (const d of registeredDevices) {
      if (d.platform === 'android-pwa') androidPwa += 1;
      else if (d.platform === 'ios-pwa') iosPwa += 1;
      else web += 1;
    }
    return { androidPwa, iosPwa, web };
  }, [registeredDevices]);

  const filteredDevices = useMemo(() => {
    const q = deviceSearch.trim().toLowerCase();
    if (!q) return registeredDevices;
    return registeredDevices.filter((dev) => {
      const studentMatch = studentsByUid.get(dev.uid);
      return (
        (studentMatch?.fullName || '').toLowerCase().includes(q) ||
        (studentMatch?.email || '').toLowerCase().includes(q) ||
        dev.uid.toLowerCase().includes(q)
      );
    });
  }, [registeredDevices, studentsByUid, deviceSearch]);

  useEffect(() => {
    setDevicesVisibleCount(80);
  }, [deviceSearch, showDevicesList]);

  const loadRegisteredDevicesList = useCallback(async () => {
    setDevicesLoading(true);
    try {
      const [subs, students] = await Promise.all([
        listPushSubscriptionsForCohort('all'),
        listAllStudents(undefined, false).catch(() => [] as StudentProfile[]),
      ]);
      const studentMap = new Map<string, StudentProfile>();
      for (const st of students) {
        if (st.uid) studentMap.set(st.uid, st);
      }
      setStudentsByUid(studentMap);
      setRegisteredDevices(subs);
      setDevicesVisibleCount(80);
      setSubCount(subs.length);
    } catch {
      onFeedback({ type: 'err', text: 'تعذر تحميل قائمة الأجهزة المسجّلة حالياً.' });
    } finally {
      setDevicesLoading(false);
    }
  }, [onFeedback]);

  const refreshChannelData = useCallback(async () => {
    try {
      const uid = auth.currentUser?.uid || '';
      const cachedPushState = uid ? readLocalPushSyncState(uid) : null;
      const syncCohortId =
        targetCohortId !== 'all' ? targetCohortId : cachedPushState?.cohortId || cohorts[0]?.id || '';
      if (
        uid &&
        syncCohortId &&
        getPushSupportInfo().permission === 'granted' &&
        !cachedPushState?.explicitlyDisabled
      ) {
        await syncPushSubscriptionIfGranted({ uid, cohortId: syncCohortId }).catch(() => {});
      }

      const [, activeCount, totalStudents, keyInfo, deviceStatus] = await Promise.all([
        listAllLectures().catch(() => [] as Lecture[]),
        countPushSubscriptionsForCohort('all'),
        countRegisteredStudents('all'),
        fetchServerVapidPublicKeyDetailed(),
        uid ? getMyDevicePushStatus(uid) : Promise.resolve(null),
      ]);
      setSubCount(activeCount);
      setRegisteredCount(totalStudents);
      if (keyInfo.ok) {
        setServerKeyStatus({
          persistent: keyInfo.persistent,
        });
        setServerKeyError('');
      } else {
        setServerKeyStatus(null);
        setServerKeyError(keyInfo.errorReason);
      }
      if (deviceStatus) {
        setMyDeviceStatus(deviceStatus);
      }
    } catch {
      // Non-blocking refresh
    }
  }, [cohorts, targetCohortId]);

  useEffect(() => {
    void refreshChannelData();
  }, [refreshChannelData]);

  useEffect(() => {
    let active = true;
    void Promise.all([
      countPushSubscriptionsForCohort(targetCohortId),
      countRegisteredStudents(targetCohortId),
    ]).then(([cnt, regCnt]) => {
      if (active) {
        setTargetCohortSubCount(cnt);
        setTargetRegisteredCount(regCnt);
      }
    });
    return () => {
      active = false;
    };
  }, [targetCohortId]);

  const handleActivateMyDevice = async () => {
    const uid = auth.currentUser?.uid;
    const activateCohortId = targetCohortId !== 'all' ? targetCohortId : cohorts[0]?.id || '';
    if (!uid || !activateCohortId) {
      onFeedback({ type: 'err', text: 'اختر دفعة صالحة أولاً لتسجيل اشتراك الإشعارات لهذا الجهاز.' });
      return;
    }

    setActivatingMyDevice(true);
    onFeedback(null);
    try {
      const res = await enableStudentPushNotifications({
        uid,
        cohortId: activateCohortId,
      });

      if (res.status === 'needs_ios_install') {
        onFeedback({
          type: 'err',
          text: 'على الآيفون والآيباد يجب أولاً إضافة المنصة إلى «الشاشة الرئيسية» ثم فتحها من الأيقونة لتفعيل إشعارات الجوال.',
        });
      } else if (res.status === 'denied') {
        onFeedback({
          type: 'err',
          text: 'إذن الإشعارات محظور في متصفح هذا الجهاز. اسمح بالإشعارات من إعدادات الموقع في المتصفح ثم أعد المحاولة.',
        });
      } else if (res.status === 'unsupported') {
        onFeedback({
          type: 'err',
          text: 'هذا المتصفح لا يدعم إشعارات الويب.',
        });
      } else if (res.backgroundPush) {
        const cohortName = cohorts.find((c) => c.id === activateCohortId)?.name || activateCohortId;
        await refreshChannelData();
        const nextCohortSubCnt = await countPushSubscriptionsForCohort(targetCohortId);
        setTargetCohortSubCount(nextCohortSubCnt);
        onFeedback({
          type: 'ok',
          text: `تم تفعيل إشعارات الجوال لهذا الجهاز وتسجيله في قاعدة البيانات ضمن "${cohortName}".`,
        });
      } else {
        await refreshChannelData();
        onFeedback({
          type: 'err',
          text:
            res.errorReason ||
            'تعذر تسجيل اشتراك الإشعارات في الخلفية لهذا الجهاز.',
        });
      }
    } catch (err) {
      onFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر تفعيل إشعارات هذا الجهاز.',
      });
    } finally {
      setActivatingMyDevice(false);
    }
  };

  const handleTestMyDevice = async () => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    setTestingMyDevice(true);
    onFeedback({
      type: 'ok',
      text: 'تم إرسال طلب الإشعار للخادم — أغلقي التطبيق أو اقفلي الشاشة فوراً، وسيصل الإشعار خلال ٤ ثوانٍ.',
    });
    try {
      const res = await sendSelfTestWebPushNotification(uid);
      if (res.sent > 0) {
        onFeedback({
          type: 'ok',
          text: 'تم إرسال الإشعار التجريبي عبر خادم Web Push إلى هذا الجهاز بنجاح.',
        });
      } else {
        onFeedback({
          type: 'err',
          text: res.error || 'تعذر وصول الإشعار التجريبي لهذا الجهاز. أعد ربط الجهاز ثم جرّب مجدداً.',
        });
      }
    } catch (err) {
      onFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر إرسال الإشعار التجريبي.',
      });
    } finally {
      setTestingMyDevice(false);
    }
  };

  const buildWebPushTargetsForCohort = (
    cohortId: string,
    subs: Awaited<ReturnType<typeof listPushSubscriptionsForCohort>>
  ) => {
    const targetCohorts =
      cohortId === 'all' ? cohorts.map((c) => c.id) : [cohortId];

    const webPushTargets = (
      cohortId === 'all' ? subs : subs.filter((s) => s.cohortId === cohortId)
    ).map((s) => ({
      docId: s.id,
      token: s.token,
    }));

    return { targetCohorts, webPushTargets };
  };

  const handleTriggerDueDispatch = async () => {
    if (autoDispatchLockRef.current) return;
    autoDispatchLockRef.current = true;
    setAutoBusy(true);
    onFeedback(null);
    try {
      const [allLectures, allQuizzes, allSubs] = await Promise.all([
        listAllLectures(true),
        listAllQuizzes(true),
        listPushSubscriptionsForCohort('all'),
      ]);

      setSubCount(allSubs.length);

      const nowMs = Date.now();
      const lookbackMs = 48 * 60 * 60 * 1000;
      const dispatchedMap = readDispatchedRefs();

      const dueLectures: Lecture[] = allLectures.filter((lec) => {
        if (!lec.isPublished) return false;
        const relMs = Date.parse(lec.releaseAt);
        return Number.isFinite(relMs) && relMs <= nowMs && relMs >= nowMs - lookbackMs;
      });

      const dueQuizzes: Quiz[] = allQuizzes.filter((qz) => {
        if (!qz.isPublished) return false;
        const openMs = Date.parse(qz.openAt);
        const closeMs = Date.parse(qz.closeAt);
        return (
          Number.isFinite(openMs) &&
          openMs <= nowMs &&
          (!Number.isFinite(closeMs) || closeMs > nowMs)
        );
      });

      let dispatchedCount = 0;
      let skippedAlreadySent = 0;
      let webPushSent = 0;
      const staleAll: string[] = [];
      const errors: string[] = [];
      const sentRefsByCohort = new Map<string, string[]>();

      for (const lec of dueLectures) {
        const refKey = `lecture_${lec.id}`;
        if (
          dispatchedMap[refKey] ||
          (await isNotificationLoggedOnServer(refKey, lec.cohortId))
        ) {
          skippedAlreadySent += 1;
          continue;
        }
        writeDispatchedRef(refKey);
        const { webPushTargets } = buildWebPushTargetsForCohort(lec.cohortId, allSubs);

        const msgTitle = `محاضرة جديدة في ${lec.subject}`;
        const msgBody = `${lec.title} — أصبحت متاحة الآن للاستماع والمشاهدة.`;
        const msgUrl = `/#/lecture/${encodeURIComponent(lec.id)}`;

        if (webPushTargets.length > 0) {
          try {
            const res = await dispatchFreeBroadcast({
              title: msgTitle,
              body: msgBody,
              url: msgUrl,
              tag: refKey,
              webPushTargets,
              onProgress: (progress) => setDispatchProgress({ source: 'auto', progress }),
            });
            webPushSent += res.webPushSent;
            staleAll.push(...res.staleDocIds);
            errors.push(...(res.webPushErrors || []));
            if (res.webPushSent === 0 && res.webPushFailed > 0) {
              removeDispatchedRef(refKey);
              continue;
            }
          } catch (err) {
            removeDispatchedRef(refKey);
            errors.push(err instanceof Error ? err.message : 'تعذر إرسال الإشعار للخادم.');
            continue;
          }
        }

        const refs = sentRefsByCohort.get(lec.cohortId) || [];
        refs.push(refKey);
        sentRefsByCohort.set(lec.cohortId, refs);
        dispatchedCount += 1;
      }

      for (const qz of dueQuizzes) {
        const refKey = `quiz_${qz.id}`;
        if (
          dispatchedMap[refKey] ||
          (await isNotificationLoggedOnServer(refKey, qz.cohortId))
        ) {
          skippedAlreadySent += 1;
          continue;
        }
        writeDispatchedRef(refKey);
        const { webPushTargets } = buildWebPushTargetsForCohort(qz.cohortId, allSubs);

        const msgTitle = 'اختبار متاح الآن في أكاديمية زلفى';
        const msgBody = `${qz.title} — يُرجى الدخول وحل الاختبار قبل إغلاقه.`;
        const msgUrl = `/#/quiz/${encodeURIComponent(qz.id)}`;

        if (webPushTargets.length > 0) {
          try {
            const res = await dispatchFreeBroadcast({
              title: msgTitle,
              body: msgBody,
              url: msgUrl,
              tag: refKey,
              webPushTargets,
              onProgress: (progress) => setDispatchProgress({ source: 'auto', progress }),
            });
            webPushSent += res.webPushSent;
            staleAll.push(...res.staleDocIds);
            errors.push(...(res.webPushErrors || []));
            if (res.webPushSent === 0 && res.webPushFailed > 0) {
              removeDispatchedRef(refKey);
              continue;
            }
          } catch (err) {
            removeDispatchedRef(refKey);
            errors.push(err instanceof Error ? err.message : 'تعذر إرسال الإشعار للخادم.');
            continue;
          }
        }

        const refs = sentRefsByCohort.get(qz.cohortId) || [];
        refs.push(refKey);
        sentRefsByCohort.set(qz.cohortId, refs);
        dispatchedCount += 1;
      }

      await Promise.all([
        staleAll.length > 0 ? disableStalePushSubscriptions(staleAll) : Promise.resolve(),
        ...Array.from(sentRefsByCohort.entries()).map(([cohortId, refs]) =>
          saveCohortNotificationMeta({ cohortId, recordSentRefKeys: refs }).catch(() => {})
        ),
      ]);

      setAutoResult({
        dueLectures: dueLectures.length,
        dueQuizzes: dueQuizzes.length,
        dispatchedCount,
        skippedAlreadySent,
        webPushSent,
      });

      if (errors.length > 0) {
        onFeedback({
          type: 'err',
          text: `تمت معالجة ${dispatchedCount} محتوى (وصل إلى ${webPushSent} جهاز مفعّل)، مع ملاحظة: ${errors[0]}`,
        });
      } else {
        onFeedback({
          type: 'ok',
          text:
            dispatchedCount > 0
              ? `تم نشر ${dispatchedCount} محتوى جديد في جرس المنصة لجميع الطلبة، وإرساله عبر إشعارات الجوال إلى ${webPushSent} جهاز مفعّل.`
              : `تم الفحص بنجاح (${dueLectures.length} محاضرة و${dueQuizzes.length} اختبار متاح): لا توجد عناصر جديدة لم تُرسل بعد.`,
        });
      }
    } catch (err) {
      onFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر فحص وإرسال الإشعارات المستحقة.',
      });
    } finally {
      setDispatchProgress(null);
      setAutoBusy(false);
      autoDispatchLockRef.current = false;
    }
  };

  const handleSendManual = async (e: FormEvent) => {
    e.preventDefault();
    if (manualDispatchLockRef.current) return;
    if (title.trim().length < 2 || body.trim().length < 2) {
      onFeedback({ type: 'err', text: 'يرجى كتابة عنوان ونص الإشعار قبل الإرسال.' });
      return;
    }

    manualDispatchLockRef.current = true;
    setManualBusy(true);
    onFeedback(null);
    try {
      const subs = await listPushSubscriptionsForCohort(targetCohortId);
      if (targetCohortId === 'all') {
        setSubCount(subs.length);
      }
      const { targetCohorts, webPushTargets } = buildWebPushTargetsForCohort(
        targetCohortId,
        subs
      );
      const announcementId = `ann_${Date.now().toString(36)}_${Math.random()
        .toString(36)
        .slice(2, 6)}`;

      const announcementPromise = Promise.all(
        targetCohorts.map((cId) =>
          saveCohortNotificationMeta({
            cohortId: cId,
            appendAnnouncement: {
              id: announcementId,
              title: title.trim(),
              body: body.trim(),
              url: targetUrl,
            },
          })
        )
      );

      const webPushPromise =
        webPushTargets.length > 0
          ? dispatchFreeBroadcast({
              title: title.trim(),
              body: body.trim(),
              url: targetUrl,
              tag: announcementId,
              webPushTargets,
              onProgress: (progress) => setDispatchProgress({ source: 'manual', progress }),
            })
          : Promise.resolve(null);

      const [, pushRes] = await Promise.all([announcementPromise, webPushPromise]);

      let webPushSent = 0;
      let webPushFailed = 0;
      const channelErrors: string[] = [];

      if (pushRes) {
        webPushSent = pushRes.webPushSent;
        webPushFailed = pushRes.webPushFailed;
        channelErrors.push(...(pushRes.webPushErrors || []));

        if (pushRes.staleDocIds.length > 0) {
          await disableStalePushSubscriptions(pushRes.staleDocIds);
          void refreshChannelData();
        }
      }

      onDataChanged?.();
      setTitle('');
      setBody('');

      if (channelErrors.length > 0) {
        onFeedback({
          type: 'err',
          text: `تم حفظ الإشعار في جرس المنصة لجميع الطلبة (نجح إشعار الجوال لـ ${webPushSent} جهاز، تعذر ${webPushFailed}). ملاحظة: ${channelErrors[0]}`,
        });
      } else {
        const regTotal = targetRegisteredCount ?? 0;
        const missingTip =
          webPushSent > 0 && regTotal > webPushSent
            ? ` (بقية الطلبة لم يضغطوا «تفعيل الإشعارات» على أجهزتهم بعد، لذلك تصلهم في جرس المنصة عند فتحها).`
            : '';
        onFeedback({
          type: 'ok',
          text:
            webPushSent > 0
              ? `تم نشر الإشعار في جرس المنصة لجميع طلبة الوجهة المحددة، وإرسال تنبيه الجوال إلى ${webPushSent} جهاز مفعّل${missingTip}`
              : 'تم نشر الإشعار في جرس المنصة لجميع طلبة الوجهة المحددة (ولا توجد أجهزة مفعّلة لإشعارات المتصفح بعد).',
        });
      }
    } catch (err) {
      onFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر إرسال الإشعار.',
      });
    } finally {
      setDispatchProgress(null);
      setManualBusy(false);
      manualDispatchLockRef.current = false;
    }
  };

  return (
    <div className="space-y-6">
      {/* Overview strip */}
      <div className="bg-[#FFFDF8] border border-[#E8DFC8] rounded-xl p-4 sm:px-5 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="space-y-1">
            <p className="text-sm font-bold text-[#082E23]">
              مركز إشعارات المنصة والجوال (جرس المنصة + Web Push)
            </p>
            <p className="text-xs text-slate-600 leading-relaxed">
              تصل جميع الإشعارات تلقائياً إلى <strong>جرس المنصة</strong> لكل الطلبة المسجلين حالياً، وتُرسل تنبيهات <strong>الجوال والشاشة مغلقة (Web Push)</strong> فوراً عند نشر أي محاضرة أو اختبار أو إرسال تنبيه يدوي. الطلبة الجدد المضافون لاحقاً تصلهم الإشعارات الصادرة بعد تاريخ إضافتهم فقط.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs shrink-0 tabular-nums">
            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#F5EFE0] border border-[#E8DFC8] text-[#082E23] font-semibold">
              <Users className="w-3.5 h-3.5 text-[#0F5A45]" />
              <span>الطلبة المسجلون: {registeredCount === null ? '...' : registeredCount}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                const nextOpen = !showDevicesList;
                setShowDevicesList(nextOpen);
                if (nextOpen) {
                  void loadRegisteredDevicesList();
                }
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#E9F4EF] border border-[#0F5A45]/25 text-[#0F5A45] font-semibold hover:bg-[#DCEEE5] cursor-pointer"
            >
              <Smartphone className="w-3.5 h-3.5" />
              <span>الأجهزة المفعّلة للجوال: {subCount === null ? '...' : subCount}</span>
              {showDevicesList ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>

        {showDevicesList && (
          <div className="pt-3 border-t border-[#E8DFC8] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <p className="font-bold text-[#082E23]">
                الأجهزة المسجّلة فعلياً لاستقبال إشعارات الجوال ({registeredDevices.length})
              </p>
              <button
                type="button"
                disabled={devicesLoading}
                onClick={() => void loadRegisteredDevicesList()}
                className="inline-flex items-center gap-1 text-[#0F5A45] font-semibold hover:underline cursor-pointer disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${devicesLoading ? 'animate-spin' : ''}`} />
                <span>تحديث القائمة</span>
              </button>
            </div>

            {devicesLoading && registeredDevices.length === 0 ? (
              <p className="text-xs text-slate-500">جارٍ تحميل الأجهزة المسجّلة...</p>
            ) : registeredDevices.length === 0 ? (
              <p className="text-xs text-[#9E6B0D] bg-white border border-[#E8DFC8] rounded-lg p-3">
                لا توجد أي هواتف مسجّلة في قاعدة البيانات بعد. يجب على كل طالب فتح المنصة في Chrome أو إضافتها للشاشة الرئيسية في الآيفون ثم الضغط على «تفعيل الإشعارات».
              </p>
            ) : (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-2 text-[11px] tabular-nums">
                    <span className="px-2.5 py-1 rounded-md bg-white border border-[#E8DFC8] text-slate-700">
                      أندرويد (PWA): <strong>{devicePlatformStats.androidPwa}</strong>
                    </span>
                    <span className="px-2.5 py-1 rounded-md bg-white border border-[#E8DFC8] text-slate-700">
                      آيفون/آيباد (PWA): <strong>{devicePlatformStats.iosPwa}</strong>
                    </span>
                    <span className="px-2.5 py-1 rounded-md bg-white border border-[#E8DFC8] text-slate-700">
                      متصفح (جوال أو كمبيوتر): <strong>{devicePlatformStats.web}</strong>
                    </span>
                  </div>

                  <div className="relative min-w-[200px]">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-2 pointer-events-none" />
                    <input
                      type="text"
                      value={deviceSearch}
                      onChange={(e) => setDeviceSearch(e.target.value)}
                      placeholder="بحث بالاسم أو البريد..."
                      className="w-full pr-8 pl-7 py-1.5 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
                    />
                    {deviceSearch && (
                      <button
                        type="button"
                        onClick={() => setDeviceSearch('')}
                        aria-label="مسح البحث"
                        className="absolute left-2 top-2 text-slate-400 hover:text-[#082E23] cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="max-h-72 overflow-y-auto border border-[#E8DFC8] rounded-lg bg-white divide-y divide-[#EFE8D5]">
                  {filteredDevices.length === 0 ? (
                    <p className="p-4 text-center text-xs text-slate-500">
                      لا توجد أجهزة مطابقة لبحثك.
                    </p>
                  ) : (
                    filteredDevices.slice(0, devicesVisibleCount).map((dev) => {
                      const studentMatch = studentsByUid.get(dev.uid);
                      const isSelf = auth.currentUser?.uid === dev.uid;
                      const cohortLabel =
                        cohorts.find((c) => c.id === dev.cohortId)?.name || dev.cohortId;
                      const platformLabel =
                        dev.platform === 'android-pwa'
                          ? 'أندرويد (تطبيق)'
                          : dev.platform === 'ios-pwa'
                          ? 'آيفون (تطبيق)'
                          : 'متصفح ويب';
                      const isTestingThis = testingTargetId === dev.id;

                      return (
                        <div
                          key={dev.id}
                          className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <p className="font-semibold text-[#082E23] truncate">
                              {studentMatch
                                ? studentMatch.fullName
                                : isSelf
                                ? 'جهاز المشرف الحالي'
                                : `حساب (${dev.uid.slice(0, 6)}...)`}
                              {studentMatch?.email ? (
                                <span className="text-[11px] font-normal text-slate-500 mr-1.5" dir="ltr">
                                  {studentMatch.email}
                                </span>
                              ) : null}
                            </p>
                            <p className="text-[11px] text-slate-500">
                              {cohortLabel} · {platformLabel}
                            </p>
                          </div>

                          <button
                            type="button"
                            disabled={Boolean(testingTargetId)}
                            onClick={async () => {
                              setTestingTargetId(dev.id);
                              onFeedback(null);
                              try {
                                const res = await sendTargetTestWebPushNotification({
                                  docId: dev.id,
                                  token: dev.token,
                                });
                                if (res.sent > 0) {
                                  onFeedback({
                                    type: 'ok',
                                    text: `تم إرسال إشعار اختبار مباشر إلى جهاز "${studentMatch?.fullName || platformLabel}" بنجاح.`,
                                  });
                                } else {
                                  onFeedback({
                                    type: 'err',
                                    text:
                                      res.error ||
                                      'تعذر تسليم الإشعار لهذا الجهاز (قد يحتاج إعادة فتح المنصة لتحديث الربط).',
                                  });
                                  void loadRegisteredDevicesList();
                                }
                              } catch (err) {
                                onFeedback({
                                  type: 'err',
                                  text:
                                    err instanceof Error
                                      ? err.message
                                      : 'تعذر إرسال إشعار الاختبار لهذا الجهاز.',
                                });
                              } finally {
                                setTestingTargetId(null);
                              }
                            }}
                            className="px-2.5 py-1 border border-[#DDD2B5] rounded-md text-[11px] font-semibold text-[#0F5A45] hover:bg-[#F5EFE0] cursor-pointer disabled:opacity-50 shrink-0"
                          >
                            {isTestingThis ? 'جارٍ الإرسال...' : 'إرسال تجربة'}
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>

                {filteredDevices.length > devicesVisibleCount && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 pt-1">
                    <span className="tabular-nums">
                      عرض {Math.min(devicesVisibleCount, filteredDevices.length)} من أصل {filteredDevices.length} جهاز
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setDevicesVisibleCount((prev) => prev + 80)}
                        className="px-2.5 py-1 rounded-md border border-[#DDD2B5] bg-white font-semibold text-[#0F5A45] hover:bg-[#F5EFE0] cursor-pointer"
                      >
                        عرض المزيد (+80)
                      </button>
                      <button
                        type="button"
                        onClick={() => setDevicesVisibleCount(filteredDevices.length)}
                        className="px-2.5 py-1 rounded-md bg-[#0F5A45] text-white font-semibold hover:bg-[#0B4635] cursor-pointer"
                      >
                        عرض الكل ({filteredDevices.length})
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Admin's own device push status & activation card */}
      {myDeviceStatus && (
        <div
          className={`rounded-xl border p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            myDeviceStatus.readyForBackgroundPush || myDeviceStatus.hasAnyActiveSubscription
              ? 'bg-[#F4FAF6] border-[#0F5A45]/25'
              : 'bg-[#FFFDF8] border-[#C89020]/50'
          }`}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <Smartphone
              className={`w-5 h-5 shrink-0 mt-0.5 ${
                myDeviceStatus.readyForBackgroundPush || myDeviceStatus.hasAnyActiveSubscription
                  ? 'text-[#0F5A45]'
                  : 'text-[#C89020]'
              }`}
            />
            <div className="space-y-0.5 text-xs">
              <p className="font-bold text-[#082E23]">
                حالة هذا الجهاز (المشرف):{' '}
                {myDeviceStatus.readyForBackgroundPush ? (
                  <span className="text-[#0F5A45]">
                    مفعّل ومسجّل في قاعدة البيانات
                    {myDeviceStatus.cohortId
                      ? ` (${cohorts.find((c) => c.id === myDeviceStatus.cohortId)?.name || myDeviceStatus.cohortId})`
                      : ''}
                  </span>
                ) : myDeviceStatus.hasAnyActiveSubscription ? (
                  <span className="text-[#0F5A45]">
                    الإشعارات مفعّلة بالفعل لهذا الحساب ({myDeviceStatus.otherActiveCount} متصفح/تطبيق)
                  </span>
                ) : (
                  <span className="text-[#9E6B0D]">غير مربوط بعد لإشعارات الجوال في الخلفية</span>
                )}
              </p>
              <p className="text-slate-600 leading-relaxed">
                {myDeviceStatus.readyForBackgroundPush
                  ? 'سيستقبل هذا الجهاز تنبيهات الجوال الفورية للدفعة المرتبطة به.'
                  : myDeviceStatus.hasAnyActiveSubscription
                  ? 'بما أنك فعّلتِ الإشعارات على المتصفح أو التطبيق، ستصل الإشعارات بشكل طبيعي دون الحاجة لتفعيلهما معاً — ويمكنك ربط هذا المتصفح أيضاً فقط إذا أردتِ إضافته كجهاز منفصل.'
                  : myDeviceStatus.inAppBrowser
                  ? 'تفتحين المنصة من متصفح داخلي (مثل واتساب أو تيليجرام). افتحي الرابط في Chrome أو Safari أولاً.'
                  : myDeviceStatus.needsIosInstall
                  ? 'على الآيفون والآيباد: أضف المنصة أولاً إلى «الشاشة الرئيسية» ثم افتحها من الأيقونة لتفعيل إشعارات الجوال.'
                  : 'اضغط زر «تفعيل هذا الجهاز الآن» لربط هذا المتصفح بقاعدة البيانات واستقبال الإشعارات والشاشة مغلقة.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {myDeviceStatus.readyForBackgroundPush && (
              <button
                type="button"
                disabled={testingMyDevice || activatingMyDevice}
                onClick={() => void handleTestMyDevice()}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold cursor-pointer border border-[#0F5A45] text-[#0F5A45] bg-white hover:bg-[#F5EFE0] disabled:opacity-60"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{testingMyDevice ? 'يُرسل خلال ثوانٍ...' : 'تجربة إشعار خارج التطبيق'}</span>
              </button>
            )}
            <button
              type="button"
              disabled={activatingMyDevice || cohorts.length === 0}
              onClick={() => void handleActivateMyDevice()}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer bg-[#0F5A45] text-white hover:bg-[#0B4635] disabled:opacity-60"
            >
              <Bell className="w-3.5 h-3.5" />
              <span>
                {activatingMyDevice
                  ? 'جارٍ التسجيل...'
                  : myDeviceStatus.readyForBackgroundPush
                  ? 'إعادة ربط هذا الجهاز'
                  : myDeviceStatus.hasAnyActiveSubscription
                  ? 'ربط هذا المتصفح أيضاً'
                  : 'تفعيل هذا الجهاز الآن'}
              </span>
            </button>
          </div>
        </div>
      )}

      {serverKeyError && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-4 sm:px-5 text-xs text-red-800 space-y-1">
          <p className="font-bold">تعذر الوصول إلى نقطة مفاتيح الإشعارات على الخادم</p>
          <p>{serverKeyError}</p>
        </div>
      )}

      {/* Prominent Vercel persistent VAPID keys warning */}
      {serverKeyStatus && !serverKeyStatus.persistent && (
        <div className="bg-[#FFF8E7] border border-[#C89020]/60 rounded-xl p-4 sm:px-5 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="space-y-1 text-xs text-[#082E23] leading-relaxed">
            <p className="font-bold text-[#9E6B0D]">
              تنبيه مهم للنشر على Vercel: ثبّت مفاتيح الإشعارات لضمان وصولها لهواتف الطلبة والشاشة مغلقة
            </p>
            <p className="text-slate-700">
              بدون تثبيت <code dir="ltr" className="font-mono font-semibold">VAPID_PUBLIC_KEY</code> و
              <code dir="ltr" className="font-mono font-semibold">VAPID_PRIVATE_KEY</code> في إعدادات{' '}
              <strong>Vercel → Environment Variables</strong> تتغير المفاتيح تلقائياً مع إعادة تشغيل الخادم فتفقد الهواتف الربط. انسخهما الآن وأضفهما في Vercel ثم أعد النشر (Redeploy).
            </p>
          </div>
          <button
            type="button"
            disabled={vapidLoading}
            onClick={async () => {
              setVapidLoading(true);
              try {
                const pair = vapidPair || (await fetchAdminVapidKeyPair());
                setVapidPair(pair);
                await navigator.clipboard?.writeText(
                  `VAPID_PUBLIC_KEY=${pair.publicKey}\nVAPID_PRIVATE_KEY=${pair.privateKey}`
                );
                onFeedback({
                  type: 'ok',
                  text: 'تم نسخ VAPID_PUBLIC_KEY و VAPID_PRIVATE_KEY — أضفهما في Vercel Environment Variables ثم أعد النشر.',
                });
              } catch (err) {
                onFeedback({
                  type: 'err',
                  text: err instanceof Error ? err.message : 'تعذر نسخ مفاتيح VAPID.',
                });
              } finally {
                setVapidLoading(false);
              }
            }}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 bg-[#0F5A45] text-white text-xs font-semibold rounded-lg hover:bg-[#0B4635] disabled:opacity-60 shrink-0 cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>{vapidLoading ? 'جارٍ التجهيز...' : 'نسخ مفاتيح Vercel الآن'}</span>
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left Column: Auto Check + VAPID Keys */}
        <div className="lg:col-span-5 space-y-6">
          <div className="bg-white border border-[#E8DFC8] rounded-xl p-6 space-y-4">
            <div className="flex items-start gap-2.5 border-b border-[#EFE8D5] pb-3.5">
              <Bell className="w-5 h-5 text-[#C89020] shrink-0 mt-0.5" />
              <div>
                <h2 className="text-lg font-bold text-[#082E23]">إرسال المحاضرات والاختبارات المستحقة</h2>
                <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                  يفحص المحاضرات التي حان موعدها (خلال ٤٨ ساعة) والاختبارات المفتوحة الآن، ويرسل تنبيهاً عبر Web Push لأجهزة الطلبة المفعّلة دفعة واحدة.
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={autoBusy || manualBusy}
              onClick={() => void handleTriggerDueDispatch()}
              className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${autoBusy ? 'animate-spin' : ''}`} />
              <span>{autoBusy ? 'جارٍ الفحص والإرسال على دفعات...' : 'فحص وإرسال المستحق الآن'}</span>
            </button>

            {dispatchProgress?.source === 'auto' && dispatchProgress.progress.totalDevices > 0 && (
              <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg p-3 space-y-1.5 text-xs tabular-nums">
                <div className="flex items-center justify-between text-[#082E23] font-semibold">
                  <span>
                    دفعة {dispatchProgress.progress.batchIndex} من {dispatchProgress.progress.totalBatches}
                  </span>
                  <span>
                    {dispatchProgress.progress.processedDevices} / {dispatchProgress.progress.totalDevices} جهاز
                  </span>
                </div>
                <div className="h-2 rounded-full bg-[#EFE8D5] overflow-hidden">
                  <div
                    className="h-full bg-[#0F5A45] transition-all"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round(
                          (dispatchProgress.progress.processedDevices /
                            Math.max(1, dispatchProgress.progress.totalDevices)) *
                            100
                        )
                      )}%`,
                    }}
                  />
                </div>
                <p className="text-[11px] text-slate-600">
                  نجح حتى الآن: {dispatchProgress.progress.sentSoFar} · تعذر: {dispatchProgress.progress.failedSoFar}
                </p>
              </div>
            )}

            {autoResult && (
              <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg p-3.5 text-xs text-slate-700 space-y-1 tabular-nums">
                <div className="flex items-center gap-1.5 font-semibold text-[#0F5A45]">
                  <CheckCircle2 className="w-4 h-4 text-[#C89020]" />
                  <span>نتيجة الفحص الأخير</span>
                </div>
                <p>المحاضرات المتاحة مؤخراً: {autoResult.dueLectures}</p>
                <p>الاختبارات المفتوحة حالياً: {autoResult.dueQuizzes}</p>
                <p>
                  العناصر المرسلة الآن: {autoResult.dispatchedCount} (تم تخطي {autoResult.skippedAlreadySent} سبق إرسالها)
                </p>
                <p className="text-slate-600">
                  تنبيهات الجوال المرسلة (Web Push): {autoResult.webPushSent} جهاز
                </p>
              </div>
            )}
          </div>

          {/* Optional persistent VAPID keys helper for Vercel/Prod */}
          <div className="bg-[#FFFDF8] border border-[#E8DFC8] rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-[#082E23]">
                <KeyRound className="w-4 h-4 text-[#C89020]" />
                <span>مفاتيح Web Push (VAPID)</span>
              </div>
              <span
                className={`text-[11px] font-semibold px-2 py-0.5 rounded-md ${
                  serverKeyStatus?.persistent
                    ? 'bg-[#E9F4EF] text-[#0F5A45]'
                    : 'bg-[#F5EFE0] text-[#9E6B0D]'
                }`}
              >
                {serverKeyStatus?.persistent ? 'مثبّتة في البيئة' : 'تلقائية للجلسة'}
              </span>
            </div>
            <p className="text-[11px] text-slate-600 leading-relaxed">
              تعمل إشعارات Web Push مجاناً الآن بدون أي إعداد إضافي. وعند النشر الدائم على Vercel يُنصح بنسخ المفتاحين وإضافتهما كمتغيرات بيئة (<code dir="ltr" className="font-mono">VAPID_PUBLIC_KEY</code> و<code dir="ltr" className="font-mono">VAPID_PRIVATE_KEY</code>) حتى لا تتغير عند إعادة التشغيل.
            </p>
            <button
              type="button"
              disabled={vapidLoading}
              onClick={async () => {
                setVapidLoading(true);
                try {
                  const pair = await fetchAdminVapidKeyPair();
                  setVapidPair(pair);
                } catch (err) {
                  onFeedback({
                    type: 'err',
                    text: err instanceof Error ? err.message : 'تعذر عرض مفاتيح VAPID.',
                  });
                } finally {
                  setVapidLoading(false);
                }
              }}
              className="text-xs font-semibold text-[#0F5A45] hover:underline cursor-pointer"
            >
              {vapidLoading ? 'جارٍ التحميل...' : 'عرض ونسخ مفاتيح VAPID الحالية'}
            </button>
            {vapidPair && (
              <div className="bg-white border border-[#E8DFC8] rounded-lg p-3 space-y-2 text-[11px] font-mono" dir="ltr">
                <div className="truncate">VAPID_PUBLIC_KEY={vapidPair.publicKey}</div>
                <div className="truncate">VAPID_PRIVATE_KEY={vapidPair.privateKey}</div>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(
                      `VAPID_PUBLIC_KEY=${vapidPair.publicKey}\nVAPID_PRIVATE_KEY=${vapidPair.privateKey}`
                    );
                    onFeedback({ type: 'ok', text: 'تم نسخ متغيرات VAPID بنجاح.' });
                  }}
                  className="inline-flex items-center gap-1 text-[#0F5A45] font-sans font-semibold cursor-pointer"
                >
                  <Copy className="w-3 h-3" />
                  <span>نسخ المتغيرين</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Manual Instant Notification */}
        <form
          onSubmit={handleSendManual}
          className="lg:col-span-7 bg-white border border-[#E8DFC8] rounded-xl p-6 space-y-4"
        >
          <div className="border-b border-[#EFE8D5] pb-3.5">
            <h2 className="text-lg font-bold text-[#082E23]">إرسال تنبيه مباشر للطلبة</h2>
            <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
              يُحفظ التنبيه فوراً في <strong>جرس الإشعارات داخل المنصة</strong> لجميع طلبة الدفعة المسجلين حالياً، ويُرسل في الوقت نفسه عبر <strong>Web Push</strong> للأجهزة المفعّلة.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-700">الدفعة المستهدفة</label>
              <select
                value={targetCohortId}
                onChange={(e) => setTargetCohortId(e.target.value)}
                className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg bg-white text-sm"
              >
                <option value="all">جميع الدفعات ({cohorts.length})</option>
                {cohorts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.termLabel})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-700">وجهة الضغط على الإشعار</label>
              <select
                value={targetUrl}
                onChange={(e) => setTargetUrl(e.target.value)}
                className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg bg-white text-sm"
              >
                <option value="/#/">صفحة المحاضرات الرئيسية</option>
                <option value="/#/quizzes">صفحة الاختبارات الدورية</option>
                <option value="/#/grades">صفحة نتائجي</option>
              </select>
            </div>
          </div>

          <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg px-3.5 py-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-700 tabular-nums">
            <span>
              الطلبة في الوجهة (جرس المنصة):{' '}
              <strong className="text-[#0F5A45]">
                {targetRegisteredCount === null ? '...' : targetRegisteredCount}
              </strong>
            </span>
            <span>
              الأجهزة المفعّلة لتنبيهات الجوال (Web Push):{' '}
              <strong className="text-[#0F5A45]">
                {targetCohortSubCount === null ? '...' : targetCohortSubCount}
              </strong>
            </span>
          </div>

          <div className="space-y-1">
            <label className="block text-xs font-medium text-slate-700">عنوان الإشعار</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={120}
              placeholder="مثال: تذكير باختبار الفقه الليلة"
              className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
              required
            />
          </div>

          <div className="space-y-1">
            <label className="block text-xs font-medium text-slate-700">نص الإشعار</label>
            <textarea
              rows={4}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              maxLength={300}
              placeholder="مثال: يُفتح اختبار مادة الفقه في تمام الساعة الثامنة مساءً بتوقيت القاهرة."
              className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
              required
            />
          </div>

          {dispatchProgress?.source === 'manual' && dispatchProgress.progress.totalDevices > 0 && (
            <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg p-3.5 space-y-1.5 text-xs tabular-nums">
              <div className="flex items-center justify-between text-[#082E23] font-semibold">
                <span>
                  جارٍ الإرسال على دفعات ({dispatchProgress.progress.batchIndex} من{' '}
                  {dispatchProgress.progress.totalBatches})
                </span>
                <span>
                  {dispatchProgress.progress.processedDevices} / {dispatchProgress.progress.totalDevices} جهاز
                </span>
              </div>
              <div className="h-2 rounded-full bg-[#EFE8D5] overflow-hidden">
                <div
                  className="h-full bg-[#0F5A45] transition-all"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.round(
                        (dispatchProgress.progress.processedDevices /
                          Math.max(1, dispatchProgress.progress.totalDevices)) *
                          100
                      )
                    )}%`,
                  }}
                />
              </div>
              <p className="text-[11px] text-slate-600">
                نجح حتى الآن: {dispatchProgress.progress.sentSoFar} · تعذر: {dispatchProgress.progress.failedSoFar}
              </p>
            </div>
          )}

          <button
            type="submit"
            disabled={manualBusy || autoBusy}
            className="inline-flex items-center justify-center gap-2 py-2.5 px-6 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer"
          >
            <Send className="w-4 h-4" />
            <span>{manualBusy ? 'جارٍ الإرسال على دفعات...' : 'إرسال الإشعار الآن'}</span>
          </button>
        </form>
      </div>
    </div>
  );
}
