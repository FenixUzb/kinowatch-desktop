import { Component, type ErrorInfo, type ReactNode } from "react";

// ErrorBoundary keeps a crash on one page from leaving an empty window: the
// person sees what happened and can carry on. Downloads run in the program
// itself and are not affected.
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Interface error", error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" className="mx-auto mt-24 max-w-lg px-6 text-center">
        <h1 className="text-xl font-semibold text-slate-100">Страница не открылась</h1>
        <p className="mt-2 text-sm text-slate-400">Загрузки продолжаются. Обновите окно или вернитесь на главную.</p>
        <p className="mt-3 break-words font-mono text-xs text-slate-500">{this.state.error.message}</p>
        <div className="mt-5 flex justify-center gap-3">
          <button type="button" className="btn-primary" onClick={() => window.location.reload()}>
            Обновить
          </button>
          <a className="btn-ghost" href="/">
            На главную
          </a>
        </div>
      </div>
    );
  }
}
