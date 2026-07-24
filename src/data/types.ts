export interface ApiEntry {
  name: string;
  domain: string;
  status: string;
  tags: string[];
  endpoints: number;
  onboardedDate: string;
  owner: string | null;
  dependencies: string[];
  protocol: string;
  gateway: string | null;
}

export interface Catalog {
  apis: ApiEntry[];
}

export type Severity = "low" | "medium" | "high";

export interface RubricRule {
  id: string;
  title: string;
  severity: Severity;
  description: string;
  example: string;
}

export interface RubricCategory {
  id: string;
  name: string;
  rules: RubricRule[];
}

export interface Rubric {
  version: string;
  description: string;
  categories: RubricCategory[];
}

export interface Scenario {
  id: string;
  type: "qa" | "assess" | "ambiguous";
  prompt: string;
}

export interface ScenarioFile {
  version: string;
  description: string;
  types: Record<string, string>;
  scenarios: Scenario[];
}
