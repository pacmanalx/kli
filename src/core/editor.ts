import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { isAbsolute, join, relative, sep } from "node:path";
import { KLI_DIR } from "./config.ts";
import { cutMiddle } from "./jobs.ts";

/**
 * The editor a kli in its terminal talks to (VS Code, with Kli's extension), as Claude Code's CLI talks to its
 * extension: an edit Kli asks to make opens there as a diff, to accept or reject; the file open and the lines
 * selected go with the person's message; the editor's problems are a tool. The extension listens on a socket of this
 * machine and writes where, with a token, in a file of ~/.kli/ide (one per window, named by its process); the
 * terminals of that window get the file in KLI_IDE. The messages are JSON-RPC 2.0, each with a Content-Length
 * header, as kli lsp's: no dependency on either side.
 */
export const EDITOR_PROTOCOL = 1;

/** Where the editors write where they listen (KLI_IDE_DIR for tests). */
export const ideDir = (): string => process.env.KLI_IDE_DIR ?? join(KLI_DIR, "ide");

/** What an editor window wrote about itself. */
export interface EditorLock {
  /** The file it was read from. */
  file: string;
  pid: number;
  socket: string;
  token: string;
  /** "Visual Studio Code". */
  editor: string;
  version?: string;
  /** Its workspace folders, absolute. */
  folders: string[];
  protocol: number;
}

/** A place in a file, both counted from 0 (lines and UTF-16 characters, as the editor counts). */
export interface Position {
  line: number;
  character: number;
}

/** The text editor in front, and what is selected in it (text "" when nothing is). No file: none, or one not saved yet. */
export interface EditorSelection {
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

/** An edit to review: the file (absolute), what it has and what it would have. */
export interface ProposedFile {
  path: string;
  before: string;
  after: string;
}

/** The selected text that goes to the model, at most (the middle is cut, and it says so). */
export const SELECTION_MAX = 20_000;
/** How long the editor has to answer what is not a person's decision (the problems, the greeting). */
const ANSWER_MS = 10_000;

/** The editor's file, or undefined when it is not one of ours or not well formed. */
export function readLock(file: string): EditorLock | undefined {
  try {
    const j = JSON.parse(readFileSync(file, "utf8"));
    if (typeof j?.socket !== "string" || typeof j.token !== "string" || typeof j.pid !== "number") return;
    return { file, pid: j.pid, socket: j.socket, token: j.token, editor: String(j.editor ?? "the editor"), ...(j.version && { version: String(j.version) }), folders: Array.isArray(j.folders) ? j.folders.map(String) : [], protocol: Number(j.protocol) || 0 };
  } catch {
    return;
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/**
 * `path` from `folder` ("" for the folder itself) when it is inside, by the paths as given or as they really are
 * (/tmp is /private/tmp); undefined when it is not.
 */
export function inside(folder: string, path: string): string | undefined {
  for (const [f, p] of [[folder, path], [real(folder), real(path)]] as const) {
    const rel = relative(f, p);
    if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) return rel;
  }
}

/** Whether `path` is `folder` or inside it. */
export const within = (folder: string, path: string): boolean => inside(folder, path) !== undefined;

/** The editor windows running on this machine with a folder that holds `root`, the one with the nearest folder first. */
export function editorsFor(root: string, dir = ideDir()): EditorLock[] {
  if (!existsSync(dir)) return [];
  const found: { lock: EditorLock; depth: number }[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const lock = readLock(join(dir, name));
    if (!lock || !alive(lock.pid)) continue;
    const holding = lock.folders.filter((f) => within(f, root));
    if (holding.length) found.push({ lock, depth: Math.max(...holding.map((f) => f.split(sep).length)) });
  }
  return found.sort((a, b) => b.depth - a.depth).map((f) => f.lock);
}

/** Reads messages framed as the language server protocol frames them; `feed` takes what came, in any pieces. */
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
      } catch {} // not a message: the next one may be
    }
  };
}

export const frame = (m: object): Buffer => {
  const body = Buffer.from(JSON.stringify(m), "utf8");
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body]);
};

/** "lines 12-20", "line 7". */
export const linesOf = (s: EditorSelection): string => {
  const from = s.from.line + 1;
  // a selection that ends at the start of a line does not take that line
  const to = s.to.character === 0 && s.to.line > s.from.line ? s.to.line : s.to.line + 1;
  return from === to ? `line ${from}` : `lines ${from}-${to}`;
};

/** How many lines the selection takes, for the screen. */
export const selectedLines = (s: EditorSelection): number => (s.text ? s.text.replace(/\n$/, "").split("\n").length : 0);

/**
 * The connection to one editor window. The person's decisions (a diff) wait for as long as the person takes; the
 * rest has ANSWER_MS. When the editor goes away, what waited for it gets no answer, and `onClose` is called.
 */
export class EditorLink {
  name = "the editor";
  version?: string;
  folders: string[] = [];
  /** The text editor in front, as the editor last said. */
  selection?: EditorSelection;
  closed = false;
  /** The selection changed. */
  onChange?: () => void;
  /** The editor went away (or the link was closed). */
  onClose?: () => void;
  private nextId = 1;
  private readonly waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  private constructor(private readonly socket: Socket) {
    socket.on("data", framed((m) => this.received(m)));
    const gone = () => {
      if (this.closed) return;
      this.closed = true;
      for (const w of this.waiting.values()) w.reject(new Error(`${this.name} went away`));
      this.waiting.clear();
      this.onClose?.();
    };
    socket.on("close", gone);
    socket.on("error", gone);
  }

  /** Connects to the editor of `lock` and greets it with its token. Throws with why it could not. */
  static connect(lock: EditorLock, client: { version: string; root: string }): Promise<EditorLink> {
    if (lock.protocol !== EDITOR_PROTOCOL) return Promise.reject(new Error(`${lock.editor} speaks another version of the link (${lock.protocol}, Kli speaks ${EDITOR_PROTOCOL}): update Kli's extension, or Kli`));
    return new Promise((resolve, reject) => {
      const socket = createConnection(lock.socket);
      const failed = (e: Error) => reject(new Error(`could not reach ${lock.editor}: ${e.message}`));
      socket.once("error", failed);
      socket.once("connect", () => {
        socket.off("error", failed);
        const link = new EditorLink(socket);
        link
          .request<{ editor?: string; version?: string; folders?: string[]; selection?: EditorSelection }>("initialize", { protocol: EDITOR_PROTOCOL, token: lock.token, client: "kli", version: client.version, root: client.root })
          .then((r) => {
            link.name = r.editor ?? lock.editor;
            if (r.version) link.version = r.version;
            link.folders = r.folders ?? lock.folders;
            if (r.selection) link.selection = r.selection;
            resolve(link);
          })
          .catch((e: Error) => {
            link.close();
            reject(new Error(`${lock.editor} refused the link: ${e.message}`));
          });
      });
    });
  }

  private received(m: Record<string, unknown>): void {
    if (typeof m.id === "number" && ("result" in m || "error" in m)) {
      const w = this.waiting.get(m.id);
      if (!w) return;
      this.waiting.delete(m.id);
      const error = m.error as { message?: string } | undefined;
      if (error) w.reject(new Error(error.message ?? "failed"));
      else w.resolve(m.result);
      return;
    }
    if (m.method === "selection") {
      const p = m.params as EditorSelection | undefined;
      this.selection = p && typeof p.text === "string" && p.from && p.to ? p : undefined;
      this.onChange?.();
    }
  }

  private request<T>(method: string, params: object, ms?: number): Promise<T> {
    if (this.closed) return Promise.reject(new Error(`${this.name} went away`));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = ms === undefined ? undefined : setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`${this.name} did not answer in ${ms / 1000} s`));
      }, ms);
      this.waiting.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.socket.write(frame({ jsonrpc: "2.0", id, method, params }));
    });
  }

  private notify(method: string, params: object): void {
    if (!this.closed) this.socket.write(frame({ jsonrpc: "2.0", method, params }));
  }

  /**
   * Opens the edit in the editor as a diff, with Accept and Reject. "yes" or "no" when the person chose there;
   * undefined when the diff closed without a choice (the terminal answered: `signal`), or the editor went away.
   */
  async review(file: ProposedFile, title: string, signal: AbortSignal): Promise<"yes" | "no" | undefined> {
    if (this.closed || signal.aborted) return;
    const id = this.nextId;
    const done = this.request<{ answer?: string }>("openDiff", { id: `diff-${id}`, file: file.path, title, before: file.before, after: file.after });
    const close = () => this.notify("closeDiff", { id: `diff-${id}` });
    signal.addEventListener("abort", close, { once: true });
    try {
      const r = await done;
      return r?.answer === "yes" ? "yes" : r?.answer === "no" ? "no" : undefined;
    } catch {
      return;
    } finally {
      signal.removeEventListener("abort", close);
    }
  }

  /** The problems the editor shows: of one file, or of all it knows. */
  async diagnostics(file?: string): Promise<FileProblems[]> {
    const r = await this.request<{ files?: FileProblems[] }>("diagnostics", file ? { file } : {}, ANSWER_MS);
    return Array.isArray(r?.files) ? r.files : [];
  }

  /** What goes with the person's next message (editorContext). */
  context(root: string): { text: string; file: string; lines?: string } | undefined {
    return editorContext(this.name, this.selection, root);
  }

  close(): void {
    if (this.closed) return;
    this.socket.end();
    this.socket.destroy();
  }
}

/**
 * What goes to the model with the person's next message about the editor: the file in front, and the lines selected
 * in it. Only a file inside the working folder, where reading is free: one open from elsewhere (a key file, say)
 * says nothing.
 */
export function editorContext(name: string, selection: EditorSelection | undefined, root: string): { text: string; file: string; lines?: string } | undefined {
  const file = selection?.file && inside(root, selection.file);
  if (!selection || !file) return;
  if (!selection.text) return { file, text: `The person has ${file} open in ${name}. It may or may not be related to what they ask.` };
  const lines = linesOf(selection);
  const text = cutMiddle(selection.text, SELECTION_MAX);
  return {
    file,
    lines,
    text: `The person selected ${lines} of ${file} in ${name}:\n<selection file="${file}" ${lines.replace(/^lines? /, "lines=\"")}">\n${text}\n</selection>\nIt may or may not be related to what they ask.`,
  };
}
