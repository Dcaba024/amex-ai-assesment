import Fastify from "fastify";
import { filterApis, findApi, transitiveDependents, directDependents } from "./catalog/query.js";
import { assessAllSpecs, assessApiSpec, apisWithSpecs } from "./specs/index.js";
import { ask } from "./nlp/ask.js";

const app = Fastify({ logger: true });

app.get("/health", async () => ({ status: "ok" }));

app.get("/apis", async (req) => {
  const q = req.query as Record<string, string>;
  return filterApis({
    domain: q.domain,
    status: q.status,
    tag: q.tag,
    protocol: q.protocol,
    gateway: q.gateway,
    gatewayPresent: q.gatewayPresent !== undefined ? q.gatewayPresent === "true" : undefined,
    external: q.external !== undefined ? q.external === "true" : undefined,
    nameContains: q.nameContains,
  });
});

app.get("/apis/:name", async (req, reply) => {
  const { name } = req.params as { name: string };
  const api = findApi(name);
  if (!api) return reply.code(404).send({ error: `No API named '${name}' in the catalog` });
  return api;
});

app.get("/apis/:name/dependents", async (req, reply) => {
  const { name } = req.params as { name: string };
  const { transitive } = req.query as { transitive?: string };
  if (!findApi(name)) return reply.code(404).send({ error: `No API named '${name}' in the catalog` });
  return transitive === "true" ? transitiveDependents(name) : directDependents(name);
});

app.get("/specs", async () => assessAllSpecs());

app.get("/specs/:name", async (req, reply) => {
  const { name } = req.params as { name: string };
  const assessment = assessApiSpec(name);
  if (!assessment) {
    return reply.code(404).send({
      error: `No OpenAPI spec on file for '${name}'`,
      apisWithSpecs: apisWithSpecs(),
    });
  }
  return assessment;
});

app.post("/ask", async (req, reply) => {
  const body = req.body as { question?: string };
  if (!body?.question) {
    return reply.code(400).send({ error: "Request body must include a 'question' string" });
  }
  return ask(body.question);
});

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "0.0.0.0";

app.listen({ port, host }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
