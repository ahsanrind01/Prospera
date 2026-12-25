import React from 'react';

interface Props { children: React.ReactNode; onClose: () => void; }
interface State { error: Error | null; }

/** Keeps one malformed lead projection from taking down the whole cockpit. */
export class LeadDetailErrorBoundary extends React.Component<Props, State> {
  declare props: Readonly<Props>;
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error instanceof Error ? error : new Error('Lead detail rendering failed') };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[Prospera] Lead detail rendering failed:', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/20 p-6">
        <section className="w-full max-w-md rounded-2xl border border-[#E7B8B0] bg-white p-6 text-[#2C2924] shadow-2xl">
          <p className="text-xs font-semibold text-[#A85F4F]">Lead not shown</p>
          <h2 className="mt-2 text-lg font-serif font-semibold">This lead could not be displayed</h2>
          <p className="mt-2 text-sm text-[#58524A]">Some of its saved data could not be read. Your other leads are not affected.</p>
          <p className="mt-3 break-words rounded-lg bg-[#FFF4F1] p-2 text-[12px] text-[#9A493D]">{this.state.error.message}</p>
          <button type="button" onClick={this.props.onClose} className="mt-4 rounded-xl bg-[#5B7F63] px-4 py-2 text-sm font-medium text-white">Close</button>
        </section>
      </div>
    );
  }
}
