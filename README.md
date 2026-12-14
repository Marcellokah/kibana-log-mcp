# kibana-log-mcp

An [MCP](https://modelcontextprotocol.io) server that lets an AI assistant (Claude Code, Claude Desktop, any MCP client) search your Kubernetes application logs through **Kibana** — using the same internal search endpoint that Kibana's Discover view uses.

Ask "what errors did the API log in the last 15 minutes?" and the assistant runs a filtered, noise-free log search instead of you clicking through Discover.

## Why it exists

**It works with a read-only Kibana user.** Many teams give developers a Kibana role that can use Discover but has no Dev Tools console proxy and cannot create API keys. The usual Elasticsearch MCP servers need one of those. Discover itself talks to `/internal/search/ese` with basic auth, so this server does the same: if you can see the logs in Discover, the assistant can too.

**It avoids a silent zero-hit trap.** The same field can be mapped differently in different indices. In one environment `kubernetes.namespace` was a `keyword`, in another it was an analysed `text` field. A `term` query on a `text` field compares the raw value (`my-app-dev`) with the analysed tokens (`my`, `app`, `dev`). It matches nothing and raises **no error**, so the assistant concludes "there are no logs". This server always filters the namespace (and level label) with `match_phrase`. That works on both mappings and gives the same result as `term` on a `keyword` field. The unit tests pin this behaviour.

**It cuts the noise.** An optional noise filter (on by default, configurable) drops health checks, pings and other chatter, so the default 25 hits are the interesting ones.

## Tools

| Tool | What it does |
| --- | --- |
| `kibana_logs` | Structured log search: environment, namespace, free text / Lucene query, minimum level, level label, tags and a time window (default `now-150s`..`now`). Returns one compact line per hit, newest first. |
| `kibana_search` | Raw Elasticsearch query DSL (`query`, `sort`, `aggs`, `_source`, ...) for anything `kibana_logs` can't express, such as aggregations. |

Example `kibana_logs` output:

```
Total hits: 2

2026-01-01T10:00:00Z ERROR my-app-dev/api [db] connection refused
2026-01-01T09:59:58Z WARN  my-app-dev/api [db] retrying (attempt 3)
```

The formatter expects [Pino](https://getpino.io)-style JSON logs under an `app` object (`app.level`, `app.msg`, `app.tags`) plus the Kubernetes metadata that Filebeat, Fluent Bit or Elastic Agent add. Other shapes still work through `kibana_search`, and the `message` field is used as a fallback.

## Install

Requires Node.js 22 or newer.

```bash
git clone https://github.com/Marcellokah/kibana-log-mcp.git
cd kibana-log-mcp
npm ci
```

## Configuration

Credentials and settings come from environment variables. Put them in your MCP client's `env` block, or in a private dotenv file that `KIBANA_ENV_FILE` points to. Variables already set in the process always win over the file.

| Variable | Required | Meaning |
| --- | --- | --- |
| `KIBANA_BASE_URL` | yes | e.g. `https://kibana.example.com` |
| `KIBANA_USERNAME` | yes | Kibana user (read-only is enough) |
| `KIBANA_PASSWORD` | yes | its password |
| `KIBANA_ENV_FILE` | no | path to a dotenv file holding the variables above (`~` is expanded) |
| `KIBANA_CONFIG_FILE` | no | JSON config with environments and noise filter, see [`examples/config.example.json`](examples/config.example.json) |
| `KIBANA_ENVIRONMENTS` | no | environments as a JSON string, e.g. `{"dev":{"index":"my-app-dev-*","namespace":"my-app-dev"}}` |
| `KIBANA_DEFAULT_INDEX` / `KIBANA_DEFAULT_NAMESPACE` | no | shortcut for a single environment called `default` |
| `KIBANA_DEFAULT_ENV` | no | which environment to use when the tool call names none (default: the first one) |
| `KIBANA_NOISE_FILTER_FILE` | no | JSON file `{ "mustExists": [...], "mustNot": [...] }` replacing the built-in noise filter |
| `KIBANA_SUBSYSTEM_LABEL` | no | Kubernetes label shown next to the namespace (default `app.kubernetes.io/component`) |
| `KIBANA_TIMEOUT_MS` | no | async search timeout, default 30000 |

Environment names are free-form (`dev`, `test`, `uat`, `staging`, ...). Each one maps to an index pattern and, optionally, a namespace. They appear as an `enum` in the tool schema, so the assistant knows which ones exist.

Keep the password out of the JSON config file: put it in the dotenv file (`chmod 600`) or in the client config.

### MCP client example

Claude Code (`.mcp.json`), Claude Desktop (`claude_desktop_config.json`) and most other clients use this shape:

```json
{
  "mcpServers": {
    "kibana-logs": {
      "command": "node",
      "args": ["/absolute/path/to/kibana-log-mcp/server.mjs"],
      "env": {
        "KIBANA_ENV_FILE": "~/.config/kibana-log-mcp/.env",
        "KIBANA_CONFIG_FILE": "~/.config/kibana-log-mcp/config.json"
      }
    }
  }
}
```

See [`.env.example`](.env.example) for the dotenv file.

## Development

```bash
npm test      # node:test unit tests: query building, config, polling client, stdio smoke test
npm run lint  # ESLint
```

The tests never touch the network: the Kibana client takes an injectable `fetch`, and the stdio smoke test points the server at an unreachable local port and only exercises `initialize` and `tools/list`.

## Limitations

- **It uses an internal Kibana API.** `/internal/search/ese` is what Discover uses, but Elastic does not document it or promise it is stable. A Kibana upgrade could break it; the error message then shows the HTTP status.
- **Basic auth only.** No API-key, SAML or OIDC login. If your Kibana sits behind SSO without a local user, this won't work.
- **Read-only by design.** It only searches. It cannot change saved objects or indices, and it needs no privileges beyond what Discover needs.
- **Results are truncated.** `kibana_logs` returns at most 200 hits, and `kibana_search` output is cut at 100 000 characters to protect the model's context. Use aggregations for counts.
- **The field layout is opinionated.** `kibana_logs` assumes Pino-style `app.*` fields. For other log schemas, use `kibana_search` or adapt `src/query.mjs`.

## License

[MIT](LICENSE)
