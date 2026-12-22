# The thinking behind PACE

The research, the reasoning and the evidence, in the order a newcomer would want them.

## Why it is built this way

| Document | What it covers |
|---|---|
| [`LEARNING_SCIENCE.md`](LEARNING_SCIENCE.md) | The learning research each design choice leans on, and how far the app's own evidence goes |
| [`OPEN_SOURCE_RESEARCH.md`](OPEN_SOURCE_RESEARCH.md) | The libraries, data sets and prior art that were compared, with licenses, and why each was chosen or rejected |
| [`ADOPTED_FROM_ENGRAM_PLUGIN.md`](ADOPTED_FROM_ENGRAM_PLUGIN.md) | Ideas adapted from the MIT-licensed nagisanzenin/engram plugin, and how PACE changes them |
| [`CONTENT_SOURCES.md`](CONTENT_SOURCES.md) | Where the bundled assessment content (word bank, questionnaire items) comes from, and what was deliberately not copied |
| [`DECISIONS.md`](DECISIONS.md) | Every product decision with its reason, the shared contracts, and a dated log of changes |

## How it works

| Document | What it covers |
|---|---|
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | How the server, the app window, the AI engine and the sandbox fit together |
| [`../spec/`](../spec/), from [`00-overview.md`](../spec/00-overview.md) | The original specification, phase by phase |
| [`../runtime-prompts/`](../runtime-prompts/) | The prompts the app sends to the AI engine |

## The evidence

| Document | What it covers |
|---|---|
| [`STATUS.md`](STATUS.md) | What is built, how it was checked, and what is not done yet |
| [`GRADER_AUDIT.md`](GRADER_AUDIT.md) | The answer grader measured against a gold set of graded answers |
| [`BENCHMARK.md`](BENCHMARK.md) | The teachability check on 24 subjects |
| [`REAL_CHECK.md`](REAL_CHECK.md) | Scripted journeys run through the real AI engine |
| [`PROFILE_SIMULATION.md`](PROFILE_SIMULATION.md), [`EXPERIMENT_SIMULATION.md`](EXPERIMENT_SIMULATION.md), [`SCHEDULE_FIT_SIMULATION.md`](SCHEDULE_FIT_SIMULATION.md), [`SESSION_SHAPE_SIMULATION.md`](SESSION_SHAPE_SIMULATION.md) | The learner-profile rules tested against synthetic learners |
