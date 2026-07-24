# API Catalog Assistant

A deterministic (no LLM calls) system for answering natural-language questions about an API
catalog and assessing OpenAPI spec quality against a rubric. See [DECISIONS.md](DECISIONS.md) for
why it's built this way, [FAILURE_ANALYSIS.md](FAILURE_ANALYSIS.md) for where it breaks,
[SCALING.md](SCALING.md) for scaling to thousands of APIs, and [RESULTS.md](RESULTS.md) for output
against all 10 scenarios in `data/scenarios.json`.

## Running it

```bash
npm install
npm run dev              # starts the Fastify server on :3000
npm run scenarios        # regenerates RESULTS.md from data/scenarios.json
npm run typecheck
```

## API

- `GET /health`
- `GET /apis?domain=&status=&tag=&protocol=&gateway=&gatewayPresent=&external=&nameContains=` -
  filter the catalog (all params optional and AND-ed together).
- `GET /apis/:name` - a single catalog entry.
- `GET /apis/:name/dependents?transitive=true|false` - what depends on this API (direct, or the
  full transitive blast radius).
- `GET /specs` - rubric assessment for every spec on file, ranked best→worst.
- `GET /specs/:name` - rubric assessment for one API's spec (404 with the list of specs that do
  exist if there's no spec on file for that name).
- `POST /ask` `{ "question": "..." }` - free-text entry point; classifies the question and routes
  it to the right handler, returning `{ scenarioType, answer, data?, assumptions?, clarifyingQuestions? }`.

```bash
curl -s -X POST localhost:3000/ask -H 'content-type: application/json' \
  -d '{"question":"Which payment APIs are production-ready?"}'
```

## How it works

Three layers (see [DECISIONS.md](DECISIONS.md) for the reasoning):

1. **`src/catalog/query.ts`** - compositional filters + dependency graph traversal over
   `data/catalog.json`.
2. **`src/specs/parser.ts` + `src/specs/rubric.ts`** - a small OpenAPI YAML parser with internal
   `$ref` resolution, and 12 rule implementations (one per `data/rubric.json` rule) that walk the
   parsed spec and produce a weighted 0-100 score with concrete, located issues.
3. **`src/nlp/ask.ts`** - keyword/pattern-based intent routing from free text to the right handler,
   with a fuzzy API-name resolver shared across handlers so unresolvable/ambiguous mentions degrade
   gracefully instead of guessing.

---

# Take-Home: API Catalog Assistant

Build a system that helps developers interact intelligently with an API catalog.

You have a starter Fastify server and a `data/` directory with everything the assistant should reason over. 

## The problem

You are given:

1. **An API catalog** — [`data/catalog.json`](data/catalog.json), 60 synthetic APIs with fields: `name`, `domain`, `status`, `tags`, `endpoints`, `onboardedDate`, `owner`, `dependencies`, `protocol`, `gateway`.
2. **10 OpenAPI specs** — [`data/specs/`](data/specs/), of varying quality. Some are well documented; some are missing descriptions, have inconsistent naming, or lack security schemes. Each file is named after the API it describes (e.g. `payments-api.yaml`), so it cross-references the catalog.
3. **A quality rubric** — [`data/rubric.json`](data/rubric.json), 12 rules across 4 categories, each with a severity weight.
4. **10 user scenarios** — [`data/scenarios.json`](data/scenarios.json), things a developer might ask or want to do with this catalog.


## What the solution should do

1. **Answer natural-language questions** about the catalog — e.g. *"Which payment APIs are production-ready?"*
2. **Assess the quality of a spec** against the rubric and suggest concrete improvements.
3. **Handle ambiguous or underspecified requests** gracefully.


## Deliverables

1. **A working system** — runnable, with instructions.
2. **Results against the 10 scenarios** - RESULTS.md
3. **A decision log** — what you built, what alternatives you considered, and why you chose this. - DECISIONS.md
4. **A failure analysis** — where your system breaks, why, and what you'd do about it. - FAILURE_ANALYSIS.md
5. **A scaling plan** — how do you scale with thousands of APIs and hundreds of specs? - SCALING.md


## Submission

- **Time limit:** This take-home must be completed within **1 day** of receipt.
- **How to submit:** Push your solution to a public GitHub repository and share the link.
