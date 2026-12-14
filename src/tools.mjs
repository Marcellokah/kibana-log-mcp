// MCP tool definitions and the call handler, independent of the transport.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { esSearch } from "./kibana.mjs";
import { buildLogSearchBody, formatHits, resolveEnv, MAX_SIZE, DEFAULT_SIZE, DEFAULT_FROM } from "./query.mjs";

export const VERSION = "1.0.0";
const MAX_RAW_CHARS = 100_000;

function envHelp(cfg) {
  return Object.entries(cfg.environments)
    .map(([name, e]) => `'${name}'${name === cfg.defaultEnv ? " (default)" : ""} -> index ${e.index}${e.namespace ? `, namespace ${e.namespace}` : ""}`)
    .join("; ");
}

export function toolDefinitions(cfg) {
  const envNames = Object.keys(cfg.environments);
  const envProp = {
    type: "string",
    enum: envNames,
    description: `Environment: ${envHelp(cfg)}. Selects the index and default namespace.`,
  };
  return [
    {
      name: "kibana_logs",
      description:
        "Search Kubernetes application logs through Kibana's Discover search API. " +
        "Free text / Lucene query with namespace, level, tag and time-window filters. " +
        "Returns one compact line per hit, newest first.",
      inputSchema: {
        type: "object",
        properties: {
          env: envProp,
          namespace: { type: "string", description: "Override kubernetes.namespace (defaults to the environment's namespace)." },
          query: { type: "string", description: "Free text or Lucene query on all fields, e.g. 'timeout' or 'app.msg:\"compile\" AND orderId:12345'." },
          minLevel: { type: "number", description: "Minimum Pino level: 30=info 40=warn 50=error." },
          levelLabel: { type: "string", description: "Exact level label: TRACE/DEBUG/INFO/WARN/ERROR." },
          tags: { type: "array", items: { type: "string" }, description: "Filter on app.tags (any of)." },
          from: { type: "string", description: `Window start, e.g. 'now-15m', 'now-1h', '2026-01-31T08:00:00Z'. Default: ${DEFAULT_FROM}.` },
          to: { type: "string", description: "Window end. Default: now." },
          size: { type: "number", description: `Number of hits (1-${MAX_SIZE}). Default: ${DEFAULT_SIZE}.` },
          index: { type: "string", description: "Override the environment's index pattern." },
          preset: { type: "boolean", description: "Apply the noise filter (health checks, pings, ...). Default: true. false = raw, unfiltered." },
        },
      },
    },
    {
      name: "kibana_search",
      description:
        "Raw Elasticsearch search through Kibana. 'body' is a full ES query DSL object (query/sort/size/aggs/_source). " +
        "Use it when kibana_logs is not flexible enough, e.g. for aggregations. " +
        "Tip: if a field is mapped as `text`, a `term` query silently returns 0 hits - use `match_phrase` instead.",
      inputSchema: {
        type: "object",
        properties: {
          env: envProp,
          index: { type: "string", description: "Override the environment's index pattern." },
          body: { type: "object", description: "Full ES query DSL body." },
        },
        required: ["body"],
      },
    },
  ];
}

/** Execute one tool call. Returns an MCP CallTool result. */
export async function callTool(cfg, name, args = {}, { fetchImpl, pollIntervalMs } = {}) {
  const opts = { fetchImpl, pollIntervalMs };
  try {
    if (name === "kibana_logs") {
      const { index, namespace } = resolveEnv(args, cfg);
      const body = buildLogSearchBody({ ...args, namespace }, cfg);
      const rr = await esSearch(cfg, index, body, opts);
      return { content: [{ type: "text", text: formatHits(rr, cfg).text }] };
    }
    if (name === "kibana_search") {
      if (!args.body || typeof args.body !== "object" || Array.isArray(args.body)) {
        throw new Error("'body' (an ES query DSL object) is required.");
      }
      const { index } = resolveEnv(args, cfg);
      const rr = await esSearch(cfg, index, args.body, opts);
      return { content: [{ type: "text", text: JSON.stringify(rr, null, 2).slice(0, MAX_RAW_CHARS) }] };
    }
    throw new Error(`Unknown tool: ${name}`);
  } catch (err) {
    return { content: [{ type: "text", text: `ERROR: ${err.message}` }], isError: true };
  }
}

export function createServer(cfg, deps = {}) {
  const server = new Server({ name: "kibana-log-mcp", version: VERSION }, { capabilities: { tools: {} } });
  const tools = toolDefinitions(cfg);
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async (req) =>
    callTool(cfg, req.params.name, req.params.arguments || {}, deps),
  );
  return server;
}
