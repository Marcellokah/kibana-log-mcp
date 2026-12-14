// Pure query-building and formatting helpers (no I/O, fully unit-tested).

/** Pino log levels. */
export const LEVEL_NAMES = { 10: "TRACE", 20: "DEBUG", 30: "INFO", 40: "WARN", 50: "ERROR", 60: "FATAL" };

/**
 * Default noise filter, applied when `preset` is not false.
 * Override it with "noiseFilter" in the config file or KIBANA_NOISE_FILTER_FILE.
 * Shape: { mustExists: string[], mustNot: object[] }  (Elasticsearch query clauses)
 */
export const DEFAULT_NOISE_FILTER = {
  mustExists: ["app.level"],
  mustNot: [
    { terms: { "app.path": ["/healthcheck", "/health", "/healthz", "/ready", "/readyz", "/live", "/livez", "/metrics"] } },
    { terms: { "app.msg": ["ping", "pong"] } },
  ],
};

export const MAX_SIZE = 200;
export const DEFAULT_SIZE = 25;
export const DEFAULT_FROM = "now-150s";

/**
 * Pick index + namespace for a tool call.
 * Explicit `index` / `namespace` arguments always beat the environment defaults.
 */
export function resolveEnv(args, cfg) {
  const name = args.env || cfg.defaultEnv;
  const conf = cfg.environments[name];
  if (!conf) {
    throw new Error(`Unknown env: '${name}'. Available: ${Object.keys(cfg.environments).join(", ")}`);
  }
  return {
    env: name,
    index: args.index || conf.index,
    namespace: args.namespace || conf.namespace,
  };
}

export function clampSize(size) {
  const n = Number.isFinite(size) ? Math.trunc(size) : DEFAULT_SIZE;
  return Math.min(Math.max(n || DEFAULT_SIZE, 1), MAX_SIZE);
}

/**
 * Build the bool query for `kibana_logs`.
 *
 * Why match_phrase and not term for the namespace: depending on the index
 * template, `kubernetes.namespace` may be mapped as `text` instead of `keyword`.
 * A `term` query against an analysed `text` field compares the raw value with the
 * analysed tokens (e.g. "my-app-dev" vs ["my", "app", "dev"]) and silently returns
 * 0 hits - no error. `match_phrase` works on both mappings and gives the same
 * result on a `keyword` field.
 */
export function buildLogQuery(a, noiseFilter = DEFAULT_NOISE_FILTER) {
  const filter = [];
  const must = [];
  const mustNot = [];

  if (a.namespace) filter.push({ match_phrase: { "kubernetes.namespace": a.namespace } });
  if (Array.isArray(a.tags) && a.tags.length) filter.push({ terms: { "app.tags": a.tags } });
  if (typeof a.minLevel === "number") filter.push({ range: { "app.level": { gte: a.minLevel } } });
  if (a.levelLabel) filter.push({ match_phrase: { "app.levelLabel": a.levelLabel } });

  // There is always a time window; the default mirrors a short "live tail" view.
  filter.push({ range: { "@timestamp": { gte: a.from || DEFAULT_FROM, lte: a.to || "now" } } });

  if (typeof a.query === "string" && a.query.trim()) {
    // Free text or Lucene syntax across all fields.
    must.push({ query_string: { query: a.query, lenient: true } });
  }

  if (a.preset !== false && noiseFilter) {
    for (const f of noiseFilter.mustExists || []) filter.push({ exists: { field: f } });
    mustNot.push(...(noiseFilter.mustNot || []));
  }

  const bool = { filter };
  if (must.length) bool.must = must;
  if (mustNot.length) bool.must_not = mustNot;
  return { bool };
}

/** Full search body for `kibana_logs`. */
export function buildLogSearchBody(a, { noiseFilter, subsystemLabel = "app.kubernetes.io/component" } = {}) {
  return {
    size: clampSize(a.size),
    sort: [{ "@timestamp": "desc" }],
    query: buildLogQuery(a, noiseFilter),
    _source: [
      "@timestamp",
      "app.level",
      "app.levelLabel",
      "app.msg",
      "app.tags",
      "kubernetes.namespace",
      `kubernetes.labels.${subsystemLabel}`,
      "message",
    ],
  };
}

/** Turn an ES response into compact one-line-per-hit text for the model. */
export function formatHits(rr, { subsystemLabel = "app.kubernetes.io/component" } = {}) {
  const rawTotal = rr?.hits?.total;
  const total = (typeof rawTotal === "object" ? rawTotal?.value : rawTotal) ?? 0;
  const lines = (rr?.hits?.hits || []).map((h) => {
    const s = h._source || {};
    const app = s.app && typeof s.app === "object" ? s.app : {};
    const lvl = app.levelLabel || LEVEL_NAMES[app.level] || app.level || "";
    const ns = s.kubernetes?.namespace || "";
    const sub = s.kubernetes?.labels?.[subsystemLabel] || "";
    const tags = Array.isArray(app.tags) ? `[${app.tags.join(",")}]` : "";
    const msg = app.msg ?? s.message ?? "";
    const text = typeof msg === "string" ? msg : JSON.stringify(msg);
    return [s["@timestamp"] || "", String(lvl).padEnd(5), `${ns}${sub ? "/" + sub : ""}`, tags, text]
      .filter((x, i) => i === 1 || x !== "")
      .join(" ");
  });
  return { total, text: `Total hits: ${total}\n\n` + (lines.join("\n") || "(no hits)") };
}
