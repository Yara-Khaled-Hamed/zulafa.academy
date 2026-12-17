import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Bell,
  CheckCircle2,
  Copy,
  KeyRound,
  RefreshCw,
  Save,
  Send,
  Sparkles,
} from 'lucide-react';
import {
  countPushSubscriptionsForCohort,
  disableStalePushSubscriptions,
  getAllCachedCohortNotificationMetas,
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
import type { Cohort, CohortNotificationConfig, Lecture, Quiz } from '../types/academy';

interface AdminNotificationsTabProps {
  cohorts: Cohort[];
  onFeedback: (fb: { type: 'ok' | 'err'; text: string } | null) => void;
  onDataChanged?: () => void;
}

const DISPATCHED_REFS_KEY = 'zulfi_admin_dispatched_refs_v1';
const TELEGRAM_TOKEN_STORAGE_KEY = 'zulfi_admin_tg_bot_token_v1';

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
    // Prune entries older than 30 days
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

function generateSafeNtfyTopic(cohortId: string): string {
  const cleanCohort = cohortId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 14) || 'cohort';
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `zulfi-${cleanCohort}-${rand}`;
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
    ntfySent: number;
    telegramSent: number;
  } | null>(null);

  const [targetCohortId, setTargetCohortId] = useState('all');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [targetUrl, setTargetUrl] = useState('/#/');
  const [manualBusy, setManualBusy] = useState(false);

  const [configCohortId, setConfigCohortId] = useState(cohorts[0]?.id || '');
  const [channelConfigs, setChannelConfigs] = useState<Record<string, CohortNotificationConfig>>(
    () => {
      const cached = getAllCachedCohortNotificationMetas();
      const out: Record<string, CohortNotificationConfig> = {};
      for (const [cId, meta] of Object.entries(cached)) {
        out[cId] = meta.config || {};
      }
      return out;
    }
  );
  const [ntfyTopicInput, setNtfyTopicInput] = useState('');
  const [telegramChatIdInput, setTelegramChatIdInput] = useState('');
  const [telegramInviteInput, setTelegramInviteInput] = useState('');
  const [telegramBotToken, setTelegramBotToken] = useState(() => {
    try {
      return localStorage.getItem(TELEGRAM_TOKEN_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [configSaving, setConfigSaving] = useState(false);

  const [subCount, setSubCount] = useState<number | null>(null);
  const [targetCohortSubCount, setTargetCohortSubCount] = useState<number | null>(null);
  const [serverKeyStatus, setServerKeyStatus] = useState<{
    persistent: boolean;
    hasEnvTelegramToken: boolean;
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

  useEffect(() => {
    if (!configCohortId && cohorts.length > 0) {
      setConfigCohortId(cohorts[0].id);
    }
  }, [cohorts, configCohortId]);

  const refreshChannelData = useCallback(async () => {
    try {
      const [, activeCount, keyInfo] = await Promise.all([
        listAllLectures().catch(() => [] as Lecture[]),
        countPushSubscriptionsForCohort('all'),
        fetchServerVapidPublicKey(),
      ]);
      const cached = getAllCachedCohortNotificationMetas();
      const nextMap: Record<string, CohortNotificationConfig> = {};
      for (const [cId, meta] of Object.entries(cached)) {
        nextMap[cId] = meta.config || {};
      }
      setChannelConfigs(nextMap);
      setSubCount(activeCount);
      if (keyInfo) {
        setServerKeyStatus({
          persistent: keyInfo.persistent,
          hasEnvTelegramToken: keyInfo.hasEnvTelegramToken,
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
    void countPushSubscriptionsForCohort(targetCohortId).then((cnt) => {
      if (active) setTargetCohortSubCount(cnt);
    });
    return () => {
      active = false;
    };
  }, [targetCohortId]);

  useEffect(() => {
    const cfg = channelConfigs[configCohortId] || {};
    setNtfyTopicInput(cfg.ntfyTopic || '');
    setTelegramChatIdInput(cfg.telegramChatId || '');
    setTelegramInviteInput(cfg.telegramInviteUrl || '');
  }, [channelConfigs, configCohortId]);

  const activeTelegramToken = telegramBotToken.trim();

  const handleSaveChannelConfig = async (e: FormEvent) => {
    e.preventDefault();
    if (!configCohortId) {
      onFeedback({ type: 'err', text: 'يرجى اختيار الدفعة أولاً.' });
      return;
    }

    const cleanTopic = ntfyTopicInput.trim();
    if (cleanTopic && !/^[a-zA-Z0-9_-]{4,80}$/.test(cleanTopic)) {
      onFeedback({
        type: 'err',
        text: 'اسم موضوع ntfy يجب أن يحتوي على حروف إنجليزية أو أرقام أو (-) و(_) فقط (٤ أحرف على الأقل).',
      });
      return;
    }

    setConfigSaving(true);
    onFeedback(null);
    try {
      try {
        if (activeTelegramToken) {
          localStorage.setItem(TELEGRAM_TOKEN_STORAGE_KEY, activeTelegramToken);
        } else {
          localStorage.removeItem(TELEGRAM_TOKEN_STORAGE_KEY);
        }
      } catch {
        // Ignore storage errors
      }

      const nextConfig: CohortNotificationConfig = {
        ...(cleanTopic ? { ntfyTopic: cleanTopic } : {}),
        ...(telegramChatIdInput.trim() ? { telegramChatId: telegramChatIdInput.trim() } : {}),
        ...(telegramInviteInput.trim() ? { telegramInviteUrl: telegramInviteInput.trim() } : {}),
      };

      const saved = await saveCohortNotificationMeta({
        cohortId: configCohortId,
        config: nextConfig,
      });

      setChannelConfigs((prev) => ({ ...prev, [configCohortId]: saved.config }));
      onDataChanged?.();
      onFeedback({
        type: 'ok',
        text: 'تم حفظ إعدادات قنوات الإشعارات المجانية للدفعة بنجاح.',
      });
    } catch (err) {
      onFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر حفظ إعدادات القنوات.',
      });
    } finally {
      setConfigSaving(false);
    }
  };

  const buildChannelTargetsForCohort = (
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

    const ntfyTopics: string[] = [];
    const telegramTargets: Array<{ chatId: string; botToken?: string }> = [];

    for (const cId of targetCohorts) {
      const cfg = channelConfigs[cId];
      if (!cfg) continue;
      if (cfg.ntfyTopic?.trim()) ntfyTopics.push(cfg.ntfyTopic.trim());
      if (cfg.telegramChatId?.trim()) {
        telegramTargets.push({
          chatId: cfg.telegramChatId.trim(),
          ...(activeTelegramToken ? { botToken: activeTelegramToken } : {}),
        });
      }
    }

    return { targetCohorts, webPushTargets, ntfyTopics, telegramTargets };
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
      let ntfySent = 0;
      let telegramSent = 0;
      const staleAll: string[] = [];
      const errors: string[] = [];

      for (const lec of dueLectures) {
        const refKey = `lecture_${lec.id}`;
        if (dispatchedMap[refKey]) {
          skippedAlreadySent += 1;
          continue;
        }
        const { webPushTargets, ntfyTopics, telegramTargets } = buildChannelTargetsForCohort(
          lec.cohortId,
          allSubs
        );

        const msgTitle = `محاضرة جديدة في ${lec.subject}`;
        const msgBody = `${lec.title} — أصبحت متاحة الآن للاستماع والمشاهدة.`;
        const msgUrl = `/#/lecture/${encodeURIComponent(lec.id)}`;

        if (webPushTargets.length > 0 || ntfyTopics.length > 0 || telegramTargets.length > 0) {
          const res = await dispatchFreeBroadcast({
            title: msgTitle,
            body: msgBody,
            url: msgUrl,
            tag: refKey,
            webPushTargets,
            ntfyTopics,
            telegramTargets,
            onProgress: (progress) => setDispatchProgress({ source: 'auto', progress }),
          });
          webPushSent += res.webPushSent;
          ntfySent += res.ntfySent;
          telegramSent += res.telegramSent;
          staleAll.push(...res.staleDocIds);
          errors.push(...res.ntfyErrors, ...res.telegramErrors, ...(res.webPushErrors || []));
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
        const { webPushTargets, ntfyTopics, telegramTargets } = buildChannelTargetsForCohort(
          qz.cohortId,
          allSubs
        );

        const msgTitle = 'اختبار متاح الآن في أكاديمية زلفى';
        const msgBody = `${qz.title} — يُرجى الدخول وحل الاختبار قبل إغلاقه.`;
        const msgUrl = `/#/quiz/${encodeURIComponent(qz.id)}`;

        if (webPushTargets.length > 0 || ntfyTopics.length > 0 || telegramTargets.length > 0) {
          const res = await dispatchFreeBroadcast({
            title: msgTitle,
            body: msgBody,
            url: msgUrl,
            tag: refKey,
            webPushTargets,
            ntfyTopics,
            telegramTargets,
            onProgress: (progress) => setDispatchProgress({ source: 'auto', progress }),
          });
          webPushSent += res.webPushSent;
          ntfySent += res.ntfySent;
          telegramSent += res.telegramSent;
          staleAll.push(...res.staleDocIds);
          errors.push(...res.ntfyErrors, ...res.telegramErrors, ...(res.webPushErrors || []));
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
        ntfySent,
        telegramSent,
      });

      if (errors.length > 0) {
        onFeedback({
          type: 'err',
          text: `تمت معالجة ${dispatchedCount} محتوى (Web Push نجح: ${webPushSent})، مع ملاحظة: ${errors[0]}`,
        });
      } else {
        onFeedback({
          type: 'ok',
          text:
            dispatchedCount > 0
              ? `تم إرسال إشعارات ${dispatchedCount} محتوى جديد (Web Push: ${webPushSent} · ntfy: ${ntfySent} · تيليجرام: ${telegramSent}). كما تظهر تلقائياً في جرس المنصة لجميع الطلبة.`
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
      const { targetCohorts, webPushTargets, ntfyTopics, telegramTargets } =
        buildChannelTargetsForCohort(targetCohortId, subs);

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
      let ntfySent = 0;
      let telegramSent = 0;
      const channelErrors: string[] = [];

      if (webPushTargets.length > 0 || ntfyTopics.length > 0 || telegramTargets.length > 0) {
        const res = await dispatchFreeBroadcast({
          title: title.trim(),
          body: body.trim(),
          url: targetUrl,
          webPushTargets,
          ntfyTopics,
          telegramTargets,
          onProgress: (progress) => setDispatchProgress({ source: 'manual', progress }),
        });
        webPushSent = res.webPushSent;
        webPushFailed = res.webPushFailed;
        ntfySent = res.ntfySent;
        telegramSent = res.telegramSent;
        channelErrors.push(...res.ntfyErrors, ...res.telegramErrors, ...(res.webPushErrors || []));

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
          text: `تم نشر الإشعار داخل جرس المنصة (نجح Web Push: ${webPushSent}، تعذر: ${webPushFailed} · ntfy: ${ntfySent} · تيليجرام: ${telegramSent}). ملاحظة: ${channelErrors[0]}`,
        });
      } else {
        onFeedback({
          type: 'ok',
          text: `تم إرسال التنبيه وحفظه في جرس المنصة (Web Push: ${webPushSent} جهاز · ntfy: ${ntfySent} · تيليجرام: ${telegramSent}).`,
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

  const activeNtfyPreviewUrl = useMemo(() => {
    const t = ntfyTopicInput.trim();
    return t ? `https://ntfy.sh/${encodeURIComponent(t)}` : '';
  }, [ntfyTopicInput]);

  const selectedTargetChannelsSummary = useMemo(() => {
    const targetIds = targetCohortId === 'all' ? cohorts.map((c) => c.id) : [targetCohortId];
    let ntfyCount = 0;
    let tgCount = 0;
    for (const cId of targetIds) {
      const cfg = channelConfigs[cId];
      if (!cfg) continue;
      if (cfg.ntfyTopic?.trim()) ntfyCount += 1;
      if (cfg.telegramChatId?.trim()) tgCount += 1;
    }
    return { ntfyCount, tgCount };
  }, [channelConfigs, cohorts, targetCohortId]);

  return (
    <div className="space-y-6">
      {/* Overview strip of free notification channels */}
      <div className="bg-[#FFFDF8] border border-[#E8DFC8] rounded-xl p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1">
          <p className="text-sm font-bold text-[#082E23]">
            نظام الإشعارات المجاني متعدد القنوات (بدون Firebase Admin أو حسابات مدفوعة)
          </p>
          <p className="text-xs text-slate-600 leading-relaxed">
            تصل إشعارات الخلفية لهواتف الطلبة والشاشة مغلقة عبر{' '}
            <strong>Web Push</strong> و<strong>ntfy.sh</strong> و<strong>تيليجرام</strong>، وتظهر تلقائياً في جرس المنصة.
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs shrink-0 tabular-nums">
          <div className="px-3 py-1.5 rounded-lg bg-[#F5EFE0] border border-[#E8DFC8] text-[#082E23] font-semibold">
            الأجهزة المفعّلة (Web Push): {subCount === null ? '...' : subCount}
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
        {/* Left Column: Auto Check + Free Channels Setup */}
        <div className="lg:col-span-5 space-y-6">
          <div className="bg-white border border-[#E8DFC8] rounded-xl p-6 space-y-4">
            <div className="flex items-start gap-2.5 border-b border-[#EFE8D5] pb-3.5">
              <Bell className="w-5 h-5 text-[#C89020] shrink-0 mt-0.5" />
              <div>
                <h2 className="text-lg font-bold text-[#082E23]">إرسال المحاضرات والاختبارات المستحقة</h2>
                <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                  يفحص المحاضرات التي حان موعدها (خلال ٤٨ ساعة) والاختبارات المفتوحة الآن، ويرسل تنبيهاً عبر جميع القنوات المفعّلة دفعة واحدة.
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
                  التسليم: Web Push ({autoResult.webPushSent}) · ntfy ({autoResult.ntfySent}) · تيليجرام ({autoResult.telegramSent})
                </p>
              </div>
            )}
          </div>

          {/* Free External Channels Per Cohort (ntfy.sh + Telegram) */}
          <form
            onSubmit={handleSaveChannelConfig}
            className="bg-white border border-[#E8DFC8] rounded-xl p-6 space-y-4"
          >
            <div className="border-b border-[#EFE8D5] pb-3.5">
              <h2 className="text-lg font-bold text-[#082E23]">قنوات تنبيه الجوال المجانية للدفعة</h2>
              <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                لضمان وصول الإشعارات لهواتف الطلبة حتى لو أغلقوا المتصفح، اربط الدفعة بتطبيق{' '}
                <strong>ntfy</strong> المجاني أو قناة <strong>تيليجرام</strong>.
              </p>
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-700">الدفعة</label>
              <select
                value={configCohortId}
                onChange={(e) => setConfigCohortId(e.target.value)}
                className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg bg-white text-sm"
              >
                {cohorts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.termLabel})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between gap-2">
                <label className="block text-xs font-medium text-slate-700">
                  موضوع تنبيهات ntfy.sh (مجاني بدون حساب)
                </label>
                <button
                  type="button"
                  onClick={() => setNtfyTopicInput(generateSafeNtfyTopic(configCohortId))}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0F5A45] hover:underline cursor-pointer"
                >
                  <Sparkles className="w-3 h-3 text-[#C89020]" />
                  <span>توليد اسم تلقائي</span>
                </button>
              </div>
              <input
                type="text"
                dir="ltr"
                value={ntfyTopicInput}
                onChange={(e) => setNtfyTopicInput(e.target.value)}
                placeholder="zulfi-cohort-xxxxx"
                className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm font-mono"
              />
              {activeNtfyPreviewUrl && (
                <div className="flex items-center justify-between gap-2 bg-[#FBF9F4] border border-[#E8DFC8] rounded-md px-3 py-1.5 text-[11px] text-slate-600">
                  <span dir="ltr" className="truncate font-mono">
                    {activeNtfyPreviewUrl}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(activeNtfyPreviewUrl);
                      onFeedback({ type: 'ok', text: 'تم نسخ رابط اشتراك ntfy للطلبة.' });
                    }}
                    className="inline-flex items-center gap-1 text-[#0F5A45] font-semibold shrink-0 cursor-pointer"
                  >
                    <Copy className="w-3 h-3" />
                    <span>نسخ</span>
                  </button>
                </div>
              )}
            </div>

            <div className="space-y-3 pt-2 border-t border-[#EFE8D5]">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">
                  معرّف قناة أو مجموعة تيليجرام (اختياري)
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={telegramChatIdInput}
                  onChange={(e) => setTelegramChatIdInput(e.target.value)}
                  placeholder="@zulfi_channel أو -1001234567890"
                  className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm font-mono"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">
                  رابط دعوة قناة تيليجرام للطلبة (يظهر للطلبة في الجرس)
                </label>
                <input
                  type="url"
                  dir="ltr"
                  value={telegramInviteInput}
                  onChange={(e) => setTelegramInviteInput(e.target.value)}
                  placeholder="https://t.me/+..."
                  className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">
                  توكن بوت تيليجرام من @BotFather
                  {serverKeyStatus?.hasEnvTelegramToken ? ' (مضبوط على الخادم)' : ''}
                </label>
                <input
                  type="password"
                  dir="ltr"
                  value={telegramBotToken}
                  onChange={(e) => setTelegramBotToken(e.target.value)}
                  placeholder="123456:ABC-DEF..."
                  className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm font-mono"
                />
                <p className="text-[11px] text-slate-500">
                  يُحفظ التوكن في متصفح المشرف فقط ولا يُخزّن للطلبة في قاعدة البيانات. أضف البوت مشرفاً في القناة ليرسل الإشعارات فوراً.
                </p>
              </div>
            </div>

            <button
              type="submit"
              disabled={configSaving}
              className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-5 border border-[#0F5A45] bg-[#FBF9F4] text-[#0F5A45] text-sm font-semibold rounded-lg hover:bg-[#F5EFE0] disabled:opacity-60 cursor-pointer"
            >
              <Save className="w-4 h-4" />
              <span>{configSaving ? 'جارٍ الحفظ...' : 'حفظ إعدادات قنوات الدفعة'}</span>
            </button>
          </form>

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
              تعمل إشعارات Web Push مجاناً الآن بدون أي إعداد. وعند النشر الدائم على Vercel يُنصح بنسخ المفتاحين وإضافتهما كمتغيرات بيئة (`VAPID_PUBLIC_KEY` و`VAPID_PRIVATE_KEY`) حتى لا تتغير عند إعادة التشغيل.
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

        {/* Right Column: Manual Instant Multi-Channel Notification */}
        <form
          onSubmit={handleSendManual}
          className="lg:col-span-7 bg-white border border-[#E8DFC8] rounded-xl p-6 space-y-4"
        >
          <div className="border-b border-[#EFE8D5] pb-3.5">
            <h2 className="text-lg font-bold text-[#082E23]">إرسال تنبيه مباشر للطلبة</h2>
            <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
              يُحفظ التنبيه فوراً في <strong>جرس الإشعارات داخل المنصة</strong> لجميع طلبة الدفعة، ويُرسل في الوقت نفسه إلى أجهزة <strong>Web Push</strong> وقنوات <strong>ntfy</strong> و<strong>تيليجرام</strong> المربوطة.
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
              أجهزة Web Push للوجهة المحددة:{' '}
              <strong className="text-[#0F5A45]">
                {targetCohortSubCount === null ? '...' : targetCohortSubCount}
              </strong>
            </span>
            <span>
              قنوات ntfy المربوطة:{' '}
              <strong className="text-[#0F5A45]">{selectedTargetChannelsSummary.ntfyCount}</strong>
            </span>
            <span>
              قنوات تيليجرام المربوطة:{' '}
              <strong className="text-[#0F5A45]">{selectedTargetChannelsSummary.tgCount}</strong>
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
            <span>{manualBusy ? 'جارٍ الإرسال على دفعات...' : 'إرسال الإشعار الآن عبر القنوات المفعّلة'}</span>
          </button>
        </form>
      </div>
    </div>
  );
}
