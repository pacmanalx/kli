/**
 * The link a kli in a terminal makes to this window, as Claude Code's CLI does with its extension (Kli's side is
 * src/core/editor.ts). The window listens on a socket of this machine, only for this user: the folder is the
 * user's alone (0700), and a kli must say the token written next to the socket before anything else. Each window
 * writes a file in ~/.kli/ide (KLI_IDE_DIR for tests) named by its process, with the socket, the token and its folders;
 * its terminals get that file in KLI_IDE. The messages are JSON-RPC 2.0 with a Content-Length header, as kli lsp's.
 * Nothing of VS Code here, so the tests run it against Kli's side; ide.ts gives it the editor (LinkHost).
 */
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

/** Kli's EDITOR_PROTOCOL: a kli that speaks another is refused when it greets. */
export const PROTOCOL = 1;
/** The selected text sent, at most: Kli cuts what goes to the model much shorter (SELECTION_MAX). */
export const SELECTION_SENT = 1_000_000;

export const ideDir = (env = process.env): string => env.KLI_IDE_DIR ?? join(homedir(), ".kli", "ide");

export interface Position {
  line: number;
  character: number;
}

export interface Selection {
  file?: string;
  text: string;
  from: Position;
  to: Position;
}

export interface Problem {
  line: number;
  character: number;
  severity: "error" | "warning" | "information" | "hint";
  message: string;
  source?: string;
  code?: string;
}

export interface FileProblems {
  file: string;
  problems: Problem[];
}

export interface DiffRequest {
  id: string;
  file: string;
  title: string;
  before: string;
  after: string;
}

/** What the window does for the link. `client` tells the kli apart (a window may have kli in two terminals). */
export interface LinkHost {
  editor: string;
  version: string;
  folders(): string[];
  selection(): Selection | undefined;
  /** "yes" or "no" when the person chose; "closed" when the diff was closed by Kli (closeDiff) or its kli left. */
  openDiff(client: number, diff: DiffRequest): Promise<"yes" | "no" | "closed">;
  closeDiff(client: number, id: string): void;
  /** The kli left: its diffs close. */
  left(client: number): void;
  diagnostics(file?: string): Promise<FileProblems[]>;
}

export const frame = (m: object): Buffer => {
  const body = Buffer.from(JSON.stringify(m), "utf8");
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body]);
};

/** Reads framed messages from what came, in any pieces. */
export function framed(onMessage: (m: Record<string, unknown>) => void): (chunk: Buffer) => void {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const head = buf.indexOf("\r\n\r\n");
      if (head < 0) return;
      const length = Number(/content-length:\s*(\d+)/i.exec(buf.subarray(0, head).toString("ascii"))?.[1]);
      if (!Number.isFinite(length)) {
        buf = buf.subarray(head + 4);
        continue;
      }
      if (buf.length < head + 4 + length) return;
      const body = buf.subarray(head + 4, head + 4 + length).toString("utf8");
      buf = buf.subarray(head + 4 + length);
      try {
        const m = JSON.parse(body);
        if (m && typeof m === "object") onMessage(m);
      } catch {}
    }
  };
}

/** A selection as it goes: a huge one is cut in the middle. */
export function sent(s: Selection | undefined): Selection | undefined {
  if (!s || s.text.length <= SELECTION_SENT) return s;
  const half = SELECTION_SENT / 2;
  return { ...s, text: `${s.text.slice(0, half)}\n… (${s.text.length - SELECTION_SENT} characters cut) …\n${s.text.slice(-half)}` };
}

/** The window's end of the link: the socket, the file that says where it is, and each kli that greeted with the token. */
export class LinkServer {
  readonly token = randomBytes(32).toString("hex");
  readonly lock: string;
  readonly socket: string;
  private server?: Server;
  private nextClient = 1;
  /** The kli that greeted, by number. */
  private readonly clients = new Map<number, Socket>();

  constructor(
    private readonly host: LinkHost,
    private readonly dir = ideDir(),
    private readonly pid = process.pid,
  ) {
    this.lock = join(dir, `${pid}.json`);
    this.socket = join(dir, `${pid}.sock`);
  }

  /** Listens, then writes the file (only this user reads it). */
  async start(): Promise<void> {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    chmodSync(this.dir, 0o700);
    // a socket left by a window of the same number that did not end well
    rmSync(this.socket, { force: true });
    const server = createServer((socket) => this.accept(socket));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.socket, () => {
        server.off("error", reject);
        resolve();
      });
    });
    chmodSync(this.socket, 0o600);
    this.server = server;
    this.writeLock();
  }

  /** The file again: the folders changed. */
  writeLock(): void {
    const about = { pid: this.pid, socket: this.socket, token: this.token, editor: this.host.editor, version: this.host.version, folders: this.host.folders(), protocol: PROTOCOL };
    writeFileSync(this.lock, JSON.stringify(about, null, 2) + "\n", { mode: 0o600 });
  }

  /** The selection changed: every kli linked hears it. */
  selectionChanged(): void {
    const params = sent(this.host.selection()) ?? null;
    for (const socket of this.clients.values()) socket.write(frame({ jsonrpc: "2.0", method: "selection", params }));
  }

  get linked(): number {
    return this.clients.size;
  }

  stop(): void {
    for (const s of this.clients.values()) s.destroy();
    this.clients.clear();
    this.server?.close();
    rmSync(this.lock, { force: true });
    rmSync(this.socket, { force: true });
  }

  private accept(socket: Socket): void {
    const client = this.nextClient++;
    let greeted = false;
    const reply = (id: unknown, result: unknown) => socket.write(frame({ jsonrpc: "2.0", id, result }));
    const fail = (id: unknown, message: string) => socket.write(frame({ jsonrpc: "2.0", id, error: { code: -32600, message } }));
    socket.on(
      "data",
      framed((m) => {
        const id = m.id;
        const p = (m.params ?? {}) as Record<string, unknown>;
        if (!greeted) {
          if (m.method !== "initialize" || p.token !== this.token) {
            fail(id, "the token is not this window's");
            socket.end();
            return;
          }
          if (p.protocol !== PROTOCOL) {
            fail(id, `this window speaks version ${PROTOCOL} of the link, and kli ${String(p.protocol)}: update Kli's extension, or Kli`);
            socket.end();
            return;
          }
          greeted = true;
          this.clients.set(client, socket);
          reply(id, { editor: this.host.editor, version: this.host.version, folders: this.host.folders(), selection: sent(this.host.selection()) ?? null });
          return;
        }
        switch (m.method) {
          case "openDiff":
            if (typeof p.id !== "string" || typeof p.file !== "string" || typeof p.after !== "string") return fail(id, "openDiff wants id, file and after");
            void this.host
              .openDiff(client, { id: p.id, file: p.file, title: String(p.title ?? p.file), before: String(p.before ?? ""), after: p.after })
              .then((answer) => !socket.destroyed && reply(id, { answer }), (e: Error) => !socket.destroyed && fail(id, e.message));
            return;
          case "closeDiff":
            if (typeof p.id === "string") this.host.closeDiff(client, p.id);
            return;
          case "diagnostics":
            void this.host.diagnostics(typeof p.file === "string" ? p.file : undefined).then(
              (files) => !socket.destroyed && reply(id, { files }),
              (e: Error) => !socket.destroyed && fail(id, e.message),
            );
            return;
          default:
            if (id !== undefined) fail(id, `unknown method: ${String(m.method)}`);
        }
      }),
    );
    const gone = () => {
      if (!this.clients.delete(client)) return;
      this.host.left(client);
    };
    socket.on("close", gone);
    socket.on("error", gone);
  }
}
