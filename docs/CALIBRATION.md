# How the app learns which signals work

Every signal has points, for example 45 for "customers say nobody answers". These points are estimates. The app compares them with real answers and suggests changes. You decide.

```
contacted leads ──► good answers per signal ──► suggestion ──► you pick ──► new points
(sent 21 to 81        (95% range, Wilson)       ±10 or ±15                  for the next
 days ago)                                                                  decisions
```

- Code: `server/services/calibration/`, `lib/telemetry/results.ts`
- In the app: **Operations > Improve scoring** (the suggestions) and **What works** (the numbers)

## What is counted

- **Only businesses that you contacted.** A business that never got a message cannot answer.
- **Only after 21 days.** The last message goes out on day 15. Before that, silence means nothing.
- **Good answers, not sales.** Every answer that is not a no counts: a question, interest, a meeting, an offer, a client. Two sales a month are too few to learn from.
- Only the reasons to write (problem and demand). A visit to your page is a result of the email, not a reason for it.

## When there is a suggestion

All of these must be true:

1. At least **30** contacted businesses had the signal (`CALIBRATION_MIN_SAMPLE`).
2. The whole 95% range is above the average, or the whole range is below it. The range is the Wilson score interval with z = 1.96, because a plain percentage lies when the numbers are small: 2 of 10 is "20%", but the true value can be anything from 6% to 51%.
3. The rate differs from the average by more than 20%.
4. For more points: at least **5** good answers.
5. The signal was not changed in the last **60** days. Otherwise the same answers would raise it again every day.

The change is 10 points, or 15 when the difference is above 40%. A signal always stays between 5 and 60 points.

## Rules that stay

**Do not weaken any of these:**

1. The end of the 95% range decides, not the plain rate.
2. At least 30 businesses per signal.
3. At most 15 points per change.
4. **Nothing changes without you.** You pick each change and your name is stored with it.
5. Every change can be undone.

## How far to trust it

We tested the rules with invented data in which no signal means anything:

| | Suggestions made by pure chance |
|---|---|
| Before December 2026 | about 7 in every report |
| Now | about 1 in every 5 to 8 reports |

With data in which one signal really brings three times more answers, the app sees it in 36% to 58% of the reports.

So: with less than about 300 contacted businesses, expect no suggestion, and that is right. When one comes, ask yourself if it makes sense before you use it.
