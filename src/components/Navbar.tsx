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
            src="/assets/aistudio/Emerald_and_Gold_Islamic_Academy_Emblem_8f65a89c.png"
            alt="شعار أكاديمية زلفى للعلم الشرعي"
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

      {/* Compact mobile navigation row for authenticated students & supervisors */}
      {showStudentLinks && (
        <div className="md:hidden border-t border-[#EFE8D5] px-4 py-2 flex items-center gap-4 overflow-x-auto text-xs font-medium">
          <button
            type="button"
            onClick={() => onNavigate('lectures')}
            className={`whitespace-nowrap shrink-0 py-1 ${
              activeSection === 'lectures' ? 'text-[#0F5A45] font-bold' : 'text-slate-600'
            }`}
          >
            المحاضرات
          </button>
          <button
            type="button"
            onClick={() => onNavigate('quizzes')}
            className={`whitespace-nowrap shrink-0 py-1 ${
              activeSection === 'quizzes' ? 'text-[#0F5A45] font-bold' : 'text-slate-600'
            }`}
          >
            الاختبارات
          </button>
          <button
            type="button"
            onClick={() => onNavigate('grades')}
            className={`whitespace-nowrap shrink-0 py-1 ${
              activeSection === 'grades' ? 'text-[#0F5A45] font-bold' : 'text-slate-600'
            }`}
          >
            نتائجي
          </button>
          {showAdminTab && (
            <button
              type="button"
              onClick={() => onNavigate('admin')}
              className={`whitespace-nowrap shrink-0 py-1 ${
                activeSection === 'admin' ? 'text-[#0F5A45] font-bold' : 'text-slate-600'
              }`}
            >
              إدارة الأكاديمية
            </button>
          )}
        </div>
      )}
    </header>
  );
}
