import { useState } from 'react';
import { CheckCircle2, Download, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);
  const [installing, setInstalling] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      setInstalling(true);
      try {
        const result = await install();
        if (result === 'unavailable') {
          setShowGuideModal(true);
        }
      } finally {
        setInstalling(false);
      }
      return;
    }
    setShowGuideModal(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        disabled={installing}
        aria-label="تحميل التطبيق"
        title="تحميل وتثبيت منصة أكاديمية زلفى كتطبيق على الهاتف أو الحاسوب"
        className="inline-flex items-center gap-1.5 h-8 sm:h-9 px-2.5 sm:px-3 border border-[#0F5A45]/30 bg-[#FFFDF8] text-[#0F5A45] text-xs font-semibold rounded-lg hover:bg-[#0F5A45] hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span className="sm:hidden">التطبيق</span>
        <span className="hidden sm:inline">تحميل التطبيق</span>
      </button>

      {showGuideModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-title"
          onClick={() => setShowGuideModal(false)}
        >
          <div
            className="w-full max-w-md rounded-xl bg-white border border-[#E8DFC8] p-6 space-y-5 shadow-xl text-right"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-lg bg-[#FBF9F4] border border-[#E8DFC8] flex items-center justify-center shrink-0">
                  <Smartphone className="w-5 h-5 text-[#0F5A45]" />
                </div>
                <div>
                  <h3 id="pwa-install-title" className="text-base font-bold text-[#082E23]">
                    تثبيت تطبيق أكاديمية زلفى
                  </h3>
                  <p className="text-xs text-slate-500">
                    أضف المنصة على شاشة هاتفك للدخول السريع مثل أي برنامج
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="إغلاق"
                onClick={() => setShowGuideModal(false)}
                className="p-1 text-slate-400 hover:text-[#082E23] rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {isIOS ? (
              <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg p-4 space-y-3 text-sm text-[#082E23]">
                <p className="font-semibold text-[#0F5A45]">خطوات التثبيت على الآيفون والآيباد (Safari):</p>
                <ol className="space-y-2 text-xs sm:text-sm leading-relaxed text-slate-700 list-decimal list-inside">
                  <li>
                    اضغط على أيقونة <strong>المشاركة</strong>{' '}
                    <Share className="w-3.5 h-3.5 inline text-[#0F5A45] mx-0.5" /> في شريط متصفح Safari.
                  </li>
                  <li>
                    مرّر للأسفل واختر <strong>«إضافة إلى الصفحة الرئيسية»</strong> (Add to Home Screen).
                  </li>
                  <li>
                    اضغط على <strong>«إضافة»</strong> أعلى الشاشة ليظهر التطبيق بأيقونة الأكاديمية.
                  </li>
                </ol>
              </div>
            ) : (
              <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-lg p-4 space-y-3 text-sm text-[#082E23]">
                <p className="font-semibold text-[#0F5A45]">خطوات التثبيت على الأندرويد والحاسوب:</p>
                <ol className="space-y-2 text-xs sm:text-sm leading-relaxed text-slate-700 list-decimal list-inside">
                  <li>
                    إذا فتحتِ الرابط من داخل واتساب أو تليجرام، اضغطي على قائمة <strong>(⋮)</strong> واختر{' '}
                    <strong>«الفتح في المتصفح» (Chrome)</strong> أولاً.
                  </li>
                  <li>
                    في متصفح Chrome أو Edge، اضغطي على قائمة <strong>(⋮)</strong> أعلى الشاشة ثم اختر{' '}
                    <strong>«تثبيت التطبيق»</strong> أو <strong>«الإضافة إلى الشاشة الرئيسية»</strong>.
                  </li>
                  <li>
                    على الحاسوب، يمكنك أيضاً الضغط على أيقونة التثبيت في شريط العنوان بالأعلى.
                  </li>
                </ol>
              </div>
            )}

            <div className="flex items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-1.5 text-xs text-[#0F5A45]">
                <CheckCircle2 className="w-4 h-4 text-[#C89020] shrink-0" />
                <span>يعمل بشاشة كاملة وبسرعة عالية</span>
              </div>
              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                className="px-4 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] transition-colors cursor-pointer"
              >
                فهمت
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
