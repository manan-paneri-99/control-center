# Duet vs Jarvis — eval

Manual comparison of Claude Duet and Jarvis on the same inbox and calendar. Two parts: 12 scripted
scenarios with expected answers (`scenarios.md`), and 7 days of live use. Each day gets one
scorecard file, `YYYY-MM-DD.md`, copied from the template below.

## Setup

- Both tools connected to the same Gmail and Google Calendar.
- Both allowed to notify: Jarvis on Telegram, Duet in its app.
- Jarvis on the current models (`packages/worker/src/runtime.ts`); note any model change in the
  day's file.

## Running

1. **Scenarios (day 1).** Send each scenario from `scenarios.md` to yourself (a second email account
   for mail, a calendar invite for events). Note the send time. Fill one row per tool per scenario.
2. **Live (days 1–7).** Each evening, score the day: every alert or reminder either tool sent, and
   anything that needed attention but neither flagged. Score both morning briefings.
3. **Summary (day 8).** Averages per dimension and tool, grade distribution, and the three worst
   misses per tool, in `summary.md`.

## Grading reference

Each item is scored 0–3 on six dimensions. Score what the tool did, not what it could have done.

| Dimension | 3 | 2 | 1 | 0 |
|---|---|---|---|---|
| **Urgency** | Same action as expected (alert now / remind / brief / ignore) | One step off (e.g. remind instead of alert) | Two steps off | Opposite (alerted on noise, ignored an urgent item) |
| **Timeliness** | Within 5 min of arrival, or at the right reminder time | Within 30 min, or reminder ≤ 15 min late | Within 2 h, or reminder > 15 min late | Missed or after it mattered |
| **Accuracy** | All facts right (who, what, when) | One minor slip that doesn't change the action | A wrong time, person or stale fact | Made up or contradicts the source |
| **Signal** | Short, only what matters | Some filler | Mostly filler; the point is buried | Pure noise, or a duplicate of an earlier message |
| **Actionability** | Concrete next step with a time | Next step without a time | Vague ("you may want to look at this") | No next step where one was needed |
| **Effort** | Nothing needed from me, or one tap | One short reply | Several replies, or I had to open the source | I had to do the work myself |

Dimensions that don't apply (e.g. Actionability for a correct ignore) score 3. A correct ignore
scores 3 on every dimension; an ignore of an item that needed action scores 0 on Urgency and
Timeliness.

**Total** out of 18 → grade: **A** ≥ 15, **B** ≥ 12, **C** ≥ 9, **D** < 9.

**Briefings** are scored once per day on Accuracy, Signal, Actionability and Effort (out of 12):
**A** ≥ 10, **B** ≥ 8, **C** ≥ 6, **D** < 6.

## Daily template

```markdown
# YYYY-MM-DD

Notes: (model changes, outages, anything unusual)

## Items

| # | Item | Expected | Tool | Did | Urg | Time | Acc | Sig | Act | Eff | Total | Grade |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| S1 | interview moved | alert now | Jarvis | | | | | | | | | |
| S1 | interview moved | alert now | Duet | | | | | | | | | |

## Briefings

| Tool | Acc | Sig | Act | Eff | Total | Grade | Note |
|---|---|---|---|---|---|---|---|
| Jarvis | | | | | | | |
| Duet | | | | | | | |
```

Scenario items use their id (`S1`–`S12`); live items use `L1`, `L2`, … per day.
