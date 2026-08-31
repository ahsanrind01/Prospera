import React, { useState, useEffect, useCallback } from 'react';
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
  ClipboardCheck,
} from 'lucide-react';
import { LeadRecord, LeadStatus, LostReason, OutreachTouch, SalesPriority, LeadTruthClaim, SalesOutcomeStatus } from '../types';
import { getIndustryProfile } from '../../lib/leadEngine/industryProfiles';
import { LeadQualityPanel } from './LeadQualityPanel';
import { LeadReviewBreakdown } from './LeadReviewBreakdown';
import {
  apiClient,
  reviewPacketSchema,
  truthClaimsListSchema,
  humanReviewRecordSchema,
  outreachControlSchema,
  ApiError,
} from '../lib/apiClient';

interface LeadDetailModalProps {
  lead: LeadRecord | null;
  isOpen: boolean;
  onClose: () => void;
  onApprove: (leadId: string, reviewId?: string) => Promise<any> | void;
  onRejectLead: (leadId: string, reviewId?: string, reason?: string) => Promise<any> | void;
  onQueueForReview?: (leadId: string) => Promise<any> | void;
  onOverrideScore?: (leadId: string, score: number, reviewId?: string, reason?: string) => Promise<void>;
  onSaveDraft: (
    leadId: string,
    message: string,
    subject: string | null,
    channel: 'whatsapp' | 'email',
    sequence?: any,
    reviewId?: string
  ) => Promise<void>;
  onSend: (leadId: string) => Promise<any> | void;
  onUpdateOutcome?: (leadId: string, status: SalesOutcomeStatus, lostReason?: string, notes?: string, revenue?: { amount?: number; currency?: string; type?: 'one_time' | 'recurring' | 'unknown' }) => Promise<void>;
  leadsQueue?: LeadRecord[];
  onNavigateLead?: (leadId: string) => void;
}

function hasColdEmailRouteForUi(lead: LeadRecord): boolean {
  const email = lead.enrichment?.detectedEmail || lead.raw?.email;
  if (!email || lead.raw?.contactVerification?.email === 'invalid') return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export const LeadDetailModal: React.FC<LeadDetailModalProps> = ({
  lead,
  isOpen,
  onClose,
  onApprove,
  onRejectLead,
  onQueueForReview,
  onOverrideScore,
  onSaveDraft,
  onSend,
  onUpdateOutcome,
  leadsQueue = [],
  onNavigateLead,
}) => {
  const modalRef = React.useRef<HTMLDivElement>(null);
  const previousFocus = React.useRef<HTMLElement | null>(null);

  const [reviewState, setReviewState] = useState<'not_started' | 'active' | 'completed' | 'expired' | 'conflict'>('not_started');
  const [reviewId, setReviewId] = useState<string | undefined>();
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'cockpit' | 'draft' | 'trace'>('cockpit');
  const [activeTouchKey, setActiveTouchKey] = useState<'touch1' | 'touch2' | 'touch3' | 'touch4'>('touch1');
  const [identityResolutionBusy, setIdentityResolutionBusy] = useState<string | null>(null);
  const [identityResolutionMessage, setIdentityResolutionMessage] = useState<string | null>(null);

  const [sequence, setSequence] = useState<{
    touch1: OutreachTouch;
    touch2: OutreachTouch;
    touch3: OutreachTouch;
    touch4: OutreachTouch;
  }>({
    touch1: {
      subject: lead?.draft?.sequence?.touch1?.subject ?? lead?.draft?.subject ?? null,
      message: lead?.draft?.sequence?.touch1?.message ?? lead?.draft?.message ?? '',
      delayDays: lead?.draft?.sequence?.touch1?.delayDays ?? 0,
    },
    touch2: {
      subject: lead?.draft?.sequence?.touch2?.subject ?? null,
      message: lead?.draft?.sequence?.touch2?.message ?? '',
      delayDays: lead?.draft?.sequence?.touch2?.delayDays ?? 3,
    },
    touch3: {
      subject: lead?.draft?.sequence?.touch3?.subject ?? null,
      message: lead?.draft?.sequence?.touch3?.message ?? '',
      delayDays: lead?.draft?.sequence?.touch3?.delayDays ?? 8,
    },
    touch4: {
      subject: lead?.draft?.sequence?.touch4?.subject ?? null,
      message: lead?.draft?.sequence?.touch4?.message ?? '',
      delayDays: lead?.draft?.sequence?.touch4?.delayDays ?? 15,
    },
  });

  const [draftChannel, setDraftChannel] = useState<'whatsapp' | 'email'>(lead?.draft?.channel || 'email');
  const [manualOutreachBusy, setManualOutreachBusy] = useState(false);
  const [isEditingDraft, setIsEditingDraft] = useState(false);
  const [copiedCurrent, setCopiedCurrent] = useState(false);
  const [copiedAll, setCopiedAll] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [emailDispatchEnabled, setEmailDispatchEnabled] = useState(false);

  // Outcome capture state
  const [outcomeStatus, setOutcomeStatus] = useState<SalesOutcomeStatus>(lead?.salesOutcome?.status || 'contacted');
  const [lostReason, setLostReason] = useState<LostReason | string>(lead?.salesOutcome?.lostReason || 'not_interested');
  const [outcomeNotes, setOutcomeNotes] = useState<string>(lead?.salesOutcome?.notes || '');
  const [revenueAmount, setRevenueAmount] = useState(String(lead?.salesOutcome?.revenueAmount ?? ''));
  const [revenueCurrency, setRevenueCurrency] = useState(lead?.salesOutcome?.revenueCurrency || 'USD');
  const [revenueType, setRevenueType] = useState<'one_time' | 'recurring' | 'unknown'>(lead?.salesOutcome?.revenueType || 'one_time');
  const [savingOutcome, setSavingOutcome] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [overrideScore, setOverrideScore] = useState(String(lead?.finalScore ?? lead?.scoring?.score ?? ''));
  const [outcomeSavedAlert, setOutcomeSavedAlert] = useState(false);
  const [truthClaims, setTruthClaims] = useState<LeadTruthClaim[]>([]);
  const [truthLoading, setTruthLoading] = useState(false);
  const [reviewPacket, setReviewPacket] = useState<any | null>(null);
  const [reviewPacketError, setReviewPacketError] = useState<string | null>(null);

  const currentIndex = lead ? leadsQueue.findIndex((l) => l.id === lead.id) : -1;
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

  const handleModalClose = useCallback(() => {
    const activeReviewId = reviewId;
    const activeLeadId = lead?.id;

    // Closing the details view must never depend on a network round-trip.
    // Close immediately so the Cancel/Close control never appears stuck or broken.
    onClose();

    if (reviewState === 'active' && activeReviewId && activeLeadId) {
      void apiClient.post(
        `/api/leads/${activeLeadId}/review/finish`,
        { reviewId: activeReviewId, action: 'closed' },
        { headers: { 'Idempotency-Key': `review:${activeReviewId}:closed` } },
        humanReviewRecordSchema
      ).catch((error: any) => {
        console.warn('Lead review cleanup failed after modal close:', error?.message || error);
      });
    }
  }, [reviewState, reviewId, lead, onClose]);

  // Focus trap & focus restoration
  useEffect(() => {
    if (isOpen) {
      previousFocus.current = document.activeElement as HTMLElement;
      const timer = setTimeout(() => {
        const focusable = modalRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        if (focusable && focusable.length > 0) {
          (focusable[0] as HTMLElement)?.focus();
        }
      }, 50);
      return () => clearTimeout(timer);
    }
    return () => {
      if (previousFocus.current) {
        previousFocus.current.focus();
      }
    };
  }, [isOpen]);

  // Keyboard navigation & Tab focus trap shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab' && modalRef.current) {
        const focusables = Array.from(
          modalRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        );
        if (focusables.length > 0) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            (last as HTMLElement).focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            (first as HTMLElement).focus();
          }
        }
      }

      if (['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement).tagName)) {
        return;
      }
      if (e.key === 'Escape') {
        handleModalClose();
      } else if (e.key === 'ArrowLeft' || e.key === 'k') {
        if (hasPrev && onNavigateLead) onNavigateLead(leadsQueue[currentIndex - 1].id);
      } else if (e.key === 'ArrowRight' || e.key === 'j') {
        if (hasNext && onNavigateLead) onNavigateLead(leadsQueue[currentIndex + 1].id);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [hasPrev, hasNext, currentIndex, leadsQueue, onNavigateLead, handleModalClose]);

  if (!isOpen || !lead) return null;

  const resolveIdentity = async (identityId: string, resolution: 'confirmed_duplicate' | 'confirmed_distinct') => {
    setIdentityResolutionBusy(identityId);
    setIdentityResolutionMessage(null);
    try {
      await apiClient.post(
        `/api/lead-identities/${identityId}/resolve`,
        { resolution, reason: `Reviewed from ${lead.raw.name} detail view.` }
      );
      setIdentityResolutionMessage(
        resolution === 'confirmed_duplicate' ? 'Marked as a duplicate.' : 'Marked as a distinct business.'
      );
      setReviewPacket((current: any) =>
        current
          ? {
              ...current,
              identityCandidates: (current.identityCandidates || []).map((candidate: any) =>
                candidate.id === identityId ? { ...candidate, duplicateResolution: resolution } : candidate
              ),
            }
          : current
      );
    } catch (error) {
      setIdentityResolutionMessage(error instanceof Error ? error.message : 'Identity resolution failed.');
    } finally {
      setIdentityResolutionBusy(null);
    }
  };
  const [outreachControl, setOutreachControl] = useState<any | null>(null);
  const [consentSource, setConsentSource] = useState('operator_ui');
  const [controlBusy, setControlBusy] = useState(false);

  const contactDiscovery = lead.enrichment?.contactDiscovery;
  const contactResearch = lead.enrichment?.contactResearch || [];
  const socialProfiles = lead.raw.socialProfiles?.length
    ? lead.raw.socialProfiles
    : lead.raw.socialProfile
      ? [lead.raw.socialProfile]
      : [];
  const candidateSocialLinks = (lead.raw.socialLinks || []).filter((link) => link.platform !== 'instagram');

  const contactForChannel = (channel: 'email' | 'whatsapp') =>
    channel === 'email' ? lead.enrichment?.detectedEmail || '' : lead.raw?.phone || '';

  const refreshOutreachControl = async (channel: 'email' | 'whatsapp') => {
    const contact = contactForChannel(channel);
    if (!contact) {
      setOutreachControl(null);
      return;
    }
    try {
      const payload = await apiClient.get<any>(
        `/api/outreach/control?channel=${channel}&contact=${encodeURIComponent(contact)}`,
        undefined,
        outreachControlSchema
      );
      setOutreachControl(payload?.control || null);
    } catch {
      // keep visible
    }
  };

  const recordConsent = async () => {
    const channel = draftChannel;
    const contact = contactForChannel(channel);
    if (!contact) return;
    setControlBusy(true);
    try {
      const payload = await apiClient.post<any>(
        '/api/outreach/consent',
        { channel, contact, source: consentSource || 'operator_ui' },
        undefined,
        outreachControlSchema
      );
      if (payload?.control) setOutreachControl(payload.control);
    } finally {
      setControlBusy(false);
    }
  };

  const suppressContact = async () => {
    const channel = draftChannel;
    const contact = contactForChannel(channel);
    if (!contact) return;
    setControlBusy(true);
    try {
      const payload = await apiClient.post<any>(
        '/api/outreach/opt-out',
        { channel, contact, reason: 'Suppressed from lead review' },
        undefined,
        outreachControlSchema
      );
      if (payload?.control) setOutreachControl(payload.control);
    } finally {
      setControlBusy(false);
    }
  };

  const recordManualOutreach = async () => {
    if (!lead.manualOutreachAsset || manualOutreachBusy) return;
    const outcome = window.prompt('Record manual outreach outcome:', 'sent_manually');
    if (outcome === null) return;
    setManualOutreachBusy(true);
    try {
      await apiClient.post(`/api/leads/${lead.id}/manual-outreach`, {
        channel: lead.manualOutreachAsset.channel,
        outcome: outcome.slice(0, 100),
      });
      window.alert('Manual outreach recorded. No external message was sent by Prospera.');
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Manual outreach could not be recorded.');
    } finally {
      setManualOutreachBusy(false);
    }
  };

  useEffect(() => {
    setTruthLoading(true);
    setReviewPacket(null);
    setReviewPacketError(null);
    apiClient
      .get<any>(`/api/leads/${lead.id}/review-packet`, undefined, reviewPacketSchema)
      .then((packet) => {
        setReviewPacket(packet);
        setTruthClaims(packet?.truthClaims || []);
      })
      .catch((error) => {
        setReviewPacketError(error instanceof Error ? error.message : 'Review details could not be loaded.');
        return apiClient
          .get<any>(`/api/leads/${lead.id}/truth`, undefined, truthClaimsListSchema)
          .then((payload) => setTruthClaims(Array.isArray(payload) ? payload : payload?.claims || []))
          .catch(() => setTruthClaims([]));
      })
      .finally(() => setTruthLoading(false));

    if (lead.status === 'awaiting_approval') {
      apiClient
        .post<any>(`/api/leads/${lead.id}/review/start`, undefined, undefined, humanReviewRecordSchema)
        .then((review) => {
          if (review?.id) {
            setReviewId(review.id);
            setReviewState('active');
          }
        })
        .catch((err) => {
          if (err?.isConflict || err?.status === 409) {
            setReviewState('conflict');
          }
        });
    } else {
      setReviewState('not_started');
      setReviewId(undefined);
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
          delayDays: lead.draft.sequence?.touch2?.delayDays ?? 3,
        },
        touch3: {
          subject: lead.draft.sequence?.touch3?.subject ?? null,
          message: lead.draft.sequence?.touch3?.message ?? '',
          delayDays: lead.draft.sequence?.touch3?.delayDays ?? 8,
        },
        touch4: {
          subject: lead.draft.sequence?.touch4?.subject ?? null,
          message: lead.draft.sequence?.touch4?.message ?? '',
          delayDays: lead.draft.sequence?.touch4?.delayDays ?? 15,
        },
      });
    }
    setOutcomeStatus(lead.salesOutcome?.status || 'contacted');
    setLostReason(lead.salesOutcome?.lostReason || 'not_interested');
    setOutcomeNotes(lead.salesOutcome?.notes || '');
    setRevenueAmount(String(lead.salesOutcome?.revenueAmount ?? ''));
    setRevenueCurrency(lead.salesOutcome?.revenueCurrency || 'USD');
    setRevenueType(lead.salesOutcome?.revenueType || 'one_time');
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
      { key: 'touch2', label: 'TOUCH 2 (Day 3 — Value-Add Insight)' },
      { key: 'touch3', label: 'TOUCH 3 (Day 8 — Permission Breakup Close)' },
      { key: 'touch4', label: 'TOUCH 4 (Day 15 — Final Check-in)' },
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
      await onSaveDraft(lead.id, mainMsg, mainSub, draftChannel, sequence, reviewId);
      setIsEditingDraft(false);
    } finally {
      setSavingDraft(false);
    }
  };

  const handleSaveOutcome = async () => {
    if (!onUpdateOutcome) return;
    setSavingOutcome(true);
    try {
      await onUpdateOutcome(lead.id, outcomeStatus, outcomeStatus === 'lost' ? lostReason : undefined, outcomeNotes, outcomeStatus === 'won' ? { amount: revenueAmount ? Number(revenueAmount) : undefined, currency: revenueCurrency, type: revenueType } : undefined);
      setOutcomeSavedAlert(true);
      setTimeout(() => setOutcomeSavedAlert(false), 2500);
    } finally {
      setSavingOutcome(false);
    }
  };

  const finalScore = lead.finalScore ?? lead.scoring?.score ?? null;
  const prequalificationScore = lead.raw?.prequalificationScore ?? null;
  const yieldScore = lead.yieldScore ?? lead.raw?.yieldAssessment?.yieldScore ?? null;
  const salesValueScore = lead.raw?.salesValueScore ?? null;
  const routingBaselineAvailable = lead.identityConfidence != null || lead.commercialFit != null || lead.painEvidence != null || lead.contactability != null;
  const scoreStatus = finalScore != null
    ? 'Scoring complete'
    : routingBaselineAvailable
    ? 'Deterministic baseline only'
    : lead.status === 'verification_required'
    ? 'Scoring held for verification'
    : lead.status === 'failed' || Boolean(lead.errorMessage)
    ? 'Scoring unavailable'
    : 'Scoring pending';
  const priority: SalesPriority = lead.priority || lead.scoring?.priority || 'P3';
  const confidence = lead.scoring?.evidenceConfidence ?? null;
  const evidenceTier = lead.scoring?.evidenceTier || (confidence === null ? 'unknown' : confidence >= 70 ? 'verified' : confidence >= 50 ? 'supported' : confidence > 0 ? 'thin' : 'unknown');
  const opportunityTier = lead.tier || null;
  // Prefer the persisted disposition; priority is only a fallback for older
  // records. This prevents P3's legacy label from contradicting Warm routing.
  const routingDisposition = lead.disposition || (lead.priority === 'P1' ? 'hot' : lead.priority === 'P2' ? 'warm' : lead.priority === 'P4' ? 'nurture' : null);
  const displayDisposition = lead.status === 'rejected' || priority === 'REJECT' ? 'rejected' : routingDisposition;
  const hasDecisionGradeCommercialEvidence = Boolean(
    lead.enrichment?.websiteExistenceStatus === 'none' ||
    lead.enrichment?.inquiryPathAudit?.safeToClaimFailure && ['broken'].includes(lead.enrichment.inquiryPathAudit.bookingStatus) ||
    lead.enrichment?.inquiryPathAudit?.safeToClaimFailure && ['broken'].includes(lead.enrichment.inquiryPathAudit.formStatus) ||
    lead.enrichment?.inquiryPathAudit?.safeToClaimFailure && ['broken'].includes(lead.enrichment.inquiryPathAudit.quoteStatus) ||
    lead.enrichment?.inquiryPathAudit?.formCaptureRisk?.level === 'broken' ||
    lead.enrichment?.inquiryPathAudit?.mobileFormAudit?.status === 'degraded' ||
    lead.enrichment?.digitalPainOpportunity?.corroborated === true ||
    lead.enrichment?.reviewIntelligence?.coverageStatus === 'sufficient' && lead.enrichment.reviewIntelligence.themes.length > 0
  );
  const identityEvidenceUnresolved = Boolean(
    lead.raw?.categoryUnverified ||
    ['unverified', 'web_unverified', 'social_unverified', 'needs_review'].includes(lead.raw?.verificationStatus || '') ||
    ['uncertain', 'unverified'].includes(lead.raw?.geographyStatus || '')
  );
  const evidenceLimited = identityEvidenceUnresolved || !hasDecisionGradeCommercialEvidence || evidenceTier === 'unknown';
  const locationLabel = lead.raw?.city || lead.raw?.address || (lead.raw?.searchCityContext ? `Search area: ${lead.raw.searchCityContext}` : 'Location unknown');
  const qualificationLabel = identityEvidenceUnresolved
    ? 'Needs verification'
    : lead.raw?.commercialEligibility === 'eligible'
    ? 'Qualified'
    : lead.raw?.commercialEligibility?.replace('_', ' ');
  const companiesHouse = (lead.enrichment?.externalSources?.companiesHouse || null) as { companyName?: string; companyStatus?: string; companyNumber?: string } | null;
  const registryConflict = companiesHouse?.companyStatus === 'dissolved' || companiesHouse?.companyStatus === 'liquidation' || companiesHouse?.companyStatus === 'receivership';
  const observedEmail = lead.enrichment?.detectedEmail || lead.raw?.email || null;
  const websiteHost = (() => { try { return lead.raw?.website ? new URL(lead.raw.website.startsWith('http') ? lead.raw.website : `https://${lead.raw.website}`).hostname.replace(/^www\./i, '').toLowerCase() : ''; } catch { return ''; } })();
  const observedEmailHost = observedEmail?.split('@')[1]?.toLowerCase() || '';
  const emailDomainMismatch = Boolean(observedEmail && websiteHost && observedEmailHost && observedEmailHost !== websiteHost && !observedEmailHost.endsWith(`.${websiteHost}`));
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
    topReasons.push(...lead.buyerIntelligence.buyingTriggers.map((trigger) => `Buying Trigger: ${trigger.replace(/_/g, ' ')}`));
  }
  if (lead.enrichment?.commercialGaps && lead.enrichment.commercialGaps.length > 0) {
    topReasons.push(...lead.enrichment.commercialGaps);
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
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="lead-detail-title"
        className="bg-[#FAFAF8] dark:bg-[#12171f] border border-[#E6E0D4] dark:border-[#30363d] rounded-3xl w-full max-w-6xl h-[88vh] flex flex-col shadow-2xl overflow-hidden relative text-[#2C2924] dark:text-[#f0f6fc]"
      >
        {/* Review State / Conflict Warning Banner */}
        {reviewState === 'conflict' && (
          <div className="bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.18)] border-b border-[#E7B8B0] dark:border-[rgba(248,81,73,0.35)] px-6 py-2.5 flex items-center justify-between gap-3 text-[12px] text-[#A85F4F] dark:text-[#ff7b72]">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span><strong>Concurrent Modification Detected:</strong> This lead was modified by another operator or background job.</span>
            </div>
            <button
              onClick={() => {
                setTruthLoading(true);
                apiClient.get<any>(`/api/leads/${lead.id}/review-packet`, undefined, reviewPacketSchema)
                  .then((packet) => {
                    setReviewPacket(packet);
                    setTruthClaims(packet?.truthClaims || []);
                    setReviewState('active');
                  })
                  .finally(() => setTruthLoading(false));
              }}
              className="rounded-lg bg-white dark:bg-[#21262d] px-3 py-1 text-[11px] font-semibold border border-[#E7B8B0] dark:border-[#30363d] hover:bg-[#FAF8F4] transition-colors"
            >
              Refresh Lead Data
            </button>
          </div>
        )}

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
                    {priority} · {displayDisposition === 'rejected' ? 'Rejected' : displayDisposition === 'hot' ? 'Hot' : displayDisposition === 'warm' ? 'Warm' : displayDisposition === 'nurture' ? 'Nurture' : priority === 'P1' ? 'Highest' : priority === 'P2' ? 'Strong' : 'Low'}
                  </span>
                  <span className={`text-[11.5px] font-semibold px-2.5 py-0.5 rounded-full border shrink-0 ${finalScore == null ? 'bg-[#FFF8E8] text-[#8A6427] border-[#E7C98B]' : 'bg-[#FAF8F4] dark:bg-[#21262d] border-[#E6E0D4] dark:border-[#30363d] text-[#2C2924] dark:text-[#f0f6fc]'}`} title={scoreStatus}>
                    {finalScore == null ? `Final score · ${scoreStatus}` : `${finalScore}/100 final`}
                  </span>
                  <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] text-[#58524A] dark:text-[#c9d1d9] capitalize shrink-0">
                    {lead.status.replace('_', ' ')}
                  </span>
                  {opportunityTier && (
                    <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-[#F4F1EA] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] text-[#58524A] dark:text-[#c9d1d9] shrink-0">
                      Opportunity {opportunityTier}
                    </span>
                  )}
                  <span className={`text-[11px] px-2.5 py-0.5 rounded-full border shrink-0 ${
                    evidenceTier === 'verified' ? 'bg-[#E9F0E9] text-[#4B6B53] border-[#CDDCC9]' :
                    evidenceTier === 'supported' ? 'bg-[#E9EEF2] text-[#5C7690] border-[#CAD8E2]' :
                    evidenceTier === 'thin' ? 'bg-[#F6ECDC] text-[#A8763F] border-[#E6D3B2]' :
                    'bg-[#F4F1EA] text-[#8C8478] border-[#E6E0D4]'
                  }`}>
                    Evidence {evidenceTier}
                  </span>
                  {reviewState === 'active' && (
                    <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[#E9F0E9] text-[#3F5A45] border border-[#CDDCC9] dark:bg-[rgba(46,160,67,0.18)] dark:text-[#7ee787] font-medium shrink-0">
                      Review Active
                    </span>
                  )}
                  {reviewState === 'expired' && (
                    <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[#FFF8E8] text-[#8A6427] border border-[#E7C98B] font-medium shrink-0">
                      Session Expired
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 text-[12px] text-[#8C8478] dark:text-[#8b949e] mt-0.5 flex-wrap">
                  <span className="truncate">{lead.raw.category || 'Local Business'}</span>
                  <span>·</span>
                  <span className="truncate">{locationLabel}</span>
                  {qualificationLabel && (
                    <>
                      <span>·</span>
                      <span className={`font-medium ${
                        lead.raw.commercialEligibility === 'eligible' ? 'text-[#5B7F63] dark:text-[#7ee787]' : 'text-[#A8763F] dark:text-[#f0883e]'
                      }`}>
                        {qualificationLabel}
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
                    aria-label="Previous lead (Arrow Left)"
                    title="Previous lead (k / ←)"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <span className="px-1 font-mono text-[10.5px]">
                    {currentIndex + 1} / {leadsQueue.length}
                  </span>
                  <button
                    onClick={handleNext}
                    disabled={!hasNext}
                    className={`p-1 rounded-full hover:bg-white dark:hover:bg-[#30363d] transition-colors ${
                      !hasNext ? 'opacity-30 cursor-not-allowed' : 'text-[#2C2924] dark:text-[#f0f6fc] cursor-pointer'
                    }`}
                    aria-label="Next lead (Arrow Right)"
                    title="Next lead (j / →)"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}

              <button
                type="button"
                onClick={handleModalClose}
                className="p-1.5 rounded-full hover:bg-[#F4F1EA] dark:hover:bg-[#30363d] text-[#8C8478] hover:text-[#2C2924] dark:hover:text-[#f0f6fc] transition-colors cursor-pointer"
                aria-label="Close dialog (Escape)"
                title="Close (Escape)"
              >
                <X className="h-5 w-5" />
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
                <span>{lead.manualOutreachAsset ? 'Manual outreach' : 'Outreach draft'}</span>
                {(lead.draft || lead.manualOutreachAsset) && <span className="h-1.5 w-1.5 rounded-full bg-[#5B7F63] dark:bg-[#3fb950]" />}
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
              <LeadQualityPanel lead={lead} reviewPacket={reviewPacket} onRecordConsent={recordConsent} onSuppress={suppressContact} controlBusy={controlBusy} consentSource={consentSource} onConsentSourceChange={setConsentSource} />
              {/* LEFT COLUMN: Core Proposition & Sales Angles (7 cols on desktop) */}
              <div className="lg:col-span-7 space-y-5">
                {/* 1. Strongest Sales Angle & Service Package */}
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3.5">
                  <div className="flex items-center gap-2 text-[#5B7F63] dark:text-[#7ee787] font-semibold text-[12px] uppercase tracking-wider">
                    <Zap className="h-4 w-4 text-[#A8763F] dark:text-[#f0883e] shrink-0" />
                    <span>Best opening</span>
                  </div>
                  <div className="p-3.5 rounded-xl bg-[#F6ECDC]/50 dark:bg-[rgba(210,153,34,0.12)] border border-[#E6D3B2] dark:border-[rgba(210,153,34,0.3)] text-[13.5px] font-medium text-[#2C2924] dark:text-[#f0f6fc] leading-relaxed break-words">
                    "{evidenceLimited ? 'Insufficient verified evidence for a sales opening. Complete identity, location, and contact verification first.' : lead.enrichment?.commercialGaps?.[0] || lead.enrichment?.conversionGaps?.[0] || lead.buyerIntelligence?.strongestSalesAngle || lead.enrichment?.summary || 'Review the current digital journey for missed customer enquiries.'}"
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div className="p-3 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] space-y-1">
                      <span className="text-[10.5px] font-semibold text-[#8C8478] dark:text-[#8b949e] uppercase block">
                        Suggested service
                      </span>
                      <span className="text-[12.5px] font-medium text-[#2C2924] dark:text-[#f0f6fc] block break-words">
                        {evidenceLimited ? 'Not recommended until evidence is verified' : lead.buyerIntelligence?.likelyServiceType || 'Modern Conversion Landing Page + WhatsApp Booking Funnel'}
                      </span>
                    </div>
                    <div className="p-3 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] space-y-1">
                      <span className="text-[10.5px] font-semibold text-[#8C8478] dark:text-[#8b949e] uppercase block">
                        Main opportunity
                      </span>
                      <span className="text-[12.5px] text-[#58524A] dark:text-[#c9d1d9] block break-words">
                        {evidenceLimited ? 'No grounded commercial opportunity was established.' : lead.buyerIntelligence?.commercialProblems?.[0] || 'Lack of automated lead capture resulting in lost customer inquiries.'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* 1B. Four-Dimension Conservative Routing Profile */}
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3.5">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2 text-indigo-700 dark:text-indigo-400 font-semibold text-[12px] uppercase tracking-wider">
                      <ShieldCheck className="h-4 w-4" />
                      <span>4-Dimension Routing Profile (§5, §15)</span>
                    </div>
                    {displayDisposition && (
                      <span className={`px-2.5 py-0.5 rounded-full text-[10.5px] font-bold uppercase ${
                        routingDisposition === 'hot' ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300 border border-rose-300' :
                        routingDisposition === 'warm' ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300 border border-amber-300' :
                        routingDisposition === 'nurture' ? 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300 border border-blue-300' :
                        'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border border-slate-300'
                      }`}>
                        {displayDisposition} Disposition
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
                    <div className="p-2.5 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d]">
                      <span className="text-[10px] font-semibold text-[#8C8478] dark:text-[#8b949e] uppercase block">Identity Conf</span>
                      <span className="text-[14px] font-bold text-slate-800 dark:text-white">
                        {lead.identityConfidence != null ? `${lead.identityConfidence}%` : 'Unknown'}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d]">
                      <span className="text-[10px] font-semibold text-[#8C8478] dark:text-[#8b949e] uppercase block">Commercial Fit</span>
                      <span className="text-[14px] font-bold text-emerald-700 dark:text-emerald-400">
                        {lead.commercialFit != null ? `${lead.commercialFit}%` : 'Unknown'}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d]">
                      <span className="text-[10px] font-semibold text-[#8C8478] dark:text-[#8b949e] uppercase block">Pain Evidence</span>
                      <span className="text-[14px] font-bold text-rose-700 dark:text-rose-400">
                        {lead.painEvidence != null ? `${lead.painEvidence}%` : 'Unknown'}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d]">
                      <span className="text-[10px] font-semibold text-[#8C8478] dark:text-[#8b949e] uppercase block">Contact Ladder</span>
                      <span className="text-[14px] font-bold text-indigo-700 dark:text-indigo-400">
                        {lead.contactability || lead.contactabilityGrade || (lead.raw?.phone ? 'C2' : 'C0')}
                      </span>
                    </div>
                  </div>

                  <div className={`rounded-xl border px-3 py-2 text-[11px] ${lead.raw?.contactVerification?.email === 'invalid' || !lead.raw?.email && !lead.enrichment?.detectedEmail ? 'border-amber-200 bg-amber-50/70 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200' : 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200'}`}>
                    <strong>Email workflow: </strong>
                    {lead.raw?.contactVerification?.email === 'invalid'
                      ? 'Blocked — email is invalid. Phone is fallback only.'
                      : (lead.raw?.email || lead.enrichment?.detectedEmail)
                        ? 'Email route observed; verify deliverability before sending.'
                        : 'No email route. Phone and social routes are research-only.'}
                  </div>

                  {lead.status === 'verification_required' && (() => {
                    const manualOnly = Boolean(lead.enrichment?.promptInjectionDetected || (lead.verificationReasons || []).some((reason) => /prompt injection|instruction-like|external.*metadata/i.test(reason)));
                    const nextCheck = lead.nextReviewAt || lead.recheckAfter;
                    return (
                      <div className={`rounded-xl border px-3 py-2 text-[11px] ${manualOnly ? 'border-amber-200 bg-amber-50/70 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200' : 'border-blue-200 bg-blue-50/70 text-blue-900 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-200'}`}>
                        <strong>{manualOnly ? 'Manual verification required: ' : 'Automated re-verification: '}</strong>
                        {manualOnly
                          ? 'This lead is held because external content looked instruction-like. An operator must review it before processing can resume.'
                          : nextCheck
                            ? `The lead will be checked again ${new Date(nextCheck).toLocaleString()}. Scoring is paused until verification succeeds.`
                            : 'This lead is queued for an automatic verification retry. Scoring is paused until verification succeeds.'}
                      </div>
                    );
                  })()}

                  {(lead.nurtureReason || lead.recheckAfter) && (
                    <div className="p-3 rounded-xl bg-blue-50/70 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900 text-[11.5px] text-blue-900 dark:text-blue-200 space-y-1">
                      {lead.nurtureReason && <div><strong className="font-semibold">Nurture Reason:</strong> {lead.nurtureReason}</div>}
                      {lead.recheckAfter && <div><strong className="font-semibold">Scheduled Recheck:</strong> {new Date(lead.recheckAfter).toLocaleDateString()}</div>}
                    </div>
                  )}
                </div>

                {lead.decisionSummary && (
                  <div className="bg-[#F2F6F3] dark:bg-[rgba(46,160,67,0.12)] border border-[#CDDCC9] dark:border-[rgba(46,160,67,0.3)] rounded-2xl p-5 shadow-xs space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#2E4A35] dark:text-[#7ee787] font-semibold text-[12px] uppercase tracking-wider">Decision summary</span>
                      <span className="text-[11px] font-bold text-[#5B7F63] dark:text-[#7ee787]">{lead.decisionSummary.contactabilityRung}</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[12px]">
                      <div><span className="text-[10px] uppercase text-[#8C8478] block">Door</span><strong>{lead.decisionSummary.door}</strong><p className="mt-1 text-slate-700 dark:text-slate-300">{lead.decisionSummary.doorQuote}</p></div>
                      <div><span className="text-[10px] uppercase text-[#8C8478] block">Money proof</span><p>{lead.decisionSummary.moneyProof}</p><span className="text-[10px] uppercase text-[#8C8478] block mt-2">Why now</span><p>{lead.decisionSummary.whyNow}</p></div>
                      <div><span className="text-[10px] uppercase text-[#8C8478] block">Pain evidence</span><p>{lead.decisionSummary.painEvidence}</p></div>
                      <div><span className="text-[10px] uppercase text-[#8C8478] block">Customer math</span><p>{lead.decisionSummary.oneExtraCustomerMath}</p></div>
                    </div>
                  </div>
                )}

                {/* Score availability: do not confuse early-stage scores with the final score. */}
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-indigo-700 dark:text-indigo-400 font-semibold text-[12px] uppercase tracking-wider">Score availability</span>
                    <span className={`text-[10.5px] font-semibold px-2 py-0.5 rounded-full ${finalScore != null ? 'bg-[#E9F0E9] text-[#3F5A45]' : scoreStatus === 'Scoring unavailable' ? 'bg-[#FFF4F1] text-[#A85F4F]' : 'bg-[#FFF8E8] text-[#8A6427]'}`}>{scoreStatus}</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                    <div className="p-2.5 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d]"><span className="text-[10px] text-[#8C8478] block">Final score</span><strong>{finalScore != null ? `${finalScore}/100` : 'Not available'}</strong></div>
                    <div className="p-2.5 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d]"><span className="text-[10px] text-[#8C8478] block">Prequalification</span><strong>{prequalificationScore != null ? `${prequalificationScore}/100` : 'Not observed'}</strong></div>
                    <div className="p-2.5 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d]"><span className="text-[10px] text-[#8C8478] block">Yield readiness</span><strong>{yieldScore != null ? `${yieldScore}/100` : 'Not assessed'}</strong></div>
                    <div className="p-2.5 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d]"><span className="text-[10px] text-[#8C8478] block">Sales value</span><strong>{salesValueScore != null ? `${salesValueScore}/100` : 'Not calculated'}</strong></div>
                  </div>
                  {finalScore == null && <p className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">{lead.status === 'verification_required' ? 'Final scoring is intentionally paused while this lead is re-verified. The four-dimension values above are a deterministic routing baseline.' : 'Final LLM scoring did not run for this lead. The four-dimension values above are a deterministic routing baseline; they are not a replacement for the final score'}{lead.status !== 'verification_required' && lead.errorMessage ? `: ${lead.errorMessage}` : lead.status !== 'verification_required' ? '.' : ''}</p>}
                  {scoreStatus === 'Scoring unavailable' && lead.errorMessage && <p className="text-[11px] text-[#A85F4F] dark:text-[#ff7b72]">{lead.errorMessage}</p>}
                </div>

                {/* 1C. Harvested Signals & 45-Day Freshness Telemetry */}
                {lead.signalHarvest && (
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 text-indigo-700 dark:text-indigo-400 font-semibold text-[12px] uppercase tracking-wider">
                        <Sparkles className="h-4 w-4" />
                        <span>Harvested Signals & Temporal Freshness (§2, §3)</span>
                      </div>
                      <span className="text-[10.5px] font-semibold text-slate-500">
                        {(lead.signalHarvest.signals || []).length} Signals Emitted
                      </span>
                    </div>

                    <div className="rounded-xl border border-[#CDDCC9] dark:border-[rgba(46,160,67,0.3)] bg-[#F2F6F3] dark:bg-[rgba(46,160,67,0.12)] px-3 py-2 text-[11px] text-[#3D6B4E] dark:text-[#7ee787]">
                      <strong>Money evidence: {(lead.signalHarvest.moneyEvidenceQuality || 'unknown').replace(/_/g, ' ')}</strong>
                      <span className="block mt-0.5 text-[#58524A] dark:text-[#c9d1d9]">{lead.signalHarvest.moneyEvidenceSummary || 'Commercial activity evidence has not been classified. This is not a spend estimate.'}</span>
                    </div>

                    {/* Pain cause clusters (R4/W5): pain is scored by underlying
                        cause — max within a cause, summed across causes — so
                        correlated evidence about one problem no longer inflates
                        the score. */}
                    {(lead.signalHarvest.painClusters?.length ?? 0) > 0 && (
                      <div className="rounded-xl border border-rose-200 dark:border-rose-900/40 bg-rose-50/60 dark:bg-rose-950/20 px-3 py-2.5 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-300">Pain by root cause</span>
                          <span className="text-[10px] text-rose-500 dark:text-rose-400">painScore {lead.signalHarvest.painScore}/100</span>
                        </div>
                        <p className="text-[10px] text-rose-500/80 dark:text-rose-400/80 -mt-1">Strongest evidence per cause (correlated signals about one problem are not double-counted).</p>
                        <div className="space-y-1.5">
                          {(lead.signalHarvest.painClusters || []).map((cluster, ci) => (
                            <div key={ci} className="flex items-center gap-2">
                              <div className="flex-1">
                                <div className="flex items-center justify-between text-[11px]">
                                  <span className="font-medium text-rose-800 dark:text-rose-200 capitalize">{cluster.label}</span>
                                  <span className="text-rose-600 dark:text-rose-300 font-mono">+{cluster.contribution}</span>
                                </div>
                                <div className="mt-0.5 h-1.5 rounded-full bg-rose-100 dark:bg-rose-900/40 overflow-hidden">
                                  <div className="h-full bg-rose-500 dark:bg-rose-400 rounded-full" style={{ width: `${Math.min(100, cluster.contribution)}%` }} />
                                </div>
                                <div className="mt-0.5 text-[9.5px] text-rose-500/70 dark:text-rose-400/70 font-mono">
                                  {cluster.signalTypes.join(', ')}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="space-y-2">
                      {(lead.signalHarvest.signals || []).map((sig, idx) => {
                        const isFresh = sig.freshness == null || sig.freshness >= 0.7;
                        const sigValue = (sig.value ?? {}) as Record<string, unknown>;
                        const isDirectional = sig.type === 'directional_review_pain' || sig.type === 'form_capture_at_risk' || sigValue.directional === true || sigValue.capped === true;
                        const isCaptureTest = sig.type === 'measured_capture_failure';
                        const isProxy = sig.type === 'slow_response_badge' || sig.type === 'missing_response_badge' || sig.type === 'unanswered_public_questions';
                        const isFormFailure = ['form_action_broken', 'form_capture_at_risk', 'embedded_widget_broken', 'inquiry_form_mobile_broken', 'inquiry_form_broken', 'booking_path_broken'].includes(sig.type);
                        return (
                          <div
                            key={idx}
                            className="p-3 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] space-y-1.5"
                          >
                            <div className="flex items-center justify-between gap-2 flex-wrap text-[11px]">
                              <div className="flex items-center gap-1.5">
                                <span className={`px-2 py-0.5 rounded-full font-bold uppercase text-[9.5px] ${
                                  sig.kind === 'money' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' :
                                  sig.kind === 'pain' ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300' :
                                  'bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300'
                                }`}>
                                  {sig.kind}
                                </span>
                                <strong className="text-slate-900 dark:text-white font-mono text-[11px]">
                                  {sig.type}
                                </strong>
                                {isCaptureTest && (
                                  <span className="px-1.5 py-0.5 rounded-full text-[8.5px] font-bold uppercase bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-300" title="Confirmed by a live, non-destructive inquiry-path probe (no message was submitted)">
                                    ✦ Capture test
                                  </span>
                                )}
                                {isProxy && (
                                  <span className="px-1.5 py-0.5 rounded-full text-[8.5px] font-bold uppercase bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300" title="Observable proxy of capture failure (responsiveness / unanswered public questions)">
                                    proxy
                                  </span>
                                )}
                                {isDirectional && (
                                  <span className="px-1.5 py-0.5 rounded-full text-[8.5px] font-bold uppercase bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" title="Directional / capped evidence — informs prioritization but cannot alone clear a hard gate">
                                    directional
                                  </span>
                                )}
                                {isFormFailure && (
                                  <span className="px-1.5 py-0.5 rounded-full text-[8.5px] font-bold uppercase bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300" title="Form or booking widget delivery failure / broken action endpoint">
                                    form failure
                                  </span>
                                )}
                              </div>

                              <div className="flex items-center gap-2">
                                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${sig.corroborated ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'}`} title={sig.corroborated ? 'Supported by independent evidence' : 'Single-source or unverified evidence'}>
                                  {sig.corroborated ? '✓ Corroborated' : 'Single-source'}
                                </span>
                                {sig.freshness != null && (
                                  <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${
                                    isFresh
                                      ? 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300'
                                      : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                                  }`}>
                                    {isFresh ? '🔥' : '⏳'} {Math.round(sig.freshness * 100)}% Fresh
                                  </span>
                                )}
                                <span className="text-slate-400 text-[10.5px]">Weight: +{sig.weight}</span>
                              </div>
                            </div>

                            <p className="text-[12px] text-slate-700 dark:text-slate-300">
                              {sig.detail}
                            </p>

                            <div className="text-[10.5px] text-slate-400 flex items-center justify-between pt-1 border-t border-slate-100 dark:border-slate-800">
                              <span>Source: {sig.source}</span>
                              <span>Observed: {new Date(sig.observedAt).toLocaleDateString()}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* 1D. Offer Strategy & Proof Asset Specification */}
                {lead.offerAssessment && (
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3.5">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400 font-semibold text-[12px] uppercase tracking-wider">
                        <Award className="h-4 w-4" />
                        <span>Offer Strategy & Proof Asset (§10, §12)</span>
                      </div>
                      <div className="flex items-center gap-2">
                        {lead.offerAssessment.offerTier && (
                          <span className="px-2.5 py-0.5 rounded-full text-[10.5px] font-bold bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300 border border-purple-300">
                            Tier {lead.offerAssessment.offerTier}
                          </span>
                        )}
                        <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold capitalize ${
                          lead.offerAssessment.verdict === 'pursue' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' :
                          lead.offerAssessment.verdict === 'review' ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300' :
                          'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                        }`}>
                          Verdict: {lead.offerAssessment.verdict} ({lead.offerAssessment.confidence}% conf)
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="p-3 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] space-y-1">
                        <span className="text-[10px] font-semibold text-[#8C8478] dark:text-[#8b949e] uppercase block">Primary Offer Family</span>
                        <span className="text-[13px] font-semibold text-[#2C2924] dark:text-[#f0f6fc] block capitalize">
                          {lead.offerAssessment.primaryOffer.replace(/_/g, ' ')}
                        </span>
                        <span className="text-[11px] text-slate-500 block">
                          Est. Deal Value: ${lead.offerAssessment.estimatedDealValue.toLocaleString()} · Target Fee: ${lead.offerAssessment.monthlyFeeTarget}/mo
                        </span>
                      </div>

                      {lead.offerAssessment.proofAssetSpec && (
                        <div className="p-3 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] space-y-1">
                          <span className="text-[10px] font-semibold text-[#8C8478] dark:text-[#8b949e] uppercase block">Proof Asset Spec</span>
                          <span className="text-[12.5px] font-medium text-[#2C2924] dark:text-[#f0f6fc] block capitalize">
                            {lead.offerAssessment.proofAssetSpec.assetType.replace(/_/g, ' ')}
                          </span>
                          <span className="text-[11px] text-slate-500 block truncate" title={lead.offerAssessment.proofAssetSpec.headlineFact}>
                            Headline: "{lead.offerAssessment.proofAssetSpec.headlineFact}"
                          </span>
                        </div>
                      )}
                    </div>

                    {lead.offerAssessment.pitchAngle && (
                      <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-[12.5px] text-emerald-950 dark:text-emerald-200">
                        <strong className="font-semibold block mb-0.5 text-emerald-800 dark:text-emerald-300">Grounded Pitch Angle:</strong>
                        "{lead.offerAssessment.pitchAngle}"
                      </div>
                    )}

                    {lead.offerAssessment.reasoning && (
                      <p className="text-[11.5px] text-[#8C8478] dark:text-[#8b949e]">
                        <strong className="font-semibold text-slate-700 dark:text-slate-300">Strategy Reasoning:</strong> {lead.offerAssessment.reasoning}
                      </p>
                    )}
                  </div>
                )}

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
                        <span>{industryProfile.displayName || industryProfile.categoryKeywords[0]} rubric · avg deal: {industryProfile.avgDealSize}</span>
                      </span>
                    )}
                  </div>
                  {industryProfile && (
                    <p className="text-[10.5px] text-[#8C8478] dark:text-[#8b949e]">
                      Supporting legacy score detail: need ×{industryProfile.weights.need}, viability ×{industryProfile.weights.viability}, contact ×{industryProfile.weights.reachability}, fit ×{industryProfile.weights.fit}, timing ×{industryProfile.weights.timing}. Routing is determined by the four dimensions above.
                    </p>
                  )}
                  {!lead.scoring && (
                    <p className="rounded-xl border border-[#E7C98B] bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] px-3 py-2 text-[11px] text-[#8A6427] dark:text-[#f2cc60]">
                      The seven-dimension score was not run because this lead stopped at an earlier qualification or verification gate. Dashes below mean not evaluated, not zero.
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

                <LeadReviewBreakdown lead={lead} temporalTriggers={reviewPacket?.temporal?.triggers || []} />

                {/* 4. Likely Objections & Rebuttals */}
                {lead.buyerIntelligence?.likelyObjections && lead.buyerIntelligence.likelyObjections.length > 0 && (
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                    <span className="font-semibold text-[11.5px] text-[#8C8478] dark:text-[#8b949e] uppercase tracking-wider block">
                      Likely objections
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {lead.buyerIntelligence.likelyObjections.map((obj, idx) => (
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
                      {lead.buyerIntelligence?.decisionMakerName ? `${lead.buyerIntelligence.decisionMakerNameConfidence || lead.buyerIntelligence.decisionMakerConfidence}% evidence` : lead.buyerIntelligence?.decisionMakerConfidence == null ? 'Not verified' : `${lead.buyerIntelligence.decisionMakerConfidence}% inferred`}
                    </span>
                  </div>

                  <div>
                  {lead.buyerIntelligence?.decisionMakerName && (
                      <span className="text-[14.5px] font-semibold text-[#2C2924] dark:text-[#f0f6fc] block">
                        {lead.buyerIntelligence.decisionMakerName}
                      </span>
                    )}
                    <span className="text-[14.5px] font-semibold text-[#2C2924] dark:text-[#f0f6fc] capitalize block">
                      {lead.buyerIntelligence?.likelyDecisionMakerRole || 'Not identified'}
                    </span>
                    <p className="text-[11.5px] text-[#8C8478] dark:text-[#8b949e] mt-1 italic break-words">
                      {lead.buyerIntelligence?.decisionMakerEvidence?.[0] || 'No decision-maker evidence was recorded.'}
                    </p>
                  </div>
                  {lead.raw.decisionMakerResearch && (
                    <div className="rounded-xl border border-[#BFD6C3] dark:border-[#3d6245] bg-[#F3F8F1] dark:bg-[rgba(63,129,75,0.12)] p-3 space-y-1.5 text-[11px]">
                      <div className="flex items-center justify-between gap-2"><span className="font-semibold text-[#4B6B53] dark:text-[#8ddb8d]">Named decision-maker research</span><span>{lead.raw.decisionMakerResearch.confidence}%</span></div>
                      <p className="text-[#58524A] dark:text-[#c9d1d9]"><strong>{lead.raw.decisionMakerResearch.name}</strong> · {lead.raw.decisionMakerResearch.role}</p>
                      <p className="text-[#68756B] dark:text-[#8b949e]">{lead.raw.decisionMakerResearch.evidence}</p>
                      {lead.raw.decisionMakerResearch.sourceUrl && <a href={lead.raw.decisionMakerResearch.sourceUrl} target="_blank" rel="noreferrer" className="text-[#5C7690] dark:text-[#79c0ff] hover:underline truncate block">Open research source</a>}
                    </div>
                  )}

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
                        <span className={`font-medium truncate max-w-[210px] ${lead.raw?.contactVerification?.email === 'invalid' ? 'text-[#A85F4F]' : 'text-[#2C2924] dark:text-[#f0f6fc]'}`}>{lead.enrichment?.detectedEmail || 'Unverified'}{lead.raw?.contactVerification?.email === 'invalid' ? ' · invalid — do not use' : ''}</span>
                    </div>
                    {/* Email provenance. Operators must be able to tell a
                        self-published business address (high reply rate) from
                        an SMTP-inferred role pattern (low reply rate). */}
                    {(lead.enrichment?.detectedEmail || lead.raw?.email) && (() => {
                      const emailValue = (lead.enrichment?.detectedEmail || lead.raw?.email || '').toLowerCase();
                      const discoverySources = lead.raw?.discoverySources || [];
                      const evidenceRecord = (lead.enrichment?.contactDiscovery?.emails || [])
                        .find((entry) => entry.value?.toLowerCase() === emailValue);
                      const evidenceSource = evidenceRecord?.source;
                      const cameFromApify = discoverySources.includes('apify_contact_email');

                      const provenance = cameFromApify
                        ? { label: 'Published on Google listing', tone: 'emerald', note: 'The business itself published this address on its Google Business Profile.' }
                        : evidenceSource === 'prospera_deep_crawl'
                        ? { label: 'Found on contact page', tone: 'emerald', note: 'Extracted from the business website contact/about page.' }
                        : evidenceSource === 'prospera_social_bio'
                        ? { label: 'Found in social bio', tone: 'sky', note: 'Extracted from a public social profile bio.' }
                        : evidenceSource === 'prospera_inference'
                        ? { label: 'Pattern-inferred (unpublished)', tone: 'amber', note: 'Generated from a common role pattern and MX-checked. The business never published this address.' }
                        : evidenceSource === 'official_site'
                        ? { label: 'Found on website', tone: 'emerald', note: 'Extracted from the business website HTML.' }
                        : { label: 'Source not recorded', tone: 'slate', note: 'No provenance was captured for this address.' };

                      const toneClass = provenance.tone === 'emerald'
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-900'
                        : provenance.tone === 'sky'
                        ? 'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-900'
                        : provenance.tone === 'amber'
                        ? 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-900'
                        : 'bg-slate-50 text-slate-700 border-slate-200 dark:bg-slate-900/60 dark:text-slate-300 dark:border-slate-700';

                      return (
                        <div className="flex items-start justify-between gap-3">
                          <span className="text-[#8C8478] dark:text-[#8b949e]">Email source:</span>
                          <span className="text-right">
                            <span className={`inline-block px-1.5 py-0.5 rounded-md border text-[10px] font-bold ${toneClass}`} title={provenance.note}>
                              {provenance.label}
                            </span>
                            <span className="block mt-1 text-[10px] text-[#8C8478] dark:text-[#8b949e] max-w-[210px]">
                              {provenance.note}
                            </span>
                          </span>
                        </div>
                      );
                    })()}
                    {(lead.enrichment?.detectedSocials || []).length > 0 && (
                      <div className="flex items-start justify-between gap-3">
                        <span className="text-[#8C8478] dark:text-[#8b949e]">Website socials:</span>
                        <span className="font-medium text-right text-[#2C2924] dark:text-[#f0f6fc]">{lead.enrichment?.detectedSocials?.join(', ')}</span>
                      </div>
                    )}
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
                        {lead.buyerIntelligence.buyingTriggers.slice(0, 8).map((trigger) => <span key={String(trigger)} className="px-2 py-1 rounded-lg bg-[#F6ECDC] dark:bg-[rgba(210,153,34,0.12)] text-[#8A6427] dark:text-[#f2cc60] border border-[#E6D3B2] dark:border-[rgba(210,153,34,0.3)] text-[10.5px]">{String(trigger).replace(/_/g, ' ')}</span>)}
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
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Commercial eligibility</span><strong className="capitalize">{reviewPacket.reviewChecks.eligibility.status || 'Unknown'}</strong></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Evidence confidence</span><strong>{reviewPacket.reviewChecks.eligibility.confidence != null ? `${reviewPacket.reviewChecks.eligibility.confidence}/100` : 'Unknown'}</strong><p className="text-[#8C8478] mt-1">Evidence quality, not conversion probability.</p></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Phone</span><strong className="capitalize">{String(reviewPacket.reviewChecks.contact?.phoneVerification || 'Unknown').replace(/_/g, ' ')}</strong></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Phone validity</span><strong className="capitalize">{reviewPacket.reviewChecks.contact.phoneProviderValid === true ? 'provider verified' : reviewPacket.reviewChecks.contact.phoneProviderValid === false ? 'invalid' : 'unknown'}</strong><p className="text-[#8C8478] mt-1 capitalize">{reviewPacket.reviewChecks.contact.phoneLineType || 'line type unknown'}</p></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">WhatsApp</span><strong className="capitalize">{reviewPacket.reviewChecks.contact.whatsappConfirmed ? 'confirmed' : String(reviewPacket.reviewChecks.contact.whatsappVerification || 'unknown').replace(/_/g, ' ')}</strong><p className="text-[#8C8478] mt-1">A mobile number alone is not proof</p></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Email</span><strong className="capitalize">{String(reviewPacket.reviewChecks.contact?.emailVerification || 'Unknown').replace(/_/g, ' ')}</strong></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Website</span><strong className="capitalize">{reviewPacket.reviewChecks.website?.secondaryCrawlConfirmed ? 'secondary crawl confirmed' : String(reviewPacket.reviewChecks.website?.existence || 'unknown').replace(/_/g, ' ')}</strong><p className="text-[#8C8478] mt-1">{reviewPacket.reviewChecks.website?.secondaryCrawlConfirmed ? `${reviewPacket.reviewChecks.website.secondaryCrawl.pagesInspected} page(s) observed${reviewPacket.reviewChecks.website.directExistence ? `; direct check was ${String(reviewPacket.reviewChecks.website.directExistence).replace(/_/g, ' ')}` : ''}` : reviewPacket.reviewChecks.website?.listedUrl ? 'URL observed' : 'URL not observed'}</p></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Booking path</span><strong className="capitalize">{String(reviewPacket.reviewChecks.website?.booking || 'unknown').replace(/_/g, ' ')}</strong></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Inquiry form</span><strong className="capitalize">{String(reviewPacket.reviewChecks.website?.form || 'unknown').replace(/_/g, ' ')}</strong></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Mobile / SSL</span><strong className="capitalize">{String(reviewPacket.reviewChecks.website?.mobile || 'unknown').replace(/_/g, ' ')} · {String(reviewPacket.reviewChecks.website?.ssl || 'unknown').replace(/_/g, ' ')}</strong></div>
                    </div>
                  ) : (
                    <p className="text-[11.5px] text-[#8C8478]">Loading evidence checks…</p>
                  )}
                  {(lead.verificationReasons || []).length > 0 && (
                    <div className="rounded-xl border border-[#E7C98B] dark:border-[#6e561c] bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] p-3 text-[11px]">
                      <span className="font-medium text-[#8A6427] dark:text-[#f2cc60]">Verification reasons</span>
                      <ul className="list-disc pl-4 mt-1 space-y-1 text-[#58524A] dark:text-[#c9d1d9]">{lead.verificationReasons.map((reason, index) => <li key={`${reason}-${index}`}>{reason}</li>)}</ul>
                    </div>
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
                      Quality: {lead.enrichment?.websiteQuality || 'Unknown'}{lead.enrichment?.websiteQualityStatus === 'provisional' ? ' · provisional' : ''}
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
                              <span className="capitalize">{page.pageType} · {page.wordCount ?? '—'} words{page.conversionSignals ? ` · ${Object.values(page.conversionSignals).filter(Boolean).length} conversion signals` : ''}</span>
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
                          <div className="flex items-center justify-between gap-2"><a href={evidence.url} target="_blank" rel="noreferrer" className="font-medium text-[#5C7690] dark:text-[#79c0ff] hover:underline truncate">{evidence.title}</a><span className="capitalize text-[#8C8478] dark:text-[#8b949e]">{String(evidence.match || 'unknown').replace(/_/g, ' ')}</span></div>
                          <p className="text-[#8C8478] dark:text-[#8b949e] line-clamp-2">{evidence.snippet}</p>
                        </div>
                      ))}
                    </div>
                  )}
                  {lead.enrichment?.externalSources?.sourcesEvaluated?.length > 0 && (
                    <div className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] p-3 space-y-2 text-[11px]">
                      <div className="flex items-center justify-between"><span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc]">Approved external sources</span><span className="text-[#8C8478] dark:text-[#8b949e]">Feature-flagged</span></div>
                      <div className="flex flex-wrap gap-1.5">{lead.enrichment.externalSources.sourcesEvaluated.map((source: string) => <span key={source} className="rounded-full bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] px-2 py-1 capitalize">{source.replace(/_/g, ' ')}</span>)}</div>
                      <p className="text-[#8C8478] dark:text-[#8b949e]">These sources are corroboration inputs only; they do not override verified identity or gate decisions.</p>
                    </div>
                  )}
                  {registryConflict && (
                    <div className="rounded-xl border border-[#E3A39A] bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.12)] p-3 text-[11px] text-[#8A4B3C] dark:text-[#ffaba5]">
                      <strong>Company registry conflict:</strong> Companies House reports {companiesHouse?.companyName || 'a matched company'} as {companiesHouse?.companyStatus}. This does not prove the operating business is closed, but the identity requires manual verification before relying on it.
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
                      {lead.enrichment.signals.map((sig, idx) => (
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
                    {(lead.enrichment.websiteQualityEvidence || []).length > 0 && (
                      <p className="text-[11px] text-[#58524A] dark:text-[#c9d1d9]">Quality basis: {lead.enrichment.websiteQualityEvidence?.join(' ')}</p>
                    )}
                    {lead.enrichment.websiteAudit.coverage < 70 && (
                      <p className="text-[11px] text-[#8A6427] dark:text-[#f2cc60]">Audit coverage is limited; missing features are unknown, not confirmed absent.</p>
                    )}
                    <details className="pt-1">
                      <summary className="cursor-pointer text-[11px] font-medium text-[#5C7690] dark:text-[#79c0ff]">Show audit dimensions</summary>
                      <div className="grid grid-cols-2 gap-1.5 pt-2 text-[10.5px]">
                        {(Object.entries(lead.enrichment.websiteAudit.dimensions || {}) as Array<[string, { score?: number; max?: number; status?: string }]>).map(([name, dimension]) => (
                          <div key={name} className="rounded-lg bg-[#FAF8F4] dark:bg-[#21262d] p-2">
                            <span className="capitalize text-[#8C8478] dark:text-[#8b949e] block">{name.replace(/([A-Z])/g, ' $1')}</span>
                            <strong>{dimension.score ?? '—'}/{dimension.max ?? '—'} · {dimension.status || 'Unknown'}</strong>
                          </div>
                        ))}
                      </div>
                    </details>
                    {lead.enrichment.pageSpeed && (
                      <div className="rounded-xl border border-[#CAD8E2] dark:border-[rgba(88,166,255,0.35)] bg-[#F4F8FB] dark:bg-[rgba(56,139,253,0.12)] p-3 space-y-2 text-[11px]">
                        <div className="flex items-center justify-between gap-2"><span className="font-semibold text-[#5C7690] dark:text-[#79c0ff]">PageSpeed Insights · mobile</span><span className="text-[#8C8478]">{new Date(lead.enrichment.pageSpeed.fetchedAt).toLocaleDateString()}</span></div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2"><span>Performance: <strong>{lead.enrichment.pageSpeed.performanceScore ?? '—'}</strong></span><span>Accessibility: <strong>{lead.enrichment.pageSpeed.accessibilityScore ?? '—'}</strong></span><span>SEO: <strong>{lead.enrichment.pageSpeed.seoScore ?? '—'}</strong></span><span>Best practices: <strong>{lead.enrichment.pageSpeed.bestPracticesScore ?? '—'}</strong></span></div>
                      </div>
                    )}
                    {(lead.enrichment.conversionOpportunities || []).length > 0 && (
                      <div className="pt-2 border-t border-[#F0EBE0] dark:border-[#30363d] space-y-1">
                        <span className="text-[11px] font-semibold text-[#8C8478] dark:text-[#8b949e]">Conversion opportunities</span>
                        {(lead.enrichment.conversionOpportunities || []).map((opportunity) => (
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
                        onChange={(e) => setOutcomeStatus(e.target.value as SalesOutcomeStatus)}
                        className="w-full bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] rounded-xl px-3 py-2 text-[12px] text-[#2C2924] dark:text-[#f0f6fc]"
                      >
                        <option value="contacted">Contacted / Dispatched</option>
                        <option value="replied">Replied (Active)</option>
                        <option value="interested">Interested / Warm Lead</option>
                        <option value="meeting_booked">Meeting Booked</option>
                        <option value="proposal_sent">Proposal Sent</option>
                        <option value="won">Deal Won 🎉</option>
                        <option value="lost">Deal Lost</option>
                        <option value="nurture">Nurture</option>
                      </select>
                    </div>

                    {outcomeStatus === 'won' && (
                      <div className="grid grid-cols-3 gap-2">
                        <input type="number" min="0" value={revenueAmount} onChange={(e) => setRevenueAmount(e.target.value)} placeholder="Amount" className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] px-3 py-2 text-[12px]" />
                        <input value={revenueCurrency} onChange={(e) => setRevenueCurrency(e.target.value.toUpperCase().slice(0, 3))} placeholder="USD" className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] px-3 py-2 text-[12px]" />
                        <select value={revenueType} onChange={(e) => setRevenueType(e.target.value as typeof revenueType)} className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] px-3 py-2 text-[12px]"><option value="one_time">One-time</option><option value="recurring">Recurring</option><option value="unknown">Unknown</option></select>
                      </div>
                    )}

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
              {lead.manualOutreachAsset && !lead.draft && (
                <div className="rounded-2xl border border-[#BFD6C3] dark:border-[#3d6245] bg-[#F3F8F1] dark:bg-[rgba(63,129,75,0.12)] p-5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#4B6B53] dark:text-[#8ddb8d]">{lead.manualOutreachAsset.title}</span>
                    <span className="text-[10px] uppercase tracking-wide text-[#8C8478]">Manual only</span>
                  </div>
                  <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-[#3F4D42] dark:text-[#c9d1d9]">{lead.manualOutreachAsset.message}</p>
                      <ul className="list-disc pl-4 space-y-1 text-[11px] text-[#68756B] dark:text-[#8b949e]">{(lead.manualOutreachAsset.instructions || []).map((instruction, index) => <li key={`${instruction}-${index}`}>{instruction}</li>)}</ul>
                  <button type="button" onClick={() => void recordManualOutreach()} disabled={manualOutreachBusy} className="rounded-lg bg-[#5B7F63] hover:bg-[#4B6B53] text-white px-3 py-1.5 text-[11px] disabled:opacity-50">{manualOutreachBusy ? 'Recording…' : 'Record manual outreach'}</button>
                </div>
              )}
              {!lead.manualOutreachAsset ? (
              <>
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

                {/* 4 Touch Selectors */}
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2.5">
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
                        Day 3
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

                  <button
                    onClick={() => setActiveTouchKey('touch4')}
                    className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer min-w-0 ${
                      activeTouchKey === 'touch4'
                        ? 'bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.18)] border-[#5B7F63] dark:border-[#3fb950] shadow-xs ring-1 ring-[#5B7F63]/30'
                        : 'bg-[#FAF8F4] dark:bg-[#21262d] border-[#EAE4D9] dark:border-[#30363d] hover:bg-[#F5F2EB] dark:hover:bg-[#2d333b]'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1 gap-1">
                      <span className="font-semibold text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc]">Touch 4</span>
                      <span className="text-[10px] px-2 py-0.5 rounded bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.2)] text-[#A85F4F] dark:text-[#ff7b72] font-medium shrink-0">
                        Day 15
                      </span>
                    </div>
                    <p className="text-[11px] text-[#8C8478] dark:text-[#8b949e] truncate">Final check-in</p>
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
              </>
              ) : null}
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

              {/* Review breakdown is placed directly below score breakdown in the left overview column. */}

              {/* Meta advertising evidence */}
              {lead.raw.adMonitoring && <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                <div className="flex items-center justify-between gap-3"><div><span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc]">Meta advertising evidence</span><p className="text-[11px] text-[#8C8478] dark:text-[#8b949e] mt-1">Commercial activity evidence only; active ads do not prove revenue, spend, or ROI.</p></div><span className="rounded-full px-2.5 py-1 text-[10.5px] bg-[#E9EEF2] text-[#5C7690]">{lead.raw.adMonitoring.status.replace(/_/g, ' ')}</span></div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px]">
                  <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Active ads</span><strong>{lead.raw.adMonitoring.activeAdCount}</strong></div>
                  <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Sustained</span><strong>{lead.raw.adMonitoring.sustainedDays != null ? lead.raw.adMonitoring.sustainedDays + ' days' : 'Unknown'}</strong></div>
                  <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Match confidence</span><strong>{Math.round(lead.raw.adMonitoring.matchConfidence * 100)}%</strong></div>
                  <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Country queried</span><strong>{lead.raw.adMonitoring.countryQueried || 'Unknown'}</strong></div>
                  <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Observed</span><strong>{lead.raw.adMonitoring.observedAt ? new Date(lead.raw.adMonitoring.observedAt).toLocaleDateString() : 'Unknown'}</strong></div>
                </div>
                {lead.raw.adMonitoring.skipReason && <p className="text-[11px] text-[#8C8478]">Lookup status: {lead.raw.adMonitoring.skipReason.replace(/_/g, ' ')}. This is unknown evidence, not proof that the business has no ads.</p>}
                {lead.raw.adMonitoring.landingUrls.length > 0 && <div><span className="font-medium text-[11px]">Landing pages</span>{lead.raw.adMonitoring.landingUrls.map((url) => <a key={url} href={url} target="_blank" rel="noreferrer" className="block truncate text-[11px] text-[#5C7690] mt-1">{url}</a>)}</div>}
                {lead.raw.adMonitoring.adTexts.length > 0 && <div><span className="font-medium text-[11px]">Observed ad copy</span>{lead.raw.adMonitoring.adTexts.slice(0, 3).map((text, index) => <p key={index} className="mt-1 text-[11px] line-clamp-2">{text}</p>)}</div>}
                {lead.raw.adMonitoring.snapshotUrls.length > 0 && <div><span className="font-medium text-[11px]">Ad snapshots</span>{lead.raw.adMonitoring.snapshotUrls.map((url) => <a key={url} href={url} target="_blank" rel="noreferrer" className="ml-2 text-[11px] text-[#5C7690]">Open snapshot</a>)}</div>}
              </div>}

              {lead.raw.competitiveContext && (
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                  <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc]">Same-run competitive context</span>
                  <p className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">Compared with {lead.raw.competitiveContext.cohortSize} {lead.raw.competitiveContext.cohortLabel} discovered in this run.</p>
                  <div className="space-y-1 text-[11px] text-[#58524A] dark:text-[#c9d1d9]">{(lead.raw.competitiveContext.comparisonEvidence || []).map((item, index) => <p key={index}>• {item}</p>)}</div>
                </div>
              )}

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
              {(lead.scoring?.evidenceWarnings || []).length > 0 && <div className="rounded-2xl border border-[#E7C98B] dark:border-[#6e561c] bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] p-5 space-y-2"><span className="font-semibold text-[12px] uppercase tracking-wider text-[#8A6427] dark:text-[#f2cc60]">Scoring evidence warnings</span><ul className="list-disc pl-4 text-[11px] text-[#58524A] dark:text-[#c9d1d9] space-y-1">{lead.scoring.evidenceWarnings.map((warning, index) => <li key={`${warning}-${index}`}>{warning}</li>)}</ul></div>}

              {lead.contactStrategy && (
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc]">Contact strategy</span>
                      <p className="text-[11px] text-[#8C8478] dark:text-[#8b949e] mt-1">The recommended person, channel, sender, and next step.</p>
                    </div>
                    <span className="rounded-full px-2.5 py-1 text-[10.5px] bg-[#E9EEF2] dark:bg-[rgba(88,166,255,0.12)] text-[#5C7690] dark:text-[#79c0ff] capitalize">{String(lead.contactStrategy.decision || 'needs_review').replace(/_/g, ' ')}</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                    <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Contact</span><strong className="capitalize">{lead.contactStrategy.targetRole}</strong><p className="text-[#8C8478] mt-1">{lead.contactStrategy.targetIdentityConfidence}% confidence</p></div>
                    <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Best channel</span><strong className="capitalize">{lead.contactStrategy.recommendedChannel}</strong><p className="text-[#8C8478] mt-1">{lead.contactStrategy.channelConfidence}% confidence</p></div>
                    {lead.contactStrategy.channelPrior && <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Channel prior</span><strong className="capitalize">{Array.isArray(lead.contactStrategy.channelPrior.preferred) ? lead.contactStrategy.channelPrior.preferred.slice(0, 3).join(' → ') : 'Unknown'}</strong><p className="text-[#8C8478] mt-1">{lead.contactStrategy.channelPrior.reason || 'No reason recorded.'}</p></div>}
                    <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Sender</span><strong className="capitalize">{lead.contactStrategy.senderMode}</strong><p className="text-[#8C8478] mt-1 truncate">{lead.contactStrategy.senderIdentity}</p></div>
                    <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">Draft route</span><strong className="capitalize">{lead.contactStrategy.draftingChannel || 'Manual'}</strong><p className="text-[#8C8478] mt-1">{lead.contactStrategy.usedModel ? 'Reviewed with model' : 'Rule-based route'}</p></div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11.5px]">
                  <div><span className="font-medium text-[#58524A] dark:text-[#c9d1d9] block mb-1">How to approach</span><p className="text-[#58524A] dark:text-[#c9d1d9] leading-relaxed">{lead.contactStrategy.approach}</p></div>
                  <div><span className="font-medium text-[#58524A] dark:text-[#c9d1d9] block mb-1">Why this route</span><p className="text-[#58524A] dark:text-[#c9d1d9] leading-relaxed">{lead.contactStrategy.reason}</p></div>
                  {lead.manualOutreachAsset && (
                    <div className="rounded-xl border border-[#BFD6C3] dark:border-[#3d6245] bg-[#F3F8F1] dark:bg-[rgba(63,129,75,0.12)] p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#4B6B53] dark:text-[#8ddb8d]">{lead.manualOutreachAsset.title}</span>
                        <span className="text-[10px] uppercase tracking-wide text-[#8C8478]">Manual only</span>
                      </div>
                      <p className="whitespace-pre-wrap text-[11.5px] leading-relaxed text-[#3F4D42] dark:text-[#c9d1d9]">{lead.manualOutreachAsset.message}</p>
                      <ul className="list-disc pl-4 space-y-1 text-[10.5px] text-[#68756B] dark:text-[#8b949e]">
                        {(lead.manualOutreachAsset.instructions || []).map((instruction, index) => <li key={`${instruction}-${index}`}>{instruction}</li>)}
                      </ul>
                      <button type="button" onClick={() => void recordManualOutreach()} disabled={manualOutreachBusy} className="rounded-lg bg-[#5B7F63] hover:bg-[#4B6B53] text-white px-3 py-1.5 text-[10.5px] disabled:opacity-50">
                        {manualOutreachBusy ? 'Recording…' : 'Record manual outreach'}
                      </button>
                    </div>
                  )}
                  </div>
                  <div className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] p-3"><span className="font-medium text-[#A8763F] dark:text-[#f0883e] block mb-1">Strongest angle</span><p className="text-[11.5px] text-[#58524A] dark:text-[#c9d1d9]">{lead.contactStrategy.strongestAngle}</p></div>
                  {lead.outreachBundle && <div className="rounded-xl border border-[#CAD8E2] dark:border-[rgba(88,166,255,0.35)] bg-[#F4F8FB] dark:bg-[rgba(56,139,253,0.12)] p-3 text-[11px] space-y-1"><div className="flex items-center justify-between"><span className="font-semibold text-[#5C7690] dark:text-[#79c0ff]">Unified outreach bundle</span><span>{lead.outreachBundle.evidenceClaimIds?.length || 0} evidence links</span></div><p className="text-[#58524A] dark:text-[#c9d1d9]">{lead.outreachBundle.draft ? `Structured ${lead.outreachBundle.draft.channel} sequence ready.` : lead.outreachBundle.manualAsset ? `${lead.outreachBundle.manualAsset.title} ready for manual use.` : 'Strategy saved; asset still requires research.'}</p></div>}
                  {(lead.contactStrategy.researchNeeded?.length > 0 || lead.contactStrategy.risks?.length > 0) && <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px]">
                    {lead.contactStrategy.researchNeeded?.length > 0 && <div className="rounded-xl bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] p-3"><span className="font-medium text-[#8A6427] dark:text-[#f2cc60] block mb-1">Research needed</span><ul className="list-disc pl-4 space-y-1 text-[#58524A] dark:text-[#c9d1d9]">{lead.contactStrategy.researchNeeded.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul></div>}
                    {lead.contactStrategy.risks?.length > 0 && <div className="rounded-xl bg-[#F5E9E5] dark:bg-[rgba(248,81,73,0.12)] p-3"><span className="font-medium text-[#8A4B3C] dark:text-[#ffaba5] block mb-1">Risks</span><ul className="list-disc pl-4 space-y-1 text-[#58524A] dark:text-[#c9d1d9]">{lead.contactStrategy.risks.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul></div>}
                  </div>}
                </div>
              )}

              {/* Contact and social research evidence */}
              <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc]">Contact research</span>
                    <p className="text-[11px] text-[#8C8478] dark:text-[#8b949e] mt-1">Observed routes, provider checks, and uncertainty are kept separate.</p>
                  </div>
                  <span className="rounded-full px-2.5 py-1 text-[10.5px] bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.16)] text-[#3F5A45] dark:text-[#7ee787]">{contactResearch.length} provider checks</span>
                </div>

                {contactDiscovery && (
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px]">
                    {[
                      ['Emails observed', contactDiscovery.emails?.length || 0],
                      ['Phones observed', contactDiscovery.phones?.length || 0],
                      ['Contact pages', contactDiscovery.contactPages?.length || 0],
                      ['Forms', contactDiscovery.contactForms?.length || 0],
                      ['WhatsApp links', contactDiscovery.whatsappLinks?.length || 0],
                    ].map(([label, count]) => <div key={label} className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">{label}</span><strong>{count}</strong></div>)}
                  </div>
                )}

                {emailDomainMismatch && (
                  <div className="rounded-xl border border-[#E3A39A] bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.12)] p-3 text-[11px] text-[#8A4B3C] dark:text-[#ffaba5]">
                    <strong>Identity mismatch:</strong> {observedEmail} does not belong to the observed website domain {websiteHost}. It is retained as raw evidence only and is excluded from contact routes and outreach.
                  </div>
                )}

                {contactResearch.length > 0 ? (
                  <div className="space-y-2">
                    {contactResearch.map((record, index) => (
                      <div key={`${record.provider}-${record.observedAt}-${index}`} className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] p-3 text-[11px]">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc] capitalize">{record.provider === 'zerobounce' ? 'ZeroBounce' : record.provider === 'twilio' ? 'Twilio Lookup' : record.provider === 'veriphone' ? 'Veriphone' : record.provider}</span>
                          <span className={`rounded-full px-2 py-0.5 capitalize ${record.status === 'completed' ? 'bg-[#E9F0E9] text-[#3F5A45] dark:bg-[rgba(46,160,67,0.16)] dark:text-[#7ee787]' : record.status === 'failed' ? 'bg-[#F5E9E5] text-[#8A4B3C] dark:bg-[rgba(248,81,73,0.12)] dark:text-[#ffaba5]' : 'bg-[#FFF8E8] text-[#8A6427] dark:bg-[rgba(210,153,34,0.12)] dark:text-[#f2cc60]'}`}>{record.status}</span>
                        </div>
                        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[#58524A] dark:text-[#c9d1d9]">
                          {record.email && <span>Email: <strong>{record.email}</strong> · {record.emailStatus || 'unknown'}</span>}
                          {record.phoneNormalized && <span>Phone: <strong>{record.phoneNormalized}</strong></span>}
                          {record.phoneValid != null && <span>Number: <strong>{record.phoneValid ? 'provider verified' : 'invalid'}</strong></span>}
                          {record.phoneLineType && <span>Line: <strong className="capitalize">{record.phoneLineType}</strong></span>}
                        </div>
                        {record.evidence?.length > 0 && <p className="mt-1.5 text-[#8C8478] dark:text-[#8b949e]">{record.evidence.join(' ')}</p>}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11.5px] text-[#8C8478] dark:text-[#8b949e]">No paid contact-research provider was used for this lead. Publicly observed contact routes remain above.</p>
                )}

                {contactDiscovery && (contactDiscovery.emails?.length > 0 || contactDiscovery.phones?.length > 0 || contactDiscovery.contactPages?.length > 0 || contactDiscovery.contactForms?.length > 0 || contactDiscovery.whatsappLinks?.length > 0) && (
                  <div className="space-y-1.5 text-[11px]">
                    <span className="font-medium text-[#58524A] dark:text-[#c9d1d9]">Evidence links and observed values</span>
                    {[...(contactDiscovery.emails || []), ...(contactDiscovery.phones || [])].slice(0, 6).map((item, index) => <p key={`${item.kind}-${item.value}-${index}`} className="text-[#8C8478] dark:text-[#8b949e] break-all"><strong className="capitalize">{item.kind}</strong>: {item.value} · {String(item.match || 'unknown').replace('_', ' ')} · {item.sourceUrl}</p>)}
                    {[...(contactDiscovery.contactPages || []), ...(contactDiscovery.contactForms || []), ...(contactDiscovery.whatsappLinks || [])].slice(0, 6).map((url, index) => <a key={`${url}-${index}`} href={url} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-[#5C7690] dark:text-[#79c0ff] hover:underline break-all"><ExternalLink className="h-3 w-3 shrink-0" />{url}</a>)}
                  </div>
                )}
              </div>

              <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc]">Social research</span>
                    <p className="text-[11px] text-[#8C8478] dark:text-[#8b949e] mt-1">Category-aware selection excludes Instagram here; P1 leads may inspect up to two profiles.</p>
                  </div>
                  <span className="rounded-full px-2.5 py-1 text-[10.5px] bg-[#E9EEF2] dark:bg-[rgba(88,166,255,0.12)] text-[#5C7690] dark:text-[#79c0ff]">{socialProfiles.length} scraped</span>
                </div>
                <p className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">{candidateSocialLinks.length ? `${candidateSocialLinks.length} non-Instagram candidate link${candidateSocialLinks.length === 1 ? '' : 's'} found; ${socialProfiles.length ? 'the selected profile result is shown below.' : 'none has returned data yet.'}` : 'No non-Instagram social links were discovered for this lead.'}</p>
                {socialProfiles.length > 0 && <div className="space-y-2">{socialProfiles.map((profile, index) => <div key={`${profile.platform}-${profile.handle || index}`} className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] p-3 text-[11px]"><div className="flex items-center justify-between gap-2 flex-wrap"><span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc] capitalize">{profile.platform} {profile.handle ? `· ${profile.handle}` : ''}</span><span className="capitalize text-[#5C7690] dark:text-[#79c0ff]">{profile.identityStatus || 'unverified'} · {profile.identityConfidence ?? 0}% match</span></div><div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[#58524A] dark:text-[#c9d1d9]"><span>Source: <strong>{profile.dataSource === 'lobstr' ? 'Lobstr.io' : profile.dataSource}</strong></span>{profile.followerCount != null && <span>Followers: <strong>{Number(profile.followerCount).toLocaleString()}</strong></span>}{profile.linkedWebsiteOrContact && <a href={profile.linkedWebsiteOrContact} target="_blank" rel="noreferrer" className="text-[#5C7690] dark:text-[#79c0ff] hover:underline">Profile/site link</a>}</div>{profile.identityEvidence?.length ? <p className="mt-1.5 text-[#8C8478] dark:text-[#8b949e]">{profile.identityEvidence.join(' ')}</p> : null}</div>)}</div>}
              </div>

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
                  <div className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] p-3">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[#8C8478]">Lead-level provider cost</span>
                      <strong>${Number(reviewPacket.costs?.totalUsd || 0).toFixed(4)}</strong>
                    </div>
                    {reviewPacket.costs?.entries?.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {reviewPacket.costs.entries.map((entry: any, index: number) => (
                          <span key={`${entry.provider}-${entry.stage}-${index}`} className="rounded-full bg-white dark:bg-[#161b22] px-2 py-0.5 border border-[#EAE4D9] dark:border-[#30363d] text-[10px]">
                            {entry.provider} · {entry.stage} · ${Number(entry.amountUsd || 0).toFixed(4)}
                          </span>
                        ))}
                      </div>
                    ) : <p className="mt-1 text-[10px] text-[#8C8478]">No provider charges recorded for this lead.</p>}
                  </div>
                  {reviewPacket.temporal?.triggers?.length > 0 && <div className="rounded-xl border border-[#E7C98B] dark:border-[#6e561c] bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] p-3 space-y-1.5"><span className="font-semibold text-[#8A6427] dark:text-[#f2cc60]">Changes detected</span>{reviewPacket.temporal.triggers.map((trigger: any, index: number) => <div key={`${trigger.id || 'trigger'}-${index}`} className="text-[11px] text-[#58524A] dark:text-[#c9d1d9]"><strong>{String(trigger.type || 'evidence change').replace(/_/g, ' ')}</strong>{` · ${JSON.stringify(trigger.previousValue)} → ${JSON.stringify(trigger.currentValue)}`}<div className="text-[#8C8478] mt-0.5">Detected {trigger.detectedAt ? new Date(trigger.detectedAt).toLocaleString() : 'unknown'} · expires {trigger.expiresAt ? new Date(trigger.expiresAt).toLocaleDateString() : 'unknown'} · {trigger.status || 'active'}</div>{trigger.evidence?.length ? <div className="mt-0.5">{trigger.evidence.join(' ')}</div> : null}</div>)}</div>}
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
                    {reviewPacket.sourceObservations?.map((observation: any, index: number) => (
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
          <div className="text-[11.5px] text-[#8C8478] dark:text-[#8b949e]">
            {actionError ? (
              <span className="text-[#A85F4F] dark:text-[#ff7b72] font-medium">{actionError}</span>
            ) : (
              'Human approval required before sending'
            )}
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <button
              type="button"
              onClick={handleModalClose}
              className="px-4 py-1.5 rounded-xl text-[12px] font-medium text-[#58524A] dark:text-[#c9d1d9] bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] hover:bg-[#F2EFE8] dark:hover:bg-[#30363d] transition-colors cursor-pointer"
            >
              Cancel
            </button>
            {['awaiting_approval', 'verification_required', 'qualified_no_contact', 'nurture'].includes(lead.status) && (
              <>
                <input
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  placeholder="Optional rejection reason"
                  className="w-40 sm:w-52 px-3 py-1.5 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] text-[11.5px] text-[#2C2924] dark:text-[#f0f6fc]"
                />
                <button
                  onClick={async () => {
                    if (actionBusy) return;
                    setActionBusy(true);
                    setActionError(null);
                    try {
                      await onRejectLead(lead.id, reviewId, rejectionReason);
                      setReviewState('completed');
                      setReviewId(undefined);
                      onClose();
                    } catch (err: any) {
                      if (err?.isConflict || err?.status === 409) {
                        setReviewState('conflict');
                        setActionError('Conflict: This lead was modified concurrently. Please refresh.');
                      } else {
                        setActionError(err?.message || 'Could not reject this lead.');
                      }
                    } finally {
                      setActionBusy(false);
                    }
                  }}
                  disabled={actionBusy}
                  className="px-4 py-1.5 rounded-xl text-[12px] font-medium text-[#A85F4F] dark:text-[#ff7b72] bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.18)] hover:bg-[#F9DDD8] dark:hover:bg-[rgba(248,81,73,0.28)] transition-colors cursor-pointer disabled:opacity-50"
                >
                  {actionBusy ? 'Processing…' : 'Reject lead'}
                </button>
                {lead.status === 'awaiting_approval' && <button
                  onClick={async () => {
                    if (isSynthetic || actionBusy) return;
                    setActionBusy(true);
                    setActionError(null);
                    try {
                      await onApprove(lead.id, reviewId);
                      setReviewState('completed');
                      setReviewId(undefined);
                      onClose();
                    } catch (err: any) {
                      if (err?.isConflict || err?.status === 409) {
                        setReviewState('conflict');
                        setActionError('Conflict: This lead was modified concurrently. Please refresh.');
                      } else {
                        setActionError(err?.message || 'Could not approve this lead.');
                      }
                    } finally {
                      setActionBusy(false);
                    }
                  }}
                  disabled={isSynthetic || actionBusy}
                  className={`px-5 py-1.5 rounded-xl text-[12px] font-medium transition-colors cursor-pointer ${
                    isSynthetic || actionBusy
                      ? 'bg-[#F4F1EA] dark:bg-[#21262d] text-[#B3AA9C] dark:text-[#6e7681] cursor-not-allowed'
                      : 'bg-[#5B7F63] hover:bg-[#4B6B53] text-white shadow-xs'
                  }`}
                >
                  {actionBusy ? 'Approving…' : 'Approve Outreach'}
                </button>}
              </>
            )}

            {onQueueForReview && hasColdEmailRouteForUi(lead) && ['verification_required', 'qualified_no_contact', 'nurture'].includes(lead.status) && (
              <button
                type="button"
                disabled={actionBusy || isSynthetic}
                onClick={async () => {
                  if (actionBusy || isSynthetic) return;
                  setActionBusy(true);
                  setActionError(null);
                  try {
                    await onQueueForReview(lead.id);
                  } catch (err: any) {
                    setActionError(err?.message || 'Could not queue this lead for operator review.');
                  } finally {
                    setActionBusy(false);
                  }
                }}
                className="px-4 py-1.5 rounded-xl text-[12px] font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 transition-colors disabled:opacity-50"
              >
                <ClipboardCheck className="h-3.5 w-3.5 inline mr-1" />
                {actionBusy ? 'Queuing…' : 'Queue for operator review'}
              </button>
            )}

            {lead.status === 'approved' && (
              <button
                onClick={async () => {
                  if (isSynthetic || actionBusy) return;
                  setActionBusy(true);
                  setActionError(null);
                  try {
                    await onSend(lead.id);
                    setReviewState('completed');
                    setReviewId(undefined);
                    onClose();
                  } catch (err: any) {
                    if (err?.isConflict || err?.status === 409) {
                      setReviewState('conflict');
                      setActionError('Conflict: This lead was modified concurrently. Please refresh.');
                    } else {
                      setActionError(err?.message || 'Could not dispatch this lead.');
                    }
                  } finally {
                    setActionBusy(false);
                  }
                }}
                disabled={isSynthetic || actionBusy || (lead.draft?.channel === 'email' && !emailDispatchEnabled)}
                className="px-5 py-1.5 rounded-xl text-[12px] font-medium bg-[#5C7690] hover:bg-[#48637F] text-white flex items-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shadow-xs"
              >
                <Send className="h-3.5 w-3.5" />
                {actionBusy ? 'Recording…' : 'Record Simulated Dispatch'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
