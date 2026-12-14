// End-to-end tool tests against a fake fetch (no network, no real Kibana).
import { test } from "node:test";
import assert from "node:assert/strict";
import { callTool, toolDefinitions } from "../src/tools.mjs";
import { esSearch } from "../src/kibana.mjs";

const cfg = {
  baseUrl: "https://kibana.example.com",
  username: "reader",
  password: "not-a-real-password",
  defaultEnv: "dev",
  environments: { dev: { index: "my-app-dev-*", namespace: "my-app-dev" } },
  subsystemLabel: "app.kubernetes.io/component",
};

function fakeFetch(responses) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    const r = responses.shift();
    return { ok: r.status === undefined || r.status < 400, status: r.status ?? 200, text: async () => JSON.stringify(r.body) };
  };
  return { impl, calls };
}

test("esSearch polls the async search until it finishes", async () => {
  const { impl, calls } = fakeFetch([
    { body: { id: "abc/1", isRunning: true } },
    { body: { id: "abc/1", isRunning: true } },
    { body: { isRunning: false, rawResponse: { hits: { total: { value: 0 }, hits: [] } } } },
  ]);
  const rr = await esSearch(cfg, "my-app-dev-*", { size: 1 }, { fetchImpl: impl, pollIntervalMs: 1 });
  assert.deepEqual(rr, { hits: { total: { value: 0 }, hits: [] } });
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, "https://kibana.example.com/internal/search/ese");
  assert.equal(calls[1].url, "https://kibana.example.com/internal/search/ese/abc%2F1");
  assert.equal(calls[0].init.headers["kbn-xsrf"], "true");
  assert.match(calls[0].init.headers.Authorization, /^Basic /);
});

test("esSearch surfaces HTTP errors", async () => {
  const { impl } = fakeFetch([{ status: 403, body: { message: "forbidden" } }]);
  await assert.rejects(esSearch(cfg, "x", {}, { fetchImpl: impl }), /Kibana 403/);
});

test("esSearch times out when the search never finishes", async () => {
  const { impl } = fakeFetch(Array.from({ length: 50 }, () => ({ body: { id: "q", isRunning: true } })));
  await assert.rejects(esSearch(cfg, "x", {}, { fetchImpl: impl, timeoutMs: 5, pollIntervalMs: 2 }), /timed out/);
});

test("kibana_logs sends the built query to the environment's index", async () => {
  const { impl, calls } = fakeFetch([
    {
      body: {
        rawResponse: {
          hits: { total: { value: 1 }, hits: [{ _source: { "@timestamp": "t", app: { level: 30, msg: "hello" } } }] },
        },
      },
    },
  ]);
  const res = await callTool(cfg, "kibana_logs", { query: "hello", size: 3 }, { fetchImpl: impl });
  assert.equal(res.isError, undefined);
  assert.match(res.content[0].text, /Total hits: 1/);
  const sent = JSON.parse(calls[0].init.body).params;
  assert.equal(sent.index, "my-app-dev-*");
  assert.equal(sent.body.size, 3);
  assert.deepEqual(sent.body.query.bool.filter[0], { match_phrase: { "kubernetes.namespace": "my-app-dev" } });
});

test("kibana_search requires a body object; unknown tool and env are errors", async () => {
  assert.match((await callTool(cfg, "kibana_search", {})).content[0].text, /'body'/);
  assert.match((await callTool(cfg, "nope", {})).content[0].text, /Unknown tool/);
  const res = await callTool(cfg, "kibana_logs", { env: "prod" });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /Unknown env/);
});

test("tool schema lists the configured environments", () => {
  const [logs] = toolDefinitions(cfg);
  assert.deepEqual(logs.inputSchema.properties.env.enum, ["dev"]);
});
