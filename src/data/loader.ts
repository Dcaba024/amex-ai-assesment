import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { Catalog, Rubric, ScenarioFile } from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.resolve(__dirname, "../../data");
export const SPECS_DIR = path.join(DATA_DIR, "specs");

let catalogCache: Catalog | undefined;
let rubricCache: Rubric | undefined;
let scenariosCache: ScenarioFile | undefined;

export function loadCatalog(): Catalog {
  if (!catalogCache) {
    catalogCache = JSON.parse(readFileSync(path.join(DATA_DIR, "catalog.json"), "utf-8"));
  }
  return catalogCache!;
}

export function loadRubric(): Rubric {
  if (!rubricCache) {
    rubricCache = JSON.parse(readFileSync(path.join(DATA_DIR, "rubric.json"), "utf-8"));
  }
  return rubricCache!;
}

export function loadScenarios(): ScenarioFile {
  if (!scenariosCache) {
    scenariosCache = JSON.parse(readFileSync(path.join(DATA_DIR, "scenarios.json"), "utf-8"));
  }
  return scenariosCache!;
}

export function listSpecFiles(): string[] {
  return readdirSync(SPECS_DIR).filter((f) => f.endsWith(".yaml") || f.endsWith(".yml"));
}

/** API name (as used in catalog.json) -> spec filename, if one exists. */
export function specFileForApi(apiName: string): string | undefined {
  return listSpecFiles().find((f) => f.replace(/\.ya?ml$/, "") === apiName);
}

export function readSpecRaw(fileName: string): string {
  return readFileSync(path.join(SPECS_DIR, fileName), "utf-8");
}
