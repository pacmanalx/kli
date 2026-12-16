import { lstatSync, readdirSync, statSync } from "node:fs";

/**
 * What bash makes of a word before the command runs: {a,b} and {1..3} are many words, ~ is the home, a wildcard is the
 * names that match it. Only these words say what a command reads: `cat {../x,y}` reads ../x, and `find . {-delete,-ls}`
 * deletes. A word comes here as a pattern: as it was written, with what was quoted behind a \. Where the versions of
 * bash differ, and where a match depends on the language of the system, it gives the words of all: one too many only
 * asks for nothing, one too few would let a command through.
 */

/** A quoted character in a pattern: it is only itself. A / divides the path even when quoted. */
export const quoted = (c: string) => (/[\w/]/.test(c) ? c : `\\${c}`);

/** The text of a pattern: what the word is when nothing in it opens. */
const plain = (pattern: string) => pattern.replace(/\\([^])/g, "$1");
/** A pattern with what was quoted blanked, to look for what was not. */
const bare = (pattern: string) => pattern.replace(/\\[^]/g, "_");

/** Whether bash may put several words in its place. */
export const opens = (pattern: string) => /[*?[{]/.test(bare(pattern));
/** Whether it lists the names of a folder. */
export const isWild = (pattern: string) => /[*?[]/.test(bare(pattern));

/** Too many words to look at, or one that can't be known here (~name): the command is asked about. */
class Unknown extends Error {}
/** The most names and words looked at for one word of a command. */
const MAX = 50_000;

/** The words a pattern gives in the folder `cwd`; undefined when they can't be known. `out`: a path no search goes past. */
export function expand(pattern: string, cwd: string, out: (path: string) => boolean): string[] | undefined {
  const left = { n: MAX };
  try {
    return braces(pattern, left).flatMap((p) => {
      if (p.startsWith("~")) {
        if (!/^~(\/|$)/.test(p) || !process.env.HOME) throw new Unknown();
        p = [...process.env.HOME].map(quoted).join("") + p.slice(1);
      }
      return isWild(p) ? matches(p, cwd, out, left) : [plain(p)];
    });
  } catch (e) {
    if (e instanceof Unknown) return undefined;
    throw e;
  }
}

/** {a,b} and {1..3}, the first one and then what comes after it, as bash does. */
function braces(p: string, left: { n: number }): string[] {
  for (let i = 0; i < p.length; i++) {
    if (p[i] === "\\") i++;
    else if (p[i] === "{") {
      // a word that starts with {} (find's) has them as they are
      const group = !i && p[1] === "}" ? undefined : groupAt(p, i);
      if (!group) continue;
      const after = braces(p.slice(group.end), left);
      const here = group.words.flatMap((w) => braces(w, left));
      if (group.kept) here.push(p.slice(i, group.end));
      left.n -= here.length * after.length;
      if (left.n < 0) throw new Unknown();
      const all = here.flatMap((w) => after.map((a) => p.slice(0, i) + w + a));
      return group.kept ? [...all, p] : all;
    }
  }
  return [p];
}

/**
 * The words of the { at `i`, and where its } ends; undefined when it is only a character. `kept`: with no comma of its
 * own it is a sequence, or looks like one ({../x}), which some versions leave as it is, and all that comes after it too.
 */
function groupAt(p: string, i: number): { words: string[]; end: number; kept?: boolean } | undefined {
  let depth = 0;
  let from = i + 1;
  let closes = false;
  const words: string[] = [];
  for (let j = i + 1; j < p.length; j++) {
    const c = p[j];
    if (c === "\\") j++;
    else if (c === "{") depth++;
    else if (c === "}" && depth) depth--;
    else if (c === "}" && closes) {
      const end = j + 1;
      if (words.length) return { words: [...words, p.slice(from, j)], end };
      const inside = p.slice(i + 1, j);
      // {a..{b,c}}: what is inside still opens, with the braces around it or (some versions) without; a comma in
      // quotes is enough for bash to take them off: {../a/[x","]} is ../a/[x,]
      return { words: sequence(inside) ?? [`\\{${inside}\\}`, ...(inside.includes(",") ? [inside] : [])], end, kept: true };
    } else if (depth) continue;
    else if (c === ",") {
      words.push(p.slice(from, j));
      from = j + 1;
      closes = true;
    } else if (c === "." && p[j + 1] === "." && p[j + 2] !== "}") closes = true;
  }
  return undefined;
}

/** {1..3}, {01..10..2}, {a..e}: the numbers with and without their zeros, as the old and the new bash give them. */
function sequence(text: string): string[] | undefined {
  const m = /^([+-]?\d+|[A-Za-z])\.\.([+-]?\d+|[A-Za-z])(?:\.\.([+-]?\d+))?$/.exec(text);
  if (!m) return undefined;
  const letters = /^[A-Za-z]$/.test(m[1]!);
  if (letters !== /^[A-Za-z]$/.test(m[2]!)) return undefined;
  const value = (s: string) => (letters ? s.charCodeAt(0) : Number(s));
  const [from, to] = [value(m[1]!), value(m[2]!)];
  const step = Math.abs(Number(m[3] ?? 1)) || 1;
  const count = Math.floor(Math.abs(to - from) / step) + 1;
  if (!(count <= MAX)) throw new Unknown();
  const digits = Math.max(...[m[1]!, m[2]!].map((s) => (/^[+-]?0\d/.test(s) ? s.length : 0)));
  return Array.from({ length: count }, (_, k) => {
    const n = from + (to < from ? -k : k) * step;
    if (letters) return [quoted(String.fromCharCode(n))];
    const padded = (n < 0 ? "-" : "") + String(Math.abs(n)).padStart(digits - (n < 0 ? 1 : 0), "0");
    return [...new Set([String(n), padded])];
  }).flat();
}

const isFolder = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};
const isThere = (path: string) => {
  try {
    return !!lstatSync(path, { throwIfNoEntry: false });
  } catch {
    return false;
  }
};
const namesIn = (dir: string) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

/** The paths that match, and the pattern as text: the word when none does. Past a path that is `out`, no folder is opened. */
function matches(pattern: string, cwd: string, out: (path: string) => boolean, left: { n: number }): string[] {
  const at = (path: string) => (path.startsWith("/") ? path : `${cwd}/${path}`);
  const parts = pattern.split("/");
  const given: string[] = [];
  let found = [""];
  let wild = false;
  for (const [k, part] of parts.entries()) {
    const slash = k < parts.length - 1 ? "/" : "";
    const next: string[] = [];
    const name = isWild(part) ? undefined : plain(part);
    const match = name === undefined ? matching(part) : undefined;
    // . and .. match only what starts with a dot, as the hidden names do
    const dot = /^\\?\./.test(part);
    for (const before of found) {
      if (before && out(before)) given.push(before + plain(parts.slice(k).join("/")));
      else if (!match) {
        if (!wild || !name || isThere(at(before + name))) next.push(before + name + slash);
      } else
        for (const entry of [...(dot ? [".", ".."] : []), ...namesIn(at(before))]) {
          if (--left.n < 0) throw new Unknown();
          if ((entry.startsWith(".") && !dot) || !match(entry) || (slash && !isFolder(at(before + entry)))) continue;
          // a name found is never a home: ~$notes.docx
          next.push((!before && entry.startsWith("~") ? "./" : before) + entry + slash);
        }
    }
    wild ||= !!match;
    found = next;
  }
  return [...given, ...found, plain(pattern)];
}

const literal = (c: string) => c.replace(/[\\^$.*+?()[\]{}|/-]/, (s) => (s === "-" ? "\\x2d" : `\\${s}`));

/** Whether a name matches one of the pattern, by characters or, where the system has no language set, by bytes (é is two ?). */
function matching(part: string): (name: string) => boolean {
  const bytes = (text: string) => Buffer.from(text).toString("latin1");
  const [byCharacter, byByte] = [matcher(part), matcher(bytes(part))];
  return (name) => byCharacter.test(name) || byByte.test(bytes(name));
}

/** A name of the pattern, between two slashes, as a regular expression. */
function matcher(part: string): RegExp {
  const chars = [...part];
  let re = "";
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    const set = c === "[" ? setAt(chars, i) : undefined;
    if (set) {
      re += set.re;
      i = set.end;
    } else if (c === "*") re += "[^]*";
    else if (c === "?") re += "[^]";
    else re += literal(c === "\\" ? (chars[++i] ?? "\\") : c);
  }
  return new RegExp(`^${re}$`, "u");
}

/**
 * [abc], [a-z], [!abc], [[:alpha:]]: a range has every letter and digit, whose order is the language's, and a class
 * everything; what is left out is only what is named. Undefined when it never closes: then it is a [.
 */
function setAt(chars: string[], i: number): { re: string; end: number } | undefined {
  let j = i + 1;
  const not = chars[j] === "!" || chars[j] === "^";
  if (not) j++;
  let named = "";
  let ranges = "";
  let any = false;
  for (let first = true; first || chars[j] !== "]"; first = false) {
    const kind = chars[j] === "[" && ":=.".includes(chars[j + 1] ?? " ") ? chars[j + 1] : undefined;
    const close = kind ? chars.findIndex((c, k) => k > j + 1 && c === kind && chars[k + 1] === "]") : -1;
    if (close > 0) {
      any = true;
      j = close + 2;
      continue;
    }
    const one = () => (chars[j] === "\\" ? chars[(j += 2) - 1] : chars[j++]);
    const c = one();
    if (c === undefined || j > chars.length) return undefined;
    if (chars[j] === "-" && chars[j + 1] !== undefined && chars[j + 1] !== "]") {
      j++;
      const to = one();
      if (to === undefined) return undefined;
      ranges += (c.codePointAt(0)! <= to.codePointAt(0)! ? `${literal(c)}-${literal(to)}` : "") + "\\p{L}\\p{N}\\p{M}";
    } else named += literal(c);
  }
  return { re: not ? (named ? `[^${named}]` : "[^]") : any ? "[^]" : `[${named}${ranges}]`, end: j };
}
