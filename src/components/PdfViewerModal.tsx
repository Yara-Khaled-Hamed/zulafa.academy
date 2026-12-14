import { useEffect, useState } from 'react';
import { Download, ExternalLink, X } from 'lucide-react';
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

  const directTelegramDocUrl = tgMedia?.documentUrl
    ? getTelegramStreamProxyUrl(tgMedia.documentUrl)
    : '';
  const activeEmbedUrl = directTelegramDocUrl
    ? directTelegramDocUrl
    : useDirectPdfFallback
    ? pdf.downloadUrl
    : pdf.embedUrl;
  const activeDownloadUrl = directTelegramDocUrl || pdf.downloadUrl;

  return (
    <div
      className="fixed inset-0 z-50 bg-[#082E23]/70 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="bg-white border border-[#E8DFC8] rounded-xl w-full max-w-5xl h-[88vh] flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E8DFC8] bg-[#FFFDF8] flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base sm:text-lg font-bold text-[#082E23] truncate max-w-md">
            {title}
          </h2>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!pdf.isTelegramEmbed && !pdf.isTelegramPrivate && /\.pdf(\?.*)?$/i.test(pdf.downloadUrl) && (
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
              download
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635]"
            >
              <Download className="w-3.5 h-3.5" />
              <span>تحميل</span>
            </a>
            <a
              href={pdf.originalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-2 border border-[#DDD2B5] text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0]"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>فتح في تبويب مستقل</span>
            </a>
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

        <div className="flex-1 bg-[#F5EFE0] flex items-center justify-center p-2 sm:p-4">
          {resolvingTg ? (
            <div className="bg-white border border-[#E8DFC8] rounded-xl px-6 py-4 text-sm text-slate-600">
              جارٍ تجهيز الملف للعرض داخل الموقع...
            </div>
          ) : pdf.isTelegramPrivate || !activeEmbedUrl ? (
            <div className="max-w-md bg-white border border-[#E8DFC8] rounded-xl p-6 text-center space-y-4">
              <p className="text-sm text-slate-700 leading-relaxed">
                هذا الملف من قناة تليجرام خاصة لا تسمح بالمعاينة داخل المواقع؛ لفتحه داخل الموقع مباشرة يُنصح برفع الملف على Google Drive أو مشاركة منشور قناة عامة.
              </p>
              <a
                href={pdf.originalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635]"
              >
                <span>فتح الملف في تليجرام</span>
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
