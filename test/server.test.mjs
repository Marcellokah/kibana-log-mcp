// Smoke test: start the real server.mjs over stdio and talk MCP to it.
// It points at an unreachable local URL; only initialize and tools/list are exercised.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const serverPath = fileURLToPath(new URL("../server.mjs", import.meta.url));

function rpc(child, msg) {
  child.stdin.write(JSON.stringify(msg) + "\n");
}

test("server starts, initializes and lists both tools", async () => {
  const child = spawn(process.execPath, [serverPath], {
    env: {
      PATH: process.env.PATH,
      KIBANA_BASE_URL: "http://127.0.0.1:9",
      KIBANA_USERNAME: "reader",
      KIBANA_PASSWORD: "not-a-real-password",
      KIBANA_ENVIRONMENTS: JSON.stringify({ dev: { index: "my-app-dev-*", namespace: "my-app-dev" } }),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buf = "";
  const responses = new Map();
  child.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.trim()) {
        const m = JSON.parse(line);
        if (m.id !== undefined) responses.set(m.id, m);
      }
    }
  });
  const waitFor = (id) =>
    new Promise((resolve, reject) => {
      const t0 = Date.now();
      const tick = () => {
        if (responses.has(id)) return resolve(responses.get(id));
        if (Date.now() - t0 > 10_000) return reject(new Error(`no response for id ${id}`));
        setTimeout(tick, 20);
      };
      tick();
    });

  try {
    rpc(child, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } },
    });
    const init = await waitFor(1);
    assert.equal(init.result.serverInfo.name, "kibana-log-mcp");
    rpc(child, { jsonrpc: "2.0", method: "notifications/initialized" });
    rpc(child, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    const list = await waitFor(2);
    assert.deepEqual(list.result.tools.map((t) => t.name).sort(), ["kibana_logs", "kibana_search"]);
  } finally {
    child.kill();
  }
});

test("server exits with a clear message when configuration is missing", async () => {
  const child = spawn(process.execPath, [serverPath], { env: { PATH: process.env.PATH }, stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  child.stderr.on("data", (d) => (err += d));
  const code = await new Promise((r) => child.on("close", r));
  assert.equal(code, 1);
  assert.match(err, /Missing Kibana settings/);
});
