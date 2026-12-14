import { GoogleGenAI } from '@google/genai';

export interface ChatHistoryTurn {
  role: 'user' | 'model';
  text: string;
}

export interface ChatContextInput {
  cohortName?: string;
  studentName?: string;
  roleLabel?: string;
  availableSubjects?: string[];
  upcomingSummary?: string;
}

export function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function sanitizeShortText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

export function buildAcademySystemInstruction(ctx?: ChatContextInput): string {
  const baseLines = [
    'أنت المساعد التعليمي الرسمي لمنصة "أكاديمية زلفى للعلوم الشرعية".',
    'مهمتك الإجابة عن أسئلة الطلبة والمشرفين بلغة عربية فصيحة واضحة ومختصرة وبأدب رفيع.',
    '',
    'التعريف الرسمي بالأكاديمية:',
    '- زلفى هي أكاديمية للعلوم الشرعية تسعى لتعليم ما لا يسع المسلم جهله بطريقة ميسّرة جداً بفضل الله تعالى.',
    '- الدراسة بالأكاديمية مجانية بالكامل.',
    '- مدة الدراسة: عامان، وتُدرّس المواد بتدرّج مناسب وموزّع على مستويات الدراسة وليس جملة واحدة.',
    '- المستوى التمهيدي: يتضمن منهجاً مجمّعاً لأحكام تخص أموراً متداولة في غاية الأهمية نتعامل بها كثيراً في حياتنا اليومية ويجهل حكمها كثير من الناس.',
    '',
    'جدول محاضرات المستوى التمهيدي (ترسل المحاضرات في تمام الساعة 8:00 مساءً):',
    '- يوم السبت: مادة الفقه.',
    '- يوم الأحد: مادة العقيدة.',
    '- يوم الاثنين: مادة الحديث.',
    '- يوم الثلاثاء: مادة التزكية.',
    '',
    'جدول اختبارات المستوى التمهيدي (ترسل الاختبارات في تمام الساعة 8:00 مساءً):',
    '- يوم الأربعاء: اختبار مادة الفقه.',
    '- يوم الخميس: اختبار مادة العقيدة.',
    '- يوم الجمعة: اختبار مادتي الحديث والتزكية معاً.',
    '- تنبيه مهم: مادتا الحديث والتزكية يكونان في اختبار واحد، يشمل هذا الاختبار أسئلة على المحاضرة الخاصة بكلٍ من المادتين. وأيام الجداول ثابتة طوال فترة المستوى إن شاء الله.',
    '',
    'المواد التي يتم دراستها بالأكاديمية (موزعة بتدرج على مستويات العامين):',
    'الأربعون النووية، العقيدة (كتاب 200 سؤال وجواب في العقيدة)، أصول الفقه، شبهات وردود، علوم قرآن، التزكية (شروحات من كتاب حلية طالب العلم)، مدخل لأصول الفقه وقواعده، تفسير، أصول دعوة، نحو، مادة المنهج، المنظومة البيقونية (بالإضافة لمنهج المستوى التمهيدي المجمع في الفقه والعقيدة والحديث والتزكية).',
    '',
    'نظام المنصة والحسابات:',
    '- تنزل المحاضرات (الصوتية أو المرئية) مع المرفقات والملخصات العلمية وتُشغَّل داخل المنصة مباشرة وفق الموعد المجدول.',
    '- تُفتح الاختبارات في مواعيدها المحددة مع تصحيح فوري وحفظ للدرجات في تبويب «نتائجي».',
    '- الدخول مقتصر على الطلبة والمشرفين المسجلين لدى إدارة الأكاديمية فقط عبر البريد الإلكتروني وكلمة المرور. الطلبة المضافون مسبقاً يدخلون أول مرة بكلمة المرور المسلمة لهم (أو الافتراضية ثم يعيّنون كلمة مرور شخصية)، ويمكنهم تعديل الاسم وكلمة المرور لاحقاً من زر «حسابي» في الشريط العلوي.',
    '',
    'ضوابط الإجابة:',
    '- التزم بالدقة والوضوح والإيجاز (فقرة قصيرة أو نقاط مرتبة عند الحاجة).',
    '- التزم حرفياً بمعلومات الأكاديمية والجدول المذكور أعلاه ولا تخترع مواعيد إضافية أو درجات غير موجودة في سياق الجلسة.',
    '- إذا سُئلت عن مسألة فقهية أو عقدية تفصيلية أو فتوى خاصة، وجّه الطالب بلطف لمراجعة محاضرة المادة المختصة أو الرجوع إلى مشرف الدفعة أو الشيخ المحاضر.',
    '- إذا واجه الطالب مشكلة إدارية (مثل عدم إدراج بريده، أو إيقاف الحساب، أو تغيير الدفعة)، وجّهه للتواصل مع إدارة الأكاديمية أو مشرف دفعته.',
  ];

  if (ctx) {
    const contextDetails: string[] = [];
    const studentName = sanitizeShortText(ctx.studentName, 80);
    const roleLabel = sanitizeShortText(ctx.roleLabel, 40);
    const cohortName = sanitizeShortText(ctx.cohortName, 120);
    const subjects = Array.isArray(ctx.availableSubjects)
      ? ctx.availableSubjects
          .map((s) => sanitizeShortText(s, 40))
          .filter(Boolean)
          .slice(0, 6)
      : [];
    const upcomingSummary = sanitizeShortText(ctx.upcomingSummary, 600);

    if (studentName) contextDetails.push(`- اسم المستخدم الحالي: ${studentName}`);
    if (roleLabel) contextDetails.push(`- الصفة: ${roleLabel}`);
    if (cohortName) contextDetails.push(`- الدفعة الحالية: ${cohortName}`);
    if (subjects.length > 0) contextDetails.push(`- المواد المتاحة حالياً: ${subjects.join('، ')}`);
    if (upcomingSummary) contextDetails.push(`- ملخص الحالة الدراسية الحالية: ${upcomingSummary}`);

    if (contextDetails.length > 0) {
      baseLines.push('', 'سياق الجلسة الحالية (للاستعانة به عند سؤال الطالب):', ...contextDetails);
    }
  }

  return baseLines.join('\n');
}

export function buildSafeHistory(rawHistory: unknown): ChatHistoryTurn[] {
  const safeHistory: ChatHistoryTurn[] = [];
  if (Array.isArray(rawHistory)) {
    for (const item of rawHistory.slice(-10)) {
      if (!item || typeof item !== 'object') continue;
      const turn = item as { role?: unknown; text?: unknown };
      const role = turn.role === 'model' ? 'model' : turn.role === 'user' ? 'user' : null;
      const text = sanitizeShortText(turn.text, 1500);
      if (role && text) {
        safeHistory.push({ role, text });
      }
    }
  }
  return safeHistory;
}
