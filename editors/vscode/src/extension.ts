/**
 * Kli runbooks in VS Code. The extension is thin on purpose, and the language lives in Kli: the grammar colors the
 * text, `kli lsp` gives the rest (the problems as you type, the hover, the completion, the definition, the last run's
 * measures above each line, the colors of what a model is asked), and Run and Dry call kli run in a terminal.
 */
import { dirname, relative } from "node:path";
import * as vscode from "vscode";
import { LanguageClient, TransportKind, type LanguageClientOptions, type ServerOptions } from "vscode-languageclient/node";

let client: LanguageClient | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const kli = vscode.workspace.getConfiguration("kli").get<string>("path") || "kli";
  const server: ServerOptions = { command: kli, args: ["lsp"], transport: TransportKind.stdio };
  const options: LanguageClientOptions = {
    documentSelector: [{ scheme: "file", language: "runbook" }],
    // an included runbook or a skill that changes on the disk changes the problems of the runbooks that use it
    synchronize: { fileEvents: vscode.workspace.createFileSystemWatcher("**/{*.runbook,SKILL.md}") },
  };
  client = new LanguageClient("kli", "Kli runbooks", server, options);
  context.subscriptions.push(
    vscode.commands.registerCommand("kli.runbook.run", (uri?: vscode.Uri) => run(uri, false)),
    vscode.commands.registerCommand("kli.runbook.dry", (uri?: vscode.Uri) => run(uri, true)),
  );
  try {
    await client.start();
  } catch (e) {
    void vscode.window.showErrorMessage(`Kli: "${kli} lsp" did not start (${(e as Error).message}). Install Kli, or set kli.path to the kli binary.`);
  }
}

export function deactivate(): Promise<void> | undefined {
  return client?.stop();
}

/** POSIX shell quotes: Kli runs on macOS and Linux. */
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Run or Dry: kli run in a terminal named Kli, from the runbook's workspace folder (the folder kli run works in and
 * asks about), the file saved first. Run asks for main's arguments, as they go on the command line.
 */
async function run(uri: vscode.Uri | undefined, dry: boolean): Promise<void> {
  const doc = uri ? await vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document;
  if (!doc || doc.languageId !== "runbook") {
    void vscode.window.showWarningMessage("Kli: open a .runbook first");
    return;
  }
  if (doc.isDirty) await doc.save();
  const config = vscode.workspace.getConfiguration("kli");
  let args = "";
  if (!dry) {
    const given = await vscode.window.showInputBox({ title: "Kli: Run runbook", prompt: "main's arguments, as on the command line (name=value …), or nothing", placeHolder: "quem=Ana" });
    if (given === undefined) return;
    args = given.trim();
  }
  const folder = vscode.workspace.getWorkspaceFolder(doc.uri)?.uri.fsPath ?? dirname(doc.uri.fsPath);
  const file = relative(folder, doc.uri.fsPath);
  const mode = config.get<string>("runbook.permissionMode") ?? "default";
  const kli = quote(config.get<string>("path") || "kli");
  const command = dry ? `${kli} run --dry ${quote(file)}` : `${kli} run ${quote(file)}${args ? ` ${args}` : ""}${mode !== "default" ? ` --permission-mode ${mode}` : ""}`;
  const terminal = vscode.window.terminals.find((t) => t.name === "Kli") ?? vscode.window.createTerminal({ name: "Kli", cwd: folder });
  terminal.show();
  terminal.sendText(`cd ${quote(folder)} && ${command}`);
}
