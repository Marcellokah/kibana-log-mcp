import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildLogQuery,
  buildLogSearchBody,
  clampSize,
  formatHits,
  resolveEnv,
  DEFAULT_NOISE_FILTER,
} from "../src/query.mjs";

const cfg = {
  defaultEnv: "dev",
  environments: {
    dev: { index: "my-app-dev-*", namespace: "my-app-dev" },
    uat: { index: "my-app-uat-*", namespace: "my-app-uat" },
  },
};

const filterOf = (q) => q.bool.filter;

test("namespace uses match_phrase, never term (term on a text field silently returns 0 hits)", () => {
  const q = buildLogQuery({ namespace: "my-app-dev" });
  assert.deepEqual(filterOf(q)[0], { match_phrase: { "kubernetes.namespace": "my-app-dev" } });
  assert.ok(!JSON.stringify(q).includes('"term":{"kubernetes.namespace"'));
});

test("there is always a time window, defaulting to now-150s..now", () => {
  const q = buildLogQuery({}, null);
  assert.deepEqual(q, { bool: { filter: [{ range: { "@timestamp": { gte: "now-150s", lte: "now" } } }] } });
});

test("custom time window is passed through", () => {
  const q = buildLogQuery({ from: "now-1h", to: "now-5m" }, null);
  assert.deepEqual(filterOf(q).at(-1), { range: { "@timestamp": { gte: "now-1h", lte: "now-5m" } } });
});

test("free text goes into must as a lenient query_string; blank text is ignored", () => {
  assert.deepEqual(buildLogQuery({ query: "timeout AND orderId:42" }, null).bool.must, [
    { query_string: { query: "timeout AND orderId:42", lenient: true } },
  ]);
  assert.equal(buildLogQuery({ query: "   " }, null).bool.must, undefined);
});

test("level, label and tag filters", () => {
  const f = filterOf(buildLogQuery({ minLevel: 40, levelLabel: "ERROR", tags: ["db", "http"] }, null));
  assert.deepEqual(f.slice(0, 3), [
    { terms: { "app.tags": ["db", "http"] } },
    { range: { "app.level": { gte: 40 } } },
    { match_phrase: { "app.levelLabel": "ERROR" } },
  ]);
});

test("minLevel 0 is still applied (number check, not truthiness)", () => {
  const f = filterOf(buildLogQuery({ minLevel: 0 }, null));
  assert.deepEqual(f[0], { range: { "app.level": { gte: 0 } } });
});

test("empty tags array adds no filter", () => {
  assert.equal(filterOf(buildLogQuery({ tags: [] }, null)).length, 1);
});

test("noise filter is on by default and off with preset:false", () => {
  const on = buildLogQuery({});
  assert.deepEqual(on.bool.must_not, DEFAULT_NOISE_FILTER.mustNot);
  assert.ok(filterOf(on).some((c) => c.exists?.field === "app.level"));

  const off = buildLogQuery({ preset: false });
  assert.equal(off.bool.must_not, undefined);
  assert.ok(!filterOf(off).some((c) => c.exists));
});

test("a custom noise filter replaces the default", () => {
  const custom = { mustExists: ["svc"], mustNot: [{ match_phrase: { message: "noise" } }] };
  const q = buildLogQuery({}, custom);
  assert.deepEqual(q.bool.must_not, custom.mustNot);
  assert.ok(filterOf(q).some((c) => c.exists?.field === "svc"));
});

test("resolveEnv: default env, named env, explicit overrides, unknown env", () => {
  assert.deepEqual(resolveEnv({}, cfg), { env: "dev", index: "my-app-dev-*", namespace: "my-app-dev" });
  assert.deepEqual(resolveEnv({ env: "uat" }, cfg), { env: "uat", index: "my-app-uat-*", namespace: "my-app-uat" });
  assert.deepEqual(resolveEnv({ env: "uat", index: "x-*", namespace: "x" }, cfg), { env: "uat", index: "x-*", namespace: "x" });
  assert.throws(() => resolveEnv({ env: "prod" }, cfg), /Unknown env: 'prod'. Available: dev, uat/);
});

test("clampSize keeps size within 1..200 and defaults to 25", () => {
  assert.equal(clampSize(undefined), 25);
  assert.equal(clampSize(0), 25);
  assert.equal(clampSize(-5), 1);
  assert.equal(clampSize(1000), 200);
  assert.equal(clampSize(10.7), 10);
});

test("buildLogSearchBody sorts newest first and includes the subsystem label field", () => {
  const body = buildLogSearchBody({ size: 5 }, { subsystemLabel: "team" });
  assert.equal(body.size, 5);
  assert.deepEqual(body.sort, [{ "@timestamp": "desc" }]);
  assert.ok(body._source.includes("kubernetes.labels.team"));
});

test("formatHits renders one compact line per hit", () => {
  const rr = {
    hits: {
      total: { value: 2 },
      hits: [
        {
          _source: {
            "@timestamp": "2026-01-01T10:00:00Z",
            app: { level: 50, msg: "boom", tags: ["db"] },
            kubernetes: { namespace: "my-app-dev", labels: { "app.kubernetes.io/component": "api" } },
          },
        },
        { _source: { "@timestamp": "2026-01-01T09:59:00Z", message: "plain line" } },
      ],
    },
  };
  const { total, text } = formatHits(rr);
  assert.equal(total, 2);
  assert.equal(
    text,
    "Total hits: 2\n\n" +
      "2026-01-01T10:00:00Z ERROR my-app-dev/api [db] boom\n" +
      "2026-01-01T09:59:00Z       plain line",
  );
});

test("formatHits handles empty and legacy numeric totals", () => {
  assert.equal(formatHits({}).text, "Total hits: 0\n\n(no hits)");
  assert.equal(formatHits({ hits: { total: 7, hits: [] } }).total, 7);
});
