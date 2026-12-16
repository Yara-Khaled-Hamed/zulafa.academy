import { useState, type FormEvent } from 'react';
import { Bell, CheckCircle2, RefreshCw, Send } from 'lucide-react';
import { dispatchAdminNotifications } from '../lib/pushNotifications';
import type { Cohort } from '../types/academy';

interface AdminNotificationsTabProps {
  cohorts: Cohort[];
  onFeedback: (fb: { type: 'ok' | 'err'; text: string } | null) => void;
}

export function AdminNotificationsTab({ cohorts, onFeedback }: AdminNotificationsTabProps) {
  const [autoBusy, setAutoBusy] = useState(false);
  const [autoResult, setAutoResult] = useState<{
    checkedLectures: number;
    checkedQuizzes: number;
    sentTotal: number;
    skippedAlreadySent: number;
  } | null>(null);

  const [targetCohortId, setTargetCohortId] = useState('all');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [targetUrl, setTargetUrl] = useState('/#/');
  const [manualBusy, setManualBusy] = useState(false);

  const handleTriggerDueDispatch = async () => {
    setAutoBusy(true);
    onFeedback(null);
    try {
      const res = await dispatchAdminNotifications({ action: 'auto' });
      const items = res.dispatchedItems || [];
      const sentTotal = items.reduce((acc, item) => acc + (item.sentCount || 0), 0);
      setAutoResult({
        checkedLectures: res.checkedLectures ?? 0,
        checkedQuizzes: res.checkedQuizzes ?? 0,
        sentTotal,
        skippedAlreadySent: res.skippedAlreadySent ?? 0,
      });
      onFeedback({
        type: 'ok',
        text:
          items.length > 0
            ? `تم فحص المواعيد وإرسال إشعارات ${items.length} محتوى جديد (${sentTotal} جهاز).`
            : 'تم الفحص بنجاح: لا توجد محاضرات أو اختبارات جديدة مستحقة للإرسال في هذه اللحظة.',
      });
    } catch (err) {
      onFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر فحص وإرسال الإشعارات المستحقة.',
      });
    } finally {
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
      const res = await dispatchAdminNotifications({
        action: 'manual',
        cohortId: targetCohortId,
        title: title.trim(),
        body: body.trim(),
        url: targetUrl,
      });
      onFeedback({
        type: 'ok',
        text: `تم إرسال الإشعار إلى ${res.sentCount ?? 0} جهاز من أصل ${res.totalTargets ?? 0} مشترك.`,
      });
      setTitle('');
      setBody('');
    } catch (err) {
      onFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر إرسال الإشعار.',
      });
    } finally {
      setManualBusy(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
      {/* Automatic Scheduled Dispatch Check */}
      <div className="lg:col-span-5 space-y-5">
        <div className="bg-white border border-[#E8DFC8] rounded-xl p-6 space-y-4">
          <div className="flex items-start gap-2.5 border-b border-[#EFE8D5] pb-3.5">
            <Bell className="w-5 h-5 text-[#C89020] shrink-0 mt-0.5" />
            <div>
              <h2 className="text-lg font-bold text-[#082E23]">الإرسال التلقائي للمواعيد</h2>
              <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                يعمل تلقائياً كل ١٥ دقيقة عبر GitHub Actions وFirebase لإرسال تنبيه فوري للطلبة عند حلول وقت نزول محاضرة أو فتح اختبار حتى لو التطبيق مغلق.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={autoBusy}
            onClick={() => void handleTriggerDueDispatch()}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${autoBusy ? 'animate-spin' : ''}`} />
            <span>{autoBusy ? 'جارٍ الفحص والإرسال...' : 'فحص وإرسال المستحق الآن'}</span>
          </button>

          {autoResult && (
            <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg p-3.5 text-xs text-slate-700 space-y-1 tabular-nums">
              <div className="flex items-center gap-1.5 font-semibold text-[#0F5A45]">
                <CheckCircle2 className="w-4 h-4 text-[#C89020]" />
                <span>نتيجة الفحص الأخير</span>
              </div>
              <p>المحاضرات التي حان موعدها: {autoResult.checkedLectures}</p>
              <p>الاختبارات التي فُتحت: {autoResult.checkedQuizzes}</p>
              <p>الأجهزة المستلمة للإشعار الجديد: {autoResult.sentTotal}</p>
            </div>
          )}
        </div>
      </div>

      {/* Manual Instant Cohort Notification */}
      <form
        onSubmit={handleSendManual}
        className="lg:col-span-7 bg-white border border-[#E8DFC8] rounded-xl p-6 space-y-4"
      >
        <div className="border-b border-[#EFE8D5] pb-3.5">
          <h2 className="text-lg font-bold text-[#082E23]">إرسال تنبيه مباشر للطلبة</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            أرسل إشعاراً فورياً لجميع الطلبة المشتركين أو لدفعة محددة (تذكير، تغيير موعد، أو نزول درس عاجل).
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
              <option value="all">جميع الدفعات المفعّلة للإشعارات</option>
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
            </select>
          </div>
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
            rows={3}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            maxLength={300}
            placeholder="مثال: يُفتح اختبار مادة الفقه في تمام الساعة الثامنة مساءً بتوقيت القاهرة."
            className="w-full px-3.5 py-2 border border-[#DDD2B5] rounded-lg text-sm"
            required
          />
        </div>

        <button
          type="submit"
          disabled={manualBusy}
          className="inline-flex items-center justify-center gap-2 py-2.5 px-6 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer"
        >
          <Send className="w-4 h-4" />
          <span>{manualBusy ? 'جارٍ الإرسال...' : 'إرسال الإشعار الآن'}</span>
        </button>
      </form>
    </div>
  );
}
