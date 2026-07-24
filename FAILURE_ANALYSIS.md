# Failure Analysis

Where this system breaks, why, and what I'd do about it. Grounded in the actual heuristics in
`src/nlp/ask.ts` and `src/specs/rubric.ts`, not hypotheticals.

## 1. Entity extraction depends on the phrase "api" / "service" appearing next to the name

`extractApiTerm()` only recognizes an API mention via three patterns: `word-api`, `word(s) api`, or
`word(s) service`. Ask **"Tell me about ledger"** or **"Is ledger healthy?"** with no "api"/"service"
suffix, and every handler that needs a resolved API name (assess, dependency blast radius, spec
lookup) silently no-ops, and the question falls through to the generic catalog filter, which also
can't find it (it only matches domain/status/protocol/tag keywords, not arbitrary API names). The
result is the generic "I couldn't confidently classify this" fallback - not wrong, but a worse
answer than the system is actually capable of giving.

**Why:** cheapest possible entity-recognition heuristic, sized for the 10 given scenarios (all of
which say "api" or "service" next to the name).

**What I'd do:** add a direct name-scan step before the phrase-pattern extraction - check every
token/bigram in the question against `catalog.json` names directly (already have `resolveApiMention`;
just need to call it against raw tokens, not just the `-api`/`-service` regex output).

## 2. Capability matching (S05-style) is precision-poor

For "which APIs do I need to SMS a customer when their order ships," the keyword→tag/domain matcher
correctly finds `sms-api`, `shipping-api`, `customer-api`, `orders-api` - but also pulls in
`cart-api`, `checkout-api`, and `returns-api`, because all four share the literal tag `"orders"` with
`orders-api`, and the matcher has no way to distinguish "the domain-level commerce tag" from "the
specific API for this capability." This is visible directly in `RESULTS.md` (S05).

**Why:** tag-substring/domain matching has no notion of relevance ranking or call-graph semantics -
it's a keyword net, not a plan. This is the single biggest gap between "deterministic" and
"intelligent" in this system, and it's the main reason I'd reach for an LLM if I could use one: this
specific scenario type (translate a feature description into a set of APIs) is exactly the kind of
fuzzy, context-dependent reasoning a rules engine can't do well, while an LLM with the catalog as
context does this naturally.

**What I'd do:** either (a) add an LLM call scoped *only* to this handler - deterministic
everywhere else, LLM for free-form capability translation, falling back to the keyword matcher if no
API key is configured - or (b) narrow the heuristic to require 2+ keyword hits per API (raises
precision, costs recall) and always show the match reasoning so the user can see it's a guess, which
the handler already does today.

## 3. Rubric severity weights are an assumption, not given data

`rubric.json` gives each of the 12 rules a severity string but no numeric weight. I chose
`low=1, medium=2, high=3` (`src/specs/rubric.ts`). Every score in `RESULTS.md`/`/specs` is only as
meaningful as that mapping. A stakeholder who weights security failures much more heavily (e.g.
`high=10`) would get a materially different absolute score for `shipping-api` (currently 62/100,
dragged down mostly by two failed high-severity SEC rules) versus one who weights documentation
equally.

**Why:** the rubric doesn't specify weights, and some default was needed to produce a single score.

**What I'd do:** expose the weight mapping as a config the caller can override (`/specs?weights=...`),
and always show the category breakdown (already done) so nobody mistakes the single number for the
whole picture.

## 4. CMP-01's "server error responses" clause fails every single spec

None of the 10 specs document any `5xx` response, anywhere. Scored strictly per the rubric text,
every mutating operation in every spec fails half of CMP-01. That's a real, correctly-detected gap -
but it also means CMP-01 currently has almost no discriminating power between specs (it fails
close to uniformly), which slightly understates how much better `payments-api` is than `shipping-api`
in the categories that actually differ.

**Why:** chose rubric-literal correctness over quietly softening a rule because the dataset happens
not to model it.

**What I'd do:** flag this in the assessment output itself ("N/N specs are missing 5xx documentation -
this looks like a systemic gap, not a per-spec one") so a reader doesn't mistake a dataset-wide
convention gap for one team's mistake.

## 5. DES-01's verb list is fixed and will both miss and over-flag

Path-naming checks a hardcoded verb list (`get, list, create, update, delete, cancel, send, query,
earn, redeem, register, login, refresh, adjust, search`). Two failure directions: a verb not on the
list (e.g. `/notifications/{id}/resend`) won't be flagged; and a legitimate resource noun that
happens to be on the list (e.g. a hypothetical `/searches` collection resource) would be incorrectly
flagged as "a verb, not a noun."

**Why:** REST path-naming quality doesn't reduce to a clean grammar rule without a real NLP
part-of-speech tagger, and a fixed list was the cheapest approximation that catches the actual cases
in this dataset (`/sendNotification`, `/auth/login`, `/auth/refresh`, member `.../earn`, `.../redeem`).

**What I'd do:** this is a genuine ceiling of the deterministic approach; a real POS tagger or an LLM
pass would generalize better. Given the take-home's scope I judged the fixed list "good enough" and
documented the limitation rather than pulling in an NLP dependency for one rubric rule.

## 6. No conversation state across turns

Every `/ask` call is independent. When the system asks a clarifying question ("Which of these did you
mean: invoicing-api, subscriptions-api, dunning-api?"), the caller must re-ask a *fully specified*
question - there's no way to reply "the first one" and have it resolve. This is a real product gap,
not just an edge case, since graceful ambiguity handling was an explicit requirement.

**Why:** out of scope for a stateless HTTP handler in the time available; adding real session state
is a meaningfully bigger design (needs a session store, turn history, and a way to bind a pronoun
back to a prior candidate list).

**What I'd do:** add a `conversationId` + short-lived server-side store of "last candidate set" per
conversation, and let the intent router check for a resolving reply (a bare number, "the first one",
an exact name from the last candidate list) before falling through to full re-parsing.

## 7. Data-quality issues in the catalog are normalized away, not surfaced

`catalog.json` has `sessions-api` with `"status": "Production"` (capitalized, unlike every other
entry's lowercase `"production"`). `filterApis`/`normalizeStatus` handle this transparently
(case-insensitive comparison) - correct for answering questions, but it means the assistant never
tells anyone the catalog itself has an inconsistency worth fixing at the source.

**What I'd do:** add a lightweight catalog-linter pass (`GET /catalog/health` or similar) that
surfaces exactly this class of issue - inconsistent casing, null owners, orphaned dependencies
pointing at names not in the catalog - as its own report, instead of only ever silently working
around it.

## 8. Secret-scanning in SEC-03 is a small fixed pattern list

`findSecretsInText` checks for a handful of well-known credential shapes (`sk_live_...`,
`AKIA...`, long `Bearer` tokens, PEM private key headers). It will miss anything not shaped like
those - a real secret scanner (trufflehog-style entropy analysis, or a maintained pattern database)
would catch far more, at the cost of more false positives to triage.

**Why:** proportionate to the task - this is a spec-quality linter, not a dedicated secret scanner.

**What I'd do:** if this rule mattered more in practice, swap in an existing secret-scanning library
rather than growing a bespoke regex list indefinitely.
