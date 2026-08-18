import React from 'react';
import { X, Bot, Database, Check, AlertCircle, Cpu, Layers, ShieldCheck, MapPin } from 'lucide-react';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  configStatus: any;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  configStatus,
}) => {
  if (!isOpen) return null;

  return (
    <div
      role="presentation"
      className="fixed inset-0 z-50 overflow-y-auto bg-[#2C2924]/45 backdrop-blur-sm flex items-center justify-center p-4"
      id="settings-modal"
    >
      <div role="dialog" aria-modal="true" aria-labelledby="settings-title" className="bg-white border border-[#E6E0D4] rounded-3xl w-full max-w-2xl overflow-hidden shadow-xl">
        <div className="px-6 py-5 border-b border-[#F0EBE0] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Cpu className="h-4.5 w-4.5 text-[#5B7F63]" strokeWidth={1.75} />
            <h2 id="settings-title" className="text-[15px] font-serif font-medium text-[#2C2924]">
              System status
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-[#8C8478] hover:text-[#2C2924] rounded-full hover:bg-[#F4F1EA] transition-colors"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        <div className="p-6 space-y-6 text-[12.5px] bg-[#FDFCFA]">
          {/* Server-Side Secrets & Security Notice */}
          <div className="bg-[#E9F0E9] border border-[#CDDCC9] p-4 rounded-2xl flex items-start gap-3 text-[#3F5A45]">
            <ShieldCheck className="h-4.5 w-4.5 text-[#5B7F63] shrink-0 mt-0.5" strokeWidth={1.75} />
            <div className="space-y-1">
              <span className="font-medium block">
                Your API keys stay on the server
              </span>
              <p className="text-[12px] leading-relaxed text-[#4B6B53]">
                Keys are read from server environment variables and are never sent to or stored in the browser.
              </p>
            </div>
          </div>

          {/* Environment Status Breakdown */}
          <div className="bg-white p-5 rounded-2xl border border-[#E6E0D4] space-y-3">
            <span className="font-medium text-[#2C2924] flex items-center gap-1.5">
              <Bot className="h-4 w-4 text-[#5B7F63]" strokeWidth={1.75} />
              <span>Connections</span>
            </span>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-[12px]">
              {/* Gemini API Key */}
              <div className="p-3.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0] space-y-1.5">
                <span className="text-[10.5px] text-[#B3AA9C] block">Language model</span>
                <div className="flex items-center gap-1.5">
                  {configStatus?.hasGeminiKey ? (
                    <span className="text-[#5B7F63] font-medium flex items-center gap-1">
                      <Check className="h-3.5 w-3.5" /> Connected
                    </span>
                  ) : (
                    <span className="text-[#A8763F] font-medium flex items-center gap-1">
                      <AlertCircle className="h-3.5 w-3.5" /> Not set
                    </span>
                  )}
                </div>
                <span className="text-[11px] text-[#8C8478] block">
                  {configStatus?.llmProvider || 'Gemini 2.5'}
                </span>
              </div>

              {/* Geoapify Places API Key */}
              <div className="p-3.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0] space-y-1.5">
                <span className="text-[10.5px] text-[#B3AA9C] block">Places search</span>
                <div className="flex items-center gap-1.5">
                  {configStatus?.hasPlacesKey ? (
                    <span className="text-[#5B7F63] font-medium flex items-center gap-1">
                      <Check className="h-3.5 w-3.5" /> Connected
                    </span>
                  ) : (
                    <span className="text-[#A8763F] font-medium flex items-center gap-1">
                      <MapPin className="h-3.5 w-3.5" /> Demo data
                    </span>
                  )}
                </div>
                <span className="text-[11px] text-[#8C8478] block">
                  {configStatus?.placesProvider || (configStatus?.hasPlacesKey ? 'Geoapify' : 'Sample leads')}
                </span>
              </div>

              {/* PostgreSQL Database */}
              <div className="p-3.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0] space-y-1.5">
                <span className="text-[10.5px] text-[#B3AA9C] block">Storage</span>
                <div className="flex items-center gap-1.5">
                  <span className="text-[#5B7F63] font-medium flex items-center gap-1">
                    <Database className="h-3.5 w-3.5" /> Connected
                  </span>
                </div>
                <span className="text-[11px] text-[#8C8478] block">PostgreSQL</span>
              </div>
            </div>
          </div>

          {/* Agent Pipeline Breakdown */}
          <div className="bg-white p-5 rounded-2xl border border-[#E6E0D4] space-y-3">
            <span className="font-medium text-[#2C2924] flex items-center gap-1.5">
              <Layers className="h-4 w-4 text-[#5B7F63]" strokeWidth={1.75} />
              <span>How a lead moves through the pipeline</span>
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11.5px]">
              <div className="p-2.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0]">
                <strong className="text-[#5C7690] font-medium">Finder — </strong>
                <span className="text-[#58524A]">finds businesses via Geoapify</span>
              </div>
              <div className="p-2.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0]">
                <strong className="text-[#5C7690] font-medium">Enrichment — </strong>
                <span className="text-[#58524A]">reviews their website</span>
              </div>
              <div className="p-2.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0]">
                <strong className="text-[#A8763F] font-medium">Scoring — </strong>
                <span className="text-[#58524A]">a first, optimistic read</span>
              </div>
              <div className="p-2.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0]">
                <strong className="text-[#7A6683] font-medium">Arbiter — </strong>
                <span className="text-[#58524A]">a second, skeptical read</span>
              </div>
              <div className="p-2.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0] sm:col-span-2">
                <strong className="text-[#5B7F63] font-medium">Drafting — </strong>
                <span className="text-[#58524A]">writes the first outreach message, in the right language and channel for the region</span>
              </div>
            </div>
          </div>
        </div>

        <div className="px-6 py-4 border-t border-[#F0EBE0] bg-white flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 bg-[#F4F1EA] hover:bg-[#ECE7DD] text-[#58524A] rounded-full text-[12.5px] font-medium transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
