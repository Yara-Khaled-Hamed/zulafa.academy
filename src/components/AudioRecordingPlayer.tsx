import { useEffect, useRef, useState } from 'react';
import {
  Download,
  ExternalLink,
  Headphones,
  Pause,
  Play,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  getAudioUrlInfo,
  getDriveStreamProxyUrl,
  getTelegramStreamProxyUrl,
  resolveTelegramMediaClient,
  type TelegramResolvedMedia,
} from '../lib/scheduleUtils';

interface AudioRecordingPlayerProps {
  title: string;
  url: string;
  compact?: boolean;
}

function formatAudioTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function AudioRecordingPlayer({ title, url, compact = false }: AudioRecordingPlayerProps) {
  const audioInfo = getAudioUrlInfo(url);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [streamError, setStreamError] = useState(false);

  const [resolvingTg, setResolvingTg] = useState(audioInfo.kind === 'telegram-embed');
  const [tgMedia, setTgMedia] = useState<TelegramResolvedMedia | null>(null);

  useEffect(() => {
    let active = true;
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setStreamError(false);

    if (audioInfo.kind === 'telegram-embed') {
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
  }, [url, audioInfo.kind]);

  const directTelegramCdnUrl = tgMedia?.audioUrl || tgMedia?.videoUrl || '';
  const effectiveStreamUrl = directTelegramCdnUrl
    ? getTelegramStreamProxyUrl(directTelegramCdnUrl)
    : audioInfo.kind === 'drive' && audioInfo.driveId
    ? getDriveStreamProxyUrl(audioInfo.driveId)
    : audioInfo.kind === 'audio'
    ? audioInfo.streamUrl
    : '';
  const effectiveDownloadUrl = directTelegramCdnUrl
    ? getTelegramStreamProxyUrl(directTelegramCdnUrl)
    : audioInfo.downloadUrl;

  const useNativePlayer = Boolean(effectiveStreamUrl);

  const togglePlay = async () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      try {
        await el.play();
        setIsPlaying(true);
      } catch {
        setStreamError(true);
      }
    } else {
      el.pause();
      setIsPlaying(false);
    }
  };

  const handleSeek = (nextTime: number) => {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = nextTime;
    setCurrentTime(nextTime);
  };

  const cycleRate = () => {
    const rates = [1, 1.25, 1.5, 2];
    const next = rates[(rates.indexOf(playbackRate) + 1) % rates.length];
    setPlaybackRate(next);
    if (audioRef.current) {
      audioRef.current.playbackRate = next;
    }
  };

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    if (audioRef.current) {
      audioRef.current.muted = next;
    }
  };

  return (
    <div
      className={`border border-[#E8DFC8] rounded-lg bg-[#FBF9F4] ${
        compact ? 'p-3.5 space-y-2.5' : 'p-5 space-y-3.5'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-bold text-[#082E23] min-w-0">
          <Headphones className="w-4 h-4 text-[#0F5A45] shrink-0" />
          <span className="truncate">{title}</span>
        </div>

        <a
          href={effectiveDownloadUrl}
          download
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          <span>{audioInfo.kind.startsWith('telegram') && !directTelegramCdnUrl ? 'فتح' : 'تحميل الصوت'}</span>
        </a>
      </div>

      {resolvingTg ? (
        <div className="bg-white border border-[#E8DFC8] rounded-lg px-4 py-3 text-xs text-slate-600">
          جارٍ تجهيز التسجيل الصوتي للتشغيل داخل المنصة...
        </div>
      ) : useNativePlayer ? (
        <div className="bg-white border border-[#E8DFC8] rounded-lg px-3.5 py-3 space-y-2">
          <audio
            ref={audioRef}
            src={effectiveStreamUrl}
            preload="metadata"
            onLoadedMetadata={(e) => {
              setDuration(e.currentTarget.duration || 0);
              setStreamError(false);
            }}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime || 0)}
            onEnded={() => setIsPlaying(false)}
            onPause={() => setIsPlaying(false)}
            onPlay={() => setIsPlaying(true)}
            onError={() => setStreamError(true)}
            className="hidden"
          />

          <div className="flex items-center gap-3" dir="ltr">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? 'إيقاف مؤقت' : 'تشغيل التسجيل'}
              className="w-10 h-10 rounded-full bg-[#0F5A45] text-white flex items-center justify-center hover:bg-[#0B4635] transition-colors shrink-0 cursor-pointer"
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
            </button>

            <div className="flex-1 flex items-center gap-2.5 min-w-0">
              <span className="text-[11px] font-mono text-slate-600 tabular-nums shrink-0">
                {formatAudioTime(currentTime)}
              </span>
              <input
                type="range"
                min={0}
                max={duration || 100}
                step={0.5}
                value={duration ? currentTime : 0}
                onChange={(e) => handleSeek(Number(e.target.value))}
                disabled={!duration}
                aria-label="شريط التقدم الصوتي"
                className="w-full accent-[#0F5A45] cursor-pointer"
              />
              <span className="text-[11px] font-mono text-slate-500 tabular-nums shrink-0">
                {formatAudioTime(duration)}
              </span>
            </div>

            <button
              type="button"
              onClick={cycleRate}
              className="px-2 py-1 border border-[#DDD2B5] rounded text-[11px] font-mono text-[#082E23] hover:bg-[#F5EFE0] shrink-0 cursor-pointer"
              title="سرعة التشغيل"
            >
              {playbackRate}x
            </button>

            <button
              type="button"
              onClick={toggleMute}
              aria-label={muted ? 'إلغاء كتم الصوت' : 'كتم الصوت'}
              className="p-1.5 text-slate-600 hover:text-[#0F5A45] shrink-0 cursor-pointer"
            >
              {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>
          </div>

          {streamError && (
            <div className="space-y-2.5 pt-2 border-t border-[#EFE8D5]">
              {audioInfo.kind === 'telegram-embed' && audioInfo.embedUrl ? (
                <iframe
                  src={audioInfo.embedUrl}
                  title={title}
                  className="w-full h-44 rounded-md border border-[#E8DFC8] bg-white"
                />
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 bg-[#FBF9F4] border border-[#E8DFC8] rounded-md p-3">
                  <span>الملف الصوتي غير متاح للتشغيل المباشر حالياً.</span>
                  <a
                    href={audioInfo.kind === 'drive' ? url : audioInfo.downloadUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-semibold text-[#0F5A45] underline shrink-0"
                  >
                    <span>فتح الملف في نافذة جديدة</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              )}
            </div>
          )}
        </div>
      ) : audioInfo.kind === 'drive' ? (
        <div className="bg-white border border-[#E8DFC8] rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-slate-600">الملف الصوتي غير متاح للتشغيل المباشر حالياً.</p>
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] shrink-0"
          >
            <span>فتح التسجيل</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      ) : audioInfo.kind === 'telegram-embed' ? (
        <div className="space-y-2">
          <iframe
            src={audioInfo.embedUrl}
            title={title}
            className="w-full h-44 rounded-md border border-[#E8DFC8] bg-white"
          />
          <p className="text-[11px] text-slate-500">
            اضغط زر التشغيل داخل المشغل أعلاه للاستماع مباشرة دون مغادرة الموقع.
          </p>
        </div>
      ) : (
        <div className="bg-white border border-[#E8DFC8] rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-slate-600 leading-relaxed">
            التسجيل الصوتي متاح للاستماع عبر الرابط المرفق.
          </p>
          <a
            href={audioInfo.downloadUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] shrink-0"
          >
            <Play className="w-3.5 h-3.5" />
            <span>الاستماع للتسجيل</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      )}
    </div>
  );
}
