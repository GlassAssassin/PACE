# Schedule-fit simulation

Run on 15 November 2026 with Node 24.22.2, Vitest 5.1.0, `ts-fsrs` 6.0.0 and `@open-spaced-repetition/binding` 0.6.1 (the official FSRS optimizer, its Windows x64 build). The run took 255 seconds and made about 830 fits with the real optimizer. It is opt-in, because of that time:

```
PACE_FIT_SIM=fit-sim.md PACE_FIT_SIM_LEARNERS=60 PACE_FIT_SIM_DAYS=60 pnpm vitest run apps/server/src/scheduleFit.sim
```

The table is written to the file named, and every fit is written beside it as JSON (`fit-sim.md.json`), so another rule can be judged without running the optimizer again.

## The question

`spec/09` §9.8 says: fit the review schedule to the learner once they have 64 usable reviews, and "accept new parameters only if log loss on held-out reviews improves" (the newest 20% are held out). `spec/07` §7.5 says thresholds are tuned by simulation, not guessed. This simulation asks how often that test, and stricter ones, would offer a change to a learner whose timing is already right, and how often to a learner whose memory really is different.

## The learners

A learner studies every day for 60 days: 3 new ideas a day, each first rated again / hard / good / easy with chances 12% / 15% / 63% / 10%, and every review done on the day it falls due or up to two days late. Reviews are booked exactly as the app books them (`firstSchedule`, `reviewSchedule`, with the first-month caps of 3 and 9 days). Whether a review is remembered is drawn from the learner's **true** memory, which is the scheduler's own model (FSRS-6) with two things changed: the four starting stabilities multiplied by a factor, and the growth after a successful review multiplied by another (`trueParams` in `packages/core/src/scheduling/fitTesting.ts`). A remembered review is rated hard / good / easy with chances 12% / 78% / 10%.

There are five kinds of learner. The standard one is the one that matters most (it sets the rate of false offers), so there are 60 of them and 30 of each other kind. The seed family is `fit-simulation-v2:<kind>:<learner>`, using `mulberry32-v1` from `random.ts` for every draw.

A fit is made when the learner reaches 64 usable reviews and after every 100 more, as the app does (the app also fits after a month with at least one new review; a daily learner never waits that long). Each fit uses only what the learner had done by then. The optimizer is given the earlier 80% of the usable reviews; under 400 reviews only its four starting values are kept (the first tier), and from 400 both tiers are judged and the better stands. The loss is worked out by code, replaying each held-out review through the same scheduler the app books reviews with (`reviewLosses`). **Every fit here is judged against the standard parameters**, as a learner who has applied nothing would be.

## Results

"Passed at any fit" is the share of learners who would have been offered a change at least once in the 60 days. For the standard learner that is the rate of false offers.

### Standard (the timing already fits)

60 learners, 60 days, 424 usable reviews on average, about 4 fits each.

| Rule | Passed at the first fit (64 reviews) | Passed by 264 reviews | Passed at any fit | Fits passed, of all fits |
|---|---:|---:|---:|---:|
| Any improvement (the test as the spec words it) | 23% | 72% | 85% | 33.0% |
| 2 standard errors | 8% | 20% | 27% | 6.2% |
| 2 standard errors, 3 forgotten | 0% | 7% | 13% | 2.9% |
| 2.5 standard errors, 3 forgotten | 0% | 3% | 5% | 1.1% |
| 3 standard errors, 3 forgotten (in use) | 0% | 0% | 2% | 0.4% |
| 3 standard errors, 5 forgotten | 0% | 0% | 2% | 0.4% |

Mean held-out gain over all fits: -0.0058. Fits where the full tier predicted better: 12 of 276.

### New ideas fade fast (starting stability x0.35)

30 learners, 60 days, 477 usable reviews on average, about 5 fits each.

| Rule | Passed at the first fit (64 reviews) | Passed by 264 reviews | Passed at any fit | Fits passed, of all fits |
|---|---:|---:|---:|---:|
| Any improvement (the test as the spec words it) | 33% | 90% | 97% | 45.5% |
| 2 standard errors | 3% | 7% | 7% | 1.3% |
| 2 standard errors, 3 forgotten | 3% | 7% | 7% | 1.3% |
| 2.5 standard errors, 3 forgotten | 0% | 0% | 0% | 0.0% |
| 3 standard errors, 3 forgotten (in use) | 0% | 0% | 0% | 0.0% |
| 3 standard errors, 5 forgotten | 0% | 0% | 0% | 0.0% |

Mean held-out gain over all fits: -0.0062. Fits where the full tier predicted better: 10 of 154.

### New ideas stick (starting stability x2.5)

30 learners, 60 days, 367 usable reviews on average, about 4 fits each.

| Rule | Passed at the first fit (64 reviews) | Passed by 264 reviews | Passed at any fit | Fits passed, of all fits |
|---|---:|---:|---:|---:|
| Any improvement (the test as the spec words it) | 53% | 97% | 100% | 68.6% |
| 2 standard errors | 17% | 50% | 63% | 21.5% |
| 2 standard errors, 3 forgotten | 0% | 10% | 27% | 6.6% |
| 2.5 standard errors, 3 forgotten | 0% | 10% | 20% | 5.0% |
| 3 standard errors, 3 forgotten (in use) | 0% | 7% | 17% | 4.1% |
| 3 standard errors, 5 forgotten | 0% | 0% | 3% | 0.8% |

Mean held-out gain over all fits: 0.0070. Fits where the full tier predicted better: 0 of 121.

### Fades fast and reviews help less (x0.5, growth x0.6)

30 learners, 60 days, 497 usable reviews on average, about 6 fits each.

| Rule | Passed at the first fit (64 reviews) | Passed by 264 reviews | Passed at any fit | Fits passed, of all fits |
|---|---:|---:|---:|---:|
| Any improvement (the test as the spec words it) | 33% | 70% | 93% | 48.8% |
| 2 standard errors | 3% | 3% | 10% | 1.9% |
| 2 standard errors, 3 forgotten | 0% | 0% | 7% | 1.3% |
| 2.5 standard errors, 3 forgotten | 0% | 0% | 0% | 0.0% |
| 3 standard errors, 3 forgotten (in use) | 0% | 0% | 0% | 0.0% |
| 3 standard errors, 5 forgotten | 0% | 0% | 0% | 0.0% |

Mean held-out gain over all fits: 0.0044. Fits where the full tier predicted better: 23 of 160.

### Sticks and reviews help more (x2, growth x1.6)

30 learners, 60 days, 364 usable reviews on average, about 4 fits each.

| Rule | Passed at the first fit (64 reviews) | Passed by 264 reviews | Passed at any fit | Fits passed, of all fits |
|---|---:|---:|---:|---:|
| Any improvement (the test as the spec words it) | 30% | 80% | 83% | 46.7% |
| 2 standard errors | 20% | 53% | 53% | 20.0% |
| 2 standard errors, 3 forgotten | 0% | 7% | 10% | 2.5% |
| 2.5 standard errors, 3 forgotten | 0% | 3% | 3% | 0.8% |
| 3 standard errors, 3 forgotten (in use) | 0% | 0% | 0% | 0.0% |
| 3 standard errors, 5 forgotten | 0% | 0% | 0% | 0.0% |

Mean held-out gain over all fits: -0.0010. Fits where the full tier predicted better: 0 of 120.

## What it shows

1. **The test as the spec words it is a coin toss.** With "any improvement", 85% of learners whose timing was already right were offered a change within 60 days, 23% of them at the very first fit. The mean held-out gain for those learners was below zero: the fitted parameters predicted the held-out reviews slightly worse than the standard ones on average, and passed whenever chance made them look better.
2. **Two standard errors is not enough either.** It still made a false offer to 27% of standard learners. The cause is a held-out set in which nearly every review was remembered: any parameters that expect a little more remembering then do slightly better on every single review, the differences hardly vary, and the standard error is tiny. Asking that at least 3 of the held-out reviews were forgotten removes most of these.
3. **The rule in use** (3 standard errors, at least 3 held-out reviews forgotten) made a false offer to 1 of 60 standard learners (2%). One learner changes that figure by 1.7 points, and 60 learners cannot show that the true rate is under 5%: with 1 in 60 seen, rates up to about 9% are still plausible.
4. **It rarely passes for learners who do differ.** Only the learners whose new ideas stick much better than standard were offered a change with any regularity (17%). The others were offered one 0% of the time, although their true starting values were between a third and a half of the standard ones. This is not the optimizer failing. Measured separately with each learner's **true** parameters in place of fitted ones, the held-out gain over the standard parameters was about 0.001 to 0.013 per review, and was even two standard errors clear of zero in fewer than a third of histories, at any length tried up to 180 days (20 histories per kind and length; a separate, quicker measurement that needs no optimizer). Two things make the standard timing hard to beat here: the forgetting curve is shallow, and the scheduler already corrects each idea's strength from the learner's own answers at every review, so a wrong starting value is mostly forgotten after one or two reviews.
5. **What a first-tier fit can change is small in any case.** The first review of a new idea falls on a fixed day whatever the starting values are (the scheduler spaces the four ratings at least a day apart, and the app caps the first review at 3 days), and the second is capped at 9 days. A fit shows in the dates only from then on.

## What was decided

- The pass test is: the held-out loss improves by more than 0.0001, **and** the mean of the paired improvements is at least 3 standard errors above zero, **and** at least 3 of the held-out reviews were forgotten (`FIT_RULES` in `packages/core/src/scheduling/fit.ts`). This is stricter than the spec's wording, on purpose.
- A fit that passes is still only offered. The learner applies it, declines it or later undoes it.
- The consequence is stated plainly: **for most learners every fit will be "computed and refused", and "When to review" will settle as "the standard timing fits".** That is the honest reading of the evidence a few hundred reviews can give, not a fault to be tuned away.

## Limits

- The learners are a model. Real memory differs from FSRS-6 in ways this cannot show, and a real learner's ratings depend on the app's grader.
- 60 days only, and four to six fits per learner. False offers add up over more fits; a learner who studies for a year has many more chances than this run gave. The rate per fit under the rule in use was 0.4% for standard learners (1 of 276 fits).
- Every fit is judged against the standard parameters. A learner who has applied a fit is judged against that fit from then on; that path is covered by unit tests, not by this simulation.
- Only two ways of differing were tried (starting stability, and growth after a success), in one direction each and two combinations.
- The full tier was reached by few learners (it needs 400 usable reviews), so it is barely tested here.
- The optimizer's result is the same every time for the same reviews on this computer (a unit test checks that). Whether another computer's build gives the same numbers was not checked.
