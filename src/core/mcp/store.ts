import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { envFile } from "../secrets.ts";

/** An OAuth client: one made for the server by hand (in the config), or one the server registered for Kli. */
export interface OAuthClient {
  client_id: string;
  client_secret?: string;
  /** The redirect address it was registered with (a registered client only). */
  redirect_uri?: string;
  registered?: boolean;
}

export interface OAuthTokens {
  access_token: string;
  refresh_token?: string;
  /** When the access token ends (ms since 1970); none = the server did not say. */
  expires_at?: number;
  scope?: string;
}

/** A server's sign-in: where it signs in, the client, the tokens. */
export interface OAuthRecord {
  issuer: string;
  token_endpoint: string;
  /** The server, as the token is asked for it (RFC 8707). */
  resource: string;
  client?: OAuthClient;
  tokens?: OAuthTokens;
}

interface State {
  /** By folder: the servers of its .mcp.json the person said yes to (with what each was then), and no to. */
  projects?: Record<string, { approved?: Record<string, string>; declined?: string[] }>;
  /** By server address. */
  auth?: Record<string, OAuthRecord>;
}

/** What a server is, to know whether an approved one changed since (a different command asks again). */
export const serverHash = (server: unknown): string => createHash("sha256").update(JSON.stringify(server)).digest("hex").slice(0, 16);

/**
 * What Kli keeps of MCP between sessions, next to the keys (~/.kli/mcp-state.json, only its owner reads it): the
 * folders' approved servers and the sign-ins. Tokens change at each renewal, so they are not in .env.
 */
export class McpStore {
  constructor(readonly path = join(dirname(envFile()), "mcp-state.json")) {}

  private read(): State {
    if (!existsSync(this.path)) return {};
    try {
      return JSON.parse(readFileSync(this.path, "utf8")) as State;
    } catch {
      return {};
    }
  }

  private write(state: State): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.path);
  }

  private change(fn: (state: State) => void): void {
    const state = this.read();
    fn(state);
    this.write(state);
  }

  /** "yes" when the person approved this server as it is now; "no" when they declined it; undefined: never asked. */
  approval(root: string, name: string, server: unknown): "yes" | "no" | undefined {
    const p = this.read().projects?.[root];
    if (p?.approved?.[name] === serverHash(server)) return "yes";
    if (p?.declined?.includes(name)) return "no";
    return undefined;
  }

  approve(root: string, name: string, server: unknown): void {
    this.change((s) => {
      const p = ((s.projects ??= {})[root] ??= {});
      (p.approved ??= {})[name] = serverHash(server);
      p.declined = (p.declined ?? []).filter((n) => n !== name);
    });
  }

  decline(root: string, name: string): void {
    this.change((s) => {
      const p = ((s.projects ??= {})[root] ??= {});
      if (p.approved) delete p.approved[name];
      p.declined = [...new Set([...(p.declined ?? []), name])];
    });
  }

  auth(url: string): OAuthRecord | undefined {
    return this.read().auth?.[url];
  }

  setAuth(url: string, record: OAuthRecord | undefined): void {
    this.change((s) => {
      s.auth ??= {};
      if (record) s.auth[url] = record;
      else delete s.auth[url];
    });
  }
}
