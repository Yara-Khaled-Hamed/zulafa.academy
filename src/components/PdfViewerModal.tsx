import { useEffect, useState } from 'react';
import { CheckCircle2, CloudDownload, Download, ExternalLink, X } from 'lucide-react';
import {
  getOfflineMediaBlobUrl,
  getOfflineMediaRecord,
  saveMediaForOffline,
  subscribeOfflineMediaChanges,
  type OfflineMediaRecord,
} from '../lib/offlineMedia';
import {
  getPdfUrlInfo,
  getTelegramStreamProxyUrl,
  resolveTelegramMediaClient,
  type TelegramResolvedMedia,
} from '../lib/scheduleUtils';

interface PdfViewerModalProps {
  title: string;
  url: string;
  onClose: () => void;
}

export function PdfViewerModal({ title, url, onClose }: PdfViewerModalProps) {
  const pdf = getPdfUrlInfo(url);
  const [resolvingTg, setResolvingTg] = useState(pdf.isTelegramEmbed);
  const [tgMedia, setTgMedia] = useState<TelegramResolvedMedia | null>(null);
  const [useDirectPdfFallback, setUseDirectPdfFallback] = useState(false);

  const [offlineRecord, setOfflineRecord] = useState<OfflineMediaRecord | null>(() =>
    getOfflineMediaRecord(url)
  );
  const [offlineBlobUrl, setOfflineBlobUrl] = useState<string | null>(null);
  const [offlineMimeType, setOfflineMimeType] = useState<string>('application/pdf');
  const [savingOffline, setSavingOffline] = useState(false);
  const [saveProgress, setSaveProgress] = useState<number | null>(null);
  const [offlineError, setOfflineError] = useState('');

  useEffect(() => {
    let active = true;
    let currentBlobUrl: string | null = null;

    const loadOffline = async () => {
      const rec = getOfflineMediaRecord(url);
      if (active) setOfflineRecord(rec);
      const cached = await getOfflineMediaBlobUrl(url);
      if (!active) {
        if (cached?.blobUrl) URL.revokeObjectURL(cached.blobUrl);
        return;
      }
      if (currentBlobUrl && currentBlobUrl !== cached?.blobUrl) {
        URL.revokeObjectURL(currentBlobUrl);
      }
      currentBlobUrl = cached?.blobUrl || null;
      setOfflineBlobUrl(currentBlobUrl);
      if (cached?.mimeType) {
        setOfflineMimeType(cached.mimeType);
      }
    };

    void loadOffline();
    const unsub = subscribeOfflineMediaChanges(() => {
      void loadOffline();
    });

    return () => {
      active = false;
      unsub();
      if (currentBlobUrl) {
        URL.revokeObjectURL(currentBlobUrl);
      }
    };
  }, [url]);

  useEffect(() => {
    let active = true;
    setUseDirectPdfFallback(false);

    if (pdf.isTelegramEmbed) {
      setResolvingTg(true);
      resolveTelegramMediaClient(url)
        .then((res) => {
          if (active) setTgMedia(res);
        })
        .finally(() => {
          if (active) setResolvingTg(false);
        });
    } else {
      setResolvingTg(false);
      setTgMedia(null);
    }

    return () => {
      active = false;
    };
  }, [url, pdf.isTelegramEmbed]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const handleSaveOffline = async () => {
    setOfflineError('');
    setSavingOffline(true);
    setSaveProgress(null);
    try {
      await saveMediaForOffline({
        url,
        title,
        kindHint: 'pdf',
        onProgress: (pct) => setSaveProgress(pct),
      });
    } catch (err: unknown) {
      setOfflineError(
        err instanceof Error ? err.message : 'تعذر حفظ الملف للتشغيل بدون إنترنت.'
      );
    } finally {
      setSavingOffline(false);
      setSaveProgress(null);
    }
  };

  const directTelegramDocUrl = tgMedia?.documentUrl
    ? getTelegramStreamProxyUrl(tgMedia.documentUrl)
    : '';
  const activeEmbedUrl = offlineBlobUrl
    ? offlineBlobUrl
    : directTelegramDocUrl
    ? directTelegramDocUrl
    : useDirectPdfFallback
    ? pdf.downloadUrl
    : pdf.embedUrl;
  const activeDownloadUrl = offlineBlobUrl || directTelegramDocUrl || pdf.downloadUrl;

  return (
    <div
      className="fixed inset-0 z-50 bg-[#082E23]/70 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="bg-white border border-[#E8DFC8] rounded-xl w-full max-w-5xl h-[88vh] flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E8DFC8] bg-[#FFFDF8] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-base sm:text-lg font-bold text-[#082E23] truncate max-w-md">
              {title}
            </h2>
            {offlineRecord && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#0F5A45]/10 text-[#0F5A45] text-[11px] font-semibold shrink-0">
                <CheckCircle2 className="w-3 h-3" />
                <span>متاح بدون نت</span>
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!offlineRecord && (
              <button
                type="button"
                disabled={savingOffline}
                onClick={handleSaveOffline}
                className="inline-flex items-center gap-1.5 px-3 py-2 border border-[#C89020]/60 bg-white text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] disabled:opacity-60 cursor-pointer"
              >
                <CloudDownload className="w-3.5 h-3.5 text-[#0F5A45]" />
                <span>
                  {savingOffline
                    ? saveProgress !== null
                      ? `جارٍ الحفظ ${saveProgress}%`
                      : 'جارٍ الحفظ...'
                    : 'حفظ بدون نت'}
                </span>
              </button>
            )}

            {!offlineBlobUrl && !pdf.isTelegramEmbed && !pdf.isTelegramPrivate && /\.pdf(\?.*)?$/i.test(pdf.downloadUrl) && (
              <button
                type="button"
                onClick={() => setUseDirectPdfFallback((v) => !v)}
                className="px-3 py-2 border border-[#DDD2B5] text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] cursor-pointer"
              >
                {useDirectPdfFallback ? 'عارض Google للملف' : 'عارض المتصفح المباشر'}
              </button>
            )}
            <a
              href={activeDownloadUrl}
              download={offlineBlobUrl ? `${title}.pdf` : true}
              target={offlineBlobUrl ? undefined : '_blank'}
              rel={offlineBlobUrl ? undefined : 'noopener noreferrer'}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635]"
            >
              <Download className="w-3.5 h-3.5" />
              <span>تحميل</span>
            </a>
            {!offlineBlobUrl && (
              <a
                href={pdf.originalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-2 border border-[#DDD2B5] text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0]"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>فتح في تبويب مستقل</span>
              </a>
            )}
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1 px-3 py-2 border border-[#DDD2B5] text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>إغلاق</span>
            </button>
          </div>
        </div>

        {offlineError && (
          <div className="px-5 py-2 bg-red-50 border-b border-red-200 text-xs text-red-700">
            {offlineError}
          </div>
        )}

        <div className="flex-1 bg-[#F5EFE0] flex items-center justify-center p-2 sm:p-4">
          {offlineBlobUrl ? (
            <object
              data={offlineBlobUrl}
              type={offlineMimeType || 'application/pdf'}
              className="w-full h-full rounded-lg border border-[#E8DFC8] bg-white"
            >
              <div className="h-full flex flex-col items-center justify-center p-6 text-center space-y-4 bg-white rounded-lg">
                <p className="text-sm text-slate-700 leading-relaxed">
                  الملف محفوظ على جهازك ومتاح بدون إنترنت. اضغط بالأسفل لفتحه أو تنزيله مباشرة:
                </p>
                <a
                  href={offlineBlobUrl}
                  download={`${title}.pdf`}
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635]"
                >
                  <Download className="w-4 h-4" />
                  <span>فتح / تحميل الملف المحفوظ</span>
                </a>
              </div>
            </object>
          ) : resolvingTg ? (
            <div className="bg-white border border-[#E8DFC8] rounded-xl px-6 py-4 text-sm text-slate-600">
              جارٍ تجهيز الملف للعرض داخل الموقع...
            </div>
          ) : pdf.isTerabox ? (
            <div className="max-w-md bg-white border border-[#E8DFC8] rounded-xl p-6 text-center space-y-4">
              <p className="text-sm text-slate-700 leading-relaxed">
                هذا الملف محفوظ على <span className="font-bold text-[#082E23]">TeraBox</span>؛ اضغط بالأسفل لفتحه أو تحميله مباشرة من تيرابوكس.
              </p>
              <a
                href={pdf.originalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635]"
              >
                <span>فتح الملف على TeraBox</span>
                <ExternalLink className="w-4 h-4" />
              </a>
            </div>
          ) : pdf.isTelegramPrivate || !activeEmbedUrl ? (
            <div className="max-w-md bg-white border border-[#E8DFC8] rounded-xl p-6 text-center space-y-4">
              <p className="text-sm text-slate-700 leading-relaxed">
                تعذر عرض هذا الملف داخل الصفحة حالياً؛ يمكنك فتحه في نافذة جديدة أو تحميله.
              </p>
              <a
                href={pdf.originalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635]"
              >
                <span>فتح الملف</span>
                <ExternalLink className="w-4 h-4" />
              </a>
            </div>
          ) : (
            <iframe
              src={activeEmbedUrl}
              title={title}
              className="w-full h-full rounded-lg border border-[#E8DFC8] bg-white"
            />
          )}
        </div>
      </div>
    </div>
  );
}
