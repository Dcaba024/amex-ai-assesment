# Decision Log

## What I built

A deterministic (no-LLM-call) API Catalog Assistant with three layers:

1. **Catalog query engine** (`src/catalog/query.ts`) - compositional filters over `catalog.json`
   (domain/status/tag/protocol/gateway/external/owner) plus graph operations (direct dependents,
   full transitive dependent/dependency closure, deprecated-but-depended-on).
2. **OpenAPI rubric engine** (`src/specs/parser.ts`, `src/specs/rubric.ts`) - a small YAML parser +
   internal `$ref` resolver, feeding 12 rule implementations that walk the parsed spec (operations,
   parameters, schema properties, responses) and produce a weighted 0-100 score plus concrete,
   file-and-location-specific issues.
3. **Intent router** (`src/nlp/ask.ts`) - pattern/keyword-based classification of a free-text
   question into one of ~8 handlers (rank specs, assess one spec, look up a spec, dependency blast
   radius, deprecated-dependency audit, external-without-gateway, capability/feature matching,
   generic catalog filter), with an explicit ambiguity path when an API name doesn't resolve.

Exposed over a Fastify HTTP API (`src/server.ts`): `GET /apis`, `GET /apis/:name`,
`GET /apis/:name/dependents`, `GET /specs`, `GET /specs/:name`, and `POST /ask` for free-text
questions. `scripts/run-scenarios.ts` runs all 10 scenarios from `data/scenarios.json` through
`ask()` directly and writes `RESULTS.md`.

## Alternatives considered

**LLM-backed (Claude API) vs. deterministic.** I considered three shapes: (a) hand the whole
question + serialized catalog/specs to an LLM and let it reason freely, (b) a hybrid where an LLM
does NL parsing/phrasing on top of a deterministic core, (c) fully deterministic, no external API
calls. I chose (c). Given catalog.json + rubric.json + specs are small, well-structured, and the
10 scenarios are answerable via composable filters/graph queries/rule checks, a rules engine gives
exact, reproducible, instantly-testable answers with no API key, no cost, no latency, and no
hallucination risk on the "which APIs..." style questions - which is exactly what the rubric-based
assessment needs (a hallucinated "your spec is missing security" is worse than useless). The
trade-off, and it's real: recall on genuinely novel phrasings is worse than an LLM would give you,
and the capability-matching handler (S05-style "which APIs do I need for X") is the weakest part of
the system for exactly this reason. See FAILURE_ANALYSIS.md.

**Rule-based rubric scoring vs. an LLM judge for spec quality.** Same logic: the rubric is 12
concrete, mechanically-checkable rules ("every operation has a summary and description", "every
2xx response has a schema"). Writing an actual walker is more reliable than asking a model to
"check the rubric" against a multi-hundred-line YAML file, and it's auditable - every score decomposes
to specific rule pass rates with specific file locations, not a paragraph of prose you have to trust.

**Severity → numeric weight mapping.** `rubric.json` gives each rule a severity string
(`low`/`medium`/`high`) but no numeric weight. I mapped `low=1, medium=2, high=3` and scored each
category/spec as `100 * Σ(weight_i * passRate_i) / Σ(weight_i)`. This is an assumption, not given
data - a different mapping (e.g. exponential, e.g. high=5) would shift absolute scores, though it
wouldn't change the *ranking* of specs much given how concentrated the differences are.

**5xx responses in CMP-01.** The rubric text says mutating operations should declare "relevant
client and server error responses." None of the 10 specs declare any 5xx response anywhere. I kept
the rule strict (per the rubric text) rather than softening it just because every spec fails it
identically - a universal gap is still a real, worth-surfacing finding, and it's exactly the kind of
"concrete improvement" the assessment deliverable asks for.

**`security: []` as "explicitly public."** OpenAPI's actual convention for opting an operation out
of auth is an empty `security: []` array (as opposed to omitting `security` entirely, which
inherits the global requirement or leaves it undefined). SEC-02 treats explicit `[]` as compliant
("marked public") and only fails operations with no security requirement at all, per the rubric's
own "unless explicitly marked public" carve-out.

**Ambiguity handling as a general capability, not per-scenario hacks.** Rather than special-casing
S09 ("Is the billing API any good?") and S10 ("...search service...checkout endpoint"), I built one
`resolveApiMention()` fuzzy-match function (exact name → name substring → tag/domain match) and one
`mentionedOtherApiBaseNames()` cross-check, used by every handler that needs to resolve an API name.
This is why S09 (no exact "billing-api", but three tag-matched candidates, none with specs) and S10
(search-api exists but has no spec file, and "checkout" separately matches a different real API) both
degrade gracefully without hardcoded answers for those exact strings.

**Composable generic filter vs. one handler per scenario.** S01 ("payment APIs, production-ready")
and S03 (external-without-gateway) are two instances of the same underlying operation: AND-ing
predicates over the catalog. `filterApis()` takes a criteria object and every handler that can be
expressed that way reuses it, instead of writing bespoke logic per scenario - the generic filter
handler alone covers status/domain/protocol/tag/owner questions well beyond the 10 given prompts.

## What I intentionally did not build

- **No LLM call anywhere**, per the above - see FAILURE_ANALYSIS.md for where this shows up as a
  real limitation (mainly: capability-based "which APIs do I need" questions, and any phrasing far
  from the patterns the handlers look for).
- **No persistence/database.** Data is loaded from the `data/` directory on process start and
  cached in memory; there's no write path, so a DB would be pure overhead at this scale (60 APIs, 10
  specs). See SCALING.md for where that stops being true.
- **No auth/rate limiting on the HTTP API** - out of scope for a take-home assistant, called out
  explicitly rather than silently skipped.
- **No full OpenAPI/JSON-Schema validation library.** The specs only ever use internal
  `#/components/...` refs, so a ~40-line resolver is enough; pulling in a full validator would be
  overkill for what's actually in this dataset (though not at higher scale - see SCALING.md).
