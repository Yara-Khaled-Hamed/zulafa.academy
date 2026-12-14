export interface WeeklyScheduleItem {
  day: string;
  subject: string;
  note?: string;
}

export interface CurriculumSubjectItem {
  title: string;
  detail?: string;
}

export const ACADEMY_INFO = {
  name: 'أكاديمية زلفى للعلوم الشرعية',
  mission:
    'أكاديمية للعلوم الشرعية تسعى لتعليم ما لا يسع المسلم جهله بطريقة ميسّرة جداً بفضل الله تعالى.',
  tuition: 'الدراسة بالأكاديمية مجانية بالكامل',
  duration: 'عامان',
  progressionNote: 'تُدرّس المواد بتدرّج مناسب وموزّع على مستويات الدراسة وليس جملة واحدة.',
  introLevelNote:
    'منهج مجمّع للمستوى التمهيدي بالأكاديمية لأحكام تخص أموراً متداولة في غاية الأهمية نتعامل بها كثيراً في حياتنا اليومية ويجهل حكمها كثير من الناس.',
  broadcastTime: 'تمام الساعة الثامنة مساءً (٨:٠٠ م)',
  stabilityNote: 'أيام الجداول ثابتة طوال فترة المستوى إن شاء الله.',
  combinedExamTitle: 'تنبيه هام حول اختبار الجمعة',
  combinedExamNote:
    'مادتا الحديث والتزكية يكونان في اختبارٍ واحد، يشمل هذا الاختبار أسئلة على المحاضرة الخاصة بكلٍ من المادتين.',
} as const;

export const INTRO_LECTURES_SCHEDULE: WeeklyScheduleItem[] = [
  { day: 'يوم السبت', subject: 'مادة الفقه' },
  { day: 'يوم الأحد', subject: 'مادة العقيدة' },
  { day: 'يوم الاثنين', subject: 'مادة الحديث' },
  { day: 'يوم الثلاثاء', subject: 'مادة التزكية' },
];

export const INTRO_QUIZZES_SCHEDULE: WeeklyScheduleItem[] = [
  { day: 'يوم الأربعاء', subject: 'اختبار مادة الفقه' },
  { day: 'يوم الخميس', subject: 'اختبار مادة العقيدة' },
  {
    day: 'يوم الجمعة',
    subject: 'اختبار مادتي الحديث والتزكية',
    note: 'اختبار واحد يجمع المادتين',
  },
];

export const ACADEMY_CURRICULUM_SUBJECTS: CurriculumSubjectItem[] = [
  { title: 'الأربعون النووية' },
  { title: 'العقيدة', detail: 'كتاب ٢٠٠ سؤال وجواب في العقيدة' },
  { title: 'أصول الفقه' },
  { title: 'شبهات وردود' },
  { title: 'علوم القرآن' },
  { title: 'التزكية', detail: 'شروحات من كتاب حلية طالب العلم' },
  { title: 'مدخل لأصول الفقه وقواعده' },
  { title: 'التفسير' },
  { title: 'أصول الدعوة' },
  { title: 'النحو' },
  { title: 'مادة المنهج' },
  { title: 'المنظومة البيقونية' },
];
