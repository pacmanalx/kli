import { lstatSync, readdirSync, readlinkSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Links that lead out of the working folder. A path inside it by its name may be elsewhere on the disk: Kli follows
 * the path as the system does, one name at a time, and asks before it goes through a link that takes it out.
 */

/** A link in the folder, as the path names it, and where it leads, outside. */
export interface WayOut {
  link: string;
  to: string;
}

/** Whether a path is a folder's, or the folder; both with their links already followed. */
export const within = (path: string, folder: string) => path === folder || path.startsWith(folder === "/" ? "/" : `${folder}/`);

/** The system follows at most this many links in a path. */
const MAX_LINKS = 40;
/** The most names looked at in the folders of one command. */
const MAX_NAMES = 50_000;

const namesOf = (path: string) => path.split("/").filter((n) => n && n !== ".");

/** The links seen from a folder, for one look: a name already followed is not read from the disk again. */
export class Links {
  private readonly known = new Map<string, { at: string; link: boolean }>();
  /** The folder with its own links followed. */
  private readonly home: string;

  constructor(root: string) {
    this.home = this.real(root);
  }

  /** One more name after `at`, a real path: where it is, and whether it was a link. */
  private step(at: string, name: string, depth = 0): { at: string; link: boolean } {
    if (name === "..") return { at: dirname(at), link: false };
    const next = at === "/" ? `/${name}` : `${at}/${name}`;
    const had = this.known.get(next);
    if (had) return had;
    let found = { at: next, link: false };
    try {
      if (lstatSync(next, { throwIfNoEntry: false })?.isSymbolicLink()) {
        const to = readlinkSync(next);
        found = { at: depth < MAX_LINKS ? this.real(to.startsWith("/") ? to : `${at}/${to}`, depth + 1) : next, link: true };
      }
    } catch {
      // nothing there, or not to be read: it is where it says
    }
    this.known.set(next, found);
    return found;
  }

  /** An absolute path with its links followed, also when it, or what a link leads to, is not there (yet). */
  private real(path: string, depth = 0): string {
    return namesOf(path).reduce((at, name) => this.step(at, name, depth).at, "/");
  }

  /**
   * The link that takes an absolute path, inside the folder by its name, out of it; undefined when it stays, or comes
   * back. A .. after a link is the folder above where it leads, as for any command: link/../x is not x.
   */
  wayOut(path: string): WayOut | undefined {
    const names = namesOf(path);
    let at = "/";
    let way: WayOut | undefined;
    for (const [i, name] of names.entries()) {
      const before = at;
      const next = this.step(at, name);
      at = next.at;
      if (within(at, this.home)) way = undefined;
      else if (next.link && (way ? !within(at, way.to) : within(before, this.home))) way = { link: `/${names.slice(0, i + 1).join("/")}`, to: at };
    }
    return way && !within(at, way.to) ? { link: path, to: at } : way;
  }

  /**
   * The links that lead out from the folders a command goes through following them (grep -R, find -L): in them, and in
   * the folders of the root that their links lead to. Undefined when there is too much to look at.
   */
  waysOutOf(dirs: string[]): WayOut[] | undefined {
    const ways: WayOut[] = [];
    const seen = new Set<string>();
    const queue = dirs.map((dir) => ({ dir, real: this.real(dir) }));
    let left = MAX_NAMES;
    for (let q = 0; q < queue.length; q++) {
      const { dir, real } = queue[q]!;
      if (seen.has(real) || !within(real, this.home)) continue;
      seen.add(real);
      let entries;
      try {
        entries = readdirSync(real, { withFileTypes: true });
      } catch {
        continue; // a file, or a folder this user may not read: the command will not either
      }
      for (const e of entries) {
        if (--left < 0) return undefined;
        const path = `${dir}/${e.name}`;
        if (e.isDirectory()) queue.push({ dir: path, real: `${real}/${e.name}` });
        else if (e.isSymbolicLink()) {
          const to = this.step(real, e.name).at;
          if (within(to, this.home)) queue.push({ dir: path, real: to });
          else ways.push({ link: path, to });
        }
      }
    }
    return ways;
  }
}
