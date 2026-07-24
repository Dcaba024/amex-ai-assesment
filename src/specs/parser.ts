import { parse as parseYaml } from "yaml";

// The specs in this catalog only ever use internal refs like '#/components/schemas/Foo'.
// A tiny resolver is enough; no need for a full JSON-Schema/OpenAPI library.
export type JsonObj = Record<string, any>;

const MAX_DEPTH = 12;

export function resolveRefs(node: any, root: JsonObj, depth = 0): any {
  if (depth > MAX_DEPTH || node === null || node === undefined) return node;

  if (Array.isArray(node)) {
    return node.map((n) => resolveRefs(n, root, depth + 1));
  }

  if (typeof node === "object") {
    if (typeof node.$ref === "string" && node.$ref.startsWith("#/")) {
      const target = resolvePointer(node.$ref, root);
      // Merge sibling keys (rare in this dataset, but keep it correct) over the resolved target.
      const { $ref, ...siblings } = node;
      const resolvedTarget = resolveRefs(target, root, depth + 1);
      return { ...resolvedTarget, ...siblings };
    }
    const out: JsonObj = {};
    for (const [k, v] of Object.entries(node)) {
      out[k] = resolveRefs(v, root, depth + 1);
    }
    return out;
  }

  return node;
}

function resolvePointer(ref: string, root: JsonObj): any {
  const segments = ref
    .replace(/^#\//, "")
    .split("/")
    .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
  let cur: any = root;
  for (const seg of segments) {
    cur = cur?.[seg];
  }
  return cur ?? {};
}

export interface ParsedOperation {
  path: string;
  method: string;
  operationId?: string;
  summary?: string;
  description?: string;
  tags?: string[];
  parameters: JsonObj[];
  requestBody?: JsonObj;
  responses: Record<string, JsonObj>;
  security?: JsonObj[];
}

export interface ParsedSpec {
  raw: JsonObj;
  resolved: JsonObj;
  operations: ParsedOperation[];
}

const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

export function parseOpenApiYaml(yamlText: string): ParsedSpec {
  const raw = parseYaml(yamlText) as JsonObj;
  const resolved = resolveRefs(raw, raw);

  const operations: ParsedOperation[] = [];
  const paths = resolved.paths ?? {};
  for (const [pathKey, pathItem] of Object.entries<JsonObj>(paths)) {
    const pathLevelParams: JsonObj[] = pathItem.parameters ?? [];
    for (const method of HTTP_METHODS) {
      const op = pathItem[method];
      if (!op) continue;
      operations.push({
        path: pathKey,
        method: method.toUpperCase(),
        operationId: op.operationId,
        summary: op.summary,
        description: op.description,
        tags: op.tags,
        parameters: [...pathLevelParams, ...(op.parameters ?? [])],
        requestBody: op.requestBody,
        responses: op.responses ?? {},
        security: op.security,
      });
    }
  }

  return { raw, resolved, operations };
}
