import React from 'react';

interface Props {
  children: React.ReactNode;
}

interface State {
  hasError: boolean;
  message?: string;
}

/** Keeps a malformed live event or stale API payload from blanking the whole cockpit. */
export class AppErrorBoundary extends React.Component<Props, State> {
  declare props: Readonly<Props>;
  state: State = { hasError: false };

  static getDerivedStateFromError(error: unknown): State {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : 'Unexpected workspace rendering error',
    };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo) {
    console.error('[Prospera] Workspace rendering failed:', error, info.componentStack);
  }

  handleRetry = () => {
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) return this.props.children;

    return (
      <main className="min-h-screen bg-[#FAF8F4] flex items-center justify-center p-6 text-[#2C2924]">
        <section className="max-w-md w-full rounded-2xl border border-[#E6E0D4] bg-white p-6 shadow-sm">
          <p className="text-xs text-[#A85F4F] font-semibold">Something went wrong</p>
          <h1 className="mt-2 text-xl font-serif font-semibold">Please reload the page</h1>
          <p className="mt-2 text-sm text-[#58524A] leading-relaxed">
            Part of the page could not be displayed. Your saved leads are safe.
          </p>
          {this.state.message && <p className="mt-3 text-xs text-[#736B60] break-words">{this.state.message}</p>}
          <button type="button" onClick={this.handleRetry} className="mt-5 rounded-xl bg-[#5B7F63] px-4 py-2 text-sm font-medium text-white hover:bg-[#4B6B53]">
            Reload
          </button>
        </section>
      </main>
    );
  }
}
