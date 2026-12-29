import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  ExternalLink,
  Lock,
  XCircle,
} from 'lucide-react';
import {
  formatArabicDateTime,
  formatRemainingTime,
  getQuizWindowState,
  isExternalQuiz,
  isSafeHttpUrl,
} from '../lib/scheduleUtils';
import {
  getFriendlyFirestoreErrorMessage,
  isPermissionDeniedError,
  isQuotaExceededError,
  submitQuizAttempt,
} from '../lib/academyService';
import {
  clearQuizDraft,
  loadQuizDraft,
  saveQuizDraft,
  subscribeQuizDraftChanges,
} from '../lib/offlineMedia';
import type { Quiz, QuizSubmission, StudentProfile } from '../types/academy';

interface QuizRunnerProps {
  quiz: Quiz;
  student: StudentProfile;
  existingSubmission?: QuizSubmission;
  isExternalCompleted?: boolean;
  onToggleExternalCompleted?: (quizId: string, completed: boolean) => void;
  nowMs: number;
  onBack: () => void;
  onSubmitted: (submission: QuizSubmission) => void;
}

export function QuizRunner({
  quiz,
  student,
  existingSubmission,
  isExternalCompleted,
  onToggleExternalCompleted,
  nowMs,
  onBack,
  onSubmitted,
}: QuizRunnerProps) {
  const initialDraft = existingSubmission ? null : loadQuizDraft(quiz.id, student.uid);
  const startedAtRef = useRef<number>(initialDraft?.startedAtMs || Date.now());
  const submittingRef = useRef(false);

  const [answers, setAnswers] = useState<number[]>(() => {
    if (existingSubmission?.answers) return existingSubmission.answers;
    if (initialDraft && initialDraft.answers.length === quiz.questions.length) {
      return initialDraft.answers;
    }
    return quiz.questions.map(() => -1);
  });
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [secondsLeft, setSecondsLeft] = useState(() => {
    const totalSec = quiz.durationMinutes * 60;
    if (!initialDraft || existingSubmission) return totalSec;
    const elapsedSec = Math.max(0, Math.floor((Date.now() - initialDraft.startedAtMs) / 1000));
    return Math.max(0, totalSec - elapsedSec);
  });

  useEffect(() => {
    if (existingSubmission) {
      setAnswers(existingSubmission.answers);
      return;
    }
    const draft = loadQuizDraft(quiz.id, student.uid);
    const totalSec = quiz.durationMinutes * 60;
    if (draft && draft.answers.length === quiz.questions.length) {
      startedAtRef.current = draft.startedAtMs;
      setAnswers(draft.answers);
      const elapsedSec = Math.max(0, Math.floor((Date.now() - draft.startedAtMs) / 1000));
      setSecondsLeft(Math.max(0, totalSec - elapsedSec));
    } else {
      startedAtRef.current = Date.now();
      setAnswers(quiz.questions.map(() => -1));
      setSecondsLeft(totalSec);
    }
    setErrorMsg('');
  }, [existingSubmission, quiz.durationMinutes, quiz.id, quiz.questions, student.uid]);

  useEffect(() => {
    if (existingSubmission) return;
    return subscribeQuizDraftChanges((detail) => {
      if (!detail || !detail.fromRemote) return;
      if (detail.uid !== student.uid || detail.quizId !== quiz.id) return;
      const totalSec = quiz.durationMinutes * 60;
      if (detail.active === false) {
        startedAtRef.current = Date.now();
        setAnswers(quiz.questions.map(() => -1));
        setSecondsLeft(totalSec);
        return;
      }
      if (Array.isArray(detail.answers) && detail.answers.length === quiz.questions.length) {
        setAnswers(detail.answers);
      }
      if (typeof detail.startedAtMs === 'number' && detail.startedAtMs > 0) {
        startedAtRef.current = detail.startedAtMs;
        const elapsedSec = Math.max(0, Math.floor((Date.now() - detail.startedAtMs) / 1000));
        setSecondsLeft(Math.max(0, totalSec - elapsedSec));
      }
    });
  }, [existingSubmission, quiz.durationMinutes, quiz.id, quiz.questions, student.uid]);

  const externalMode = isExternalQuiz(quiz);
  const windowState = getQuizWindowState(quiz, nowMs);
  const closeMs = quiz.closeTimestamp ? quiz.closeTimestamp.toMillis() : Date.parse(quiz.closeAt);

  useEffect(() => {
    if (existingSubmission || windowState !== 'open' || externalMode) return;
    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [existingSubmission, windowState, externalMode]);

  const formatTimer = (sec: number) => {
    const mins = Math.floor(sec / 60);
    const rem = sec % 60;
    return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  };

  const handleSelectOption = (qIndex: number, optIndex: number) => {
    if (existingSubmission || submittingRef.current) return;
    setAnswers((prev) => {
      const next = [...prev];
      next[qIndex] = optIndex;
      saveQuizDraft(quiz.id, student.uid, next, startedAtRef.current);
      return next;
    });
  };

  const handleSubmit = async () => {
    if (existingSubmission || submittingRef.current) return;
    setErrorMsg('');
    const unanswered = answers.findIndex((a) => a < 0);
    if (unanswered !== -1) {
      setErrorMsg(`يرجى الإجابة عن السؤال رقم ${unanswered + 1} قبل تسليم الاختبار.`);
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const result = await submitQuizAttempt({
        quiz,
        student,
        answers,
      });
      clearQuizDraft(quiz.id, student.uid);
      onSubmitted(result);
    } catch (err: unknown) {
      if (isPermissionDeniedError(err)) {
        setErrorMsg(
          'تعذر تسليم الاختبار: انتهى الوقت المحدد للاختبار أو تم التسليم مسبقاً.'
        );
      } else if (isQuotaExceededError(err)) {
        setErrorMsg(
          'المنصة تشهد ضغطاً كبيراً حالياً — إجاباتك محفوظة بأمان على جهازك، يرجى إعادة الضغط على التسليم بعد لحظات.'
        );
      } else {
        setErrorMsg(
          getFriendlyFirestoreErrorMessage(
            err,
            'تعذر حفظ إجابات الاختبار حالياً. إجاباتك محفوظة على جهازك، يرجى إعادة المحاولة.'
          )
        );
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const activeAnswers = existingSubmission ? existingSubmission.answers : answers;

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-[#0F5A45] transition-colors cursor-pointer"
        >
          <ArrowRight className="w-4 h-4" />
          <span>العودة إلى الاختبارات</span>
        </button>

        {!existingSubmission && windowState === 'open' && !externalMode && (
          <div className="flex items-center gap-2 text-sm font-mono font-medium text-[#0F5A45] tabular-nums">
            <Clock className="w-4 h-4 text-[#C89020]" />
            <span>الوقت المتبقي: {formatTimer(secondsLeft)}</span>
          </div>
        )}
      </div>

      {/* Quiz Header */}
      <section className="bg-white border border-[#E8DFC8] rounded-xl p-6 sm:p-8 space-y-4">
        <div className="space-y-1.5">
          <p className="text-xs text-[#9E6B0D] font-medium">{quiz.lectureTitle}</p>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#082E23]">{quiz.title}</h1>
        </div>
        {quiz.instructions && (
          <p className="text-sm text-slate-600 leading-relaxed">{quiz.instructions}</p>
        )}
        <div className="pt-3 border-t border-[#EFE8D5] flex flex-wrap gap-x-6 gap-y-2 text-xs text-slate-500 tabular-nums">
          <span>موعد الفتح: {formatArabicDateTime(quiz.openAt)}</span>
          <span>موعد الإغلاق: {formatArabicDateTime(quiz.closeAt)}</span>
          {windowState === 'open' && !existingSubmission && (
            <span className="text-[#0F5A45] font-medium">
              يغلق خلال {formatRemainingTime(closeMs, nowMs)}
            </span>
          )}
        </div>

        {/* Result Banner if already submitted */}
        {existingSubmission && (
          <div className="pt-4 border-t border-[#E8DFC8] flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <CheckCircle2 className="w-6 h-6 text-[#0F5A45] shrink-0" />
              <div>
                <p className="text-base font-bold text-[#082E23] tabular-nums">
                  النتيجة النهائية: {existingSubmission.score}% ({existingSubmission.correctCount} من {existingSubmission.totalQuestions})
                </p>
                <p className="text-xs text-slate-600">
                  تم تسجيل إجاباتك — يمكنك مراجعة الإجابات الصحيحة أدناه.
                </p>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Locked State if not submitted and window is not open */}
      {!existingSubmission && windowState !== 'open' ? (
        <div className="bg-white border border-[#E8DFC8] rounded-xl p-10 text-center space-y-3">
          <Lock className="w-8 h-8 text-[#C89020] mx-auto" />
          <h2 className="text-xl font-bold text-[#082E23]">
            {windowState === 'upcoming' ? 'الاختبار لم يبدأ بعد' : 'انتهى وقت هذا الاختبار'}
          </h2>
          <p className="text-sm text-slate-600">
            {windowState === 'upcoming'
              ? `يُتاح الدخول إلى الاختبار يوم ${formatArabicDateTime(quiz.openAt)}.`
              : `أُغلق الاختبار في ${formatArabicDateTime(quiz.closeAt)}.`}
          </p>
        </div>
      ) : externalMode && quiz.externalUrl && isSafeHttpUrl(quiz.externalUrl) ? (
        <div className="bg-white border border-[#E8DFC8] rounded-xl p-8 sm:p-10 text-center space-y-5">
          <div className="w-12 h-12 rounded-xl bg-[#0F5A45]/10 text-[#0F5A45] flex items-center justify-center mx-auto">
            {isExternalCompleted ? (
              <CheckCircle2 className="w-6 h-6 text-[#C89020]" />
            ) : (
              <ExternalLink className="w-6 h-6" />
            )}
          </div>
          <div className="space-y-2 max-w-lg mx-auto">
            <h2 className="text-xl font-bold text-[#082E23]">
              {isExternalCompleted ? 'تم إكمال هذا الاختبار الخارجي' : 'اختبار عبر رابط خارجي'}
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              {isExternalCompleted
                ? 'تم تعليم هذا الاختبار كمكتمل وإزالته من قائمة الاختبارات المتبقية. يمكنك فتح الرابط مجدداً أو إلغاء علامة الإكمال إن لزم الأمر.'
                : 'هذا الاختبار مُعدّ عبر نموذج خارجي. اضغط الزر بالأسفل لفتح صفحة الاختبار والإجابة عليه، ثم علّمه كمكتمل لإزالته من قائمة الاختبارات المتبقية.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <a
              href={quiz.externalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-2 px-6 py-3 bg-[#0F5A45] text-white text-sm font-semibold rounded-lg hover:bg-[#0B4635] transition-colors"
            >
              <span>{isExternalCompleted ? 'فتح رابط الاختبار مجدداً' : 'فتح رابط الاختبار'}</span>
              <ExternalLink className="w-4 h-4" />
            </a>
            {onToggleExternalCompleted && (
              <button
                type="button"
                onClick={() => onToggleExternalCompleted(quiz.id, !isExternalCompleted)}
                className={`inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold rounded-lg border transition-colors cursor-pointer ${
                  isExternalCompleted
                    ? 'border-[#DDD2B5] bg-white text-slate-700 hover:bg-[#F5EFE0]'
                    : 'border-[#0F5A45]/40 bg-white text-[#0F5A45] hover:bg-[#0F5A45]/5'
                }`}
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{isExternalCompleted ? 'إلغاء علامة الإكمال' : 'تم الاختبار'}</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {quiz.questions.map((q, qIdx) => {
            const chosen = activeAnswers[qIdx];
            const isCorrect = existingSubmission ? chosen === q.correctIndex : false;

            return (
              <div
                key={`q-${qIdx}`}
                className="bg-white border border-[#E8DFC8] rounded-xl p-6 space-y-4"
              >
                <div className="flex items-start justify-between gap-4">
                  <h3 className="text-base font-semibold text-[#082E23] leading-relaxed">
                    <span className="text-[#C89020] tabular-nums ml-2">{qIdx + 1}.</span>
                    {q.prompt}
                  </h3>
                  {existingSubmission && (
                    <span
                      className={`text-xs font-medium shrink-0 inline-flex items-center gap-1 ${
                        isCorrect ? 'text-[#0F5A45]' : 'text-red-700'
                      }`}
                    >
                      {isCorrect ? (
                        <>
                          <CheckCircle2 className="w-4 h-4 text-[#C89020]" />
                          <span>صحيحة</span>
                        </>
                      ) : (
                        <>
                          <XCircle className="w-4 h-4" />
                          <span>غير صحيحة</span>
                        </>
                      )}
                    </span>
                  )}
                </div>

                <div className="space-y-2">
                  {q.options.map((opt, optIdx) => {
                    const isSelected = chosen === optIdx;
                    const showCorrectHighlight =
                      Boolean(existingSubmission) && optIdx === q.correctIndex;
                    const showWrongHighlight =
                      Boolean(existingSubmission) && isSelected && optIdx !== q.correctIndex;

                    return (
                      <button
                        key={`q-${qIdx}-opt-${optIdx}`}
                        type="button"
                        disabled={Boolean(existingSubmission)}
                        onClick={() => handleSelectOption(qIdx, optIdx)}
                        className={`w-full text-right px-4 py-3 rounded-lg border text-sm transition-colors flex items-center justify-between gap-3 ${
                          showCorrectHighlight
                            ? 'border-[#0F5A45] bg-[#0F5A45]/10 text-[#0F5A45] font-medium'
                            : showWrongHighlight
                            ? 'border-red-300 bg-red-50 text-red-800'
                            : isSelected
                            ? 'border-[#0F5A45] bg-[#F5EFE0] text-[#082E23] font-medium'
                            : 'border-[#E8DFC8] hover:border-[#C89020] hover:bg-[#FBF9F4] text-slate-700'
                        } ${existingSubmission ? 'cursor-default' : 'cursor-pointer'}`}
                      >
                        <span>{opt}</span>
                        <span
                          className={`w-4 h-4 rounded-full border shrink-0 flex items-center justify-center ${
                            isSelected || showCorrectHighlight
                              ? 'border-[#0F5A45]'
                              : 'border-[#DDD2B5]'
                          }`}
                        >
                          {(isSelected || showCorrectHighlight) && (
                            <span className="w-2 h-2 rounded-full bg-[#0F5A45]" />
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {errorMsg && (
            <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">
              {errorMsg}
            </p>
          )}

          {!existingSubmission && (
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                disabled={submitting}
                onClick={handleSubmit}
                className="px-6 py-3 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] disabled:opacity-60 transition-colors cursor-pointer"
              >
                {submitting ? 'جارٍ التصحيح والحفظ...' : 'تسليم إجابات الاختبار'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
