import { Router, Request, Response } from 'express';
import { runFinderAgent } from '../../agents/finder';
import { runEnrichmentAgent } from '../../agents/enrichment';
import { runBuyerIntelligenceAgent } from '../../agents/buyerIntelligence';
import { runContactStrategyAgent } from '../../agents/contactStrategy';
import { runScoringAgent } from '../../agents/scoring';
import { runArbiterAgent } from '../../agents/arbiter';
import { runDraftingAgent } from '../../agents/drafting';
import { harvestSignals } from '../../lib/signals/signalHarvester';
import { runOfferStrategyAgent } from '../../agents/offerStrategy';
import { buildCohortBenchmark } from '../../lib/signals/cohortBenchmark';
import { DEFAULT_MODE } from '../../lib/leadEngine/leadGenModes';
import { requireAdminAuth } from '../middleware/auth';
import { LeadRecord, EnrichmentOutput, BuyerIntelligenceOutput, ScoringOutput, SignalHarvestOutput, LeadGenMode } from '../../src/types';

export const agentsRouter = Router();

agentsRouter.post('/agents/finder/test', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { category = 'Dentist', city = 'Austin', country = 'United States', limit = 3 } = req.body;
    if (typeof category !== 'string' || category.length < 2 || category.length > 120 || typeof city !== 'string' || city.length < 2 || city.length > 120 || !Number.isInteger(Number(limit)) || Number(limit) < 1 || Number(limit) > 10) {
      return res.status(400).json({ error: 'Invalid finder test input', code: 'VALIDATION_ERROR' });
    }
    const leads = await runFinderAgent({ category, city, country, limit });
    res.json({ agent: 'finder', count: leads.length, leads, nearMisses: leads.nearMisses || [], failures: leads.failures || [] });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

agentsRouter.post('/agents/enrichment/test', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { lead } = req.body;
    if (!lead) return res.status(400).json({ error: 'Lead payload required' });
    const enrichment = await runEnrichmentAgent(lead);
    res.json({ agent: 'enrichment', enrichment });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

agentsRouter.post('/agents/buyer-intelligence/test', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { lead, enrichment } = req.body;
    if (!lead || !enrichment)
      return res.status(400).json({ error: 'lead and enrichment required' });
    const buyerIntelligence = await runBuyerIntelligenceAgent(lead, enrichment);
    res.json({ agent: 'buyer_intelligence', buyerIntelligence });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

agentsRouter.post('/agents/contact-strategy/test', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { lead, enrichment, buyerIntelligence, scoring, truthClaims = [] } = req.body;
    if (!lead || !enrichment || !buyerIntelligence) return res.status(400).json({ error: 'lead, enrichment, and buyerIntelligence required' });
    const contactStrategy = await runContactStrategyAgent(lead, enrichment, buyerIntelligence, scoring, truthClaims);
    res.json({ agent: 'contact_strategy', contactStrategy });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

agentsRouter.post('/agents/scoring/test', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { lead, enrichment } = req.body;
    if (!lead || !enrichment)
      return res.status(400).json({ error: 'lead and enrichment required' });
    const scoring = await runScoringAgent(lead, enrichment);
    res.json({ agent: 'scoring', scoring });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

agentsRouter.post('/agents/arbiter/test', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { lead, enrichment, scoring } = req.body;
    if (!lead || !enrichment || !scoring)
      return res.status(400).json({ error: 'lead, enrichment, and scoring required' });
    const arbiter = await runArbiterAgent(lead, enrichment, scoring);
    res.json({ agent: 'arbiter', arbiter });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

agentsRouter.post('/agents/drafting/test', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const {
      lead,
      enrichment,
      finalScore = 85,
      scoreReasoning = 'High potential lead needing modern website',
    } = req.body;
    if (!lead || !enrichment)
      return res.status(400).json({ error: 'lead and enrichment required' });
    const draft = await runDraftingAgent(lead, enrichment, finalScore, scoreReasoning);
    res.json({ agent: 'drafting', draft });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

agentsRouter.post('/agents/signals/test', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { raw, enrichment, mode = DEFAULT_MODE, cohort } = req.body || {};
    if (!raw || !enrichment) return res.status(400).json({ error: 'raw and enrichment required' });
    const harvest = await harvestSignals({ runId: 'test_run', leadId: 'test_lead', mode: mode as LeadGenMode, raw, enrichment, cohort: cohort || buildCohortBenchmark([raw], raw.category || '', raw.city || '') });
    res.json({ agent: 'signal_harvest', harvest });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

agentsRouter.post('/agents/offer-strategy/test', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { lead, enrichment, buyerIntelligence, scoring, harvest, cohort, mode = DEFAULT_MODE } = req.body || {};
    if (!lead || !enrichment || !buyerIntelligence || !scoring || !harvest) return res.status(400).json({ error: 'lead, enrichment, buyerIntelligence, scoring, and harvest required' });
    const assessment = await runOfferStrategyAgent(lead as LeadRecord, enrichment as EnrichmentOutput, buyerIntelligence as BuyerIntelligenceOutput, scoring as ScoringOutput, harvest as SignalHarvestOutput, cohort || buildCohortBenchmark([], lead.raw?.category || '', lead.raw?.city || ''), mode as LeadGenMode);
    res.json({ agent: 'offer_strategy', assessment });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});
