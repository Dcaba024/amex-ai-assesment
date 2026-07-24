import type { ParsedOperation, ParsedSpec, JsonObj } from "./parser.js";
import { loadRubric } from "../data/loader.js";
import type { Severity } from "../data/types.js";

const SEVERITY_WEIGHT: Record<Severity, number> = { low: 1, medium: 2, high: 3 };

export interface RuleResult {
  ruleId: string;
  title: string;
  severity: Severity;
  weight: number;
  applicable: number;
  passed: number;
  passRate: number; // 1 when applicable === 0 (vacuously true)
  issues: string[];
}

export interface CategoryScore {
  id: string;
  name: string;
  score: number;
  rules: RuleResult[];
}

export interface SpecAssessment {
  apiName: string;
  score: number;
  categories: CategoryScore[];
  ruleResults: RuleResult[];
  topIssues: string[];
}

function rate(passed: number, applicable: number): number {
  return applicable === 0 ? 1 : passed / applicable;
}

function nonEmpty(s: unknown): s is string {
  return typeof s === "string" && s.trim().length > 0;
}

// ---- schema property walking -------------------------------------------------

interface PropertyRef {
  schemaPath: string;
  propName: string;
  propSchema: JsonObj;
}

function walkProperties(node: any, pathLabel: string, out: PropertyRef[], seen: Set<any>, depth = 0): void {
  if (!node || typeof node !== "object" || depth > 15 || seen.has(node)) return;
  seen.add(node);

  if (node.properties && typeof node.properties === "object") {
    for (const [propName, propSchema] of Object.entries<JsonObj>(node.properties)) {
      out.push({ schemaPath: pathLabel, propName, propSchema });
      walkProperties(propSchema, `${pathLabel}.${propName}`, out, seen, depth + 1);
    }
  }
  if (node.items) walkProperties(node.items, `${pathLabel}[]`, out, seen, depth + 1);
  for (const combiner of ["allOf", "oneOf", "anyOf"]) {
    if (Array.isArray(node[combiner])) {
      for (const sub of node[combiner]) walkProperties(sub, pathLabel, out, seen, depth + 1);
    }
  }
}

function collectAllProperties(spec: ParsedSpec): PropertyRef[] {
  const out: PropertyRef[] = [];
  const seen = new Set<any>();
  const schemas = spec.resolved.components?.schemas ?? {};
  for (const [name, schema] of Object.entries<JsonObj>(schemas)) {
    walkProperties(schema, name, out, seen);
  }
  return out;
}

// ---- individual rules ---------------------------------------------------------

function ruleDoc01(ops: ParsedOperation[]): { applicable: number; passed: number; issues: string[] } {
  const issues: string[] = [];
  let passed = 0;
  for (const op of ops) {
    const ok = nonEmpty(op.summary) && nonEmpty(op.description);
    if (ok) passed++;
    else issues.push(`${op.method} ${op.path} is missing a ${!nonEmpty(op.summary) ? "summary" : "description"}`);
  }
  return { applicable: ops.length, passed, issues };
}

function ruleDoc02(spec: ParsedSpec, ops: ParsedOperation[]): { applicable: number; passed: number; issues: string[] } {
  const issues: string[] = [];
  let applicable = 0;
  let passed = 0;

  for (const op of ops) {
    for (const param of op.parameters) {
      applicable++;
      if (nonEmpty(param.description)) passed++;
      else issues.push(`Parameter '${param.name}' on ${op.method} ${op.path} has no description`);
    }
  }

  const props = collectAllProperties(spec);
  for (const p of props) {
    applicable++;
    if (nonEmpty(p.propSchema?.description)) passed++;
    else issues.push(`Property '${p.propName}' on schema '${p.schemaPath}' has no description`);
  }

  return { applicable, passed, issues };
}

function hasExample(mediaTypeObj: JsonObj | undefined): boolean {
  if (!mediaTypeObj) return false;
  if (mediaTypeObj.example !== undefined) return true;
  if (mediaTypeObj.examples && Object.keys(mediaTypeObj.examples).length > 0) return true;
  if (mediaTypeObj.schema?.example !== undefined) return true;
  return false;
}

function ruleDoc03(ops: ParsedOperation[]): { applicable: number; passed: number; issues: string[] } {
  const issues: string[] = [];
  let applicable = 0;
  let passed = 0;

  for (const op of ops) {
    if (op.requestBody?.content) {
      for (const [mediaType, obj] of Object.entries<JsonObj>(op.requestBody.content)) {
        applicable++;
        if (hasExample(obj)) passed++;
        else issues.push(`Request body (${mediaType}) for ${op.method} ${op.path} has no example`);
      }
    }
    for (const [status, response] of Object.entries<JsonObj>(op.responses)) {
      if (!status.startsWith("2") || !response.content) continue;
      for (const [mediaType, obj] of Object.entries<JsonObj>(response.content)) {
        applicable++;
        if (hasExample(obj)) passed++;
        else issues.push(`${status} response (${mediaType}) for ${op.method} ${op.path} has no example`);
      }
    }
  }
  return { applicable, passed, issues };
}

function ruleSec01(spec: ParsedSpec): { applicable: number; passed: number; issues: string[] } {
  const schemes = spec.resolved.components?.securitySchemes ?? {};
  const hasSchemes = Object.keys(schemes).length > 0;
  return {
    applicable: 1,
    passed: hasSchemes ? 1 : 0,
    issues: hasSchemes ? [] : ["No components.securitySchemes defined anywhere in the spec"],
  };
}

function ruleSec02(spec: ParsedSpec, ops: ParsedOperation[]): { applicable: number; passed: number; issues: string[] } {
  const rootSecurity = spec.resolved.security;
  const issues: string[] = [];
  let passed = 0;

  for (const op of ops) {
    const effective = op.security !== undefined ? op.security : rootSecurity;
    // security: [] is the OpenAPI convention for "explicitly public" - treat as compliant.
    const covered = Array.isArray(effective);
    if (covered) passed++;
    else issues.push(`${op.method} ${op.path} has no security requirement (global or per-operation)`);
  }
  return { applicable: ops.length, passed, issues };
}

const SECRET_PATTERNS = [
  /sk_live_[a-zA-Z0-9]+/,
  /AKIA[0-9A-Z]{16}/,
  /Bearer [A-Za-z0-9._-]{25,}/,
  /-----BEGIN [A-Z ]+PRIVATE KEY-----/,
];

function findSecretsInText(text: string): string[] {
  const found: string[] = [];
  for (const re of SECRET_PATTERNS) {
    const m = text.match(re);
    if (m) found.push(m[0]);
  }
  return found;
}

function ruleSec03(spec: ParsedSpec, rawText: string): { applicable: number; passed: number; issues: string[] } {
  const issues: string[] = [];
  const servers: JsonObj[] = spec.resolved.servers ?? [];
  let applicable = 0;
  let passed = 0;

  for (const server of servers) {
    applicable++;
    if (typeof server.url === "string" && server.url.startsWith("https://")) passed++;
    else issues.push(`Server URL '${server.url}' does not use HTTPS`);
  }

  applicable++; // one "no secrets leaked" check for the whole document
  const secrets = findSecretsInText(rawText);
  if (secrets.length === 0) passed++;
  else issues.push(`Possible secret/credential-like value found in spec: ${secrets.join(", ")}`);

  return { applicable, passed, issues };
}

const VERB_SEGMENTS = new Set([
  "get",
  "list",
  "create",
  "update",
  "delete",
  "cancel",
  "send",
  "query",
  "earn",
  "redeem",
  "register",
  "login",
  "refresh",
  "adjust",
  "search",
]);

function ruleDes01(spec: ParsedSpec): { applicable: number; passed: number; issues: string[] } {
  const paths = Object.keys(spec.resolved.paths ?? {});
  const issues: string[] = [];
  let passed = 0;

  const usesUnderscore = paths.some((p) => p.includes("_"));
  const usesCamel = paths.some((p) => /[a-z][A-Z]/.test(p.replace(/\{[^}]+\}/g, "")));
  const mixedConvention = usesUnderscore && usesCamel;

  for (const p of paths) {
    const segments = p.split("/").filter((s) => s && !s.startsWith("{"));
    const reasons: string[] = [];
    if (p !== "/" && p.endsWith("/")) reasons.push("trailing slash");
    for (const seg of segments) {
      if (/[A-Z]/.test(seg)) reasons.push(`segment '${seg}' is not lowercase`);
      if (VERB_SEGMENTS.has(seg.toLowerCase().replace(/[^a-z]/g, ""))) reasons.push(`segment '${seg}' is a verb, not a resource noun`);
    }
    if (mixedConvention && (p.includes("_") || /[a-z][A-Z]/.test(p))) {
      reasons.push("mixes naming conventions with other paths in this spec (snake_case vs camelCase/hyphenated)");
    }
    if (reasons.length === 0) passed++;
    else issues.push(`Path '${p}': ${reasons.join("; ")}`);
  }

  return { applicable: paths.length, passed, issues };
}

function classifyCasing(name: string): "camel" | "snake" | "ambiguous" {
  if (name.includes("_")) return "snake";
  if (/[a-z][A-Z]/.test(name)) return "camel";
  return "ambiguous";
}

function ruleDes02(spec: ParsedSpec): { applicable: number; passed: number; issues: string[] } {
  const props = collectAllProperties(spec);
  const uniqueNames = [...new Set(props.map((p) => p.propName))];
  const classified = uniqueNames.map((n) => ({ name: n, kind: classifyCasing(n) }));

  const camelCount = classified.filter((c) => c.kind === "camel").length;
  const snakeCount = classified.filter((c) => c.kind === "snake").length;
  const dominant = camelCount >= snakeCount ? "camel" : "snake";

  const decisive = classified.filter((c) => c.kind !== "ambiguous");
  const passed = decisive.filter((c) => c.kind === dominant).length;
  const issues = decisive
    .filter((c) => c.kind !== dominant)
    .map((c) => `Property '${c.name}' breaks the spec's dominant ${dominant === "camel" ? "camelCase" : "snake_case"} convention`);

  return { applicable: decisive.length, passed, issues };
}

function ruleDes03(ops: ParsedOperation[]): { applicable: number; passed: number; issues: string[] } {
  const issues: string[] = [];
  const seen = new Map<string, number>();
  for (const op of ops) {
    if (op.operationId) seen.set(op.operationId, (seen.get(op.operationId) ?? 0) + 1);
  }

  let passed = 0;
  for (const op of ops) {
    if (!op.operationId) {
      issues.push(`${op.method} ${op.path} has no operationId`);
    } else if ((seen.get(op.operationId) ?? 0) > 1) {
      issues.push(`operationId '${op.operationId}' is used by more than one operation (e.g. ${op.method} ${op.path})`);
    } else {
      passed++;
    }
  }
  return { applicable: ops.length, passed, issues };
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function ruleCmp01(ops: ParsedOperation[]): { applicable: number; passed: number; issues: string[] } {
  const issues: string[] = [];
  let passed = 0;
  for (const op of ops) {
    const statuses = Object.keys(op.responses);
    const has4xx = statuses.some((s) => s.startsWith("4"));
    const has5xx = statuses.some((s) => s.startsWith("5"));
    const needsServerError = MUTATING.has(op.method);

    if (has4xx && (!needsServerError || has5xx)) {
      passed++;
    } else if (!has4xx) {
      issues.push(`${op.method} ${op.path} declares no 4xx error response`);
    } else {
      issues.push(`${op.method} ${op.path} is a mutating operation with no 5xx error response`);
    }
  }
  return { applicable: ops.length, passed, issues };
}

function ruleCmp02(ops: ParsedOperation[]): { applicable: number; passed: number; issues: string[] } {
  const issues: string[] = [];
  let applicable = 0;
  let passed = 0;
  for (const op of ops) {
    for (const [status, response] of Object.entries<JsonObj>(op.responses)) {
      if (!status.startsWith("2") || !response.content) continue;
      for (const [mediaType, obj] of Object.entries<JsonObj>(response.content)) {
        applicable++;
        const schema = obj?.schema;
        const typed = schema && typeof schema === "object" && Object.keys(schema).length > 0;
        if (typed) passed++;
        else issues.push(`${status} response (${mediaType}) for ${op.method} ${op.path} has no usable schema`);
      }
    }
  }
  return { applicable, passed, issues };
}

function ruleCmp03(spec: ParsedSpec): { applicable: number; passed: number; issues: string[] } {
  const info = spec.resolved.info ?? {};
  const checks: [boolean, string][] = [
    [nonEmpty(info.title), "info.title is missing"],
    [nonEmpty(info.version), "info.version is missing"],
    [!!info.contact && Object.keys(info.contact).length > 0, "info.contact is missing"],
    [Array.isArray(spec.resolved.servers) && spec.resolved.servers.length > 0, "servers[] is missing/empty"],
  ];
  const passed = checks.filter(([ok]) => ok).length;
  const issues = checks.filter(([ok]) => !ok).map(([, msg]) => msg);
  return { applicable: checks.length, passed, issues };
}

// ---- assembly ------------------------------------------------------------------

export function assessSpec(apiName: string, yamlText: string, spec: ParsedSpec): SpecAssessment {
  const rubric = loadRubric();
  const ops = spec.operations;

  const RESULTS: Record<string, { applicable: number; passed: number; issues: string[] }> = {
    "DOC-01": ruleDoc01(ops),
    "DOC-02": ruleDoc02(spec, ops),
    "DOC-03": ruleDoc03(ops),
    "SEC-01": ruleSec01(spec),
    "SEC-02": ruleSec02(spec, ops),
    "SEC-03": ruleSec03(spec, yamlText),
    "DES-01": ruleDes01(spec),
    "DES-02": ruleDes02(spec),
    "DES-03": ruleDes03(ops),
    "CMP-01": ruleCmp01(ops),
    "CMP-02": ruleCmp02(ops),
    "CMP-03": ruleCmp03(spec),
  };

  const categories: CategoryScore[] = rubric.categories.map((cat) => {
    const ruleResults: RuleResult[] = cat.rules.map((rule) => {
      const r = RESULTS[rule.id] ?? { applicable: 0, passed: 0, issues: [] };
      const weight = SEVERITY_WEIGHT[rule.severity];
      return {
        ruleId: rule.id,
        title: rule.title,
        severity: rule.severity,
        weight,
        applicable: r.applicable,
        passed: r.passed,
        passRate: rate(r.passed, r.applicable),
        issues: r.issues,
      };
    });
    const totalWeight = ruleResults.reduce((s, r) => s + r.weight, 0);
    const score = totalWeight === 0 ? 100 : Math.round((100 * ruleResults.reduce((s, r) => s + r.weight * r.passRate, 0)) / totalWeight);
    return { id: cat.id, name: cat.name, score, rules: ruleResults };
  });

  const allRules = categories.flatMap((c) => c.rules);
  const totalWeight = allRules.reduce((s, r) => s + r.weight, 0);
  const score = Math.round((100 * allRules.reduce((s, r) => s + r.weight * r.passRate, 0)) / totalWeight);

  const topIssues = allRules
    .filter((r) => r.passRate < 1)
    .sort((a, b) => b.weight * (1 - a.passRate) - a.weight * (1 - b.passRate) || b.weight - a.weight)
    .flatMap((r) => r.issues.slice(0, 3).map((issue) => `[${r.ruleId} ${r.severity}] ${issue}`))
    .slice(0, 10);

  return { apiName, score, categories, ruleResults: allRules, topIssues };
}
