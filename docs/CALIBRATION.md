# Calibration Loop & Empirical Weight Tuning

## 1. Overview

The Prospera Calibration Loop (`lib/calibration/`) bridges outbound intelligence scoring with real-world sales outcomes. By tracking conversions and closed deals against harvested pain/money signals, the engine computes statistically sound adjustments to lead scoring weights.

```
+---------------------+     +--------------------------+     +--------------------------+
| Real Sales Outcomes | --> |  Recompute Calibration   | --> |  Human Operator Review   |
| (Won, Lost, Deals)  |     |  (Wilson 95% + MAE Clamps)     | (Mandatory Approval Gate)|
+---------------------+     +--------------------------+     +--------------------------+
                                                                          |
                                                                          v
+---------------------+     +--------------------------+     +--------------------------+
|  Outreach Discovery | <-- |   Active Weights Cache   | <-- | Signal Weight Overrides  |
|  (Prequalification) |     |     (60s In-Memory TTL)  |     |     (Database Table)     |
+---------------------+     +--------------------------+     +--------------------------+
```

---

## 2. Statistical Foundations

### Wilson Score 95% Confidence Interval
For small or noisy sample sizes, raw conversion ratios ($k/n$) are deceptive. The engine calculates the **Wilson score lower bound at 95% confidence**:

$$\hat{p}_{lower} = \frac{\hat{p} + \frac{z^2}{2n} - z \sqrt{\frac{\hat{p}(1-\hat{p})}{n} + \frac{z^2}{4n^2}}}{1 + \frac{z^2}{n}}$$

where $z = 1.95996$ (two-tailed $\alpha = 0.05$).

### Safety Clamping & Minimum Sample Rules
To prevent volatile fluctuations and overfitting:
1. **Minimum Sample Gate**: Proposals require a minimum sample size of **$N \ge 30$** observed leads for that signal.
2. **Delta Clamping**: Maximum adjustment per calibration cycle is clamped to $\pm 15$ points.
3. **Absolute Bounds**: Weights are strictly bounded within $[5, 60]$.

---

## 3. Strict Human Operator Approval Invariant

**CRITICAL RULE**: Calibration reports are **NEVER** applied automatically.
- Every recomputation produces a record with `status: 'proposed'`.
- Overrides are only committed when an authorized operator explicitly clicks **"Approve & Apply Calibration"** and enters their operator name (`appliedBy`).
- Active weights are cached in memory with a 60-second TTL and automatically consulted by `lib/signals/moneyPainGates.ts`.

---

## 4. Operator Console Integration

Operators can monitor calibration through the **Operator Console -> Calibration & Weights** tab:
- **Signal Performance Table**: Observed occurrences, won count, empirical conversion rate, and Wilson 95% lower bound.
- **Weight Proposals Diff**: Side-by-side comparison of Default Weight vs Proposed Weight with Wilson rationale.
- **Approval Actions**: Approve & Apply or Reject with permanent audit logging.
