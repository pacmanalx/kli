/**
 * The runbook builder in a VS Code panel: the same page kli runbookbuilder serves, in an iframe of a webview, so there
 * is one interface in two places. What is here knows nothing of VS Code, so Kli's tests check it.
 */

/** What `kli runbookbuilder --json` says on its first line: where the page is, and its key. */
export interface BuilderAddress {
  port: number;
  token: string;
}

export function readAddress(line: string): BuilderAddress | undefined {
  try {
    const url = new URL((JSON.parse(line) as { url?: unknown }).url as string);
    const token = url.searchParams.get("t");
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || !token) return undefined;
    return { port: Number(url.port), token };
  } catch {
    return undefined;
  }
}

/** VS Code's theme kinds (ColorThemeKind): 1 light, 2 dark, 3 high contrast, 4 high contrast light. */
export const themeOf = (kind: number): "dark" | "light" => (kind === 2 || kind === 3 ? "dark" : "light");

/**
 * The page's address as the panel opens it: `origin` is the one VS Code gives for the server's port
 * (env.asExternalUri), the same 127.0.0.1 here and a forwarded port when the folder is on another machine.
 */
export function frameAddress(origin: string, token: string, file: string | undefined, theme: "dark" | "light"): string {
  return `${origin}/?t=${encodeURIComponent(token)}${file ? `&f=${encodeURIComponent(file)}` : ""}&theme=${theme}`;
}

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** What VS Code keeps of a builder's panel, to open it again: the folder it serves and the runbook open in the page. */
export interface BuilderState {
  folder: string;
  file?: string;
}

/**
 * The webview's document: the page in a frame that takes the whole panel, shown once it has loaded (its dark colors
 * come with its script), and what the extension says (the theme, a runbook to open) passed on to the page and only to
 * its origin. The panel's state is what VS Code keeps to open it again, and the page says when it opens another
 * runbook. The policy lets in that frame and this script, nothing else.
 */
export function builderPage(frame: string, origin: string, nonce: string, state: BuilderState): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${origin}; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; }
iframe { display: block; width: 100%; height: 100%; border: 0; visibility: hidden; }
iframe.ready { visibility: visible; }
</style>
</head>
<body>
<iframe src="${attr(frame)}" title="Runbook builder" allow="clipboard-read; clipboard-write"></iframe>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
let state = ${JSON.stringify(state).replace(/</g, "\\u003c")};
vscode.setState(state);
const frame = document.querySelector("iframe");
frame.addEventListener("load", () => frame.classList.add("ready"));
window.addEventListener("message", (e) => {
  if (e.source === frame.contentWindow) {
    if (e.data?.type === "kli-file" && typeof e.data.path === "string") vscode.setState((state = { ...state, file: e.data.path }));
    return;
  }
  frame.contentWindow?.postMessage(e.data, ${JSON.stringify(origin)});
});
</script>
</body>
</html>
`;
}
