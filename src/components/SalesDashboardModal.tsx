import React, { useEffect, useState } from 'react';
import {
  X,
  TrendingUp,
  Award,
  Users,
  Target,
  Send,
  MessageSquare,
  Calendar,
  DollarSign,
  CheckCircle2,
  AlertTriangle,
  Building,
  MapPin,
  Sparkles,
} from 'lucide-react';
import { LeadRecord } from '../types';

interface SalesDashboardModalProps {
  isOpen: boolean;
  onClose: () => void;
  leads: LeadRecord[];
}

interface MetricsData {
  totalLeads: number;
  qualifiedLeads: number;
  p1Leads: number;
  contacted: number;
  replies: number;
  interested: number;
  meetings: number;
  proposals: number;
  won: number;
  lost: number;
  nurture: number;
  replyRate: number | null;
  meetingRate: number | null;
  winRate: number | null;
  avgScore: number;
  avgConfidence: number;
  topIndustries: { name: string; total: number; qualified: number; p1: number }[];
  topCities: { name: string; count: number }[];
  lostReasons: Record<string, number>;
}

export const SalesDashboardModal: React.FC<SalesDashboardModalProps> = ({ isOpen, onClose, leads }) => {
  const [metrics, setMetrics] = useState<MetricsData | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setLoading(true);
      fetch('/api/sales/metrics')
        .then((r) => r.json())
        .then((data) => {
          setMetrics(data);
          setLoading(false);
        })
        .catch((err) => {
          console.error('Error fetching sales metrics:', err);
          setLoading(false);
        });
    }
  }, [isOpen, leads]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-[#2C2924]/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5">
      <div className="bg-white border border-[#E6E0D4] rounded-3xl w-full max-w-4xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden relative">
        {/* Header */}
        <div className="px-6 py-4.5 border-b border-[#F0EBE0] flex items-center justify-between bg-[#FAF8F4]/80">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-full bg-[#E9F0E9] border border-[#CDDCC9] flex items-center justify-center text-[#5B7F63]">
              <TrendingUp className="h-5 w-5" strokeWidth={1.75} />
            </div>
            <div>
              <h2 className="text-[17px] font-serif font-medium text-[#2C2924]">Sales Analytics & Feedback Cockpit</h2>
              <p className="text-[12px] text-[#8C8478] mt-0.5">
                Real pipeline conversion metrics and learning signals computed from active lead outcomes.
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="h-8 w-8 rounded-full border border-[#E6E0D4] flex items-center justify-center text-[#8C8478] hover:text-[#2C2924] hover:bg-[#FAF8F4] transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 overflow-y-auto flex-1 space-y-6">
          {loading || !metrics ? (
            <div className="py-12 text-center text-[#8C8478] text-[13px]">Loading sales metrics…</div>
          ) : (
            <>
              {/* Funnel Overview Cards */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-[#FAF8F4] p-3.5 rounded-2xl border border-[#F0EBE0]">
                  <span className="text-[11px] text-[#8C8478] block uppercase font-semibold">Total Prospects</span>
                  <div className="text-[24px] font-bold text-[#2C2924] mt-1">{metrics.totalLeads}</div>
                  <span className="text-[11px] text-[#5B7F63]">{metrics.qualifiedLeads} Qualified (≥60)</span>
                </div>

                <div className="bg-[#FAF8F4] p-3.5 rounded-2xl border border-[#F0EBE0]">
                  <span className="text-[11px] text-[#8C8478] block uppercase font-semibold">P1 Immediate</span>
                  <div className="text-[24px] font-bold text-[#4B6B53] mt-1">{metrics.p1Leads}</div>
                  <span className="text-[11px] text-[#8C8478]">High score & confidence</span>
                </div>

                <div className="bg-[#FAF8F4] p-3.5 rounded-2xl border border-[#F0EBE0]">
                  <span className="text-[11px] text-[#8C8478] block uppercase font-semibold">Dispatched / Sent</span>
                  <div className="text-[24px] font-bold text-[#5C7690] mt-1">{metrics.contacted}</div>
                  <span className="text-[11px] text-[#5C7690]">
                    {metrics.replyRate !== null ? `${metrics.replyRate}% reply rate` : 'Awaiting replies'}
                  </span>
                </div>

                <div className="bg-[#FAF8F4] p-3.5 rounded-2xl border border-[#F0EBE0]">
                  <span className="text-[11px] text-[#8C8478] block uppercase font-semibold">Won Deals</span>
                  <div className="text-[24px] font-bold text-[#7A6683] mt-1">{metrics.won}</div>
                  <span className="text-[11px] text-[#7A6683]">
                    {metrics.winRate !== null ? `${metrics.winRate}% win rate` : `${metrics.lost} lost`}
                  </span>
                </div>
              </div>

              {/* Conversion Pipeline Stages */}
              <div className="bg-white border border-[#E6E0D4] rounded-2xl p-5 space-y-3">
                <span className="text-[12px] font-semibold uppercase tracking-wider text-[#8C8478] block">
                  Lead Conversion Pipeline
                </span>
                <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-center text-[12px]">
                  <div className="bg-[#FAF8F4] p-2.5 rounded-xl border border-[#F0EBE0]">
                    <span className="text-[#8C8478] block text-[10.5px]">Contacted</span>
                    <span className="text-[16px] font-bold text-[#2C2924]">{metrics.contacted}</span>
                  </div>
                  <div className="bg-[#FAF8F4] p-2.5 rounded-xl border border-[#F0EBE0]">
                    <span className="text-[#8C8478] block text-[10.5px]">Replies</span>
                    <span className="text-[16px] font-bold text-[#5C7690]">{metrics.replies}</span>
                  </div>
                  <div className="bg-[#FAF8F4] p-2.5 rounded-xl border border-[#F0EBE0]">
                    <span className="text-[#8C8478] block text-[10.5px]">Interested</span>
                    <span className="text-[16px] font-bold text-[#A8763F]">{metrics.interested}</span>
                  </div>
                  <div className="bg-[#FAF8F4] p-2.5 rounded-xl border border-[#F0EBE0]">
                    <span className="text-[#8C8478] block text-[10.5px]">Meetings</span>
                    <span className="text-[16px] font-bold text-[#3B7A8C]">{metrics.meetings}</span>
                  </div>
                  <div className="bg-[#FAF8F4] p-2.5 rounded-xl border border-[#F0EBE0]">
                    <span className="text-[#8C8478] block text-[10.5px]">Proposals</span>
                    <span className="text-[16px] font-bold text-[#7A6683]">{metrics.proposals}</span>
                  </div>
                  <div className="bg-[#E9F0E9] p-2.5 rounded-xl border border-[#CDDCC9]">
                    <span className="text-[#4B6B53] block text-[10.5px] font-semibold">Won</span>
                    <span className="text-[16px] font-bold text-[#4B6B53]">{metrics.won}</span>
                  </div>
                </div>
              </div>

              {/* Breakdown: Top Industries & Cities */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Top Industries */}
                <div className="bg-white border border-[#E6E0D4] rounded-2xl p-4.5 space-y-3">
                  <div className="flex items-center gap-2 text-[#2C2924] font-semibold text-[13px]">
                    <Building className="h-4 w-4 text-[#5B7F63]" />
                    <span>Top Industries by Lead Volume</span>
                  </div>
                  <div className="space-y-2">
                    {metrics.topIndustries.length === 0 ? (
                      <div className="text-[12px] text-[#8C8478] italic">No industry data yet</div>
                    ) : (
                      metrics.topIndustries.map((ind, i) => (
                        <div key={i} className="flex items-center justify-between text-[12.5px] p-2 bg-[#FAF8F4] rounded-lg">
                          <span className="font-medium text-[#2C2924]">{ind.name}</span>
                          <span className="text-[#8C8478] text-[11.5px]">
                            {ind.total} leads ({ind.qualified} qual, {ind.p1} P1)
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* Top Cities & Score Averages */}
                <div className="bg-white border border-[#E6E0D4] rounded-2xl p-4.5 space-y-3">
                  <div className="flex items-center gap-2 text-[#2C2924] font-semibold text-[13px]">
                    <MapPin className="h-4 w-4 text-[#5C7690]" />
                    <span>Active Locations & Score Health</span>
                  </div>
                  <div className="space-y-2">
                    <div className="p-2.5 bg-[#FAF8F4] rounded-lg flex items-center justify-between text-[12.5px]">
                      <span className="text-[#8C8478]">Average Opportunity Score:</span>
                      <span className="font-bold text-[#2C2924]">{metrics.avgScore} / 100</span>
                    </div>
                    <div className="p-2.5 bg-[#FAF8F4] rounded-lg flex items-center justify-between text-[12.5px]">
                      <span className="text-[#8C8478]">Average Evidence Confidence:</span>
                      <span className="font-bold text-[#5B7F63]">{metrics.avgConfidence}%</span>
                    </div>
                    {metrics.topCities.slice(0, 3).map((c, i) => (
                      <div key={i} className="flex items-center justify-between text-[12px] px-2.5 py-1 text-[#58524A]">
                        <span>{c.name}</span>
                        <span>{c.count} leads</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Lost Reasons Breakdown (if any) */}
              {Object.keys(metrics.lostReasons).length > 0 && (
                <div className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-2xl p-4.5 space-y-2">
                  <span className="text-[12px] font-semibold uppercase text-[#A85F4F] block">
                    Disqualification / Lost Deal Reasons
                  </span>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {Object.entries(metrics.lostReasons).map(([reason, count]) => (
                      <div key={reason} className="p-2 bg-white rounded-lg border border-[#EAE4D9] text-[11.5px]">
                        <span className="text-[#8C8478] block capitalize">{reason.replace(/_/g, ' ')}</span>
                        <span className="font-bold text-[#A85F4F]">{count} leads</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
