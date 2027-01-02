import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { isMachine, resolveRef } from "./locations.ts";
import { CLI_PRESETS } from "./presets.ts";
import { sourceProblems } from "./sources/index.ts";
import { stackProblems } from "./stack.ts";
import { ConfigError, LOCATION_TYPES, type Config, type LocationConfig, type McpServerConfig, type MachineProvider, type SourceConfig, type StackConfig } from "./types.ts";

export const KLI_DIR = join(homedir(), ".kli");

/** Where to look for the config of a kli in `folder`, in order: $KLI_CONFIG, ./kli.json, ~/.kli/config.json. */
export function findConfig(folder = process.cwd()): string | undefined {
  const candidates = [process.env.KLI_CONFIG, join(folder, "kli.json"), join(KLI_DIR, "config.json")];
  return candidates.find((c): c is string => !!c && existsSync(c));
}

export function loadConfig(path: string): Config {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new ConfigError(`cannot read ${path}: ${(e as Error).message}`);
  }
  return validateConfig(raw, path);
}

const NAME = /^[a-z0-9][a-z0-9._-]*$/i;

/** Rejects the whole config if a location or provider is incomplete, or the model or the fallback name nothing. */
export function validateConfig(raw: unknown, source = "config"): Config {
  const c = raw as Config & { profiles?: unknown };
  if (!c || typeof c !== "object") throw new ConfigError(`${source}: expected a JSON object`);
  if (c.profiles || (!c.locations && (c as { providers?: unknown }).providers))
    throw new ConfigError(`${source}: this config is from before locations (profiles and providers); see kli.example.json`);
  const problems: string[] = [];
  if (!c.locations || typeof c.locations !== "object") problems.push('missing "locations"');

  for (const [name, l] of Object.entries(c.locations ?? {})) {
    if (!NAME.test(name)) problems.push(`location "${name}": use letters, digits, dot, dash or underscore`);
    if (!LOCATION_TYPES.includes(l.type)) {
      problems.push(`location "${name}": type "${(l as { type?: string }).type}" is not supported (${LOCATION_TYPES.join(", ")})`);
      continue;
    }
    if (l.type === "google" && !l.project) problems.push(`location "${name}": missing "project" (the GCP project)`);
    if (l.type === "api" && !l.url) problems.push(`location "${name}": missing "url"`);
    if (!isMachine(l)) continue;
    if (!l.providers || typeof l.providers !== "object") {
      problems.push(`location "${name}": missing "providers"`);
      continue;
    }
    for (const [key, p] of Object.entries(l.providers)) {
      const where = `${name}/${key}`;
      if (!NAME.test(key)) problems.push(`provider "${where}": use letters, digits, dot, dash or underscore`);
      if (p.type === "server") {
        if (!Number.isInteger(p.port) || p.port < 1 || p.port > 65535) problems.push(`provider "${where}": missing "port"`);
        if (p.tunnel && !l.host && !l.ssh) problems.push(`provider "${where}": a tunnel needs the location's "ssh"`);
        if (p.slots !== undefined && (!Number.isInteger(p.slots) || p.slots < 1)) problems.push(`provider "${where}": "slots" is how many requests it answers at once, a whole number from 1 (llama.cpp's --parallel)`);
      } else if (p.type === "cli") {
        if (!p.command) problems.push(`provider "${where}": missing "command"`);
        if (p.agentArgs !== undefined) {
          if (!Array.isArray(p.agentArgs) || p.agentArgs.some((a) => typeof a !== "string")) problems.push(`provider "${where}": "agentArgs" is a list of arguments, as ["--chrome"]`);
          else if (p.args) problems.push(`provider "${where}": "agentArgs" goes with the arguments Kli knows; a CLI with "args" of its own runs as they say, so put them there`);
          else if (p.command && !CLI_PRESETS[basename(p.command)]) problems.push(`provider "${where}": "agentArgs" is for a CLI Kli knows (${Object.keys(CLI_PRESETS).join(", ")}), which works as an agent`);
          else if (l.host || l.ssh) problems.push(`provider "${where}": "agentArgs" never goes: a CLI on another machine runs isolated`);
        }
      } else problems.push(`provider "${where}": type "${(p as { type?: string }).type}" is not supported (server, cli)`);
    }
  }
  // a list, as older configs have it, is the models of a fallback that does the work (what the list did)
  if (Array.isArray(c.fallback)) c.fallback = { models: c.fallback as unknown as string[] };
  const fallback = c.fallback;
  if (fallback !== undefined && (typeof fallback !== "object" || !Array.isArray(fallback.models) || fallback.models.some((m) => typeof m !== "string" || !m) || (fallback.effort !== undefined && typeof fallback.effort !== "boolean")))
    problems.push('"fallback" is { "models": ["location/provider/model", …], "effort": true }');
  else if (fallback && !fallback.models.length) delete c.fallback;
  if (!problems.length)
    for (const [role, ref] of [["model", c.model], ...(c.fallback?.models ?? []).map((f) => ["fallback", f])] as const) {
      if (!ref) continue;
      try {
        resolveRef(c, ref);
      } catch (e) {
        problems.push(`${role} "${ref}": ${(e as Error).message}`);
      }
    }
  // a node's model is checked when the stack runs: removing a location must not break the whole config
  if (c.stacks !== undefined && (typeof c.stacks !== "object" || Array.isArray(c.stacks))) problems.push('"stacks" is an object: name → { nodes }');
  else for (const [name, stack] of Object.entries(c.stacks ?? {})) problems.push(...(NAME.test(name) ? stackProblems(name, stack) : [`stack "${name}": use letters, digits, dot, dash or underscore`]));
  if (c.stack !== undefined && !c.stacks?.[c.stack]) problems.push(`stack "${c.stack}" is not one of the stacks`);
  if (c.triage !== undefined && c.triage !== false && (!c.triage || typeof c.triage !== "object" || typeof c.triage.model !== "string" || !c.triage.model)) problems.push('"triage" is { "model": "location/provider/model" }, or false to turn it off');
  else if (c.triage && !problems.length)
    try {
      resolveRef(c, c.triage.model);
    } catch (e) {
      problems.push(`triage model "${c.triage.model}": ${(e as Error).message}`);
    }
  if (c.trackmode !== undefined && typeof c.trackmode !== "boolean") problems.push('"trackmode" is true or false');
  problems.push(...sourceProblems(c.sources));
  problems.push(...entropyProblems(c.entropy));
  problems.push(...solverProblems(c.solvers));
  problems.push(...mcpProblems(c.mcpServers));
  if (problems.length) throw new ConfigError(`${source}:\n  - ${problems.join("\n  - ")}`);
  return c;
}

/** The solvers: a name each, and the command line that runs one. */
function solverProblems(solvers: Config["solvers"]): string[] {
  if (solvers === undefined) return [];
  if (typeof solvers !== "object" || solvers === null || Array.isArray(solvers)) return ['"solvers" is an object: name → { "command": "…" }'];
  return Object.entries(solvers).flatMap(([name, s]) => {
    if (!NAME.test(name)) return [`solver "${name}": use letters, digits, dot, dash or underscore`];
    if (!s || typeof s !== "object" || typeof s.command !== "string" || !s.command.trim()) return [`solver "${name}": "command" is the command line that runs it, as "python3 ~/solvers/horario.py"`];
    return [];
  });
}

const strings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string");
const stringMap = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "string");

/** What is wrong with an MCP server, as the config or a folder's .mcp.json writes it (Claude Code's form). */
export function mcpServerProblems(name: string, s: McpServerConfig): string[] {
  const where = `MCP server "${name}"`;
  if (!NAME.test(name)) return [`${where}: use letters, digits, dot, dash or underscore`];
  if (!s || typeof s !== "object" || Array.isArray(s)) return [`${where}: is an object, { "command": "…" } or { "type": "http", "url": "…" }`];
  const type = (s as { type?: unknown }).type;
  if (type === "sse") return [`${where}: the old SSE transport is not supported; most servers also answer Streamable HTTP, at their /mcp address: "type": "http"`];
  if (type !== undefined && type !== "stdio" && type !== "http") return [`${where}: "type" is stdio or http`];
  const http = type === "http" || (!s.command && !!s.url);
  const problems: string[] = [];
  if (http) {
    if (typeof s.url !== "string" || !/^(https?:\/\/|\$\{)/.test(s.url)) problems.push(`${where}: "url" is its address, as "https://example.com/mcp"`);
    if (s.headers !== undefined && !stringMap(s.headers)) problems.push(`${where}: "headers" is an object of texts, as { "Authorization": "Bearer \${TOKEN}" }`);
    if (s.command !== undefined || s.args !== undefined || s.env !== undefined) problems.push(`${where}: an http server has no "command", "args" or "env"`);
  } else {
    if (typeof s.command !== "string" || !s.command.trim()) problems.push(`${where}: "command" is what starts it, as "npx", with "args"; or "type": "http" and a "url"`);
    if (s.args !== undefined && !strings(s.args)) problems.push(`${where}: "args" is a list of texts`);
    if (s.env !== undefined && !stringMap(s.env)) problems.push(`${where}: "env" is an object of texts`);
    if (s.url !== undefined || s.headers !== undefined || s.oauth !== undefined) problems.push(`${where}: a server that runs on this machine (stdio) has no "url", "headers" or "oauth"`);
  }
  const o = s.oauth;
  if (o !== undefined) {
    if (!o || typeof o !== "object" || Array.isArray(o)) problems.push(`${where}: "oauth" is { "clientId": "…", "clientSecretEnv": "…", "scopes": […], "callbackPort": 8765 }`);
    else {
      if (o.clientId !== undefined && (typeof o.clientId !== "string" || !o.clientId)) problems.push(`${where}: "oauth.clientId" is the id of the OAuth client made for Kli`);
      if (o.clientSecretEnv !== undefined && (typeof o.clientSecretEnv !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(o.clientSecretEnv)))
        problems.push(`${where}: "oauth.clientSecretEnv" is the name of the variable that has the secret (in ~/.kli/.env), not the secret`);
      if (o.clientSecretEnv && !o.clientId) problems.push(`${where}: "oauth.clientSecretEnv" goes with "oauth.clientId"`);
      if (o.scopes !== undefined && !strings(o.scopes)) problems.push(`${where}: "oauth.scopes" is a list of texts`);
      if (o.callbackPort !== undefined && (!Number.isInteger(o.callbackPort) || o.callbackPort < 1 || o.callbackPort > 65535)) problems.push(`${where}: "oauth.callbackPort" is a port, from 1 to 65535`);
    }
  }
  if (s.allow !== undefined && !strings(s.allow)) problems.push(`${where}: "allow" is a list of its tools that run without asking, as ["search"] ("*": all)`);
  if (s.disabled !== undefined && typeof s.disabled !== "boolean") problems.push(`${where}: "disabled" is true or false`);
  return problems;
}

function mcpProblems(servers: Config["mcpServers"]): string[] {
  if (servers === undefined) return [];
  if (typeof servers !== "object" || servers === null || Array.isArray(servers)) return ['"mcpServers" is an object: name → { "command": "…" } or { "type": "http", "url": "…" }'];
  return Object.entries(servers).flatMap(([name, s]) => mcpServerProblems(name, s));
}

/** The sources of entropy: a name each, never "nist" nor "system" (built in), and the address of an rfentropy's API. */
function entropyProblems(entropy: Config["entropy"]): string[] {
  if (entropy === undefined) return [];
  if (typeof entropy !== "object" || entropy === null || Array.isArray(entropy)) return ['"entropy" is an object: name → { "url": "http://…:8787" }'];
  return Object.entries(entropy).flatMap(([name, e]) => {
    if (!NAME.test(name)) return [`entropy "${name}": use letters, digits, dot, dash or underscore`];
    if (name === "nist") return ['entropy "nist" is NIST\'s beacon, built in: give the source another name'];
    if (name === "system") return ['entropy "system" is this machine\'s generator, built in: give the source another name'];
    if (!e || typeof e !== "object" || typeof e.url !== "string" || !/^https?:\/\/[^\s/]+/.test(e.url)) return [`entropy "${name}": "url" is the address of its rfentropy's API, as "http://gpubox:8787"`];
    return [];
  });
}

/** Points the model and the fallback at a renamed location or provider, and drops the ones that went away. */
function follow(config: Config, from: string, to?: string): string[] {
  const changed: string[] = [];
  const move = (ref: string) => (ref === from || ref.startsWith(`${from}/`) ? (to ? to + ref.slice(from.length) : undefined) : ref);
  if (config.model) {
    const next = move(config.model);
    if (next !== config.model) changed.push(next ? `model → ${next}` : `model ${config.model} removed`);
    config.model = next;
    if (!next) delete config.model;
  }
  if (config.fallback) {
    const before = config.fallback.models;
    config.fallback.models = before.map(move).filter((r): r is string => !!r);
    if (config.fallback.models.length < before.length) changed.push(config.fallback.models.length ? "left the fallback" : "the fallback had no other model: nothing takes what fails");
    if (!config.fallback.models.length) delete config.fallback;
  }
  if (config.triage) {
    const next = move(config.triage.model);
    if (next !== config.triage.model) changed.push(next ? `triage → ${next}` : `triage model ${config.triage.model} removed: the model does the triage`);
    if (next) config.triage.model = next;
    else delete config.triage;
  }
  // a stack keeps its nodes when their model goes away (the stack says so when it runs); a rename follows
  for (const [name, stack] of Object.entries(config.stacks ?? {}))
    for (const [id, node] of Object.entries(stack.nodes)) {
      // a grounding node has no model
      if (node.model === undefined) continue;
      const next = move(node.model);
      if (next && next !== node.model) node.model = next;
      else if (!next) changed.push(`stack ${name}: node ${id} has no model now`);
      if (node.fallback) node.fallback = node.fallback.map(move).filter((r): r is string => !!r);
    }
  return changed;
}

/** Replaces `key` in a record by `name` (or adds it), keeping the order. */
function put<T>(record: Record<string, T>, name: string, value: T, previous?: string): Record<string, T> {
  const old = previous ?? name;
  const next = Object.fromEntries(Object.entries(record).map(([k, v]) => (k === old ? [name, value] : [k, v])));
  if (!(name in next)) next[name] = value;
  return next;
}

/** A copy of the config with the location added or replaced (renamed from `previous`, references included). */
export function putLocation(config: Config, name: string, location: LocationConfig, previous?: string): Config {
  if (config.locations[name] && name !== previous) throw new ConfigError(`location "${name}" already exists`);
  const next = structuredClone(config);
  next.locations = put(next.locations, name, location, previous);
  if (previous && previous !== name) follow(next, previous, name);
  return validateConfig(next);
}

/** A copy of the config without the location; the model and the fallback stop pointing at it. */
export function removeLocation(config: Config, name: string): { config: Config; changed: string[] } {
  if (!config.locations[name]) throw new ConfigError(`location "${name}" is not declared`);
  const next = structuredClone(config);
  delete next.locations[name];
  const changed = follow(next, name);
  return { config: validateConfig(next), changed };
}

/** A copy of the config with a machine's provider added or replaced (renamed from `previous`). */
export function putProvider(config: Config, location: string, name: string, provider: MachineProvider, previous?: string): Config {
  const l = config.locations[location];
  if (!l || !isMachine(l)) throw new ConfigError(`location "${location}" is not a machine`);
  if (l.providers[name] && name !== previous) throw new ConfigError(`${location} already has "${name}"`);
  const next = structuredClone(config);
  const m = next.locations[location] as typeof l;
  m.providers = put(m.providers, name, provider, previous);
  if (previous && previous !== name) follow(next, `${location}/${previous}`, `${location}/${name}`);
  return validateConfig(next);
}

/** A copy of the config without a machine's provider; the model and the fallback stop pointing at it. */
export function removeProvider(config: Config, location: string, name: string): { config: Config; changed: string[] } {
  const l = config.locations[location];
  if (!l || !isMachine(l) || !l.providers[name]) throw new ConfigError(`${location} has no provider "${name}"`);
  const next = structuredClone(config);
  delete (next.locations[location] as typeof l).providers[name];
  const changed = follow(next, `${location}/${name}`);
  return { config: validateConfig(next), changed };
}

/**
 * An rfentropy's address as a person types it, made whole: "http://gpubox:8787" stays; without the scheme, http goes
 * in front ("gpubox:8787"), and a bare host gets rfent serve's port ("gpubox" → "http://gpubox:8787").
 */
export function entropyUrl(text: string): string {
  const schemed = /^[a-z][a-z0-9+.-]*:\/\//i.test(text.trim());
  const typed = text.trim().replace(/\/+$/, "");
  const whole = schemed ? typed : `http://${typed}`;
  let url: URL;
  try {
    url = new URL(whole);
  } catch {
    throw new ConfigError(`"${text}" is not an address: give the rfentropy's API as http://gpubox:8787`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new ConfigError(`"${text}" is not an http address: give the rfentropy's API as http://gpubox:8787`);
  // the port as typed (":80" is http's own, which the URL drops), not as the URL keeps it
  const typedPort = /^[^/]*:\d+(\/|$)/.test(typed.replace(/^\[[^\]]*\]/, "x"));
  if (!schemed && !typedPort) url.port = "8787";
  return url.href.replace(/\/+$/, "");
}

/** The name a source of entropy takes from its address: "local" for this machine, else its host's first word ("gpubox"). */
export function entropyName(url: string): string {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host === "::1" || host === "0.0.0.0" || /^127\./.test(host)) return "local";
  return /^\d+(\.\d+){3}$/.test(host) || host.includes(":") ? host.replace(/[.:]/g, "-") : host.split(".")[0]!;
}

/** A copy of the config whose source of entropy `name` points at `url`, an rfentropy's API; no url = taken out. */
export function setEntropy(config: Config, name: string, url?: string): Config {
  const next = structuredClone(config);
  if (url) next.entropy = { ...next.entropy, [name]: { url } };
  else {
    if (!next.entropy?.[name]) {
      const names = Object.keys(next.entropy ?? {});
      throw new ConfigError(`there is no source of entropy "${name}"${names.length ? ` (there is ${names.join(", ")})` : ""}`);
    }
    delete next.entropy[name];
    if (!Object.keys(next.entropy).length) delete next.entropy;
  }
  return validateConfig(next);
}

/** A copy of the config in which the /tracker page opens with each session, or no more. */
export function setTrackmode(config: Config, on: boolean): Config {
  const next = structuredClone(config);
  if (on) next.trackmode = true;
  else delete next.trackmode;
  return validateConfig(next);
}

/** The model the person chose for the triage, if they chose one. */
export function chosenTriage(config: Config): string | undefined {
  return config.triage ? config.triage.model : undefined;
}

/** The model that does the triage: the one chosen for it, else the config's `model`; undefined when it is off. */
export function triageModel(config: Config): string | undefined {
  return config.triage === false ? undefined : (chosenTriage(config) ?? config.model);
}

/** A copy of the config whose triage model is `ref` (written in full); false = off, the stacks take every message; none = `model` does it. */
export function setTriage(config: Config, ref?: string | false): Config {
  const next = structuredClone(config);
  if (ref === false) next.triage = false;
  else if (ref) next.triage = { model: resolveRef(next, ref).ref };
  else delete next.triage;
  return validateConfig(next);
}

/**
 * A copy of the config with its fallback changed: `models` (written in full; an empty list = no fallback) and
 * `effort` (true = the fallback does the work that failed; false = it explains what failed and where). What is not
 * given stays.
 */
export function setFallback(config: Config, change: { models?: string[]; effort?: boolean }): Config {
  const next = structuredClone(config);
  const models = change.models?.map((ref) => resolveRef(next, ref).ref) ?? next.fallback?.models ?? [];
  if (!models.length) {
    if (change.effort !== undefined) throw new ConfigError("there is no fallback model: choose one first (/fallback <name>)");
    delete next.fallback;
    return validateConfig(next);
  }
  const effort = change.effort ?? next.fallback?.effort;
  next.fallback = { models: [...new Set(models)], ...(effort !== undefined && { effort }) };
  return validateConfig(next);
}

/** A copy of the config whose default model is `ref` (written in full: "location/provider/model"). */
export function setModel(config: Config, ref: string): Config {
  const next = structuredClone(config);
  next.model = resolveRef(next, ref).ref;
  return validateConfig(next);
}

/** A copy of the config whose stack is `name`; none = the model answers again. */
export function setStack(config: Config, name?: string): Config {
  const next = structuredClone(config);
  if (name) next.stack = name;
  else delete next.stack;
  return validateConfig(next);
}

/** A copy of the config with the stack added or replaced (renamed from `previous`: the stack that answers follows). */
export function putStack(config: Config, name: string, stack: StackConfig, previous?: string): Config {
  if (config.stacks?.[name] && name !== (previous ?? name)) throw new ConfigError(`stack "${name}" already exists`);
  const next = structuredClone(config);
  next.stacks = put(next.stacks ?? {}, name, structuredClone(stack), previous);
  if (previous && previous !== name && next.stack === previous) next.stack = name;
  return validateConfig(next);
}

/** A copy of the config without the stack; when it was the one answering, the model answers again. */
export function removeStack(config: Config, name: string): Config {
  if (!config.stacks?.[name]) throw new ConfigError(`stack "${name}" is not one of the stacks`);
  const next = structuredClone(config);
  delete next.stacks![name];
  if (!Object.keys(next.stacks!).length) delete next.stacks;
  if (next.stack === name) delete next.stack;
  return validateConfig(next);
}

/** A copy of the config with the data source added, replaced or renamed; the grounding nodes follow a rename. */
export function putSource(config: Config, name: string, source: SourceConfig, previous?: string): Config {
  if (config.sources?.[name] && name !== (previous ?? name)) throw new ConfigError(`source "${name}" already exists`);
  const next = structuredClone(config);
  next.sources = put(next.sources ?? {}, name, structuredClone(source), previous);
  if (previous && previous !== name)
    for (const stack of Object.values(next.stacks ?? {}))
      for (const node of Object.values(stack.nodes)) if (node.sources) node.sources = node.sources.map((s) => (s === previous ? name : s));
  return validateConfig(next);
}

/** A copy of the config without the data source; refused while a grounding node searches it. */
export function removeSource(config: Config, name: string): Config {
  if (!config.sources?.[name]) throw new ConfigError(`source "${name}" is not one of the sources`);
  const using = Object.entries(config.stacks ?? {}).flatMap(([s, stack]) => Object.entries(stack.nodes).filter(([, n]) => n.sources?.includes(name)).map(([id]) => `${s}/${id}`));
  if (using.length) throw new ConfigError(`source "${name}" is searched by ${using.join(", ")}: take it out of them first`);
  const next = structuredClone(config);
  delete next.sources![name];
  if (!Object.keys(next.sources!).length) delete next.sources;
  return validateConfig(next);
}

/** A copy of the config with this MCP server added, or put in the place of the one with its name. */
export function putMcpServer(config: Config, name: string, server: McpServerConfig): Config {
  const next = structuredClone(config);
  next.mcpServers = { ...next.mcpServers, [name]: server };
  return validateConfig(next);
}

/** A copy of the config without this MCP server. */
export function removeMcpServer(config: Config, name: string): Config {
  if (!config.mcpServers?.[name]) {
    const names = Object.keys(config.mcpServers ?? {});
    throw new ConfigError(`there is no MCP server "${name}" in the config${names.length ? ` (there is ${names.join(", ")})` : ""}`);
  }
  const next = structuredClone(config);
  delete next.mcpServers![name];
  if (!Object.keys(next.mcpServers!).length) delete next.mcpServers;
  return validateConfig(next);
}

/**
 * Writes the config back, keeping the previous version next to it (<path>.bak). To change one that is open, use
 * Core.change: it reads the file again first, so what another kli wrote stays.
 */
export function saveConfig(path: string, config: Config): void {
  validateConfig(config, path);
  if (existsSync(path)) copyFileSync(path, `${path}.bak`);
  // its own name: two klis saving at once do not write over each other's half
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(config, null, 2) + "\n");
  renameSync(tmp, path);
}
