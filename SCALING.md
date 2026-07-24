# Scaling Plan

The current system is 60 catalog entries and 10 specs held in module-level in-memory caches,
recomputed from files on every process start. That's the right choice at this size and wrong at
"thousands of APIs, hundreds of specs" - here's what changes, in the order I'd actually do it.

## 1. Move the source of truth out of flat files

`catalog.json` becomes a real table (Postgres) with indexes on `domain`, `status`, `protocol`,
`gateway`, and a separate `api_tags` join table (tags are a many-to-many, not a JSON array, once you
need to query them efficiently) and an `api_dependencies` edge table (`from_api_id, to_api_id`).
Specs move to object storage (S3/GCS) for the raw YAML/JSON, with a `specs` table holding metadata
(api_id, version, uploaded_at, content_hash) - the file-per-API assumption
(`data/specs/<name>.yaml`) doesn't hold once specs are versioned or an API has multiple spec
variants (public vs. partner, v1 vs v2).

**Why now, not later:** `src/catalog/query.ts` today does `allApis().filter(...)` - an `O(n)` scan
per request. At 60 items that's noise; at tens of thousands it's still survivable for simple
filters but stops being survivable for the graph operations (next section), and you lose
transactional integrity (nothing stops two people from writing inconsistent `catalog.json` edits).

## 2. Precompute instead of recompute

Today, `GET /specs` re-runs all 12 rubric rules against all 10 specs on every request
(`assessAllSpecs()`), and `/ask` re-derives everything from scratch per call. Fine at this scale;
at hundreds/thousands of specs, rubric scoring must move to an **ingestion-time pipeline**: when a
spec is added or changed (CI hook, PR merge, webhook from the spec repo), parse it, run the rubric
once, and persist `{apiName, specVersion, score, ruleResults}`. `GET /specs/:name` becomes a cache
read, not a recompute. Same idea for the dependency graph: maintain a precomputed reverse-adjacency
index (or use a real graph store/recursive CTE) so "what depends on X, transitively" is an indexed
lookup, not a BFS that re-scans the full API list at every hop (`transitiveDependents` in
`src/catalog/query.ts` is `O(n * depth)` today - fine for 60 nodes, not for tens of thousands with
deep chains).

## 3. Replace keyword/tag matching with real search + retrieval

The weakest part of the current system - capability-style questions ("which APIs do I need to do
X") via keyword/tag substring matching (see FAILURE_ANALYSIS.md #2) - gets *worse*, not better, as
the catalog grows: more tags means more accidental collisions, and a hand-maintained verb/stopword
list doesn't scale past a few hundred APIs before it needs constant tending. At this scale I'd
introduce:

- A **search index** (Elasticsearch/OpenSearch/typesense, or `pg_trgm`/full-text in Postgres if you
  want to stay in one datastore) for name/tag/domain/description search with actual relevance
  ranking, replacing the linear substring scans in `filterApis`/`resolveApiMention`.
- **Embeddings-based retrieval** over API descriptions + spec summaries for the genuinely fuzzy
  "which APIs do I need" class of question: embed each API's catalog entry + spec summary once at
  ingestion, embed the question at query time, retrieve top-k by similarity, and optionally have an
  LLM synthesize the final answer from the retrieved set (classic RAG). This is the point where I'd
  bring an LLM into this system despite deliberately leaving it out of the take-home solution
  (see DECISIONS.md) - at 60 APIs a keyword matcher is genuinely competitive with an LLM call on
  cost/latency/determinism; at thousands, semantic retrieval stops being optional because no fixed
  keyword list covers the space of ways people describe a capability.
- Keep the deterministic rubric engine as-is for spec *assessment* even at scale - that part doesn't
  get better with an LLM (see DECISIONS.md), it just needs to run against more specs, which is a
  throughput problem (parallelize ingestion workers), not an accuracy problem.

## 4. Ingestion pipeline & spec lifecycle

At hundreds of specs "of varying quality," you need process, not just a bigger version of today's
loader:

- **Validation on ingestion**: reject/flag specs that don't even parse as valid OpenAPI before they
  reach the rubric engine; today's parser (`src/specs/parser.ts`) assumes well-formed
  OpenAPI 3.x with only internal refs - a real ingestion pipeline needs to handle external `$ref`s,
  OpenAPI 2.0/Swagger, and malformed YAML without crashing the whole batch.
- **Score trend tracking**, not just a point-in-time number: store every assessment run so a team
  can see "our score dropped from 80 to 65 after last week's release" and regressions can gate CI
  (fail a PR that drops a spec's score below a threshold, or introduces a new `high`-severity
  failure).
- **Ownership routing**: tie each spec back to the owning team (already in `catalog.json`) and
  notify them directly on regressions instead of relying on someone asking the assistant.

## 5. Service-level scaling

The Fastify service itself is already stateless and horizontally scalable (no local mutable state
beyond the in-memory data cache) - the main change is moving that cache to a shared layer (Redis, or
just relying on the precomputed tables from #2) so multiple instances don't each hold a stale
in-process copy and don't each redo the same computation. Add: cache invalidation keyed on a data
version/ETag (so instances refresh without a restart when the catalog changes), standard
horizontal-scaling concerns (load balancer, health checks - `/health` already exists), rate limiting
once this is multi-team self-serve, and query/latency/error observability per handler so you can see
*which* intents are actually being asked (the strongest signal for where to invest next - e.g. if
capability questions dominate real traffic, that's the case for prioritizing #3).

## 6. Access control

At this scale it's very likely multi-tenant (multiple teams/orgs querying a shared catalog) - some
specs or catalog fields may be sensitive (internal-only APIs, PII-tagged schemas). Add auth on the
API, and filter results by the caller's visibility scope rather than assuming (as today) that
everyone asking a question can see everything in `catalog.json`.

## What doesn't need to change

The core architectural split - deterministic query/rubric engine as the source of truth, thin
routing layer on top to interpret free text - holds at any scale. What changes is *where the data
lives* (files → real datastore), *when work happens* (per-request → ingestion-time precompute), and
*how fuzzy matching works* (keyword lists → real search/embeddings). None of that requires
rewriting the rubric rules or the catalog query semantics themselves.
