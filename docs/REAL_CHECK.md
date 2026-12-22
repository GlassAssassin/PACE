# One-command real-engine feature check

Run `pnpm eval:real-check` to print the plan and estimated call count, then exit without creating services or calling AI. Run `pnpm eval:real-check --mock` to check the complete harness with Demo fixtures. A real run requires `--yes` and uses your installed, signed-in Claude Code and your own subscription, through PACE's usual adapter. The harness never reads credentials or puts prompts or learner text on a command line.

Build the app and sandbox first:

```powershell
$env:PATH = "$PWD\.tools\node;" + $env:PATH
pnpm build
pnpm eval:real-check --mock
```

Each journey gets a fresh data directory and its own automatically assigned loopback port. The code, learner and answers journeys also get their own sandbox port and a headless Edge window running the built app. All temporary apps, browsers and data directories are closed and removed afterwards. Owner profiles, settings and prompt overrides are never opened.

## What it runs and estimated cost

These are **estimates measured in Demo mode**, including a fresh skill for each journey. They are not real-engine results or a token/dollar estimate. Real outlines, repairs and corrections can change the cost. The seven journeys before `answers` together use **69 mock dispatches**. `answers` uses **27**: the 18 of `learner`, seven graded answers, and two calls stopped as soon as they begin. Its two real runs before the note step was added, on 19 Nov 2026, used 34 and 31. A real run of `learner`, `gap` and `pictures` on 20 Nov 2026 used 23, 10 and 13, with `gap` failing at its first lesson. Starting or finishing a lesson, or finishing a unit check, can start work this check has no use for. It cancels that work as soon as it is queued; a call already on its way is counted. `gap` uses **14** and `pictures` **11**. `sitting` uses **16** with Demo's four-question exam. Those figures total **137**, above the default limit of **60**. Choose some journeys or raise `--max-calls`.

| Journey | What it drives | Estimated AI calls |
| --- | --- | --- |
| widgets | Interactive algebra: teachability, outline, starting level and next level, first lesson, blind solve and review; records every widget and checks its params on the initial output and later attempts | 7 |
| code | Python skill through first publication; the real app's CodeChecks component runs reference, starter and deliberately broken solutions against their tests in the browser sandbox | 7 |
| music | Music theory through first publication; recomputes every stated music-exercise key with the app's own functions, including refused/repaired attempts | 7 |
| exam | Fresh algebra skill through first lesson, then level-exam writing, blind solve, independent review and publication | 10 |
| sitting | Everything `exam` does, then a learner sits the exam through the app's routes and it is graded. The sitting starts through the start route, which takes a published exam nobody has sat, so nothing is bypassed there. Each question is answered once: from its key; an open question with its own model answer, or failing that with what the blind solver wrote for it; a worked problem with its key's final answer and the blind solver's working; a sound or picture question through its typed stand-in; anything with no typed way through gets "I don't know". An answer the app refuses becomes "I don't know" and fails its step, so the rest can still be sat. Before handing in, the grading's cost (up to two readings of each written answer) is checked against the run's own limit: a grading that would be cut off is not started. If grading stops once, it is asked for again through the app's own route. Records each receipt with its grade and grader, the result as the page gets it, the calls made against the calls reserved (repairs counted apart), and every number in the result that reads as a score. Passes when the sitting was handed in and graded with no error, every answer has its own `exam` receipt, none came back as unreadable, and the job made no more first readings than it reserved. Whether the exam was passed is recorded, not required. **A real exam costs far more than Demo's four questions:** about 10 calls to write it, then up to 2 for each written answer, so raise `--max-calls` | 16 |
| rewrite | Fresh algebra skill through first lesson, a whole-lesson report, then the normal rewrite pipeline through replacement publication and report closure | 10 |
| learner | Python skill through first publication (as `code`, with the browser sandbox), then the profile summary and a worded suggestion; a reply to a made-up "That's not right" note on the session length card; a written "Need more information" check on two concepts; a quick check before a later unit; and a project brief, recording whether it asks for a program. The note goes through the route and `profile.reply`. The report keeps the app's own lines, the engine's two parts if kept, and any refused words or call error. The app's own reply and an ended job are enough for that step. Each step is tried even when an earlier one fails | 18 |
| answers | The same Python setup and writing steps as `learner`, including the note reply, then takes the first lesson, the written check, the lesson reviews four days later, the quick unit check and the project through the app routes. Reads keys from stored content and records receipts, grades, who graded them, full grades for key-based answers, answers that could not be graded, and whether the written check counted. Each step is tried even if an earlier one failed. The project is handed in without the level exam having been passed: the hand-in is stored directly, after the route's own checks, and the app's own grading job is queued. A practice answer that is not taken as right is not sent again: the answer is asked for. A review question has a rubric and no written key: it uses the blind solver's answer to that question, or the model answer of a question on the same concept. Neither is counted as an answer from a key. A review card asked again in the sitting gets "I don't know". For code the harness copies the reference solution and supplies a made-up run report; it does not run that answer. Worked steps, step-by-step practice problems and "which method fits" use Demo wording, which a real lesson will mostly mark wrong; that costs no grading call | 27 |
| strokes | Japanese handwriting through first publication, which must hold a stroke-order exercise; then a level exam as in `exam`, recording whether it asks for a character to be written | 10 |
| gap | A "jumping into percentages" course starts at its second level and publishes its first lesson. When the app has put a check beside that first lesson, as it does when the starting unit needs something from an earlier level, that check is taken and nothing is bypassed. Otherwise the check of the first later unit whose plan asks about an earlier level is made, from `unitCheckPlan`'s own targets and statements. Every question gets "I don't know", which the app marks itself: no answer goes to a grader, and the unit keeps its own lessons. Records the `pretest` receipts, gap status, earlier map, set-aside and kept concepts, `covers_assumed`, the gap's lessons and their place, and whether the app holds the unit's own lessons for the gap. Passes when the earlier level was mapped for the gap, the gap's first lesson is published, it stands before the unit's own lessons and the app holds those. A gap that takes several lessons has only its first written; that is the app's rule. No statement to ask is a failed journey, and the failure says whether the level takes nothing for granted or the rule asked about none of it | 14 |
| pictures | A drawing course through its first lesson and an upload project brief. Makes two 480 by 320 PNG bar charts and a short note, gives each to the function the upload route calls once its own check has passed (`takeProjectPicture`: the route itself wants the level exam passed), then checks and stores the hand-in directly as `answers` does. The grading path records grade, score, passed, error, any reason it could not be read, call count and image count in each saved request. Any completed grade with no error passes; a grade of "could not be read" is said in the result line and the notes, because with made-up pictures it shows nothing about grading from pictures | 11 |

The exam and project briefs start the existing `exam.generate` job directly after creating an exam row and calling `startExamRun`. The prepare routes need learning evidence this short check does not produce. The report says so. `answers` and the written `pictures` path also check and store the project hand-in directly, then queue `capstone.grade`, since nobody sat the level exam. No mastery or receipts are made up.

`gap` approves the outline's second-level start through the route. There is no route to choose any higher starting level by name: placement accepts its measured result or moves down. If the outline chooses another start, the harness sets the draft's `startLevelKey` to its second level and says so. It creates the next unit's check without a lesson under way, using the same plan and statements as the app. It never invents a statement. Answers from keys can set aside all of that unit's own lessons; then the report records the gap lesson before the unit's level and says why the unit has no lessons left.

The upload route `POST /api/skills/:id/levels/:levelKey/capstone/uploads` takes a picture only for a project that can be handed in, which needs the level's exam passed. The harness does not change that gate or make up an exam pass: it gives each picture to `takeProjectPicture`, the function the route calls after its gate, which checks the file, keeps only its pixels and stores it as an uploaded picture.

Demo's first coding lesson exercises Python, TypeScript, JavaScript and SQL. Its reference solutions passed all 10 tests, all four starters failed, and all eight deliberately broken solutions were caught. These are browser execution results for fixtures, not evidence that a real model can write a valid exercise. Music's first Demo lesson in this run has 6 music questions; the report identifies each key by item and source.

## Run one journey at a time

```powershell
pnpm eval:real-check --mock --only widgets
pnpm eval:real-check --mock --only code,music
pnpm eval:real-check --yes --only widgets
pnpm eval:real-check --yes --only exam --max-calls 15 --stop
```

Only run the `--yes` commands if you mean to spend your own plan's usage. The harness itself was built and checked with `--mock`; the runs described below came later.

| Flag | Meaning |
| --- | --- |
| `--mock` | Force Demo mode even if an environment variable normally selects the real adapter; no AI is called |
| `--yes` | Explicitly authorize a real-engine run; otherwise only print the free plan |
| `--only widgets,code,music,exam,sitting,rewrite,learner,strokes,answers,gap,pictures` | Select journeys in the supplied order; repeat the flag to add more. The eleven together exceed the default limit of 60. Current Demo costs total 137 |
| `--stop` | Stop after the first failed journey; remaining requested journeys are reported as not run |
| `--max-calls n` | Whole-run dispatch limit, default 60; zero is allowed |
| `--out dir` | Output directory, default `evals/results/real-check` |

The run-wide synchronous call gate wraps budget acquisition for these temporary services only. It checks **before** an adapter dispatch and counts every allowed attempt, including repairs and calls that later fail. It remains shared across fresh apps and concurrent jobs. It does not reserve whole jobs against the run cap, so a job can use the final permitted call. The app's own daily/token limits and rate-limit pause still apply. Browser sandbox runs need no AI calls.

## Read the report

Each run writes matching timestamped `.md` and `.json` files without overwriting prior runs. Both put the no-AI declaration on the first line in Demo mode. Keep Demo results local; do not commit them as real-engine evidence.

Start with **What to fix**: validation problems grouped by task/mode and kind, most frequent first. It counts failed attempts once; the copy of an error sent with a repair is not counted again. Rejected sandbox checks and verification refusals are included too.

For each journey the report shows:

- Outcome, exact stopping stage and any failure or deliberate exam bypass.
- Tasks and dispatches in order, attempt numbers, outcomes, duration and input/output tokens where recorded, model and prompt hashes in JSON.
- Every repair's full `repair.validation_errors`, with the originating failed call. Terminal validation errors are taken from the task record. When only the call's error is available, the report labels the app's existing 2,000-character storage limit.
- Feature evidence: widgets' schema/param checks on raw model attempts and stored versions; music calls, stated keys, computed keys and agreement; actual browser sandbox test reports and the server's verification decisions.
- For `answers`, `features.answers` holds a record for each of the five steps. Each has answer counts, receipts with `kind`, `grade`, `graderIdentity`, who graded it, and `fullGrade` for a key-based answer. Practice answers have feedback only, so they are counted separately. The record also keeps answers that could not be graded and the app message, plus steps passed over. The written check records `outcomes` and `counted`. A project needs a grading result, not a passing mark.
- The note step keeps the trait, the page's reply, whether engine words were kept, and the call results with the checks' problems. The page has five lines: an acknowledgement and four facts. Refused engine words do not fail this step, and are said in the notes; an engine that never answered does fail it, because then its wording was not exercised. Either way the app's own reply stands by design. The notes quote the fixed note the harness left.
- `features.gap` keeps the statements, questions, gap row, earlier map and lesson order. `features.answers.pretest` keeps the receipts. `features.pictures` keeps the brief's `pictures_show_md`, made and uploaded picture sizes, and the grading result when reached. Image blocks are counted from the saved request; picture data is never copied into the report. The notes say what the harness made up or bypassed.
- Published version IDs and verification, rejected versions with reasons, and the job/content state at exit. A superseded version is listed as previously published only when its review passed.
- `paramsPassedFirstTime: null` means a published widget could not be matched to the initial build's same segment ID/name; it is not a claimed pass. Source labels distinguish raw calls from stored versions, so repeated keys are not extra questions.

A journey passes only if its requested feature was exercised and its required content published. The `answers` journey also requires all five answer steps to end, each kind of receipt to be present, every answer that needs a receipt to have one of its own step's kind (a lesson answer an `encode` receipt, a review a `review` or, for a card that came back, a `relearn` one, and so on; a receipt of another kind does not count), no grading errors, and a written check that counted. A key-based answer that earns a partial mark is recorded as such. A failed job, rate-limit pause, exhausted call allowance or unavailable browser ends it honestly. The script does not auto-resume rate limits or retry failed journeys. When the run limit blocks a dispatch, later journeys are marked not run. Exit code is 0 only when every requested journey finishes, otherwise 1.

The reports never serialize services, headers or the session endpoint. Before writing either artifact, the harness also redacts every temporary app's session token from all nested text, including validation errors.

When a reply came back as text and not as an object, the call's entry also gives the reply's length and both of its ends. The throwaway app is deleted when a journey ends, so this is the only copy.

The first real run was on 15 Nov 2026: three of five journeys finished, and four faults in the app were found and fixed.

The third real run was on 19 Nov 2026, of the two journeys added that day (`learner`, `strokes`): 36 calls; `strokes` finished, and `learner` finished three of its four steps. After the fixes `learner` was run again the same day and finished, in 17 calls.

The second real run was on 16 Nov 2026, of the code, exam and rewrite journeys only: all three finished, in 33 calls.

## Scope and verification

This checks content writing, publication and, in `answers`, answer grading. The scripted answers and project hand-in are made by the harness; they are not evidence of learning. It does not measure lesson quality, actual learning, transfer-question generation, sound audibility or the learner's code editor flow. Widgets and music keys use code checks; the code journey executes the existing browser queue without running generated code on the server.

Pure helpers have unit tests for reading keys, choosing wrong first answers, receipts, the call gate, reports, token redaction, valid chart PNGs, page replies, gap maps and saved image counts. All eleven journeys have run in `--mock`. `sitting` was run with the real engine on 21 Nov 2026: 42 calls for a 15-question exam, 30 of them grading.
