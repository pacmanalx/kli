import { McpHub, OAuthError, putMcpServer, removeMcpServer, type Core, type McpServerConfig } from "../core/index.ts";
import { ArgsError } from "./args.ts";
import { serverDetail, serverRows } from "./mcp-view.ts";
import { dim, green, red, useColor } from "./output.ts";
import { openInBrowser } from "./stackbuilder/server.ts";

const USAGE = "kli mcp [list] | get <name> | add <name> <command…|url> | remove <name> | login <name> | logout <name> | approve <name>";

/**
 * kli mcp add's words: the flags first, then the name, then the command and its arguments (after an optional --), or
 * the address of an http server. The flags are Claude Code's (claude mcp add), and Kli's own (--allow, --client-id…).
 */
export function parseAdd(words: string[]): { name: string; server: McpServerConfig } {
  const server: McpServerConfig = {};
  let transport: string | undefined;
  let i = 0;
  const value = (flag: string) => {
    const v = words[++i];
    if (v === undefined) throw new ArgsError(`${flag} needs a value`);
    return v;
  };
  for (; i < words.length && words[i]!.startsWith("-") && words[i] !== "--"; i++) {
    const flag = words[i]!;
    if (flag === "--transport" || flag === "-t") transport = value(flag);
    else if (flag === "--env" || flag === "-e") {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(value(flag));
      if (!m) throw new ArgsError("--env takes NAME=value");
      (server.env ??= {})[m[1]!] = m[2]!;
    } else if (flag === "--header" || flag === "-H") {
      const m = /^([^:]+):\s*(.*)$/s.exec(value(flag));
      if (!m) throw new ArgsError('--header takes "Name: value"');
      (server.headers ??= {})[m[1]!.trim()] = m[2]!;
    } else if (flag === "--allow") (server.allow ??= []).push(value(flag));
    else if (flag === "--client-id") (server.oauth ??= {}).clientId = value(flag);
    else if (flag === "--client-secret-env") (server.oauth ??= {}).clientSecretEnv = value(flag);
    else if (flag === "--scope") ((server.oauth ??= {}).scopes ??= []).push(value(flag));
    else if (flag === "--callback-port") {
      const port = Number(value(flag));
      if (!Number.isInteger(port)) throw new ArgsError("--callback-port takes a port");
      (server.oauth ??= {}).callbackPort = port;
    } else if (flag === "--scope-config" || flag === "-s") throw new ArgsError("Kli has one config (and a folder's .mcp.json): no --scope for where it goes");
    else throw new ArgsError(`unknown option for kli mcp add: ${flag}`);
  }
  const name = words[i++];
  if (!name || name === "--") throw new ArgsError("kli mcp add needs a name: kli mcp add rag -- uvx rag-mcp, or kli mcp add --transport http web https://example.com/mcp");
  if (words[i] === "--") i++;
  const rest = words.slice(i);
  if (!rest.length) throw new ArgsError(`kli mcp add ${name} needs the command that starts the server (kli mcp add ${name} -- npx some-mcp-server), or its address with --transport http`);
  if (transport !== undefined && transport !== "stdio" && transport !== "http")
    throw new ArgsError(transport === "sse" ? "the old SSE transport is not supported; most servers also answer --transport http, at their /mcp address" : "--transport is stdio or http");
  const http = transport === "http" || (transport === undefined && /^https?:\/\//.test(rest[0]!) && rest.length === 1);
  if (http) {
    if (rest.length > 1) throw new ArgsError("an http server takes only its address");
    if (server.env) throw new ArgsError("--env is for a server Kli starts (stdio); an http server takes --header");
    return { name, server: { type: "http", url: rest[0]!, ...server } };
  }
  if (server.headers || server.oauth) throw new ArgsError("--header and the OAuth flags are for an http server (--transport http)");
  return { name, server: { command: rest[0]!, ...(rest.length > 1 && { args: rest.slice(1) }), ...server } };
}

/** kli mcp: what to do with the MCP servers, in this folder (its .mcp.json counts). */
export async function mcpCommand(core: Core, words: string[], version: string): Promise<number> {
  // the words after the name of a server added are its own (its command may take --json)
  const [what = "list", ...rest] = words;
  const json = what !== "add" && rest.includes("--json");
  const color = useColor(process.stdout);
  const hub = () => new McpHub({ root: process.cwd(), version, ...(core.config.mcpServers && { servers: core.config.mcpServers }) });
  const one = (verb: string) => {
    const name = rest.find((w) => w !== "--json");
    if (!name) throw new ArgsError(`kli mcp ${verb} needs the name of a server (kli mcp lists them)`);
    return name;
  };

  switch (what) {
    case "list":
    case "get": {
      const h = hub();
      if (h.projectError) process.stderr.write(`kli: ${h.projectError}\n`);
      const name = what === "get" ? one("get") : undefined;
      if (!h.size) {
        console.log(json ? "[]" : 'no MCP servers: add one with kli mcp add, "mcpServers" in the config, or a .mcp.json in this folder');
        return 0;
      }
      h.start();
      await h.ready();
      const list = h.list().filter((s) => !name || s.name === name);
      await h.close();
      if (name && !list.length) throw new ArgsError(`there is no MCP server "${name}" (kli mcp lists them)`);
      // the names of what each has: its tools, its prompts, the addresses of its resources and their templates
      if (json) console.log(JSON.stringify(list.map((s) => ({ ...s, tools: s.tools.map((t) => t.name), prompts: s.prompts.map((p) => p.name), resources: s.resources.map((r) => r.uri), templates: s.templates.map((t) => t.uriTemplate) })), null, 2));
      else console.log((name ? serverDetail(list[0]!, color) : serverRows(list, color)).join("\n"));
      return 0;
    }
    case "add": {
      const { name, server } = parseAdd(rest);
      const had = !!core.config.mcpServers?.[name];
      core.change((c) => putMcpServer(c, name, server));
      console.log(`${green("✓", color)} ${had ? "replaced" : "added"} the MCP server ${name} in ${core.configPath}`);
      const literal = Object.values(server.headers ?? {}).some((v) => !v.includes("${")) || Object.values(server.env ?? {}).some((v) => /key|token|secret/i.test(v) && !v.includes("${"));
      if (literal) console.log(dim("  a key in --header or --env goes into the config as written; keep it in ~/.kli/.env and write ${NAME} instead", color));
      console.log(dim(`  kli mcp get ${name} connects to it and lists its tools`, color));
      return 0;
    }
    case "remove": {
      const name = one("remove");
      core.change((c) => removeMcpServer(c, name));
      console.log(`${green("✓", color)} removed the MCP server ${name} from ${core.configPath}`);
      return 0;
    }
    case "login": {
      const name = one("login");
      const h = hub();
      const controller = new AbortController();
      process.once("SIGINT", () => controller.abort());
      try {
        const s = await h.login(name, {
          signal: controller.signal,
          open: (url) => {
            const opened = openInBrowser(url);
            process.stderr.write(`${opened ? "the browser opened the sign-in" : "open this address to sign in"}: ${url}\n${dim("waiting for the browser to come back (Ctrl+C stops)…", useColor(process.stderr))}\n`);
          },
        });
        console.log(serverRows([s], color).join("\n"));
        return s.state === "connected" ? 0 : 1;
      } catch (e) {
        // what the sign-in ran into (the browser said no, Ctrl+C) is the answer, not a bug to show the stack of
        if (!(e instanceof OAuthError)) throw e;
        process.stderr.write(red(`kli: ${e.message}`, useColor(process.stderr)) + "\n");
        return controller.signal.aborted ? 130 : 1;
      } finally {
        await h.close();
      }
    }
    case "logout": {
      const name = one("logout");
      const h = hub();
      await h.logout(name);
      console.log(`${green("✓", color)} signed out of ${name}`);
      return 0;
    }
    case "approve": {
      const name = one("approve");
      const h = hub();
      const s = h.list().find((x) => x.name === name);
      if (!s || s.from !== "project") throw new ArgsError(`there is no server "${name}" in this folder's .mcp.json`);
      await h.approve(name);
      console.log(serverRows(h.list().filter((x) => x.name === name), color).join("\n"));
      await h.close();
      return 0;
    }
    default:
      throw new ArgsError(`kli mcp ${what}: unknown; ${USAGE} (to ask a model, quote the request: kli "mcp …")`);
  }
}
