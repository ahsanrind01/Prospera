import React, { useState, useEffect } from 'react';
import {
  X,
  Sparkles,
  Copy,
  Edit2,
  Send,
  Scale,
  ShieldAlert,
  Target,
  UserCheck,
  Zap,
  Check,
  Layers,
  Award,
  ChevronLeft,
  ChevronRight,
  Globe,
  Phone,
  Mail,
  MessageSquare,
  ShieldCheck,
  AlertTriangle,
  Clock,
  ExternalLink,
} from 'lucide-react';
import { LeadRecord, LeadStatus, LostReason, OutreachTouch, SalesPriority, LeadTruthClaim } from '../types';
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
  const [identityResolutionBusy, setIdentityResolutionBusy] = useState<string | null>(null);
  const [identityResolutionMessage, setIdentityResolutionMessage] = useState<string | null>(null);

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
  const [overrideScore, setOverrideScore] = useState(String(lead.finalScore ?? lead.scoring?.score ?? ''));
  const [outcomeSavedAlert, setOutcomeSavedAlert] = useState(false);
  const [truthClaims, setTruthClaims] = useState<LeadTruthClaim[]>([]);
  const [truthLoading, setTruthLoading] = useState(false);
  const [reviewPacket, setReviewPacket] = useState<any | null>(null);
  const [reviewPacketError, setReviewPacketError] = useState<string | null>(null);

  const resolveIdentity = async (identityId: string, resolution: 'confirmed_duplicate' | 'confirmed_distinct') => {
    setIdentityResolutionBusy(identityId);
    setIdentityResolutionMessage(null);
    try {
      const response = await fetch(`/api/lead-identities/${identityId}/resolve`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resolution, reason: `Reviewed from ${lead.raw.name} detail view.` }),
      });
      if (!response.ok) throw new Error('Identity resolution was not saved.');
      setIdentityResolutionMessage(resolution === 'confirmed_duplicate' ? 'Marked as a duplicate.' : 'Marked as a distinct business.');
      setReviewPacket((current: any) => current ? { ...current, identityCandidates: (current.identityCandidates || []).map((candidate: any) => candidate.id === identityId ? { ...candidate, duplicateResolution: resolution } : candidate) } : current);
    } catch (error) {
      setIdentityResolutionMessage(error instanceof Error ? error.message : 'Identity resolution failed.');
    } finally {
      setIdentityResolutionBusy(null);
    }
  };
  const [outreachControl, setOutreachControl] = useState<any | null>(null);
  const [consentSource, setConsentSource] = useState('operator_ui');
  const [controlBusy, setControlBusy] = useState(false);

  const contactForChannel = (channel: 'email' | 'whatsapp') =>
    channel === 'email' ? lead.enrichment?.detectedEmail || '' : lead.raw?.phone || '';

  const refreshOutreachControl = async (channel: 'email' | 'whatsapp') => {
    const contact = contactForChannel(channel);
    if (!contact) { setOutreachControl(null); return; }
    try {
      const response = await fetch(`/api/outreach/control?channel=${channel}&contact=${encodeURIComponent(contact)}`);
      if (response.ok) setOutreachControl((await response.json()).control || null);
    } catch { /* keep visible */ }
  };

  const recordConsent = async () => {
    const channel = draftChannel;
    const contact = contactForChannel(channel);
    if (!contact) return;
    setControlBusy(true);
    try {
      const response = await fetch('/api/outreach/consent', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel, contact, source: consentSource || 'operator_ui' }) });
      if (response.ok) setOutreachControl((await response.json()).control);
    } finally { setControlBusy(false); }
  };

  const suppressContact = async () => {
    const channel = draftChannel;
    const contact = contactForChannel(channel);
    if (!contact) return;
    setControlBusy(true);
    try {
      const response = await fetch('/api/outreach/opt-out', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel, contact, reason: 'Suppressed from lead review' }) });
      if (response.ok) setOutreachControl((await response.json()).control);
    } finally { setControlBusy(false); }
  };

  useEffect(() => {
    setTruthLoading(true);
    setReviewPacket(null);
    setReviewPacketError(null);
    fetch(`/api/leads/${lead.id}/review-packet`)
      .then(async (response) => {
        if (!response.ok) {
          let detail = '';
          try { detail = (await response.json())?.error || ''; } catch { /* preserve status */ }
          throw new Error(detail || `Review details could not be loaded (${response.status}).`);
        }
        return response.json();
      })
      .then((packet) => {
        setReviewPacket(packet);
        setTruthClaims(packet?.truthClaims || []);
      })
      .catch((error) => {
        setReviewPacketError(error instanceof Error ? error.message : 'Review details could not be loaded.');
        return fetch(`/api/leads/${lead.id}/truth`).then((response) => response.ok ? response.json() : null).then((payload) => setTruthClaims(payload?.claims || [])).catch(() => setTruthClaims([]));
      })
      .finally(() => setTruthLoading(false));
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
    setOverrideScore(String(lead.finalScore ?? lead.scoring?.score ?? ''));
    setRejectionReason('');
    setEmailDispatchEnabled(false);
    void refreshOutreachControl(lead.draft?.channel || 'email');
  }, [lead]);

  useEffect(() => { void refreshOutreachControl(draftChannel); }, [draftChannel, lead.id]);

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
    try {
      const mainMsg = sequence.touch1.message || '';
      const mainSub = sequence.touch1.subject || null;
      await onSaveDraft(lead.id, mainMsg, mainSub, draftChannel, sequence);
      setIsEditingDraft(false);
    } finally {
      setSavingDraft(false);
    }
  };

  const handleSaveOutcome = async () => {
    if (!onUpdateOutcome) return;
    setSavingOutcome(true);
    try {
      await onUpdateOutcome(lead.id, outcomeStatus, outcomeStatus === 'lost' ? lostReason : undefined, outcomeNotes);
      setOutcomeSavedAlert(true);
      setTimeout(() => setOutcomeSavedAlert(false), 2500);
    } finally {
      setSavingOutcome(false);
    }
  };

  const finalScore = lead.finalScore ?? lead.scoring?.score ?? null;
  const priority: SalesPriority = lead.priority || lead.scoring?.priority || 'P3';
  const confidence = lead.scoring?.evidenceConfidence ?? null;
  const hasDisagreement = lead.arbiter && !lead.arbiter.agrees;
  const isSynthetic = Boolean(lead.raw?.isSynthetic || lead.isSynthetic);
  const industryProfile = getIndustryProfile(lead.raw?.category || lead.scoring?.industryProfile || '');
  const listedWebsite = lead.raw?.website || '';
  const isThirdPartyOrderingPage = /orderexperience\.net|square(site|up)\.com|toasttab\.com|clover\.com|chownow\.com|doordash\.com|ubereats\.com|grubhub\.com|resy\.com|opentable\.com/i.test(listedWebsite);
  const ownedWebsiteLabel = !listedWebsite ? 'Not listed' : isThirdPartyOrderingPage ? 'Not verified' : 'Listed';
  const sslLabel = lead.enrichment?.sslStatus === 'https' ? 'Yes' : lead.enrichment?.sslStatus === 'http_only' ? 'No' : 'Unknown';
  const mobileLabel = lead.enrichment?.mobileDetectionStatus === 'responsive' || lead.enrichment?.mobileOptimizedHint === true
    ? 'Yes'
    : lead.enrichment?.mobileDetectionStatus === 'not_detected' ? 'Not detected' : 'Unknown';
  const orderingLabel = lead.enrichment?.bookingDetectionStatus === 'present' || lead.enrichment?.hasBookingOrPayment === true
    ? 'Detected'
    : lead.enrichment?.bookingDetectionStatus === 'not_detected' ? 'Not detected'
    : lead.enrichment?.detectedEcommercePlatform ? 'Provider detected' : 'Unknown';
  const cleanArbiterReason = (reason?: string) => {
    if (!reason || /\bwait\b|blind was/i.test(reason)) return 'The independent review adjusted the score after checking the evidence and category fit.';
    return reason;
  };
  const claimLabel = (predicate: string) => ({
    official_website: isThirdPartyOrderingPage ? 'Ordering page' : 'Website',
    website_existence: 'Website availability',
    website_quality: 'Website quality',
    website_audit_score: 'Website check score',
    business_name: 'Business name',
    business_address: 'Address',
    phone_number: 'Phone',
    business_category: 'Category',
    commercial_eligibility: 'Qualification',
  } as Record<string, string>)[predicate] || predicate.replace(/_/g, ' ');
  const sourceLabel = (source?: string) => ({ directory: 'Directory', website: 'Website', operator: 'Review', social: 'Social' } as Record<string, string>)[source || ''] || source || 'Source';

  // Top Evidence-Backed Reasons
  const topReasons: string[] = [];
  if (lead.buyerIntelligence?.buyingTriggers && lead.buyerIntelligence.buyingTriggers.length > 0) {
    topReasons.push(`Buying Trigger: ${lead.buyerIntelligence.buyingTriggers[0].replace(/_/g, ' ')}`);
  }
  if (lead.enrichment?.commercialGaps && lead.enrichment.commercialGaps.length > 0) {
    topReasons.push(lead.enrichment.commercialGaps[0]);
  } else if (!lead.enrichment?.hasWebsite) {
    topReasons.push('Zero website presence despite verified customer demand and local ratings');
  } else if (lead.enrichment?.sslStatus === 'http_only') {
    topReasons.push('Insecure HTTP-only website causing browser security warnings and lead loss');
  }
  if (lead.raw.userRatingsTotal && lead.raw.userRatingsTotal >= 10) {
    topReasons.push(`Reputation proof: ${lead.raw.rating || 4.5}★ rating across ${lead.raw.userRatingsTotal} customer reviews`);
  } else if (lead.buyerIntelligence?.likelyDecisionMakerRole) {
    topReasons.push(`Direct buyer pathway: ${lead.buyerIntelligence.likelyDecisionMakerRole} (${lead.buyerIntelligence.decisionMakerConfidence}% confidence)`);
  }

  return (
    <div
      role="presentation"
      className="fixed inset-0 z-50 overflow-y-auto bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
      id="lead-detail-modal"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="lead-detail-title"
        className="bg-[#FAFAF8] dark:bg-[#12171f] border border-[#E6E0D4] dark:border-[#30363d] rounded-3xl w-full max-w-6xl h-[88vh] flex flex-col shadow-2xl overflow-hidden relative text-[#2C2924] dark:text-[#f0f6fc]"
      >
        {/* ============================================================
            1. MODAL HEADER BAR
            ============================================================ */}
        <div className="px-6 py-4 border-b border-[#EAE4D9] dark:border-[#30363d] bg-white dark:bg-[#161b22] flex flex-col gap-3 shrink-0">
          {/* Top Row: Business Identity + Key Badges + Controls */}
          <div className="flex items-center justify-between gap-4 flex-wrap">
            {/* Left: Avatar + Title & Location */}
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <div className="h-10 w-10 shrink-0 rounded-2xl bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.18)] border border-[#CDDCC9] dark:border-[rgba(46,160,67,0.35)] flex items-center justify-center text-[#5B7F63] dark:text-[#7ee787]">
                <Sparkles className="h-5 w-5" strokeWidth={1.75} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2.5 flex-wrap">
                  <h2 id="lead-detail-title" className="text-[18px] font-serif font-semibold text-[#2C2924] dark:text-[#f0f6fc] truncate">
                    {lead.raw.name}
                  </h2>
                  <span
                    className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full shrink-0 ${
                      priority === 'P1'
                        ? 'bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.18)] text-[#4B6B53] dark:text-[#7ee787] border border-[#CDDCC9] dark:border-[rgba(46,160,67,0.35)]'
                        : priority === 'P2'
                        ? 'bg-[#E9EEF2] dark:bg-[rgba(88,166,255,0.18)] text-[#5C7690] dark:text-[#79c0ff] border border-[#CAD8E2] dark:border-[rgba(88,166,255,0.35)]'
                        : priority === 'P3'
                        ? 'bg-[#F6ECDC] dark:bg-[rgba(210,153,34,0.18)] text-[#A8763F] dark:text-[#f0883e] border border-[#E6D3B2] dark:border-[rgba(210,153,34,0.35)]'
                        : 'bg-[#F4F1EA] dark:bg-[#21262d] text-[#8C8478] dark:text-[#8b949e] border border-[#E6E0D4] dark:border-[#30363d]'
                    }`}
                  >
                    {priority} · {priority === 'P1' ? 'Highest' : priority === 'P2' ? 'Strong' : priority === 'P3' ? 'Nurture' : 'Low'}
                  </span>
                  <span className="text-[11.5px] font-semibold px-2.5 py-0.5 rounded-full bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] text-[#2C2924] dark:text-[#f0f6fc] shrink-0">
                    {finalScore == null ? '—' : `${finalScore}/100`}
                  </span>
                  <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] text-[#58524A] dark:text-[#c9d1d9] capitalize shrink-0">
                    {lead.status.replace('_', ' ')}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-[12px] text-[#8C8478] dark:text-[#8b949e] mt-0.5 flex-wrap">
                  <span className="truncate">{lead.raw.category || 'Local Business'}</span>
                  <span>·</span>
                  <span className="truncate">{lead.raw.city || lead.raw.address}</span>
                  {lead.raw.commercialEligibility && (
                    <>
                      <span>·</span>
                      <span className={`font-medium ${
                        lead.raw.commercialEligibility === 'eligible' ? 'text-[#5B7F63] dark:text-[#7ee787]' : 'text-[#A8763F] dark:text-[#f0883e]'
                      }`}>
                        {lead.raw.commercialEligibility === 'eligible' ? 'Qualified' : lead.raw.commercialEligibility.replace('_', ' ')}
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Right: Queue Navigator & Close */}
            <div className="flex items-center gap-2 shrink-0">
              {leadsQueue.length > 0 && (
                <div className="flex items-center gap-1 bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] rounded-full px-2 py-0.5 text-[11.5px] text-[#58524A] dark:text-[#c9d1d9]">
                  <button
                    onClick={handlePrev}
                    disabled={!hasPrev}
                    className={`p-1 rounded-full hover:bg-white dark:hover:bg-[#30363d] transition-colors ${
                      !hasPrev ? 'opacity-30 cursor-not-allowed' : 'text-[#2C2924] dark:text-[#f0f6fc] cursor-pointer'
                    }`}
                    title="Previous lead (← or K)"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <span className="px-1 text-[11px] font-mono">
                    Lead {currentIndex + 1} of {leadsQueue.length}
                  </span>
                  <button
                    onClick={handleNext}
                    disabled={!hasNext}
                    className={`p-1 rounded-full hover:bg-white dark:hover:bg-[#30363d] transition-colors ${
                      !hasNext ? 'opacity-30 cursor-not-allowed' : 'text-[#2C2924] dark:text-[#f0f6fc] cursor-pointer'
                    }`}
                    title="Next lead (→ or J)"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              <button
                onClick={onClose}
                className="h-8 w-8 rounded-full border border-[#E6E0D4] dark:border-[#30363d] flex items-center justify-center text-[#8C8478] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc] hover:bg-[#FAF8F4] dark:hover:bg-[#21262d] transition-colors cursor-pointer"
                title="Close (Esc)"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Bottom Row: Tab Navigation Bar */}
          <div className="flex items-center justify-between border-t border-[#F0EBE0] dark:border-[#30363d] pt-2.5 flex-wrap gap-2">
            <div className="flex bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] rounded-xl p-0.5 text-[12px]">
              <button
                onClick={() => setActiveTab('cockpit')}
                className={`px-4 py-1.5 rounded-lg transition-all font-medium cursor-pointer ${
                  activeTab === 'cockpit'
                    ? 'bg-white dark:bg-[#30363d] shadow-xs text-[#2C2924] dark:text-[#f0f6fc]'
                    : 'text-[#8C8478] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc]'
                }`}
              >
                Overview
              </button>
              <button
                onClick={() => setActiveTab('draft')}
                className={`px-4 py-1.5 rounded-lg transition-all font-medium flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'draft'
                    ? 'bg-white dark:bg-[#30363d] shadow-xs text-[#2C2924] dark:text-[#f0f6fc]'
                    : 'text-[#8C8478] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc]'
                }`}
              >
                <span>Outreach draft</span>
                {lead.draft && <span className="h-1.5 w-1.5 rounded-full bg-[#5B7F63] dark:bg-[#3fb950]" />}
              </button>
              <button
                onClick={() => setActiveTab('trace')}
                className={`px-4 py-1.5 rounded-lg transition-all font-medium cursor-pointer ${
                  activeTab === 'trace'
                    ? 'bg-white dark:bg-[#30363d] shadow-xs text-[#2C2924] dark:text-[#f0f6fc]'
                    : 'text-[#8C8478] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc]'
                }`}
              >
                Activity &amp; evidence
              </button>
            </div>

            {hasDisagreement && (
              <div className="flex items-center gap-1.5 text-[11.5px] px-2.5 py-1 rounded-lg bg-[#EFE9F0] dark:bg-[rgba(187,128,247,0.18)] text-[#7A6683] dark:text-[#d2a8ff] border border-[#D9CADD] dark:border-[rgba(187,128,247,0.35)]">
                <Scale className="h-3.5 w-3.5" />
                <span>Review changed the score from {lead.scoring?.score ?? '—'} to {finalScore ?? '—'}</span>
              </div>
            )}
          </div>
        </div>

        {/* ============================================================
            2. SCROLLABLE BODY CONTENT
            ============================================================ */}
        <div className="p-6 overflow-y-auto flex-1 space-y-6 custom-scrollbar">
          {/* TAB 1: SALES COCKPIT (Balanced 2-Column Responsive Layout) */}
          {activeTab === 'cockpit' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* LEFT COLUMN: Core Proposition & Sales Angles (7 cols on desktop) */}
              <div className="lg:col-span-7 space-y-5">
                {/* 1. Strongest Sales Angle & Service Package */}
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3.5">
                  <div className="flex items-center gap-2 text-[#5B7F63] dark:text-[#7ee787] font-semibold text-[12px] uppercase tracking-wider">
                    <Zap className="h-4 w-4 text-[#A8763F] dark:text-[#f0883e] shrink-0" />
                    <span>Best opening</span>
                  </div>
                  <div className="p-3.5 rounded-xl bg-[#F6ECDC]/50 dark:bg-[rgba(210,153,34,0.12)] border border-[#E6D3B2] dark:border-[rgba(210,153,34,0.3)] text-[13.5px] font-medium text-[#2C2924] dark:text-[#f0f6fc] leading-relaxed break-words">
                    "{lead.enrichment?.commercialGaps?.[0] || lead.enrichment?.conversionGaps?.[0] || lead.buyerIntelligence?.strongestSalesAngle || lead.enrichment?.summary || 'Review the current digital journey for missed customer enquiries.'}"
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div className="p-3 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] space-y-1">
                      <span className="text-[10.5px] font-semibold text-[#8C8478] dark:text-[#8b949e] uppercase block">
                        Suggested service
                      </span>
                      <span className="text-[12.5px] font-medium text-[#2C2924] dark:text-[#f0f6fc] block break-words">
                        {lead.buyerIntelligence?.likelyServiceType || 'Modern Conversion Landing Page + WhatsApp Booking Funnel'}
                      </span>
                    </div>
                    <div className="p-3 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] space-y-1">
                      <span className="text-[10.5px] font-semibold text-[#8C8478] dark:text-[#8b949e] uppercase block">
                        Main opportunity
                      </span>
                      <span className="text-[12.5px] text-[#58524A] dark:text-[#c9d1d9] block break-words">
                        {lead.buyerIntelligence?.commercialProblems?.[0] || 'Lack of automated lead capture resulting in lost customer inquiries.'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* 2. Why This Lead (Top Evidence Signals) */}
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-[#2E4A35] dark:text-[#7ee787] font-semibold text-[12px] uppercase tracking-wider">
                      <Target className="h-4 w-4 shrink-0" />
                      <span>Why This Lead (Top Evidence Signals)</span>
                    </div>
                    <span className="text-[11px] font-medium text-[#5B7F63] dark:text-[#7ee787]">
                      {confidence == null ? 'Data support: unavailable' : `${confidence}% data support (uncalibrated)`}
                    </span>
                  </div>

                  <div className="space-y-2">
                    {topReasons.map((reason, idx) => (
                      <div key={idx} className="p-2.5 rounded-xl bg-[#F2F6F3] dark:bg-[rgba(46,160,67,0.12)] border border-[#CDDCC9] dark:border-[rgba(46,160,67,0.3)] flex items-start gap-2.5 text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc]">
                        <span className="text-[#3D6B4E] dark:text-[#7ee787] font-bold mt-0.5 shrink-0">•</span>
                        <span className="break-words leading-relaxed">{reason}</span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* 3. 100-Point Scoring Model Breakdown */}
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <span className="text-[11.5px] font-semibold uppercase tracking-wider text-[#8C8478] dark:text-[#8b949e] block">
                      Score breakdown
                    </span>
                    {industryProfile && (
                      <span className="px-2.5 py-0.5 rounded-full bg-[#F6ECDC] dark:bg-[rgba(210,153,34,0.18)] text-[#A8763F] dark:text-[#f0883e] border border-[#E6D3B2] dark:border-[rgba(210,153,34,0.35)] text-[10.5px] font-medium flex items-center gap-1">
                        <Sparkles className="h-3 w-3" />
                        <span>{industryProfile.categoryKeywords[0]} rubric · avg deal: {industryProfile.avgDealSize}</span>
                      </span>
                    )}
                  </div>
                  {industryProfile && (
                    <p className="text-[10.5px] text-[#8C8478] dark:text-[#8b949e]">
                      Weighted total: need ×{industryProfile.weights.need}, viability ×{industryProfile.weights.viability}, contact ×{industryProfile.weights.reachability}, fit ×{industryProfile.weights.fit}, timing ×{industryProfile.weights.timing}. Dimension values below are raw scores.
                    </p>
                  )}

                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
                    <div className="p-2 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] text-center">
                      <span className="text-[9.5px] text-[#8C8478] dark:text-[#8b949e] block truncate">Website opportunity</span>
                      <span className="text-[13px] font-bold text-[#A8763F] dark:text-[#f0883e]">
                        {lead.scoring?.websiteOpportunityScore ?? '—'}/25
                      </span>
                    </div>
                    <div className="p-2 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] text-center">
                      <span className="text-[9.5px] text-[#8C8478] dark:text-[#8b949e] block truncate">Business value</span>
                      <span className="text-[13px] font-bold text-[#5B7F63] dark:text-[#7ee787]">
                        {lead.scoring?.commercialValueScore ?? '—'}/20
                      </span>
                    </div>
                    <div className="p-2 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] text-center">
                      <span className="text-[9.5px] text-[#8C8478] dark:text-[#8b949e] block truncate">Budget potential</span>
                      <span className="text-[13px] font-bold text-[#5C7690] dark:text-[#79c0ff]">
                        {lead.scoring?.abilityToPayScore ?? '—'}/15
                      </span>
                    </div>
                    <div className="p-2 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] text-center">
                      <span className="text-[9.5px] text-[#8C8478] dark:text-[#8b949e] block truncate">Timing</span>
                      <span className="text-[13px] font-bold text-[#A85F4F] dark:text-[#ff7b72]">
                        {lead.scoring?.buyingIntentTimingScore ?? '—'}/15
                      </span>
                    </div>
                    <div className="p-2 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] text-center">
                      <span className="text-[9.5px] text-[#8C8478] dark:text-[#8b949e] block truncate">Contact path</span>
                      <span className="text-[13px] font-bold text-[#2C2924] dark:text-[#f0f6fc]">
                        {lead.scoring?.directReachabilityScore ?? '—'}/10
                      </span>
                    </div>
                    <div className="p-2 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] text-center">
                      <span className="text-[9.5px] text-[#8C8478] dark:text-[#8b949e] block truncate">Decision-maker access</span>
                      <span className="text-[13px] font-bold text-[#3B7A8C] dark:text-[#79c0ff]">
                        {lead.scoring?.decisionMakerAccessScore ?? '—'}/10
                      </span>
                    </div>
                    <div className="p-2 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] text-center">
                      <span className="text-[9.5px] text-[#8C8478] dark:text-[#8b949e] block truncate">Service Fit</span>
                      <span className="text-[13px] font-bold text-[#7A6683] dark:text-[#d2a8ff]">
                        {lead.scoring?.serviceFitScore ?? '—'}/5
                      </span>
                    </div>
                  </div>

                  {lead.scoring?.breakdown && (
                    <div className="pt-3 border-t border-[#F0EBE0] dark:border-[#30363d] space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8C8478] dark:text-[#8b949e]">Why each score was assigned</span>
                        <span className="text-[10px] text-[#8C8478] dark:text-[#8b949e]">Evidence support, not certainty</span>
                      </div>
                      <div className="space-y-2">
                        {Object.entries(lead.scoring.breakdown).map(([key, detail]) => {
                          const dimension = detail as { score: number; max: number; reasoning?: string; evidence?: string[]; confidence?: string };
                          const label = key.replace(/([A-Z])/g, ' $1').replace(/^./, (value) => value.toUpperCase());
                          return (
                            <details key={key} className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] p-2.5">
                              <summary className="cursor-pointer list-none flex items-center justify-between gap-3 text-[11.5px]">
                                <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc]">{label}</span>
                                <span className="text-[#8C8478] dark:text-[#8b949e]">{dimension.score ?? '—'}/{dimension.max ?? '—'} · {dimension.confidence || 'unknown'} support</span>
                              </summary>
                              <div className="pt-2 mt-2 border-t border-[#EAE4D9] dark:border-[#30363d] space-y-1.5 text-[11px] text-[#58524A] dark:text-[#c9d1d9]">
                                <p>{dimension.reasoning || 'No explanation was recorded.'}</p>
                                {(dimension.evidence || []).length > 0 && (
                                  <ul className="list-disc pl-4 space-y-1">
                                    {(dimension.evidence || []).slice(0, 4).map((item, index) => <li key={index}>{item}</li>)}
                                  </ul>
                                )}
                              </div>
                            </details>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {/* 4. Likely Objections & Rebuttals */}
                {lead.buyerIntelligence?.likelyObjections && lead.buyerIntelligence.likelyObjections.length > 0 && (
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                    <span className="font-semibold text-[11.5px] text-[#8C8478] dark:text-[#8b949e] uppercase tracking-wider block">
                      Likely objections
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {lead.buyerIntelligence.likelyObjections.slice(0, 2).map((obj, idx) => (
                        <div key={idx} className="p-3.5 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] space-y-1.5">
                          <p className="text-[12px] font-medium text-[#A85F4F] dark:text-[#ff7b72] break-words">
                            <span className="font-semibold">Objection:</span> "{obj}"
                          </p>
                          {lead.buyerIntelligence?.objectionResponses?.[idx] && (
                            <p className="text-[12px] text-[#4B6B53] dark:text-[#7ee787] leading-relaxed break-words">
                              <span className="font-semibold">Rebuttal:</span> "{lead.buyerIntelligence.objectionResponses[idx]}"
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* RIGHT COLUMN: Dossier, Audit & Review Gate (5 cols on desktop) */}
              <div className="lg:col-span-5 space-y-5">
                {/* A. Decision Maker & Contact Reachability */}
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3.5">
                  <div className="flex items-center justify-between pb-2 border-b border-[#F0EBE0] dark:border-[#30363d]">
                    <div className="flex items-center gap-2 text-[#5C7690] dark:text-[#79c0ff] font-semibold text-[12px] uppercase tracking-wider">
                      <UserCheck className="h-4 w-4" />
                      <span>Decision Maker</span>
                    </div>
                    <span className="text-[11px] font-semibold text-[#5C7690] dark:text-[#79c0ff]">
                      {lead.buyerIntelligence?.decisionMakerConfidence == null ? 'Not verified' : `${lead.buyerIntelligence.decisionMakerConfidence}% inferred`}
                    </span>
                  </div>

                  <div>
                    <span className="text-[14.5px] font-semibold text-[#2C2924] dark:text-[#f0f6fc] capitalize block">
                      {lead.buyerIntelligence?.likelyDecisionMakerRole || 'Not identified'}
                    </span>
                    <p className="text-[11.5px] text-[#8C8478] dark:text-[#8b949e] mt-1 italic break-words">
                      {lead.buyerIntelligence?.decisionMakerEvidence?.[0] || 'No decision-maker evidence was recorded.'}
                    </p>
                  </div>

                  <div className="pt-2 border-t border-[#F0EBE0] dark:border-[#30363d] space-y-2 text-[12px]">
                    <div className="flex items-center justify-between">
                      <span className="text-[#8C8478] dark:text-[#8b949e] flex items-center gap-1.5">
                        <Phone className="h-3.5 w-3.5" /> Phone / WhatsApp:
                      </span>
                      <span className="font-medium text-[#2C2924] dark:text-[#f0f6fc]">{lead.raw?.phone || 'Not listed'}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[#8C8478] dark:text-[#8b949e] flex items-center gap-1.5">
                        <Mail className="h-3.5 w-3.5" /> Email:
                      </span>
                      <span className="font-medium text-[#2C2924] dark:text-[#f0f6fc] truncate max-w-[160px]">{lead.enrichment?.detectedEmail || 'Unverified'}</span>
                    </div>
                  </div>
                </div>

                {lead.buyerIntelligence && (
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3.5">
                    <div className="flex items-center gap-2 text-[#A8763F] dark:text-[#f0883e] font-semibold text-[12px] uppercase tracking-wider">
                      <Target className="h-4 w-4" />
                      <span>Buying signals</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-[11.5px]">
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Commercial potential</span><strong className="capitalize">{lead.buyerIntelligence.estimatedCommercialPotential || 'Unknown'}</strong></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Urgency</span><strong className="capitalize">{lead.buyerIntelligence.urgency || 'Unknown'}</strong></div>
                    </div>
                    {lead.buyerIntelligence.buyingTriggerStrength && (
                      <p className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">Trigger strength: <strong className="text-[#2C2924] dark:text-[#f0f6fc] capitalize">{lead.buyerIntelligence.buyingTriggerStrength.level}</strong> ({lead.buyerIntelligence.buyingTriggerStrength.score}/10)</p>
                    )}
                    {(lead.buyerIntelligence.buyingTriggers || []).length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {lead.buyerIntelligence.buyingTriggers.slice(0, 8).map((trigger) => <span key={trigger} className="px-2 py-1 rounded-lg bg-[#F6ECDC] dark:bg-[rgba(210,153,34,0.12)] text-[#8A6427] dark:text-[#f2cc60] border border-[#E6D3B2] dark:border-[rgba(210,153,34,0.3)] text-[10.5px]">{trigger.replace(/_/g, ' ')}</span>)}
                      </div>
                    ) : <p className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">No verified buying triggers recorded.</p>}
                  </div>
                )}

                {/* B. Manual Review Checks */}
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3.5">
                  <div className="flex items-center justify-between pb-2 border-b border-[#F0EBE0] dark:border-[#30363d]">
                    <span className="font-semibold text-[12px] uppercase tracking-wider text-[#58524A] dark:text-[#c9d1d9]">Review checks</span>
                    {reviewPacketError && <span className="text-[10.5px] text-[#A85F4F] dark:text-[#ff7b72]">Details unavailable</span>}
                  </div>
                  {reviewPacket?.reviewChecks ? (
                    <div className="grid grid-cols-2 gap-2 text-[11.5px]">
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Identity</span><strong className="capitalize">{reviewPacket.reviewChecks.identity?.status || 'Unknown'}</strong></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Location</span><strong className="capitalize">{reviewPacket.reviewChecks.geography}</strong></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Category</span><strong className="capitalize">{reviewPacket.reviewChecks.category}</strong></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Qualification</span><strong className="capitalize">{reviewPacket.reviewChecks.eligibility.status}{reviewPacket.reviewChecks.eligibility.confidence != null ? ` · ${reviewPacket.reviewChecks.eligibility.confidence}%` : ''}</strong></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Phone</span><strong className="capitalize">{reviewPacket.reviewChecks.contact.phoneVerification.replace(/_/g, ' ')}</strong></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Email</span><strong className="capitalize">{reviewPacket.reviewChecks.contact.emailVerification.replace(/_/g, ' ')}</strong></div>
                    </div>
                  ) : (
                    <p className="text-[11.5px] text-[#8C8478]">Loading evidence checks…</p>
                  )}
                  {reviewPacket?.identityCandidates?.length > 1 && (
                    <div className="rounded-xl border border-[#E7C98B] dark:border-[#6e561c] bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] p-3 space-y-2">
                      <p className="text-[11.5px] text-[#8A6427] dark:text-[#f2cc60]">Possible duplicate or branch match: {reviewPacket.identityCandidates.length} identity records found. Confirm the match before relying on this identity.</p>
                      {reviewPacket.identityCandidates.map((candidate: any) => (
                        <div key={candidate.id} className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="truncate text-[#58524A] dark:text-[#c9d1d9]">{candidate.normalizedName || candidate.id} · {candidate.city || 'location unknown'}{candidate.duplicateResolution ? ` · ${candidate.duplicateResolution.replace(/_/g, ' ')}` : ''}</span>
                          {!candidate.duplicateResolution && <span className="flex gap-1.5 shrink-0"><button type="button" disabled={identityResolutionBusy !== null} onClick={() => void resolveIdentity(candidate.id, 'confirmed_duplicate')} className="rounded-lg bg-[#A85F4F] px-2 py-1 text-white disabled:opacity-50">Duplicate</button><button type="button" disabled={identityResolutionBusy !== null} onClick={() => void resolveIdentity(candidate.id, 'confirmed_distinct')} className="rounded-lg bg-[#5B7F63] px-2 py-1 text-white disabled:opacity-50">Distinct</button></span>}
                        </div>
                      ))}
                      {identityResolutionMessage && <p className="text-[11px] text-[#5B7F63] dark:text-[#7ee787]">{identityResolutionMessage}</p>}
                    </div>
                  )}
                </div>

                {/* B. Digital Audit & Conversion Gaps */}
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3.5">
                  <div className="flex items-center justify-between pb-2 border-b border-[#F0EBE0] dark:border-[#30363d]">
                    <span className="font-semibold text-[12px] uppercase tracking-wider text-[#58524A] dark:text-[#c9d1d9]">
                      Website check
                    </span>
                    <span className="text-[11px] font-medium capitalize px-2 py-0.5 rounded-full bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d]">
                      Owned site: {ownedWebsiteLabel}
                    </span>
                    <span className="text-[11px] font-medium capitalize px-2 py-0.5 rounded-full bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d]">
                      Quality: {lead.enrichment?.websiteQuality || 'Unknown'}
                    </span>
                  </div>

                  {listedWebsite && (
                    <div className="text-[11.5px] text-[#8C8478] dark:text-[#8b949e] break-all">
                      {isThirdPartyOrderingPage ? 'Ordering page: ' : 'Website: '}
                      <a href={listedWebsite} target="_blank" rel="noreferrer" className="text-[#5C7690] dark:text-[#79c0ff] hover:underline">{listedWebsite}</a>
                    </div>
                  )}
                  {lead.enrichment?.websiteCrawl && (
                    <div className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] p-3 space-y-2 text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc]">Audit coverage</span>
                        <span className="capitalize text-[#5C7690] dark:text-[#79c0ff]">{lead.enrichment.websiteCrawl.status}</span>
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-[#58524A] dark:text-[#c9d1d9]">
                        <span>Provider: {lead.enrichment.websiteCrawl.provider}</span>
                        <span>Pages checked: {lead.enrichment.websiteCrawl.pagesInspected}</span>
                      </div>
                      {lead.enrichment.websiteCrawl.reason && <p className="text-[#8C8478] dark:text-[#8b949e]">{lead.enrichment.websiteCrawl.reason}</p>}
                      {(lead.enrichment.websiteCrawl.pages || []).length > 0 && (
                        <div className="space-y-1 pt-1 border-t border-[#EAE4D9] dark:border-[#30363d]">
                          <span className="font-medium text-[#8C8478] dark:text-[#8b949e]">Pages inspected</span>
                          {(lead.enrichment.websiteCrawl.pages || []).slice(0, 6).map((page) => (
                            <div key={`${page.pageType}-${page.url}`} className="flex items-center justify-between gap-2 text-[#58524A] dark:text-[#c9d1d9]">
                              <span className="capitalize">{page.pageType}</span>
                              <a href={page.url} target="_blank" rel="noreferrer" className="truncate text-[#5C7690] dark:text-[#79c0ff] hover:underline">{page.url}</a>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  {(lead.enrichment?.externalWebsiteEvidence || []).length > 0 && (
                    <div className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] p-3 space-y-2 text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc]">External corroboration</span>
                        <span className="text-[#8C8478] dark:text-[#8b949e]">Tavily</span>
                      </div>
                      {lead.enrichment.externalWebsiteEvidence.slice(0, 5).map((evidence) => (
                        <div key={`${evidence.url}-${evidence.title}`} className="space-y-0.5 border-t border-[#EAE4D9] dark:border-[#30363d] pt-2 first:border-t-0 first:pt-0">
                          <div className="flex items-center justify-between gap-2"><a href={evidence.url} target="_blank" rel="noreferrer" className="font-medium text-[#5C7690] dark:text-[#79c0ff] hover:underline truncate">{evidence.title}</a><span className="capitalize text-[#8C8478] dark:text-[#8b949e]">{evidence.match.replace(/_/g, ' ')}</span></div>
                          <p className="text-[#8C8478] dark:text-[#8b949e] line-clamp-2">{evidence.snippet}</p>
                        </div>
                      ))}
                    </div>
                  )}
                  {lead.enrichment?.detectedEcommercePlatform && (
                    <div className="text-[11.5px] text-[#8C8478] dark:text-[#8b949e]">
                      Ordering provider: <span className="font-medium text-[#2C2924] dark:text-[#f0f6fc]">{lead.enrichment.detectedEcommercePlatform}</span>
                    </div>
                  )}

                  {(lead.enrichment?.socialAudit || lead.raw?.socialProfile || lead.raw?.socialDiscovery) && (
                    <div className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] p-3 space-y-1.5 text-[11.5px]">
                      <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc]">Social evidence</span>
                      <div className="grid grid-cols-2 gap-2 text-[#58524A] dark:text-[#c9d1d9]">
                        <span>Handle: {lead.enrichment?.socialAudit?.handle || lead.raw?.socialProfile?.handle || lead.raw?.socialDiscovery?.instagramHandle || 'Not found'}</span>
                        <span>Followers: {lead.enrichment?.socialAudit?.followerCount ?? lead.raw?.socialProfile?.followerCount ?? 'Not scraped'}</span>
                        <span>Identity: {lead.enrichment?.socialAudit?.identityStatus || lead.raw?.socialProfile?.identityStatus || 'Unknown'}</span>
                        <span>Verified: {lead.enrichment?.socialAudit?.profileVerified == null ? 'Unknown' : lead.enrichment.socialAudit.profileVerified ? 'Yes' : 'No'}</span>
                      </div>
                      {lead.enrichment?.socialAudit?.bio && <p className="text-[#8C8478] dark:text-[#8b949e] break-words">Bio: {lead.enrichment.socialAudit.bio}</p>}
                    </div>
                  )}

                  {/* Badges Grid */}
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    <span className="px-2.5 py-1 rounded-lg bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] text-[#58524A] dark:text-[#c9d1d9]">
                      SSL: {sslLabel}
                    </span>
                    <span className="px-2.5 py-1 rounded-lg bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] text-[#58524A] dark:text-[#c9d1d9]">
                      Mobile: {mobileLabel}
                    </span>
                    <span className="px-2.5 py-1 rounded-lg bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] text-[#58524A] dark:text-[#c9d1d9]">
                      Ordering: {orderingLabel}
                    </span>
                    {lead.enrichment?.staleYearDetected && (
                      <span className="px-2.5 py-1 rounded-lg bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.18)] text-[#A85F4F] dark:text-[#ff7b72] border border-[#E7B8B0] dark:border-[rgba(248,81,73,0.35)]">
                        Stale Year: {lead.enrichment.staleYearDetected}
                      </span>
                    )}
                  </div>

                  {/* Signals preview */}
                  {lead.enrichment?.signals && lead.enrichment.signals.length > 0 && (
                    <div className="space-y-1.5 text-[12px] text-[#58524A] dark:text-[#c9d1d9] pt-1">
                      {lead.enrichment.signals.slice(0, 2).map((sig, idx) => (
                        <div key={idx} className="flex items-start gap-1.5">
                          <span className="text-[#5C7690] dark:text-[#79c0ff] mt-0.5 shrink-0">•</span>
                          <span className="line-clamp-2 break-words">{sig}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Website score summary */}
                  {lead.enrichment?.websiteAudit && (
                    <>
                    <div className="pt-2 border-t border-[#F0EBE0] dark:border-[#30363d] flex items-center justify-between text-[12px]">
                      <span className="text-[#8C8478] dark:text-[#8b949e]">Website check:</span>
                      <span className="font-bold text-[#5C7690] dark:text-[#79c0ff]">{lead.enrichment.websiteAudit.score} / 100 · {lead.enrichment.websiteAudit.coverage}% checked</span>
                    </div>
                    {lead.enrichment.websiteAudit.coverage < 70 && (
                      <p className="text-[11px] text-[#8A6427] dark:text-[#f2cc60]">Audit coverage is limited; missing features are unknown, not confirmed absent.</p>
                    )}
                    <details className="pt-1">
                      <summary className="cursor-pointer text-[11px] font-medium text-[#5C7690] dark:text-[#79c0ff]">Show audit dimensions</summary>
                      <div className="grid grid-cols-2 gap-1.5 pt-2 text-[10.5px]">
                        {(Object.entries(lead.enrichment.websiteAudit.dimensions) as Array<[string, { score: number; max: number; status: string }]>).map(([name, dimension]) => (
                          <div key={name} className="rounded-lg bg-[#FAF8F4] dark:bg-[#21262d] p-2">
                            <span className="capitalize text-[#8C8478] dark:text-[#8b949e] block">{name.replace(/([A-Z])/g, ' $1')}</span>
                            <strong>{dimension.score}/{dimension.max} · {dimension.status}</strong>
                          </div>
                        ))}
                      </div>
                    </details>
                    {(lead.enrichment.conversionOpportunities || []).length > 0 && (
                      <div className="pt-2 border-t border-[#F0EBE0] dark:border-[#30363d] space-y-1">
                        <span className="text-[11px] font-semibold text-[#8C8478] dark:text-[#8b949e]">Conversion opportunities</span>
                        {(lead.enrichment.conversionOpportunities || []).slice(0, 3).map((opportunity) => (
                          <p key={opportunity.type} className="text-[11px] text-[#58524A] dark:text-[#c9d1d9]">• {opportunity.title} ({opportunity.confidence != null ? `${Math.round(opportunity.confidence * 100)}% support` : 'review'})</p>
                        ))}
                      </div>
                    )}
                    </>
                  )}
                </div>

                {/* C. Outcome & Lifecycle Record Box */}
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-[#2C2924] dark:text-[#f0f6fc] font-semibold text-[12px] uppercase tracking-wider">
                      <Award className="h-4 w-4 text-[#5B7F63] dark:text-[#7ee787] shrink-0" />
                      <span>Review status</span>
                    </div>
                    {outcomeSavedAlert && (
                      <span className="text-[11px] text-[#4B6B53] dark:text-[#7ee787] bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.18)] px-2 py-0.5 rounded-full font-medium">
                        Saved!
                      </span>
                    )}
                  </div>

                  <div className="space-y-3 text-[12px]">
                    <div>
                      <label className="text-[11px] text-[#8C8478] dark:text-[#8b949e] font-medium block mb-1">Status</label>
                      <select
                        value={outcomeStatus}
                        onChange={(e) => setOutcomeStatus(e.target.value as LeadStatus)}
                        className="w-full bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] rounded-xl px-3 py-2 text-[12px] text-[#2C2924] dark:text-[#f0f6fc]"
                      >
                        <option value="awaiting_approval">Awaiting Approval</option>
                        <option value="approved">Approved</option>
                        <option value="contacted">Contacted / Dispatched</option>
                        <option value="replied">Replied (Active)</option>
                        <option value="interested">Interested / Warm Lead</option>
                        <option value="meeting_booked">Meeting Booked</option>
                        <option value="proposal_sent">Proposal Sent</option>
                        <option value="won">Deal Won 🎉</option>
                        <option value="lost">Deal Lost</option>
                        <option value="nurture">Nurture</option>
                        <option value="rejected">Passed On</option>
                      </select>
                    </div>

                    {outcomeStatus === 'lost' && (
                      <div>
                        <label className="text-[11px] text-[#A85F4F] dark:text-[#ff7b72] font-medium block mb-1">Lost Reason</label>
                        <select
                          value={lostReason}
                          onChange={(e) => setLostReason(e.target.value)}
                          className="w-full bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] rounded-xl px-3 py-2 text-[12px] text-[#2C2924] dark:text-[#f0f6fc]"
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

                    <div>
                      <label className="text-[11px] text-[#8C8478] dark:text-[#8b949e] font-medium block mb-1">Notes / Sales Feedback</label>
                      <input
                        type="text"
                        value={outcomeNotes}
                        onChange={(e) => setOutcomeNotes(e.target.value)}
                        placeholder="e.g. Follow up next Tuesday…"
                        className="w-full bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] rounded-xl px-3 py-2 text-[12px] text-[#2C2924] dark:text-[#f0f6fc]"
                      />
                    </div>

                    {lead.status === 'awaiting_approval' && onOverrideScore && (
                      <div className="pt-2 flex items-center justify-between gap-2 border-t border-[#F0EBE0] dark:border-[#30363d]">
                        <span className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">Override score:</span>
                        <div className="flex items-center gap-1.5">
                          <input
                            value={overrideScore}
                            onChange={(e) => setOverrideScore(e.target.value)}
                            type="number"
                            min="0"
                            max="100"
                            className="w-14 bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] rounded-lg px-2 py-1 text-[11px] text-[#2C2924] dark:text-[#f0f6fc] text-center"
                          />
                          <button
                            onClick={() => onOverrideScore(lead.id, Number(overrideScore), reviewId, 'Human reviewer override')}
                            className="px-2.5 py-1 rounded-lg bg-[#EFE9F0] dark:bg-[rgba(187,128,247,0.18)] text-[#7A6683] dark:text-[#d2a8ff] text-[11px] font-medium hover:opacity-80 transition-opacity cursor-pointer"
                          >
                            Apply
                          </button>
                        </div>
                      </div>
                    )}

                    <button
                      onClick={handleSaveOutcome}
                      disabled={savingOutcome}
                      className="w-full mt-2 py-2 rounded-xl bg-[#5B7F63] hover:bg-[#4B6B53] text-white text-[12px] font-medium transition-colors cursor-pointer"
                    >
                      {savingOutcome ? 'Saving…' : 'Save outcome'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: 3-TOUCH PITCH DRAFT */}
          {activeTab === 'draft' && (
            <div className="space-y-4 max-w-4xl mx-auto">
              {lead.draft?.channel === 'email' && (
                <label className="flex items-start gap-2.5 rounded-2xl border border-[#CAD8E2] dark:border-[#30363d] bg-[#E9EEF2] dark:bg-[rgba(88,166,255,0.15)] p-3.5 text-[12px] text-[#3B7A8C] dark:text-[#79c0ff]">
                  <input type="checkbox" checked={emailDispatchEnabled} onChange={(event) => setEmailDispatchEnabled(event.target.checked)} className="mt-0.5 accent-[#5B7F63]" />
                  <span>I reviewed this outreach copy and authorize dispatch for this prospect. Verification &amp; opt-out guardrails will be checked before send.</span>
                </label>
              )}

              <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-6 space-y-4 shadow-xs">
                {/* Channel & Action Controls Header */}
                <div className="flex items-center justify-between pb-3 border-b border-[#F0EBE0] dark:border-[#30363d] flex-wrap gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-[14px] text-[#2C2924] dark:text-[#f0f6fc]">Outreach draft</span>
                    <span className="px-2.5 py-0.5 rounded-full bg-[#E9EEF2] dark:bg-[rgba(88,166,255,0.18)] text-[#5C7690] dark:text-[#79c0ff] text-[11px] font-medium uppercase tracking-wide">
                      {draftChannel}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      onClick={handleCopyCurrent}
                      className="px-3 py-1.5 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] text-[11.5px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F2EFE8] dark:hover:bg-[#2d333b] flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      {copiedCurrent ? <Check className="h-3.5 w-3.5 text-[#5B7F63] dark:text-[#7ee787]" /> : <Copy className="h-3.5 w-3.5" />}
                      <span>{copiedCurrent ? 'Copied!' : 'Copy this touch'}</span>
                    </button>
                    <button
                      onClick={handleCopyAll}
                      className="px-3 py-1.5 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] text-[11.5px] text-[#2C2924] dark:text-[#f0f6fc] font-medium hover:bg-[#F2EFE8] dark:hover:bg-[#2d333b] flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      {copiedAll ? <Check className="h-3.5 w-3.5 text-[#5B7F63] dark:text-[#7ee787]" /> : <Layers className="h-3.5 w-3.5 text-[#5B7F63] dark:text-[#7ee787]" />}
                      <span>{copiedAll ? 'Copied!' : 'Copy all touches'}</span>
                    </button>
                    <button
                      onClick={() => setIsEditingDraft(!isEditingDraft)}
                      className="px-3 py-1.5 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] text-[11.5px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F2EFE8] dark:hover:bg-[#2d333b] flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Edit2 className="h-3.5 w-3.5" />
                      <span>{isEditingDraft ? 'Cancel' : 'Edit Copy'}</span>
                    </button>
                  </div>
                </div>

                {/* 3 Touch Selectors */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <button
                    onClick={() => setActiveTouchKey('touch1')}
                    className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer min-w-0 ${
                      activeTouchKey === 'touch1'
                        ? 'bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.18)] border-[#5B7F63] dark:border-[#3fb950] shadow-xs ring-1 ring-[#5B7F63]/30'
                        : 'bg-[#FAF8F4] dark:bg-[#21262d] border-[#EAE4D9] dark:border-[#30363d] hover:bg-[#F5F2EB] dark:hover:bg-[#2d333b]'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1 gap-1">
                      <span className="font-semibold text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc]">Touch 1</span>
                      <span className="text-[10px] px-2 py-0.5 rounded bg-[#E3EBE4] dark:bg-[rgba(46,160,67,0.25)] text-[#426149] dark:text-[#7ee787] font-medium shrink-0">
                        Day 0
                      </span>
                    </div>
                    <p className="text-[11px] text-[#8C8478] dark:text-[#8b949e] truncate">Immediate audit pitch</p>
                  </button>

                  <button
                    onClick={() => setActiveTouchKey('touch2')}
                    className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer min-w-0 ${
                      activeTouchKey === 'touch2'
                        ? 'bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.18)] border-[#5B7F63] dark:border-[#3fb950] shadow-xs ring-1 ring-[#5B7F63]/30'
                        : 'bg-[#FAF8F4] dark:bg-[#21262d] border-[#EAE4D9] dark:border-[#30363d] hover:bg-[#F5F2EB] dark:hover:bg-[#2d333b]'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1 gap-1">
                      <span className="font-semibold text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc]">Touch 2</span>
                      <span className="text-[10px] px-2 py-0.5 rounded bg-[#EFE9F0] dark:bg-[rgba(187,128,247,0.2)] text-[#7A6683] dark:text-[#d2a8ff] font-medium shrink-0">
                        Day 4
                      </span>
                    </div>
                    <p className="text-[11px] text-[#8C8478] dark:text-[#8b949e] truncate">Mobile/SEO insight</p>
                  </button>

                  <button
                    onClick={() => setActiveTouchKey('touch3')}
                    className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer min-w-0 ${
                      activeTouchKey === 'touch3'
                        ? 'bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.18)] border-[#5B7F63] dark:border-[#3fb950] shadow-xs ring-1 ring-[#5B7F63]/30'
                        : 'bg-[#FAF8F4] dark:bg-[#21262d] border-[#EAE4D9] dark:border-[#30363d] hover:bg-[#F5F2EB] dark:hover:bg-[#2d333b]'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1 gap-1">
                      <span className="font-semibold text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc]">Touch 3</span>
                      <span className="text-[10px] px-2 py-0.5 rounded bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.2)] text-[#A85F4F] dark:text-[#ff7b72] font-medium shrink-0">
                        Day 8
                      </span>
                    </div>
                    <p className="text-[11px] text-[#8C8478] dark:text-[#8b949e] truncate">Permission close</p>
                  </button>
                </div>

                {/* Strategy note */}
                {lead.draft?.languageNotes && (
                  <div className="p-3 bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] rounded-xl text-[12px] text-[#58524A] dark:text-[#c9d1d9] flex items-start gap-2.5">
                    <Sparkles className="h-4 w-4 text-[#5B7F63] dark:text-[#7ee787] shrink-0 mt-0.5" />
                    <span className="break-words">
                      <strong className="text-[#2C2924] dark:text-[#f0f6fc]">Draft note:</strong> {lead.draft.languageNotes}
                    </span>
                  </div>
                )}

                {/* Editor / Message Viewer */}
                {isEditingDraft ? (
                  <div className="space-y-3 pt-2">
                    {draftChannel === 'email' && (
                      <div>
                        <label className="text-[11.5px] text-[#8C8478] dark:text-[#8b949e] block mb-1 font-medium">Subject Line</label>
                        <input
                          type="text"
                          value={sequence[activeTouchKey].subject || ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSequence((prev) => ({
                              ...prev,
                              [activeTouchKey]: { ...prev[activeTouchKey], subject: val },
                            }));
                          }}
                          className="w-full bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] rounded-xl p-3 text-[13px] text-[#2C2924] dark:text-[#f0f6fc]"
                        />
                      </div>
                    )}
                    <div>
                      <label className="text-[11.5px] text-[#8C8478] dark:text-[#8b949e] block mb-1 font-medium">Message Body</label>
                      <textarea
                        rows={8}
                        value={sequence[activeTouchKey].message}
                        onChange={(e) => {
                          const val = e.target.value;
                          setSequence((prev) => ({
                            ...prev,
                            [activeTouchKey]: { ...prev[activeTouchKey], message: val },
                          }));
                        }}
                        className="w-full bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] rounded-xl p-3 text-[13px] text-[#2C2924] dark:text-[#f0f6fc] font-sans leading-relaxed"
                      />
                    </div>
                    <div className="flex justify-end gap-2 pt-1">
                      <button
                        onClick={handleSaveDraftContent}
                        disabled={savingDraft}
                        className="px-4 py-2 rounded-xl bg-[#5B7F63] text-white text-[12px] font-medium hover:bg-[#4B6B53] transition-colors cursor-pointer"
                      >
                        {savingDraft ? 'Saving…' : 'Save Sequence Changes'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="bg-[#FAF8F4] dark:bg-[#21262d] p-5 rounded-2xl border border-[#F0EBE0] dark:border-[#30363d] space-y-3">
                    {draftChannel === 'email' && (
                      <div className="pb-2.5 border-b border-[#EAE4D9] dark:border-[#30363d]">
                        <span className="text-[11px] font-semibold uppercase text-[#8C8478] dark:text-[#8b949e] block">Subject Line</span>
                        <p className="text-[13.5px] font-medium text-[#2C2924] dark:text-[#f0f6fc] mt-0.5 break-words">
                          {sequence[activeTouchKey].subject || `Outreach for ${lead.raw.name}`}
                        </p>
                      </div>
                    )}
                    <p className="text-[13.5px] text-[#2C2924] dark:text-[#f0f6fc] whitespace-pre-wrap leading-relaxed break-words font-sans">
                      {sequence[activeTouchKey].message || 'No message content drafted.'}
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 3: AUDIT & EVIDENCE TRAIL */}
          {activeTab === 'trace' && (
            <div className="space-y-5 max-w-4xl mx-auto">
              {/* Warnings */}
              {(lead.enrichment?.promptInjectionDetected || (lead.enrichment?.securityWarnings || []).length > 0 || (lead.scoring?.evidenceWarnings || []).length > 0) && (
                <div className="bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] border border-[#E6D3B2] dark:border-[rgba(210,153,34,0.35)] rounded-2xl p-5 space-y-2">
                  <span className="font-semibold text-[13px] text-[#8A6427] dark:text-[#f2cc60] flex items-center gap-2">
                    <ShieldAlert className="h-4 w-4 shrink-0" /> Evidence notes
                  </span>
                  {lead.enrichment?.promptInjectionDetected && <p className="text-[12px] text-[#9A493D] dark:text-[#ff7b72] break-words">Prompt-injection-like content was detected in scraped material.</p>}
                  {(lead.enrichment?.securityWarnings || []).map((warning, index) => <p key={`security-${index}`} className="text-[12px] text-[#9A493D] dark:text-[#ff7b72] break-words">{warning}</p>)}
                  {(lead.scoring?.evidenceWarnings || []).map((warning, index) => <p key={`evidence-${index}`} className="text-[12px] text-[#8A6427] dark:text-[#f2cc60] break-words">{warning}</p>)}
                </div>
              )}

              {/* Multi-Agent Audit Trail */}
              <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-4">
                <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc] block">
                  Activity summary
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[12px]">
                  <div className="p-3.5 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d] space-y-1">
                    <span className="font-semibold text-[#5C7690] dark:text-[#79c0ff] block">1. Find and check</span>
                    <p className="text-[#58524A] dark:text-[#c9d1d9] break-words">{lead.enrichment?.summary || 'Completed crawler inspection.'}</p>
                  </div>
                  <div className="p-3.5 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d] space-y-1">
                    <span className="font-semibold text-[#3B7A8C] dark:text-[#79c0ff] block">2. Business fit</span>
                    <p className="text-[#58524A] dark:text-[#c9d1d9] break-words">{lead.buyerIntelligence?.reasoning || 'Evaluated commercial propensity.'}</p>
                  </div>
                  <div className="p-3.5 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d] space-y-1">
                    <span className="font-semibold text-[#A8763F] dark:text-[#f0883e] block">3. First score</span>
                    <p className="text-[#58524A] dark:text-[#c9d1d9] break-words">{lead.scoring?.reasoning || 'Scored against 100-point model.'}</p>
                  </div>
                  <div className="p-3.5 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d] space-y-1">
                    <span className="font-semibold text-[#7A6683] dark:text-[#d2a8ff] block">4. Score review</span>
                    <p className="text-[#58524A] dark:text-[#c9d1d9] break-words">{cleanArbiterReason(lead.arbiter?.reasoning)}</p>
                  </div>
                </div>
              </div>

              {/* Structured score comparison */}
              {lead.arbiter?.blindBreakdown && lead.scoring && (
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc]">Score comparison</span>
                    <span className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">Original vs review</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                    {([
                      ['Website opportunity', lead.scoring.websiteOpportunityScore ?? lead.scoring.needScore ?? 0, lead.arbiter.blindBreakdown.websiteOpportunity, 25],
                      ['Business value', lead.scoring.commercialValueScore ?? 0, lead.arbiter.blindBreakdown.commercialValue, 20],
                      ['Budget potential', lead.scoring.abilityToPayScore ?? 0, lead.arbiter.blindBreakdown.abilityToPay, 15],
                      ['Timing', lead.scoring.buyingIntentTimingScore ?? lead.scoring.timingScore ?? 0, lead.arbiter.blindBreakdown.buyingIntentTiming, 15],
                      ['Contact path', lead.scoring.directReachabilityScore ?? 0, lead.arbiter.blindBreakdown.reachability, 10],
                      ['Decision-maker access', lead.scoring.decisionMakerAccessScore ?? 0, lead.arbiter.blindBreakdown.decisionMakerAccess, 10],
                      ['Service fit', lead.scoring.serviceFitScore ?? 0, lead.arbiter.blindBreakdown.serviceFit, 5],
                    ] as Array<[string, number, number, number]>).map(([label, original, reviewed, max]) => (
                      <div key={label} className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5">
                        <span className="text-[#8C8478] block truncate">{label}</span>
                        <strong>{original}/{max} → {reviewed}/{max}</strong>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Canonical Truth Claims */}
              <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc]">Evidence sources</span>
                  <span className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">{truthLoading ? 'Loading…' : `${truthClaims.length} sources`}</span>
                </div>
                <p className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">Lead ID: <span className="font-mono text-[#58524A] dark:text-[#c9d1d9]">{lead.id}</span></p>
                {reviewPacket?.claimValidation?.length > 0 && (
                  <div className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[#58524A] dark:text-[#c9d1d9]">Evidence quality</span>
                      <span className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">Independent sources, not URL count</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {(['corroborated', 'single_source', 'stale', 'conflicted'] as const).map((status) => {
                        const count = reviewPacket.claimValidation.filter((item: any) => item.status === status).length;
                        if (!count) return null;
                        const styles: Record<string, string> = {
                          corroborated: 'bg-[#E9F0E9] text-[#3F5A45] dark:bg-[rgba(46,160,67,0.16)] dark:text-[#7ee787]',
                          single_source: 'bg-[#FFF8E8] text-[#8A6427] dark:bg-[rgba(210,153,34,0.12)] dark:text-[#f2cc60]',
                          stale: 'bg-[#F5E9E5] text-[#8A4B3C] dark:bg-[rgba(248,81,73,0.12)] dark:text-[#ffaba5]',
                          conflicted: 'bg-[#EFE9F0] text-[#7A6683] dark:bg-[rgba(163,113,247,0.12)] dark:text-[#d2a8ff]',
                        };
                        return <span key={status} className={`rounded-full px-2 py-1 text-[10.5px] ${styles[status]}`}>{status.replace('_', ' ')} · {count}</span>;
                      })}
                    </div>
                    <p className="text-[11px] leading-relaxed text-[#8C8478] dark:text-[#8b949e]">A corroborated claim has matching values from different source groups. Website checks remain direct observations and do not require a second source.</p>
                  </div>
                )}
                {truthClaims.length === 0 ? (
                  <p className="text-[12px] text-[#8C8478] dark:text-[#8b949e]">No persisted truth claims are available for this lead.</p>
                ) : (
                  <div className="space-y-2 max-h-64 overflow-y-auto custom-scrollbar">
                    {truthClaims.map((claim) => {
                      const validation = reviewPacket?.claimValidation?.find((item: any) => item.claimId === claim.id);
                      return (
                      <div key={claim.id} className="p-2.5 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d] text-[11px]">
                        <div className="flex items-start justify-between gap-2 flex-wrap">
                          <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc] break-words capitalize">{claimLabel(claim.predicate)}</span>
                          <span className="text-[#5C7690] dark:text-[#79c0ff] shrink-0">{claim.confidence?.level || 'unknown'} · {validation?.status || (claim.status === 'active' ? 'current' : claim.status)}</span>
                        </div>
                        <p className="text-[#58524A] dark:text-[#c9d1d9] mt-1 break-words">
                          {claim.polarity === 'negative' ? 'Not detected: ' : ''}{typeof claim.value === 'string' ? claim.value : JSON.stringify(claim.value)}
                        </p>
                        <p className="text-[#8C8478] dark:text-[#8b949e] mt-1 break-all">
                          {sourceLabel(claim.source?.kind)} · {claim.source?.observedAt ? new Date(claim.source.observedAt).toLocaleDateString() : 'observed'} {claim.source?.url ? `· ${claim.source.url}` : ''}
                        </p>
                      </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {reviewPacket && (
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-4">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc]">History and controls</span>
                    <span className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">{reviewPacket.statusTransitions?.length || 0} status changes</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11.5px]">
                    <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Reviews</span><strong>{reviewPacket.humanReviews?.length || 0}</strong></div>
                    <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Outreach attempts</span><strong>{reviewPacket.outreachAttempts?.length || 0}</strong></div>
                    <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Evidence</span><strong>{reviewPacket.claimSummary?.active || 0} current · {reviewPacket.claimSummary?.expired || 0} expired</strong></div>
                    <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Alerts</span><strong>{reviewPacket.temporal?.triggers?.length || 0}</strong></div>
                  </div>
                  {reviewPacket.temporal?.triggers?.length > 0 && <div className="rounded-xl border border-[#E7C98B] dark:border-[#6e561c] bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] p-3 space-y-1.5"><span className="font-semibold text-[#8A6427] dark:text-[#f2cc60]">Changes detected</span>{reviewPacket.temporal.triggers.map((trigger: any, index: number) => <div key={`${trigger.id || trigger.predicate || 'trigger'}-${index}`} className="text-[11px] text-[#58524A] dark:text-[#c9d1d9]">{trigger.message || trigger.description || `${trigger.predicate || 'Evidence'} changed`}{trigger.oldValue != null || trigger.newValue != null ? ` · ${String(trigger.oldValue ?? 'unknown')} → ${String(trigger.newValue ?? 'unknown')}` : ''}</div>)}</div>}
                  <div className="space-y-1.5 max-h-48 overflow-y-auto custom-scrollbar">
                    {(reviewPacket.statusTransitions || []).slice(-8).reverse().map((transition: any, index: number) => (
                      <div key={`${transition.changedAt}-${index}`} className="flex items-center justify-between gap-3 text-[11px] border-b border-[#F0EBE0] dark:border-[#30363d] pb-1.5">
                        <span className="capitalize">{String(transition.fromStatus).replace(/_/g, ' ')} → {String(transition.toStatus).replace(/_/g, ' ')}</span>
                        <span className="text-[#8C8478] shrink-0">{transition.changedAt ? new Date(transition.changedAt).toLocaleString() : 'unknown'}</span>
                      </div>
                    ))}
                  </div>
                  <div className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">
                    Consent: WhatsApp {reviewPacket.outreachControls?.whatsapp?.consentStatus || 'unknown'} · Email {reviewPacket.outreachControls?.email?.consentStatus || 'unknown'}
                    {reviewPacket.outreachControls?.whatsapp?.suppressed || reviewPacket.outreachControls?.email?.suppressed ? ' · Contact suppressed' : ''}
                  </div>
                  <div className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">
                    Sources observed: {reviewPacket.sourceObservations?.length || 0}
                    {reviewPacket.sourceObservations?.slice(0, 3).map((observation: any, index: number) => (
                      <span key={`${observation.sourceKind}-${index}`} className="ml-2 inline-flex rounded-full bg-[#FAF8F4] dark:bg-[#21262d] px-2 py-0.5 border border-[#EAE4D9] dark:border-[#30363d]">{observation.sourceKind}</span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* ============================================================
            3. STICKY MODAL FOOTER BAR
            ============================================================ */}
        <div className="px-6 py-4 border-t border-[#EAE4D9] dark:border-[#30363d] bg-white dark:bg-[#161b22] flex items-center justify-between flex-wrap gap-3 shrink-0">
          <div className="text-[11.5px] text-[#8C8478] dark:text-[#8b949e]">Human approval required before sending</div>

          <div className="flex items-center gap-2.5 flex-wrap">
            {lead.status === 'awaiting_approval' && (
              <>
                <input
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  placeholder="Optional rejection reason"
                  className="w-40 sm:w-52 px-3 py-1.5 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] text-[11.5px] text-[#2C2924] dark:text-[#f0f6fc]"
                />
                <button
                  onClick={() => {
                    onReject(lead.id, reviewId, rejectionReason);
                    onClose();
                  }}
                  className="px-4 py-1.5 rounded-xl text-[12px] font-medium text-[#A85F4F] dark:text-[#ff7b72] bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.18)] hover:bg-[#F9DDD8] dark:hover:bg-[rgba(248,81,73,0.28)] transition-colors cursor-pointer"
                >
                  Reject lead
                </button>
                <button
                  onClick={() => {
                    if (!isSynthetic) {
                      onApprove(lead.id, reviewId);
                      onClose();
                    }
                  }}
                  disabled={isSynthetic}
                  className={`px-5 py-1.5 rounded-xl text-[12px] font-medium transition-colors cursor-pointer ${
                    isSynthetic
                      ? 'bg-[#F4F1EA] dark:bg-[#21262d] text-[#B3AA9C] dark:text-[#6e7681] cursor-not-allowed'
                      : 'bg-[#5B7F63] hover:bg-[#4B6B53] text-white shadow-xs'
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
                className="px-5 py-1.5 rounded-xl text-[12px] font-medium bg-[#5C7690] hover:bg-[#48637F] text-white flex items-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shadow-xs"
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
