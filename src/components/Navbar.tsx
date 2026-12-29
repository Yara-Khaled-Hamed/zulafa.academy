import { useEffect, useRef, useState } from 'react';
import { Bell, BookOpen, CheckCheck, ClipboardCheck, LogIn, LogOut, Megaphone, UserCog } from 'lucide-react';
import { PWAInstallButton } from './PWAInstallButton';
import { isSafeHttpUrl } from '../lib/scheduleUtils';
import type { AcademySocialSettings, AppNotificationItem } from '../types/academy';

export type ActiveSection = 'lectures' | 'quizzes' | 'grades' | 'admin';

interface NavbarProps {
  isAuthenticated: boolean;
  isAdmin: boolean;
  adminUnlocked: boolean;
  hasProfile: boolean;
  activeSection: ActiveSection;
  socialSettings?: AcademySocialSettings;
  onNavigate: (section: ActiveSection) => void;
  onOpenAccount?: () => void;
  onAuthAction: () => void;
  notifications?: AppNotificationItem[];
  seenNotificationIds?: Set<string>;
  onSelectNotification?: (item: AppNotificationItem) => void;
  onMarkAllNotificationsRead?: () => void;
}

function formatNotifTimeArabic(ts: number): string {
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60_000));
  if (diffMin < 2) return 'الآن';
  if (diffMin < 60) return `منذ ${diffMin} د`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `منذ ${diffHr} س`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `منذ ${diffDay} يوم`;
  try {
    return new Date(ts).toLocaleDateString('ar-EG', { month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

export function Navbar({
  isAuthenticated,
  isAdmin,
  adminUnlocked,
  hasProfile,
  activeSection,
  socialSettings,
  onNavigate,
  onOpenAccount,
  onAuthAction,
  notifications = [],
  seenNotificationIds,
  onSelectNotification,
  onMarkAllNotificationsRead,
}: NavbarProps) {
  const showAdminTab = isAuthenticated && isAdmin && adminUnlocked;
  const showStudentLinks = isAuthenticated && (hasProfile || showAdminTab);
  const facebookUrl =
    socialSettings?.facebookUrl && isSafeHttpUrl(socialSettings.facebookUrl)
      ? socialSettings.facebookUrl
      : '';
  const youtubeUrl =
    socialSettings?.youtubeUrl && isSafeHttpUrl(socialSettings.youtubeUrl)
      ? socialSettings.youtubeUrl
      : '';
  const hasSocialLinks = Boolean(facebookUrl || youtubeUrl);

  const [bellOpen, setBellOpen] = useState(false);
  const bellRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!bellOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (bellRef.current && !bellRef.current.contains(e.target as Node)) {
        setBellOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [bellOpen]);

  const unreadNotifications = notifications.filter((item) => !seenNotificationIds?.has(item.id));
  const unreadCount = unreadNotifications.length;

  return (
    <header className="sticky top-0 z-30 bg-[#FFFDF8]/95 backdrop-blur-sm border-b border-[#E8DFC8]">
      <div className="max-w-7xl mx-auto px-2.5 sm:px-8 h-16 flex items-center justify-between gap-2 sm:gap-6">
        {/* Zone 1: Academy Emblem + Wordmark */}
        <button
          type="button"
          onClick={() => onNavigate(showAdminTab && !hasProfile ? 'admin' : 'lectures')}
          className="inline-flex items-center gap-1.5 sm:gap-3 whitespace-nowrap shrink-0 cursor-pointer hover:opacity-85 transition-opacity"
        >
          <img
            src="/assets/zulfi-emblem.webp"
            alt="شعار أكاديمية زلفى للعلم الشرعي"
            width={40}
            height={40}
            className="w-8 h-8 sm:w-10 sm:h-10 rounded-lg object-cover border border-[#E8DFC8] bg-[#FBF9F4] shrink-0"
          />
          <span className="font-scholarly text-lg sm:text-2xl font-bold text-[#0F5A45]">
            أكاديمية زلفى
          </span>
        </button>

        {/* Zone 2: Single-line nav links */}
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
          {showStudentLinks ? (
            <>
              <button
                type="button"
                onClick={() => onNavigate('lectures')}
                className={`py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                  activeSection === 'lectures'
                    ? 'text-[#0F5A45] border-[#C89020] font-semibold'
                    : 'border-transparent hover:text-[#0F5A45]'
                }`}
              >
                المحاضرات
              </button>
              <button
                type="button"
                onClick={() => onNavigate('quizzes')}
                className={`py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                  activeSection === 'quizzes'
                    ? 'text-[#0F5A45] border-[#C89020] font-semibold'
                    : 'border-transparent hover:text-[#0F5A45]'
                }`}
              >
                الاختبارات
              </button>
              <button
                type="button"
                onClick={() => onNavigate('grades')}
                className={`py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                  activeSection === 'grades'
                    ? 'text-[#0F5A45] border-[#C89020] font-semibold'
                    : 'border-transparent hover:text-[#0F5A45]'
                }`}
              >
                نتائجي
              </button>
              {showAdminTab && (
                <button
                  type="button"
                  onClick={() => onNavigate('admin')}
                  className={`py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                    activeSection === 'admin'
                      ? 'text-[#0F5A45] border-[#C89020] font-semibold'
                      : 'border-transparent hover:text-[#0F5A45]'
                  }`}
                >
                  إدارة الأكاديمية
                </button>
              )}
            </>
          ) : (
            <>
              <a href="#academy-overview" className="hover:text-[#0F5A45] transition-colors whitespace-nowrap shrink-0">
                عن الأكاديمية
              </a>
              <a href="#curriculum-subjects" className="hover:text-[#0F5A45] transition-colors whitespace-nowrap shrink-0">
                المناهج والمواد
              </a>
              <button
                type="button"
                onClick={onAuthAction}
                className="hover:text-[#0F5A45] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                بوابة الدخول
              </button>
            </>
          )}
        </nav>

        {/* Zone 3: Social icons (outside only) + Install App + Bell + Account + Auth */}
        <div className="flex items-center gap-1 sm:gap-2 shrink-0">
          {hasSocialLinks && !showStudentLinks && (
            <div
              className="flex items-center gap-1.5 shrink-0"
              aria-label="صفحات الأكاديمية"
            >
              {facebookUrl && (
                <a
                  href={facebookUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="صفحة أكاديمية زلفى على فيسبوك"
                  title="صفحة فيسبوك"
                  className="inline-flex items-center justify-center gap-1.5 h-8 sm:h-9 w-8 sm:w-auto sm:px-2.5 rounded-lg bg-[#C89020]/10 text-[#9E6B0D] hover:text-[#7A5209] hover:bg-[#C89020]/20 transition-colors whitespace-nowrap shrink-0"
                >
                  <svg className="w-4 h-4 sm:w-[17px] sm:h-[17px] fill-current text-[#B07D18] shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M22 12c0-5.52-4.48-10-10-10S2 6.48 2 12c0 4.84 3.44 8.87 8 9.8V15H8v-3h2V9.5C10 7.57 11.57 6 13.5 6H16v3h-2c-.55 0-1 .45-1 1v2h3v3h-3v6.95c5.05-.5 9-4.76 9-9.95z" />
                  </svg>
                  <span className="hidden sm:inline md:hidden lg:inline text-[11px] font-semibold">
                    صفحة فيسبوك
                  </span>
                  <span className="hidden md:inline lg:hidden text-[11px] font-semibold">
                    فيسبوك
                  </span>
                </a>
              )}
              {youtubeUrl && (
                <a
                  href={youtubeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="قناة أكاديمية زلفى على يوتيوب"
                  title="قناة يوتيوب"
                  className="inline-flex items-center justify-center gap-1.5 h-8 sm:h-9 w-8 sm:w-auto sm:px-2.5 rounded-lg bg-[#C89020]/10 text-[#9E6B0D] hover:text-[#7A5209] hover:bg-[#C89020]/20 transition-colors whitespace-nowrap shrink-0"
                >
                  <svg className="w-[18px] h-[18px] sm:w-[19px] sm:h-[19px] fill-current text-[#B07D18] shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M23.5 6.2a3.02 3.02 0 0 0-2.12-2.14C19.52 3.55 12 3.55 12 3.55s-7.52 0-9.38.51A3.02 3.02 0 0 0 .5 6.2 31.3 31.3 0 0 0 0 12a31.3 31.3 0 0 0 .5 5.8 3.02 3.02 0 0 0 2.12 2.14c1.86.51 9.38.51 9.38.51s7.52 0 9.38-.51a3.02 3.02 0 0 0 2.12-2.14A31.3 31.3 0 0 0 24 12a31.3 31.3 0 0 0-.5-5.8zM9.6 15.6V8.4L15.8 12l-6.2 3.6z" />
                  </svg>
                  <span className="hidden sm:inline md:hidden lg:inline text-[11px] font-semibold">
                    قناة يوتيوب
                  </span>
                  <span className="hidden md:inline lg:hidden text-[11px] font-semibold">
                    يوتيوب
                  </span>
                </a>
              )}
              <span className="hidden sm:block w-px h-5 bg-[#E8DFC8] mx-1" aria-hidden="true" />
            </div>
          )}

          <PWAInstallButton />

          {showStudentLinks && (
            <div className="relative" ref={bellRef}>
              <button
                type="button"
                onClick={() => setBellOpen((prev) => !prev)}
                className="relative inline-flex items-center justify-center w-9 h-9 border border-[#E8DFC8] bg-white text-[#082E23] rounded-lg hover:bg-[#F5EFE0] cursor-pointer"
                aria-label="الإشعارات غير المقروءة"
                title="الإشعارات غير المقروءة"
              >
                <Bell className={`w-4 h-4 ${unreadCount > 0 ? 'text-[#C89020]' : 'text-slate-600'}`} />
                {unreadCount > 0 && (
                  <span className="absolute -top-1.5 -left-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#C89020] text-white text-[10px] font-bold flex items-center justify-center tabular-nums shadow-xs">
                    {unreadCount > 99 ? '99+' : unreadCount}
                  </span>
                )}
              </button>

              {bellOpen && (
                <div
                  className="fixed sm:absolute left-3 right-3 sm:left-0 sm:right-auto top-16 sm:top-full sm:mt-2 sm:w-96 bg-[#FFFDF8] border border-[#E8DFC8] rounded-xl shadow-lg z-50 overflow-hidden"
                  role="dialog"
                  aria-label="قائمة الإشعارات غير المقروءة"
                >
                  <div className="px-4 py-3 bg-[#F5EFE0] border-b border-[#E8DFC8] flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#082E23]">
                      الإشعارات غير المقروءة ({unreadCount})
                    </span>
                    {unreadCount > 0 && onMarkAllNotificationsRead && (
                      <button
                        type="button"
                        onClick={() => onMarkAllNotificationsRead()}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0F5A45] hover:underline cursor-pointer"
                      >
                        <CheckCheck className="w-3.5 h-3.5" />
                        <span>تحديد الكل كمقروء</span>
                      </button>
                    )}
                  </div>

                  <div className="max-h-80 overflow-y-auto divide-y divide-[#EFE8D5]">
                    {unreadNotifications.length === 0 ? (
                      <p className="px-4 py-8 text-center text-xs text-slate-500">
                        لا توجد إشعارات غير مقروءة حالياً.
                      </p>
                    ) : (
                      unreadNotifications.slice(0, 25).map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            setBellOpen(false);
                            onSelectNotification?.(item);
                          }}
                          className="w-full text-right px-4 py-3 flex items-start gap-2.5 bg-[#FBF7EC] hover:bg-[#F5EFE0] transition-colors cursor-pointer"
                        >
                          <span className="mt-0.5 shrink-0">
                            {item.kind === 'quiz' ? (
                              <ClipboardCheck className="w-4 h-4 text-[#C89020]" />
                            ) : item.kind === 'announcement' ? (
                              <Megaphone className="w-4 h-4 text-[#0F5A45]" />
                            ) : (
                              <BookOpen className="w-4 h-4 text-[#0F5A45]" />
                            )}
                          </span>
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-xs font-bold text-[#082E23] truncate">
                                {item.title}
                              </p>
                              <span className="text-[10px] text-slate-400 shrink-0 tabular-nums">
                                {formatNotifTimeArabic(item.timestampMs)}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-600 line-clamp-2 leading-relaxed">
                              {item.body}
                            </p>
                          </div>
                          <span
                            className="w-2 h-2 rounded-full bg-[#C89020] shrink-0 mt-1.5"
                            aria-label="غير مقروء"
                          />
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {showStudentLinks && onOpenAccount && (
            <button
              type="button"
              onClick={onOpenAccount}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 sm:py-2 border border-[#E8DFC8] bg-white text-[#082E23] text-xs sm:text-sm font-medium rounded-lg hover:bg-[#F5EFE0] whitespace-nowrap shrink-0 cursor-pointer"
              title="تعديل بيانات الحساب وكلمة المرور"
            >
              <UserCog className="w-4 h-4 text-[#C89020]" />
              <span className="hidden sm:inline">حسابي</span>
            </button>
          )}

          <button
            type="button"
            onClick={onAuthAction}
            className={`inline-flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-4 py-1.5 sm:py-2 text-xs sm:text-sm font-medium rounded-lg whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              isAuthenticated
                ? 'bg-[#F5EFE0] text-[#082E23] hover:bg-[#ECE2CA]'
                : 'bg-[#0F5A45] text-white hover:bg-[#0B4635]'
            }`}
          >
            {isAuthenticated ? (
              <>
                <LogOut className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">تسجيل الخروج</span>
                <span className="sm:hidden">خروج</span>
              </>
            ) : (
              <>
                <LogIn className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">تسجيل الدخول</span>
                <span className="sm:hidden">دخول</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Clearer high-contrast mobile navigation bar for authenticated students & supervisors */}
      {showStudentLinks && (
        <nav
          aria-label="التنقل السريع"
          className="md:hidden border-t border-[#E8DFC8] bg-[#F5EFE0] px-2.5 py-1.5"
        >
          <div className={`grid ${showAdminTab ? 'grid-cols-4' : 'grid-cols-3'} gap-1.5`}>
            <button
              type="button"
              onClick={() => onNavigate('lectures')}
              className={`min-h-[38px] px-2 py-1.5 rounded-lg text-xs whitespace-nowrap transition-colors cursor-pointer ${
                activeSection === 'lectures'
                  ? 'bg-[#0F5A45] text-white font-bold shadow-xs'
                  : 'bg-white/90 text-[#082E23] font-semibold border border-[#E8DFC8] hover:bg-white'
              }`}
            >
              المحاضرات
            </button>
            <button
              type="button"
              onClick={() => onNavigate('quizzes')}
              className={`min-h-[38px] px-2 py-1.5 rounded-lg text-xs whitespace-nowrap transition-colors cursor-pointer ${
                activeSection === 'quizzes'
                  ? 'bg-[#0F5A45] text-white font-bold shadow-xs'
                  : 'bg-white/90 text-[#082E23] font-semibold border border-[#E8DFC8] hover:bg-white'
              }`}
            >
              الاختبارات
            </button>
            <button
              type="button"
              onClick={() => onNavigate('grades')}
              className={`min-h-[38px] px-2 py-1.5 rounded-lg text-xs whitespace-nowrap transition-colors cursor-pointer ${
                activeSection === 'grades'
                  ? 'bg-[#0F5A45] text-white font-bold shadow-xs'
                  : 'bg-white/90 text-[#082E23] font-semibold border border-[#E8DFC8] hover:bg-white'
              }`}
            >
              نتائجي
            </button>
            {showAdminTab && (
              <button
                type="button"
                onClick={() => onNavigate('admin')}
                className={`min-h-[38px] px-1.5 py-1.5 rounded-lg text-xs whitespace-nowrap transition-colors cursor-pointer ${
                  activeSection === 'admin'
                    ? 'bg-[#0F5A45] text-white font-bold shadow-xs'
                    : 'bg-white/90 text-[#082E23] font-semibold border border-[#E8DFC8] hover:bg-white'
                }`}
              >
                الإدارة
              </button>
            )}
          </div>
        </nav>
      )}
    </header>
  );
}
