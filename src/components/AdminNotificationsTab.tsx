import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Bell,
  CheckCircle2,
  Copy,
  KeyRound,
  RefreshCw,
  Send,
  Users,
} from 'lucide-react';
import {
  countPushSubscriptionsForCohort,
  countRegisteredStudents,
  disableStalePushSubscriptions,
  listAllLectures,
  listAllQuizzes,
  listPushSubscriptionsForCohort,
  saveCohortNotificationMeta,
} from '../lib/academyService';
import {
  dispatchFreeBroadcast,
  fetchAdminVapidKeyPair,
  fetchServerVapidPublicKey,
  type BroadcastProgress,
} from '../lib/pushNotifications';
import type { Cohort, Lecture, Quiz } from '../types/academy';

interface AdminNotificationsTabProps {
  cohorts: Cohort[];
  onFeedback: (fb: { type: 'ok' | 'err'; text: string } | null) => void;
  onDataChanged?: () => void;
}

const DISPATCHED_REFS_KEY = 'zulfi_admin_dispatched_refs_v1';

function readDispatchedRefs(): Record<string, number> {
  try {
    const raw = localStorage.getItem(DISPATCHED_REFS_KEY);
    return raw ? (JSON.parse(raw) as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function writeDispatchedRef(key: string) {
  try {
    const map = readDispatchedRefs();
    map[key] = Date.now();
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    for (const [k, ts] of Object.entries(map)) {
      if (typeof ts !== 'number' || ts < cutoff) {
        delete map[k];
      }
    }
    localStorage.setItem(DISPATCHED_REFS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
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

  const refreshChannelData = useCallback(async () => {
    try {
      const [, activeCount, totalStudents, keyInfo] = await Promise.all([
        listAllLectures().catch(() => [] as Lecture[]),
        countPushSubscriptionsForCohort('all'),
        countRegisteredStudents('all'),
        fetchServerVapidPublicKey(),
      ]);
      setSubCount(activeCount);
      setRegisteredCount(totalStudents);
      if (keyInfo) {
        setServerKeyStatus({
          persistent: keyInfo.persistent,
        });
      }
    } catch {
      // Non-blocking refresh
    }
  }, []);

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

      for (const lec of dueLectures) {
        const refKey = `lecture_${lec.id}`;
        if (dispatchedMap[refKey]) {
          skippedAlreadySent += 1;
          continue;
        }
        const { webPushTargets } = buildWebPushTargetsForCohort(lec.cohortId, allSubs);

        const msgTitle = `محاضرة جديدة في ${lec.subject}`;
        const msgBody = `${lec.title} — أصبحت متاحة الآن للاستماع والمشاهدة.`;
        const msgUrl = `/#/lecture/${encodeURIComponent(lec.id)}`;

        if (webPushTargets.length > 0) {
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
        }

        writeDispatchedRef(refKey);
        dispatchedCount += 1;
      }

      for (const qz of dueQuizzes) {
        const refKey = `quiz_${qz.id}`;
        if (dispatchedMap[refKey]) {
          skippedAlreadySent += 1;
          continue;
        }
        const { webPushTargets } = buildWebPushTargetsForCohort(qz.cohortId, allSubs);

        const msgTitle = 'اختبار متاح الآن في أكاديمية زلفى';
        const msgBody = `${qz.title} — يُرجى الدخول وحل الاختبار قبل إغلاقه.`;
        const msgUrl = `/#/quiz/${encodeURIComponent(qz.id)}`;

        if (webPushTargets.length > 0) {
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
        }

        writeDispatchedRef(refKey);
        dispatchedCount += 1;
      }

      if (staleAll.length > 0) {
        await disableStalePushSubscriptions(staleAll);
      }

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
    }
  };

  const handleSendManual = async (e: FormEvent) => {
    e.preventDefault();
    if (title.trim().length < 2 || body.trim().length < 2) {
      onFeedback({ type: 'err', text: 'يرجى كتابة عنوان ونص الإشعار قبل الإرسال.' });
      return;
    }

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

      await Promise.all(
        targetCohorts.map((cId) =>
          saveCohortNotificationMeta({
            cohortId: cId,
            appendAnnouncement: {
              title: title.trim(),
              body: body.trim(),
              url: targetUrl,
            },
          })
        )
      );

      let webPushSent = 0;
      let webPushFailed = 0;
      const channelErrors: string[] = [];

      if (webPushTargets.length > 0) {
        const res = await dispatchFreeBroadcast({
          title: title.trim(),
          body: body.trim(),
          url: targetUrl,
          webPushTargets,
          onProgress: (progress) => setDispatchProgress({ source: 'manual', progress }),
        });
        webPushSent = res.webPushSent;
        webPushFailed = res.webPushFailed;
        channelErrors.push(...(res.webPushErrors || []));

        if (res.staleDocIds.length > 0) {
          await disableStalePushSubscriptions(res.staleDocIds);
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
        onFeedback({
          type: 'ok',
          text:
            webPushSent > 0
              ? `تم نشر الإشعار في جرس المنصة لجميع طلبة الوجهة المحددة، وإرسال تنبيه الجوال إلى ${webPushSent} جهاز مفعّل.`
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
    }
  };

  return (
    <div className="space-y-6">
      {/* Overview strip */}
      <div className="bg-[#FFFDF8] border border-[#E8DFC8] rounded-xl p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="space-y-1">
          <p className="text-sm font-bold text-[#082E23]">
            مركز إشعارات المنصة والجوال (جرس المنصة + Web Push)
          </p>
          <p className="text-xs text-slate-600 leading-relaxed">
            تصل جميع الإشعارات تلقائياً إلى <strong>جرس المنصة</strong> لكل الطلبة المسجلين حالياً، بينما تصل تنبيهات <strong>الجوال والشاشة مغلقة (Web Push)</strong> إلى الأجهزة التي ضغط أصحابها على زر «تفعيل الإشعارات». الطلبة الجدد المضافون لاحقاً تصلهم الإشعارات الصادرة بعد تاريخ إضافتهم فقط.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs shrink-0 tabular-nums">
          <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#F5EFE0] border border-[#E8DFC8] text-[#082E23] font-semibold">
            <Users className="w-3.5 h-3.5 text-[#0F5A45]" />
            <span>الطلبة المسجلون: {registeredCount === null ? '...' : registeredCount}</span>
          </div>
          <div className="px-3 py-1.5 rounded-lg bg-[#E9F4EF] border border-[#0F5A45]/20 text-[#0F5A45] font-semibold">
            الأجهزة المفعّلة للجوال: {subCount === null ? '...' : subCount}
          </div>
        </div>
      </div>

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
