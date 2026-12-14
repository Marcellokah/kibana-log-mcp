import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, parseDotenv } from "../src/config.mjs";

const base = {
  KIBANA_BASE_URL: "https://kibana.example.com/",
  KIBANA_USERNAME: "reader",
  KIBANA_PASSWORD: "not-a-real-password",
};
const tmp = () => mkdtempSync(join(tmpdir(), "kibana-log-mcp-"));

test("parseDotenv handles quotes, export and comments", () => {
  assert.deepEqual(parseDotenv('# c\nA=1\nexport B="two"\nC=\'three\'\nnot a line\n'), { A: "1", B: "two", C: "three" });
});

test("missing credentials produce a clear error", () => {
  assert.throws(() => loadConfig({}), /Missing Kibana settings: KIBANA_BASE_URL, KIBANA_USERNAME, KIBANA_PASSWORD/);
});

test("single default environment from KIBANA_DEFAULT_INDEX; trailing slash trimmed", () => {
  const cfg = loadConfig({ ...base, KIBANA_DEFAULT_INDEX: "logs-*", KIBANA_DEFAULT_NAMESPACE: "my-namespace" });
  assert.equal(cfg.baseUrl, "https://kibana.example.com");
  assert.equal(cfg.defaultEnv, "default");
  assert.deepEqual(cfg.environments, { default: { index: "logs-*", namespace: "my-namespace" } });
});

test("no index configured is an error", () => {
  assert.throws(() => loadConfig({ ...base }), /No log index configured/);
});

test("KIBANA_ENVIRONMENTS defines arbitrary environment names; first is the default", () => {
  const cfg = loadConfig({
    ...base,
    KIBANA_ENVIRONMENTS: JSON.stringify({ staging: { index: "stg-*", namespace: "stg" }, prod: { index: "prd-*" } }),
  });
  assert.deepEqual(Object.keys(cfg.environments), ["staging", "prod"]);
  assert.equal(cfg.defaultEnv, "staging");
});

test("KIBANA_DEFAULT_ENV must exist", () => {
  const env = { ...base, KIBANA_ENVIRONMENTS: '{"a":{"index":"a-*"}}', KIBANA_DEFAULT_ENV: "b" };
  assert.throws(() => loadConfig(env), /Default environment 'b' is not defined/);
});

test("environment without index is rejected", () => {
  assert.throws(() => loadConfig({ ...base, KIBANA_ENVIRONMENTS: '{"a":{"namespace":"x"}}' }), /needs a non-empty "index"/);
});

test("config file supplies environments, defaultEnv and noiseFilter", () => {
  const dir = tmp();
  const file = join(dir, "config.json");
  writeFileSync(
    file,
    JSON.stringify({
      environments: { dev: { index: "dev-*" }, test: { index: "test-*" } },
      defaultEnv: "test",
      noiseFilter: { mustExists: [], mustNot: [] },
    }),
  );
  const cfg = loadConfig({ ...base, KIBANA_CONFIG_FILE: file });
  assert.equal(cfg.defaultEnv, "test");
  assert.deepEqual(cfg.noiseFilter, { mustExists: [], mustNot: [] });
});

test("dotenv file is read from KIBANA_ENV_FILE and never overrides the process env", () => {
  const dir = tmp();
  const file = join(dir, ".env");
  writeFileSync(file, "KIBANA_USERNAME=from-file\nKIBANA_PASSWORD=file-secret\nKIBANA_DEFAULT_INDEX=logs-*\n");
  const env = { KIBANA_BASE_URL: "https://kibana.example.com", KIBANA_USERNAME: "from-env", KIBANA_ENV_FILE: file };
  const cfg = loadConfig(env);
  assert.equal(cfg.username, "from-env");
  assert.equal(cfg.password, "file-secret");
});
