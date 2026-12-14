#!/usr/bin/env node
// kibana-log-mcp - MCP server (stdio) for searching logs through Kibana's Discover search API.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./src/config.mjs";
import { createServer } from "./src/tools.mjs";

let cfg;
try {
  cfg = loadConfig();
} catch (err) {
  console.error(`kibana-log-mcp: ${err.message}`);
  process.exit(1);
}

const server = createServer(cfg);
await server.connect(new StdioServerTransport());
// stdout is the MCP protocol channel; diagnostics go to stderr only.
console.error(`kibana-log-mcp running (stdio), environments: ${Object.keys(cfg.environments).join(", ")}`);
