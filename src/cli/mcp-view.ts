import { homedir } from "node:os";
import { promptCommand, promptUsage, type McpHub, type McpServerStatus } from "../core/index.ts";
import { pickerOverlay, type Overlay } from "./overlay.ts";
import { chosen, type Picker } from "./picker.ts";
import { dim, green, red, yellow } from "./output.ts";
import { openInBrowser } from "./stackbuilder/server.ts";

/** How a server is, in a few words: "connected · 3 tools", "needs a sign-in", "not approved". */
export function stateWords(s: McpServerStatus): string {
  const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
  // the tools always; the prompts and the resources when it has them
  const has = [count(s.tools.length, "tool"), ...(s.prompts.length ? [count(s.prompts.length, "prompt")] : []), ...(s.resources.length + s.templates.length ? [count(s.resources.length + s.templates.length, "resource")] : [])].join(" · ");
  switch (s.state) {
    case "connected":
      return `connected · ${has}${s.signedIn ? " · signed in" : ""}`;
    case "connecting":
      return "connecting…";
    case "failed":
      return "failed";
    case "needs-login":
      return "needs a sign-in";
    case "disabled":
      return "disabled in the config";
    case "unapproved":
      return "in this folder's .mcp.json, not approved yet";
    case "declined":
      return "in this folder's .mcp.json, declined";
  }
}

const mark = (s: McpServerStatus, color: boolean) =>
  s.state === "connected" ? green("✓", color) : s.state === "failed" ? red("✕", color) : s.state === "needs-login" || s.state === "unapproved" ? yellow("!", color) : dim("–", color);

const shown = (where: string) => where.replaceAll(homedir(), "~");

/** kli mcp list: a line for each server, and below it what to do about one that is not connected. */
export function serverRows(list: McpServerStatus[], color: boolean): string[] {
  const width = Math.max(...list.map((s) => s.name.length));
  return list.flatMap((s) => {
    const head = `${mark(s, color)} ${s.name.padEnd(width)}  ${stateWords(s)}  ${dim(`${s.transport} · ${shown(s.where)}${s.from === "project" ? " · .mcp.json" : ""}`, color)}`;
    const why = s.why ? [`  ${dim("⎿", color)} ${s.state === "failed" ? red(s.why, color) : s.why}`] : [];
    const approve = s.state === "unapproved" ? [`  ${dim("⎿", color)} it starts once approved: kli in this folder asks, or kli mcp approve ${s.name}`] : [];
    return [head, ...why, ...approve];
  });
}

/** kli mcp get: the server and its tools. */
export function serverDetail(s: McpServerStatus, color: boolean): string[] {
  const rows = serverRows([s], color);
  if (s.instructions) rows.push("", dim("instructions", color), ...s.instructions.split("\n").map((l) => `  ${l}`));
  const section = (title: string, items: { name: string; about?: string }[]) => {
    if (!items.length) return;
    rows.push("", dim(title, color));
    const width = Math.max(...items.map((i) => i.name.length));
    for (const i of items) rows.push(`  ${i.name.padEnd(width)}  ${dim((i.about ?? "").split("\n")[0]!.slice(0, 100), color)}`);
  };
  section("tools", s.tools.map((t) => ({ name: t.name, about: t.description ?? t.title })));
  // a prompt as it is typed in kli, with its arguments
  section(
    "prompts",
    s.prompts.map((p) => ({ name: promptUsage({ command: promptCommand(s.name, p.name), server: s.name, prompt: p }), about: p.description ?? p.title })),
  );
  section("resources", [...s.resources.map((r) => ({ name: r.uri, about: [r.name, r.description].filter(Boolean).join(": ") })), ...s.templates.map((t) => ({ name: t.uriTemplate, about: [t.name, t.description].filter(Boolean).join(": ") }))]);
  return rows;
}

/** Where the overlays of the full screen go. */
export interface OverlayHost {
  push(overlay: Overlay): void;
  remove(overlay: Overlay): void;
  /** Something changed: draw again. */
  schedule(): void;
  /** A line in the conversation (the address of a sign-in, what was done). */
  info(text: string): void;
}

/**
 * /mcp: the servers, how each is, and what Enter does to the one chosen: sign in (one that asks for it), approve
 * (one of the folder's .mcp.json), connect again (the others). The letters do the rest.
 */
export function openMcp(hub: McpHub, host: OverlayHost): void {
  let busy: AbortController | undefined;
  const options = () =>
    hub.list().map((s) => ({
      label: s.name,
      value: s.name,
      detail: stateWords(s),
      note: `${s.transport} · ${shown(s.where)}${s.from === "project" ? " · .mcp.json" : ""}`,
      ...(s.why && (s.state === "failed" || s.state === "needs-login") && { problem: s.why }),
    }));
  const picker: Picker = {
    title: "MCP servers",
    subtitle: "the config's and this folder's .mcp.json · Enter: sign in, approve or connect again",
    options: options(),
    index: 0,
    actions: [
      { key: "r", label: "reconnect" },
      { key: "l", label: "sign in" },
      { key: "o", label: "sign out" },
      { key: "y", label: "approve" },
      { key: "n", label: "decline" },
    ],
    ...(!hub.size && { message: { kind: "ok" as const, text: 'no MCP servers: "mcpServers" in the config, kli mcp add, or a .mcp.json in this folder' } }),
  };
  const refresh = () => {
    picker.options = options();
    host.schedule();
  };
  const changed = hub.onChange;
  hub.onChange = () => {
    changed?.();
    refresh();
  };
  const run = (what: string, fn: (signal: AbortSignal) => Promise<unknown>) => {
    busy?.abort();
    const controller = (busy = new AbortController());
    picker.message = { kind: "busy", text: what };
    host.schedule();
    fn(controller.signal).then(
      () => {
        if (busy !== controller) return;
        busy = undefined;
        picker.message = { kind: "ok", text: "done" };
        refresh();
      },
      (e: Error) => {
        if (busy !== controller) return;
        busy = undefined;
        picker.message = { kind: "error", text: e.message };
        refresh();
      },
    );
  };
  const signIn = (name: string) =>
    run(`signing in to ${name}: finish in the browser (Esc stops)`, (signal) =>
      hub.login(name, {
        signal,
        open: (url) => {
          const opened = openInBrowser(url);
          host.info(`${opened ? "the browser opened the sign-in of" : "open this address to sign in to"} ${name}: ${url}`);
        },
      }),
    );
  const overlay = pickerOverlay(picker, (r) => {
    const name = chosen(picker)?.value;
    const s = hub.list().find((x) => x.name === name);
    if (r === "cancel") {
      busy?.abort();
      hub.onChange = changed;
      host.remove(overlay);
      return host.schedule();
    }
    if (!s) return;
    picker.message = undefined;
    const action = r === "choose" ? (s.state === "needs-login" ? "l" : s.state === "unapproved" || s.state === "declined" ? "y" : "r") : r.action;
    if (action === "r") run(`connecting to ${s.name}…`, () => hub.reconnect(s.name));
    else if (action === "l") signIn(s.name);
    else if (action === "o") run(`signing out of ${s.name}…`, () => hub.logout(s.name));
    else if (action === "y") run(`starting ${s.name}…`, () => hub.approve(s.name));
    else if (action === "n") {
      hub.decline(s.name);
      refresh();
    }
  });
  host.push(overlay);
}

/**
 * At the start of a session in a folder whose .mcp.json has servers not asked about yet: they run commands on this
 * machine or reach other services, so they start only with a yes, kept for this folder (until the file changes them).
 */
export function askApproval(hub: McpHub, host: OverlayHost): void {
  const waiting = hub.unapproved();
  if (!waiting.length) return;
  const picker: Picker = {
    title: `This folder's .mcp.json has MCP server${waiting.length === 1 ? "" : "s"}: ${waiting.map((s) => s.name).join(", ")}`,
    subtitle: waiting.map((s) => `${s.name}: ${shown(s.where)}`).join(" · "),
    options: [
      { label: "Yes, use them in this folder", value: "yes", detail: "each tool still asks before it runs" },
      { label: "No", value: "no", detail: "not asked again; /mcp approves one later" },
      { label: "Not now", value: "later", detail: "asked again next time (Esc)" },
    ],
    index: 0,
  };
  const overlay = pickerOverlay(picker, (r) => {
    host.remove(overlay);
    const answer = r === "choose" ? chosen(picker)?.value : "later";
    if (answer === "yes") {
      for (const s of waiting) void hub.approve(s.name).catch(() => undefined);
      host.info(`starting ${waiting.map((s) => s.name).join(", ")} · /mcp shows how they are`);
    } else if (answer === "no") for (const s of waiting) hub.decline(s.name);
    host.schedule();
  });
  host.push(overlay);
}
