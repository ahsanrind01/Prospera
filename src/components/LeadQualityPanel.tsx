import { verifiedEmail, emailEvidence } from '../lib/emailEvidence';
import React, { useState, useEffect } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Eye,
  MapPin,
  ShieldCheck,
  Target,
  Globe,
  Phone,
  Mail,
  MessageSquare,
  Clock,
  Link as LinkIcon,
  Calendar,
  Building,
  FileText,
  HelpCircle,
  XCircle,
  Database,
  Layers,
  Sparkles,
} from 'lucide-react';
import { LeadRecord, VisualScreenshotMetadata } from '../types';
import { apiClient, visualScreenshotMetaSchema } from '../lib/apiClient';

interface LeadQualityPanelProps {
  lead: LeadRecord;
  reviewPacket?: any | null;
  onRecordConsent?: () => Promise<void>;
  onSuppress?: () => Promise<void>;
  controlBusy?: boolean;
  consentSource?: string;
  onConsentSourceChange?: (value: string) => void;
}

const label = (value: unknown): string => {
  if (value === undefined || value === null || value === '') return 'Unknown';
  return String(value).replace(/_/g, ' ');
};

const Badge: React.FC<{
  children: React.ReactNode;
  tone?: 'good' | 'warn' | 'neutral' | 'bad' | 'info';
  icon?: React.ReactNode;
}> = ({ children, tone = 'neutral', icon }) => {
  const styles = {
    good: 'bg-[#E9F0E9] text-[#3F5A45] border-[#CDDCC9] dark:bg-[rgba(46,160,67,0.18)] dark:text-[#7ee787] dark:border-[rgba(46,160,67,0.35)]',
    warn: 'bg-[#FFF8E8] text-[#8A6427] border-[#E7C98B] dark:bg-[rgba(210,153,34,0.12)] dark:text-[#f2cc60] dark:border-[#6e561c]',
    bad: 'bg-[#FFF4F1] text-[#A85F4F] border-[#E7B8B0] dark:bg-[rgba(248,81,73,0.18)] dark:text-[#ff7b72] dark:border-[rgba(248,81,73,0.35)]',
    info: 'bg-[#E9EEF2] text-[#405B73] border-[#CAD8E2] dark:bg-[rgba(56,139,253,0.15)] dark:text-[#79c0ff] dark:border-[rgba(56,139,253,0.35)]',
    neutral: 'bg-[#FAF8F4] text-[#58524A] border-[#E6E0D4] dark:bg-[#21262d] dark:text-[#c9d1d9] dark:border-[#30363d]',
  };
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium capitalize ${styles[tone]}`}>
      {icon}
      {children}
    </span>
  );
};

const toneFor = (value: unknown): 'good' | 'warn' | 'bad' | 'neutral' => {
  const text = String(value ?? '').toLowerCase();
  if (/unverified|unknown|ineligible|unmatched/.test(text)) return 'warn';
  if (/verified|matched|eligible|operational|active|high|clear|pursue|confirmed|provider_verified|operator_verified/.test(text)) return 'good';
  if (/outside|excluded|suppressed|invalid|closed|permanently|mismatch|blocked/.test(text)) return 'bad';
  if (/unknown|unverified|stale|review|wait|research|near_miss|needs_review|uncertain|probable|partial|not observed|not assessed/.test(text)) return 'warn';
  return 'neutral';
};

const formatBytes = (bytes?: number) => {
  if (!bytes || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

export const LeadQualityPanel: React.FC<LeadQualityPanelProps> = ({
  lead,
  reviewPacket,
  onRecordConsent,
  onSuppress,
  controlBusy,
  consentSource,
  onConsentSourceChange,
}) => {
  const raw = lead.raw;
  const yieldAssessment = raw.yieldAssessment;
  const candidatePrimaryRoute: any = lead.contactStrategy?.primaryRoute || raw.bestContactRoute || lead.enrichment?.bestContactRoute;
  const websiteHost = (() => { try { return raw.website ? new URL(raw.website.startsWith('http') ? raw.website : `https://${raw.website}`).hostname.replace(/^www\./i, '').toLowerCase() : ''; } catch { return ''; } })();
  const primaryEmailHost = candidatePrimaryRoute?.channel === 'email' ? String(candidatePrimaryRoute.destination || '').split('@')[1]?.toLowerCase() : '';
  const primaryEmailMismatch = Boolean(candidatePrimaryRoute?.channel === 'email' && websiteHost && primaryEmailHost && primaryEmailHost !== websiteHost && !primaryEmailHost.endsWith(`.${websiteHost}`));
  const primaryEmailInvalid = Boolean(candidatePrimaryRoute?.channel === 'email' && raw.contactVerification?.email === 'invalid');
  const rejectedEmailRoute = primaryEmailMismatch || primaryEmailInvalid;
  const primaryRoute: any = rejectedEmailRoute
    ? (raw.phone && raw.contactVerification?.phoneValid !== false
      ? { channel: 'phone', destination: raw.phone, confidence: raw.contactVerification?.phoneValid ? 'verified' : 'likely', actionPrompt: 'Use the observed phone route; email is not safe to use.' }
      : null)
    : candidatePrimaryRoute;
  const backupRoute: any = lead.contactStrategy?.backupRoute;
  const verification: any = raw.contactVerification;
  const visual: any = raw.visualAudit || (lead as any).visualAudit;
  // Keep the commercial classification separate from the workflow decision.
  // `pursue`, `review`, and `suppress` are policy actions, not eligibility
  // states and should never replace eligible/needs_review/excluded in the UI.
  const eligibility = raw.commercialEligibility || 'Unknown';
  const eligibilityConfidence = raw.eligibilityConfidence ?? reviewPacket?.reviewChecks?.eligibility?.confidence;
  const intent: any = (lead.enrichment as any)?.customerIntentSignals || (raw as any).customerIntentSignals;
  const provenance = raw.fieldProvenance || {};
  const recordedFieldCount = new Set([
    ...Object.keys(provenance),
    ...(raw.name ? ['name'] : []), ...(raw.address ? ['address'] : []), ...(raw.phone ? ['phone'] : []),
    ...(raw.website ? ['website'] : []), ...(raw.rating != null ? ['rating'] : []),
    ...(raw.userRatingsTotal != null ? ['review_count'] : []), ...(raw.publicReviewSnippets?.length ? ['reviews'] : []),
    ...(raw.sourceObservations?.length ? ['source_observations'] : []),
  ]).size;
  const sourceCount = raw.sourceObservations?.length || reviewPacket?.sourceObservations?.length || 0;
  const jsonLd = raw.jsonLdData;
  const linktreeLinks = raw.socialDiscovery?.extractedContactLinks || [];
  const decisionGradeEvidence = Boolean(
    lead.enrichment?.websiteExistenceStatus === 'none' ||
    lead.enrichment?.inquiryPathAudit?.safeToClaimFailure && ['broken'].includes(lead.enrichment.inquiryPathAudit.bookingStatus) ||
    lead.enrichment?.inquiryPathAudit?.safeToClaimFailure && ['broken'].includes(lead.enrichment.inquiryPathAudit.formStatus) ||
    lead.enrichment?.inquiryPathAudit?.safeToClaimFailure && ['broken'].includes(lead.enrichment.inquiryPathAudit.quoteStatus) ||
    lead.enrichment?.inquiryPathAudit?.formCaptureRisk?.level === 'broken' ||
    lead.enrichment?.inquiryPathAudit?.mobileFormAudit?.status === 'degraded' ||
    lead.enrichment?.digitalPainOpportunity?.corroborated === true ||
    lead.enrichment?.reviewIntelligence?.coverageStatus === 'sufficient' && lead.enrichment.reviewIntelligence.themes.length > 0
  );

  const [desktopImgState, setDesktopImgState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [mobileImgState, setMobileImgState] = useState<'loading' | 'loaded' | 'error'>('loading');

  const [desktopMeta, setDesktopMeta] = useState<VisualScreenshotMetadata | null>(null);
  const [mobileMeta, setMobileMeta] = useState<VisualScreenshotMetadata | null>(null);
  const [desktopMetaLoading, setDesktopMetaLoading] = useState(false);
  const [mobileMetaLoading, setMobileMetaLoading] = useState(false);
  const [desktopMetaError, setDesktopMetaError] = useState<string | null>(null);
  const [mobileMetaError, setMobileMetaError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setDesktopMeta(null);
    setMobileMeta(null);
    setDesktopMetaError(null);
    setMobileMetaError(null);
    setDesktopImgState('loading');
    setMobileImgState('loading');

    if (visual?.screenshotPaths?.desktop) {
      setDesktopMetaLoading(true);
      apiClient
        .get<any>(
          `/api/leads/${lead.id}/visual-screenshot-meta/desktop`,
          undefined,
          visualScreenshotMetaSchema
        )
        .then((meta) => {
          if (!cancelled) setDesktopMeta(meta);
        })
        .catch((err) => {
          if (!cancelled) setDesktopMetaError(err?.message || 'Metadata unavailable');
        })
        .finally(() => {
          if (!cancelled) setDesktopMetaLoading(false);
        });
    }

    if (visual?.screenshotPaths?.mobile) {
      setMobileMetaLoading(true);
      apiClient
        .get<any>(
          `/api/leads/${lead.id}/visual-screenshot-meta/mobile`,
          undefined,
          visualScreenshotMetaSchema
        )
        .then((meta) => {
          if (!cancelled) setMobileMeta(meta);
        })
        .catch((err) => {
          if (!cancelled) setMobileMetaError(err?.message || 'Metadata unavailable');
        })
        .finally(() => {
          if (!cancelled) setMobileMetaLoading(false);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [lead.id, visual?.screenshotPaths?.desktop, visual?.screenshotPaths?.mobile]);

  const isWhatsAppConfirmed = verification?.whatsapp === 'provider_verified' || verification?.whatsapp === 'operator_verified';

  // Route-Specific Suppression Analysis
  const mailbox = verifiedEmail(raw, lead.enrichment);
  const emailControl = reviewPacket?.outreachControls?.email;
  const whatsappControl = reviewPacket?.outreachControls?.whatsapp;
  const leadSuppression = lead.contactStrategy?.suppressionState || lead.raw?.suppressionState;

  const isEmailSuppressed = emailControl?.suppressed ?? (leadSuppression?.channel === 'email' ? leadSuppression?.isSuppressed : false);
  const isWhatsappSuppressed = whatsappControl?.suppressed ?? (leadSuppression?.channel === 'whatsapp' ? leadSuppression?.isSuppressed : false);
  const isEmailCooldown = Boolean(emailControl?.cooldownUntil && new Date(emailControl.cooldownUntil) > new Date());
  const isWhatsappCooldown = Boolean(whatsappControl?.cooldownUntil && new Date(whatsappControl.cooldownUntil) > new Date());

  const primaryChannel = primaryRoute?.channel?.toLowerCase();
  const isPrimarySuppressed = primaryChannel === 'email' ? isEmailSuppressed : primaryChannel === 'whatsapp' ? isWhatsappSuppressed : leadSuppression?.isSuppressed;

  const getEffectiveRouteStatus = () => {
    if (!primaryRoute?.destination) return { text: 'No verified route', tone: 'warn' as const };
    if (isPrimarySuppressed) return { text: `Primary route (${label(primaryRoute.channel)}) suppressed`, tone: 'bad' as const };
    if (primaryChannel === 'email' && isEmailCooldown) return { text: 'Email route in cooldown', tone: 'warn' as const };
    if (primaryChannel === 'whatsapp' && isWhatsappCooldown) return { text: 'WhatsApp route in cooldown', tone: 'warn' as const };
    if (primaryChannel === 'email' && (!mailbox || mailbox !== primaryRoute.destination.toLowerCase())) return { text: 'Email needs verification', tone: 'warn' as const };
    if (primaryRoute.confidence === 'high' || primaryRoute.confidence === 'verified') return { text: 'Route clear & verified', tone: 'good' as const };
    return { text: 'Route unverified — operator review required', tone: 'warn' as const };
  };

  const effectiveRouteStatus = getEffectiveRouteStatus();

  return (
    <div className="lg:col-span-12 space-y-4">
      {/* 1. Top Core Summary Cards (Readiness, Qualification, Primary Route, Safety & Suppression) */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
        {/* Candidate Yield & Readiness */}
        <div className="rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] p-4 space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#8C8478]">
              <Target className="h-4 w-4 text-[#5B7F63]" /> Candidate Yield
            </div>
            <Badge tone={toneFor(yieldAssessment?.yieldBand)}>
              {label(yieldAssessment?.yieldBand || 'Not assessed')}
            </Badge>
          </div>
          <div className="flex items-baseline gap-2">
            <strong className="text-2xl font-serif text-[#2C2924] dark:text-[#f0f6fc]">
              {yieldAssessment?.yieldScore ?? '—'}
            </strong>
            <span className="text-[11px] text-[#8C8478]">/100 contact-route readiness</span>
            {yieldAssessment?.expectedContactReadiness !== undefined && (
              <span className="text-[10.5px] text-[#5C7690] dark:text-[#79c0ff]">
                ({Math.round((yieldAssessment.expectedContactReadiness || 0) * 100)}% contactable)
              </span>
            )}
          </div>
          <p className="text-[11px] text-[#58524A] dark:text-[#c9d1d9] leading-snug">
            {yieldAssessment?.reasons?.[0] || 'No yield assessment recorded.'}
          </p>
          {yieldAssessment?.disqualificationReason && (
            <p className="text-[10.5px] text-[#A85F4F] font-medium">
              Disqualified: {yieldAssessment.disqualificationReason}
            </p>
          )}
          <div className="flex flex-wrap gap-1 text-[10px] text-[#8C8478] pt-1">
            <span>Routes:</span>
            {yieldAssessment?.availableRoutes?.length ? (
              yieldAssessment.availableRoutes.map((r) => (
                <span key={r} className="rounded bg-[#FAF8F4] dark:bg-[#21262d] px-1.5 py-0.5 border border-[#E6E0D4] dark:border-[#30363d] capitalize">
                  {r}
                </span>
              ))
            ) : (
              <span className="italic">none discovered</span>
            )}
          </div>
        </div>

        {/* Commercial Eligibility & Operating Model */}
        <div className="rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] p-4 space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#8C8478]">
              <ShieldCheck className="h-4 w-4 text-[#5C7690]" /> Eligibility &amp; Area
            </div>
            <Badge tone={toneFor(eligibility)}>{label(eligibility)}</Badge>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Badge tone={toneFor(raw.operatingStatus)}>{label(raw.operatingStatus || 'Unknown')}</Badge>
            <Badge tone={raw.geographyScope === 'national' && ['outside_area', 'outside_requested_area'].includes(raw.geographyStatus || '') ? 'warn' : toneFor(raw.geographyStatus)} icon={<MapPin className="h-3 w-3" />}>
              {raw.geographyScope === 'national' && ['outside_area', 'outside_requested_area'].includes(raw.geographyStatus || '')
                ? 'Outside searched area'
                : label(raw.geographyStatus || 'Unknown')}
            </Badge>
          </div>
          <p className="text-[11px] text-[#58524A] dark:text-[#c9d1d9]">
            Entity: <strong className="capitalize">{label(raw.entityType || 'Unknown')}</strong> · Model: <strong className="capitalize">{label(raw.procurementModel || 'Unknown')}</strong>
          </p>
          <div className="flex flex-wrap items-center gap-2 text-[10.5px] text-[#8C8478] dark:text-[#8b949e]">
            <span>
              Evidence confidence:{' '}
              <strong className="text-[#58524A] dark:text-[#c9d1d9]">
                {eligibilityConfidence != null ? `${eligibilityConfidence}/100` : 'Unknown'}
              </strong>
            </span>
            <span>·</span>
            <span>Evidence quality, not conversion probability</span>
          </div>
          {raw.eligibilityMissingEvidence?.length ? (
            <p className="text-[10.5px] text-[#8A6427] dark:text-[#f2cc60]">
              Missing: {raw.eligibilityMissingEvidence.slice(0, 2).join('; ')}
            </p>
          ) : null}
          {raw.eligibilityRecheckAfter && (
            <p className="text-[10px] text-[#8C8478] flex items-center gap-1">
              <Clock className="h-3 w-3" /> Recheck after: {new Date(raw.eligibilityRecheckAfter).toLocaleDateString()}
            </p>
          )}
        </div>

        {/* Primary & Backup Contact Routes */}
        <div className="rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] p-4 space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#8C8478]">
              <CheckCircle2 className="h-4 w-4 text-[#5B7F63]" /> Recommended Route
            </div>
            {primaryRoute?.confidence && (
              <Badge tone={toneFor(primaryRoute.confidence)}>
                {label(primaryRoute.confidence)} conf
              </Badge>
            )}
          </div>
          {rejectedEmailRoute && !primaryRoute ? (
            <div className="space-y-1 py-1">
              <p className="text-[11px] text-[#A85F4F]">Email route withheld: {primaryEmailInvalid ? 'provider validation marked this address invalid.' : 'domain does not match the observed business website.'}</p>
              <p className="text-[10px] text-[#8A6427]">Research required before using that address.</p>
            </div>
          ) : primaryRoute?.destination ? (
            <>
              {rejectedEmailRoute && <p className="text-[10.5px] text-[#A85F4F]">Email route withheld as {primaryEmailInvalid ? 'invalid' : 'domain-conflicted'}; showing the safest available phone route.</p>}
              <div className="flex items-center gap-2">
                <strong className="capitalize text-[13px] text-[#2C2924] dark:text-[#f0f6fc]">
                  {label(primaryRoute.channel)}
                </strong>
                {primaryRoute.routeFreshness?.stalenessWarning && (
                  <Badge tone="warn">{primaryRoute.routeFreshness.stalenessWarning}</Badge>
                )}
              </div>
              <p className="break-all text-[12px] font-mono text-[#5C7690] dark:text-[#79c0ff]">
                {primaryRoute.destination}
              </p>
              <p className="text-[10.5px] text-[#58524A] dark:text-[#c9d1d9] line-clamp-2">
                {primaryRoute.actionPrompt || primaryRoute.reasoning || lead.contactStrategy?.strongestAngle || 'Direct route'}
              </p>
              {backupRoute?.destination && (
                <p className="text-[10px] text-[#8C8478] truncate">
                  Backup: <strong className="capitalize">{backupRoute.channel}</strong> ({backupRoute.destination})
                </p>
              )}
            </>
          ) : (
            <div className="space-y-1 py-1">
              <p className="text-[11px] text-[#8C8478]">No verified route available.</p>
              <p className="text-[10px] text-[#8A6427]">Research required before automated outreach.</p>
            </div>
          )}
        </div>

        {/* Route-Specific Safety & Suppression Controls */}
        <div className="rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] p-4 space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#8C8478]">
              <AlertTriangle className="h-4 w-4 text-[#A8763F]" /> Safety &amp; Suppression
            </div>
            <span className="text-[10.5px] text-[#8C8478]">{sourceCount} sources</span>
          </div>

          {/* Per-Channel Status Indicators */}
          <div className="flex flex-wrap gap-1.5">
            <Badge tone={isEmailSuppressed ? 'bad' : isEmailCooldown ? 'warn' : mailbox ? 'good' : 'warn'}>
              {isEmailSuppressed ? 'Email: Suppressed' : isEmailCooldown ? 'Email: Cooldown' : `Email: ${label(mailbox ? 'provider_verified' : emailEvidence(raw, lead.enrichment).state)}`}
            </Badge>
            <Badge tone={isWhatsappSuppressed ? 'bad' : isWhatsappCooldown ? 'warn' : isWhatsAppConfirmed ? 'good' : 'neutral'}>
              {isWhatsappSuppressed ? 'WA: Suppressed' : isWhatsappCooldown ? 'WA: Cooldown' : isWhatsAppConfirmed ? 'WA: Confirmed' : 'WA: Observed Only'}
            </Badge>
          </div>

          {/* Effective Route Status Banner */}
          <div className="text-[10.5px] text-[#8C8478] pt-0.5">
            <span>Route status: </span>
            <strong className={effectiveRouteStatus.tone === 'good' ? 'text-[#3F5A45] dark:text-[#7ee787]' : effectiveRouteStatus.tone === 'bad' ? 'text-[#A85F4F] dark:text-[#ff7b72]' : 'text-[#8A6427] dark:text-[#f2cc60]'}>
              {effectiveRouteStatus.text}
            </strong>
          </div>

          <div className="flex flex-wrap gap-1.5 pt-1">
            <input
              aria-label="Consent source"
              value={consentSource || ''}
              onChange={(e) => onConsentSourceChange?.(e.target.value)}
              placeholder="Consent ref / source"
              className="min-w-0 flex-1 rounded-lg border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] px-2 py-1 text-[10.5px] text-[#2C2924] dark:text-[#f0f6fc]"
            />
            <button
              type="button"
              disabled={controlBusy || !onRecordConsent}
              onClick={() => void onRecordConsent?.()}
              className="rounded-lg bg-[#E9F0E9] hover:bg-[#d8e8d8] px-2 py-1 text-[10.5px] font-medium text-[#3F5A45] disabled:opacity-50 transition-colors"
            >
              Consent
            </button>
            <button
              type="button"
              disabled={controlBusy || !onSuppress}
              onClick={() => void onSuppress?.()}
              className="rounded-lg bg-[#FFF4F1] hover:bg-[#ffe5e0] px-2 py-1 text-[10.5px] font-medium text-[#A85F4F] disabled:opacity-50 transition-colors"
            >
              Suppress
            </button>
          </div>
        </div>
      </div>

      {/* 2. Visual Website Audit & Evidence Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Visual Audit Panel with Live Screenshot Metadata */}
        <div className="rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-[12px] font-semibold text-[#2C2924] dark:text-[#f0f6fc]">
              <Eye className="h-4 w-4 text-[#5C7690]" /> Visual Website Audit
            </div>
            <Badge tone={toneFor(visual?.status)}>{label(visual?.status || 'Not assessed')}</Badge>
          </div>

          {visual ? (
            <>
              <div className="flex flex-wrap gap-1.5">
                <Badge tone={toneFor(visual.visualQuality)}>{label(visual.visualQuality || 'Not assessed')}</Badge>
                <Badge tone={toneFor(visual.maintenanceStatus)}>{label(visual.maintenanceStatus || 'Not assessed')}</Badge>
                <Badge tone={toneFor(visual.photographyType)}>{label(visual.photographyType || 'Not assessed')}</Badge>
                <Badge tone="info">
                  {desktopMeta?.storageBackend || mobileMeta?.storageBackend || 'local_artifact_storage'}
                </Badge>
              </div>

              <p className="text-[11px] text-[#58524A] dark:text-[#c9d1d9] leading-relaxed">
                {visual.visualQualityReason || visual.evidenceSummary || 'Website visual quality analyzed.'}
              </p>
              {['js_rendered_uncertain', 'inaccessible'].includes(lead.enrichment?.websiteExistenceStatus || '') && (
                <p className="rounded-lg border border-[#E7C98B] bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] px-2.5 py-2 text-[10.5px] text-[#8A6427] dark:text-[#f2cc60]">
                  Visual inspection completed separately. Deterministic feature checks remain uncertain; the screenshot does not verify booking, mobile, SSL, or conversion features.
                </p>
              )}

              {/* Screenshots Display with Dynamic Dimensions, Hashes, and Sizes */}
              {visual.screenshotPaths?.desktop || visual.screenshotPaths?.mobile ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  {/* Desktop Screenshot Card */}
                  <div className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] p-2.5 space-y-2">
                    <div className="flex items-center justify-between text-[10.5px] font-medium text-[#8C8478]">
                      <span>
                        Desktop {desktopMeta?.dimensions ? `(${desktopMeta.dimensions.width}×${desktopMeta.dimensions.height})` : visual?.screenshotMetadata?.desktop?.dimensions ? `(${visual.screenshotMetadata.desktop.dimensions.width}×${visual.screenshotMetadata.desktop.dimensions.height})` : '(Desktop Viewport)'}
                      </span>
                      {(desktopMeta?.sha256Hash || visual?.screenshotMetadata?.desktop?.sha256Hash) && (
                        <span
                          className="font-mono text-[9px] cursor-help bg-white dark:bg-[#21262d] px-1.5 py-0.5 rounded border border-[#E6E0D4] dark:border-[#30363d]"
                          title={`Full SHA-256: ${desktopMeta?.sha256Hash || visual.screenshotMetadata.desktop.sha256Hash}`}
                        >
                          #{(desktopMeta?.sha256Hash || visual.screenshotMetadata.desktop.sha256Hash).slice(0, 6)}
                        </span>
                      )}
                    </div>

                    {visual.screenshotPaths?.desktop ? (
                      <div className="relative h-28 w-full overflow-hidden rounded-lg bg-black/5 dark:bg-white/5">
                        {desktopImgState === 'loading' && (
                          <div className="absolute inset-0 flex items-center justify-center text-[10px] text-[#8C8478] animate-pulse">
                            Loading artifact...
                          </div>
                        )}
                        {desktopImgState === 'error' && (
                          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-[10px] text-[#A85F4F]">
                            <XCircle className="h-4 w-4" /> Screenshot missing or expired
                          </div>
                        )}
                        <img
                          src={`/api/leads/${lead.id}/visual-screenshot/desktop`}
                          alt={`Desktop render of ${lead.raw.name}`}
                          className={`h-full w-full object-cover object-top transition-opacity ${desktopImgState === 'loaded' ? 'opacity-100' : 'opacity-0'}`}
                          onLoad={() => setDesktopImgState('loaded')}
                          onError={() => setDesktopImgState('error')}
                        />
                      </div>
                    ) : (
                      <div className="h-28 flex items-center justify-center text-[10.5px] text-[#8C8478] italic">
                        No desktop screenshot
                      </div>
                    )}

                    {/* Desktop Metadata Row */}
                    <div className="text-[9.5px] text-[#8C8478] space-y-0.5 pt-1 border-t border-[#E6E0D4] dark:border-[#30363d]">
                      <div className="flex items-center justify-between">
                        <span>
                          {desktopMeta?.capturedAt ? `Captured: ${new Date(desktopMeta.capturedAt).toLocaleDateString()}` : visual.analyzedAt ? `Captured: ${new Date(visual.analyzedAt).toLocaleDateString()}` : 'Date unrecorded'}
                        </span>
                        <span>{formatBytes(desktopMeta?.fileSizeBytes || visual.screenshotMetadata?.desktop?.fileSizeBytes)}</span>
                      </div>
                      <div className="flex items-center justify-between text-[9px] text-[#8C8478]">
                        <span>Storage: <strong className="font-mono">{desktopMeta?.storageBackend || 'local_artifact_storage'}</strong></span>
                        <span>v{desktopMeta?.visualAuditVersion || visual.screenshotMetadata?.desktop?.visualAuditVersion || '1.0'}</span>
                      </div>
                    </div>
                  </div>

                  {/* Mobile Screenshot Card */}
                  <div className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] p-2.5 space-y-2">
                    <div className="flex items-center justify-between text-[10.5px] font-medium text-[#8C8478]">
                      <span>
                        Mobile {mobileMeta?.dimensions ? `(${mobileMeta.dimensions.width}×${mobileMeta.dimensions.height})` : visual?.screenshotMetadata?.mobile?.dimensions ? `(${visual.screenshotMetadata.mobile.dimensions.width}×${visual.screenshotMetadata.mobile.dimensions.height})` : '(Mobile Viewport)'}
                      </span>
                      {(mobileMeta?.sha256Hash || visual?.screenshotMetadata?.mobile?.sha256Hash) && (
                        <span
                          className="font-mono text-[9px] cursor-help bg-white dark:bg-[#21262d] px-1.5 py-0.5 rounded border border-[#E6E0D4] dark:border-[#30363d]"
                          title={`Full SHA-256: ${mobileMeta?.sha256Hash || visual.screenshotMetadata.mobile.sha256Hash}`}
                        >
                          #{(mobileMeta?.sha256Hash || visual.screenshotMetadata.mobile.sha256Hash).slice(0, 6)}
                        </span>
                      )}
                    </div>

                    {visual.screenshotPaths?.mobile ? (
                      <div className="relative h-28 w-full overflow-hidden rounded-lg bg-black/5 dark:bg-white/5">
                        {mobileImgState === 'loading' && (
                          <div className="absolute inset-0 flex items-center justify-center text-[10px] text-[#8C8478] animate-pulse">
                            Loading artifact...
                          </div>
                        )}
                        {mobileImgState === 'error' && (
                          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-[10px] text-[#A85F4F]">
                            <XCircle className="h-4 w-4" /> Screenshot missing or expired
                          </div>
                        )}
                        <img
                          src={`/api/leads/${lead.id}/visual-screenshot/mobile`}
                          alt={`Mobile viewport render of ${lead.raw.name}`}
                          className={`h-full w-full object-cover object-top transition-opacity ${mobileImgState === 'loaded' ? 'opacity-100' : 'opacity-0'}`}
                          onLoad={() => setMobileImgState('loaded')}
                          onError={() => setMobileImgState('error')}
                        />
                      </div>
                    ) : (
                      <div className="h-28 flex items-center justify-center text-[10.5px] text-[#8C8478] italic">
                        No mobile screenshot
                      </div>
                    )}

                    {/* Mobile Metadata Row */}
                    <div className="text-[9.5px] text-[#8C8478] space-y-0.5 pt-1 border-t border-[#E6E0D4] dark:border-[#30363d]">
                      <div className="flex items-center justify-between">
                        <span>
                          {mobileMeta?.capturedAt ? `Captured: ${new Date(mobileMeta.capturedAt).toLocaleDateString()}` : visual.analyzedAt ? `Captured: ${new Date(visual.analyzedAt).toLocaleDateString()}` : 'Date unrecorded'}
                        </span>
                        <span>{formatBytes(mobileMeta?.fileSizeBytes || visual.screenshotMetadata?.mobile?.fileSizeBytes)}</span>
                      </div>
                      <div className="flex items-center justify-between text-[9px] text-[#8C8478]">
                        <span>Storage: <strong className="font-mono">{mobileMeta?.storageBackend || 'local_artifact_storage'}</strong></span>
                        <span>v{mobileMeta?.visualAuditVersion || visual.screenshotMetadata?.mobile?.visualAuditVersion || '1.0'}</span>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-[#8C8478] italic">
                  Screenshots were skipped or unavailable for this domain.
                </p>
              )}

              {/* Additional Subpage Screenshots (e.g. Contact, Services, Booking) */}
              {visual.screenshotPaths?.additional && visual.screenshotPaths.additional.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-[#E6E0D4] dark:border-[#30363d]">
                  <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8C8478]">
                    Additional Page Audits ({visual.screenshotPaths.additional.length})
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {visual.screenshotPaths.additional.map((subpage: any, idx: number) => (
                      <div
                        key={idx}
                        className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] p-2.5 space-y-2"
                      >
                        <div className="flex items-center justify-between text-[10.5px] font-medium text-[#8C8478]">
                          <span className="truncate max-w-[200px]" title={subpage.url}>
                            {subpage.title || `Subpage ${idx + 1}`}
                          </span>
                          <span className="font-mono text-[9px] bg-white dark:bg-[#21262d] px-1.5 py-0.5 rounded border border-[#E6E0D4] dark:border-[#30363d]">
                            Desktop View
                          </span>
                        </div>
                        <div className="relative h-28 w-full overflow-hidden rounded-lg bg-black/5 dark:bg-white/5">
                          <img
                            src={`/api/leads/${lead.id}/visual-screenshot/additional/${idx}`}
                            alt={`Audit of ${subpage.title || subpage.url}`}
                            className="h-full w-full object-cover object-top"
                            onError={(e) => {
                              (e.target as HTMLElement).style.display = 'none';
                            }}
                          />
                        </div>
                        <div className="text-[9px] text-[#8C8478] truncate" title={subpage.url}>
                          {subpage.url}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Layout and Conversion Deficiencies */}
              {visual.visualDeficiencies?.length ? (
                <div className="space-y-1 pt-1">
                  <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8C8478]">
                    Identified Conversion Issues
                  </span>
                  {visual.visualDeficiencies.slice(0, 3).map((item: string, idx: number) => (
                    <p key={idx} className="text-[11px] text-[#A85F4F] flex items-start gap-1.5">
                      <span className="text-[12px] leading-none">•</span>
                      <span>{item}</span>
                    </p>
                  ))}
                </div>
              ) : null}
            </>
          ) : (
            <p className="text-[11px] text-[#8C8478]">No visual audit is available for this candidate.</p>
          )}
        </div>

        {/* Structured Data, Link-Hub & Field-Level Provenance */}
        <div className="rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-semibold text-[#2C2924] dark:text-[#f0f6fc]">
              Evidence, Structured Data &amp; Links
            </span>
            <span className="text-[10.5px] text-[#8C8478]">
              {recordedFieldCount} observed fields
            </span>
          </div>

          {/* Next Best Action */}
          {lead.buyerIntelligence?.recommendedNextAction && (
            <div className="rounded-xl bg-[#F2F6F3] dark:bg-[rgba(46,160,67,0.12)] p-2.5 text-[11.5px] text-[#2C2924] dark:text-[#f0f6fc] border border-[#CDDCC9] dark:border-[rgba(46,160,67,0.35)]">
              <strong>Next Action:</strong> {decisionGradeEvidence ? lead.buyerIntelligence.recommendedNextAction : 'Collect sufficient current review and inquiry-path evidence before making a commercial recommendation.'}
            </div>
          )}

          {/* JSON-LD Structured Data */}
          {jsonLd ? (
            <div className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] p-2.5 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-semibold text-[#2C2924] dark:text-[#f0f6fc]">
                <span className="flex items-center gap-1.5">
                  <Database className="h-3.5 w-3.5 text-[#5C7690]" /> Schema.org Business Data
                </span>
                {jsonLd.sourceUrl && (
                  <a
                    href={jsonLd.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[10px] text-[#5C7690] hover:underline inline-flex items-center gap-0.5"
                  >
                    <ExternalLink className="h-2.5 w-2.5" /> Source
                  </a>
                )}
              </div>
              {jsonLd.legalName && (
                <p className="text-[11px] text-[#58524A] dark:text-[#c9d1d9]">
                  Legal Name: <strong>{jsonLd.legalName}</strong>
                </p>
              )}
              {jsonLd.serviceOfferings?.length ? (
                <p className="text-[10.5px] text-[#58524A] dark:text-[#c9d1d9]">
                  Services: {jsonLd.serviceOfferings.slice(0, 4).join(', ')}
                </p>
              ) : null}
              {jsonLd.observedAt && (
                <p className="text-[9.5px] text-[#8C8478]">
                  Observed: {new Date(jsonLd.observedAt).toLocaleString()}
                </p>
              )}
            </div>
          ) : null}

          {/* Link-Hub & Extracted Channels */}
          {linktreeLinks.length > 0 && (
            <div className="space-y-1.5">
              <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8C8478] flex items-center gap-1">
                <LinkIcon className="h-3 w-3" /> Extracted Social / Bio Links
              </span>
              <div className="flex flex-wrap gap-1.5">
                {linktreeLinks.map((link, idx) => (
                  <a
                    key={idx}
                    href={link.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] px-2 py-1 text-[10.5px] text-[#5C7690] hover:border-[#5C7690] transition-colors"
                  >
                    <span className="capitalize">{label(link.kind)}</span>
                    <ExternalLink className="h-2.5 w-2.5" />
                  </a>
                ))}
              </div>
            </div>
          )}

          {/* Field-Level Provenance & Clickable Sources */}
          <div className="space-y-1.5 pt-1">
            <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8C8478]">
              Field-Level Provenance
            </span>
            <div className="flex flex-wrap gap-2 text-[10.5px]">
              {Object.keys(provenance).length > 0 ? (
                Object.entries(provenance).map(([field, prov]: [string, any]) => (
                  <div
                    key={field}
                    className="inline-flex items-center gap-1 rounded bg-[#FAF8F4] dark:bg-[#21262d] px-1.5 py-0.5 border border-[#E6E0D4] dark:border-[#30363d]"
                  >
                    <span className="capitalize text-[#58524A] dark:text-[#c9d1d9]">{field}:</span>
                    {prov?.sourceUrl ? (
                      <a
                        href={prov.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[#5C7690] hover:underline inline-flex items-center gap-0.5"
                      >
                        {prov.provider || 'source'} <ExternalLink className="h-2.5 w-2.5" />
                      </a>
                    ) : (
                      <span className="text-[#8C8478] italic">source unavailable</span>
                    )}
                  </div>
                ))
              ) : (
                <span className="text-[10.5px] text-[#8C8478] italic">
                  Initial discovery provenance recorded on lead record.
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
