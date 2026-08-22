import fs from 'fs';
import path from 'path';
import { GoldenDatasetTier, GoldenLabels, GoldenAblationTarget } from './goldenTypes';

import { RawLeadData, EnrichmentOutput } from '../src/types';

const INFERENCE_LEAKAGE =
  /\b(?:prime lead|high[- ]value|lead with|revenue base|revenue capability|losing (?:leads|jobs|customers)|huge upside|desperately needs|proves sustained|ability to pay|enterprise-tier)\b|\$\s?\d[\d,.]*(?:k|m)?/i;

const PLACEHOLDER_REVIEWER_REGEX = /^(?:generated|generator|system|synthetic|placeholder|mock|template|unknown|_)/i;

export interface GoldenEntryLike {
  id?: string;
  raw?: RawLeadData | Record<string, unknown>;
  enrichment?: EnrichmentOutput | Record<string, unknown>;
  humanScore?: number;
  humanNotes?: string;
  labels?: GoldenLabels;
}

export interface GoldenValidationSummary {
  structuralPass: boolean;
  totalRecords: number;
  reviewedCount: number;
  adjudicatedCount: number;
  syntheticCount: number;
  provisionalCount: number;
  legacyCount: number;
  metricsEligible: boolean;
  warnings: string[];
  errors: string[];
}

export interface GoldenValidationReport {
  total: number;
  structured: number;
  legacy: number;
  tiers: {
    adjudicated: number;
    reviewed: number;
    provisional: number;
    synthetic: number;
  };
  errors: string[];
  warnings: string[];
  summary?: GoldenValidationSummary;
  coverage: Record<string, Record<string, number>>;
  distributions: {
    classes: Record<string, number>;
    categories: Record<string, number>;
    geographies: Record<string, number>;
    sources: Record<string, number>;
    scoreBrackets: Record<string, number>;
    eligibility: Record<string, number>;
    missingFields: {
      missingWebsite: number;
      missingPhone: number;
      missingSocials: number;
      missingSsl: number;
      missingBookingOrPayment: number;
    };
    ablationTargets: Record<string, number>;
  };
}

function countField(report: GoldenValidationReport, field: string, value: string): void {
  report.coverage[field] ||= {};
  report.coverage[field][value] = (report.coverage[field][value] || 0) + 1;
}

export function resolveDatasetTier(entry: GoldenEntryLike): GoldenDatasetTier {
  const labels = entry.labels;
  if (entry.raw?.isSynthetic === true || labels?.tier === 'synthetic') return 'synthetic';
  if (labels?.annotation?.provisional === true) return 'provisional';
  if (labels?.annotation?.adjudicated === true) return 'adjudicated';
  return labels?.tier || 'reviewed';
}

function validateLabels(entry: GoldenEntryLike, report: GoldenValidationReport, strict: boolean): void {
  const labels = entry.labels;
  const id = entry.id || '<missing id>';

  if (!labels) {
    report.legacy++;
    report.warnings.push(`${id}: missing structured labels; legacy humanScore cannot validate per-dimension behavior`);
    return;
  }

  report.structured++;

  if (labels.schemaVersion !== 2) {
    report.errors.push(`${id}: labels.schemaVersion must be 2`);
  }

  if (
    !Number.isInteger(labels.scoreRange?.min) ||
    !Number.isInteger(labels.scoreRange?.max) ||
    labels.scoreRange.min < 0 ||
    labels.scoreRange.max > 100 ||
    labels.scoreRange.min > labels.scoreRange.max
  ) {
    report.errors.push(`${id}: invalid scoreRange [${labels.scoreRange?.min}, ${labels.scoreRange?.max}]`);
  }

  // Tier tracking and validation
  const tier = resolveDatasetTier(entry);
  if (labels.tier && labels.tier !== tier) {
    report.warnings.push(`${id}: declared tier '${labels.tier}' conflicts with effective provenance tier '${tier}'`);
  }
  if (tier === 'adjudicated') {
    report.tiers.adjudicated++;
  } else if (tier === 'reviewed') {
    report.tiers.reviewed++;
  } else if (tier === 'provisional') {
    report.tiers.provisional++;
  } else if (tier === 'synthetic') {
    report.tiers.synthetic++;
  }

  // Strict Provenance Validation
  const reviewerIds = labels.annotation?.reviewerIds || [];
  const isAdjudicated = Boolean(labels.annotation?.adjudicated);
  const isProvisional = Boolean(labels.annotation?.provisional);
  const isRawSynthetic = Boolean(entry.raw?.isSynthetic);

  if (isAdjudicated) {
    // Adjudicated requires at least 2 reviewers and none may be synthetic/placeholder names
    if (reviewerIds.length < 2) {
      report.errors.push(`${id}: claims adjudication (adjudicated=true) but has fewer than 2 reviewers (${reviewerIds.length})`);
    }
    const hasPlaceholder = reviewerIds.some((r) => PLACEHOLDER_REVIEWER_REGEX.test(r));
    if (hasPlaceholder) {
      report.errors.push(`${id}: claims adjudication (adjudicated=true) with placeholder/generated reviewer IDs: [${reviewerIds.join(', ')}]`);
    }
    if (isProvisional) {
      report.errors.push(`${id}: contradictory annotation; cannot be both adjudicated=true and provisional=true`);
    }
    if (tier !== 'adjudicated') {
      report.errors.push(`${id}: claims adjudicated=true but tier is set to '${tier}'`);
    }
  }

  if (tier === 'synthetic' && !isRawSynthetic) {
    report.warnings.push(`${id}: tier is 'synthetic' but raw.isSynthetic is not true`);
  }

  if (isRawSynthetic && tier !== 'synthetic' && tier !== 'provisional') {
    report.errors.push(`${id}: raw.isSynthetic is true but tier is '${tier}' (cannot be 'adjudicated' or 'reviewed')`);
  }

  if (!labels.annotation?.sourceSnapshotId) {
    report.errors.push(`${id}: annotation.sourceSnapshotId is required for reproducibility`);
  }

  if (!labels.evidence?.length) {
    report.errors.push(`${id}: at least one evidence item is required`);
  }

  if (tier === 'synthetic' && !labels.scenarioGroupId) {
    report.warnings.push(`${id}: synthetic record has no scenarioGroupId; repeated fictional businesses may contaminate evaluation metrics`);
  }
  if (labels.scenarioGroupId && !labels.scenarioVariant) {
    report.errors.push(`${id}: scenarioGroupId requires scenarioVariant`);
  }

  for (const evidence of labels.evidence || []) {
    if (!evidence.observed || INFERENCE_LEAKAGE.test(evidence.observed)) {
      if (strict) {
        report.errors.push(`${id}: evidence contains an inference or sales claim; replace it with an observed fact: "${evidence.observed}"`);
      } else {
        report.warnings.push(`${id}: evidence contains an inference or sales claim: "${evidence.observed}"`);
      }
    }
  }

  // Deduplication cohort structure validation
  if (labels.ablationTarget === 'deduplication') {
    if (!labels.dedupeInfo) {
      report.errors.push(`${id}: ablationTarget is 'deduplication' but missing dedupeInfo structure (duplicateGroupId, expectedRelationship, matchEvidence, shouldMerge)`);
    } else {
      if (!labels.dedupeInfo.duplicateGroupId) report.errors.push(`${id}: dedupeInfo.duplicateGroupId is required`);
      if (typeof labels.dedupeInfo.shouldMerge !== 'boolean') report.errors.push(`${id}: dedupeInfo.shouldMerge boolean is required`);
      if (!labels.dedupeInfo.matchEvidence?.length) report.errors.push(`${id}: dedupeInfo.matchEvidence array is required`);
    }
  }

  countField(report, 'eligibility', labels.eligibility);
  countField(report, 'websiteQuality', labels.websiteQuality);
  countField(report, 'buyingIntent', labels.buyingIntent);
  countField(report, 'commercialValue', labels.commercialValue);
  countField(report, 'decisionMakerAccess', labels.decisionMakerAccess);
  countField(report, 'reachability', labels.reachability);
  countField(report, 'overallLeadQuality', labels.overallLeadQuality);

  // Distributions
  const quality = labels.overallLeadQuality || 'unknown';
  report.distributions.classes[quality] = (report.distributions.classes[quality] || 0) + 1;

  const elig = labels.eligibility || 'unknown';
  report.distributions.eligibility[elig] = (report.distributions.eligibility[elig] || 0) + 1;

  const meanScore = (labels.scoreRange.min + labels.scoreRange.max) / 2;
  const scoreBracket =
    meanScore <= 20 ? '0-20' : meanScore <= 40 ? '21-40' : meanScore <= 60 ? '41-60' : meanScore <= 80 ? '61-80' : '81-100';
  report.distributions.scoreBrackets[scoreBracket] = (report.distributions.scoreBrackets[scoreBracket] || 0) + 1;

  const ablation = labels.ablationTarget || 'full_system';
  report.distributions.ablationTargets[ablation] = (report.distributions.ablationTargets[ablation] || 0) + 1;
}

export function validateGoldenDataset(dataset: GoldenEntryLike[], strict = false): GoldenValidationReport {
  const report: GoldenValidationReport = {
    total: dataset.length,
    structured: 0,
    legacy: 0,
    tiers: {
      adjudicated: 0,
      reviewed: 0,
      provisional: 0,
      synthetic: 0,
    },
    errors: [],
    warnings: [],
    coverage: {},
    distributions: {
      classes: {},
      categories: {},
      geographies: {},
      sources: {},
      scoreBrackets: {},
      eligibility: {},
      missingFields: {
        missingWebsite: 0,
        missingPhone: 0,
        missingSocials: 0,
        missingSsl: 0,
        missingBookingOrPayment: 0,
      },
      ablationTargets: {},
    },
  };

  const ids = new Set<string>();
  for (const entry of dataset) {
    const id = entry.id || '<missing id>';
    if (ids.has(id)) report.errors.push(`${id}: duplicate id`);
    ids.add(id);

    if (!entry.raw || !entry.enrichment) {
      report.errors.push(`${id}: raw and enrichment fixtures are required`);
    }

    if (typeof entry.humanScore !== 'number' && !entry.labels) {
      report.errors.push(`${id}: legacy entries require humanScore`);
    }

    if (entry.humanNotes && INFERENCE_LEAKAGE.test(entry.humanNotes)) {
      report.warnings.push(`${id}: humanNotes contains narrative conclusions; do not use it as model input`);
    }

    // Track raw & enrichment metrics
    if (entry.raw) {
      const cat = String(entry.raw.category || 'Unknown');
      report.distributions.categories[cat] = (report.distributions.categories[cat] || 0) + 1;

      const city = String(entry.raw.city || entry.raw.address || 'Unknown');
      const region = city.includes(',') ? city.split(',').slice(-1)[0].trim() : city;
      report.distributions.geographies[region] = (report.distributions.geographies[region] || 0) + 1;

      const sources = Array.isArray(entry.raw.discoverySources) ? (entry.raw.discoverySources as string[]) : ['directory'];
      for (const s of sources) {
        report.distributions.sources[s] = (report.distributions.sources[s] || 0) + 1;
      }

      if (!entry.raw.website) report.distributions.missingFields.missingWebsite++;
      if (!entry.raw.phone) report.distributions.missingFields.missingPhone++;
    }

    if (entry.enrichment) {
      const detectedSocials = Array.isArray(entry.enrichment.detectedSocials) ? entry.enrichment.detectedSocials : [];
      if (detectedSocials.length === 0) report.distributions.missingFields.missingSocials++;
      if (entry.enrichment.sslStatus === 'none' || entry.enrichment.sslStatus === 'unknown')
        report.distributions.missingFields.missingSsl++;
      if (!entry.enrichment.hasBookingOrPayment) report.distributions.missingFields.missingBookingOrPayment++;
    }

    validateLabels(entry, report, strict);
  }

  // Enforce minimum targets and report warnings
  if (report.tiers.adjudicated + report.tiers.reviewed < 300) {
    report.warnings.push(
      `Dataset has ${report.tiers.adjudicated + report.tiers.reviewed} human-reviewed/adjudicated entries (target: >=300 for statistically valid production metrics). Total with provisional/synthetic is ${report.total}. Headline metrics MUST use reviewed/adjudicated data only.`
    );
  }

  // Check ablation cohort targets (minimum 50 per component)
  const ablationTargets: GoldenAblationTarget[] = [
    'arbiter',
    'buyer_intelligence',
    'social_enrichment',
    'web_search',
    'eligibility',
    'deduplication',
  ];
  for (const target of ablationTargets) {
    const count = report.distributions.ablationTargets[target] || 0;
    if (count < 50) {
      report.warnings.push(`Ablation cohort '${target}' has ${count} cases (target: >=50 before making component performance claims)`);
    }
  }

  if (strict && report.legacy > 0) {
    report.errors.push(`${report.legacy} entries still require structured annotation`);
  }

  report.summary = getGoldenValidationSummary(report);

  return report;
}

export function getGoldenValidationSummary(report: GoldenValidationReport): GoldenValidationSummary {
  const reviewedAndAdjudicated = report.tiers.adjudicated + report.tiers.reviewed;
  const metricsEligible = report.errors.length === 0 && reviewedAndAdjudicated >= 300;
  return {
    structuralPass: report.errors.length === 0,
    totalRecords: report.total,
    reviewedCount: report.tiers.reviewed,
    adjudicatedCount: report.tiers.adjudicated,
    syntheticCount: report.tiers.synthetic,
    provisionalCount: report.tiers.provisional,
    legacyCount: report.legacy,
    metricsEligible,
    warnings: report.warnings,
    errors: report.errors,
  };
}

export function loadAndValidateGoldenDataset(
  datasetPath = path.resolve(process.cwd(), 'eval/golden-leads.json'),
  strict = process.env.GOLDEN_STRICT === 'true'
): GoldenValidationReport {
  const dataset = loadGoldenDataset(datasetPath);
  return validateGoldenDataset(dataset, strict);
}

export function loadGoldenDataset(datasetPath = path.resolve(process.cwd(), 'eval/golden-leads.json')): GoldenEntryLike[] {
  const baseDir = path.dirname(datasetPath);
  const dataset = JSON.parse(fs.readFileSync(datasetPath, 'utf8')) as GoldenEntryLike[];

  const supplementalFiles = ['golden-ablation-cases.json', 'golden-provisional-cases.json'];
  const allEntries: GoldenEntryLike[] = [...dataset];

  for (const filename of supplementalFiles) {
    const filePath = path.resolve(baseDir, filename);
    if (fs.existsSync(filePath)) {
      try {
        const supplemental = JSON.parse(fs.readFileSync(filePath, 'utf8')) as GoldenEntryLike[];
        allEntries.push(...supplemental);
      } catch (err) {
        console.error(`[GoldenDataset] Error reading supplemental dataset ${filePath}:`, err);
      }
    }
  }

  return allEntries;
}

export function getEvaluatableSubset(
  dataset: GoldenEntryLike[],
  options: {
    includeProvisional?: boolean;
    includeSynthetic?: boolean;
    ablationTarget?: GoldenAblationTarget;
    tiers?: GoldenDatasetTier[];
  } = {}
): GoldenEntryLike[] {
  const { includeProvisional = false, includeSynthetic = false, ablationTarget, tiers } = options;

  return dataset.filter((entry) => {
    const tier = resolveDatasetTier(entry);
    if (tiers && !tiers.includes(tier)) return false;
    if (!includeSynthetic && (tier === 'synthetic' || entry.raw?.isSynthetic)) return false;
    if (!includeProvisional && tier === 'provisional') return false;
    if (ablationTarget && entry.labels?.ablationTarget !== ablationTarget) return false;
    return true;
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const isStrict = process.argv.includes('--strict') || process.env.GOLDEN_STRICT === 'true';
  const report = loadAndValidateGoldenDataset(path.resolve(process.cwd(), 'eval/golden-leads.json'), isStrict);

  if (!report.summary?.metricsEligible) {
    console.warn('\n⚠️  PRODUCTION CALIBRATION WARNING:');
    console.warn(`Dataset has ${report.tiers.adjudicated + report.tiers.reviewed} human-reviewed/adjudicated entries (minimum 300 required).`);
    console.warn('Metrics derived from provisional/synthetic data are NOT statistically eligible for production calibration claims.\n');
  }

  console.log(JSON.stringify(report, null, 2));
  if (report.errors.length) process.exit(1);
}
