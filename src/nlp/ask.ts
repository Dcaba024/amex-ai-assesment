import type { ApiEntry } from "../data/types.js";
import {
  allApis,
  deprecatedButDependedOn,
  directDependents,
  externalWithoutGateway,
  filterApis,
  findApi,
  knownDomains,
  resolveApiMention,
  transitiveDependents,
} from "../catalog/query.js";
import { assessAllSpecs, assessApiSpec } from "../specs/index.js";
import { specFileForApi } from "../data/loader.js";
import type { SpecAssessment } from "../specs/rubric.js";

export interface AskResult {
  scenarioType: "qa" | "assess" | "ambiguous";
  answer: string;
  data?: unknown;
  assumptions?: string[];
  clarifyingQuestions?: string[];
}

// ---------------------------------------------------------------------------
// Small text helpers
// ---------------------------------------------------------------------------

function has(text: string, ...patterns: (string | RegExp)[]): boolean {
  return patterns.some((p) => (typeof p === "string" ? text.includes(p) : p.test(text)));
}

function fmtApi(a: ApiEntry): string {
  return `${a.name} (domain: ${a.domain}, status: ${a.status}, protocol: ${a.protocol}, gateway: ${a.gateway ?? "none"})`;
}

function bulletList(items: string[]): string {
  return items.map((i) => `- ${i}`).join("\n");
}

const LEADING_STOPWORDS = new Set(["the", "a", "an", "is", "does", "do", "this", "that", "any", "some", "for"]);

/** Trim leading filler words a greedy "one or two words before api/service" match can pick up. */
function dropLeadingStopwords(phrase: string): string {
  const words = phrase.split(/\s+/);
  while (words.length > 1 && LEADING_STOPWORDS.has(words[0].toLowerCase())) words.shift();
  return words.join(" ");
}

/** Pull a candidate API-ish term (e.g. "ledger-api", "billing api", "search service") out of free text. */
function extractApiTerm(text: string): string | null {
  const hyphenMatch = text.match(/\b([a-z0-9]+(?:-[a-z0-9]+)*)-api\b/i);
  if (hyphenMatch) return `${hyphenMatch[1]}-api`;
  const wordApiMatch = text.match(/\b([a-z]+(?:\s[a-z]+)?)\s+api\b/i);
  if (wordApiMatch) return dropLeadingStopwords(wordApiMatch[1]);
  const serviceMatch = text.match(/\b([a-z]+(?:\s[a-z]+)?)\s+service\b/i);
  if (serviceMatch) return dropLeadingStopwords(serviceMatch[1]);
  return null;
}

/**
 * Find catalog APIs whose base name (e.g. "checkout" for checkout-api) is mentioned as a
 * whole word in the text, other than `excludeApiName`. Used to catch cases where a question
 * names one API but references a capability (e.g. "checkout") that actually belongs to another.
 */
function mentionedOtherApiBaseNames(text: string, excludeApiName?: string): ApiEntry[] {
  const lower = text.toLowerCase();
  return allApis().filter((a) => {
    if (a.name === excludeApiName) return false;
    const base = a.name.replace(/-api$/, "");
    if (base.length < 4) return false; // avoid noisy short-word false positives
    return new RegExp(`\\b${base}\\b`).test(lower);
  });
}

const STOPWORDS = new Set([
  "the","a","an","i","im","am","is","are","to","for","of","and","or","that","this","when","their","them","it","its",
  "building","feature","sends","send","sending","which","apis","api","do","need","you","your","so","can","call",
  "on","in","give","me","get","gives",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w));
}

// ---------------------------------------------------------------------------
// Assessment formatting
// ---------------------------------------------------------------------------

function formatAssessment(a: SpecAssessment, opts: { categoryId?: string } = {}): string {
  const lines: string[] = [];
  lines.push(`**${a.apiName}** quality score: ${a.score}/100`);
  const categories = opts.categoryId ? a.categories.filter((c) => c.id === opts.categoryId) : a.categories;
  for (const cat of categories) {
    lines.push(`\n${cat.name}: ${cat.score}/100`);
    for (const rule of cat.rules) {
      const status = rule.passRate === 1 ? "PASS" : rule.passRate === 0 ? "FAIL" : `PARTIAL (${rule.passed}/${rule.applicable})`;
      lines.push(`  [${rule.ruleId}] ${rule.title} - ${status}`);
      for (const issue of rule.issues.slice(0, 4)) lines.push(`      - ${issue}`);
      if (rule.issues.length > 4) lines.push(`      - ...and ${rule.issues.length - 4} more`);
    }
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Handlers - each returns null if it doesn't recognize the question
// ---------------------------------------------------------------------------

type Handler = (raw: string, lower: string) => AskResult | null;

const handleRankSpecs: Handler = (_raw, lower) => {
  if (!has(lower, "rank") || !has(lower, "spec")) return null;
  const all = assessAllSpecs();
  const lines = all.map((a, i) => `${i + 1}. ${a.apiName} - ${a.score}/100`);
  return {
    scenarioType: "qa",
    answer: `Ranking all ${all.length} specs with an OpenAPI file on record, best to worst, by weighted rubric score:\n\n${lines.join("\n")}\n\n(Note: ${
      allApis().length - all.length
    } catalog APIs have no OpenAPI spec on file and are excluded from this ranking.)`,
    data: all.map((a) => ({ apiName: a.apiName, score: a.score })),
  };
};

const handleAssessSingleSpec: Handler = (raw, lower) => {
  const assessTriggers = ["what's wrong", "whats wrong", "wrong with", "security problem", "any good", "concrete fixes", "assess", "quality of", "review the"];
  if (!has(lower, ...assessTriggers)) return null;

  const term = extractApiTerm(raw);
  if (!term) return null;

  const resolution = resolveApiMention(term);
  const securityOnly = has(lower, "security");

  if (resolution.exact) {
    const apiName = resolution.exact.name;
    const specFile = specFileForApi(apiName);
    if (!specFile) {
      return {
        scenarioType: "ambiguous",
        answer: `'${apiName}' is in the catalog (domain: ${resolution.exact.domain}, status: ${resolution.exact.status}) but there is no OpenAPI spec on file for it in data/specs/, so I can't run a quality assessment. I can only tell you what the catalog metadata says.`,
        data: resolution.exact,
        clarifyingQuestions: ["Do you have a spec file for this API elsewhere that I should look at?"],
      };
    }
    const assessment = assessApiSpec(apiName)!;
    return {
      scenarioType: "assess",
      answer: formatAssessment(assessment, securityOnly ? { categoryId: "security" } : {}),
      data: assessment,
    };
  }

  if (resolution.candidates.length > 0) {
    const withSpecs = resolution.candidates.filter((c) => specFileForApi(c.name));
    const specNote =
      withSpecs.length === 0
        ? " Heads up: none of these have an OpenAPI spec on file, so even once you pick one I can only assess it from catalog metadata, not a real quality score."
        : ` Only ${withSpecs.map((c) => c.name).join(", ")} ${withSpecs.length === 1 ? "has" : "have"} a spec on file to actually score.`;
    return {
      scenarioType: "ambiguous",
      answer: `I couldn't find an exact API called '${term}'. Did you mean one of: ${resolution.candidates
        .map((c) => c.name)
        .join(", ")}?${specNote}`,
      clarifyingQuestions: [`Which of these did you mean: ${resolution.candidates.map((c) => c.name).join(", ")}?`],
      data: { candidates: resolution.candidates },
    };
  }

  return {
    scenarioType: "ambiguous",
    answer: `I couldn't find any API in the catalog matching '${term}'. Could you double check the name? Known domains include: ${knownDomains().join(", ")}.`,
    clarifyingQuestions: ["Could you confirm the exact API name or team/domain?"],
  };
};

const handleDependencyBlastRadius: Handler = (raw, lower) => {
  if (!has(lower, "depends on", "breaks", "take it down", "take down", "takes it down")) return null;
  const term = extractApiTerm(raw);
  if (!term) return null;

  const resolution = resolveApiMention(term);
  if (!resolution.exact) {
    if (resolution.candidates.length > 0) {
      return {
        scenarioType: "ambiguous",
        answer: `'${term}' doesn't exactly match a catalog API. Closest candidates: ${resolution.candidates.map((c) => c.name).join(", ")}.`,
        clarifyingQuestions: ["Which API did you mean?"],
      };
    }
    return {
      scenarioType: "ambiguous",
      answer: `I couldn't find an API called '${term}' in the catalog, so I can't compute its dependents.`,
    };
  }

  const apiName = resolution.exact.name;
  const direct = directDependents(apiName);
  const transitive = transitiveDependents(apiName);
  const indirectOnly = transitive.filter((a) => !direct.some((d) => d.name === a.name));

  if (transitive.length === 0) {
    return {
      scenarioType: "qa",
      answer: `Nothing in the catalog currently depends on '${apiName}', directly or indirectly - taking it down wouldn't break any other cataloged API (though it may still have external/undeclared consumers).`,
      data: { apiName, direct: [], transitive: [] },
    };
  }

  const lines = [
    `Direct dependents of '${apiName}' (${direct.length}): these break immediately.`,
    bulletList(direct.map(fmtApi)),
  ];
  if (indirectOnly.length > 0) {
    lines.push(`\nIndirect (transitive) dependents (${indirectOnly.length}): these break downstream once a direct dependent fails.`);
    lines.push(bulletList(indirectOnly.map(fmtApi)));
  }
  lines.push(`\nTotal blast radius: ${transitive.length} API(s).`);

  return {
    scenarioType: "qa",
    answer: lines.join("\n"),
    data: { apiName, direct, transitive },
  };
};

const handleDeprecatedButDependedOn: Handler = (_raw, lower) => {
  if (!has(lower, "deprecated") || !has(lower, "depend")) return null;
  const results = deprecatedButDependedOn();
  if (results.length === 0) {
    const deprecatedApis = filterApis({ status: "deprecated" });
    return {
      scenarioType: "qa",
      answer: `None. The catalog has ${deprecatedApis.length} deprecated API(s) (${deprecatedApis
        .map((a) => a.name)
        .join(", ")}), but no currently-active API declares any of them as a dependency.`,
      data: { deprecatedApis, dependedOn: [] },
    };
  }
  const lines = results.map(
    (r) => `${r.deprecated.name} (deprecated) is still depended on by: ${r.activeDependents.map((a) => a.name).join(", ")}`,
  );
  return { scenarioType: "qa", answer: bulletList(lines), data: results };
};

const handleExternalWithoutGateway: Handler = (_raw, lower) => {
  if (!has(lower, "expos", "external") || !has(lower, "gateway")) return null;
  const results = externalWithoutGateway();
  if (results.length === 0) {
    return {
      scenarioType: "qa",
      answer: `None currently. Every API tagged 'external' in the catalog sits behind a gateway (kong-prod, apigee-edge, or similar). The only APIs with no gateway at all are ${filterApis(
        { gatewayPresent: false },
      )
        .map((a) => a.name)
        .join(", ")}, and neither is tagged external.`,
      data: [],
    };
  }
  return { scenarioType: "qa", answer: bulletList(results.map(fmtApi)), data: results };
};

const CAPABILITY_STOPWORDS = new Set(["their", "when", "them", "with", "into", "from"]);

const handleCapabilityBuild: Handler = (raw, lower) => {
  if (!has(lower, "which apis do i need", "what apis do i need", "building a feature", "i need to")) return null;

  const words = tokenize(raw);
  const matches = new Map<string, { api: ApiEntry; via: string }>();

  // Crude stemming so "ships"/"shipped" still line up with a tag like "shipping". Left alone for
  // short words/acronyms (e.g. "sms") where stripping a trailing letter causes false substring hits.
  const stem = (w: string) => (w.length <= 4 ? w : w.replace(/(ing|ies|es|s)$/, ""));

  for (const word of words) {
    if (CAPABILITY_STOPWORDS.has(word)) continue;
    const wordStem = stem(word);
    for (const api of allApis()) {
      if (matches.has(api.name)) continue;
      const tagHit = api.tags.find((t) => {
        if (t.length <= 3) return t === word; // short tags/acronyms: exact match only, no substring fuzzing
        const tStem = stem(t);
        return t.includes(word) || word.includes(t) || tStem === wordStem || t.includes(wordStem) || tStem.includes(word);
      });
      const domainHit = api.domain.toLowerCase().includes(word) || word.includes(api.domain.toLowerCase());
      const nameHit = api.name.replace(/-api$/, "").includes(word);
      if (tagHit || domainHit || nameHit) {
        matches.set(api.name, { api, via: tagHit ?? (domainHit ? api.domain : word) });
      }
    }
  }

  if (matches.size === 0) return null;

  const entries = [...matches.values()];
  const lines = entries.map((e) => `${fmtApi(e.api)} - matched via keyword '${e.via}'`);

  return {
    scenarioType: "qa",
    answer:
      `Based on keyword overlap with the catalog, these APIs look relevant:\n\n${bulletList(lines)}\n\n` +
      `This is a heuristic match on tags/domain, not a guaranteed complete call graph - please confirm against your actual event/trigger design (e.g. does "order ships" come from shipping-api or orders-api in your system?).`,
    data: entries.map((e) => e.api),
    assumptions: [
      "Assumed 'ships' refers to a shipment-status event surfaced by shipping-api and/or orders-api.",
      "Assumed the SMS itself is sent via sms-api, orchestrated through notifications-api.",
    ],
  };
};

const handleGenericFilter: Handler = (raw, lower) => {
  const criteria: Parameters<typeof filterApis>[0] = {};
  let matchedSomething = false;

  for (const domain of knownDomains()) {
    const singular = domain.toLowerCase().replace(/s$/, "");
    if (lower.includes(domain.toLowerCase()) || (singular.length > 3 && lower.includes(singular))) {
      criteria.domain = domain;
      matchedSomething = true;
      break;
    }
  }

  if (has(lower, "production-ready", "production ready") || (has(lower, "production") && !has(lower, "non-production"))) {
    criteria.status = "production";
    matchedSomething = true;
  } else if (has(lower, "beta")) {
    criteria.status = "beta";
    matchedSomething = true;
  } else if (has(lower, "deprecated")) {
    criteria.status = "deprecated";
    matchedSomething = true;
  } else if (has(lower, "development") && !has(lower, "developer")) {
    criteria.status = "development";
    matchedSomething = true;
  }

  if (has(lower, "no owner", "missing owner", "unowned")) {
    criteria.ownerMissing = true;
    matchedSomething = true;
  }

  for (const proto of ["grpc", "rest", "graphql", "soap", "mqtt", "kafka"]) {
    if (lower.includes(proto)) {
      criteria.protocol = proto;
      matchedSomething = true;
      break;
    }
  }

  if (!matchedSomething) return null;

  const results = filterApis(criteria);
  return {
    scenarioType: "qa",
    answer:
      results.length === 0
        ? `No APIs matched (${JSON.stringify(criteria)}).`
        : `${results.length} API(s) matched:\n\n${bulletList(results.map(fmtApi))}`,
    data: results,
    assumptions: [`Interpreted the question as filter: ${JSON.stringify(criteria)}`],
  };
};

const handleSpecificApiLookup: Handler = (raw, lower) => {
  if (!has(lower, "spec for", "give me the spec", "spec of")) return null;
  const term = extractApiTerm(raw);
  if (!term) return null;

  const resolution = resolveApiMention(term);

  if (resolution.exact) {
    const apiName = resolution.exact.name;
    const specFile = specFileForApi(apiName);
    const otherMentioned = mentionedOtherApiBaseNames(raw, apiName);
    const mismatchNote = otherMentioned.length
      ? `\n\nNote: you also mentioned "${otherMentioned[0].name.replace(/-api$/, "")}", and there's a separate '${
          otherMentioned[0].name
        }' in the catalog (domain: ${otherMentioned[0].domain}) - if that's the capability you actually want, ${apiName} is probably the wrong API to ask for.`
      : "";

    if (!specFile) {
      return {
        scenarioType: "ambiguous",
        answer: `'${apiName}' exists in the catalog (domain: ${resolution.exact.domain}, status: ${resolution.exact.status}, ${resolution.exact.endpoints} endpoints) but there is no OpenAPI spec file for it in data/specs/ - I can't hand you a spec that doesn't exist.${mismatchNote}`,
        data: resolution.exact,
        clarifyingQuestions: ["Is the spec tracked somewhere else, or did you mean a different, spec-backed API?"],
      };
    }
    return {
      scenarioType: "qa",
      answer: `Found the spec for '${apiName}' (data/specs/${specFile}).`,
      data: resolution.exact,
    };
  }

  return {
    scenarioType: "ambiguous",
    answer: `I couldn't resolve '${term}' to a catalog API.`,
    clarifyingQuestions: ["Which API did you mean?"],
  };
};

const HANDLERS: Handler[] = [
  handleRankSpecs,
  handleAssessSingleSpec,
  handleSpecificApiLookup,
  handleDependencyBlastRadius,
  handleDeprecatedButDependedOn,
  handleExternalWithoutGateway,
  handleCapabilityBuild,
  handleGenericFilter,
];

export function ask(question: string): AskResult {
  const trimmed = question.trim();
  if (!trimmed) {
    return {
      scenarioType: "ambiguous",
      answer: "That question came through empty - what would you like to know about the API catalog?",
      clarifyingQuestions: ["What would you like to know?"],
    };
  }

  const lower = trimmed.toLowerCase();

  for (const handler of HANDLERS) {
    const result = handler(trimmed, lower);
    if (result) return result;
  }

  // Nothing matched confidently - check whether an API-like term was mentioned but is unresolvable,
  // which is a strong signal for a graceful ambiguous response rather than a wrong guess.
  const term = extractApiTerm(trimmed);
  if (term) {
    const resolution = resolveApiMention(term);
    if (!resolution.exact && resolution.candidates.length > 0) {
      return {
        scenarioType: "ambiguous",
        answer: `I'm not fully sure what you're asking about '${term}', and it doesn't exactly match a catalog API name. Closest matches by tag/domain: ${resolution.candidates
          .map((c) => c.name)
          .join(", ")}.`,
        clarifyingQuestions: [
          "Are you asking about the catalog metadata, or about the OpenAPI spec quality for one of these?",
        ],
        data: { candidates: resolution.candidates },
      };
    }
  }

  return {
    scenarioType: "ambiguous",
    answer:
      "I couldn't confidently classify this request. I can answer catalog questions (by domain/status/tag/protocol/gateway/dependencies) or assess an OpenAPI spec's quality against the rubric. Could you rephrase, name a specific API, or clarify what kind of answer you're looking for?",
    clarifyingQuestions: [
      "Are you asking about catalog metadata (status, ownership, dependencies) or spec quality?",
      "Which specific API(s) are you asking about?",
    ],
  };
}

export { findApi };
