import { useEffect, useRef, useState } from 'react';
import { Bell, BookOpen, CheckCheck, ClipboardCheck, ExternalLink, LogIn, LogOut, Megaphone, UserCog } from 'lucide-react';
import { PWAInstallButton } from './PWAInstallButton';
import type { AppNotificationItem, CohortNotificationConfig } from '../types/academy';

export type ActiveSection = 'lectures' | 'quizzes' | 'grades' | 'admin';

interface NavbarProps {
  isAuthenticated: boolean;
  isAdmin: boolean;
  adminUnlocked: boolean;
  hasProfile: boolean;
  activeSection: ActiveSection;
  onNavigate: (section: ActiveSection) => void;
  onOpenAccount?: () => void;
  onAuthAction: () => void;
  notifications?: AppNotificationItem[];
  seenNotificationIds?: Set<string>;
  onSelectNotification?: (item: AppNotificationItem) => void;
  onMarkAllNotificationsRead?: () => void;
  cohortNotifConfig?: CohortNotificationConfig | null;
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
  onNavigate,
  onOpenAccount,
  onAuthAction,
  notifications = [],
  seenNotificationIds,
  onSelectNotification,
  onMarkAllNotificationsRead,
  cohortNotifConfig,
}: NavbarProps) {
  const showAdminTab = isAuthenticated && isAdmin && adminUnlocked;
  const showStudentLinks = isAuthenticated && (hasProfile || showAdminTab);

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

  const unreadCount = notifications.reduce((acc, item) => {
    return seenNotificationIds?.has(item.id) ? acc : acc + 1;
  }, 0);

  const ntfyUrl = cohortNotifConfig?.ntfyTopic?.trim()
    ? `https://ntfy.sh/${encodeURIComponent(cohortNotifConfig.ntfyTopic.trim())}`
    : '';
  const telegramInviteUrl = cohortNotifConfig?.telegramInviteUrl?.trim() || '';

  return (
    <header className="sticky top-0 z-30 bg-[#FFFDF8]/95 backdrop-blur-sm border-b border-[#E8DFC8]">
      <div className="max-w-7xl mx-auto px-3 sm:px-8 h-16 flex items-center justify-between gap-3 sm:gap-6">
        {/* Zone 1: Academy Emblem + Wordmark */}
        <button
          type="button"
          onClick={() => onNavigate(showAdminTab && !hasProfile ? 'admin' : 'lectures')}
          className="inline-flex items-center gap-2.5 sm:gap-3 whitespace-nowrap shrink-0 cursor-pointer hover:opacity-85 transition-opacity"
        >
          <img
            src="/assets/zulfi-emblem.webp"
            alt="شعار أكاديمية زلفى للعلم الشرعي"
            width={40}
            height={40}
            className="w-9 h-9 sm:w-10 sm:h-10 rounded-lg object-cover border border-[#E8DFC8] bg-[#FBF9F4] shrink-0"
          />
          <span className="font-scholarly text-xl sm:text-2xl font-bold text-[#0F5A45]">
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

        {/* Zone 3: Install App + Bell + Account settings + primary auth button */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <PWAInstallButton />

          {showStudentLinks && (
            <div className="relative" ref={bellRef}>
              <button
                type="button"
                onClick={() => setBellOpen((prev) => !prev)}
                className="relative inline-flex items-center justify-center w-9 h-9 border border-[#E8DFC8] bg-white text-[#082E23] rounded-lg hover:bg-[#F5EFE0] cursor-pointer"
                aria-label="الإشعارات والتنبيهات"
                title="الإشعارات والتنبيهات"
              >
                <Bell className={`w-4 h-4 ${unreadCount > 0 ? 'text-[#C89020]' : 'text-slate-600'}`} />
                {unreadCount > 0 && (
                  <span className="absolute -top-1.5 -left-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#C89020] text-white text-[10px] font-bold flex items-center justify-center tabular-nums shadow-xs">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>

              {bellOpen && (
                <div
                  className="fixed sm:absolute left-3 right-3 sm:left-0 sm:right-auto top-16 sm:top-full sm:mt-2 sm:w-96 bg-[#FFFDF8] border border-[#E8DFC8] rounded-xl shadow-lg z-50 overflow-hidden"
                  role="dialog"
                  aria-label="قائمة الإشعارات"
                >
                  <div className="px-4 py-3 bg-[#F5EFE0] border-b border-[#E8DFC8] flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#082E23]">
                      الإشعارات الحديثة ({notifications.length})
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
                    {notifications.length === 0 ? (
                      <p className="px-4 py-8 text-center text-xs text-slate-500">
                        لا توجد تنبيهات جديدة حالياً. ستظهر هنا المحاضرات والاختبارات فور موعدها.
                      </p>
                    ) : (
                      notifications.slice(0, 15).map((item) => {
                        const isUnread = !seenNotificationIds?.has(item.id);
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              setBellOpen(false);
                              onSelectNotification?.(item);
                            }}
                            className={`w-full text-right px-4 py-3 flex items-start gap-2.5 transition-colors cursor-pointer ${
                              isUnread ? 'bg-[#FBF7EC] hover:bg-[#F5EFE0]' : 'bg-white hover:bg-[#FBF9F4]'
                            }`}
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
                            {isUnread && (
                              <span
                                className="w-2 h-2 rounded-full bg-[#C89020] shrink-0 mt-1.5"
                                aria-label="غير مقروء"
                              />
                            )}
                          </button>
                        );
                      })
                    )}
                  </div>

                  {(telegramInviteUrl || ntfyUrl) && (
                    <div className="px-4 py-2.5 bg-[#FBF9F4] border-t border-[#E8DFC8] flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="text-slate-600 font-medium">تنبيهات الجوال الخارجية:</span>
                      {telegramInviteUrl && (
                        <a
                          href={telegramInviteUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#0F5A45] text-white font-semibold hover:bg-[#0B4635]"
                        >
                          <span>قناة تيليجرام</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                      {ntfyUrl && (
                        <a
                          href={ntfyUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#C89020] bg-white text-[#9E6B0D] font-semibold hover:bg-[#F5EFE0]"
                        >
                          <span>تطبيق ntfy</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  )}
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
                <span>تسجيل الدخول</span>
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
