import React from 'react';

interface Props { children: React.ReactNode; onClose: () => void; }
interface State { error: Error | null; }

/** Keeps one malformed lead projection from taking down the whole cockpit. */
export class LeadDetailErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null };
  private readonly childTree: React.ReactNode;
  private readonly onClose: () => void;

  constructor(props: Props) {
    super(props);
    this.childTree = props.children;
    this.onClose = props.onClose;
  }

  static getDerivedStateFromError(error: unknown): State {
    return { error: error instanceof Error ? error : new Error('Lead detail rendering failed') };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[Prospera] Lead detail rendering failed:', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.childTree;
    return (
      <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/20 p-6">
        <section className="w-full max-w-md rounded-2xl border border-[#E7B8B0] bg-white p-6 text-[#2C2924] shadow-2xl">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[#A85F4F]">Lead details unavailable</p>
          <h2 className="mt-2 text-lg font-serif font-semibold">This lead has incomplete detail data</h2>
          <p className="mt-2 text-sm text-[#6D665C]">The rest of the workspace is safe. Close this panel and continue reviewing other leads.</p>
          <p className="mt-3 break-words rounded-lg bg-[#FFF4F1] p-2 text-[11px] text-[#9A493D]">{this.state.error.message}</p>
          <button type="button" onClick={this.onClose} className="mt-4 rounded-xl bg-[#5B7F63] px-4 py-2 text-sm font-medium text-white">Close details</button>
        </section>
      </div>
    );
  }
}
