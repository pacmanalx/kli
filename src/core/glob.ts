import { readdir, stat } from "node:fs/promises";

/** This user may not read it: by its permissions (EACCES), or because macOS keeps it from the terminal (EPERM). */
export const isDenied = (e: unknown) => ["EACCES", "EPERM"].includes((e as NodeJS.ErrnoException | undefined)?.code ?? "");

const SKIPPED = new Set(["node_modules", ".git"]);

/** What makes a name of the pattern more than that name. */
const WILD = /[*?[\]{}\\!]/;

/**
 * Where a pattern looks: the folder before its first wildcard, or the one path it names. A ".." after a wildcard would
 * take it elsewhere: the pattern comes with its ".." worked out (posix.normalize), so they are all at its start.
 */
export function globPlace(pattern: string): string {
  const names = pattern.split("/");
  const wild = names.findIndex((n) => WILD.test(n));
  return wild < 0 ? pattern : names.slice(0, wild).join("/") || (wild ? "/" : ".");
}

/** One name of the pattern, between two slashes. */
interface Part {
  /** It has no wildcard. */
  name?: string;
  /** `**`: any folders, or none. */
  deep?: boolean;
  glob?: Bun.Glob;
  /** It starts with a dot: only then it matches a hidden name. */
  hidden: boolean;
}

/**
 * The paths under `cwd` that match `pattern`, the folders nearer to it first. A folder this user may not read goes to
 * `onDenied` and the walk goes on: the scan of Bun.Glob ends there with an error, and no path at all. Only `cwd` itself
 * fails when it cannot be read. The rest is as in that scan: hidden names only where the pattern has the dot, links
 * given and not followed, but for the ones the pattern names: `enter` is asked about each folder it names before the walk
 * goes in, and a no ends it. Nothing in node_modules or .git, as in every search of Kli.
 */
export async function* walkGlob(pattern: string, cwd: string, onDenied: (path: string) => void, signal?: AbortSignal, enter?: (path: string) => Promise<boolean>): AsyncGenerator<{ path: string; file: boolean }> {
  const parts = pattern.split("/").filter(Boolean).map((text): Part => {
    const hidden = text.startsWith(".");
    if (text === "**") return { deep: true, hidden };
    return WILD.test(text) ? { glob: new Bun.Glob(text), hidden } : { name: text, hidden };
  });
  const top = await readdir(cwd, { withFileTypes: true });
  if (!parts.length) return;
  const last = parts.length - 1;
  const absolute = pattern.startsWith("/");
  const foldersOnly = pattern.endsWith("/");
  // the parts the names in a folder may match: ** stays for the folders below, and what comes after it is tried too
  const from = (i: number): number[] => (parts[i]!.deep && i < last ? [i, ...from(i + 1)] : [i]);
  const queue: { dir: string; at: number[] }[] = [{ dir: absolute ? "/" : "", at: from(0) }];
  for (let q = 0; q < queue.length; q++) {
    if (signal?.aborted) return;
    const { dir, at } = queue[q]!;
    const abs = absolute ? dir : `${cwd}/${dir}`;
    // a name with no wildcard is opened, not searched for: it may be "..", a link, or in a folder that gives no list
    const name = at.length === 1 ? parts[at[0]!]!.name : undefined;
    try {
      if (name) {
        if (SKIPPED.has(name)) continue;
        if (at[0]! < last && enter && !(await enter(dir + name))) return;
        const is = await stat(abs + name);
        if (at[0]! < last) is.isDirectory() && queue.push({ dir: `${dir}${name}/`, at: from(at[0]! + 1) });
        else if (!foldersOnly || is.isDirectory()) yield { path: dir + name, file: is.isFile() };
        continue;
      }
      for (const e of q === 0 && !absolute ? top : await readdir(abs, { withFileTypes: true })) {
        if (SKIPPED.has(e.name)) continue;
        const matched = at.filter((i) => {
          const p = parts[i]!;
          if (e.name.startsWith(".") && !p.hidden) return false;
          return p.deep || (p.name ? p.name === e.name : p.glob!.match(e.name));
        });
        if (matched.includes(last) && (!foldersOnly || e.isDirectory())) yield { path: dir + e.name, file: e.isFile() };
        if (!e.isDirectory()) continue;
        const below = new Set(matched.flatMap((i) => (parts[i]!.deep ? from(i) : i < last ? from(i + 1) : [])));
        if (below.size) queue.push({ dir: `${dir}${e.name}/`, at: [...below] });
      }
    } catch (e) {
      if (isDenied(e)) onDenied(dir + (name ?? ""));
      // gone since it was listed, or a name that is not there
      else if (!["ENOENT", "ENOTDIR", "ELOOP"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
    }
  }
}
