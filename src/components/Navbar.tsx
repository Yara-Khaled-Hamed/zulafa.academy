import { LogOut, LogIn, UserCog } from 'lucide-react';
import { PWAInstallButton } from './PWAInstallButton';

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
}: NavbarProps) {
  const showAdminTab = isAuthenticated && isAdmin && adminUnlocked;
  const showStudentLinks = isAuthenticated && (hasProfile || showAdminTab);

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

        {/* Zone 3: Install App + Account settings + primary auth button */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <PWAInstallButton />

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
