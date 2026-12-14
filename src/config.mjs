// Configuration loading for kibana-log-mcp.
//
// Everything comes from environment variables. Optionally a dotenv file
// (KIBANA_ENV_FILE) and a JSON config file (KIBANA_CONFIG_FILE) are read first;
// variables that are already set in the process environment always win.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

/** Expand a leading "~/" so paths in MCP client configs can stay portable. */
export function expandHome(p) {
  if (!p) return p;
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return resolve(homedir(), p.slice(2));
  return isAbsolute(p) ? p : resolve(p);
}

/** Parse dotenv text into a plain object (KEY=value, optional quotes, # comments). */
export function parseDotenv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[m[1]] = v;
  }
  return out;
}

/** Load a dotenv file into `env` without overriding keys that are already set. */
export function loadDotenv(file, env = process.env) {
  if (!file) return false;
  const path = expandHome(file);
  if (!existsSync(path)) return false;
  for (const [k, v] of Object.entries(parseDotenv(readFileSync(path, "utf8")))) {
    if (env[k] === undefined) env[k] = v;
  }
  return true;
}

function parseJson(text, what) {
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`Invalid JSON in ${what}: ${err.message}`, { cause: err });
  }
}

/**
 * Validate and normalise an environments map:
 *   { dev: { index: "my-app-dev-*", namespace: "my-app-dev" }, ... }
 */
export function normaliseEnvironments(envs) {
  if (!envs || typeof envs !== "object" || Array.isArray(envs)) {
    throw new Error("environments must be an object of { name: { index, namespace? } }");
  }
  const out = {};
  for (const [name, conf] of Object.entries(envs)) {
    if (!conf || typeof conf.index !== "string" || !conf.index) {
      throw new Error(`environment '${name}' needs a non-empty "index"`);
    }
    out[name] = { index: conf.index, namespace: conf.namespace || undefined };
  }
  if (!Object.keys(out).length) throw new Error("at least one environment is required");
  return out;
}

/**
 * Build the runtime config.
 *
 * Required: KIBANA_BASE_URL, KIBANA_USERNAME, KIBANA_PASSWORD.
 * Environments, in order of precedence:
 *   1. KIBANA_ENVIRONMENTS (JSON string)
 *   2. "environments" in KIBANA_CONFIG_FILE
 *   3. a single "default" environment from KIBANA_DEFAULT_INDEX / KIBANA_DEFAULT_NAMESPACE
 */
export function loadConfig(env = process.env) {
  loadDotenv(env.KIBANA_ENV_FILE, env);

  let fileCfg = {};
  if (env.KIBANA_CONFIG_FILE) {
    const path = expandHome(env.KIBANA_CONFIG_FILE);
    if (!existsSync(path)) throw new Error(`KIBANA_CONFIG_FILE not found: ${path}`);
    fileCfg = parseJson(readFileSync(path, "utf8"), path);
  }

  const cfg = {
    baseUrl: env.KIBANA_BASE_URL || fileCfg.baseUrl,
    username: env.KIBANA_USERNAME || fileCfg.username,
    password: env.KIBANA_PASSWORD,
  };
  const missing = ["KIBANA_BASE_URL", "KIBANA_USERNAME", "KIBANA_PASSWORD"].filter(
    (_, i) => ![cfg.baseUrl, cfg.username, cfg.password][i],
  );
  if (missing.length) {
    throw new Error(
      `Missing Kibana settings: ${missing.join(", ")}. ` +
        "Set them in the MCP client's env block or in the file named by KIBANA_ENV_FILE.",
    );
  }
  cfg.baseUrl = cfg.baseUrl.replace(/\/+$/, "");

  let environments;
  if (env.KIBANA_ENVIRONMENTS) {
    environments = parseJson(env.KIBANA_ENVIRONMENTS, "KIBANA_ENVIRONMENTS");
  } else if (fileCfg.environments) {
    environments = fileCfg.environments;
  } else if (env.KIBANA_DEFAULT_INDEX) {
    environments = {
      default: { index: env.KIBANA_DEFAULT_INDEX, namespace: env.KIBANA_DEFAULT_NAMESPACE },
    };
  } else {
    throw new Error(
      "No log index configured: set KIBANA_DEFAULT_INDEX, KIBANA_ENVIRONMENTS or a KIBANA_CONFIG_FILE with \"environments\".",
    );
  }
  cfg.environments = normaliseEnvironments(environments);

  cfg.defaultEnv = env.KIBANA_DEFAULT_ENV || fileCfg.defaultEnv || Object.keys(cfg.environments)[0];
  if (!cfg.environments[cfg.defaultEnv]) {
    throw new Error(
      `Default environment '${cfg.defaultEnv}' is not defined (have: ${Object.keys(cfg.environments).join(", ")})`,
    );
  }

  cfg.noiseFilter = fileCfg.noiseFilter;
  if (env.KIBANA_NOISE_FILTER_FILE) {
    const path = expandHome(env.KIBANA_NOISE_FILTER_FILE);
    cfg.noiseFilter = parseJson(readFileSync(path, "utf8"), path);
  }

  cfg.subsystemLabel = env.KIBANA_SUBSYSTEM_LABEL || fileCfg.subsystemLabel || "app.kubernetes.io/component";
  cfg.timeoutMs = Number(env.KIBANA_TIMEOUT_MS) || fileCfg.timeoutMs || 30000;
  return cfg;
}
