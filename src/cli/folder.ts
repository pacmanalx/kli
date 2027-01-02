import { accessSync, constants, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { findConfig, loadConfig } from "../core/config.ts";
import type { Overlay } from "./overlay.ts";
import { chosen, pickerKey, pickerRows, type Picker, type PickerOption } from "./picker.ts";

/**
 * /folder: goes over the folders of this machine and starts Kli again in the one chosen, as `cd there && kli` would.
 * This file finds and checks the folder; the screen ends (tui.ts) and main.ts starts the next one there.
 */

/** The path as people read it: ~/dev/site. */
export const shownFolder = (path: string): string => {
  const home = homedir();
  return path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
};

/** The folder a person wrote: from `from`, with ~, and with the quotes or the \ a terminal puts around blanks. */
export function folderPath(text: string, from: string): string {
  const quoted = /^(["'])(.*)\1$/.exec(text.trim());
  const path = quoted ? quoted[2]! : text.trim().replace(/\\(.)/g, "$1");
  return resolve(from, path.replace(/^~(?=\/|$)/, () => homedir()));
}

const reason = (e: unknown): string => {
  const code = (e as NodeJS.ErrnoException).code;
  if (code === "ENOENT" || code === "ENOTDIR") return "there is no such folder";
  if (code === "EACCES" || code === "EPERM") return "no permission to open it";
  return (e as Error).message;
};

/** Why Kli would not start in `path`, found out before the session here ends; undefined when it would. */
export function folderProblem(path: string): string | undefined {
  try {
    if (!statSync(path).isDirectory()) return `${shownFolder(path)}: it is a file, not a folder`;
    accessSync(path, constants.R_OK | constants.X_OK);
  } catch (e) {
    return `${shownFolder(path)}: ${reason(e)}`;
  }
  // a kli.json there is the config of a kli that starts there
  const config = findConfig(path);
  if (!config) return `${shownFolder(path)}: Kli has no config there (the one here is this folder's kli.json) · kli init writes one for every folder`;
  try {
    loadConfig(config);
  } catch (e) {
    return (e as Error).message;
  }
}

/** Whether two paths are one folder, whatever links lead to it. */
export function sameFolder(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return a === b;
  }
}

/** The folders in `path`, by name (a link to a folder is one too); the hidden ones only when asked. */
export function foldersIn(path: string, hidden = false): string[] {
  return readdirSync(path, { withFileTypes: true })
    .filter((e) => {
      if (!hidden && e.name.startsWith(".")) return false;
      if (!e.isSymbolicLink()) return e.isDirectory();
      try {
        return statSync(join(path, e.name)).isDirectory();
      } catch {
        return false; // a link that leads nowhere
      }
    })
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
}

export interface FolderHost {
  /** Where it opens. */
  at: string;
  /** What is said from the start (the jobs that stop). */
  warning?: string;
  /** Enter on a folder; a text back is why not, and the list stays. */
  choose(path: string): string | undefined;
  close(): void;
}

/** The list: ↑/↓ and typing find a folder, → looks inside it, ← goes to the one above, Enter starts Kli in it. */
export function folderOverlay(host: FolderHost): Overlay {
  let at = host.at;
  const warning: Picker["message"] = host.warning ? { kind: "busy", text: host.warning } : undefined;
  const picker: Picker = {
    title: "Folder",
    options: [],
    index: 0,
    filter: "",
    typed: true,
    actions: [
      { key: "→", label: "look inside" },
      { key: "←", label: "folder above" },
    ],
    ...(warning && { message: warning }),
  };
  const fill = (names: string[]) => {
    const here: PickerOption = { label: ".", value: at, note: "this folder" };
    picker.options = [here, ...names.map((name): PickerOption => ({ label: name, value: join(at, name) }))];
    picker.subtitle = `${shownFolder(at)} · Kli starts again in the folder you choose, with a new session`;
  };
  /** Shows the folders of `path`, on `name` when it is one of them; one that does not open changes nothing. */
  const go = (path: string, name?: string) => {
    let names: string[];
    try {
      names = foldersIn(path, name?.startsWith("."));
    } catch (e) {
      picker.message = { kind: "error", text: `${shownFolder(path)}: ${reason(e)}` };
      return;
    }
    at = path;
    picker.filter = "";
    picker.message = warning;
    fill(names);
    picker.index = Math.max(0, name ? picker.options.findIndex((o) => o.label === name) : 0);
  };
  /** The folder highlighted, or the path typed when none has that name. */
  const target = (): string | undefined => {
    const to = chosen(picker);
    return to && (to.option ? to.value : folderPath(to.value, at));
  };
  fill([]);
  go(at);
  return {
    rows: (cols, maxRows, page) => ({ rows: pickerRows(picker, cols, maxRows, true, page) }),
    key: (key) => {
      if (key === "\x1b[C" || key === "\x1bOC") {
        const path = target();
        // "." is open already
        if (path && path !== at) go(path);
        return;
      }
      if (key === "\x1b[D" || key === "\x1bOD") {
        if (dirname(at) !== at) go(dirname(at), basename(at));
        return;
      }
      const before = picker.filter;
      const result = pickerKey(picker, key);
      if (picker.filter !== before) {
        picker.message = warning;
        // the hidden folders come when a dot is typed
        try {
          fill(foldersIn(at, picker.filter!.trim().startsWith(".")));
        } catch {} // the folder went away: what was listed stays
      }
      if (result === "cancel") return host.close();
      if (result !== "choose") return;
      const path = target();
      const why = path && host.choose(path);
      if (why) picker.message = { kind: "error", text: why };
    },
  };
}
