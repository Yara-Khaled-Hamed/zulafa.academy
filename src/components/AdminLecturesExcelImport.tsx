import { useState, type ChangeEvent } from 'react';
import { ChevronDown, Download, FileSpreadsheet, Upload } from 'lucide-react';
import {
  bulkImportLectures,
  getCohortLevels,
  resolveLectureLevel,
} from '../lib/academyService';
import { formatArabicDateShort, normalizeExternalUrl } from '../lib/scheduleUtils';
import {
  SUBJECT_OPTIONS,
  type Cohort,
  type Lecture,
  type LectureMaterial,
  type SubjectName,
} from '../types/academy';

interface ParsedLectureRow {
  title: string;
  subject: SubjectName;
  levelName: string;
  lecturerName: string;
  orderIndex: number;
  releaseAt: string;
  durationMinutes: number;
  videoUrl: string;
  audioUrl: string;
  summary: string;
  materials: LectureMaterial[];
}

interface AdminLecturesExcelImportProps {
  cohorts: Cohort[];
  existingLectures: Lecture[];
  onImported: (message: string, importedLectures: Lecture[]) => void | Promise<void>;
  onError: (message: string) => void;
}

function normalizeDigits(value: string): string {
  return value
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

function normalizeArabicText(value: string): string {
  return value
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function matchSubjectName(raw: string): SubjectName | null {
  const norm = normalizeArabicText(raw);
  if (!norm) return null;

  for (const subj of SUBJECT_OPTIONS) {
    const subjNorm = normalizeArabicText(subj);
    if (norm === subjNorm || norm === subjNorm.replace(/^ال/, '')) {
      return subj;
    }
  }

  // Handle common phrasing variations
  if (norm.includes('اربعون') || norm.includes('نوويه')) return 'الأربعون النووية';
  if (norm.includes('بيقونيه')) return 'المنظومة البيقونية';
  if (norm.includes('مدخل') && norm.includes('اصول')) return 'مدخل لأصول الفقه وقواعده';
  if (norm.includes('اصول') && norm.includes('فقه')) return 'أصول الفقه';
  if (norm.includes('اصول') && norm.includes('دعوه')) return 'أصول الدعوة';
  if (norm.includes('شبهات')) return 'شبهات وردود';
  if (norm.includes('علوم') && norm.includes('قران')) return 'علوم القرآن';
  if (norm.includes('منهج')) return 'مادة المنهج';
  if (norm.includes('عقيده') || norm.includes('توحيد')) return 'العقيدة';
  if (norm.includes('فقه')) return 'الفقه';
  if (norm.includes('حديث')) return 'الحديث';
  if (norm.includes('تزكيه') || norm.includes('حليه')) return 'التزكية';
  if (norm.includes('تفسير')) return 'التفسير';
  if (norm.includes('نحو')) return 'النحو';

  return null;
}

function parseExcelReleaseDate(
  rawCell: unknown,
  ssfParseDateCode: (serial: number) => {
    y: number;
    m: number;
    d: number;
    H: number;
    M: number;
    S: number;
  } | null
): string | null {
  if (rawCell instanceof Date && !Number.isNaN(rawCell.getTime())) {
    return rawCell.toISOString();
  }

  if (typeof rawCell === 'number' && Number.isFinite(rawCell) && rawCell > 1000) {
    const parsed = ssfParseDateCode(rawCell);
    if (parsed && parsed.y >= 2000) {
      const hasTime = rawCell % 1 !== 0;
      const dt = new Date(
        parsed.y,
        parsed.m - 1,
        parsed.d,
        hasTime ? parsed.H : 20,
        hasTime ? parsed.M : 0,
        hasTime ? parsed.S : 0
      );
      if (!Number.isNaN(dt.getTime())) return dt.toISOString();
    }
  }

  const rawText = String(rawCell ?? '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .trim();

  if (!rawText) return null;

  // Extract optional time (e.g. "20:00", "8:30 م", "08:00 PM")
  let hour = 20;
  let minute = 0;
  const timeMatch = rawText.match(/(\d{1,2}):(\d{2})(?:\s*(am|pm|ص|م))?/i);
  if (timeMatch) {
    hour = Number(timeMatch[1]);
    minute = Number(timeMatch[2]);
    const meridiem = (timeMatch[3] || '').toLowerCase();
    if ((meridiem === 'pm' || meridiem === 'م') && hour < 12) hour += 12;
    if ((meridiem === 'am' || meridiem === 'ص') && hour === 12) hour = 0;
  }

  // Try YYYY-MM-DD or YYYY/MM/DD
  const ymdMatch = rawText.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (ymdMatch) {
    const dt = new Date(
      Number(ymdMatch[1]),
      Number(ymdMatch[2]) - 1,
      Number(ymdMatch[3]),
      hour,
      minute,
      0
    );
    if (!Number.isNaN(dt.getTime())) return dt.toISOString();
  }

  // Try DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = rawText.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);
    const dt = new Date(year, month - 1, day, hour, minute, 0);
    if (!Number.isNaN(dt.getTime())) return dt.toISOString();
  }

  const fallback = new Date(rawText);
  if (!Number.isNaN(fallback.getTime())) {
    return fallback.toISOString();
  }

  return null;
}

function parsePdfMaterials(rawCell: string): LectureMaterial[] {
  const parts = rawCell
    .split(/[\n,،]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const materials: LectureMaterial[] = [];

  parts.forEach((part, idx) => {
    const normalized = normalizeExternalUrl(part);
    if (!normalized) return;
    materials.push({
      title: parts.length === 1 ? 'مذكرة المحاضرة (PDF)' : `مرفق علمي ${idx + 1}`,
      type: 'pdf',
      url: normalized,
    });
  });

  return materials.slice(0, 10);
}

export function AdminLecturesExcelImport({
  cohorts,
  existingLectures,
  onImported,
  onError,
}: AdminLecturesExcelImportProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [targetCohortId, setTargetCohortId] = useState(cohorts[0]?.id || '');
  const [targetLevelName, setTargetLevelName] = useState(cohorts[0]?.termLabel || '');
  const [publishImmediately, setPublishImmediately] = useState(true);
  const [notifyStudents, setNotifyStudents] = useState(true);
  const [fileName, setFileName] = useState('');
  const [parsedRows, setParsedRows] = useState<ParsedLectureRow[]>([]);
  const [skippedCount, setSkippedCount] = useState(0);
  const [importing, setImporting] = useState(false);

  const effectiveCohortId =
    cohorts.some((c) => c.id === targetCohortId) ? targetCohortId : cohorts[0]?.id || '';
  const selectedCohort = cohorts.find((c) => c.id === effectiveCohortId) || null;
  const cohortLevels = getCohortLevels(selectedCohort);
  const effectiveLevelName = cohortLevels.includes(targetLevelName)
    ? targetLevelName
    : selectedCohort?.termLabel || cohortLevels[0] || '';

  const handleDownloadTemplate = async () => {
    const XLSX = await import('xlsx');
    const templateRows = [
      {
        المادة: 'الفقه',
        'ترتيب المحاضرة بالمادة': 1,
        'عنوان المحاضرة': 'أحكام الطهارة — المحاضرة ١',
        المحاضر: 'الشيخ عماد أحمد',
        'موعد النزول': '2026-12-19 20:00',
        'رابط التسجيل الصوتي': 'https://t.me/channel/101',
        'رابط PDF': 'https://drive.google.com/file/d/EXAMPLE_ID/view',
        'رابط الفيديو': '',
        'المدة بالدقائق': 45,
      },
      {
        المادة: 'الفقه',
        'ترتيب المحاضرة بالمادة': 2,
        'عنوان المحاضرة': 'أحكام الوضوء — المحاضرة ٢',
        المحاضر: 'الشيخ عماد أحمد',
        'موعد النزول': '2026-12-26 20:00',
        'رابط التسجيل الصوتي': 'https://t.me/channel/104',
        'رابط PDF': 'https://drive.google.com/file/d/EXAMPLE_ID_2/view',
        'رابط الفيديو': '',
        'المدة بالدقائق': 45,
      },
      {
        المادة: 'العقيدة',
        'ترتيب المحاضرة بالمادة': 1,
        'عنوان المحاضرة': 'أصول الإيمان — المحاضرة ١',
        المحاضر: 'الشيخ صالح التميمي',
        'موعد النزول': '2026-12-20 20:00',
        'رابط التسجيل الصوتي': 'https://t.me/channel/102',
        'رابط PDF': 'https://t.me/channel/103',
        'رابط الفيديو': '',
        'المدة بالدقائق': 50,
      },
    ];

    const worksheet = XLSX.utils.json_to_sheet(templateRows);
    worksheet['!views'] = [{ rightToLeft: true }];
    worksheet['!cols'] = [
      { wch: 16 },
      { wch: 22 },
      { wch: 28 },
      { wch: 20 },
      { wch: 20 },
      { wch: 30 },
      { wch: 34 },
      { wch: 24 },
      { wch: 14 },
    ];
    const workbook = XLSX.utils.book_new();
    workbook.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(workbook, worksheet, 'المحاضرات');
    XLSX.writeFile(workbook, 'نموذج_رفع_المحاضرات_زلفى.xlsx');
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);

    try {
      const XLSX = await import('xlsx');
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });
      const firstSheetName = workbook.SheetNames[0];
      if (!firstSheetName) {
        onError('ملف الإكسل فارغ.');
        return;
      }

      const sheet = workbook.Sheets[firstSheetName];
      const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });
      if (rows.length < 2) {
        onError('تأكد من وجود صف العناوين وصف واحد على الأقل للبيانات داخل الملف.');
        return;
      }

      const headers = (rows[0] || []).map((c) => normalizeArabicText(String(c || '')));
      const findCol = (keywords: string[]) =>
        headers.findIndex((h) => keywords.some((kw) => h.includes(normalizeArabicText(kw))));

      const subjectIdx = findCol(['ماده', 'المادة', 'subject']);
      const levelIdx = findCol(['مستوي', 'المستوى', 'level']);
      const orderIdx = findCol([
        'ترتيب المحاضرة بالمادة',
        'ترتيب بالمادة',
        'ترتيب المحاضرة',
        'ترتيب',
        'رقم المحاضرة',
        'order',
      ]);
      const titleIdx = findCol(['عنوان', 'محاضره', 'المحاضرة', 'title']);
      const lecturerIdx = findCol(['محاضر', 'شيخ', 'استاذ', 'lecturer']);
      const releaseIdx = findCol(['موعد', 'نزول', 'تاريخ', 'وقت', 'date', 'release']);
      const audioIdx = findCol(['صوت', 'صوتي', 'تسجيل', 'audio', 'mp3']);
      const pdfIdx = findCol(['pdf', 'ملف', 'مذكره', 'مرفق', 'ملخص pdf', 'تيرابوكس', 'terabox']);
      const videoIdx = findCol(['فيديو', 'مرئي', 'يوتيوب', 'video', 'تيرابوكس', 'terabox']);
      const durationIdx = findCol(['مده', 'دقائق', 'duration']);

      if (titleIdx === -1 || subjectIdx === -1) {
        onError(
          'لم يتم التعرف على عمود "المادة" أو "عنوان المحاضرة". يمكنك تحميل النموذج الجاهز بالأسفل لمعرفة أسماء الأعمدة.'
        );
        return;
      }

      // Seed per-(level, subject) order counters for the selected cohort
      const subjectMaxOrder = new Map<string, number>();
      for (const existingLec of existingLectures) {
        if (existingLec.cohortId !== effectiveCohortId) continue;
        const lecLevel = resolveLectureLevel(existingLec, selectedCohort);
        const key = `${lecLevel}::${existingLec.subject}`;
        const prevMax = subjectMaxOrder.get(key) || 0;
        if (existingLec.orderIndex > prevMax) {
          subjectMaxOrder.set(key, existingLec.orderIndex);
        }
      }

      const valid: ParsedLectureRow[] = [];
      let skipped = 0;

      for (let r = 1; r < rows.length; r++) {
        const row = rows[r] || [];
        const hasAnyContent = row.some((c) => String(c ?? '').trim() !== '');
        if (!hasAnyContent) continue;

        const rawSubject = String(row[subjectIdx] ?? '').trim();
        const rawTitle = String(row[titleIdx] ?? '').trim();
        const subject = matchSubjectName(rawSubject);

        if (!subject || rawTitle.length < 2) {
          skipped += 1;
          continue;
        }

        const rawRowLevel = levelIdx !== -1 ? String(row[levelIdx] ?? '').trim() : '';
        const matchedRowLevel =
          rawRowLevel && cohortLevels.find((l) => l === rawRowLevel)
            ? rawRowLevel
            : effectiveLevelName;

        const parsedRelease =
          releaseIdx !== -1
            ? parseExcelReleaseDate(row[releaseIdx], XLSX.SSF.parse_date_code)
            : null;
        const releaseAt = parsedRelease || new Date().toISOString();

        const rawLecturer =
          lecturerIdx !== -1 ? String(row[lecturerIdx] ?? '').trim() : '';
        const lecturerName = rawLecturer.length >= 2 ? rawLecturer : 'أكاديمية زلفى';

        const rawAudio = audioIdx !== -1 ? String(row[audioIdx] ?? '').trim() : '';
        const rawVideo = videoIdx !== -1 ? String(row[videoIdx] ?? '').trim() : '';
        const rawPdf = pdfIdx !== -1 ? String(row[pdfIdx] ?? '').trim() : '';
        const rawDurationText = durationIdx !== -1 ? normalizeDigits(String(row[durationIdx] ?? '').trim()) : '45';
        const rawDuration = Number(rawDurationText);
        const rawOrderText = orderIdx !== -1 ? normalizeDigits(String(row[orderIdx] ?? '').trim()) : '';
        const rawOrder = rawOrderText ? Number(rawOrderText) : NaN;

        const orderKey = `${matchedRowLevel}::${subject}`;
        const currentSubjectMax = subjectMaxOrder.get(orderKey) || 0;
        const resolvedOrder =
          Number.isFinite(rawOrder) && rawOrder > 0
            ? Math.min(500, Math.round(rawOrder))
            : Math.min(500, currentSubjectMax + 1);
        subjectMaxOrder.set(orderKey, Math.max(currentSubjectMax, resolvedOrder));

        valid.push({
          title: rawTitle,
          subject,
          levelName: matchedRowLevel,
          lecturerName,
          orderIndex: resolvedOrder,
          releaseAt,
          durationMinutes:
            Number.isFinite(rawDuration) && rawDuration >= 1 && rawDuration <= 600
              ? Math.round(rawDuration)
              : 45,
          videoUrl: rawVideo ? normalizeExternalUrl(rawVideo) : '',
          audioUrl: rawAudio ? normalizeExternalUrl(rawAudio) : '',
          summary: '',
          materials: rawPdf ? parsePdfMaterials(rawPdf) : [],
        });
      }

      setParsedRows(valid);
      setSkippedCount(skipped);
      if (valid.length === 0) {
        onError('لم يتم العثور على صفوف صالحة تحتوي على اسم المادة وعنوان المحاضرة.');
      }
    } catch {
      onError('تعذر قراءة ملف الإكسل. تأكد من رفع ملف بصيغة .xlsx أو .xls أو .csv.');
    } finally {
      e.target.value = '';
    }
  };

  const handleConfirmImport = async () => {
    if (!effectiveCohortId) {
      onError('أنشئ دفعة أولاً قبل استيراد المحاضرات.');
      return;
    }
    if (parsedRows.length === 0) return;

    setImporting(true);
    try {
      const res = await bulkImportLectures({
        cohortId: effectiveCohortId,
        rows: parsedRows.map((row) => ({
          ...row,
          levelName: row.levelName || effectiveLevelName,
          lecturerName: row.lecturerName || 'أكاديمية زلفى',
          isPublished: publishImmediately,
          notifyStudents: publishImmediately ? notifyStudents : false,
        })),
      });
      const cohortName = selectedCohort?.name || '';
      setParsedRows([]);
      setSkippedCount(0);
      setFileName('');
      await onImported(
        `تمت إضافة ${res.importedCount} محاضرة دفعة واحدة إلى "${cohortName}"${
          effectiveLevelName ? ` (${effectiveLevelName})` : ''
        } بنجاح.`,
        res.importedLectures
      );
    } catch {
      onError('تعذر استيراد المحاضرات. تأكد من صحة البيانات والاتصال بالإنترنت.');
    } finally {
      setImporting(false);
    }
  };

  return (
    <section className="bg-white border border-[#E8DFC8] rounded-xl overflow-hidden">
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((prev) => !prev)}
        className="w-full p-5 sm:p-6 flex items-center justify-between gap-3 text-right hover:bg-[#FBF9F4] transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-[#C89020]/15 text-[#9E6B0D] flex items-center justify-center shrink-0">
            <FileSpreadsheet className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-bold text-[#082E23]">
              رفع محاضرات كاملة من شيت إكسل
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {isOpen
                ? 'اضغط لإغلاق قسم استيراد المحاضرات من ملف الإكسل'
                : 'اضغط هنا لاستيراد جدول محاضرات كامل دفعة واحدة من ملف Excel أو تحميل النموذج الجاهز'}
            </p>
          </div>
        </div>
        <ChevronDown
          className={`w-5 h-5 text-[#0F5A45] shrink-0 transition-transform ${
            isOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      {isOpen && (
        <div className="px-6 pb-6 pt-4 border-t border-[#EFE8D5] space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs text-slate-600">
              أضف كل محاضرات المواد (المادة، ترتيب المحاضرة بالمادة، عنوان المحاضرة، موعد النزول، رابط التسجيل الصوتي، رابط PDF) دفعة واحدة من ملف Excel.
            </p>
            <button
              type="button"
              onClick={() => void handleDownloadTemplate()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 border border-[#DDD2B5] bg-[#FFFDF8] text-[#082E23] text-xs font-medium rounded-lg hover:bg-[#F5EFE0] shrink-0 cursor-pointer"
            >
              <Download className="w-4 h-4 text-[#0F5A45]" />
              <span>تحميل نموذج شيت إكسل جاهز</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
        <div className="md:col-span-3 space-y-1">
          <label className="block text-xs font-medium text-slate-700">الدفعة المستهدفة</label>
          <select
            value={effectiveCohortId}
            onChange={(e) => {
              const nextId = e.target.value;
              setTargetCohortId(nextId);
              const nextCohort = cohorts.find((c) => c.id === nextId);
              setTargetLevelName(nextCohort?.termLabel || '');
              setParsedRows([]);
            }}
            className="w-full px-3 py-2 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
          >
            {cohorts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        <div className="md:col-span-3 space-y-1">
          <label className="block text-xs font-medium text-slate-700">المستوى داخل الدفعة</label>
          <select
            value={effectiveLevelName}
            onChange={(e) => {
              const nextLvl = e.target.value;
              setTargetLevelName(nextLvl);
              setParsedRows((prev) => prev.map((r) => ({ ...r, levelName: nextLvl })));
            }}
            className="w-full px-3 py-2 border border-[#DDD2B5] rounded-lg bg-white text-xs text-[#082E23]"
          >
            {cohortLevels.length === 0 ? (
              <option value="">المستوى الافتراضي</option>
            ) : (
              cohortLevels.map((lvl) => (
                <option key={lvl} value={lvl}>
                  {lvl}
                  {lvl === selectedCohort?.termLabel ? ' (الحالي)' : ''}
                </option>
              ))
            )}
          </select>
        </div>

        <div className="md:col-span-6 space-y-1">
          <label className="block text-xs font-medium text-slate-700">
            ملف المحاضرات (.xlsx / .xls / .csv)
          </label>
          <label className="flex items-center justify-between gap-3 px-4 py-2 border border-dashed border-[#DDD2B5] rounded-lg bg-[#FBF9F4] hover:bg-[#F5EFE0] cursor-pointer text-xs text-slate-700">
            <span className="inline-flex items-center gap-2 truncate">
              <Upload className="w-4 h-4 text-[#C89020] shrink-0" />
              <span className="truncate">
                {fileName || 'اضغط لاختيار ملف الإكسل الخاص بالمحاضرات'}
              </span>
            </span>
            <span className="text-[#0F5A45] font-medium shrink-0">استعراض</span>
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={handleFileChange}
              className="sr-only"
            />
          </label>
        </div>
      </div>

      {parsedRows.length > 0 && (
        <div className="bg-[#FBF9F4] border border-[#E8DFC8] rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <p className="text-xs font-medium text-[#082E23]">
                تمت قراءة{' '}
                <span className="font-bold text-[#0F5A45] tabular-nums">{parsedRows.length}</span>{' '}
                محاضرة صالحة للإضافة
                {skippedCount > 0 && (
                  <span className="text-[#9E6B0D] mr-2">
                    (تم تجاوز {skippedCount} صف لعدم تطابق اسم المادة أو العنوان)
                  </span>
                )}
              </p>
              <div className="space-y-1.5">
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={publishImmediately}
                    onChange={(e) => setPublishImmediately(e.target.checked)}
                    className="accent-[#0F5A45]"
                  />
                  <span>نشر المحاضرات مباشرة (تظهر للطلبة فقط عند حلول موعد نزول كل محاضرة)</span>
                </label>
                <label
                  className={`flex items-center gap-2 text-xs ${
                    publishImmediately ? 'text-slate-700 cursor-pointer' : 'text-slate-400 cursor-not-allowed'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={publishImmediately && notifyStudents}
                    disabled={!publishImmediately}
                    onChange={(e) => setNotifyStudents(e.target.checked)}
                    className="accent-[#0F5A45]"
                  />
                  <span>إرسال إشعار للطلبة عند نزول المحاضرات المستوردة (أزل العلامة للنشر بدون إشعار)</span>
                </label>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setParsedRows([]);
                  setSkippedCount(0);
                  setFileName('');
                }}
                className="px-3 py-2 border border-[#DDD2B5] bg-white text-xs text-slate-700 rounded-lg hover:bg-[#F5EFE0] cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={importing || cohorts.length === 0}
                onClick={() => void handleConfirmImport()}
                className="px-4 py-2 bg-[#0F5A45] text-white text-xs font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 cursor-pointer"
              >
                {importing
                  ? 'جارٍ إضافة المحاضرات...'
                  : `اعتماد وإضافة ${parsedRows.length} محاضرة`}
              </button>
            </div>
          </div>

          <div className="bg-white border border-[#E8DFC8] rounded-lg overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="bg-[#FBF9F4] border-b border-[#E8DFC8] text-slate-600">
                <tr>
                  <th className="py-2 px-3 font-semibold">#</th>
                  <th className="py-2 px-3 font-semibold">المادة</th>
                  <th className="py-2 px-3 font-semibold">الترتيب بالمادة</th>
                  <th className="py-2 px-3 font-semibold">عنوان المحاضرة</th>
                  <th className="py-2 px-3 font-semibold">موعد النزول</th>
                  <th className="py-2 px-3 font-semibold">الصوت / الفيديو</th>
                  <th className="py-2 px-3 font-semibold">ملفات PDF</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFE8D5]">
                {parsedRows.slice(0, 10).map((row, idx) => (
                  <tr key={`${row.title}-${idx}`}>
                    <td className="py-2 px-3 text-slate-500 tabular-nums">{idx + 1}</td>
                    <td className="py-2 px-3 font-semibold text-[#0F5A45]">{row.subject}</td>
                    <td className="py-2 px-3 font-bold text-[#082E23] tabular-nums">
                      {row.orderIndex}
                    </td>
                    <td className="py-2 px-3 font-medium text-[#082E23]">{row.title}</td>
                    <td className="py-2 px-3 text-slate-600 tabular-nums">
                      {formatArabicDateShort(row.releaseAt)}
                    </td>
                    <td className="py-2 px-3 text-slate-600">
                      {row.audioUrl ? 'صوت ✓' : ''}
                      {row.audioUrl && row.videoUrl ? ' · ' : ''}
                      {row.videoUrl ? 'فيديو ✓' : ''}
                      {!row.audioUrl && !row.videoUrl ? '—' : ''}
                    </td>
                    <td className="py-2 px-3 text-slate-600 tabular-nums">
                      {row.materials.length > 0 ? `${row.materials.length} ملف` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {parsedRows.length > 10 && (
              <p className="px-3 py-2 text-[11px] text-slate-500 border-t border-[#EFE8D5]">
                ... و {parsedRows.length - 10} محاضرة أخرى سيتم إضافتها في نفس الدفعة.
              </p>
            )}
          </div>
        </div>
      )}
        </div>
      )}
    </section>
  );
}
