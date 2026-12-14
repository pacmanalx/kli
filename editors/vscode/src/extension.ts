/**
 * Kli runbooks in VS Code. The extension is thin on purpose, and the language lives in Kli: the grammar colors the
 * text, `kli lsp` gives the rest (the problems as you type, the hover, the completion, the definition, the last run's
 * measures above each line, the colors of what a model is asked), Run, Dry and Replay call kli run as a task, Open
 * builder shows kli runbookbuilder's page in a panel, opened again when VS Code is, and F5 debugs the runbook open with
 * kli dap (Ctrl+F5 runs it there, with no stops). And a kli in the window's terminal links to it (ide.ts): its edits
 * open here as diffs to accept, the selection goes with the message, and VS Code's problems are a tool. For that the
 * extension starts with VS Code; the language server waits for the first runbook.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import * as vscode from "vscode";
import { LanguageClient, TransportKind, type LanguageClientOptions, type ServerOptions } from "vscode-languageclient/node";
import { builderPage, frameAddress, readAddress, themeOf, type BuilderAddress, type BuilderState } from "./builder.ts";
import { argsOf, kliCommand, SESSION_ID, type KliRun } from "./command.ts";
import { IdeLink } from "./ide.ts";
// the language's own rule for what reads as a runbook: one engine, the core's (src/core/runbook/parser.ts)
import { looksLikeRunbook } from "../../../src/core/runbook/parser.ts";

let client: LanguageClient | undefined;

/** The runbook builders open: one panel and one kli runbookbuilder per folder; and the folders whose server is starting. */
const builders = new Map<string, { panel: vscode.WebviewPanel; server: ChildProcess }>();
const starting = new Set<string>();

/** The builder's panels: what VS Code keeps of them to open them again is the folder and the runbook (BuilderState). */
const PANEL = "kli.runbookBuilder";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  // the link for a kli in the terminal, as kli.ide says
  void new IdeLink(context).apply();
  context.subscriptions.push(
    vscode.commands.registerCommand("kli.runbook.run", (uri?: vscode.Uri) => run(uri, "run")),
    vscode.commands.registerCommand("kli.runbook.dry", (uri?: vscode.Uri) => run(uri, "dry")),
    vscode.commands.registerCommand("kli.runbook.replay", (uri?: vscode.Uri) => run(uri, "replay")),
    vscode.commands.registerCommand("kli.runbook.builder", (uri?: vscode.Uri) => openBuilder(uri)),
    vscode.commands.registerCommand("kli.runbook.debug", (uri?: vscode.Uri) => debug(uri)),
    // F5: kli dap, started in the runbook's folder; what it debugs comes from launch.json, or from the runbook open
    vscode.debug.registerDebugAdapterDescriptorFactory("kli", {
      createDebugAdapterDescriptor: (session) => new vscode.DebugAdapterExecutable(kliPath(), ["dap"], { cwd: session.configuration.cwd }),
    }),
    vscode.debug.registerDebugConfigurationProvider("kli", {
      resolveDebugConfiguration: (_folder, config) => resolveDebug(config),
      resolveDebugConfigurationWithSubstitutedVariables: (folder, config) => placeDebug(folder, config),
    }),
    // the Run and Debug view's list: the runbook open, with no launch.json
    vscode.debug.registerDebugConfigurationProvider(
      "kli",
      {
        provideDebugConfigurations: () => {
          const doc = vscode.window.activeTextEditor?.document;
          return doc?.languageId === "runbook" ? [{ type: "kli", request: "launch", name: `Debug ${basename(doc.uri.fsPath)}`, program: doc.uri.fsPath }] : [];
        },
      },
      vscode.DebugConfigurationProviderTriggerKind.Dynamic,
    ),
    // VS Code opened again with a builder's panel: its folder's server starts again, on the runbook it had
    vscode.window.registerWebviewPanelSerializer(PANEL, { deserializeWebviewPanel: (panel, state) => restoreBuilder(panel, state) }),
    // the page follows the editor's theme, as it changes
    vscode.window.onDidChangeActiveColorTheme((t) => {
      for (const b of builders.values()) void b.panel.webview.postMessage({ type: "kli-theme", theme: themeOf(t.kind) });
    }),
  );
  // a .rb that reads as a runbook is one, wherever it is (the ones in a runbooks/ folder come so by the manifest)
  context.subscriptions.push(
    vscode.workspace.onDidCloseTextDocument(noteClosed),
    vscode.workspace.onDidOpenTextDocument(claimRunbook),
  );
  vscode.workspace.textDocuments.forEach(claimRunbook);
  // kli lsp starts with the first runbook open: a window with none has no server
  if (vscode.workspace.textDocuments.some((d) => d.languageId === "runbook")) await startLanguage(context);
  else {
    const waiting = vscode.workspace.onDidOpenTextDocument((d) => {
      if (d.languageId !== "runbook") return;
      waiting.dispose();
      void startLanguage(context);
    });
    context.subscriptions.push(waiting);
  }
}

/**
 * A .rb is a runbook's file and Ruby's too (14/12/2026). VS Code gives .rb to Ruby: claiming the extension in the
 * manifest would take every Ruby file. So the ones in a runbooks/ folder come as runbooks by the manifest
 * (filenamePatterns), and any other .rb that reads as a runbook (looksLikeRunbook: a main() with a type of the
 * language) is made one as it opens. One the person gives back to Ruby (the language picker) stays Ruby until VS Code
 * closes it: a change of language closes and opens the document in the same turn, and that is how it is told.
 */
const givenBack = new Set<string>();
const justClosed = new Map<string, string>();

function noteClosed(doc: vscode.TextDocument): void {
  if (!doc.uri.fsPath.endsWith(".rb")) return;
  const key = doc.uri.toString();
  justClosed.set(key, doc.languageId);
  setTimeout(() => justClosed.delete(key), 0);
}

function claimRunbook(doc: vscode.TextDocument): void {
  if (doc.uri.scheme !== "file" || !doc.uri.fsPath.endsWith(".rb") || doc.languageId === "runbook") return;
  const key = doc.uri.toString();
  if (justClosed.get(key) === "runbook") givenBack.add(key);
  if (givenBack.has(key) || !looksLikeRunbook(doc.getText())) return;
  void vscode.languages.setTextDocumentLanguage(doc, "runbook");
}

/** kli lsp, for the runbooks: the problems as you type, the hover, the completion, the lenses, the colors. */
async function startLanguage(context: vscode.ExtensionContext): Promise<void> {
  if (client) return;
  const kli = kliPath();
  const server: ServerOptions = { command: kli, args: ["lsp"], transport: TransportKind.stdio };
  const watcher = vscode.workspace.createFileSystemWatcher("**/{*.runbook,*.rb,SKILL.md}");
  context.subscriptions.push(watcher);
  const options: LanguageClientOptions = {
    documentSelector: [{ scheme: "file", language: "runbook" }],
    // an included runbook or a skill that changes on the disk changes the problems of the runbooks that use it
    synchronize: { fileEvents: watcher },
  };
  client = new LanguageClient("kli", "Kli runbooks", server, options);
  try {
    await client.start();
  } catch (e) {
    // the language client may reject with no message at all (a binary that is not there): then it says only what failed
    const why = e instanceof Error && e.message ? ` (${e.message})` : typeof e === "string" && e ? ` (${e})` : "";
    void vscode.window.showErrorMessage(`Kli: "${kli} lsp" did not start${why}. Install Kli, or set kli.path to the kli binary.`);
  }
}

const kliPath = () => vscode.workspace.getConfiguration("kli").get<string>("path") || "kli";

/** main's arguments, asked as Run asks them; undefined when the person gave up. */
async function askArguments(title: string): Promise<string[] | undefined> {
  const given = await vscode.window.showInputBox({ title, prompt: "main's arguments, as on the command line (name=value …), or nothing", placeHolder: "quem=Ana" });
  return given === undefined ? undefined : argsOf(given);
}

/** Debug runbook: kli dap on the runbook open (or the one clicked), with main's arguments asked first. */
async function debug(uri: vscode.Uri | undefined): Promise<void> {
  const doc = uri ? await vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document;
  if (!doc || doc.languageId !== "runbook") {
    void vscode.window.showWarningMessage("Kli: open a runbook (.runbook or .rb) first");
    return;
  }
  const args = await askArguments("Kli: Debug runbook");
  if (!args) return;
  await vscode.debug.startDebugging(vscode.workspace.getWorkspaceFolder(doc.uri), { type: "kli", request: "launch", name: `Debug ${basename(doc.uri.fsPath)}`, program: doc.uri.fsPath, args });
}

/**
 * F5 with no launch.json gives an empty configuration: it becomes the runbook open, with main's arguments asked as Run
 * asks them. A configuration of launch.json goes as it is.
 */
async function resolveDebug(config: vscode.DebugConfiguration): Promise<vscode.DebugConfiguration | undefined> {
  if (config.type || config.request || config.name) return config;
  const doc = vscode.window.activeTextEditor?.document;
  if (doc?.languageId !== "runbook") {
    void vscode.window.showWarningMessage("Kli: open a runbook (.runbook or .rb) to debug it, or add a configuration of type kli to launch.json");
    return undefined;
  }
  const args = await askArguments("Kli: Debug runbook");
  if (!args) return undefined;
  return { ...config, type: "kli", request: "launch", name: `Debug ${basename(doc.uri.fsPath)}`, program: doc.uri.fsPath, args };
}

/**
 * With the variables in place (${file}): the runbook saved (kli dap reads it from the disk), the folder it works in
 * (its workspace folder, as Run's), and the permission mode of the settings when the configuration gives none.
 */
async function placeDebug(folder: vscode.WorkspaceFolder | undefined, config: vscode.DebugConfiguration): Promise<vscode.DebugConfiguration | undefined> {
  if (typeof config.program !== "string" || !config.program) {
    void vscode.window.showWarningMessage("Kli: the debug configuration needs program, the runbook's path");
    return undefined;
  }
  const program = vscode.Uri.file(config.program);
  const open = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === program.fsPath);
  if (open?.isDirty) await open.save();
  return {
    ...config,
    cwd: config.cwd || (vscode.workspace.getWorkspaceFolder(program) ?? folder)?.uri.fsPath || dirname(program.fsPath),
    permissionMode: config.permissionMode || (vscode.workspace.getConfiguration("kli").get<string>("runbook.permissionMode") ?? "default"),
  };
}

export function deactivate(): Promise<void> | undefined {
  for (const b of builders.values()) b.server.kill();
  return client?.stop();
}

/**
 * Run, Dry or Replay: kli run as a task, from the runbook's workspace folder (the folder kli run works in and asks
 * about), the file saved first. Run asks for main's arguments, as they go on the command line; Replay, for the run to
 * follow: its last one (Enter), or the one in a session, by its id. A replay takes main's arguments from that run.
 */
async function run(uri: vscode.Uri | undefined, mode: KliRun["mode"]): Promise<void> {
  const doc = uri ? await vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document;
  if (!doc || doc.languageId !== "runbook") {
    void vscode.window.showWarningMessage("Kli: open a runbook (.runbook or .rb) first");
    return;
  }
  if (doc.isDirty) await doc.save();
  const config = vscode.workspace.getConfiguration("kli");
  let args = "";
  let session: string | undefined;
  if (mode === "run") {
    const given = await vscode.window.showInputBox({ title: "Kli: Run runbook", prompt: "main's arguments, as on the command line (name=value …), or nothing", placeHolder: "quem=Ana" });
    if (given === undefined) return;
    args = given.trim();
  }
  if (mode === "replay") {
    const given = await vscode.window.showInputBox({
      title: "Kli: Replay runbook",
      prompt: "the run to follow: Enter for this runbook's last run, or a session's id (kli sessions lists them)",
      placeHolder: "20261206-143512-a1b2",
      validateInput: (v) => (!v.trim() || SESSION_ID.test(v.trim()) ? undefined : "a session's id, as kli sessions lists it: 20261206-143512-a1b2"),
    });
    if (given === undefined) return;
    session = given.trim() || undefined;
  }
  const folder = vscode.workspace.getWorkspaceFolder(doc.uri)?.uri.fsPath ?? dirname(doc.uri.fsPath);
  const file = relative(folder, doc.uri.fsPath);
  const command = kliCommand({ kli: config.get<string>("path") || "kli", file, mode, args, permissionMode: config.get<string>("runbook.permissionMode") ?? "default", ...(session && { session }) });
  // a task, and not text typed into a terminal: typed text joins what is left on the prompt, and two Runs once became
  // one line ("kli run 'ola.runbook'cd …"), which went to a model as a prompt (03/12/2026). A task has a terminal of
  // its own, cleared, in the folder, and says how kli ended.
  const scope = vscode.workspace.getWorkspaceFolder(doc.uri) ?? vscode.TaskScope.Workspace;
  const definition = { type: "kli", file, dry: mode === "dry", ...(mode === "replay" && { replay: session ?? "" }) };
  const task = new vscode.Task(definition, scope, `${mode} ${file}`, "kli", new vscode.ShellExecution(command, { cwd: folder }));
  task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, panel: vscode.TaskPanelKind.Shared, clear: true, focus: true, echo: true, showReuseMessage: false };
  await vscode.tasks.executeTask(task);
}

/**
 * Open builder: the runbook builder in a panel, for the runbook's folder (its workspace folder), with the runbook open
 * in it, saved first. The folder's panel is reused: another runbook of the folder opens in it, as a click in its list
 * would (asking first when the page has changes not saved).
 */
async function openBuilder(uri: vscode.Uri | undefined): Promise<void> {
  const doc = uri?.scheme === "file" ? await vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document;
  const runbook = doc?.languageId === "runbook" && doc.uri.scheme === "file" ? doc : undefined;
  if (runbook?.isDirty) await runbook.save();
  const folder = runbook
    ? (vscode.workspace.getWorkspaceFolder(runbook.uri)?.uri.fsPath ?? dirname(runbook.uri.fsPath))
    : (vscode.workspace.workspaceFolders?.length === 1 ? vscode.workspace.workspaceFolders[0] : await vscode.window.showWorkspaceFolderPick({ placeHolder: "the folder of the runbooks" }))?.uri.fsPath;
  if (!folder) {
    void vscode.window.showWarningMessage("Kli: open a folder or a runbook (.runbook or .rb) first");
    return;
  }
  const file = runbook ? relative(folder, runbook.uri.fsPath) : undefined;
  const open = builders.get(folder);
  if (open) {
    open.panel.reveal();
    if (file) void open.panel.webview.postMessage({ type: "kli-open", path: file });
    return;
  }
  if (starting.has(folder)) return;
  const started = await serve(folder);
  if (!started) return;
  const panel = vscode.window.createWebviewPanel(PANEL, `Runbook builder · ${basename(folder)}`, vscode.ViewColumn.Active, {
    enableScripts: true,
    // the page keeps what is not saved while its tab is hidden
    retainContextWhenHidden: true,
    localResourceRoots: [],
  });
  await showBuilder(panel, folder, file, started);
}

/**
 * A builder's panel that VS Code opens again (a window reloaded, VS Code started again): the folder's server starts
 * again, and the page opens the runbook it had. A panel of a folder that is gone, or that already has its panel, closes.
 */
async function restoreBuilder(panel: vscode.WebviewPanel, state: unknown): Promise<void> {
  const kept = state as Partial<BuilderState> | undefined;
  const folder = typeof kept?.folder === "string" ? kept.folder : undefined;
  if (!folder || !existsSync(folder) || builders.has(folder) || starting.has(folder)) return panel.dispose();
  panel.webview.options = { enableScripts: true, localResourceRoots: [] };
  const started = await serve(folder);
  if (!started) return panel.dispose();
  const file = typeof kept?.file === "string" && existsSync(join(folder, kept.file)) ? kept.file : undefined;
  await showBuilder(panel, folder, file, started);
}

/** The folder's kli runbookbuilder, or nothing and the reason on screen. */
async function serve(folder: string): Promise<{ server: ChildProcess; address: BuilderAddress } | undefined> {
  starting.add(folder);
  try {
    return await startBuilder(vscode.workspace.getConfiguration("kli").get<string>("path") || "kli", folder);
  } catch (e) {
    void vscode.window.showErrorMessage(`Kli: the runbook builder did not start: ${(e as Error).message}`);
    return undefined;
  } finally {
    starting.delete(folder);
  }
}

/** The page in the panel, served by the folder's server, which lives as long as the panel. */
async function showBuilder(panel: vscode.WebviewPanel, folder: string, file: string | undefined, { server, address }: { server: ChildProcess; address: BuilderAddress }): Promise<void> {
  builders.set(folder, { panel, server });
  let closing = false;
  panel.onDidDispose(() => {
    closing = true;
    builders.delete(folder);
    server.kill();
  });
  server.once("exit", (code) => {
    if (closing) return;
    void vscode.window.showErrorMessage(`Kli: the runbook builder of ${basename(folder)} stopped${code ? ` (exit ${code})` : ""}`);
    panel.dispose();
  });
  // the server's port as this window reaches it: the same here, a forwarded one when the folder is on another machine
  const base = await vscode.env.asExternalUri(vscode.Uri.parse(`http://127.0.0.1:${address.port}/`));
  const origin = `${base.scheme}://${base.authority}`;
  panel.webview.html = builderPage(frameAddress(origin, address.token, file, themeOf(vscode.window.activeColorTheme.kind)), origin, randomBytes(16).toString("hex"), { folder, ...(file && { file }) });
}

/**
 * kli runbookbuilder --json in the folder: it says the page's address on its first line and stops when its input
 * closes, so a VS Code that ends or crashes leaves no server behind.
 */
function startBuilder(kli: string, folder: string): Promise<{ server: ChildProcess; address: BuilderAddress }> {
  const server = spawn(kli, ["runbookbuilder", "--json"], { cwd: folder, stdio: ["pipe", "pipe", "pipe"] });
  return new Promise((resolve, reject) => {
    let out = "";
    let said = "";
    const fail = (e: Error) => {
      clearTimeout(timer);
      server.kill();
      reject(e);
    };
    const timer = setTimeout(() => fail(new Error("it did not say its address in 30 s")), 30_000);
    // not there: the one reason that is not kli's to say
    server.on("error", (e: NodeJS.ErrnoException) => fail(e.code === "ENOENT" ? new Error(`"${kli}" was not found. Install Kli, or set kli.path to the kli binary.`) : e));
    // what it says on stderr: the reason when it ends at the start (no config, say); later, the runbooks it saved
    server.stderr!.on("data", (d: Buffer) => (said = (said + d.toString()).slice(-2000)));
    // "close", not "exit": by then all it said on stderr is read
    server.on("close", (code) => fail(new Error(said.trim().split("\n").pop() || `kli ended with ${code}`)));
    server.stdout!.on("data", (d: Buffer) => {
      out += d.toString();
      const end = out.indexOf("\n");
      if (end < 0) return;
      const address = readAddress(out.slice(0, end));
      if (!address) return fail(new Error(`it said ${out.slice(0, end).slice(0, 120)}`));
      clearTimeout(timer);
      server.stdout!.removeAllListeners("data");
      server.stdout!.resume();
      resolve({ server, address });
    });
  });
}
