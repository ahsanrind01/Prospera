# Golden lead labeling guide

`eval/golden-leads.json` is retained as a legacy fixture. New records must carry a `labels` object conforming to `goldenTypes.ts`.

Annotate from captured evidence, not from the model's summary or outreach draft. Record observed facts separately from inferences. Do not label revenue, lost customers, budget, urgency, or decision-maker identity unless the evidence directly supports it.

Use score ranges rather than a single exact score. A range may straddle 60 when qualification is genuinely uncertain. Require two independent reviewers for each record; adjudicate disagreements and record the source snapshot used for the decision.

The dataset should be stratified across website quality, eligibility, buying intent, commercial value, decision-maker access, reachability, geography, category, and hard negatives. Include borderline cases, not only obvious high and low leads.

Run validation with:

```bash
npx tsx eval/validateGoldenDataset.ts
GOLDEN_STRICT=true npx tsx eval/validateGoldenDataset.ts
```

