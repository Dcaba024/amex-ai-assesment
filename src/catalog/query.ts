import type { ApiEntry } from "../data/types.js";
import { loadCatalog } from "../data/loader.js";

export function allApis(): ApiEntry[] {
  return loadCatalog().apis;
}

export function normalizeStatus(status: string): string {
  return status.trim().toLowerCase();
}

export function findApi(name: string): ApiEntry | undefined {
  return allApis().find((a) => a.name.toLowerCase() === name.toLowerCase());
}

export interface FilterCriteria {
  domain?: string;
  status?: string;
  tag?: string;
  protocol?: string;
  gatewayPresent?: boolean;
  gateway?: string;
  external?: boolean;
  nameContains?: string;
  ownerMissing?: boolean;
}

/** Generic compositional filter over the catalog. Every provided criterion is ANDed. */
export function filterApis(criteria: FilterCriteria): ApiEntry[] {
  return allApis().filter((api) => {
    if (criteria.domain && api.domain.toLowerCase() !== criteria.domain.toLowerCase()) return false;
    if (criteria.status && normalizeStatus(api.status) !== normalizeStatus(criteria.status)) return false;
    if (criteria.tag && !api.tags.some((t) => t.toLowerCase() === criteria.tag!.toLowerCase())) return false;
    if (criteria.protocol && api.protocol.toLowerCase() !== criteria.protocol.toLowerCase()) return false;
    if (criteria.gatewayPresent !== undefined) {
      const hasGateway = api.gateway !== null && api.gateway !== undefined;
      if (hasGateway !== criteria.gatewayPresent) return false;
    }
    if (criteria.gateway && api.gateway?.toLowerCase() !== criteria.gateway.toLowerCase()) return false;
    if (criteria.external !== undefined) {
      const isExternal = api.tags.some((t) => t.toLowerCase() === "external");
      if (isExternal !== criteria.external) return false;
    }
    if (criteria.nameContains && !api.name.toLowerCase().includes(criteria.nameContains.toLowerCase())) return false;
    if (criteria.ownerMissing !== undefined) {
      const missing = api.owner === null || api.owner === undefined;
      if (missing !== criteria.ownerMissing) return false;
    }
    return true;
  });
}

/** APIs that directly declare `name` as a dependency. */
export function directDependents(name: string): ApiEntry[] {
  return allApis().filter((a) => a.dependencies.includes(name));
}

/** Full transitive closure of dependents (everything that breaks, directly or indirectly, if `name` goes down). */
export function transitiveDependents(name: string): ApiEntry[] {
  const byName = new Map(allApis().map((a) => [a.name, a]));
  const visited = new Set<string>();
  const queue = [name];
  const result: ApiEntry[] = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const api of allApis()) {
      if (api.dependencies.includes(current) && !visited.has(api.name)) {
        visited.add(api.name);
        result.push(byName.get(api.name)!);
        queue.push(api.name);
      }
    }
  }
  return result;
}

/** Full transitive closure of dependencies (everything `name` needs, directly or indirectly). */
export function transitiveDependencies(name: string): ApiEntry[] {
  const byName = new Map(allApis().map((a) => [a.name, a]));
  const visited = new Set<string>();
  const queue = [...(byName.get(name)?.dependencies ?? [])];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);
    const api = byName.get(current);
    if (api) queue.push(...api.dependencies);
  }
  return [...visited].map((n) => byName.get(n)).filter((a): a is ApiEntry => !!a);
}

export function isDeprecated(api: ApiEntry): boolean {
  return normalizeStatus(api.status) === "deprecated";
}

/** Deprecated APIs that are still depended on by at least one non-deprecated ("active") API. */
export function deprecatedButDependedOn(): { deprecated: ApiEntry; activeDependents: ApiEntry[] }[] {
  return allApis()
    .filter(isDeprecated)
    .map((dep) => ({
      deprecated: dep,
      activeDependents: directDependents(dep.name).filter((a) => !isDeprecated(a)),
    }))
    .filter((entry) => entry.activeDependents.length > 0);
}

/** APIs tagged/named "external" but with no gateway in front of them. */
export function externalWithoutGateway(): ApiEntry[] {
  return filterApis({ external: true, gatewayPresent: false });
}

const KNOWN_DOMAINS = [...new Set(allApis().map((a) => a.domain))];
export function knownDomains(): string[] {
  return KNOWN_DOMAINS;
}

/**
 * Fuzzy-resolve a user-supplied term (e.g. "billing api", "search service") against catalog
 * API names first (exact, then substring), then falls back to tag/domain matches.
 * Returns exact match, a list of candidates, or neither (no match at all).
 */
export interface ResolveResult {
  exact?: ApiEntry;
  candidates: ApiEntry[];
  matchedVia: "name" | "name-substring" | "tag-or-domain" | "none";
}

export function resolveApiMention(term: string): ResolveResult {
  const cleaned = term
    .toLowerCase()
    .replace(/\bapi\b/g, "")
    .replace(/\bservice\b/g, "")
    .trim();

  const exact = allApis().find(
    (a) => a.name.toLowerCase() === term.toLowerCase() || a.name.toLowerCase() === `${cleaned}-api`,
  );
  if (exact) return { exact, candidates: [exact], matchedVia: "name" };

  const nameSubstring = allApis().filter(
    (a) => cleaned.length > 2 && a.name.toLowerCase().includes(cleaned.replace(/\s+/g, "-")),
  );
  if (nameSubstring.length > 0) {
    return {
      exact: nameSubstring.length === 1 ? nameSubstring[0] : undefined,
      candidates: nameSubstring,
      matchedVia: "name-substring",
    };
  }

  const words = cleaned.split(/\s+/).filter(Boolean);
  const tagOrDomain = allApis().filter(
    (a) =>
      words.some((w) => w.length > 3 && a.tags.some((t) => t.toLowerCase().length > 3 && (t.toLowerCase().includes(w) || w.includes(t.toLowerCase())))) ||
      words.some((w) => w.length > 3 && a.domain.toLowerCase().includes(w)),
  );
  if (tagOrDomain.length > 0) {
    return { candidates: tagOrDomain, matchedVia: "tag-or-domain" };
  }

  return { candidates: [], matchedVia: "none" };
}
