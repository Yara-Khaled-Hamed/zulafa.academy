import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
  };

  public static getDerivedStateFromError(): State {
    return {
      hasError: true,
    };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('ErrorBoundary caught error:', error, errorInfo);
  }

  private handleReset = async () => {
    try {
      sessionStorage.removeItem('zulfi_chunk_reload');
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (
          k &&
          (k.startsWith('zulfi_workspace_v1_') || k.startsWith('zulfi_cohort_catalog_v1_'))
        ) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach((k) => localStorage.removeItem(k));
    } catch {
      // Ignore storage errors
    }
    try {
      if (typeof caches !== 'undefined') {
        await caches.delete('zulfi-lazy-chunks').catch(() => {});
      }
    } catch {
      // Ignore cache API errors
    }
    this.setState({ hasError: false });
    window.location.reload();
  };

  public render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#FBF9F4] flex items-center justify-center p-6" dir="rtl">
          <div className="max-w-md w-full bg-white border border-[#E8DFC8] rounded-xl p-8 space-y-5 text-center">
            <div className="w-12 h-12 rounded-full bg-[#F5EFE0] border border-[#E8DFC8] flex items-center justify-center mx-auto text-[#C89020]">
              <AlertTriangle className="w-6 h-6 shrink-0" />
            </div>
            <div className="space-y-2">
              <h1 className="text-2xl font-bold text-[#082E23]">تعذر تحميل الصفحة مؤقتاً</h1>
              <p className="text-sm text-slate-600 leading-relaxed">
                حدث عارض غير متوقع أثناء عرض هذه الصفحة. يرجى تحديث الصفحة للمتابعة، وإذا استمر الأمر يُرجى التواصل مع إدارة الأكاديمية.
              </p>
            </div>
            <button
              type="button"
              onClick={this.handleReset}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-[#0F5A45] text-white text-sm font-medium rounded-lg hover:bg-[#0B4635] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              <span>تحديث الصفحة</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
