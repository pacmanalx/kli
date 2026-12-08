/**
 * The window's side of the link to a kli in its terminal (link.ts has the socket and the messages): the edit Kli
 * asks to make opens as a diff, with Accept and Reject in the editor's title; the file in front and its selection go
 * to Kli as they change; the problems VS Code shows are Kli's Diagnostics tool. The terminals of the window get
 * KLI_IDE, so a kli started in one links by itself; another, with /ide. kli.ide off: no link.
 */
import { basename } from "node:path";
import * as vscode from "vscode";
import { LinkServer, type DiffRequest, type FileProblems, type LinkHost, type Problem, type Selection } from "./link.ts";

/** The diffs' documents: kli-diff:/<id>/<before|after>/<file name>, so the language comes from the name. */
const SCHEME = "kli-diff";

const SEVERITY: Problem["severity"][] = ["error", "warning", "information", "hint"];

/** Waits for the problems to settle (a language server checking a file again), up to `most`. */
function settled(quiet = 500, most = 3000): Promise<void> {
  return new Promise((resolve) => {
    let timer = setTimeout(done, quiet);
    const cap = setTimeout(done, most);
    const watch = vscode.languages.onDidChangeDiagnostics(() => {
      clearTimeout(timer);
      timer = setTimeout(done, quiet);
    });
    function done() {
      clearTimeout(timer);
      clearTimeout(cap);
      watch.dispose();
      resolve();
    }
  });
}

const problemsOf = (uri: vscode.Uri, list: readonly vscode.Diagnostic[]): FileProblems => ({
  file: uri.fsPath,
  problems: list.map((d) => {
    const code = typeof d.code === "object" ? d.code.value : d.code;
    return { line: d.range.start.line, character: d.range.start.character, severity: SEVERITY[d.severity] ?? "error", message: d.message, ...(d.source && { source: d.source }), ...(code !== undefined && { code: String(code) }) };
  }),
});

export class IdeLink implements LinkHost {
  readonly editor = vscode.env.appName;
  readonly version = vscode.version;
  private server?: LinkServer;
  /** The texts of the diffs open, by their documents' paths. */
  private readonly texts = new Map<string, string>();
  /** The diffs waiting for the person, by id. */
  private readonly diffs = new Map<string, { client: number; after: vscode.Uri; before: vscode.Uri; answer: (a: "yes" | "no" | "closed") => void }>();
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly context: vscode.ExtensionContext) {
    context.subscriptions.push(
      vscode.workspace.registerTextDocumentContentProvider(SCHEME, { onDidChange: this.changed.event, provideTextDocumentContent: (uri) => this.texts.get(uri.path) ?? "" }),
      vscode.commands.registerCommand("kli.diff.accept", (uri?: vscode.Uri) => this.choose(uri, "yes")),
      vscode.commands.registerCommand("kli.diff.reject", (uri?: vscode.Uri) => this.choose(uri, "no")),
      vscode.window.onDidChangeTextEditorSelection(() => this.selectionMoved()),
      vscode.window.onDidChangeActiveTextEditor(() => this.selectionMoved()),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.server?.writeLock()),
      vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration("kli.ide") && void this.apply()),
      { dispose: () => this.stop() },
    );
  }

  /** Starts or stops the link as kli.ide says. */
  async apply(): Promise<void> {
    const on = vscode.workspace.getConfiguration("kli").get<boolean>("ide", true) && process.platform !== "win32";
    if (!on) return this.stop();
    if (this.server) return;
    const server = new LinkServer(this);
    try {
      await server.start();
    } catch (e) {
      void vscode.window.showWarningMessage(`Kli: the link for a kli in the terminal did not start (${(e as Error).message}).`);
      return;
    }
    this.server = server;
    const env = this.context.environmentVariableCollection;
    env.description = "Lets a kli started here link to this window (its edits as diffs, the selection, the problems)";
    env.replace("KLI_IDE", server.lock);
  }

  stop(): void {
    this.server?.stop();
    this.server = undefined;
    this.context.environmentVariableCollection.delete("KLI_IDE");
    for (const id of [...this.diffs.keys()]) this.finish(id, "closed");
  }

  folders(): string[] {
    return (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === "file").map((f) => f.uri.fsPath);
  }

  selection(): Selection | undefined {
    const ed = vscode.window.activeTextEditor;
    if (!ed) return;
    const s = ed.selection;
    const where = { from: { line: s.start.line, character: s.start.character }, to: { line: s.end.line, character: s.end.character } };
    if (ed.document.uri.scheme !== "file") return { text: "", ...where };
    return { file: ed.document.uri.fsPath, text: s.isEmpty ? "" : ed.document.getText(s), ...where };
  }

  private selectionMoved(): void {
    if (!this.server?.linked) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.server?.selectionChanged(), 150);
  }

  async openDiff(client: number, d: DiffRequest): Promise<"yes" | "no" | "closed"> {
    const name = basename(d.file);
    const before = vscode.Uri.from({ scheme: SCHEME, path: `/${d.id}/before/${name}` });
    const after = vscode.Uri.from({ scheme: SCHEME, path: `/${d.id}/after/${name}` });
    this.texts.set(before.path, d.before);
    this.texts.set(after.path, d.after);
    const answered = new Promise<"yes" | "no" | "closed">((answer) => this.diffs.set(d.id, { client, before, after, answer }));
    // the terminal keeps the focus: the question is answered there or here
    await vscode.commands.executeCommand("vscode.diff", before, after, `Kli: ${d.title}`, { preview: false, preserveFocus: true });
    return answered;
  }

  closeDiff(_client: number, id: string): void {
    this.finish(id, "closed");
  }

  left(client: number): void {
    for (const [id, d] of this.diffs) if (d.client === client) this.finish(id, "closed");
  }

  async diagnostics(file?: string): Promise<FileProblems[]> {
    if (file) {
      const uri = vscode.Uri.file(file);
      // a file no editor has open: opening it (without showing it) lets the language servers check it
      if (!vscode.workspace.textDocuments.some((d) => d.uri.toString() === uri.toString())) await vscode.workspace.openTextDocument(uri).then(undefined, () => undefined);
      await settled();
      return [problemsOf(uri, vscode.languages.getDiagnostics(uri))];
    }
    await settled();
    return vscode.languages
      .getDiagnostics()
      .filter(([uri, list]) => uri.scheme === "file" && list.length)
      .map(([uri, list]) => problemsOf(uri, list));
  }

  /** Accept or Reject in the diff's title: the diff whose document is `uri`, or the one in front. */
  private choose(uri: vscode.Uri | undefined, answer: "yes" | "no"): void {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    const target = uri?.scheme === SCHEME ? uri : input instanceof vscode.TabInputTextDiff && input.modified.scheme === SCHEME ? input.modified : undefined;
    const id = target?.path.split("/")[1];
    if (!id || !this.diffs.has(id)) return void vscode.window.showInformationMessage("Kli: this edit was already answered.");
    this.finish(id, answer);
  }

  /** The diff's answer goes to its kli, and its tab and texts go. */
  private finish(id: string, answer: "yes" | "no" | "closed"): void {
    const d = this.diffs.get(id);
    if (!d) return;
    this.diffs.delete(id);
    d.answer(answer);
    this.texts.delete(d.before.path);
    this.texts.delete(d.after.path);
    for (const group of vscode.window.tabGroups.all)
      for (const tab of group.tabs)
        if (tab.input instanceof vscode.TabInputTextDiff && tab.input.modified.toString() === d.after.toString()) void vscode.window.tabGroups.close(tab);
  }
}
