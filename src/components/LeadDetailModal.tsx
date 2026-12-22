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
  Building2,
} from 'lucide-react';
import { LeadRecord, LostReason, OutreachTouch, LeadTruthClaim, SalesOutcomeStatus } from '../types';
import { getIndustryProfile } from '../../lib/leadEngine/industryProfiles';
import { LeadQualityPanel } from './LeadQualityPanel';
import { LeadReviewBreakdown } from './LeadReviewBreakdown';
import { LeadDetailErrorBoundary } from './LeadDetailErrorBoundary';
import { canTransitionLead } from '../../lib/leadEngine/leadStateMachine';
import {
  approvalBlocker,
  channelLabel,
  contactGrade,
  dispositionLabel,
  formatValue,
  humanize,
  priorityLabel,
  statusLabel,
} from '../lib/labels';
import { useEscapeKey } from '../lib/useEscapeKey';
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
  onOverrideScore?: (leadId: string, score: number, reviewId?: string, reason?: string) => Promise<any>;
  onSaveDraft: (
    leadId: string,
    message: string,
    subject: string | null,
    channel: 'whatsapp' | 'email',
    sequence?: any,
    reviewId?: string
  ) => Promise<any>;
  onSend: (leadId: string) => Promise<any> | void;
  onUpdateOutcome?: (leadId: string, status: SalesOutcomeStatus, lostReason?: string, notes?: string, revenue?: { amount?: number; currency?: string; type?: 'one_time' | 'recurring' | 'unknown' }) => Promise<any>;
  leadsQueue?: LeadRecord[];
  onNavigateLead?: (leadId: string) => void;
}

/** Only results that the server accepts from the lead's current stage. */
const allowedOutcomes = (lead: LeadRecord) => OUTCOME_OPTIONS.filter((status) => canTransitionLead(lead.status, status));
const firstOutcome = (lead: LeadRecord): SalesOutcomeStatus => {
  const allowed = allowedOutcomes(lead);
  const saved = lead.salesOutcome?.status;
  return saved && allowed.includes(saved) ? saved : allowed[0] || 'contacted';
};

function hasColdEmailRouteForUi(lead: LeadRecord): boolean {
  const email = lead.enrichment?.detectedEmail || lead.raw?.email;
  if (!email || lead.raw?.contactVerification?.email === 'invalid') return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

type DetailTab = 'cockpit' | 'draft' | 'trace';
type TouchKey = 'touch1' | 'touch2' | 'touch3' | 'touch4';
type DraftSequence = Record<TouchKey, OutreachTouch>;

const TOUCH_KEYS: TouchKey[] = ['touch1', 'touch2', 'touch3', 'touch4'];
const DEFAULT_DELAY_DAYS: Record<TouchKey, number> = { touch1: 0, touch2: 3, touch3: 8, touch4: 15 };

function readSequence(lead: LeadRecord): DraftSequence {
  const saved = lead.draft?.sequence;
  const touch = (key: TouchKey): OutreachTouch => ({
    subject: saved?.[key]?.subject ?? (key === 'touch1' ? lead.draft?.subject ?? null : null),
    message: saved?.[key]?.message ?? (key === 'touch1' ? lead.draft?.message ?? '' : ''),
    delayDays: saved?.[key]?.delayDays ?? DEFAULT_DELAY_DAYS[key],
  });
  return { touch1: touch('touch1'), touch2: touch('touch2'), touch3: touch('touch3'), touch4: touch('touch4') };
}

const CLAIM_STATUS: Record<string, string> = {
  corroborated: 'Two or more sources agree',
  single_source: 'One source',
  stale: 'Out of date',
  conflicted: 'Sources disagree',
  active: 'Current',
  expired: 'Expired',
};

const OUTCOME_OPTIONS: SalesOutcomeStatus[] = [
  'contacted', 'replied', 'interested', 'meeting_booked', 'proposal_sent', 'won', 'not_interested', 'lost', 'nurture',
];

const SCORE_PARTS: Array<{ key: string; label: string; max: number; field: string; olderField?: string }> = [
  { key: 'websiteOpportunity', label: 'Room to improve website', max: 25, field: 'websiteOpportunityScore', olderField: 'needScore' },
  { key: 'commercialValue', label: 'Business value', max: 20, field: 'commercialValueScore' },
  { key: 'abilityToPay', label: 'Can afford it', max: 15, field: 'abilityToPayScore' },
  { key: 'buyingIntentTiming', label: 'Good timing', max: 15, field: 'buyingIntentTimingScore', olderField: 'timingScore' },
  { key: 'reachability', label: 'Easy to contact', max: 10, field: 'directReachabilityScore' },
  { key: 'decisionMakerAccess', label: 'Reaches the owner', max: 10, field: 'decisionMakerAccessScore' },
  { key: 'serviceFit', label: 'Fits your service', max: 5, field: 'serviceFitScore' },
];
const scorePart = (lead: LeadRecord, part: (typeof SCORE_PARTS)[number]): number | null => {
  const scoring = lead.scoring as unknown as Record<string, number | undefined> | undefined;
  return scoring?.[part.field] ?? (part.olderField ? scoring?.[part.olderField] : undefined) ?? null;
};

const EVIDENCE_LABELS: Record<string, string> = {
  verified: 'Strong evidence',
  supported: 'Good evidence',
  thin: 'Weak evidence',
  unknown: 'Evidence not rated',
};

/** Keeps the chosen tab while stepping through leads; everything else starts fresh for each lead. */
export const LeadDetailModal: React.FC<LeadDetailModalProps> = (props) => {
  const { lead, isOpen, onClose } = props;
  const [activeTab, setActiveTab] = useState<DetailTab>('cockpit');

  useEffect(() => {
    if (!isOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    setActiveTab('cockpit');
    return () => previous?.focus?.();
  }, [isOpen]);

  if (!isOpen || !lead) return null;
  return (
    <LeadDetailErrorBoundary key={lead.id} onClose={onClose}>
      <LeadDetailDialog {...props} lead={lead} activeTab={activeTab} setActiveTab={setActiveTab} />
    </LeadDetailErrorBoundary>
  );
};

const LeadDetailDialog: React.FC<
  Omit<LeadDetailModalProps, 'lead'> & { lead: LeadRecord; activeTab: DetailTab; setActiveTab: (tab: DetailTab) => void }
> = ({
  lead,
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
  activeTab,
  setActiveTab,
}) => {
  const modalRef = React.useRef<HTMLDivElement>(null);

  const [reviewState, setReviewState] = useState<'not_started' | 'active' | 'completed' | 'expired' | 'conflict'>('not_started');
  const [reviewId, setReviewId] = useState<string | undefined>();
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNote, setActionNote] = useState<string | null>(null);
  const [activeTouchKey, setActiveTouchKey] = useState<TouchKey>('touch1');
  const [identityResolutionBusy, setIdentityResolutionBusy] = useState<string | null>(null);
  const [identityResolutionMessage, setIdentityResolutionMessage] = useState<string | null>(null);

  const [sequence, setSequence] = useState<DraftSequence>(() => readSequence(lead));
  const [draftChannel, setDraftChannel] = useState<'whatsapp' | 'email'>(lead?.draft?.channel || 'email');
  const [manualOutreachBusy, setManualOutreachBusy] = useState(false);
  const [manualOutcome, setManualOutcome] = useState('sent_manually');
  const [manualMessage, setManualMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [isEditingDraft, setIsEditingDraft] = useState(false);
  const [copiedCurrent, setCopiedCurrent] = useState(false);
  const [copiedAll, setCopiedAll] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [isRejecting, setIsRejecting] = useState(false);

  // Outcome capture state
  const [outcomeStatus, setOutcomeStatus] = useState<SalesOutcomeStatus>(() => firstOutcome(lead));
  const [lostReason, setLostReason] = useState<LostReason | string>(lead?.salesOutcome?.lostReason || 'not_interested');
  const [outcomeNotes, setOutcomeNotes] = useState<string>(lead?.salesOutcome?.notes || '');
  const [revenueAmount, setRevenueAmount] = useState(String(lead?.salesOutcome?.revenueAmount ?? ''));
  const [revenueCurrency, setRevenueCurrency] = useState(lead?.salesOutcome?.revenueCurrency || 'USD');
  const [revenueType, setRevenueType] = useState<'one_time' | 'recurring' | 'unknown'>(lead?.salesOutcome?.revenueType || 'one_time');
  const [savingOutcome, setSavingOutcome] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [overrideScore, setOverrideScore] = useState(String(lead?.finalScore ?? lead?.scoring?.score ?? ''));
  const [scoreMessage, setScoreMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [scoreBusy, setScoreBusy] = useState(false);
  const [outcomeMessage, setOutcomeMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [outreachControl, setOutreachControl] = useState<any | null>(null);
  const [consentSource, setConsentSource] = useState('');
  const [controlBusy, setControlBusy] = useState(false);
  const [controlMessage, setControlMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [confirmSuppress, setConfirmSuppress] = useState(false);
  const [truthClaims, setTruthClaims] = useState<LeadTruthClaim[]>([]);
  const [truthLoading, setTruthLoading] = useState(false);
  const [reviewPacket, setReviewPacket] = useState<any | null>(null);
  const [reviewPacketError, setReviewPacketError] = useState<string | null>(null);

  const currentIndex = leadsQueue.findIndex((l) => l.id === lead.id);
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex >= 0 && currentIndex < leadsQueue.length - 1;

  const savedDraftKey = JSON.stringify([lead.draft?.channel, readSequence(lead)]);
  const hasUnsavedDraft = isEditingDraft && JSON.stringify([lead.draft?.channel, sequence]) !== savedDraftKey;

  /** Stops the operator from losing typed text by closing or moving on. */
  const canLeave = () => {
    if (!hasUnsavedDraft) return true;
    setActiveTab('draft');
    setActionError('You have unsaved changes in the draft. Save them or discard them first.');
    return false;
  };

  const goToLead = (offset: number) => {
    const target = leadsQueue[currentIndex + offset];
    if (currentIndex >= 0 && target && onNavigateLead && canLeave()) onNavigateLead(target.id);
  };
  const handlePrev = () => goToLead(-1);
  const handleNext = () => goToLead(1);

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

  const requestClose = () => {
    if (canLeave()) handleModalClose();
  };

  useEscapeKey(true, () => {
    // The first Escape leaves a text field, the next one closes the window.
    const focused = document.activeElement as HTMLElement | null;
    if (focused && ['INPUT', 'TEXTAREA', 'SELECT'].includes(focused.tagName) && modalRef.current?.contains(focused)) {
      focused.blur();
      return;
    }
    requestClose();
  });

  useEffect(() => {
    modalRef.current?.focus();
  }, []);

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
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowLeft' || e.key === 'k') handlePrev();
      else if (e.key === 'ArrowRight' || e.key === 'j') handleNext();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  const resolveIdentity = async (identityId: string, resolution: 'confirmed_duplicate' | 'confirmed_distinct') => {
    setIdentityResolutionBusy(identityId);
    setIdentityResolutionMessage(null);
    try {
      await apiClient.post(
        `/api/lead-identities/${identityId}/resolve`,
        { resolution, reason: `Reviewed from ${lead.raw.name} detail view.` }
      );
      setIdentityResolutionMessage(
        resolution === 'confirmed_duplicate' ? 'Marked as a duplicate.' : 'Marked as a different business.'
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
      setIdentityResolutionMessage(error instanceof Error ? error.message : 'That could not be saved. Please try again.');
    } finally {
      setIdentityResolutionBusy(null);
    }
  };

  const contactDiscovery = lead.enrichment?.contactDiscovery;
  const contactResearch = lead.enrichment?.contactResearch || [];
  const socialProfiles = lead.raw.socialProfiles?.length
    ? lead.raw.socialProfiles
    : lead.raw.socialProfile
      ? [lead.raw.socialProfile]
      : [];
  const candidateSocialLinks = (lead.raw.socialLinks || []).filter((link) => link.platform !== 'instagram');

  const contactForChannel = (channel: 'email' | 'whatsapp') =>
    channel === 'email' ? lead.enrichment?.detectedEmail || lead.raw?.email || '' : lead.raw?.phone || '';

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

  const saveContactRule = async (path: string, extra: Record<string, string>, success: string) => {
    const contact = contactForChannel(draftChannel);
    if (!contact) return;
    setControlBusy(true);
    setControlMessage(null);
    try {
      const payload = await apiClient.post<any>(path, { channel: draftChannel, contact, ...extra }, undefined, outreachControlSchema);
      if (payload?.control) setOutreachControl(payload.control);
      setControlMessage({ text: success, ok: true });
      void loadReviewPacket();
    } catch (error) {
      setControlMessage({ text: error instanceof Error ? error.message : 'That could not be saved. Please try again.', ok: false });
    } finally {
      setControlBusy(false);
      setConfirmSuppress(false);
    }
  };
  const recordConsent = () =>
    saveContactRule('/api/outreach/consent', { source: consentSource.trim() || 'operator_ui' }, 'Permission saved.');
  const suppressContact = () =>
    saveContactRule('/api/outreach/opt-out', { reason: 'Suppressed from lead review' }, 'Added to the do-not-contact list.');

  const recordManualOutreach = async () => {
    if (!lead.manualOutreachAsset || manualOutreachBusy) return;
    setManualOutreachBusy(true);
    setManualMessage(null);
    try {
      await apiClient.post(`/api/leads/${lead.id}/manual-outreach`, {
        channel: lead.manualOutreachAsset.channel,
        outcome: manualOutcome,
      });
      setManualMessage({ text: 'Saved. Prospera did not send anything itself.', ok: true });
      void loadReviewPacket();
    } catch (error) {
      setManualMessage({ text: error instanceof Error ? error.message : 'That could not be saved. Please try again.', ok: false });
    } finally {
      setManualOutreachBusy(false);
    }
  };

  const isMounted = React.useRef(true);
  useEffect(() => {
    isMounted.current = true;
    return () => { isMounted.current = false; };
  }, []);

  const loadReviewPacket = async () => {
    setTruthLoading(true);
    try {
      const packet = await apiClient.get<any>(`/api/leads/${lead.id}/review-packet`, undefined, reviewPacketSchema);
      if (!isMounted.current) return;
      setReviewPacket(packet);
      setTruthClaims(packet?.truthClaims || []);
      setReviewPacketError(null);
    } catch (error) {
      if (!isMounted.current) return;
      setReviewPacketError(error instanceof Error ? error.message : 'These details could not be loaded.');
      try {
        const payload = await apiClient.get<any>(`/api/leads/${lead.id}/truth`, undefined, truthClaimsListSchema);
        if (isMounted.current) setTruthClaims(Array.isArray(payload) ? payload : payload?.claims || []);
      } catch {
        if (isMounted.current) setTruthClaims([]);
      }
    } finally {
      if (isMounted.current) setTruthLoading(false);
    }
  };

  // Runs when the stage changes, not on every background refresh of the lead.
  // Refreshes arrive every few seconds during a search and used to restart the
  // review and wipe whatever the operator was typing.
  useEffect(() => {
    void loadReviewPacket();
    setOutcomeStatus(firstOutcome(lead));
    if (lead.status !== 'awaiting_approval') {
      setReviewState('not_started');
      setReviewId(undefined);
      return;
    }
    let cancelled = false;
    apiClient
      .post<any>(`/api/leads/${lead.id}/review/start`, undefined, undefined, humanReviewRecordSchema)
      .then((review) => {
        if (!cancelled && review?.id) {
          setReviewId(review.id);
          setReviewState('active');
        }
      })
      .catch((err) => {
        if (!cancelled && (err?.isConflict || err?.status === 409)) setReviewState('conflict');
      });
    return () => { cancelled = true; };
  }, [lead.id, lead.status]);

  // Take in a draft that was written or saved elsewhere, unless it is being edited here.
  useEffect(() => {
    if (isEditingDraft) return;
    setSequence(readSequence(lead));
    if (lead.draft) setDraftChannel(lead.draft.channel);
  }, [savedDraftKey]);

  useEffect(() => {
    setOverrideScore(String(lead.finalScore ?? lead.scoring?.score ?? ''));
  }, [lead.finalScore, lead.scoring?.score]);

  useEffect(() => { void refreshOutreachControl(draftChannel); }, [draftChannel, lead.id]);

  const copyText = async (text: string, markCopied: (value: boolean) => void) => {
    try {
      await navigator.clipboard.writeText(text);
      markCopied(true);
      setTimeout(() => { if (isMounted.current) markCopied(false); }, 2000);
    } catch {
      setActionError('Your browser blocked copying. Select the text and copy it yourself.');
    }
  };
  const touchText = (touch: OutreachTouch) =>
    draftChannel === 'email' && touch.subject ? `Subject: ${touch.subject}\n\n${touch.message}` : touch.message;

  const handleCopyCurrent = () => copyText(touchText(sequence[activeTouchKey]), setCopiedCurrent);
  const handleCopyAll = () =>
    copyText(
      TOUCH_KEYS.filter((key) => sequence[key].message)
        .map((key) => `Message ${TOUCH_KEYS.indexOf(key) + 1} (day ${sequence[key].delayDays})\n\n${touchText(sequence[key])}`)
        .join('\n\n----------\n\n'),
      setCopiedAll
    );
  const discardDraftChanges = () => {
    setSequence(readSequence(lead));
    setIsEditingDraft(false);
    setActionError(null);
  };

  const handleSaveDraftContent = async () => {
    setSavingDraft(true);
    setActionError(null);
    try {
      const mainMsg = sequence.touch1.message || '';
      const mainSub = sequence.touch1.subject || null;
      await onSaveDraft(lead.id, mainMsg, mainSub, draftChannel, sequence, reviewId);
      setIsEditingDraft(false);
      setActionNote('Draft saved.');
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'The draft could not be saved. Your text is still here.');
    } finally {
      setSavingDraft(false);
    }
  };

  const handleSaveOutcome = async () => {
    if (!onUpdateOutcome) return;
    setSavingOutcome(true);
    setOutcomeMessage(null);
    try {
      await onUpdateOutcome(lead.id, outcomeStatus, outcomeStatus === 'lost' ? lostReason : undefined, outcomeNotes, outcomeStatus === 'won' ? { amount: revenueAmount ? Number(revenueAmount) : undefined, currency: revenueCurrency, type: revenueType } : undefined);
      setOutcomeMessage({ text: 'Saved.', ok: true });
    } catch (error) {
      setOutcomeMessage({ text: error instanceof Error ? error.message : 'The result could not be saved.', ok: false });
    } finally {
      setSavingOutcome(false);
    }
  };

  const handleOverrideScore = async () => {
    const score = Number(overrideScore);
    if (!onOverrideScore || overrideScore.trim() === '' || !Number.isFinite(score) || score < 0 || score > 100) {
      setScoreMessage({ text: 'Enter a number from 0 to 100.', ok: false });
      return;
    }
    setScoreBusy(true);
    setScoreMessage(null);
    try {
      await onOverrideScore(lead.id, score, reviewId, 'Human reviewer override');
      setScoreMessage({ text: 'Score changed.', ok: true });
    } catch (error) {
      setScoreMessage({ text: error instanceof Error ? error.message : 'The score could not be changed.', ok: false });
    } finally {
      setScoreBusy(false);
    }
  };

  /** One path for the footer buttons: busy state, errors, and closing on success. */
  const runDecision = async (action: () => Promise<any> | void, failure: string, closeAfter = true) => {
    if (actionBusy) return;
    setActionBusy(true);
    setActionError(null);
    setActionNote(null);
    try {
      await action();
      if (closeAfter) {
        setReviewState('completed');
        setReviewId(undefined);
        onClose();
      }
    } catch (err: any) {
      if (err?.code === 'STATE_CONFLICT' || err?.code === 'INVALID_LEAD_TRANSITION') setReviewState('conflict');
      setActionError(err?.message || failure);
    } finally {
      if (isMounted.current) setActionBusy(false);
    }
  };

  const finalScore = (lead.finalScore ?? lead.scoring?.score) || null;
  const prequalificationScore = lead.raw?.prequalificationScore ?? null;
  const yieldScore = lead.yieldScore ?? lead.raw?.yieldAssessment?.yieldScore ?? null;
  const salesValueScore = lead.raw?.salesValueScore ?? null;
  const routingBaselineAvailable = lead.identityConfidence != null || lead.commercialFit != null || lead.painEvidence != null || lead.contactability != null;
  const scoreStatus = finalScore != null
    ? 'Final score'
    : routingBaselineAvailable
    ? 'First estimate only'
    : lead.status === 'verification_required'
    ? 'Score on hold'
    : lead.status === 'failed' || Boolean(lead.errorMessage)
    ? 'Scoring failed'
    : 'Not scored yet';
  const priority = lead.priority || lead.scoring?.priority || null;
  const confidence = lead.scoring?.evidenceConfidence ?? null;
  const evidenceTier = lead.scoring?.evidenceTier || (confidence === null ? 'unknown' : confidence >= 70 ? 'verified' : confidence >= 50 ? 'supported' : confidence > 0 ? 'thin' : 'unknown');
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
    ? 'Details not confirmed yet'
    : lead.raw?.commercialEligibility === 'eligible'
    ? 'Passes your rules'
    : humanize(lead.raw?.commercialEligibility);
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
    if (!lead.arbiter) return 'This lead was not double-checked.';
    if (!reason || /\bwait\b|blind was/i.test(reason)) return 'The score was checked a second time. No written reason was saved.';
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
    commercial_eligibility: 'Business rules',
  } as Record<string, string>)[predicate] || humanize(predicate);
  const sourceLabel = (source?: string) => ({ directory: 'Directory', website: 'Website', operator: 'Review', social: 'Social' } as Record<string, string>)[source || ''] || source || 'Source';

  // Top Evidence-Backed Reasons
  const topReasons: string[] = [];
  if (lead.buyerIntelligence?.buyingTriggers && lead.buyerIntelligence.buyingTriggers.length > 0) {
    topReasons.push(...lead.buyerIntelligence.buyingTriggers.map((trigger) => humanize(trigger)));
  }
  if (lead.enrichment?.commercialGaps && lead.enrichment.commercialGaps.length > 0) {
    topReasons.push(...lead.enrichment.commercialGaps);
  } else if (lead.enrichment?.websiteExistenceStatus === 'none') {
    topReasons.push('No website was found for this business');
  } else if (lead.enrichment?.sslStatus === 'http_only') {
    topReasons.push('The website has no secure connection, so browsers warn visitors about it');
  }
  if (lead.raw.rating && lead.raw.userRatingsTotal && lead.raw.userRatingsTotal >= 10) {
    topReasons.push(`Rated ${lead.raw.rating}★ by ${lead.raw.userRatingsTotal} customers`);
  } else if (lead.buyerIntelligence?.likelyDecisionMakerRole) {
    topReasons.push(`Likely decision maker: ${lead.buyerIntelligence.likelyDecisionMakerRole}`);
  }
  const outcomeOptions = allowedOutcomes(lead);
  const approveBlockedBy = lead.status === 'awaiting_approval' ? approvalBlocker(lead) : null;
  const canReject = lead.status !== 'rejected' && canTransitionLead(lead.status, 'rejected') &&
    ['awaiting_approval', 'approved', 'verification_required', 'qualified_no_contact', 'nurture'].includes(lead.status);
  const sampleOnly = 'This is a sample lead, so it cannot be approved or sent.';
  const contactRuleTarget = contactForChannel(draftChannel);
  // The server refuses to mark a message as sent without these.
  const sendBlockedBy = lead.status !== 'approved' || isSynthetic
    ? null
    : !contactRuleTarget
    ? 'No contact address was found for this message.'
    : outreachControl?.suppressed
    ? 'This contact is on the do-not-contact list.'
    : outreachControl?.consentStatus !== 'opted_in'
    ? 'Record their permission in the Message tab first.'
    : null;
  const nextStepHint = isSynthetic
    ? sampleOnly
    : approveBlockedBy
    ? approveBlockedBy
    : lead.status === 'awaiting_approval'
    ? 'Read the draft, then approve or reject. Approving does not send anything.'
    : sendBlockedBy
    ? sendBlockedBy
    : lead.status === 'approved'
    ? 'Send the message from your own email, then mark it as sent here.'
    : `Stage: ${statusLabel(lead.status)}`;
  const chip = 'text-[12px] px-2.5 py-0.5 rounded-full border shrink-0';
  const neutralChip = 'bg-[#FAF8F4] dark:bg-[#21262d] border-[#E6E0D4] dark:border-[#30363d] text-[#58524A] dark:text-[#c9d1d9]';
  const noteTone = (ok: boolean) => (ok ? 'text-[#4B6B53] dark:text-[#7ee787]' : 'text-[#A85F4F] dark:text-[#ff7b72]');
  return (
    <div
      role="presentation"
      className="fixed inset-0 z-50 overflow-y-auto bg-black/60 backdrop-blur-xs flex items-center justify-center p-0 sm:p-5"
      id="lead-detail-modal"
      onMouseDown={(event) => { if (event.target === event.currentTarget) requestClose(); }}
    >
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="lead-detail-title"
        tabIndex={-1}
        className="outline-none bg-[#FAF8F4] dark:bg-[#12171f] border border-[#E6E0D4] dark:border-[#30363d] sm:rounded-3xl w-full max-w-6xl h-[100dvh] sm:h-[90vh] flex flex-col shadow-2xl overflow-hidden relative text-[#2C2924] dark:text-[#f0f6fc]"
      >
        {/* Review State / Conflict Warning Banner */}
        {reviewState === 'conflict' && (
          <div className="bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.18)] border-b border-[#E7B8B0] dark:border-[rgba(248,81,73,0.35)] px-6 py-2.5 flex items-center justify-between gap-3 text-[12px] text-[#A85F4F] dark:text-[#ff7b72]">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span><strong>This lead changed while you had it open.</strong> Load the newest version before you decide.</span>
            </div>
            <button
              onClick={() => { void loadReviewPacket(); setReviewState('active'); }}
              className="rounded-lg bg-white dark:bg-[#21262d] px-3 py-1 text-[12px] font-semibold border border-[#E7B8B0] dark:border-[#30363d] hover:bg-[#FAF8F4] transition-colors"
            >
              Load newest
            </button>
          </div>
        )}

        {/* ============================================================
            1. MODAL HEADER BAR
            ============================================================ */}
        <div className="px-4 sm:px-6 py-3.5 border-b border-[#EAE4D9] dark:border-[#30363d] bg-white dark:bg-[#161b22] flex flex-col gap-2.5 shrink-0">
          {/* Top Row: Business Identity + Key Badges + Controls */}
          <div className="flex items-start justify-between gap-3">
            {/* Left: Avatar + Title & Location */}
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <div className="hidden sm:flex h-10 w-10 shrink-0 rounded-2xl bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.18)] border border-[#CDDCC9] dark:border-[rgba(46,160,67,0.35)] items-center justify-center text-[#5B7F63] dark:text-[#7ee787]">
                <Building2 className="h-5 w-5" strokeWidth={1.75} />
              </div>
              <div className="min-w-0 flex-1">
                <h2 id="lead-detail-title" className="text-[17px] sm:text-[18px] font-serif font-semibold leading-snug text-[#2C2924] dark:text-[#f0f6fc] line-clamp-2">
                  {lead.raw.name}
                </h2>
                <div className="flex items-center gap-x-2 text-[12px] text-[#736B60] dark:text-[#8b949e] mt-0.5 flex-wrap">
                  <span>{lead.raw.category || 'Local business'}</span>
                  <span>·</span>
                  <span>{locationLabel}</span>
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
              {currentIndex >= 0 && leadsQueue.length > 1 && (
                <div className="flex items-center gap-1 bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] rounded-full px-2 py-0.5 text-[12px] text-[#58524A] dark:text-[#c9d1d9]">
                  <button
                    onClick={handlePrev}
                    disabled={!hasPrev}
                    className={`p-1 rounded-full hover:bg-white dark:hover:bg-[#30363d] transition-colors ${
                      !hasPrev ? 'opacity-30 cursor-not-allowed' : 'text-[#2C2924] dark:text-[#f0f6fc] cursor-pointer'
                    }`}
                    aria-label="Previous lead (Arrow Left)"
                    title="Previous lead (left arrow)"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <span className="px-1 text-[12px] whitespace-nowrap">
                    {currentIndex + 1} of {leadsQueue.length}
                  </span>
                  <button
                    onClick={handleNext}
                    disabled={!hasNext}
                    className={`p-1 rounded-full hover:bg-white dark:hover:bg-[#30363d] transition-colors ${
                      !hasNext ? 'opacity-30 cursor-not-allowed' : 'text-[#2C2924] dark:text-[#f0f6fc] cursor-pointer'
                    }`}
                    aria-label="Next lead (Arrow Right)"
                    title="Next lead (right arrow)"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}

              <button
                type="button"
                onClick={handleModalClose}
                className="p-1.5 rounded-full hover:bg-[#F4F1EA] dark:hover:bg-[#30363d] text-[#736B60] hover:text-[#2C2924] dark:hover:text-[#f0f6fc] transition-colors cursor-pointer"
                aria-label="Close dialog (Escape)"
                title="Close (Escape)"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          {/* What matters most, in words */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className={`${chip} font-semibold ${neutralChip}`}>{statusLabel(lead.status)}</span>
            <span className={`${chip} font-semibold ${finalScore == null ? 'bg-[#FFF8E8] text-[#8A6427] border-[#E7C98B]' : finalScore >= 75 ? 'bg-[#E9F0E9] text-[#4B6B53] border-[#CDDCC9]' : finalScore >= 50 ? 'bg-[#F6ECDC] text-[#8a6431] border-[#E6D3B2]' : neutralChip}`}>
              {finalScore == null ? scoreStatus : `Score ${finalScore}/100${priority ? ` · ${priorityLabel(priority)}` : ''}`}
            </span>
            {displayDisposition && displayDisposition !== 'rejected' && (
              <span className={`${chip} ${neutralChip}`}>{displayDisposition === 'hot' || displayDisposition === 'warm' ? `${dispositionLabel(displayDisposition)} lead` : dispositionLabel(displayDisposition)}</span>
            )}
            <span className={`${chip} ${evidenceTier === 'verified' || evidenceTier === 'supported' ? neutralChip : 'bg-[#F6ECDC] text-[#8a6431] border-[#E6D3B2]'}`} title="How well the facts about this business are backed up">
              {EVIDENCE_LABELS[evidenceTier] || humanize(evidenceTier)}
            </span>
            {hasDisagreement && (
              <span className={`${chip} inline-flex items-center gap-1 bg-[#EFE9F0] text-[#7A6683] border-[#D9CADD]`}>
                <Scale className="h-3 w-3" /> Second check changed the score from {lead.scoring?.score ?? '—'} to {finalScore ?? '—'}
              </span>
            )}
          </div>

          {/* Bottom Row: Tab Navigation Bar */}
          <div className="flex items-center justify-between border-t border-[#F0EBE0] dark:border-[#30363d] pt-2.5 flex-wrap gap-2">
            <div role="tablist" aria-label="Lead details" className="flex w-full sm:w-auto bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] rounded-xl p-0.5 text-[12.5px]">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'cockpit'}
                onClick={() => setActiveTab('cockpit')}
                className={`flex-1 sm:flex-none justify-center px-3 sm:px-4 py-1.5 rounded-lg transition-all font-medium cursor-pointer ${
                  activeTab === 'cockpit'
                    ? 'bg-white dark:bg-[#30363d] shadow-xs text-[#2C2924] dark:text-[#f0f6fc]'
                    : 'text-[#736B60] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc]'
                }`}
              >
                Overview
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'draft'}
                onClick={() => setActiveTab('draft')}
                className={`flex-1 sm:flex-none justify-center px-3 sm:px-4 py-1.5 rounded-lg transition-all font-medium flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'draft'
                    ? 'bg-white dark:bg-[#30363d] shadow-xs text-[#2C2924] dark:text-[#f0f6fc]'
                    : 'text-[#736B60] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc]'
                }`}
              >
                <span>Message</span>
                {(lead.draft || lead.manualOutreachAsset) && <span className="h-1.5 w-1.5 rounded-full bg-[#5B7F63] dark:bg-[#3fb950]" />}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'trace'}
                onClick={() => setActiveTab('trace')}
                className={`flex-1 sm:flex-none justify-center px-3 sm:px-4 py-1.5 rounded-lg transition-all font-medium cursor-pointer ${
                  activeTab === 'trace'
                    ? 'bg-white dark:bg-[#30363d] shadow-xs text-[#2C2924] dark:text-[#f0f6fc]'
                    : 'text-[#736B60] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc]'
                }`}
              >
                Evidence
              </button>
            </div>

          </div>
        </div>

        {/* ============================================================
            2. SCROLLABLE BODY CONTENT
            ============================================================ */}
        <div className="p-4 sm:p-6 overflow-y-auto flex-1 space-y-6 custom-scrollbar">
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
                    {evidenceLimited ? 'There is not enough confirmed evidence for an opening yet. Confirm the business, its location and its contact details first.' : lead.enrichment?.commercialGaps?.[0] || lead.enrichment?.conversionGaps?.[0] || lead.buyerIntelligence?.strongestSalesAngle || lead.enrichment?.summary || 'No opening was found for this lead.'}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div className="p-3 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] space-y-1">
                      <span className="text-[11px] font-semibold text-[#736B60] dark:text-[#8b949e] uppercase block">
                        Suggested service
                      </span>
                      <span className="text-[12.5px] font-medium text-[#2C2924] dark:text-[#f0f6fc] block break-words">
                        {evidenceLimited ? 'Decide after the evidence is confirmed' : lead.buyerIntelligence?.likelyServiceType || 'None suggested'}
                      </span>
                    </div>
                    <div className="p-3 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] space-y-1">
                      <span className="text-[11px] font-semibold text-[#736B60] dark:text-[#8b949e] uppercase block">
                        Problem to solve
                      </span>
                      <span className="text-[12.5px] text-[#58524A] dark:text-[#c9d1d9] block break-words">
                        {evidenceLimited ? 'Not established yet' : lead.buyerIntelligence?.commercialProblems?.[0] || 'None recorded'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* 1A. Why this lead */}
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-[#2E4A35] dark:text-[#7ee787] font-semibold text-[12px] uppercase tracking-wider">
                      <Target className="h-4 w-4 shrink-0" />
                      <span>Why this lead</span>
                    </div>
                    <span className="text-[12px] font-medium text-[#5B7F63] dark:text-[#7ee787]">
                      {confidence == null ? '' : `Evidence strength ${confidence}/100`}
                    </span>
                  </div>

                  <div className="space-y-2">
                    {topReasons.length === 0 && <p className="text-[12.5px] text-[#736B60]">No specific reasons were recorded.</p>}
                    {topReasons.map((reason, idx) => (
                      <div key={idx} className="p-2.5 rounded-xl bg-[#F2F6F3] dark:bg-[rgba(46,160,67,0.12)] border border-[#CDDCC9] dark:border-[rgba(46,160,67,0.3)] flex items-start gap-2.5 text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc]">
                        <span className="text-[#3D6B4E] dark:text-[#7ee787] font-bold mt-0.5 shrink-0">•</span>
                        <span className="break-words leading-relaxed">{reason}</span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* 1B. How the lead looks overall */}
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3.5">
                  <div className="flex items-center gap-2 text-[#5B7F63] dark:text-[#7ee787] font-semibold text-[12px] uppercase tracking-wider">
                    <ShieldCheck className="h-4 w-4" />
                    <span>At a glance</span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div className="p-2.5 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d]" title="How sure we are that these facts belong to this business">
                      <span className="text-[12px] text-[#736B60] dark:text-[#8b949e] block">Right business</span>
                      <span className="text-[13.5px] font-semibold text-[#2C2924] dark:text-[#f0f6fc]">{lead.identityConfidence != null ? `${lead.identityConfidence}%` : 'Not checked'}</span>
                    </div>
                    <div className="p-2.5 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d]" title="How well the business matches what you sell">
                      <span className="text-[12px] text-[#736B60] dark:text-[#8b949e] block">Good fit</span>
                      <span className="text-[13.5px] font-semibold text-[#2C2924] dark:text-[#f0f6fc]">{lead.commercialFit != null ? `${lead.commercialFit}%` : 'Not checked'}</span>
                    </div>
                    <div className="p-2.5 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d]" title="How strong the evidence is that they have a problem you can solve">
                      <span className="text-[12px] text-[#736B60] dark:text-[#8b949e] block">Clear problem</span>
                      <span className="text-[13.5px] font-semibold text-[#2C2924] dark:text-[#f0f6fc]">{lead.painEvidence != null ? `${lead.painEvidence}%` : 'Not checked'}</span>
                    </div>
                    <div className="p-2.5 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d]" title="The best way found to reach them">
                      <span className="text-[12px] text-[#736B60] dark:text-[#8b949e] block">Way to contact</span>
                      <span className="text-[13.5px] font-semibold text-[#2C2924] dark:text-[#f0f6fc]">{contactGrade(lead.contactability || lead.contactabilityGrade).label}</span>
                    </div>
                  </div>

                  {finalScore == null && (
                    <div className="rounded-xl border border-[#E7C98B] bg-[#FFF8E8] px-3 py-2 text-[12px] text-[#8A6427]">
                      <strong>{scoreStatus}. </strong>
                      {lead.status === 'verification_required'
                        ? 'This lead must be re-checked before it gets a final score. The numbers above are a first estimate.'
                        : 'This lead has no final score. The numbers above are a first estimate.'}
                      {lead.status !== 'verification_required' && lead.errorMessage ? ` Reason: ${lead.errorMessage}` : ''}
                    </div>
                  )}

                  <div className={`rounded-xl border px-3 py-2 text-[12px] ${lead.raw?.contactVerification?.email === 'invalid' || !lead.raw?.email && !lead.enrichment?.detectedEmail ? 'border-amber-200 bg-amber-50/70 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200' : 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200'}`}>
                    <strong>Email: </strong>
                    {lead.raw?.contactVerification?.email === 'invalid'
                      ? 'the address is not valid. Use the phone instead.'
                      : (lead.raw?.email || lead.enrichment?.detectedEmail)
                        ? lead.raw?.contactVerification?.email && /^(provider|operator)_verified$/.test(lead.raw.contactVerification.email) ? 'address found and verified.' : 'address found, but not verified yet.'
                        : 'no address found, so this lead cannot be emailed.'}
                  </div>

                  {lead.status === 'verification_required' && (() => {
                    const manualOnly = Boolean(lead.enrichment?.promptInjectionDetected || (lead.verificationReasons || []).some((reason) => /prompt injection|instruction-like|external.*metadata/i.test(reason)));
                    const nextCheck = lead.nextReviewAt || lead.recheckAfter;
                    return (
                      <div className={`rounded-xl border px-3 py-2 text-[12px] ${manualOnly ? 'border-amber-200 bg-amber-50/70 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200' : 'border-blue-200 bg-blue-50/70 text-blue-900 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-200'}`}>
                        <strong>{manualOnly ? 'Needs your check: ' : 'Will be re-checked: '}</strong>
                        {manualOnly
                          ? 'text on their website looked like instructions meant for an AI, so the lead was put on hold until a person looks at it.'
                          : nextCheck
                            ? `automatically on ${new Date(nextCheck).toLocaleString()}. Scoring waits until then.`
                            : 'automatically, soon. Scoring waits until then.'}
                      </div>
                    );
                  })()}

                  {(lead.nurtureReason || lead.recheckAfter) && (
                    <div className="p-3 rounded-xl bg-blue-50/70 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900 text-[12px] text-blue-900 dark:text-blue-200 space-y-1">
                      {lead.nurtureReason && <div><strong className="font-semibold">Why later:</strong> {lead.nurtureReason}</div>}
                      {lead.recheckAfter && <div><strong className="font-semibold">Next check:</strong> {new Date(lead.recheckAfter).toLocaleDateString()}</div>}
                    </div>
                  )}
                </div>

                {lead.decisionSummary && (
                  <div className="bg-[#F2F6F3] dark:bg-[rgba(46,160,67,0.12)] border border-[#CDDCC9] dark:border-[rgba(46,160,67,0.3)] rounded-2xl p-5 shadow-xs space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#2E4A35] dark:text-[#7ee787] font-semibold text-[12px] uppercase tracking-wider">In short</span>
                      <span className="text-[12px] text-[#58524A] dark:text-[#c9d1d9]">{contactGrade(lead.decisionSummary.contactabilityRung).label}</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[12px]">
                      <div><span className="text-[11px] uppercase text-[#736B60] block">Way in</span><strong>{lead.decisionSummary.door}</strong><p className="mt-1 text-slate-700 dark:text-slate-300">{lead.decisionSummary.doorQuote}</p></div>
                      <div><span className="text-[11px] uppercase text-[#736B60] block">Signs they can pay</span><p>{lead.decisionSummary.moneyProof}</p><span className="text-[11px] uppercase text-[#736B60] block mt-2">Why now</span><p>{lead.decisionSummary.whyNow}</p></div>
                      <div><span className="text-[11px] uppercase text-[#736B60] block">Problem seen</span><p>{lead.decisionSummary.painEvidence}</p></div>
                      <div><span className="text-[11px] uppercase text-[#736B60] block">What one more customer is worth</span><p>{lead.decisionSummary.oneExtraCustomerMath}</p></div>
                    </div>
                  </div>
                )}

                {/* 1C. Harvested Signals & 45-Day Freshness Telemetry */}
                {lead.signalHarvest && (
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 text-indigo-700 dark:text-indigo-400 font-semibold text-[12px] uppercase tracking-wider">
                        <Sparkles className="h-4 w-4" />
                        <span>Signals found</span>
                      </div>
                      <span className="text-[11px] font-semibold text-slate-500">
                        {(lead.signalHarvest.signals || []).length} {(lead.signalHarvest.signals || []).length === 1 ? 'signal' : 'signals'}
                      </span>
                    </div>

                    <div className="rounded-xl border border-[#CDDCC9] dark:border-[rgba(46,160,67,0.3)] bg-[#F2F6F3] dark:bg-[rgba(46,160,67,0.12)] px-3 py-2 text-[12px] text-[#3D6B4E] dark:text-[#7ee787]">
                      <strong>Signs they spend money: {humanize(lead.signalHarvest.moneyEvidenceQuality || 'unknown').toLowerCase()}</strong>
                      <span className="block mt-0.5 text-[#58524A] dark:text-[#c9d1d9]">{lead.signalHarvest.moneyEvidenceSummary || 'Nothing found yet. This is not an estimate of what they spend.'}</span>
                    </div>

                    {/* Pain cause clusters (R4/W5): pain is scored by underlying
                        cause — max within a cause, summed across causes — so
                        correlated evidence about one problem no longer inflates
                        the score. */}
                    {(lead.signalHarvest.painClusters?.length ?? 0) > 0 && (
                      <div className="rounded-xl border border-rose-200 dark:border-rose-900/40 bg-rose-50/60 dark:bg-rose-950/20 px-3 py-2.5 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[12px] font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-300">Problems by cause</span>
                          <span className="text-[11px] text-rose-500 dark:text-rose-400">Overall {lead.signalHarvest.painScore}/100</span>
                        </div>
                        <div className="space-y-1.5">
                          {(lead.signalHarvest.painClusters || []).map((cluster, ci) => (
                            <div key={ci} className="flex items-center gap-2">
                              <div className="flex-1">
                                <div className="flex items-center justify-between text-[12px]">
                                  <span className="font-medium text-rose-800 dark:text-rose-200 capitalize">{cluster.label}</span>
                                  <span className="text-rose-600 dark:text-rose-300 font-mono">+{cluster.contribution}</span>
                                </div>
                                <div className="mt-0.5 h-1.5 rounded-full bg-rose-100 dark:bg-rose-900/40 overflow-hidden">
                                  <div className="h-full bg-rose-500 dark:bg-rose-400 rounded-full" style={{ width: `${Math.min(100, cluster.contribution)}%` }} />
                                </div>
                                <div className="mt-0.5 text-[11.5px] text-rose-700 dark:text-rose-300">
                                  {cluster.signalTypes.map(humanize).join(', ')}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <details className="group/signals">
                      <summary className="cursor-pointer text-[12.5px] font-medium text-[#4B6B53] dark:text-[#7ee787]">Show every signal and where it came from</summary>
                      <div className="space-y-2 pt-2">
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
                            <div className="flex items-center justify-between gap-2 flex-wrap text-[12px]">
                              <div className="flex items-center gap-1.5">
                                <span className={`px-2 py-0.5 rounded-full font-bold uppercase text-[11px] ${
                                  sig.kind === 'money' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' :
                                  sig.kind === 'pain' ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300' :
                                  'bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300'
                                }`}>
                                  {sig.kind === 'money' ? 'Spending' : sig.kind === 'pain' ? 'Problem' : humanize(sig.kind)}
                                </span>
                                <strong className="text-slate-900 dark:text-white text-[12.5px]">
                                  {humanize(sig.type)}
                                </strong>
                                {isCaptureTest && (
                                  <span className="px-1.5 py-0.5 rounded-full text-[11px] font-bold uppercase bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-300" title="We checked the contact path ourselves. No message was submitted">
                                    Tested live
                                  </span>
                                )}
                                {isProxy && (
                                  <span className="px-1.5 py-0.5 rounded-full text-[11px] font-bold uppercase bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300" title="For example slow replies or unanswered public questions">
                                    Indirect sign
                                  </span>
                                )}
                                {isDirectional && (
                                  <span className="px-1.5 py-0.5 rounded-full text-[11px] font-bold uppercase bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" title="Useful for ordering leads, but not proof on its own">
                                    Hint only
                                  </span>
                                )}
                                {isFormFailure && (
                                  <span className="px-1.5 py-0.5 rounded-full text-[11px] font-bold uppercase bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300" title="A contact form or booking tool does not work properly">
                                    Form problem
                                  </span>
                                )}
                              </div>

                              <div className="flex items-center gap-2">
                                <span className={`text-[11px] font-bold px-2 py-0.5 rounded-md ${sig.corroborated ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'}`} title={sig.corroborated ? 'Two or more separate sources agree' : 'Only one source, or not verified'}>
                                  {sig.corroborated ? 'Confirmed twice' : 'One source'}
                                </span>
                                {sig.freshness != null && (
                                  <span className={`text-[11px] font-bold px-2 py-0.5 rounded-md ${
                                    isFresh
                                      ? 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300'
                                      : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                                  }`}>
                                    {isFresh ? 'Recent' : 'Getting old'}
                                  </span>
                                )}
                              </div>
                            </div>

                            <p className="text-[12px] text-slate-700 dark:text-slate-300">
                              {sig.detail}
                            </p>

                            <div className="text-[11px] text-slate-400 flex items-center justify-between pt-1 border-t border-slate-100 dark:border-slate-800">
                              <span>Source: {humanize(sig.source)}</span>
                              <span>Seen: {new Date(sig.observedAt).toLocaleDateString()}</span>
                            </div>
                          </div>
                        );
                      })}
                      </div>
                    </details>
                  </div>
                )}

                {/* 1D. Offer Strategy & Proof Asset Specification */}
                {lead.offerAssessment && (
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3.5">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400 font-semibold text-[12px] uppercase tracking-wider">
                        <Award className="h-4 w-4" />
                        <span>What to offer</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`px-2 py-0.5 rounded-full text-[11.5px] font-semibold ${
                          lead.offerAssessment.verdict === 'pursue' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' :
                          lead.offerAssessment.verdict === 'review' ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300' :
                          'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                        }`}>
                          {lead.offerAssessment.verdict === 'pursue' ? 'Worth pursuing' : lead.offerAssessment.verdict === 'review' ? 'Check first' : humanize(lead.offerAssessment.verdict)} · {lead.offerAssessment.confidence}% sure
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="p-3 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] space-y-1">
                        <span className="text-[11px] font-semibold text-[#736B60] dark:text-[#8b949e] uppercase block">Best offer</span>
                        <span className="text-[13px] font-semibold text-[#2C2924] dark:text-[#f0f6fc] block">
                          {humanize(lead.offerAssessment.primaryOffer)}
                        </span>
                        <span className="text-[12px] text-slate-500 block">
                          Likely deal: ${lead.offerAssessment.estimatedDealValue.toLocaleString()} · Monthly fee: ${lead.offerAssessment.monthlyFeeTarget}/mo
                        </span>
                      </div>

                      {lead.offerAssessment.proofAssetSpec && (
                        <div className="p-3 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] space-y-1">
                          <span className="text-[11px] font-semibold text-[#736B60] dark:text-[#8b949e] uppercase block">Proof to show them</span>
                          <span className="text-[12.5px] font-medium text-[#2C2924] dark:text-[#f0f6fc] block capitalize">
                            {lead.offerAssessment.proofAssetSpec.assetType.replace(/_/g, ' ')}
                          </span>
                          <span className="text-[12px] text-slate-500 block">
                            "{lead.offerAssessment.proofAssetSpec.headlineFact}"
                          </span>
                        </div>
                      )}
                    </div>

                    {lead.offerAssessment.pitchAngle && (
                      <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-[12.5px] text-emerald-950 dark:text-emerald-200">
                        <strong className="font-semibold block mb-0.5 text-emerald-800 dark:text-emerald-300">How to pitch it:</strong>
                        "{lead.offerAssessment.pitchAngle}"
                      </div>
                    )}

                    {lead.offerAssessment.reasoning && (
                      <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">
                        <strong className="font-semibold text-slate-700 dark:text-slate-300">Why:</strong> {lead.offerAssessment.reasoning}
                      </p>
                    )}
                  </div>
                )}

                {/* 3. 100-Point Scoring Model Breakdown */}
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <span className="text-[12px] font-semibold uppercase tracking-wider text-[#736B60] dark:text-[#8b949e] block">
                      Score breakdown
                    </span>
                    {industryProfile && (
                      <span className="px-2.5 py-0.5 rounded-full bg-[#F6ECDC] dark:bg-[rgba(210,153,34,0.18)] text-[#A8763F] dark:text-[#f0883e] border border-[#E6D3B2] dark:border-[rgba(210,153,34,0.35)] text-[11px] font-medium flex items-center gap-1">
                        <Sparkles className="h-3 w-3" />
                        <span>{industryProfile.displayName || industryProfile.categoryKeywords[0]} · typical deal {industryProfile.avgDealSize}</span>
                      </span>
                    )}
                  </div>
                  {!lead.scoring && (
                    <p className="rounded-xl border border-[#E7C98B] bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] px-3 py-2 text-[12px] text-[#8A6427] dark:text-[#f2cc60]">
                      This lead was not scored, because it stopped at an earlier check. A dash means “not checked”, not zero.
                    </p>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-2.5">
                    {SCORE_PARTS.map((part) => {
                      const value = scorePart(lead, part);
                      return (
                        <div key={part.key}>
                          <div className="flex items-baseline justify-between gap-2 text-[12.5px]">
                            <span className="text-[#58524A] dark:text-[#c9d1d9]">{part.label}</span>
                            <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc]">{value ?? '—'} <span className="font-normal text-[#736B60]">of {part.max}</span></span>
                          </div>
                          <div className="mt-1 h-1.5 rounded-full bg-[#F0EBE0] dark:bg-[#30363d] overflow-hidden" aria-hidden="true">
                            <div className="h-full rounded-full bg-[#5B7F63]" style={{ width: `${Math.max(0, Math.min(100, ((value ?? 0) / part.max) * 100))}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {(prequalificationScore != null || yieldScore != null || salesValueScore != null) && (
                    <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">
                      Earlier checks, not part of the score:{' '}
                      {[
                        prequalificationScore != null ? `pre-check ${prequalificationScore}` : null,
                        yieldScore != null ? `first check ${yieldScore}` : null,
                        salesValueScore != null ? `sales value ${salesValueScore}` : null,
                      ].filter(Boolean).join(' · ')}{' '}
                      (each out of 100)
                    </p>
                  )}

                  {lead.scoring?.breakdown && (
                    <div className="pt-3 border-t border-[#F0EBE0] dark:border-[#30363d] space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-[#736B60] dark:text-[#8b949e]">Why it got these points</span>
                      </div>
                      <div className="space-y-2">
                        {Object.entries(lead.scoring.breakdown).map(([key, detail]) => {
                          const dimension = detail as { score: number; max: number; reasoning?: string; evidence?: string[]; confidence?: string };
                          const label = SCORE_PARTS.find((part) => part.key === key)?.label || humanize(key.replace(/([A-Z])/g, ' $1').toLowerCase());
                          return (
                            <details key={key} className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] p-2.5">
                              <summary className="cursor-pointer list-none flex items-center justify-between gap-3 text-[12px]">
                                <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc]">{label}</span>
                                <span className="text-[#736B60] dark:text-[#8b949e]">{dimension.score ?? '—'} of {dimension.max ?? '—'}{dimension.confidence ? ` · ${dimension.confidence} evidence` : ''}</span>
                              </summary>
                              <div className="pt-2 mt-2 border-t border-[#EAE4D9] dark:border-[#30363d] space-y-1.5 text-[12px] text-[#58524A] dark:text-[#c9d1d9]">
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
                    <span className="font-semibold text-[12px] text-[#736B60] dark:text-[#8b949e] uppercase tracking-wider block">
                      Likely objections
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {lead.buyerIntelligence.likelyObjections.map((obj, idx) => (
                        <div key={idx} className="p-3.5 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] space-y-1.5">
                          <p className="text-[12px] font-medium text-[#A85F4F] dark:text-[#ff7b72] break-words">
                            <span className="font-semibold">They may say:</span> "{obj}"
                          </p>
                          {lead.buyerIntelligence?.objectionResponses?.[idx] && (
                            <p className="text-[12px] text-[#4B6B53] dark:text-[#7ee787] leading-relaxed break-words">
                              <span className="font-semibold">You can answer:</span> "{lead.buyerIntelligence.objectionResponses[idx]}"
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
                      <span>Who to contact</span>
                    </div>
                    <span className="text-[12px] font-semibold text-[#5C7690] dark:text-[#79c0ff]">
                      {lead.buyerIntelligence?.decisionMakerName ? `${lead.buyerIntelligence.decisionMakerNameConfidence || lead.buyerIntelligence.decisionMakerConfidence}% sure` : lead.buyerIntelligence?.decisionMakerConfidence == null ? 'Not verified' : `${lead.buyerIntelligence.decisionMakerConfidence}% guess`}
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
                    <p className="text-[12px] text-[#736B60] dark:text-[#8b949e] mt-1 italic break-words">
                      {lead.buyerIntelligence?.decisionMakerEvidence?.[0] || 'No information about the owner or manager was found.'}
                    </p>
                  </div>
                  {lead.raw.decisionMakerResearch && (
                    <div className="rounded-xl border border-[#BFD6C3] dark:border-[#3d6245] bg-[#F3F8F1] dark:bg-[rgba(63,129,75,0.12)] p-3 space-y-1.5 text-[12px]">
                      <div className="flex items-center justify-between gap-2"><span className="font-semibold text-[#4B6B53] dark:text-[#8ddb8d]">Named person found</span><span>{lead.raw.decisionMakerResearch.confidence}%</span></div>
                      <p className="text-[#58524A] dark:text-[#c9d1d9]"><strong>{lead.raw.decisionMakerResearch.name}</strong> · {lead.raw.decisionMakerResearch.role}</p>
                      <p className="text-[#68756B] dark:text-[#8b949e]">{lead.raw.decisionMakerResearch.evidence}</p>
                      {lead.raw.decisionMakerResearch.sourceUrl && <a href={lead.raw.decisionMakerResearch.sourceUrl} target="_blank" rel="noreferrer" className="text-[#5C7690] dark:text-[#79c0ff] hover:underline truncate block">Open source</a>}
                    </div>
                  )}

                  <div className="pt-2 border-t border-[#F0EBE0] dark:border-[#30363d] space-y-2 text-[12px]">
                    <div className="flex items-center justify-between">
                      <span className="text-[#736B60] dark:text-[#8b949e] flex items-center gap-1.5">
                        <Phone className="h-3.5 w-3.5" /> Phone
                      </span>
                      {lead.raw?.phone ? <a href={`tel:${lead.raw.phone.replace(/[^+\d]/g, '')}`} className="font-medium text-[#405B73] dark:text-[#79c0ff] hover:underline">{lead.raw.phone}</a> : <span className="font-medium text-[#2C2924] dark:text-[#f0f6fc]">Not listed</span>}
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[#736B60] dark:text-[#8b949e] flex items-center gap-1.5">
                        <Mail className="h-3.5 w-3.5" /> Email
                      </span>
                        <span title={observedEmail || undefined} className={`font-medium break-all text-right ${lead.raw?.contactVerification?.email === 'invalid' ? 'text-[#A85F4F]' : 'text-[#2C2924] dark:text-[#f0f6fc]'}`}>{observedEmail || 'Not found'}{lead.raw?.contactVerification?.email === 'invalid' ? ' (not valid, do not use)' : ''}</span>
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
                        ? { label: 'Published on Google listing', tone: 'emerald', note: 'The business published this address itself.' }
                        : evidenceSource === 'prospera_deep_crawl'
                        ? { label: 'Found on contact page', tone: 'emerald', note: 'From the contact or about page of their website.' }
                        : evidenceSource === 'prospera_social_bio'
                        ? { label: 'Found on social profile', tone: 'sky', note: 'From their public social profile.' }
                        : evidenceSource === 'prospera_inference'
                        ? { label: 'Guessed address', tone: 'amber', note: 'Made from a common pattern such as info@. The business never published it, so replies are less likely.' }
                        : evidenceSource === 'official_site'
                        ? { label: 'Found on website', tone: 'emerald', note: 'From their website.' }
                        : { label: 'Source not recorded', tone: 'slate', note: 'We did not record where this address came from.' };

                      const toneClass = provenance.tone === 'emerald'
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-900'
                        : provenance.tone === 'sky'
                        ? 'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-900'
                        : provenance.tone === 'amber'
                        ? 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-900'
                        : 'bg-slate-50 text-slate-700 border-slate-200 dark:bg-slate-900/60 dark:text-slate-300 dark:border-slate-700';

                      return (
                        <div className="flex items-start justify-between gap-3">
                          <span className="text-[#736B60] dark:text-[#8b949e]">Email source</span>
                          <span className="text-right">
                            <span className={`inline-block px-1.5 py-0.5 rounded-md border text-[11px] font-bold ${toneClass}`} title={provenance.note}>
                              {provenance.label}
                            </span>
                            <span className="block mt-1 text-[11px] text-[#736B60] dark:text-[#8b949e] max-w-[210px]">
                              {provenance.note}
                            </span>
                          </span>
                        </div>
                      );
                    })()}
                    {(lead.enrichment?.detectedSocials || []).length > 0 && (
                      <div className="flex items-start justify-between gap-3">
                        <span className="text-[#736B60] dark:text-[#8b949e]">Social links</span>
                        <span className="font-medium text-right text-[#2C2924] dark:text-[#f0f6fc]">{lead.enrichment?.detectedSocials?.map(channelLabel).join(', ')}</span>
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
                    <div className="grid grid-cols-2 gap-2 text-[12px]">
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Sales potential</span><strong className="capitalize">{lead.buyerIntelligence.estimatedCommercialPotential || 'Unknown'}</strong></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Urgency</span><strong className="capitalize">{lead.buyerIntelligence.urgency || 'Unknown'}</strong></div>
                    </div>
                    {lead.buyerIntelligence.buyingTriggerStrength && (
                      <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">How strong: <strong className="text-[#2C2924] dark:text-[#f0f6fc] capitalize">{lead.buyerIntelligence.buyingTriggerStrength.level}</strong> ({lead.buyerIntelligence.buyingTriggerStrength.score}/10)</p>
                    )}
                    {(lead.buyerIntelligence.buyingTriggers || []).length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {lead.buyerIntelligence.buyingTriggers.slice(0, 8).map((trigger) => <span key={String(trigger)} className="px-2 py-1 rounded-lg bg-[#F6ECDC] dark:bg-[rgba(210,153,34,0.12)] text-[#8A6427] dark:text-[#f2cc60] border border-[#E6D3B2] dark:border-[rgba(210,153,34,0.3)] text-[11.5px]">{humanize(trigger)}</span>)}
                      </div>
                    ) : <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">No reasons to buy now were found.</p>}
                  </div>
                )}

                {/* B. Manual Review Checks */}
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3.5">
                  <div className="flex items-center justify-between pb-2 border-b border-[#F0EBE0] dark:border-[#30363d]">
                    <span className="font-semibold text-[12px] uppercase tracking-wider text-[#58524A] dark:text-[#c9d1d9]">Facts checked</span>
                    {reviewPacketError && <span className="text-[11px] text-[#A85F4F] dark:text-[#ff7b72]">Not loaded</span>}
                  </div>
                  {reviewPacket?.reviewChecks ? (
                    <div className="grid grid-cols-2 gap-2 text-[12px]">
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Identity</span><strong className="capitalize">{reviewPacket.reviewChecks.identity?.status || 'Unknown'}</strong></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Location</span><strong className="capitalize">{reviewPacket.reviewChecks.geography}</strong></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Category</span><strong className="capitalize">{reviewPacket.reviewChecks.category}</strong></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Your business rules</span><strong className="capitalize">{reviewPacket.reviewChecks.eligibility.status || 'Unknown'}</strong></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Evidence strength</span><strong>{reviewPacket.reviewChecks.eligibility.confidence != null ? `${reviewPacket.reviewChecks.eligibility.confidence}/100` : 'Unknown'}</strong><p className="text-[#736B60] mt-1">How reliable the facts are, not how likely they are to buy.</p></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Phone checked</span><strong className="capitalize">{String(reviewPacket.reviewChecks.contact?.phoneVerification || 'Unknown').replace(/_/g, ' ')}</strong></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Phone number</span><strong className="capitalize">{reviewPacket.reviewChecks.contact.phoneProviderValid === true ? 'valid' : reviewPacket.reviewChecks.contact.phoneProviderValid === false ? 'invalid' : 'unknown'}</strong><p className="text-[#736B60] mt-1 capitalize">{reviewPacket.reviewChecks.contact.phoneLineType || 'Type of line not known'}</p></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">WhatsApp</span><strong className="capitalize">{reviewPacket.reviewChecks.contact.whatsappConfirmed ? 'confirmed' : String(reviewPacket.reviewChecks.contact.whatsappVerification || 'unknown').replace(/_/g, ' ')}</strong><p className="text-[#736B60] mt-1">A mobile number alone does not prove it</p></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Email</span><strong className="capitalize">{String(reviewPacket.reviewChecks.contact?.emailVerification || 'Unknown').replace(/_/g, ' ')}</strong></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Website</span><strong className="capitalize">{reviewPacket.reviewChecks.website?.secondaryCrawlConfirmed ? 'confirmed' : String(reviewPacket.reviewChecks.website?.existence || 'unknown').replace(/_/g, ' ')}</strong><p className="text-[#736B60] mt-1">{reviewPacket.reviewChecks.website?.secondaryCrawlConfirmed ? `${reviewPacket.reviewChecks.website.secondaryCrawl.pagesInspected} page(s) read${reviewPacket.reviewChecks.website.directExistence ? `; direct check was ${String(reviewPacket.reviewChecks.website.directExistence).replace(/_/g, ' ')}` : ''}` : reviewPacket.reviewChecks.website?.listedUrl ? 'Address found' : 'No address found'}</p></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Online booking</span><strong className="capitalize">{String(reviewPacket.reviewChecks.website?.booking || 'unknown').replace(/_/g, ' ')}</strong></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Contact form</span><strong className="capitalize">{String(reviewPacket.reviewChecks.website?.form || 'unknown').replace(/_/g, ' ')}</strong></div>
                      <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Mobile / secure</span><strong className="capitalize">{String(reviewPacket.reviewChecks.website?.mobile || 'unknown').replace(/_/g, ' ')} · {String(reviewPacket.reviewChecks.website?.ssl || 'unknown').replace(/_/g, ' ')}</strong></div>
                    </div>
                  ) : reviewPacketError ? (
                    <p className="text-[12px] text-[#736B60]">These checks could not be loaded. <button type="button" onClick={() => void loadReviewPacket()} className="font-medium text-[#4B6B53] underline cursor-pointer">Try again</button></p>
                  ) : (
                    <p className="text-[12px] text-[#736B60]">Loading…</p>
                  )}
                  {(lead.verificationReasons || []).length > 0 && (
                    <div className="rounded-xl border border-[#E7C98B] dark:border-[#6e561c] bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] p-3 text-[12px]">
                      <span className="font-medium text-[#8A6427] dark:text-[#f2cc60]">What still needs checking</span>
                      <ul className="list-disc pl-4 mt-1 space-y-1 text-[#58524A] dark:text-[#c9d1d9]">{lead.verificationReasons.map((reason, index) => <li key={`${reason}-${index}`}>{reason}</li>)}</ul>
                    </div>
                  )}
                  {reviewPacket?.identityCandidates?.length > 1 && (
                    <div className="rounded-xl border border-[#E7C98B] dark:border-[#6e561c] bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] p-3 space-y-2">
                      <p className="text-[12px] text-[#8A6427] dark:text-[#f2cc60]">This may be the same business as another record, or a branch of it. {reviewPacket.identityCandidates.length} records look alike. Is each one the same business?</p>
                      {reviewPacket.identityCandidates.map((candidate: any) => (
                        <div key={candidate.id} className="flex items-center justify-between gap-2 text-[12px]">
                          <span className="truncate text-[#58524A] dark:text-[#c9d1d9]">{candidate.normalizedName || candidate.id} · {candidate.city || 'location unknown'}{candidate.duplicateResolution ? ` · ${candidate.duplicateResolution === 'confirmed_duplicate' ? 'same business' : 'different business'}` : ''}</span>
                          {!candidate.duplicateResolution && <span className="flex gap-1.5 shrink-0"><button type="button" disabled={identityResolutionBusy !== null} onClick={() => void resolveIdentity(candidate.id, 'confirmed_duplicate')} className="rounded-lg bg-[#A85F4F] px-2 py-1 text-white disabled:opacity-50">Same</button><button type="button" disabled={identityResolutionBusy !== null} onClick={() => void resolveIdentity(candidate.id, 'confirmed_distinct')} className="rounded-lg bg-[#5B7F63] px-2 py-1 text-white disabled:opacity-50">Different</button></span>}
                        </div>
                      ))}
                      {identityResolutionMessage && <p className="text-[12px] text-[#5B7F63] dark:text-[#7ee787]">{identityResolutionMessage}</p>}
                    </div>
                  )}
                </div>

                {/* B. Digital Audit & Conversion Gaps */}
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3.5">
                  <div className="flex flex-wrap items-center gap-2 pb-2 border-b border-[#F0EBE0] dark:border-[#30363d]">
                    <span className="mr-auto font-semibold text-[12px] uppercase tracking-wider text-[#58524A] dark:text-[#c9d1d9]">
                      Website check
                    </span>
                    <span className="text-[12px] font-medium capitalize px-2 py-0.5 rounded-full bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d]">
                      Own website: {ownedWebsiteLabel}
                    </span>
                    <span className="text-[12px] font-medium capitalize px-2 py-0.5 rounded-full bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d]">
                      Quality: {lead.enrichment?.websiteQuality || 'Unknown'}{lead.enrichment?.websiteQualityStatus === 'provisional' ? ' (first look)' : ''}
                    </span>
                  </div>

                  {listedWebsite && (
                    <div className="text-[12px] text-[#736B60] dark:text-[#8b949e] break-all">
                      {isThirdPartyOrderingPage ? 'Ordering page: ' : 'Website: '}
                      <a href={listedWebsite} target="_blank" rel="noreferrer" className="text-[#5C7690] dark:text-[#79c0ff] hover:underline">{listedWebsite}</a>
                    </div>
                  )}
                  {lead.enrichment?.websiteCrawl && (
                    <div className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] p-3 space-y-2 text-[12px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc]">Pages checked</span>
                        <span className="capitalize text-[#5C7690] dark:text-[#79c0ff]">{lead.enrichment.websiteCrawl.status}</span>
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-[#58524A] dark:text-[#c9d1d9]">
                        <span>Checked with: {humanize(lead.enrichment.websiteCrawl.provider)}</span>
                        <span>Pages read: {lead.enrichment.websiteCrawl.pagesInspected}</span>
                      </div>
                      {lead.enrichment.websiteCrawl.reason && <p className="text-[#736B60] dark:text-[#8b949e]">{lead.enrichment.websiteCrawl.reason}</p>}
                      {(lead.enrichment.websiteCrawl.pages || []).length > 0 && (
                        <div className="space-y-1 pt-1 border-t border-[#EAE4D9] dark:border-[#30363d]">
                          <span className="font-medium text-[#736B60] dark:text-[#8b949e]">Pages</span>
                          {(lead.enrichment.websiteCrawl.pages || []).slice(0, 6).map((page) => (
                            <div key={`${page.pageType}-${page.url}`} className="flex items-center justify-between gap-2 text-[#58524A] dark:text-[#c9d1d9]">
                              <span className="capitalize">{page.pageType} · {page.wordCount ?? '—'} words{page.conversionSignals ? ` · ${Object.values(page.conversionSignals).filter(Boolean).length} ways to contact or buy` : ''}</span>
                              <a href={page.url} target="_blank" rel="noreferrer" className="truncate text-[#5C7690] dark:text-[#79c0ff] hover:underline">{page.url}</a>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  {(lead.enrichment?.externalWebsiteEvidence || []).length > 0 && (
                    <div className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] p-3 space-y-2 text-[12px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc]">What other websites say</span>
                      </div>
                      {lead.enrichment.externalWebsiteEvidence.slice(0, 5).map((evidence) => (
                        <div key={`${evidence.url}-${evidence.title}`} className="space-y-0.5 border-t border-[#EAE4D9] dark:border-[#30363d] pt-2 first:border-t-0 first:pt-0">
                          <div className="flex items-center justify-between gap-2"><a href={evidence.url} target="_blank" rel="noreferrer" className="font-medium text-[#5C7690] dark:text-[#79c0ff] hover:underline truncate">{evidence.title}</a><span className="capitalize text-[#736B60] dark:text-[#8b949e]">{String(evidence.match || 'unknown').replace(/_/g, ' ')}</span></div>
                          <p className="text-[#736B60] dark:text-[#8b949e] line-clamp-2">{evidence.snippet}</p>
                        </div>
                      ))}
                    </div>
                  )}
                  {lead.enrichment?.externalSources?.sourcesEvaluated?.length > 0 && (
                    <div className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] p-3 space-y-2 text-[12px]">
                      <div className="flex items-center justify-between"><span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc]">Other sources checked</span></div>
                      <div className="flex flex-wrap gap-1.5">{lead.enrichment.externalSources.sourcesEvaluated.map((source: string) => <span key={source} className="rounded-full bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] px-2 py-1 capitalize">{source.replace(/_/g, ' ')}</span>)}</div>
                      <p className="text-[#736B60] dark:text-[#8b949e]">These only support what we already know. They never decide on their own.</p>
                    </div>
                  )}
                  {registryConflict && (
                    <div className="rounded-xl border border-[#E3A39A] bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.12)] p-3 text-[12px] text-[#8A4B3C] dark:text-[#ffaba5]">
                      <strong>Company register warning:</strong> Companies House reports {companiesHouse?.companyName || 'a matched company'} as {companiesHouse?.companyStatus}. The business may still be open under another company, so check before you contact them.
                    </div>
                  )}
                  {lead.enrichment?.detectedEcommercePlatform && (
                    <div className="text-[12px] text-[#736B60] dark:text-[#8b949e]">
                      Ordering provider: <span className="font-medium text-[#2C2924] dark:text-[#f0f6fc]">{lead.enrichment.detectedEcommercePlatform}</span>
                    </div>
                  )}

                  {(lead.enrichment?.socialAudit || lead.raw?.socialProfile || lead.raw?.socialDiscovery) && (
                    <div className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] p-3 space-y-1.5 text-[12px]">
                      <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc]">Social profile</span>
                      <div className="grid grid-cols-2 gap-2 text-[#58524A] dark:text-[#c9d1d9]">
                        <span>Handle: {lead.enrichment?.socialAudit?.handle || lead.raw?.socialProfile?.handle || lead.raw?.socialDiscovery?.instagramHandle || 'Not found'}</span>
                        <span>Followers: {lead.enrichment?.socialAudit?.followerCount ?? lead.raw?.socialProfile?.followerCount ?? 'Not checked'}</span>
                        <span>Identity: {lead.enrichment?.socialAudit?.identityStatus || lead.raw?.socialProfile?.identityStatus || 'Unknown'}</span>
                        <span>Verified: {lead.enrichment?.socialAudit?.profileVerified == null ? 'Unknown' : lead.enrichment.socialAudit.profileVerified ? 'Yes' : 'No'}</span>
                      </div>
                      {lead.enrichment?.socialAudit?.bio && <p className="text-[#736B60] dark:text-[#8b949e] break-words">Bio: {lead.enrichment.socialAudit.bio}</p>}
                    </div>
                  )}

                  {/* Badges Grid */}
                  <div className="flex flex-wrap gap-1.5 text-[12px]">
                    <span className="px-2.5 py-1 rounded-lg bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] text-[#58524A] dark:text-[#c9d1d9]">
                      Secure: {sslLabel}
                    </span>
                    <span className="px-2.5 py-1 rounded-lg bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] text-[#58524A] dark:text-[#c9d1d9]">
                      Works on mobile: {mobileLabel}
                    </span>
                    <span className="px-2.5 py-1 rounded-lg bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] text-[#58524A] dark:text-[#c9d1d9]">
                      Booking or ordering: {orderingLabel}
                    </span>
                    {lead.enrichment?.staleYearDetected && (
                      <span className="px-2.5 py-1 rounded-lg bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.18)] text-[#A85F4F] dark:text-[#ff7b72] border border-[#E7B8B0] dark:border-[rgba(248,81,73,0.35)]">
                        Old copyright year: {lead.enrichment.staleYearDetected}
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
                      <span className="text-[#736B60] dark:text-[#8b949e]">Website score</span>
                      <span className="font-bold text-[#5C7690] dark:text-[#79c0ff]">{lead.enrichment.websiteAudit.score} / 100 · {lead.enrichment.websiteAudit.coverage}% checked</span>
                    </div>
                    {(lead.enrichment.websiteQualityEvidence || []).length > 0 && (
                      <p className="text-[12px] text-[#58524A] dark:text-[#c9d1d9]">Based on: {lead.enrichment.websiteQualityEvidence?.join(' ')}</p>
                    )}
                    {lead.enrichment.websiteAudit.coverage < 70 && (
                      <p className="text-[12px] text-[#8A6427] dark:text-[#f2cc60]">Only part of the site could be checked, so something not listed here may still exist.</p>
                    )}
                    <details className="pt-1">
                      <summary className="cursor-pointer text-[12px] font-medium text-[#5C7690] dark:text-[#79c0ff]">Show website score details</summary>
                      <div className="grid grid-cols-2 gap-1.5 pt-2 text-[11px]">
                        {(Object.entries(lead.enrichment.websiteAudit.dimensions || {}) as Array<[string, { score?: number; max?: number; status?: string }]>).map(([name, dimension]) => (
                          <div key={name} className="rounded-lg bg-[#FAF8F4] dark:bg-[#21262d] p-2">
                            <span className="capitalize text-[#736B60] dark:text-[#8b949e] block">{name.replace(/([A-Z])/g, ' $1')}</span>
                            <strong>{dimension.score ?? '—'}/{dimension.max ?? '—'} · {dimension.status || 'Unknown'}</strong>
                          </div>
                        ))}
                      </div>
                    </details>
                    {lead.enrichment.pageSpeed && (
                      <div className="rounded-xl border border-[#CAD8E2] dark:border-[rgba(88,166,255,0.35)] bg-[#F4F8FB] dark:bg-[rgba(56,139,253,0.12)] p-3 space-y-2 text-[12px]">
                        <div className="flex items-center justify-between gap-2"><span className="font-semibold text-[#5C7690] dark:text-[#79c0ff]">Google speed test (mobile)</span><span className="text-[#736B60]">{new Date(lead.enrichment.pageSpeed.fetchedAt).toLocaleDateString()}</span></div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2"><span>Performance: <strong>{lead.enrichment.pageSpeed.performanceScore ?? '—'}</strong></span><span>Accessibility: <strong>{lead.enrichment.pageSpeed.accessibilityScore ?? '—'}</strong></span><span>SEO: <strong>{lead.enrichment.pageSpeed.seoScore ?? '—'}</strong></span><span>Best practices: <strong>{lead.enrichment.pageSpeed.bestPracticesScore ?? '—'}</strong></span></div>
                      </div>
                    )}
                    {(lead.enrichment.conversionOpportunities || []).length > 0 && (
                      <div className="pt-2 border-t border-[#F0EBE0] dark:border-[#30363d] space-y-1">
                        <span className="text-[12px] font-semibold text-[#736B60] dark:text-[#8b949e]">What could be improved</span>
                        {(lead.enrichment.conversionOpportunities || []).map((opportunity) => (
                          <p key={opportunity.type} className="text-[12px] text-[#58524A] dark:text-[#c9d1d9]">• {opportunity.title} ({opportunity.confidence != null ? `${Math.round(opportunity.confidence * 100)}% sure` : 'to check'})</p>
                        ))}
                      </div>
                    )}
                    </>
                  )}
                </div>

                {/* C. Change the score */}
                {['awaiting_approval', 'approved'].includes(lead.status) && onOverrideScore && (
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <label htmlFor="lead-score-override" className="font-semibold text-[12px] uppercase tracking-wider text-[#58524A] dark:text-[#c9d1d9]">Change the score</label>
                      <div className="flex items-center gap-1.5">
                        <input
                          id="lead-score-override"
                          value={overrideScore}
                          onChange={(e) => setOverrideScore(e.target.value)}
                          type="number"
                          min="0"
                          max="100"
                          className="w-16 bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] rounded-lg px-2 py-1.5 text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc] text-center"
                        />
                        <button
                          type="button"
                          onClick={() => void handleOverrideScore()}
                          disabled={scoreBusy || Number(overrideScore) === finalScore}
                          className="px-3 py-1.5 rounded-lg border border-[#E6E0D4] dark:border-[#30363d] text-[#58524A] dark:text-[#c9d1d9] text-[12.5px] font-medium hover:bg-[#F4F1EA] dark:hover:bg-[#30363d] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {scoreBusy ? 'Saving…' : 'Save'}
                        </button>
                      </div>
                    </div>
                    <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">Use this if you know something the check missed.</p>
                    {scoreMessage && <p role="status" className={`text-[12px] font-medium ${noteTone(scoreMessage.ok)}`}>{scoreMessage.text}</p>}
                  </div>
                )}

                {/* D. What happened after contact */}
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-[#2C2924] dark:text-[#f0f6fc] font-semibold text-[12px] uppercase tracking-wider">
                      <Award className="h-4 w-4 text-[#5B7F63] dark:text-[#7ee787] shrink-0" />
                      <span>What happened after contact</span>
                    </div>
                  </div>

                  {outcomeOptions.length === 0 ? (
                    <p className="text-[12.5px] text-[#736B60] dark:text-[#8b949e]">
                      {lead.status === 'rejected' ? 'This lead was rejected, so there is no result to record.' : 'You can record replies, meetings and sales here once the lead is approved and marked as sent.'}
                    </p>
                  ) : (
                  <div className="space-y-3 text-[12px]">
                    <div>
                      <label htmlFor="lead-outcome" className="text-[12px] text-[#736B60] dark:text-[#8b949e] font-medium block mb-1">Result</label>
                      <select
                        id="lead-outcome"
                        value={outcomeStatus}
                        onChange={(e) => setOutcomeStatus(e.target.value as SalesOutcomeStatus)}
                        className="w-full bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] rounded-xl px-3 py-2 text-[12px] text-[#2C2924] dark:text-[#f0f6fc]"
                      >
                        {outcomeOptions.map((status) => <option key={status} value={status}>{statusLabel(status)}</option>)}
                      </select>
                    </div>

                    {outcomeStatus === 'won' && (
                      <div className="grid grid-cols-3 gap-2">
                        <input type="number" min="0" value={revenueAmount} onChange={(e) => setRevenueAmount(e.target.value)} aria-label="Amount won" placeholder="Amount" className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] px-3 py-2 text-[12px]" />
                        <input value={revenueCurrency} onChange={(e) => setRevenueCurrency(e.target.value.toUpperCase().slice(0, 3))} aria-label="Currency" placeholder="USD" className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] px-3 py-2 text-[12px]" />
                        <select aria-label="Payment type" value={revenueType} onChange={(e) => setRevenueType(e.target.value as typeof revenueType)} className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] px-3 py-2 text-[12px]"><option value="one_time">One-time</option><option value="recurring">Recurring</option><option value="unknown">Unknown</option></select>
                      </div>
                    )}

                    {outcomeStatus === 'lost' && (
                      <div>
                        <label className="text-[12px] text-[#A85F4F] dark:text-[#ff7b72] font-medium block mb-1">Why was it lost?</label>
                        <select
                          value={lostReason}
                          onChange={(e) => setLostReason(e.target.value)}
                          className="w-full bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] rounded-xl px-3 py-2 text-[12px] text-[#2C2924] dark:text-[#f0f6fc]"
                        >
                          <option value="price">Price too high</option>
                          <option value="no_need">Says they do not need it</option>
                          <option value="already_has_developer">Already works with someone</option>
                          <option value="already_has_website">Already has a new website</option>
                          <option value="no_budget">No budget</option>
                          <option value="unreachable">Could not reach them</option>
                          <option value="wrong_contact">Wrong person</option>
                          <option value="timing">Bad timing</option>
                          <option value="not_interested">Not interested</option>
                          <option value="other">Other reason</option>
                        </select>
                      </div>
                    )}

                    <div>
                      <label htmlFor="lead-outcome-notes" className="text-[12px] text-[#736B60] dark:text-[#8b949e] font-medium block mb-1">Notes</label>
                      <input
                        id="lead-outcome-notes"
                        type="text"
                        value={outcomeNotes}
                        onChange={(e) => setOutcomeNotes(e.target.value)}
                        placeholder="For example: call again next Tuesday"
                        className="w-full bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] rounded-xl px-3 py-2 text-[12px] text-[#2C2924] dark:text-[#f0f6fc]"
                      />
                    </div>

                    <button
                      onClick={handleSaveOutcome}
                      disabled={savingOutcome}
                      className="w-full mt-2 py-2 rounded-xl bg-[#5B7F63] hover:bg-[#4B6B53] text-white text-[12px] font-medium transition-colors cursor-pointer"
                    >
                      {savingOutcome ? 'Saving…' : 'Save result'}
                    </button>
                  </div>
                  )}
                  {outcomeMessage && <p role="status" className={`text-[12px] font-medium ${noteTone(outcomeMessage.ok)}`}>{outcomeMessage.text}</p>}
                </div>
              </div>
              <LeadQualityPanel lead={lead} reviewPacket={reviewPacket} />
            </div>
          )}

          {/* TAB 2: 3-TOUCH PITCH DRAFT */}
          {activeTab === 'draft' && (
            <div className="space-y-4 max-w-4xl mx-auto">
              {lead.manualOutreachAsset && (
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-4 sm:p-5 space-y-3 shadow-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[14px] text-[#2C2924] dark:text-[#f0f6fc]">{lead.manualOutreachAsset.title}</span>
                    <span className={`${chip} ${neutralChip}`}>You send this one yourself</span>
                  </div>
                  <p className="whitespace-pre-wrap rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-4 text-[13.5px] leading-relaxed text-[#2C2924] dark:text-[#f0f6fc]">{lead.manualOutreachAsset.message}</p>
                  {(lead.manualOutreachAsset.instructions || []).length > 0 && (
                    <ul className="list-disc pl-4 space-y-1 text-[12.5px] text-[#58524A] dark:text-[#c9d1d9]">
                      {(lead.manualOutreachAsset.instructions || []).map((instruction, index) => <li key={`${instruction}-${index}`}>{instruction}</li>)}
                    </ul>
                  )}
                  <div className="flex flex-wrap items-center gap-2 border-t border-[#F0EBE0] dark:border-[#30363d] pt-3">
                    <button type="button" onClick={() => void copyText(lead.manualOutreachAsset?.message || '', setCopiedCurrent)} className="px-3 py-1.5 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] text-[12px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F2EFE8] dark:hover:bg-[#30363d] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed">
                      {copiedCurrent ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} {copiedCurrent ? 'Copied' : 'Copy message'}
                    </button>
                    <span className="flex-1" />
                    <label htmlFor="manual-outcome" className="text-[12px] text-[#736B60] dark:text-[#8b949e]">After you contact them:</label>
                    <select id="manual-outcome" value={manualOutcome} onChange={(event) => setManualOutcome(event.target.value)} className="bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] rounded-xl px-3 py-1.5 text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc]">
                      <option value="sent_manually">I sent it</option>
                      <option value="spoke_to_them">I spoke to them</option>
                      <option value="no_answer">No answer</option>
                    </select>
                    <button type="button" onClick={() => void recordManualOutreach()} disabled={manualOutreachBusy} className="rounded-xl bg-[#5B7F63] hover:bg-[#4B6B53] text-white px-3 py-1.5 text-[12px] font-medium disabled:opacity-50 cursor-pointer">{manualOutreachBusy ? 'Saving…' : 'Save'}</button>
                  </div>
                  {manualMessage && <p role="status" className={`text-[12px] font-medium ${noteTone(manualMessage.ok)}`}>{manualMessage.text}</p>}
                </div>
              )}
              {!lead.draft && !lead.manualOutreachAsset && (
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-8 text-center space-y-1.5">
                  <p className="text-[14px] font-semibold text-[#2C2924] dark:text-[#f0f6fc]">No message has been written yet</p>
                  <p className="text-[12.5px] text-[#736B60] dark:text-[#8b949e]">A draft is written once the lead passes the checks and has a way to be contacted.</p>
                </div>
              )}
              {lead.draft ? (
              <>
              <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-4 sm:p-6 space-y-4 shadow-xs">
                {/* Channel & Action Controls Header */}
                <div className="flex items-center justify-between pb-3 border-b border-[#F0EBE0] dark:border-[#30363d] flex-wrap gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-[14px] text-[#2C2924] dark:text-[#f0f6fc]">{draftChannel === 'email' ? 'Email' : channelLabel(draftChannel)} draft</span>
                    <span className="text-[12px] text-[#736B60] dark:text-[#8b949e] break-all">{contactRuleTarget ? `to ${contactRuleTarget}` : 'no address found'}</span>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      onClick={handleCopyCurrent}
                      className="px-3 py-1.5 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] text-[12px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F2EFE8] dark:hover:bg-[#2d333b] flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      {copiedCurrent ? <Check className="h-3.5 w-3.5 text-[#5B7F63] dark:text-[#7ee787]" /> : <Copy className="h-3.5 w-3.5" />}
                      <span>{copiedCurrent ? 'Copied' : 'Copy this message'}</span>
                    </button>
                    <button
                      onClick={handleCopyAll}
                      className="px-3 py-1.5 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] text-[12px] text-[#2C2924] dark:text-[#f0f6fc] font-medium hover:bg-[#F2EFE8] dark:hover:bg-[#2d333b] flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      {copiedAll ? <Check className="h-3.5 w-3.5 text-[#5B7F63] dark:text-[#7ee787]" /> : <Layers className="h-3.5 w-3.5 text-[#5B7F63] dark:text-[#7ee787]" />}
                      <span>{copiedAll ? 'Copied' : 'Copy all'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => (isEditingDraft ? discardDraftChanges() : setIsEditingDraft(true))}
                      className="px-3 py-1.5 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] text-[12px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F2EFE8] dark:hover:bg-[#2d333b] flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Edit2 className="h-3.5 w-3.5" />
                      <span>{isEditingDraft ? 'Discard changes' : 'Edit'}</span>
                    </button>
                  </div>
                </div>

                {/* The first message and its follow-ups */}
                <div className="grid grid-cols-2 xl:grid-cols-4 gap-2.5">
                  {TOUCH_KEYS.map((key, index) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={activeTouchKey === key}
                      onClick={() => setActiveTouchKey(key)}
                      className={`p-3 rounded-xl border text-left transition-all cursor-pointer min-w-0 ${
                        activeTouchKey === key
                          ? 'bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.18)] border-[#5B7F63] dark:border-[#3fb950]'
                          : 'bg-[#FAF8F4] dark:bg-[#21262d] border-[#EAE4D9] dark:border-[#30363d] hover:bg-[#F5F2EB] dark:hover:bg-[#30363d]'
                      }`}
                    >
                      <span className="block font-semibold text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc]">{index === 0 ? 'First message' : `Follow-up ${index}`}</span>
                      <span className="block text-[12px] text-[#736B60] dark:text-[#8b949e]">
                        {!sequence[key].message ? 'Not written' : sequence[key].delayDays ? `Day ${sequence[key].delayDays}` : 'Day you send it'}
                      </span>
                    </button>
                  ))}
                </div>

                {/* Strategy note */}
                {lead.draft?.languageNotes && (
                  <div className="p-3 bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] rounded-xl text-[12px] text-[#58524A] dark:text-[#c9d1d9] flex items-start gap-2.5">
                    <Sparkles className="h-4 w-4 text-[#5B7F63] dark:text-[#7ee787] shrink-0 mt-0.5" />
                    <span className="break-words">
                      <strong className="text-[#2C2924] dark:text-[#f0f6fc]">Note:</strong> {lead.draft.languageNotes}
                    </span>
                  </div>
                )}

                {/* Editor / Message Viewer */}
                {isEditingDraft ? (
                  <div className="space-y-3 pt-2">
                    {draftChannel === 'email' && (
                      <div>
                        <label htmlFor="draft-subject" className="text-[12px] text-[#736B60] dark:text-[#8b949e] block mb-1 font-medium">Subject</label>
                        <input
                          id="draft-subject"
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
                      <label htmlFor="draft-message" className="text-[12px] text-[#736B60] dark:text-[#8b949e] block mb-1 font-medium">Message</label>
                      <textarea
                        id="draft-message"
                        rows={10}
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
                        disabled={savingDraft || !hasUnsavedDraft}
                        className="px-4 py-2 rounded-xl bg-[#5B7F63] text-white text-[12px] font-medium hover:bg-[#4B6B53] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {savingDraft ? 'Saving…' : 'Save changes'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="bg-[#FAF8F4] dark:bg-[#21262d] p-5 rounded-2xl border border-[#F0EBE0] dark:border-[#30363d] space-y-3">
                    {draftChannel === 'email' && (
                      <div className="pb-2.5 border-b border-[#EAE4D9] dark:border-[#30363d]">
                        <span className="text-[12px] text-[#736B60] dark:text-[#8b949e] block">Subject</span>
                        <p className="text-[13.5px] font-medium text-[#2C2924] dark:text-[#f0f6fc] mt-0.5 break-words">
                          {sequence[activeTouchKey].subject || 'No subject'}
                        </p>
                      </div>
                    )}
                    <p className="text-[13.5px] text-[#2C2924] dark:text-[#f0f6fc] whitespace-pre-wrap leading-relaxed break-words font-sans">
                      {sequence[activeTouchKey].message || 'This message has not been written yet.'}
                    </p>
                  </div>
                )}
              </div>

              {contactRuleTarget && (
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-4 sm:p-5 space-y-3 shadow-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc]">Permission to contact</span>
                    <span className={`${chip} ${outreachControl?.suppressed ? 'bg-[#FFF4F1] text-[#A85F4F] border-[#E7B8B0]' : outreachControl?.consentStatus === 'opted_in' ? 'bg-[#E9F0E9] text-[#3F5A45] border-[#CDDCC9]' : neutralChip}`}>
                      {outreachControl?.suppressed ? 'Do not contact' : outreachControl?.consentStatus === 'opted_in' ? 'Permission recorded' : 'Not recorded'}
                    </span>
                  </div>
                  <p className="text-[12.5px] text-[#58524A] dark:text-[#c9d1d9]">A message can only be marked as sent when you have recorded that {contactRuleTarget} agreed to hear from you.</p>
                  {!outreachControl?.suppressed && (
                    <div className="flex flex-wrap items-center gap-2">
                      {outreachControl?.consentStatus !== 'opted_in' && (
                        <>
                          <input aria-label="How they gave permission" value={consentSource} onChange={(event) => setConsentSource(event.target.value)} placeholder="How? For example: phone call on 3 May" className="bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] rounded-xl px-3 py-1.5 text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc] min-w-0 flex-1 basis-56" />
                          <button type="button" disabled={controlBusy || !consentSource.trim()} onClick={() => void recordConsent()} className="px-3 py-1.5 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] text-[12px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F2EFE8] dark:hover:bg-[#30363d] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed">Record permission</button>
                        </>
                      )}
                      {confirmSuppress ? (
                        <span className="flex flex-wrap items-center gap-2 text-[12px] text-[#A85F4F] dark:text-[#ff7b72]">
                          Block all future messages to this contact?
                          <button type="button" disabled={controlBusy} onClick={() => void suppressContact()} className="rounded-xl bg-[#A85F4F] px-3 py-1.5 text-[12px] font-medium text-white cursor-pointer disabled:opacity-50">Yes, block</button>
                          <button type="button" onClick={() => setConfirmSuppress(false)} className="px-3 py-1.5 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] text-[12px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F2EFE8] dark:hover:bg-[#30363d] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed">Keep</button>
                        </span>
                      ) : (
                        <button type="button" onClick={() => setConfirmSuppress(true)} className="px-2 py-1.5 text-[12px] font-medium text-[#A85F4F] dark:text-[#ff7b72] hover:underline cursor-pointer">Do not contact</button>
                      )}
                    </div>
                  )}
                  {controlMessage && <p role="status" className={`text-[12px] font-medium ${noteTone(controlMessage.ok)}`}>{controlMessage.text}</p>}
                </div>
              )}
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
                    <ShieldAlert className="h-4 w-4 shrink-0" /> Please note
                  </span>
                  {lead.enrichment?.promptInjectionDetected && <p className="text-[12px] text-[#9A493D] dark:text-[#ff7b72] break-words">Text on their website looked like instructions meant for an AI. It was ignored.</p>}
                  {(lead.enrichment?.securityWarnings || []).map((warning, index) => <p key={`security-${index}`} className="text-[12px] text-[#9A493D] dark:text-[#ff7b72] break-words">{warning}</p>)}
                  {(lead.scoring?.evidenceWarnings || []).map((warning, index) => <p key={`evidence-${index}`} className="text-[12px] text-[#8A6427] dark:text-[#f2cc60] break-words">{warning}</p>)}
                </div>
              )}

              {/* Multi-Agent Audit Trail */}
              <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-4">
                <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc] block">
                  How this lead was judged
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[12px]">
                  <div className="p-3.5 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d] space-y-1">
                    <span className="font-semibold text-[#5C7690] dark:text-[#79c0ff] block">1. Find and check</span>
                    <p className="text-[#58524A] dark:text-[#c9d1d9] break-words">{lead.enrichment?.summary || 'Not done yet.'}</p>
                  </div>
                  <div className="p-3.5 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d] space-y-1">
                    <span className="font-semibold text-[#3B7A8C] dark:text-[#79c0ff] block">2. Business fit</span>
                    <p className="text-[#58524A] dark:text-[#c9d1d9] break-words">{lead.buyerIntelligence?.reasoning || 'Not done yet.'}</p>
                  </div>
                  <div className="p-3.5 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d] space-y-1">
                    <span className="font-semibold text-[#A8763F] dark:text-[#f0883e] block">3. First score</span>
                    <p className="text-[#58524A] dark:text-[#c9d1d9] break-words">{lead.scoring?.reasoning || 'Not done yet.'}</p>
                  </div>
                  <div className="p-3.5 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d] space-y-1">
                    <span className="font-semibold text-[#7A6683] dark:text-[#d2a8ff] block">4. Second check</span>
                    <p className="text-[#58524A] dark:text-[#c9d1d9] break-words">{cleanArbiterReason(lead.arbiter?.reasoning)}</p>
                  </div>
                </div>
              </div>

              {/* Review breakdown is placed directly below score breakdown in the left overview column. */}

              {/* Meta advertising evidence */}
              {lead.raw.adMonitoring && <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                <div className="flex items-center justify-between gap-3"><div><span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc]">Facebook and Instagram ads</span><p className="text-[12px] text-[#736B60] dark:text-[#8b949e] mt-1">Running ads shows they are active, not how much they spend or earn.</p></div><span className="rounded-full px-2.5 py-1 text-[11px] bg-[#E9EEF2] text-[#5C7690]">{lead.raw.adMonitoring.status.replace(/_/g, ' ')}</span></div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[12px]">
                  <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Active ads</span><strong>{lead.raw.adMonitoring.activeAdCount}</strong></div>
                  <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Running for</span><strong>{lead.raw.adMonitoring.sustainedDays != null ? lead.raw.adMonitoring.sustainedDays + ' days' : 'Unknown'}</strong></div>
                  <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Match with this business</span><strong>{Math.round(lead.raw.adMonitoring.matchConfidence * 100)}%</strong></div>
                  <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Country searched</span><strong>{lead.raw.adMonitoring.countryQueried || 'Unknown'}</strong></div>
                  <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Checked on</span><strong>{lead.raw.adMonitoring.observedAt ? new Date(lead.raw.adMonitoring.observedAt).toLocaleDateString() : 'Unknown'}</strong></div>
                </div>
                {lead.raw.adMonitoring.skipReason && <p className="text-[12px] text-[#736B60]">Ads were not checked ({humanize(lead.raw.adMonitoring.skipReason).toLowerCase()}). They may still be running some.</p>}
                {lead.raw.adMonitoring.landingUrls.length > 0 && <div><span className="font-medium text-[12px]">Landing pages</span>{lead.raw.adMonitoring.landingUrls.map((url) => <a key={url} href={url} target="_blank" rel="noreferrer" className="block truncate text-[12px] text-[#5C7690] mt-1">{url}</a>)}</div>}
                {lead.raw.adMonitoring.adTexts.length > 0 && <div><span className="font-medium text-[12px]">What the ads say</span>{lead.raw.adMonitoring.adTexts.slice(0, 3).map((text, index) => <p key={index} className="mt-1 text-[12px] line-clamp-2">{text}</p>)}</div>}
                {lead.raw.adMonitoring.snapshotUrls.length > 0 && <div><span className="font-medium text-[12px]">See the ads</span>{lead.raw.adMonitoring.snapshotUrls.map((url) => <a key={url} href={url} target="_blank" rel="noreferrer" className="ml-2 text-[12px] text-[#5C7690]">Open</a>)}</div>}
              </div>}

              {lead.raw.competitiveContext && (
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                  <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc]">Compared with similar businesses</span>
                  <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">Compared with {lead.raw.competitiveContext.cohortSize} {lead.raw.competitiveContext.cohortLabel} found in the same search.</p>
                  <div className="space-y-1 text-[12px] text-[#58524A] dark:text-[#c9d1d9]">{(lead.raw.competitiveContext.comparisonEvidence || []).map((item, index) => <p key={index}>• {item}</p>)}</div>
                </div>
              )}

              {/* Structured score comparison */}
              {lead.arbiter?.blindBreakdown && lead.scoring && (
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc]">Score comparison</span>
                    <span className="text-[12px] text-[#736B60] dark:text-[#8b949e]">First score → second check</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[12px]">
                    {SCORE_PARTS.map((part) => (
                      <div key={part.key} className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5">
                        <span className="text-[#736B60] block">{part.label}</span>
                        <strong>{scorePart(lead, part) ?? '—'} → {(lead.arbiter?.blindBreakdown as unknown as Record<string, number> | undefined)?.[part.key] ?? '—'}</strong> <span className="text-[#736B60]">of {part.max}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {lead.contactStrategy && (
                <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc]">How to contact them</span>
                      <p className="text-[12px] text-[#736B60] dark:text-[#8b949e] mt-1">Who to contact, how, and what to say.</p>
                    </div>
                    <span className="rounded-full px-2.5 py-1 text-[11px] bg-[#E9EEF2] dark:bg-[rgba(88,166,255,0.12)] text-[#5C7690] dark:text-[#79c0ff]">{humanize(String(lead.contactStrategy.decision || 'needs_review'))}</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[12px]">
                    <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Contact</span><strong>{humanize(lead.contactStrategy.targetRole)}</strong><p className="text-[#736B60] mt-1">{lead.contactStrategy.targetIdentityConfidence}% sure</p></div>
                    <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Best channel</span><strong>{channelLabel(lead.contactStrategy.recommendedChannel)}</strong><p className="text-[#736B60] mt-1">{lead.contactStrategy.channelConfidence}% sure</p></div>
                    <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Send as</span><strong>{humanize(lead.contactStrategy.senderMode)}</strong><p className="text-[#736B60] mt-1 break-words">{lead.contactStrategy.senderIdentity}</p></div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[12px]">
                  <div><span className="font-medium text-[#58524A] dark:text-[#c9d1d9] block mb-1">How to approach</span><p className="text-[#58524A] dark:text-[#c9d1d9] leading-relaxed">{lead.contactStrategy.approach}</p></div>
                  <div><span className="font-medium text-[#58524A] dark:text-[#c9d1d9] block mb-1">Why this way</span><p className="text-[#58524A] dark:text-[#c9d1d9] leading-relaxed">{lead.contactStrategy.reason}</p></div>
                  </div>
                  <div className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] p-3"><span className="font-medium text-[#A8763F] dark:text-[#f0883e] block mb-1">Best thing to mention</span><p className="text-[12px] text-[#58524A] dark:text-[#c9d1d9]">{lead.contactStrategy.strongestAngle}</p></div>
                  {(lead.contactStrategy.researchNeeded?.length > 0 || lead.contactStrategy.risks?.length > 0) && <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[12px]">
                    {lead.contactStrategy.researchNeeded?.length > 0 && <div className="rounded-xl bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] p-3"><span className="font-medium text-[#8A6427] dark:text-[#f2cc60] block mb-1">Find out first</span><ul className="list-disc pl-4 space-y-1 text-[#58524A] dark:text-[#c9d1d9]">{lead.contactStrategy.researchNeeded.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul></div>}
                    {lead.contactStrategy.risks?.length > 0 && <div className="rounded-xl bg-[#F5E9E5] dark:bg-[rgba(248,81,73,0.12)] p-3"><span className="font-medium text-[#8A4B3C] dark:text-[#ffaba5] block mb-1">Be careful about</span><ul className="list-disc pl-4 space-y-1 text-[#58524A] dark:text-[#c9d1d9]">{lead.contactStrategy.risks.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul></div>}
                  </div>}
                </div>
              )}

              {/* Contact and social research evidence */}
              <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc]">Contact research</span>
                    <p className="text-[12px] text-[#736B60] dark:text-[#8b949e] mt-1">Every contact detail found, and whether it was checked.</p>
                  </div>
                  <span className="rounded-full px-2.5 py-1 text-[11px] bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.16)] text-[#3F5A45] dark:text-[#7ee787]">{contactResearch.length} {contactResearch.length === 1 ? 'check' : 'checks'}</span>
                </div>

                {contactDiscovery && (
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[12px]">
                    {[
                      ['Emails', contactDiscovery.emails?.length || 0],
                      ['Phone numbers', contactDiscovery.phones?.length || 0],
                      ['Contact pages', contactDiscovery.contactPages?.length || 0],
                      ['Contact forms', contactDiscovery.contactForms?.length || 0],
                      ['WhatsApp links', contactDiscovery.whatsappLinks?.length || 0],
                    ].map(([label, count]) => <div key={label} className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">{label}</span><strong>{count}</strong></div>)}
                  </div>
                )}

                {emailDomainMismatch && (
                  <div className="rounded-xl border border-[#E3A39A] bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.12)] p-3 text-[12px] text-[#8A4B3C] dark:text-[#ffaba5]">
                    <strong>Wrong email?</strong> {observedEmail} does not match their website {websiteHost}, so it will not be used.
                  </div>
                )}

                {contactResearch.length > 0 ? (
                  <div className="space-y-2">
                    {contactResearch.map((record, index) => (
                      <div key={`${record.provider}-${record.observedAt}-${index}`} className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] p-3 text-[12px]">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc] capitalize">{record.provider === 'zerobounce' ? 'ZeroBounce' : record.provider === 'twilio' ? 'Twilio Lookup' : record.provider === 'veriphone' ? 'Veriphone' : record.provider}</span>
                          <span className={`rounded-full px-2 py-0.5 capitalize ${record.status === 'completed' ? 'bg-[#E9F0E9] text-[#3F5A45] dark:bg-[rgba(46,160,67,0.16)] dark:text-[#7ee787]' : record.status === 'failed' ? 'bg-[#F5E9E5] text-[#8A4B3C] dark:bg-[rgba(248,81,73,0.12)] dark:text-[#ffaba5]' : 'bg-[#FFF8E8] text-[#8A6427] dark:bg-[rgba(210,153,34,0.12)] dark:text-[#f2cc60]'}`}>{humanize(record.status)}</span>
                        </div>
                        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[#58524A] dark:text-[#c9d1d9]">
                          {record.email && <span>Email: <strong>{record.email}</strong> · {humanize(record.emailStatus || 'not checked').toLowerCase()}</span>}
                          {record.phoneNormalized && <span>Phone: <strong>{record.phoneNormalized}</strong></span>}
                          {record.phoneValid != null && <span>Number: <strong>{record.phoneValid ? 'valid' : 'not valid'}</strong></span>}
                          {record.phoneLineType && <span>Line: <strong className="">{humanize(record.phoneLineType)}</strong></span>}
                        </div>
                        {record.evidence?.length > 0 && <p className="mt-1.5 text-[#736B60] dark:text-[#8b949e]">{record.evidence.join(' ')}</p>}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">No extra check was paid for. The details come from public pages.</p>
                )}

                {contactDiscovery && (contactDiscovery.emails?.length > 0 || contactDiscovery.phones?.length > 0 || contactDiscovery.contactPages?.length > 0 || contactDiscovery.contactForms?.length > 0 || contactDiscovery.whatsappLinks?.length > 0) && (
                  <div className="space-y-1.5 text-[12px]">
                    <span className="font-medium text-[#58524A] dark:text-[#c9d1d9]">Where they were found</span>
                    {[...(contactDiscovery.emails || []), ...(contactDiscovery.phones || [])].slice(0, 6).map((item, index) => <p key={`${item.kind}-${item.value}-${index}`} className="text-[#736B60] dark:text-[#8b949e] break-all"><strong className="capitalize">{item.kind}</strong>: {item.value} · {item.sourceUrl}</p>)}
                    {[...(contactDiscovery.contactPages || []), ...(contactDiscovery.contactForms || []), ...(contactDiscovery.whatsappLinks || [])].slice(0, 6).map((url, index) => <a key={`${url}-${index}`} href={url} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-[#5C7690] dark:text-[#79c0ff] hover:underline break-all"><ExternalLink className="h-3 w-3 shrink-0" />{url}</a>)}
                  </div>
                )}
              </div>

              <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc]">Social research</span>
                    <p className="text-[12px] text-[#736B60] dark:text-[#8b949e] mt-1">Public social pages that were checked, other than Instagram.</p>
                  </div>
                  <span className="rounded-full px-2.5 py-1 text-[11px] bg-[#E9EEF2] dark:bg-[rgba(88,166,255,0.12)] text-[#5C7690] dark:text-[#79c0ff]">{socialProfiles.length} checked</span>
                </div>
                <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">{candidateSocialLinks.length ? `${candidateSocialLinks.length} link${candidateSocialLinks.length === 1 ? '' : 's'} found. ${socialProfiles.length ? 'What we read is below.' : 'None has been read yet.'}` : 'No social links were found for this lead.'}</p>
                {socialProfiles.length > 0 && <div className="space-y-2">{socialProfiles.map((profile, index) => <div key={`${profile.platform}-${profile.handle || index}`} className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] p-3 text-[12px]"><div className="flex items-center justify-between gap-2 flex-wrap"><span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc] capitalize">{profile.platform} {profile.handle ? `· ${profile.handle}` : ''}</span><span className="capitalize text-[#5C7690] dark:text-[#79c0ff]">{humanize(profile.identityStatus || 'unverified')} · {profile.identityConfidence ?? 0}% match</span></div><div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[#58524A] dark:text-[#c9d1d9]"><span>Source: <strong>{profile.dataSource === 'lobstr' ? 'Lobstr.io' : profile.dataSource}</strong></span>{profile.followerCount != null && <span>Followers: <strong>{Number(profile.followerCount).toLocaleString()}</strong></span>}{profile.linkedWebsiteOrContact && <a href={profile.linkedWebsiteOrContact} target="_blank" rel="noreferrer" className="text-[#5C7690] dark:text-[#79c0ff] hover:underline">Profile/site link</a>}</div>{profile.identityEvidence?.length ? <p className="mt-1.5 text-[#736B60] dark:text-[#8b949e]">{profile.identityEvidence.join(' ')}</p> : null}</div>)}</div>}
              </div>

              {/* Canonical Truth Claims */}
              <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc]">Facts and their sources</span>
                  <span className="text-[12px] text-[#736B60] dark:text-[#8b949e]">{truthLoading ? 'Loading…' : `${truthClaims.length} ${truthClaims.length === 1 ? 'fact' : 'facts'}`}</span>
                </div>
                {reviewPacket?.claimValidation?.length > 0 && (
                  <div className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[#58524A] dark:text-[#c9d1d9]">How well they are backed up</span>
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
                        return <span key={status} className={`rounded-full px-2 py-1 text-[11px] ${styles[status]}`}>{CLAIM_STATUS[status]}: {count}</span>;
                      })}
                    </div>
                  </div>
                )}
                {truthClaims.length === 0 ? (
                  <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">No facts have been saved for this lead yet.</p>
                ) : (
                  <div className="space-y-2 max-h-64 overflow-y-auto custom-scrollbar">
                    {truthClaims.map((claim) => {
                      const validation = reviewPacket?.claimValidation?.find((item: any) => item.claimId === claim.id);
                      return (
                      <div key={claim.id} className="p-2.5 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d] text-[12px]">
                        <div className="flex items-start justify-between gap-2 flex-wrap">
                          <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc] break-words">{claimLabel(claim.predicate)}</span>
                          <span className="text-[#5C7690] dark:text-[#79c0ff] shrink-0">{CLAIM_STATUS[validation?.status || claim.status] || humanize(validation?.status || claim.status)}</span>
                        </div>
                        <p className="text-[#58524A] dark:text-[#c9d1d9] mt-1 break-words">
                          {formatValue(claim.value)}
                        </p>
                        <p className="text-[#736B60] dark:text-[#8b949e] mt-1 break-all">
                          {sourceLabel(claim.source?.kind)} · {claim.source?.observedAt ? new Date(claim.source.observedAt).toLocaleDateString() : 'date not saved'} {claim.source?.url ? `· ${claim.source.url}` : ''}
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
                    <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc]">History</span>
                    <span className="text-[12px] text-[#736B60] dark:text-[#8b949e]">{reviewPacket.statusTransitions?.length || 0} stage changes</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[12px]">
                    <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Reviews</span><strong>{reviewPacket.humanReviews?.length || 0}</strong></div>
                    <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Times contacted</span><strong>{reviewPacket.outreachAttempts?.length || 0}</strong></div>
                    <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Facts</span><strong>{reviewPacket.claimSummary?.active || 0} current · {reviewPacket.claimSummary?.expired || 0} expired</strong></div>
                    <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Changes noticed</span><strong>{reviewPacket.temporal?.triggers?.length || 0}</strong></div>
                  </div>
                  <div className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] p-3">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[#736B60]">Cost of checking this lead</span>
                      <strong>${Number(reviewPacket.costs?.totalUsd || 0).toFixed(4)}</strong>
                    </div>
                    {reviewPacket.costs?.entries?.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {reviewPacket.costs.entries.map((entry: any, index: number) => (
                          <span key={`${entry.provider}-${entry.stage}-${index}`} className="rounded-full bg-white dark:bg-[#161b22] px-2 py-0.5 border border-[#EAE4D9] dark:border-[#30363d] text-[11px]">
                            {humanize(entry.provider)} · {humanize(entry.stage)} · ${Number(entry.amountUsd || 0).toFixed(4)}
                          </span>
                        ))}
                      </div>
                    ) : <p className="mt-1 text-[11px] text-[#736B60]">Nothing was charged.</p>}
                  </div>
                  {reviewPacket.temporal?.triggers?.length > 0 && <div className="rounded-xl border border-[#E7C98B] dark:border-[#6e561c] bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] p-3 space-y-1.5"><span className="font-semibold text-[#8A6427] dark:text-[#f2cc60]">Changes detected</span>{reviewPacket.temporal.triggers.map((trigger: any, index: number) => <div key={`${trigger.id || 'trigger'}-${index}`} className="text-[12px] text-[#58524A] dark:text-[#c9d1d9]"><strong>{humanize(String(trigger.type || 'change'))}</strong>{` · ${formatValue(trigger.previousValue)} → ${formatValue(trigger.currentValue)}`}<div className="text-[#736B60] mt-0.5">Noticed {trigger.detectedAt ? new Date(trigger.detectedAt).toLocaleString() : 'unknown'} · no longer counts after {trigger.expiresAt ? new Date(trigger.expiresAt).toLocaleDateString() : 'unknown'}</div>{trigger.evidence?.length ? <div className="mt-0.5">{trigger.evidence.join(' ')}</div> : null}</div>)}</div>}
                  <div className="space-y-1.5 max-h-48 overflow-y-auto custom-scrollbar">
                    {(reviewPacket.statusTransitions || []).slice(-8).reverse().map((transition: any, index: number) => (
                      <div key={`${transition.changedAt}-${index}`} className="flex items-center justify-between gap-3 text-[12px] border-b border-[#F0EBE0] dark:border-[#30363d] pb-1.5">
                        <span>{statusLabel(transition.fromStatus)} → {statusLabel(transition.toStatus)}</span>
                        <span className="text-[#736B60] shrink-0">{transition.changedAt ? new Date(transition.changedAt).toLocaleString() : 'unknown'}</span>
                      </div>
                    ))}
                  </div>
                  <div className="text-[12px] text-[#736B60] dark:text-[#8b949e]">
                    Places this lead was found: {reviewPacket.sourceObservations?.length || 0}
                    {reviewPacket.sourceObservations?.map((observation: any, index: number) => (
                      <span key={`${observation.sourceKind}-${index}`} className="ml-2 inline-flex rounded-full bg-[#FAF8F4] dark:bg-[#21262d] px-2 py-0.5 border border-[#EAE4D9] dark:border-[#30363d]">{humanize(observation.sourceKind)}</span>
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
        <div className="px-4 sm:px-6 py-3.5 border-t border-[#EAE4D9] dark:border-[#30363d] bg-white dark:bg-[#161b22] flex items-center justify-between flex-wrap gap-3 shrink-0">
          <div role="status" className="text-[12.5px] text-[#58524A] dark:text-[#c9d1d9] basis-64 flex-1">
            {actionError ? (
              <span className={`font-medium ${noteTone(false)}`}>{actionError}</span>
            ) : actionNote ? (
              <span className={`font-medium ${noteTone(true)}`}>{actionNote}</span>
            ) : (
              nextStepHint
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {isRejecting ? (
              <>
                <input
                  autoFocus
                  aria-label="Reason for rejecting (optional)"
                  value={rejectionReason}
                  onChange={(event) => setRejectionReason(event.target.value)}
                  placeholder="Reason (optional)"
                  className="bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] rounded-xl px-3 py-1.5 text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc] w-44 sm:w-56"
                />
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => void runDecision(() => onRejectLead(lead.id, reviewId, rejectionReason), 'This lead could not be rejected.')}
                  className="px-4 py-1.5 rounded-xl text-[12.5px] font-medium bg-[#A85F4F] hover:bg-[#8A4B3C] text-white transition-colors cursor-pointer disabled:opacity-50"
                >
                  {actionBusy ? 'Rejecting…' : 'Confirm reject'}
                </button>
                <button type="button" onClick={() => setIsRejecting(false)} className="px-3 py-1.5 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] text-[12px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F2EFE8] dark:hover:bg-[#30363d] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed">Go back</button>
              </>
            ) : (
              <>
                <button type="button" onClick={requestClose} className="px-3 py-1.5 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] text-[12px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F2EFE8] dark:hover:bg-[#30363d] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed">Close</button>
                {canReject && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => setIsRejecting(true)}
                    className="px-4 py-1.5 rounded-xl text-[12.5px] font-medium text-[#A85F4F] dark:text-[#ff7b72] bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.18)] hover:bg-[#F9DDD8] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    Reject
                  </button>
                )}
                {onQueueForReview && hasColdEmailRouteForUi(lead) && ['verification_required', 'qualified_no_contact', 'nurture'].includes(lead.status) && (
                  <button
                    type="button"
                    disabled={actionBusy || isSynthetic}
                    onClick={() => void runDecision(async () => { await onQueueForReview(lead.id); setActionNote('Moved to the review stage.'); }, 'This lead could not be sent to review.', false)}
                    className="px-3 py-1.5 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] text-[12px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F2EFE8] dark:hover:bg-[#30363d] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <ClipboardCheck className="h-3.5 w-3.5" /> {actionBusy ? 'Moving…' : 'Send to review'}
                  </button>
                )}
                {lead.status === 'awaiting_approval' && (
                  <button
                    type="button"
                    title={approveBlockedBy || undefined}
                    disabled={Boolean(approveBlockedBy) || actionBusy || hasUnsavedDraft}
                    onClick={() => void runDecision(() => onApprove(lead.id, reviewId), 'This lead could not be approved.')}
                    className="px-5 py-1.5 rounded-xl text-[12.5px] font-medium bg-[#5B7F63] hover:bg-[#4B6B53] text-white transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {actionBusy ? 'Approving…' : 'Approve message'}
                  </button>
                )}
                {lead.status === 'approved' && (
                  <button
                    type="button"
                    title={sendBlockedBy || 'Prospera does not send the message. This only records that you did'}
                    disabled={isSynthetic || Boolean(sendBlockedBy) || actionBusy || hasUnsavedDraft}
                    onClick={() => void runDecision(() => onSend(lead.id), 'This could not be marked as sent.')}
                    className="px-5 py-1.5 rounded-xl text-[12.5px] font-medium bg-[#5B7F63] hover:bg-[#4B6B53] text-white flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Send className="h-3.5 w-3.5" /> {actionBusy ? 'Saving…' : 'Mark as sent'}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
