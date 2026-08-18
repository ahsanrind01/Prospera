import React, { useState, useEffect } from 'react';
import {
  X,
  Sparkles,
  CheckCircle,
  Copy,
  Edit2,
  ExternalLink,
  Phone,
  Globe,
  MapPin,
  Star,
  Send,
  Scale,
  ShieldAlert,
  MessageSquare,
  Mail,
  Target,
  UserCheck,
  AlertCircle,
  Zap,
  Check,
  Clock,
  Layers,
  ChevronDown,
  ChevronUp,
  Bookmark,
  ThumbsDown,
  Calendar,
  FileText,
  DollarSign,
  TrendingUp,
  Award,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { LeadRecord, LeadStatus, LostReason, OutreachTouch, SalesOutcome, SalesPriority } from '../types';
import { getIndustryProfile } from '../../lib/industryProfiles';

interface LeadDetailModalProps {
  lead: LeadRecord | null;
  isOpen: boolean;
  onClose: () => void;
  onApprove: (leadId: string, reviewId?: string) => void;
  onReject: (leadId: string, reviewId?: string, reason?: string) => void;
  onOverrideScore?: (leadId: string, score: number, reviewId?: string, reason?: string) => Promise<void>;
  onSaveDraft: (
    leadId: string,
    message: string,
    subject: string | null,
    channel: 'whatsapp' | 'email',
    sequence?: any
  ) => Promise<void>;
  onSend: (leadId: string) => void;
  onUpdateOutcome?: (leadId: string, status: LeadStatus, lostReason?: string, notes?: string) => Promise<void>;
  leadsQueue?: LeadRecord[];
  onNavigateLead?: (leadId: string) => void;
}

export const LeadDetailModal: React.FC<LeadDetailModalProps> = ({
  lead,
  isOpen,
  onClose,
  onApprove,
  onReject,
  onOverrideScore,
  onSaveDraft,
  onSend,
  onUpdateOutcome,
  leadsQueue = [],
  onNavigateLead,
}) => {
  if (!isOpen || !lead) return null;

  const currentIndex = leadsQueue.findIndex((l) => l.id === lead.id);
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex >= 0 && currentIndex < leadsQueue.length - 1;

  const handlePrev = () => {
    if (hasPrev && onNavigateLead) {
      onNavigateLead(leadsQueue[currentIndex - 1].id);
    }
  };

  const handleNext = () => {
    if (hasNext && onNavigateLead) {
      onNavigateLead(leadsQueue[currentIndex + 1].id);
    }
  };

  // Keyboard navigation shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't trigger when editing input or textarea
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement).tagName)) {
        return;
      }
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowLeft' || e.key === 'k') {
        if (hasPrev && onNavigateLead) onNavigateLead(leadsQueue[currentIndex - 1].id);
      } else if (e.key === 'ArrowRight' || e.key === 'j') {
        if (hasNext && onNavigateLead) onNavigateLead(leadsQueue[currentIndex + 1].id);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [hasPrev, hasNext, currentIndex, leadsQueue, onNavigateLead, onClose]);

  const [activeTab, setActiveTab] = useState<'cockpit' | 'draft' | 'trace'>('cockpit');
  const [activeTouchKey, setActiveTouchKey] = useState<'touch1' | 'touch2' | 'touch3'>('touch1');

  // Initialize 3-touch sequence
  const initialSequence = {
    touch1: {
      subject: lead.draft?.sequence?.touch1?.subject ?? lead.draft?.subject ?? null,
      message: lead.draft?.sequence?.touch1?.message ?? lead.draft?.message ?? '',
      delayDays: lead.draft?.sequence?.touch1?.delayDays ?? 0,
    },
    touch2: {
      subject: lead.draft?.sequence?.touch2?.subject ?? null,
      message: lead.draft?.sequence?.touch2?.message ?? '',
      delayDays: lead.draft?.sequence?.touch2?.delayDays ?? 4,
    },
    touch3: {
      subject: lead.draft?.sequence?.touch3?.subject ?? null,
      message: lead.draft?.sequence?.touch3?.message ?? '',
      delayDays: lead.draft?.sequence?.touch3?.delayDays ?? 8,
    },
  };

  const [sequence, setSequence] = useState<{
    touch1: OutreachTouch;
    touch2: OutreachTouch;
    touch3: OutreachTouch;
  }>(initialSequence);

  const [draftChannel, setDraftChannel] = useState<'whatsapp' | 'email'>(lead.draft?.channel || 'email');
  const [isEditingDraft, setIsEditingDraft] = useState(false);
  const [copiedCurrent, setCopiedCurrent] = useState(false);
  const [copiedAll, setCopiedAll] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [emailDispatchEnabled, setEmailDispatchEnabled] = useState(false);

  // Outcome capture state
  const [outcomeStatus, setOutcomeStatus] = useState<LeadStatus>(lead.salesOutcome?.status || lead.status);
  const [lostReason, setLostReason] = useState<LostReason | string>(lead.salesOutcome?.lostReason || 'not_interested');
  const [outcomeNotes, setOutcomeNotes] = useState<string>(lead.salesOutcome?.notes || '');
  const [savingOutcome, setSavingOutcome] = useState(false);
  const [reviewId, setReviewId] = useState<string | undefined>();
  const [rejectionReason, setRejectionReason] = useState('');
  const [overrideScore, setOverrideScore] = useState(String(lead.finalScore ?? lead.scoring?.score ?? 50));
  const [outcomeSavedAlert, setOutcomeSavedAlert] = useState(false);

  useEffect(() => {
    if (lead.status === 'awaiting_approval') {
      fetch(`/api/leads/${lead.id}/review/start`, { method: 'POST' })
        .then((response) => response.ok ? response.json() : null)
        .then((review) => review && setReviewId(review.id))
        .catch(() => undefined);
    }
    if (lead.draft) {
      setDraftChannel(lead.draft.channel);
      setSequence({
        touch1: {
          subject: lead.draft.sequence?.touch1?.subject ?? lead.draft.subject ?? null,
          message: lead.draft.sequence?.touch1?.message ?? lead.draft.message ?? '',
          delayDays: lead.draft.sequence?.touch1?.delayDays ?? 0,
        },
        touch2: {
          subject: lead.draft.sequence?.touch2?.subject ?? null,
          message: lead.draft.sequence?.touch2?.message ?? '',
          delayDays: lead.draft.sequence?.touch2?.delayDays ?? 4,
        },
        touch3: {
          subject: lead.draft.sequence?.touch3?.subject ?? null,
          message: lead.draft.sequence?.touch3?.message ?? '',
          delayDays: lead.draft.sequence?.touch3?.delayDays ?? 8,
        },
      });
    }
    setOutcomeStatus(lead.salesOutcome?.status || lead.status);
    setLostReason(lead.salesOutcome?.lostReason || 'not_interested');
    setOutcomeNotes(lead.salesOutcome?.notes || '');
    setOverrideScore(String(lead.finalScore ?? lead.scoring?.score ?? 50));
    setRejectionReason('');
    setEmailDispatchEnabled(false);
  }, [lead]);

  const handleCopyCurrent = () => {
    const touch = sequence[activeTouchKey];
    const textToCopy =
      draftChannel === 'email' && touch.subject ? `Subject: ${touch.subject}\n\n${touch.message}` : touch.message;
    navigator.clipboard.writeText(textToCopy);
    setCopiedCurrent(true);
    setTimeout(() => setCopiedCurrent(false), 2000);
  };

  const handleCopyAll = () => {
    const touches = [
      { key: 'touch1', label: 'TOUCH 1 (Day 0 — Immediate Audit Pitch)' },
      { key: 'touch2', label: 'TOUCH 2 (Day 4 — Value-Add Insight)' },
      { key: 'touch3', label: 'TOUCH 3 (Day 8 — Permission Breakup Close)' },
    ] as const;

    let fullText = '';
    touches.forEach((t) => {
      const touchData = sequence[t.key];
      fullText += `==================================================\n${t.label}\n==================================================\n`;
      if (draftChannel === 'email' && touchData.subject) {
        fullText += `Subject: ${touchData.subject}\n\n`;
      }
      fullText += `${touchData.message}\n\n`;
    });

    navigator.clipboard.writeText(fullText.trim());
    setCopiedAll(true);
    setTimeout(() => setCopiedAll(false), 2000);
  };

  const handleSaveDraftContent = async () => {
    setSavingDraft(true);
    const mainMsg = sequence.touch1.message || '';
    const mainSub = sequence.touch1.subject || null;
    await onSaveDraft(lead.id, mainMsg, mainSub, draftChannel, sequence);
    setIsEditingDraft(false);
    setSavingDraft(false);
  };

  const handleSaveOutcome = async () => {
    if (!onUpdateOutcome) return;
    setSavingOutcome(true);
    await onUpdateOutcome(lead.id, outcomeStatus, outcomeStatus === 'lost' ? lostReason : undefined, outcomeNotes);
    setSavingOutcome(false);
    setOutcomeSavedAlert(true);
    setTimeout(() => setOutcomeSavedAlert(false), 2500);
  };

  const finalScore = lead.finalScore ?? lead.scoring?.score ?? 50;
  const priority: SalesPriority = lead.priority || lead.scoring?.priority || 'P3';
  const confidence = lead.scoring?.evidenceConfidence ?? 50;
  const hasDisagreement = lead.arbiter && !lead.arbiter.agrees;
  const isSynthetic = Boolean(lead.raw?.isSynthetic || lead.isSynthetic);
  const industryProfile = getIndustryProfile(lead.raw?.category || lead.scoring?.industryProfile || '');

  // Top 3 Evidence-Backed Reasons
  const topReasons: string[] = [];
  if (lead.buyerIntelligence?.buyingTriggers && lead.buyerIntelligence.buyingTriggers.length > 0) {
    topReasons.push(`Buying Trigger: ${lead.buyerIntelligence.buyingTriggers[0].replace(/_/g, ' ')}`);
  }
  if (lead.enrichment?.commercialGaps && lead.enrichment.commercialGaps.length > 0) {
    topReasons.push(lead.enrichment.commercialGaps[0]);
  } else if (!lead.enrichment?.hasWebsite) {
    topReasons.push('Zero website presence despite verified customer demand and ratings');
  } else if (lead.enrichment?.sslStatus === 'http_only') {
    topReasons.push('Insecure HTTP-only website causing browser security warnings and lead loss');
  }
  if (lead.raw.userRatingsTotal && lead.raw.userRatingsTotal >= 20) {
    topReasons.push(`Strong organic reputation: ${lead.raw.rating || 4.5}★ rating with ${lead.raw.userRatingsTotal} customer reviews`);
  } else if (lead.buyerIntelligence?.likelyDecisionMakerRole) {
    topReasons.push(`Direct buyer pathway: ${lead.buyerIntelligence.likelyDecisionMakerRole} (${lead.buyerIntelligence.decisionMakerConfidence}% confidence)`);
  }

  return (
    <div
      role="presentation"
      className="fixed inset-0 z-50 overflow-y-auto bg-[#2C2924]/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5"
      id="lead-detail-modal"
    >
      <div role="dialog" aria-modal="true" aria-labelledby="lead-detail-title" className="bg-white border border-[#E6E0D4] rounded-3xl w-full max-w-5xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden relative">
        {/* Modal Header */}
        <div className="px-6 py-4.5 border-b border-[#F0EBE0] flex items-center justify-between bg-[#FAF8F4]/80">
          <div className="flex items-center gap-3.5">
            <div className="h-10 w-10 rounded-full bg-[#E9F0E9] border border-[#CDDCC9] flex items-center justify-center text-[#5B7F63]">
              <Sparkles className="h-4.5 w-4.5" strokeWidth={1.75} />
            </div>
            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 id="lead-detail-title" className="text-[17px] font-serif font-medium text-[#2C2924]">{lead.raw.name}</h2>
                <span
                  className={`text-[11px] font-bold px-2 py-0.5 rounded-md ${
                    priority === 'P1'
                      ? 'bg-[#E9F0E9] text-[#4B6B53] border border-[#CDDCC9]'
                      : priority === 'P2'
                      ? 'bg-[#E9EEF2] text-[#5C7690] border border-[#CAD8E2]'
                      : priority === 'P3'
                      ? 'bg-[#F6ECDC] text-[#A8763F]'
                      : 'bg-[#F4F1EA] text-[#8C8478]'
                  }`}
                >
                  Priority {priority}
                </span>
                <span className="text-[11.5px] px-2.5 py-0.5 rounded-full bg-white border border-[#E6E0D4] text-[#58524A] capitalize">
                  Stage: {lead.status.replace('_', ' ')}
                </span>
              </div>
              <p className="text-[12px] text-[#8C8478] mt-0.5">
                {lead.raw.category || 'Local Business'} · {lead.raw.city || lead.raw.address}
              </p>
              {lead.raw.commercialEligibility && (
                <p className={`text-[10.5px] mt-1 font-medium ${
                  lead.raw.commercialEligibility === 'eligible' ? 'text-[#4B6B53]' : 'text-[#A8763F]'
                }`}>
                  Eligibility: {lead.raw.commercialEligibility.replace('_', ' ')}
                  {lead.raw.entityType ? ` · ${lead.raw.entityType.replace('_', ' ')}` : ''}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Queue Navigation (Gap 6 Fix) */}
            {leadsQueue.length > 0 && (
              <div className="hidden sm:flex items-center gap-1 bg-[#FAF8F4] border border-[#E6E0D4] rounded-full px-2 py-0.5 text-[11.5px] text-[#58524A]">
                <button
                  onClick={handlePrev}
                  disabled={!hasPrev}
                  className={`p-1 rounded-full hover:bg-white transition-colors ${
                    !hasPrev ? 'opacity-30 cursor-not-allowed' : 'text-[#2C2924]'
                  }`}
                  title="Previous lead (shortcut: ← or K)"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span className="px-1 text-[11px] font-mono">
                  {currentIndex + 1} / {leadsQueue.length}
                </span>
                <button
                  onClick={handleNext}
                  disabled={!hasNext}
                  className={`p-1 rounded-full hover:bg-white transition-colors ${
                    !hasNext ? 'opacity-30 cursor-not-allowed' : 'text-[#2C2924]'
                  }`}
                  title="Next lead (shortcut: → or J)"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {/* View Switch Tabs */}
            <div className="flex bg-[#FAF8F4] border border-[#E6E0D4] rounded-full p-0.5 text-[12px]">
              <button
                onClick={() => setActiveTab('cockpit')}
                className={`px-3 py-1 rounded-full transition-all font-medium ${
                  activeTab === 'cockpit' ? 'bg-white shadow-xs text-[#2C2924]' : 'text-[#8C8478] hover:text-[#2C2924]'
                }`}
              >
                Sales Cockpit
              </button>
              <button
                onClick={() => setActiveTab('draft')}
                className={`px-3 py-1 rounded-full transition-all font-medium flex items-center gap-1 ${
                  activeTab === 'draft' ? 'bg-white shadow-xs text-[#2C2924]' : 'text-[#8C8478] hover:text-[#2C2924]'
                }`}
              >
                <span>Pitch Draft</span>
                {lead.draft && <span className="h-1.5 w-1.5 rounded-full bg-[#5B7F63]" />}
              </button>
              <button
                onClick={() => setActiveTab('trace')}
                className={`px-3 py-1 rounded-full transition-all font-medium ${
                  activeTab === 'trace' ? 'bg-white shadow-xs text-[#2C2924]' : 'text-[#8C8478] hover:text-[#2C2924]'
                }`}
              >
                Agent Trace
              </button>
            </div>

            <button
              onClick={onClose}
              className="h-8 w-8 rounded-full border border-[#E6E0D4] flex items-center justify-center text-[#8C8478] hover:text-[#2C2924] hover:bg-[#FAF8F4] transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto flex-1 space-y-6">
          {activeTab === 'cockpit' && (
            <div className="space-y-6">
              {/* SECTION 1: OPPORTUNITY SUMMARY & TOP 3 REASONS */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {/* Score & Priority Metric Card */}
                <div className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-2xl p-4 flex flex-col justify-between">
                  <div>
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#B3AA9C] block">
                      Opportunity Score
                    </span>
                    <div className="flex items-baseline gap-2 mt-1">
                      <span className="text-[28px] font-bold text-[#2C2924]">{finalScore}</span>
                      <span className="text-[13px] text-[#8C8478]">/ 100</span>
                      {hasDisagreement && (
                        <span className="text-[10px] text-[#7A6683] bg-[#EFE9F0] px-1.5 py-0.5 rounded font-medium ml-auto">
                          Arbiter Revised
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="pt-3 border-t border-[#EAE4D9] flex items-center justify-between text-[11.5px]">
                    <span className="text-[#8C8478]">Evidence Confidence:</span>
                    <span className="font-semibold text-[#5B7F63]">{confidence}%</span>
                  </div>
                  {lead.status === 'awaiting_approval' && onOverrideScore && (
                    <div className="pt-2 flex items-center gap-1.5">
                      <input value={overrideScore} onChange={(e) => setOverrideScore(e.target.value)} type="number" min="0" max="100" className="w-16 bg-white border border-[#E6E0D4] rounded px-1.5 py-1 text-[11px]" aria-label="Human override score" />
                      <button onClick={() => onOverrideScore(lead.id, Number(overrideScore), reviewId, 'Human reviewer override')} className="px-2 py-1 rounded bg-[#EFE9F0] text-[#7A6683] text-[10.5px] font-medium">Override score</button>
                    </div>
                  )}
                </div>

                {/* Top 3 Evidence-Backed Reasons */}
                <div className="md:col-span-2 bg-gradient-to-r from-[#F7FAF8] to-[#EFF6F2] border border-[#D5E5DB] rounded-2xl p-4 space-y-2">
                  <div className="flex items-center gap-1.5 text-[#3D6B4E] font-semibold text-[12px]">
                    <Target className="h-4 w-4" />
                    <span>WHY THIS LEAD (TOP EVIDENCE SIGNALS)</span>
                  </div>
                  <div className="space-y-1.5">
                    {topReasons.map((reason, idx) => (
                      <div key={idx} className="flex items-start gap-2 text-[12.5px] text-[#2C2924]">
                        <span className="text-[#3D6B4E] font-bold mt-0.5">•</span>
                        <span>{reason}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* SECTION 2: 7-DIMENSION SALES SCORING BREAKDOWN */}
              <div className="bg-white border border-[#E6E0D4] rounded-2xl p-4 space-y-2.5">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#8C8478] block">
                    100-Point Sales Opportunity Model Breakdown
                  </span>
                  {industryProfile && (
                    <span className="px-2.5 py-0.5 rounded-full bg-[#F4EFE6] text-[#6E583B] border border-[#E6DCB8] text-[10.5px] font-medium flex items-center gap-1">
                      <Sparkles className="h-3 w-3 text-[#A8763F]" />
                      <span>Scored with {industryProfile.categoryKeywords[0]} rubric (avg deal: {industryProfile.avgDealSize})</span>
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
                  <div className="bg-[#FAF8F4] p-2.5 rounded-xl border border-[#F0EBE0] text-center">
                    <span className="text-[9.5px] text-[#8C8478] block">Web Opp</span>
                    <span className="text-[13px] font-bold text-[#A8763F]">
                      {lead.scoring?.websiteOpportunityScore ?? lead.scoring?.needScore ?? 18}/25
                    </span>
                  </div>
                  <div className="bg-[#FAF8F4] p-2.5 rounded-xl border border-[#F0EBE0] text-center">
                    <span className="text-[9.5px] text-[#8C8478] block">Comm Value</span>
                    <span className="text-[13px] font-bold text-[#5B7F63]">
                      {lead.scoring?.commercialValueScore ?? 14}/20
                    </span>
                  </div>
                  <div className="bg-[#FAF8F4] p-2.5 rounded-xl border border-[#F0EBE0] text-center">
                    <span className="text-[9.5px] text-[#8C8478] block">Ability Pay</span>
                    <span className="text-[13px] font-bold text-[#5C7690]">
                      {lead.scoring?.abilityToPayScore ?? lead.scoring?.viabilityScore ?? 10}/15
                    </span>
                  </div>
                  <div className="bg-[#FAF8F4] p-2.5 rounded-xl border border-[#F0EBE0] text-center">
                    <span className="text-[9.5px] text-[#8C8478] block">Timing</span>
                    <span className="text-[13px] font-bold text-[#A85F4F]">
                      {lead.scoring?.buyingIntentTimingScore ?? lead.scoring?.timingScore ?? 10}/15
                    </span>
                  </div>
                  <div className="bg-[#FAF8F4] p-2.5 rounded-xl border border-[#F0EBE0] text-center">
                    <span className="text-[9.5px] text-[#8C8478] block">Reachability</span>
                    <span className="text-[13px] font-bold text-[#2C2924]">
                      {lead.scoring?.directReachabilityScore ?? 8}/10
                    </span>
                  </div>
                  <div className="bg-[#FAF8F4] p-2.5 rounded-xl border border-[#F0EBE0] text-center">
                    <span className="text-[9.5px] text-[#8C8478] block">DM Access</span>
                    <span className="text-[13px] font-bold text-[#3B7A8C]">
                      {lead.scoring?.decisionMakerAccessScore ?? 8}/10
                    </span>
                  </div>
                  <div className="bg-[#FAF8F4] p-2.5 rounded-xl border border-[#F0EBE0] text-center">
                    <span className="text-[9.5px] text-[#8C8478] block">Service Fit</span>
                    <span className="text-[13px] font-bold text-[#7A6683]">
                      {lead.scoring?.serviceFitScore ?? 5}/5
                    </span>
                  </div>
                </div>
              </div>

              {/* SECTION 3: STRONGEST SALES ANGLE & RECOMMENDED SERVICE */}
              <div className="bg-white border border-[#E6E0D4] rounded-2xl p-5 space-y-4">
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2 text-[#3D6B4E] font-semibold text-[12px]">
                    <Zap className="h-4 w-4 text-[#A8763F]" />
                    <span>STRONGEST SALES ANGLE</span>
                  </div>
                  <p className="text-[14px] font-medium text-[#2C2924] leading-relaxed bg-[#FAF8F4] p-3.5 rounded-xl border border-[#F0EBE0]">
                    "{lead.buyerIntelligence?.strongestSalesAngle || lead.enrichment?.summary || 'Focus on missing digital conversion funnel and capturing high-intent search traffic.'}"
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  <div className="bg-[#FAF8F4] p-3.5 rounded-xl border border-[#F0EBE0] space-y-1">
                    <span className="text-[10.5px] text-[#8C8478] block font-semibold uppercase">
                      Recommended Service Package
                    </span>
                    <span className="text-[13px] font-medium text-[#2C2924]">
                      {lead.buyerIntelligence?.likelyServiceType || 'Modern Conversion Landing Page + WhatsApp Booking Funnel'}
                    </span>
                  </div>
                  <div className="bg-[#FAF8F4] p-3.5 rounded-xl border border-[#F0EBE0] space-y-1">
                    <span className="text-[10.5px] text-[#8C8478] block font-semibold uppercase">
                      Commercial Problem Solved
                    </span>
                    <span className="text-[12.5px] text-[#58524A]">
                      {lead.buyerIntelligence?.commercialProblems?.[0] || 'Lack of automated lead capture resulting in lost customer inquiries.'}
                    </span>
                  </div>
                </div>
              </div>

              {/* SECTION 4: BUYER PROFILE & DECISION MAKER ARCHETYPE */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Decision Maker Archetype */}
                <div className="bg-white border border-[#E6E0D4] rounded-2xl p-4.5 space-y-3">
                  <div className="flex items-center justify-between pb-2 border-b border-[#F0EBE0]">
                    <div className="flex items-center gap-1.5 text-[#5C7690] font-semibold text-[12px]">
                      <UserCheck className="h-4 w-4" />
                      <span>DECISION MAKER ARCHETYPE</span>
                    </div>
                    <span className="text-[11px] font-semibold text-[#5C7690]">
                      {lead.buyerIntelligence?.decisionMakerConfidence ?? 80}% confidence
                    </span>
                  </div>
                  <div>
                    <span className="text-[14px] font-semibold text-[#2C2924] capitalize block">
                      {lead.buyerIntelligence?.likelyDecisionMakerRole || 'Owner / Managing Director'}
                    </span>
                    <p className="text-[12px] text-[#8C8478] mt-1 italic">
                      {lead.buyerIntelligence?.decisionMakerEvidence?.[0] || 'Inferred from business archetype; name unverified.'}
                    </p>
                  </div>
                  <div className="pt-2 border-t border-[#F0EBE0] flex items-center justify-between text-[11.5px]">
                    <span className="text-[#8C8478]">Contact Channels:</span>
                    <span className="font-semibold text-[#2C2924] uppercase">
                      {lead.buyerIntelligence?.likelyContactChannels?.join(', ') || 'Phone, WhatsApp'}
                    </span>
                  </div>
                </div>

                {/* Digital Audit & Conversion Features */}
                <div className="bg-white border border-[#E6E0D4] rounded-2xl p-4.5 space-y-3">
                  <div className="flex items-center justify-between pb-2 border-b border-[#F0EBE0]">
                    <span className="font-semibold text-[12px] text-[#58524A]">DIGITAL AUDIT SIGNALS</span>
                    <span className="text-[11px] font-medium capitalize px-2 py-0.5 rounded-full bg-[#FAF8F4] border border-[#F0EBE0]">
                      Site: {lead.enrichment?.websiteQuality || 'None'}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    <span className="px-2 py-0.5 rounded-full bg-[#FAF8F4] border border-[#F0EBE0] text-[#58524A]">
                      SSL: {lead.enrichment?.sslStatus || 'N/A'}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-[#FAF8F4] border border-[#F0EBE0] text-[#58524A]">
                      Mobile: {lead.enrichment?.mobileOptimizedHint ? 'Yes' : 'No'}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-[#FAF8F4] border border-[#F0EBE0] text-[#58524A]">
                      Booking/Pay: {lead.enrichment?.hasBookingOrPayment ? 'Yes' : 'None'}
                    </span>
                    {lead.enrichment?.staleYearDetected && (
                      <span className="px-2 py-0.5 rounded-full bg-[#F5E9E5] text-[#A85F4F]">
                        Stale Year: {lead.enrichment.staleYearDetected}
                      </span>
                    )}
                  </div>
                  {lead.enrichment?.signals && lead.enrichment.signals.length > 0 && (
                    <div className="space-y-1 text-[12px] text-[#58524A] pt-1">
                      {lead.enrichment.signals.slice(0, 2).map((sig, idx) => (
                        <div key={idx} className="flex items-start gap-1.5">
                          <span className="text-[#5C7690] mt-0.5">•</span>
                          <span className="line-clamp-1">{sig}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {lead.enrichment?.websiteAudit && (
                    <div className="pt-2 border-t border-[#F0EBE0] space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-semibold text-[#58524A]">WEBSITE SCORE</span>
                        <span className="text-[18px] font-bold text-[#5C7690]">{lead.enrichment.websiteAudit.score}/100</span>
                      </div>
                      <div className="text-[10.5px] text-[#8C8478]">Evidence coverage: {lead.enrichment.websiteAudit.coverage}%</div>
                      <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[10.5px] text-[#58524A]">
                        {(Object.entries(lead.enrichment.websiteAudit.dimensions) as Array<[string, { status: string; score: number; max: number }]>).map(([key, dimension]) => (
                          <div key={key} className="flex items-center justify-between gap-2">
                            <span className="truncate capitalize">{key.replace(/([A-Z])/g, ' $1')}</span>
                            <span className={dimension.status === 'unknown' ? 'text-[#A8763F]' : 'font-semibold'}>{dimension.score}/{dimension.max}</span>
                          </div>
                        ))}
                      </div>
                      {lead.enrichment.websiteAudit.deficiencies.length > 0 && (
                        <div className="text-[11px] text-[#A85F4F] space-y-0.5">
                          {lead.enrichment.websiteAudit.deficiencies.slice(0, 3).map((item, index) => <div key={index}>• {item}</div>)}
                        </div>
                      )}
                    </div>
                  )}
                  {lead.enrichment?.conversionOpportunities && lead.enrichment.conversionOpportunities.length > 0 && (
                    <div className="pt-2 border-t border-[#F0EBE0] space-y-1.5">
                      <span className="text-[11px] font-semibold text-[#58524A]">CONVERSION OPPORTUNITIES</span>
                      {lead.enrichment.conversionOpportunities.slice(0, 3).map((opportunity) => (
                        <div key={opportunity.type} className="rounded-lg bg-[#F5F8FA] border border-[#DCE8EE] p-2 text-[11px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[#2C2924]">{opportunity.title}</span>
                            <span className="text-[#A8763F] uppercase">{opportunity.severity}</span>
                          </div>
                          <div className="text-[#58524A] mt-0.5">{opportunity.outreachAngle}</div>
                        </div>
                      ))}
                    </div>
                  )}
                  {lead.enrichment?.customerIntentSignals && lead.enrichment.customerIntentSignals.length > 0 && (
                    <div className="pt-2 border-t border-[#F0EBE0] space-y-1.5">
                      <span className="text-[11px] font-semibold text-[#58524A]">CUSTOMER INTENT EVIDENCE</span>
                      {lead.enrichment.customerIntentSignals.slice(0, 3).map((signal, index) => (
                        <div key={`${signal.intent}-${index}`} className="rounded-lg bg-[#FFF9F0] border border-[#F0E5D2] p-2 text-[11px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[#2C2924] capitalize">{signal.intent.replace(/_/g, ' ')}</span>
                            <span className="text-[#A8763F]">{Math.round(signal.confidence * 100)}%</span>
                          </div>
                          <div className="text-[#58524A] mt-0.5">{signal.capabilityGap}</div>
                        </div>
                      ))}
                    </div>
                  )}
                  {lead.enrichment?.reviewIntelligence?.themes && lead.enrichment.reviewIntelligence.themes.length > 0 && (
                    <div className="pt-2 border-t border-[#F0EBE0] space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-semibold text-[#58524A]">REVIEW INTELLIGENCE</span>
                        <span className="text-[10.5px] text-[#8C8478]">{lead.enrichment.reviewIntelligence.analyzedReviewCount} analyzed</span>
                      </div>
                      {lead.enrichment.reviewIntelligence.themes.slice(0, 3).map((theme) => (
                        <div key={theme.theme} className="rounded-lg bg-[#FFF7F5] border border-[#F0DCD6] p-2 text-[11px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[#2C2924] capitalize">{theme.theme.replace(/_/g, ' ')}</span>
                            <span className="text-[#A85F4F]">{theme.count} mention{theme.count === 1 ? '' : 's'}</span>
                          </div>
                          <div className="text-[#58524A] mt-0.5 line-clamp-2">{theme.examples[0]}</div>
                        </div>
                      ))}
                    </div>
                  )}
                  {lead.enrichment?.digitalPainOpportunity && (
                    <div className="pt-2 border-t border-[#F0EBE0] space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-semibold text-[#58524A]">CUSTOMER PAIN OPPORTUNITY</span>
                        <span className="text-[18px] font-bold text-[#A85F4F]">{lead.enrichment.digitalPainOpportunity.score}/100</span>
                      </div>
                      <div className="text-[10.5px] text-[#8C8478]">{lead.enrichment.digitalPainOpportunity.corroborated ? 'Corroborated by website/conversion evidence' : 'Based on review evidence; corroboration unavailable'}</div>
                      {lead.enrichment.digitalPainOpportunity.evidence.slice(0, 3).map((item, index) => <div key={index} className="text-[11px] text-[#58524A]">• {item}</div>)}
                    </div>
                  )}
                </div>
              </div>

              {/* SECTION 5: LIKELY OBJECTIONS & REBUTTALS */}
              {lead.buyerIntelligence?.likelyObjections && lead.buyerIntelligence.likelyObjections.length > 0 && (
                <div className="bg-white border border-[#E6E0D4] rounded-2xl p-5 space-y-3">
                  <span className="font-semibold text-[12px] text-[#8C8478] uppercase tracking-wider block">
                    Likely Objections & Persuasive Rebuttals
                  </span>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {lead.buyerIntelligence.likelyObjections.slice(0, 2).map((obj, idx) => (
                      <div key={idx} className="bg-[#FAF8F4] p-3 rounded-xl border border-[#F0EBE0] space-y-1.5">
                        <p className="text-[12px] font-medium text-[#A85F4F]">
                          <span className="font-semibold">Objection:</span> "{obj}"
                        </p>
                        {lead.buyerIntelligence?.objectionResponses?.[idx] && (
                          <p className="text-[12px] text-[#4B6B53] leading-relaxed">
                            <span className="font-semibold">Rebuttal:</span> "{lead.buyerIntelligence.objectionResponses[idx]}"
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* SECTION 6: OUTCOME CAPTURE & LIFECYCLE MANAGEMENT */}
              <div className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-2xl p-5 space-y-3.5" id="sales-outcome-card">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-[#2C2924] font-semibold text-[13px]">
                    <Award className="h-4 w-4 text-[#5B7F63]" />
                    <span>OUTCOME & SALES FEEDBACK CAPTURE</span>
                  </div>
                  {outcomeSavedAlert && (
                    <span className="text-[11px] text-[#4B6B53] bg-[#E9F0E9] px-2 py-0.5 rounded-full font-medium">
                      Outcome saved!
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {/* Status selection */}
                  <div>
                    <label className="text-[11px] text-[#8C8478] font-medium block mb-1">Pipeline Status</label>
                    <select
                      value={outcomeStatus}
                      onChange={(e) => setOutcomeStatus(e.target.value as LeadStatus)}
                      className="w-full bg-white border border-[#E6E0D4] rounded-lg px-2.5 py-1.5 text-[12px] text-[#2C2924] focus:outline-none focus:border-[#5B7F63]"
                    >
                      <option value="awaiting_approval">Awaiting Approval</option>
                      <option value="approved">Approved</option>
                      <option value="contacted">Contacted / Dispatched</option>
                      <option value="replied">Replied (Active)</option>
                      <option value="interested">Interested / Lead Warm</option>
                      <option value="meeting_booked">Meeting Booked</option>
                      <option value="proposal_sent">Proposal Sent</option>
                      <option value="won">Deal Won 🎉</option>
                      <option value="lost">Deal Lost</option>
                      <option value="nurture">Nurture / Follow up Later</option>
                      <option value="rejected">Passed On</option>
                    </select>
                  </div>

                  {/* Lost Reason (visible if lost) */}
                  {outcomeStatus === 'lost' && (
                    <div>
                      <label className="text-[11px] text-[#A85F4F] font-medium block mb-1">Lost Reason</label>
                      <select
                        value={lostReason}
                        onChange={(e) => setLostReason(e.target.value)}
                        className="w-full bg-white border border-[#E6E0D4] rounded-lg px-2.5 py-1.5 text-[12px] text-[#2C2924] focus:outline-none focus:border-[#5B7F63]"
                      >
                        <option value="price">Price too high / fee objection</option>
                        <option value="no_need">Claims no need for website</option>
                        <option value="already_has_developer">Already has dedicated developer</option>
                        <option value="already_has_website">Already built website recently</option>
                        <option value="no_budget">No budget capacity</option>
                        <option value="unreachable">Unreachable / disconnected</option>
                        <option value="wrong_contact">Wrong contact / gatekeeper</option>
                        <option value="timing">Timing not right</option>
                        <option value="not_interested">Not interested</option>
                        <option value="other">Other reason</option>
                      </select>
                    </div>
                  )}

                  {/* Notes input */}
                  <div className={outcomeStatus === 'lost' ? '' : 'sm:col-span-2'}>
                    <label className="text-[11px] text-[#8C8478] font-medium block mb-1">Sales Notes / Context</label>
                    <input
                      type="text"
                      value={outcomeNotes}
                      onChange={(e) => setOutcomeNotes(e.target.value)}
                      placeholder="e.g. Founder requested follow-up next Tuesday on WhatsApp…"
                      className="w-full bg-white border border-[#E6E0D4] rounded-lg px-2.5 py-1.5 text-[12px] text-[#2C2924] focus:outline-none focus:border-[#5B7F63]"
                    />
                  </div>
                </div>

                <div className="flex justify-end pt-1">
                  <button
                    onClick={handleSaveOutcome}
                    disabled={savingOutcome}
                    className="px-3.5 py-1.5 rounded-full bg-[#5B7F63] hover:bg-[#4B6B53] text-white text-[11.5px] font-medium transition-colors"
                  >
                    {savingOutcome ? 'Updating…' : 'Record Sales Outcome'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* DRAFT TAB — 3-TOUCH OUTREACH SEQUENCE */}
          {activeTab === 'draft' && (
            <div className="space-y-4">
              {lead.draft?.channel === 'email' && (
                <label className="flex items-start gap-2 rounded-xl border border-[#DCE8EE] bg-[#F5F8FA] p-3 text-[12px] text-[#58524A]">
                  <input type="checkbox" checked={emailDispatchEnabled} onChange={(event) => setEmailDispatchEnabled(event.target.checked)} className="mt-0.5 accent-[#5B7F63]" />
                  <span>I reviewed the email content above and enable dispatch for this approved lead. Recipient consent and suppression checks still apply.</span>
                </label>
              )}
              <div className="bg-white border border-[#E6E0D4] rounded-2xl p-5 space-y-4">
                {/* Header with Channel & Copy Controls */}
                <div className="flex items-center justify-between pb-3 border-b border-[#F0EBE0] flex-wrap gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-[13px] text-[#2C2924]">3-Touch Outreach Sequence</span>
                    <span className="px-2 py-0.5 rounded-full bg-[#E9EEF2] text-[#5C7690] text-[11px] font-medium uppercase tracking-wide">
                      {draftChannel}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={handleCopyCurrent}
                      className="px-2.5 py-1 rounded-full border border-[#E6E0D4] text-[11.5px] text-[#58524A] hover:bg-[#FAF8F4] flex items-center gap-1 transition-colors"
                      title="Copy currently selected message"
                    >
                      {copiedCurrent ? <Check className="h-3 w-3 text-[#5B7F63]" /> : <Copy className="h-3 w-3" />}
                      <span>{copiedCurrent ? 'Copied Touch!' : 'Copy Current'}</span>
                    </button>
                    <button
                      onClick={handleCopyAll}
                      className="px-2.5 py-1 rounded-full bg-[#FAF8F4] border border-[#E6E0D4] text-[11.5px] text-[#2C2924] font-medium hover:bg-[#F2EFE8] flex items-center gap-1 transition-colors"
                      title="Copy all 3 messages with headers"
                    >
                      {copiedAll ? <Check className="h-3 w-3 text-[#5B7F63]" /> : <Layers className="h-3 w-3 text-[#5B7F63]" />}
                      <span>{copiedAll ? 'Copied Full Sequence!' : 'Copy All 3 Touches'}</span>
                    </button>
                    <button
                      onClick={() => setIsEditingDraft(!isEditingDraft)}
                      className="px-2.5 py-1 rounded-full border border-[#E6E0D4] text-[11.5px] text-[#58524A] hover:bg-[#FAF8F4] flex items-center gap-1 transition-colors"
                    >
                      <Edit2 className="h-3 w-3" />
                      <span>{isEditingDraft ? 'Cancel' : 'Edit Sequence'}</span>
                    </button>
                  </div>
                </div>

                {/* 3-Touch Sequence Selector Tabs */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <button
                    onClick={() => setActiveTouchKey('touch1')}
                    className={`p-3 rounded-xl border text-left transition-all ${
                      activeTouchKey === 'touch1'
                        ? 'bg-[#F2F6F3] border-[#5B7F63] shadow-sm'
                        : 'bg-[#FAF8F4] border-[#EAE4D9] hover:bg-[#F5F2EB]'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-semibold text-[12px] text-[#2C2924]">Message 1</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#E3EBE4] text-[#426149] font-medium">
                        Send Day 0
                      </span>
                    </div>
                    <p className="text-[11px] text-[#8C8478] line-clamp-1">Immediate audit pitch</p>
                  </button>

                  <button
                    onClick={() => setActiveTouchKey('touch2')}
                    className={`p-3 rounded-xl border text-left transition-all ${
                      activeTouchKey === 'touch2'
                        ? 'bg-[#F2F6F3] border-[#5B7F63] shadow-sm'
                        : 'bg-[#FAF8F4] border-[#EAE4D9] hover:bg-[#F5F2EB]'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-semibold text-[12px] text-[#2C2924]">Message 2</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#EAE7EE] text-[#5A4F6B] font-medium">
                        Send 4 Days Later
                      </span>
                    </div>
                    <p className="text-[11px] text-[#8C8478] line-clamp-1">Value-add mobile/SEO insight</p>
                  </button>

                  <button
                    onClick={() => setActiveTouchKey('touch3')}
                    className={`p-3 rounded-xl border text-left transition-all ${
                      activeTouchKey === 'touch3'
                        ? 'bg-[#F2F6F3] border-[#5B7F63] shadow-sm'
                        : 'bg-[#FAF8F4] border-[#EAE4D9] hover:bg-[#F5F2EB]'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-semibold text-[12px] text-[#2C2924]">Message 3</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#F8EBE8] text-[#8C4638] font-medium">
                        Send 8 Days Later
                      </span>
                    </div>
                    <p className="text-[11px] text-[#8C8478] line-clamp-1">Permission-based breakup</p>
                  </button>
                </div>

                {/* Strategy Note */}
                {lead.draft?.languageNotes && (
                  <div className="p-2.5 bg-[#FAF8F4] border border-[#EAE4D9] rounded-xl text-[11.5px] text-[#58524A] flex items-start gap-2">
                    <Sparkles className="h-3.5 w-3.5 text-[#5B7F63] flex-shrink-0 mt-0.5" />
                    <span>
                      <strong className="text-[#2C2924]">Outreach Strategy:</strong> {lead.draft.languageNotes}
                    </span>
                  </div>
                )}

                {/* Editor / Viewer for the Active Touch */}
                {isEditingDraft ? (
                  <div className="space-y-3 pt-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[12px] font-medium text-[#2C2924]">
                        Editing {activeTouchKey === 'touch1' ? 'Touch 1 (Day 0)' : activeTouchKey === 'touch2' ? 'Touch 2 (Day 4)' : 'Touch 3 (Day 8)'}
                      </span>
                      <span className="text-[11px] text-[#8C8478]">
                        Delay: {sequence[activeTouchKey].delayDays} days
                      </span>
                    </div>

                    {draftChannel === 'email' && (
                      <div>
                        <label className="text-[11px] text-[#8C8478] block mb-1">Email Subject Line</label>
                        <input
                          type="text"
                          value={sequence[activeTouchKey].subject || ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSequence((prev) => ({
                              ...prev,
                              [activeTouchKey]: {
                                ...prev[activeTouchKey],
                                subject: val,
                              },
                            }));
                          }}
                          className="w-full bg-[#FAF8F4] border border-[#E6E0D4] rounded-lg p-2 text-[12.5px] text-[#2C2924] focus:outline-none focus:border-[#5B7F63]"
                        />
                      </div>
                    )}

                    <div>
                      <label className="text-[11px] text-[#8C8478] block mb-1">Message Text</label>
                      <textarea
                        rows={7}
                        value={sequence[activeTouchKey].message}
                        onChange={(e) => {
                          const val = e.target.value;
                          setSequence((prev) => ({
                            ...prev,
                            [activeTouchKey]: {
                              ...prev[activeTouchKey],
                              message: val,
                            },
                          }));
                        }}
                        className="w-full bg-[#FAF8F4] border border-[#E6E0D4] rounded-lg p-2.5 text-[12.5px] text-[#2C2924] focus:outline-none focus:border-[#5B7F63]"
                      />
                    </div>

                    <div className="flex justify-end gap-2 pt-1">
                      <button
                        onClick={handleSaveDraftContent}
                        disabled={savingDraft}
                        className="px-4 py-1.5 rounded-full bg-[#5B7F63] text-white text-[12px] font-medium hover:bg-[#4B6B53] transition-colors"
                      >
                        {savingDraft ? 'Saving Sequence…' : 'Save Sequence Changes'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="bg-[#FAF8F4] p-4 rounded-xl border border-[#F0EBE0] space-y-2.5">
                    <div className="flex items-center justify-between pb-2 border-b border-[#EAE4D9] flex-wrap gap-2">
                      {draftChannel === 'email' ? (
                        <p className="text-[12.5px] font-semibold text-[#2C2924]">
                          Subject: {sequence[activeTouchKey].subject || `Outreach for ${lead.raw.name}`}
                        </p>
                      ) : (
                        <p className="text-[12px] font-medium text-[#58524A]">
                          WhatsApp Direct Message
                        </p>
                      )}

                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-white border border-[#E6E0D4] text-[#58524A]">
                        {sequence[activeTouchKey].delayDays === 0
                          ? 'Send immediately'
                          : `Send ${sequence[activeTouchKey].delayDays} days later`}
                      </span>
                    </div>

                    <p className="text-[13px] text-[#2C2924] whitespace-pre-wrap leading-relaxed">
                      {sequence[activeTouchKey].message || 'No message content drafted.'}
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TRACE TAB */}
          {activeTab === 'trace' && (
            <div className="space-y-4">
              <div className="bg-white border border-[#E6E0D4] rounded-2xl p-5 space-y-4">
                <span className="font-semibold text-[13px] text-[#2C2924] block">Multi-Agent Audit Trail</span>
                <div className="space-y-3 text-[12.5px]">
                  <div className="p-3 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0]">
                    <span className="font-semibold text-[#5C7690] block mb-1">1. Discovery & Enrichment</span>
                    <p className="text-[#58524A]">{lead.enrichment?.summary || 'Completed crawler inspection.'}</p>
                  </div>
                  <div className="p-3 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0]">
                    <span className="font-semibold text-[#3B7A8C] block mb-1">2. Buyer & Sales Intelligence</span>
                    <p className="text-[#58524A]">{lead.buyerIntelligence?.reasoning || 'Gathered commercial propensity.'}</p>
                  </div>
                  <div className="p-3 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0]">
                    <span className="font-semibold text-[#A8763F] block mb-1">3. First Pass Scoring</span>
                    <p className="text-[#58524A]">{lead.scoring?.reasoning || 'Evaluated 100-point sales rubric.'}</p>
                  </div>
                  <div className="p-3 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0]">
                    <span className="font-semibold text-[#7A6683] block mb-1">4. Arbiter Audit</span>
                    <p className="text-[#58524A]">{lead.arbiter?.reasoning || 'Independent second opinion verified.'}</p>
                  </div>
                </div>
              </div>
              <div className="bg-white border border-[#E6E0D4] rounded-2xl p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[13px] text-[#2C2924]">Evidence Classification</span>
                  <span className="text-[10.5px] text-[#8C8478]">Fact · Inference · Hypothesis</span>
                </div>
                {(lead.enrichment?.evidence || []).length === 0 ? (
                  <p className="text-[12px] text-[#8C8478]">No structured evidence records are available for this lead.</p>
                ) : (
                  <div className="space-y-2">
                    {(lead.enrichment?.evidence || []).map((item, index) => (
                      <div key={index} className="p-2.5 bg-[#FAF8F4] rounded-lg border border-[#F0EBE0] text-[11.5px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[#2C2924]">{item.claim}</span>
                          <span className="px-1.5 py-0.5 rounded bg-white border border-[#E6E0D4] text-[#5C7690] whitespace-nowrap">{(item.claimType || 'observed_fact').replace('_', ' ')}</span>
                        </div>
                        <p className="text-[#58524A] mt-1">{item.evidence}</p>
                        <p className="text-[#8C8478] mt-1">Source: {item.source} · Confidence: {item.confidence}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Gap 7 Fix: Sticky Arbiter Disagreement Banner at the Decision Point */}
        {lead.arbiter && !lead.arbiter.agrees && (
          <div className="px-6 py-2.5 bg-[#FAF5FF] border-t border-[#E9D5FF] flex items-center justify-between gap-3 text-[12px] text-[#6B21A8]">
            <div className="flex items-center gap-2">
              <Scale className="h-4 w-4 text-[#7E22CE] shrink-0" />
              <span>
                <strong className="font-semibold text-[#581C87]">Arbiter Overruled Scoring:</strong> Adjusted from{' '}
                <span className="line-through text-[#A855F7]">{lead.scoring?.score}</span> to{' '}
                <strong className="font-bold text-[#7E22CE]">{lead.arbiter.adjustedScore ?? lead.finalScore} pts</strong>.
                Reason: "{lead.arbiter.reasoning}"
              </span>
            </div>
            {lead.arbiter.flags && lead.arbiter.flags.length > 0 && (
              <span className="hidden md:inline text-[10.5px] px-2 py-0.5 rounded-full bg-[#F3E8FF] border border-[#DDD6FE] text-[#7E22CE]">
                {lead.arbiter.flags.join(', ')}
              </span>
            )}
          </div>
        )}

        {/* Modal Footer Controls */}
        <div className="px-6 py-4 border-t border-[#F0EBE0] flex items-center justify-between bg-[#FAF8F4] flex-wrap gap-2">
          <div className="text-[12px] text-[#8C8478]">
            Lead ID: <span className="font-mono text-[#58524A]">{lead.id}</span>
          </div>

          <div className="flex items-center gap-2">
            {lead.status === 'awaiting_approval' && (
              <>
                <input value={rejectionReason} onChange={(e) => setRejectionReason(e.target.value)} placeholder="Optional rejection reason" className="w-44 px-2.5 py-1.5 rounded-lg border border-[#E6E0D4] text-[11px]" />
                <button
                  onClick={() => {
                    onReject(lead.id, reviewId, rejectionReason);
                    onClose();
                  }}
                  className="px-4 py-1.5 rounded-full text-[12px] font-medium text-[#A85F4F] bg-[#F5E9E5] hover:bg-[#efdcd6] transition-colors"
                >
                  Pass on Lead
                </button>
                <button
                  onClick={() => {
                    if (!isSynthetic) {
                      onApprove(lead.id, reviewId);
                      onClose();
                    }
                  }}
                  disabled={isSynthetic}
                  className={`px-5 py-1.5 rounded-full text-[12px] font-medium transition-colors ${
                    isSynthetic
                      ? 'bg-[#F4F1EA] text-[#B3AA9C] cursor-not-allowed'
                      : 'bg-[#5B7F63] hover:bg-[#4B6B53] text-white'
                  }`}
                >
                  Approve Outreach
                </button>
              </>
            )}

            {lead.status === 'approved' && (
              <button
                onClick={() => {
                  if (!isSynthetic) {
                    onSend(lead.id);
                    onClose();
                  }
                }}
                disabled={isSynthetic || (lead.draft?.channel === 'email' && !emailDispatchEnabled)}
                className="px-5 py-1.5 rounded-full text-[12px] font-medium bg-[#5C7690] hover:bg-[#48637F] text-white flex items-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Send className="h-3.5 w-3.5" />
                Send Outreach Message
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
