import { listSpecFiles, readSpecRaw, specFileForApi } from "../data/loader.js";
import { parseOpenApiYaml, type ParsedSpec } from "./parser.js";
import { assessSpec, type SpecAssessment } from "./rubric.js";

export interface LoadedSpec {
  apiName: string;
  fileName: string;
  raw: string;
  parsed: ParsedSpec;
}

let cache: Map<string, LoadedSpec> | undefined;

export function allLoadedSpecs(): LoadedSpec[] {
  if (!cache) {
    cache = new Map();
    for (const fileName of listSpecFiles()) {
      const apiName = fileName.replace(/\.ya?ml$/, "");
      const raw = readSpecRaw(fileName);
      const parsed = parseOpenApiYaml(raw);
      cache.set(apiName, { apiName, fileName, raw, parsed });
    }
  }
  return [...cache.values()];
}

export function getSpecForApi(apiName: string): LoadedSpec | undefined {
  allLoadedSpecs();
  const file = specFileForApi(apiName);
  if (!file) return undefined;
  return cache!.get(apiName);
}

export function assessApiSpec(apiName: string): SpecAssessment | undefined {
  const loaded = getSpecForApi(apiName);
  if (!loaded) return undefined;
  return assessSpec(apiName, loaded.raw, loaded.parsed);
}

export function assessAllSpecs(): SpecAssessment[] {
  return allLoadedSpecs()
    .map((s) => assessSpec(s.apiName, s.raw, s.parsed))
    .sort((a, b) => b.score - a.score);
}

export function apisWithSpecs(): string[] {
  return allLoadedSpecs().map((s) => s.apiName);
}
