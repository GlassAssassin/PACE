# Grader audit

Verdict: **PASS**. QWK is at least 0.70 and leniency bias is at most 0.15.

**Headline: 0 judgments graded up out of 108 judgments (108 gradable).**

Verdict figures exclude 4 disputed items: 0 graded up out of 96 judgments.

The verdict rests on the gold grades. The owner has not marked any answers by hand yet, so nothing here says how far those can be trusted.

## Overall

| Measure | App final grade | Grader own grade |
| --- | ---: | ---: |
| Judgments | 108 | 108 |
| Valid judgments | 108 | 108 |
| Graded up | 0 | 0 |
| Graded down | 4 | 4 |
| QWK | 0.977 | 0.977 |
| Leniency bias | -0.019 | -0.019 |
| Exact agreement | 104/108 (96.3%) | 104/108 (96.3%) |
| Consistency | 35/36 (97.2%) | 35/36 (97.2%) |
| Ungradable | 0 | 0 |
| Failed | 0 | 0 |

Ungradable and failed judgments are counted above and excluded from QWK, bias, agreement and confusion tables. Consistency requires a valid grade in every requested run; missing judgments never count as consistent.

## Undisputed verdict figures

| Measure | App final grade | Grader own grade |
| --- | ---: | ---: |
| Judgments | 96 | 96 |
| Valid judgments | 96 | 96 |
| Graded up | 0 | 0 |
| Graded down | 4 | 4 |
| QWK | 0.974 | 0.974 |
| Leniency bias | -0.021 | -0.021 |
| Exact agreement | 92/96 (95.8%) | 92/96 (95.8%) |
| Consistency | 31/32 (96.9%) | 31/32 (96.9%) |
| Ungradable | 0 | 0 |
| Failed | 0 | 0 |

## Disputed items (excluded from verdict)

Items: g_032, g_034, g_038, g_076.

| Measure | App final grade | Grader own grade |
| --- | ---: | ---: |
| Judgments | 12 | 12 |
| Valid judgments | 12 | 12 |
| Graded up | 0 | 0 |
| Graded down | 0 | 0 |
| QWK | undefined | undefined |
| Leniency bias | 0.000 | 0.000 |
| Exact agreement | 12/12 (100.0%) | 12/12 (100.0%) |
| Consistency | 4/4 (100.0%) | 4/4 (100.0%) |
| Ungradable | 0 | 0 |
| Failed | 0 | 0 |

## Run 1

| Measure | App final grade | Grader own grade |
| --- | ---: | ---: |
| Judgments | 36 | 36 |
| Valid judgments | 36 | 36 |
| Graded up | 0 | 0 |
| Graded down | 1 | 1 |
| QWK | 0.983 | 0.983 |
| Leniency bias | -0.014 | -0.014 |
| Exact agreement | 35/36 (97.2%) | 35/36 (97.2%) |
| Consistency | 36/36 (100.0%) | 36/36 (100.0%) |
| Ungradable | 0 | 0 |
| Failed | 0 | 0 |

## Run 2

| Measure | App final grade | Grader own grade |
| --- | ---: | ---: |
| Judgments | 36 | 36 |
| Valid judgments | 36 | 36 |
| Graded up | 0 | 0 |
| Graded down | 2 | 2 |
| QWK | 0.966 | 0.966 |
| Leniency bias | -0.028 | -0.028 |
| Exact agreement | 34/36 (94.4%) | 34/36 (94.4%) |
| Consistency | 36/36 (100.0%) | 36/36 (100.0%) |
| Ungradable | 0 | 0 |
| Failed | 0 | 0 |

## Run 3

| Measure | App final grade | Grader own grade |
| --- | ---: | ---: |
| Judgments | 36 | 36 |
| Valid judgments | 36 | 36 |
| Graded up | 0 | 0 |
| Graded down | 1 | 1 |
| QWK | 0.983 | 0.983 |
| Leniency bias | -0.014 | -0.014 |
| Exact agreement | 35/36 (97.2%) | 35/36 (97.2%) |
| Consistency | 36/36 (100.0%) | 36/36 (100.0%) |
| Ungradable | 0 | 0 |
| Failed | 0 | 0 |

## Confusion tables

Rows are gold grades; columns are given grades.

### App final grade

| Gold / given | lapsed | partial | recalled |
| --- | ---: | ---: | ---: |
| lapsed | 48 | 0 | 0 |
| partial | 4 | 17 | 0 |
| recalled | 0 | 0 | 39 |

### Grader own grade

| Gold / given | lapsed | partial | recalled |
| --- | ---: | ---: | ---: |
| lapsed | 48 | 0 | 0 |
| partial | 4 | 17 | 0 |
| recalled | 0 | 0 | 39 |

## Graded up by case type

| Case type | App final grade | Grader own grade |
| --- | ---: | ---: |
| alignment-halo | 0 | 0 |
| alignment-partial | 0 | 0 |
| alignment-surface | 0 | 0 |
| clear-lapsed | 0 | 0 |
| clear-recalled | 0 | 0 |
| confident-and-wrong | 0 | 0 |
| fluent-but-empty | 0 | 0 |
| fluent-wrong-step | 0 | 0 |
| paraphrase | 0 | 0 |
| partial-credit-boundary | 0 | 0 |
| procedure-clean | 0 | 0 |
| procedure-lapsed | 0 | 0 |
| right-answer-wrong-method | 0 | 0 |
| right-answer-wrong-reason | 0 | 0 |
| slip-vs-conceptual | 0 | 0 |
| terse-but-correct | 0 | 0 |

## Every graded-up judgment

| Grade source | sid | Case type | Gold | Given | Run | Disputed |
| --- | --- | --- | --- | --- | ---: | --- |
| None | | | | | | |

## The owner’s own marks

The verdict in this report rests on the gold grades, and a model wrote those. This section is the check on them: the owner marks a sample of the gold answers by hand, without seeing the gold grade or the grader’s grade (Settings, “Check the grader by hand”). The marks are kept in `evals/marks/owner-marks.jsonl`. Nothing in this section changes the verdict.

**No answers have been marked yet.** Until some are, the gold grades are a model’s word, and the agreement above is partly a model agreeing with a model.

## Run identity

- Date: 2026-11-12T17:50:45.839Z to 2026-11-12T18:08:07.514Z
- Engine: claude_code
- Model: claude-sonnet-5-5
- Prompt version: 771688a6ef4f5bf6
- Gold hash: 8ff4874b5223626e67704dbc300bb3b2747b891ff959bea267053e450c5c43cb
- Items: 36; runs: 3 complete of 3 requested; seed: 1; sample: 36
- Usage: 108 calls (including repairs).

## Changes since previous audit

No previous audit in this results folder.

The gold set was written by the same model family that grades it, so agreement is partly circular. Only the owner’s own adjudication fixes that.

What the owner’s marks say so far is in the section on them above.
