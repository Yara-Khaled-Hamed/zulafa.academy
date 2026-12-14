import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MessageCircle, Send, Sparkles, X } from 'lucide-react';

interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
}

export interface ChatbotSessionContext {
  studentName?: string;
  roleLabel?: string;
  cohortName?: string;
  availableSubjects?: string[];
  upcomingSummary?: string;
}

interface AcademyChatbotProps {
  context?: ChatbotSessionContext;
}

const QUICK_QUESTIONS = [
  'ما جدول المحاضرات والاختبارات الأسبوعي؟',
  'كم مدة الدراسة وهل الأكاديمية مجانية؟',
  'ما المواد التي يتم دراستها بالأكاديمية؟',
  'كيف أغير كلمة المرور الخاصة بي؟',
];

export function AcademyChatbot({ context }: AcademyChatbotProps) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'model',
      text: 'السلام عليكم ورحمة الله وبركاته. أهلاً بك في المساعد الذكي لأكاديمية زلفى للعلم الشرعي. كيف يمكنني مساعدتك اليوم؟',
    },
  ]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, open]);

  const sendQuestion = async (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed || sending) return;

    const userTurn: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      text: trimmed,
    };

    const historyPayload = messages
      .filter((m) => m.id !== 'welcome')
      .slice(-8)
      .map((m) => ({ role: m.role, text: m.text }));

    const assistantMsgId = `m-${Date.now()}`;
    setMessages((prev) => [...prev, userTurn]);
    setInput('');
    setSending(true);

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({
          message: trimmed,
          history: historyPayload,
          context,
        }),
      });

      const contentType = response.headers.get('content-type') || '';

      if (response.ok && contentType.includes('text/event-stream') && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let accumulated = '';
        let addedBubble = false;

        const appendDelta = (delta: string) => {
          accumulated += delta;
          if (!addedBubble) {
            addedBubble = true;
            setMessages((prev) => [
              ...prev,
              { id: assistantMsgId, role: 'model', text: accumulated },
            ]);
          } else {
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantMsgId ? { ...m, text: accumulated } : m))
            );
          }
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (payload === '[DONE]') continue;
            try {
              const parsed = JSON.parse(payload) as { delta?: string; error?: string };
              if (parsed.delta) {
                appendDelta(parsed.delta);
              } else if (parsed.error) {
                appendDelta(accumulated ? `\n${parsed.error}` : parsed.error);
              }
            } catch {
              // Ignore partial/malformed SSE chunk
            }
          }
        }

        if (!addedBubble) {
          setMessages((prev) => [
            ...prev,
            {
              id: `e-${Date.now()}`,
              role: 'model',
              text: 'تعذر تجهيز رد مناسب في الوقت الحالي. يرجى إعادة المحاولة بصياغة أخرى.',
            },
          ]);
        }
        return;
      }

      const data = (await response.json().catch(() => ({}))) as {
        reply?: string;
        error?: string;
      };

      if (!response.ok || !data.reply) {
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: 'model',
            text:
              data.error ||
              'تعذر الوصول إلى المساعد حالياً. يرجى المحاولة مرة أخرى أو التواصل مع مشرف الدفعة.',
          },
        ]);
        return;
      }

      setMessages((prev) => [
        ...prev,
        {
          id: assistantMsgId,
          role: 'model',
          text: data.reply as string,
        },
      ]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: 'model',
          text: 'تعذر الاتصال حالياً. تأكد من اتصال الإنترنت وحاول مرة أخرى.',
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendQuestion(input);
  };

  return (
    <div className="fixed bottom-5 left-5 z-40" dir="rtl">
      {open ? (
        <section
          aria-label="المساعد التعليمي لأكاديمية زلفى"
          className="w-[calc(100vw-2.5rem)] sm:w-[390px] h-[520px] max-h-[82vh] bg-white border border-[#E8DFC8] rounded-2xl shadow-xl flex flex-col overflow-hidden"
        >
          {/* Header */}
          <div className="px-4 py-3.5 bg-[#0F5A45] text-white flex items-center justify-between gap-3 border-b border-[#C89020]/40">
            <div className="flex items-center gap-2.5 min-w-0">
              <img
                src="/assets/aistudio/Emerald_and_Gold_Islamic_Academy_Emblem_8f65a89c.png"
                alt="شعار أكاديمية زلفى"
                className="w-8 h-8 rounded-lg object-cover bg-[#FBF9F4] border border-[#F3D37A]/50 shrink-0"
              />
              <div className="min-w-0">
                <h2 className="text-sm font-bold truncate">مساعد أكاديمية زلفى</h2>
                <p className="text-[11px] text-[#F3D37A] truncate">
                  للإجابة عن استفسارات الطلبة والمناهج
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="إغلاق المحادثة"
              className="p-1.5 rounded-lg text-white/85 hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Messages */}
          <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-[#FBF9F4]">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex ${msg.role === 'user' ? 'justify-start' : 'justify-end'}`}
              >
                <div
                  className={`max-w-[85%] rounded-xl px-3.5 py-2.5 text-xs sm:text-[13px] leading-relaxed whitespace-pre-line ${
                    msg.role === 'user'
                      ? 'bg-[#0F5A45] text-white'
                      : 'bg-white border border-[#E8DFC8] text-[#082E23]'
                  }`}
                >
                  {msg.text}
                </div>
              </div>
            ))}

            {sending && (
              <div className="flex justify-end">
                <div className="bg-white border border-[#E8DFC8] rounded-xl px-3.5 py-2.5 text-xs text-slate-500">
                  جارٍ كتابة الإجابة...
                </div>
              </div>
            )}

            {messages.length <= 2 && !sending && (
              <div className="pt-2 space-y-1.5">
                <p className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
                  <Sparkles className="w-3 h-3 text-[#C89020]" />
                  <span>أسئلة شائعة:</span>
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_QUESTIONS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => void sendQuestion(q)}
                      className="text-right text-[11px] px-2.5 py-1.5 bg-white border border-[#DDD2B5] text-[#082E23] rounded-lg hover:border-[#0F5A45] hover:bg-[#F5EFE0] transition-colors cursor-pointer"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div ref={scrollEndRef} />
          </div>

          {/* Input */}
          <form
            onSubmit={handleSubmit}
            className="p-3 bg-white border-t border-[#E8DFC8] flex items-center gap-2"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="اكتب استفسارك عن الأكاديمية..."
              maxLength={1000}
              className="flex-1 px-3 py-2 border border-[#DDD2B5] rounded-lg text-xs text-[#082E23] bg-[#FBF9F4] focus:outline-none focus:border-[#0F5A45]"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              aria-label="إرسال"
              className="p-2.5 bg-[#0F5A45] text-white rounded-lg hover:bg-[#0B4635] disabled:opacity-50 transition-colors cursor-pointer shrink-0"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </section>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex items-center gap-2.5 px-4 py-3 bg-[#0F5A45] text-white text-xs sm:text-sm font-medium rounded-xl shadow-lg border border-[#C89020]/60 hover:bg-[#0B4635] transition-colors cursor-pointer"
        >
          <MessageCircle className="w-5 h-5 text-[#F3D37A]" />
          <span>اسأل مساعد الأكاديمية</span>
        </button>
      )}
    </div>
  );
}
