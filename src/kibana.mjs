// Minimal client for Kibana's internal async search endpoint (the one Discover uses).
//
// Why the internal API: a read-only Kibana role often has no Dev Tools console
// proxy and no API-key privilege, but Discover still works. Discover talks to
// /internal/search/ese with basic auth, so this client does the same.

export function kibanaHeaders(cfg) {
  return {
    Authorization: "Basic " + Buffer.from(`${cfg.username}:${cfg.password}`).toString("base64"),
    "kbn-xsrf": "true",
    "x-elastic-internal-origin": "Kibana",
    "elastic-api-version": "1",
    "Content-Type": "application/json",
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Run an ES search through Kibana and poll until the async search completes.
 * `fetchImpl` and `pollIntervalMs` are injectable for tests.
 */
export async function esSearch(cfg, index, body, { fetchImpl = fetch, timeoutMs = cfg.timeoutMs || 30000, pollIntervalMs = 600 } = {}) {
  const headers = kibanaHeaders(cfg);
  const start = Date.now();

  let resp = await fetchImpl(`${cfg.baseUrl}/internal/search/ese`, {
    method: "POST",
    headers,
    body: JSON.stringify({ params: { index, body } }),
  });
  let text = await resp.text();
  if (!resp.ok) throw new Error(`Kibana ${resp.status}: ${text.slice(0, 500)}`);
  let json = JSON.parse(text);

  while (json.isRunning && json.id) {
    if (Date.now() - start > timeoutMs) throw new Error(`Search timed out after ${timeoutMs} ms (still running).`);
    await sleep(pollIntervalMs);
    resp = await fetchImpl(`${cfg.baseUrl}/internal/search/ese/${encodeURIComponent(json.id)}`, {
      method: "POST",
      headers,
      body: "{}",
    });
    text = await resp.text();
    if (!resp.ok) throw new Error(`Kibana poll ${resp.status}: ${text.slice(0, 500)}`);
    json = JSON.parse(text);
  }
  return json.rawResponse || json;
}
