interface LoadingPortalScreenProps {
  variant?: 'portal' | 'lecture' | 'quiz' | 'admin';
  message?: string;
}

const DEFAULT_MESSAGES: Record<NonNullable<LoadingPortalScreenProps['variant']>, string> = {
  portal: 'جارٍ تجهيز بوابتك العلمية...',
  lecture: 'جارٍ فتح المحاضرة والمرفقات العلمية...',
  quiz: 'جارٍ تجهيز أسئلة الاختبار...',
  admin: 'جارٍ تحميل لوحة إدارة الأكاديمية...',
};

export function LoadingPortalScreen({
  variant = 'portal',
  message,
}: LoadingPortalScreenProps) {
  const statusText = message || DEFAULT_MESSAGES[variant];

  return (
    <div
      role="status"
      aria-live="polite"
      className="max-w-7xl mx-auto px-4 sm:px-8 py-8 sm:py-10 space-y-6"
    >
      {/* Branded Academy Header Card with animated emerald/gold progress bar */}
      <div className="bg-white border border-[#E8DFC8] rounded-xl px-5 py-5 sm:px-6 sm:py-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-xl border border-[#C89020]/50 bg-[#FBF9F4] p-0.5 shrink-0 overflow-hidden">
            <img
              src="/assets/zulfi-emblem.webp"
              alt="شعار أكاديمية زلفى للعلم الشرعي"
              width={48}
              height={48}
              className="w-full h-full rounded-lg object-cover"
            />
          </div>
          <div className="space-y-1">
            <p className="font-scholarly text-lg sm:text-xl font-bold text-[#0F5A45]">
              أكاديمية زلفى للعلم الشرعي
            </p>
            <p className="text-xs sm:text-sm text-slate-600">{statusText}</p>
          </div>
        </div>

        <div className="w-full sm:w-56 space-y-1.5">
          <div className="h-2 w-full rounded-full bg-[#EFE8D5] overflow-hidden relative">
            <div className="zulfi-progress-sweep absolute inset-y-0 right-0 w-2/5 rounded-full bg-gradient-to-l from-[#0F5A45] via-[#177A5E] to-[#C89020]" />
          </div>
        </div>
      </div>

      {/* Layout-matched Skeleton Cards */}
      {variant === 'lecture' ? (
        <div className="bg-white border border-[#E8DFC8] rounded-xl overflow-hidden grid grid-cols-1 lg:grid-cols-12">
          <div className="lg:col-span-8 p-6 sm:p-8 space-y-5 border-b lg:border-b-0 lg:border-l border-[#E8DFC8]">
            <div className="space-y-2.5">
              <div className="h-7 w-3/4 rounded-lg zulfi-skeleton" />
              <div className="h-3.5 w-44 rounded-md zulfi-skeleton" />
            </div>
            <div className="aspect-video w-full rounded-lg zulfi-skeleton" />
            <div className="h-24 w-full rounded-lg zulfi-skeleton" />
          </div>
          <div className="lg:col-span-4 p-6 sm:p-8 space-y-4 bg-[#FBF9F4]/80">
            <div className="h-5 w-36 rounded-md zulfi-skeleton" />
            <div className="h-16 w-full rounded-lg zulfi-skeleton" />
            <div className="h-16 w-full rounded-lg zulfi-skeleton" />
            <div className="h-24 w-full rounded-lg zulfi-skeleton" />
          </div>
        </div>
      ) : variant === 'quiz' ? (
        <div className="max-w-3xl mx-auto bg-white border border-[#E8DFC8] rounded-xl p-6 sm:p-8 space-y-6">
          <div className="flex items-center justify-between gap-4 border-b border-[#EFE8D5] pb-4">
            <div className="h-6 w-56 rounded-md zulfi-skeleton" />
            <div className="h-6 w-24 rounded-md zulfi-skeleton" />
          </div>
          <div className="h-5 w-4/5 rounded-md zulfi-skeleton" />
          <div className="space-y-3">
            <div className="h-12 w-full rounded-lg zulfi-skeleton" />
            <div className="h-12 w-full rounded-lg zulfi-skeleton" />
            <div className="h-12 w-full rounded-lg zulfi-skeleton" />
            <div className="h-12 w-full rounded-lg zulfi-skeleton" />
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {[0, 1, 2, 3].map((item) => (
              <div
                key={item}
                className="bg-white border border-[#E8DFC8] rounded-xl p-4 space-y-3"
              >
                <div className="h-5 w-28 rounded-md zulfi-skeleton" />
                <div className="h-3 w-full rounded zulfi-skeleton" />
                <div className="pt-2 border-t border-[#EFE8D5] flex justify-between">
                  <div className="h-3 w-24 rounded zulfi-skeleton" />
                  <div className="h-3 w-16 rounded zulfi-skeleton" />
                </div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {[0, 1].map((item) => (
              <div
                key={item}
                className="bg-white border border-[#E8DFC8] rounded-xl p-6 space-y-4"
              >
                <div className="flex justify-between">
                  <div className="h-3.5 w-36 rounded zulfi-skeleton" />
                  <div className="h-3.5 w-20 rounded zulfi-skeleton" />
                </div>
                <div className="h-6 w-4/5 rounded-md zulfi-skeleton" />
                <div className="h-3.5 w-32 rounded zulfi-skeleton" />
                <div className="pt-4 border-t border-[#EFE8D5] flex items-center justify-between">
                  <div className="h-3.5 w-28 rounded zulfi-skeleton" />
                  <div className="h-8 w-40 rounded-lg zulfi-skeleton" />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
