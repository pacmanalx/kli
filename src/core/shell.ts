import { existsSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { expand, isWild, opens, quoted } from "./expand.ts";
import { Links, type WayOut } from "./links.ts";

/**
 * Enough of the shell's grammar to know what a command line runs: its parts (split at &&, ||, ;, |, & and line
 * breaks), each one as words, and the files its redirections write to. What can hide another command ($(…),
 * `…`, <(…), subshells, here-documents, loops) makes the line opaque: it is always asked about.
 */
export interface CommandPart {
  /** The words with the quotes taken off; leading NAME=value assignments included. */
  words: string[];
  /** Which words came from a variable ($HOME, ${X}): their value is only known when it runs. */
  dynamic: boolean[];
  /** Files written by > or >> (not /dev/null, not &2). */
  writes: string[];
  /** Files read by <. */
  reads: string[];
  /** The same words and files as patterns (core/expand.ts): bash may open one into others before the command runs. */
  patterns: { words: string[]; writes: string[]; reads: string[] };
}

const emptyPart = (): CommandPart => ({ words: [], dynamic: [], writes: [], reads: [], patterns: { words: [], writes: [], reads: [] } });

/**
 * ${NAME}, ${NAME:-text}: what is between its braces is bash's to read, with quotes and a # of its own, and Kli goes
 * past it only when it is plain. ${NAME@P} runs what the value says.
 */
const VARIABLE = /\$\{(?!.*?@[A-Za-z])[\w#!?@*:%,^+=./[\]~-]*\}/y;
const WORKED_OUT = "a variable worked out as it runs (${…})";

/** The text of a $'…' whose first quote is at `i`, with its \n and \' read; `known` is false when it has a code (\x2e). */
function ansiText(s: string, i: number): { text: string; end: number; known: boolean } | undefined {
  const quote = /'((?:[^'\\]|\\[^])*)'/y;
  quote.lastIndex = i;
  const m = quote.exec(s);
  if (!m) return undefined;
  const named: Record<string, string> = { a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\\": "\\", "'": "'", '"': '"', "?": "?" };
  let known = true;
  const text = m[1]!.replace(/\\([^])/g, (all, c: string) => named[c] ?? ((known = false), all));
  return { text, end: i + m[0].length - 1, known };
}

export type ParsedCommand = { parts: CommandPart[] } | { opaque: string };

const KEYWORDS = new Set(["if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done", "case", "esac", "function", "select", "!", "[[", "]]", "{", "}", "coproc"]);

export function parseCommand(command: string): ParsedCommand {
  const parts: CommandPart[] = [];
  let part = emptyPart();
  let word = "";
  let pattern = "";
  let inWord = false;
  let dynamic = false;
  /** The next word is where a redirection goes: a file written or read, text (<<<), or after >& a descriptor (or a file). */
  let redirect: "write" | "read" | "text" | "dup" | undefined;
  const endWord = () => {
    if (!inWord) return;
    if (redirect === "write" || (redirect === "dup" && !/^(\d+|-)$/.test(word))) {
      if (!/^\/dev\/(null|stdout|stderr|tty)$/.test(word)) {
        part.writes.push(word);
        part.patterns.writes.push(pattern);
      }
    } else if (redirect === "read") {
      if (!/^(\d+|-)$/.test(word)) {
        part.reads.push(word);
        part.patterns.reads.push(pattern);
      }
    } else if (!redirect) {
      part.words.push(word);
      part.dynamic.push(dynamic);
      part.patterns.words.push(pattern);
    }
    redirect = undefined;
    word = "";
    pattern = "";
    inWord = false;
    dynamic = false;
  };
  const endPart = () => {
    endWord();
    if (part.words.length || part.writes.length) parts.push(part);
    part = emptyPart();
  };
  /** What was quoted: itself, whatever it is. */
  const add = (text: string) => {
    word += text;
    for (const c of text) pattern += quoted(c);
    inWord = true;
  };
  const s = command;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    const next = s[i + 1];
    if (c === "\\") {
      if (next === "\n") {
        i++;
        continue;
      }
      add(next ?? "");
      i++;
      continue;
    }
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end < 0) return { opaque: "an unclosed quote" };
      add(s.slice(i + 1, end));
      i = end;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      for (; j < s.length && s[j] !== '"'; j++) {
        if (s[j] === "\\" && j + 1 < s.length && '"\\$`\n'.includes(s[j + 1]!)) {
          if (s[j + 1] !== "\n") add(s[j + 1]!);
          j++;
        } else if (s[j] === "`" || (s[j] === "$" && s[j + 1] === "(")) return { opaque: "a command inside another ($(…) or `…`)" };
        else if (s[j] === "$" && /[{[]/.test(s[j + 1] ?? "")) {
          VARIABLE.lastIndex = j;
          const variable = VARIABLE.exec(s)?.[0];
          if (!variable) return { opaque: WORKED_OUT };
          add(variable);
          dynamic = true;
          j += variable.length - 1;
        } else {
          if (s[j] === "$" && /[\w@*#?$!-]/.test(s[j + 1] ?? "")) dynamic = true;
          add(s[j]!);
        }
      }
      if (j >= s.length) return { opaque: "an unclosed quote" };
      inWord = true;
      i = j;
      continue;
    }
    if (c === "`" || (c === "$" && next === "(")) return { opaque: "a command inside another ($(…) or `…`)" };
    if ((c === "<" || c === ">") && next === "(") return { opaque: "a process substitution (<(…))" };
    if (c === "(" || c === ")") return { opaque: "a subshell or function ( … )" };
    if (c === "#" && !inWord) {
      while (i < s.length && s[i] !== "\n") i++;
      i--;
      continue;
    }
    if (c === " " || c === "\t") {
      endWord();
      continue;
    }
    if (c === "\n" || c === ";") {
      endPart();
      continue;
    }
    if (c === "&" && next === "&") {
      endPart();
      i++;
      continue;
    }
    if (c === "|") {
      endPart();
      if (next === "|" || next === "&") i++;
      continue;
    }
    if (c === "&" && next === ">") {
      endWord();
      redirect = "write";
      i += s[i + 2] === ">" ? 2 : 1;
      continue;
    }
    if (c === "&") {
      endPart();
      continue;
    }
    if (c === ">" || c === "<") {
      // a file descriptor written just before (2>, 1>>) is part of the redirection, not a word
      if (inWord && /^\d+$/.test(word) && !dynamic) {
        word = "";
        pattern = "";
        inWord = false;
      } else endWord();
      if (c === "<" && next === "<") {
        if (s[i + 2] === "<") {
          redirect = "text";
          i += 2;
          continue;
        }
        return { opaque: "a here-document (<<)" };
      }
      redirect = c === ">" ? "write" : "read";
      if (c === ">" && (next === ">" || next === "|")) i++;
      else if (next === "&") {
        // >&2, <&0: a descriptor (but >&file writes the file)
        redirect = c === ">" ? "dup" : "read";
        i++;
      } else if (c === "<" && next === ">") {
        redirect = "write";
        i++;
      }
      continue;
    }
    if (c === "$" && next === "'") {
      const quote = ansiText(s, i + 1);
      if (!quote) return { opaque: "an unclosed quote" };
      add(quote.text);
      dynamic ||= !quote.known;
      i = quote.end;
      continue;
    }
    // $"…" is a text to be translated: the quotes that come next say it
    if (c === "$" && next === '"') continue;
    if (c === "$" && /[\w{[@*#?$!-]/.test(next ?? "")) {
      VARIABLE.lastIndex = i;
      const variable = /[{[]/.test(next!) ? VARIABLE.exec(s)?.[0] : c + next;
      if (!variable) return { opaque: WORKED_OUT };
      // its ? and its * are not wildcards: echo $?
      add(variable);
      dynamic = true;
      i += variable.length - 1;
      continue;
    }
    word += c;
    pattern += c;
    inWord = true;
  }
  endPart();
  for (const p of parts) if (p.words.length && KEYWORDS.has(p.words[0]!)) return { opaque: `shell syntax (${p.words[0]})` };
  return { parts };
}

/** What a "don't ask again" covers: every command starting with these words, or exactly this one. */
export interface CommandRule {
  words: string[];
  exact: boolean;
}

/** Commands whose arguments are the whole danger (rm, sudo…) or that run other code (bash -c, xargs): exactly as asked. */
const EXACT = new Set([
  ..."rm rmdir mv cp dd ln chmod chown chgrp truncate shred mkfs fdisk diskutil sudo su doas kill pkill killall shutdown reboot halt".split(" "),
  ..."eval exec source . xargs env nohup nice timeout watch command builtin time find sh bash zsh fish dash ssh scp sftp osascript".split(" "),
]);
const ASSIGNMENT = /^[A-Za-z_]\w*=/;

/** A first word a rule allows only exactly: a program that removes, runs others or leaves the machine, or a NAME=value. */
export const exactOnly = (word: string): boolean => EXACT.has(word) || ASSIGNMENT.test(word);

/** A word that names a subcommand or a file of the project: no flags, no ~, no absolute path, no ".." */
const PLAIN = /^(?!.*\.\.)[\w@+.][\w.:@+\/-]*$/;
const MAX_PREFIX = 3;

/** The rule a "don't ask again" would add for this part; none when it cannot be told apart from others. */
export function ruleFor(part: CommandPart): CommandRule | undefined {
  const { words, dynamic } = part;
  if (!words.length || dynamic[0]) return undefined;
  const exactly = (): CommandRule | undefined => (dynamic.some(Boolean) ? undefined : { words, exact: true });
  // {rm,-rf} x is an rm: what its first word opens into is not a command to allow by its start
  if (ASSIGNMENT.test(words[0]!) || EXACT.has(words[0]!) || opens(part.patterns.words[0]!)) return exactly();
  let n = 1;
  while (n < Math.min(words.length, MAX_PREFIX) && !dynamic[n] && PLAIN.test(words[n]!)) n++;
  // a single word would allow too much: "npm --version" would let "npm publish" through, "python3 -c …" any code
  if (n === 1) return exactly();
  return { words: words.slice(0, n), exact: false };
}

/** Whether a rule lets this part run. */
export function covers(rule: CommandRule, part: CommandPart): boolean {
  if (rule.exact) return rule.words.length === part.words.length && rule.words.every((w, i) => w === part.words[i] && !part.dynamic[i]);
  return rule.words.every((w, i) => w === part.words[i] && !part.dynamic[i]);
}

/** Whether a path is outside the working folder (or can't be known: it has a variable). */
function outside(path: string, root: string): boolean {
  if (path.includes("$")) return true;
  const rel = relative(root, resolve(root, path.replace(/^~(?=\/|$)/, process.env.HOME ?? "~")));
  return rel.startsWith("..") || isAbsolute(rel);
}

/** The words bash makes of one, in the folder `cwd`; undefined when they can't be known. */
const opened = (pattern: string, cwd: string, root: string) => expand(pattern, cwd, (path) => argOutside(path, false, root));

/** Files a part writes outside the working folder: those always ask. `from`: the folders it may run in (foldersAfter). */
export function writesOutside(part: CommandPart, root: string, from: string[] = [root]): string[] {
  return part.writes.filter((w, i) => outside(w, root) || from.some((cwd) => opened(part.patterns.writes[i]!, cwd, root)?.some((f) => outside(f, root)) ?? true));
}

/** The links a part writes through to a place outside the folder; the files are inside by their names. */
export function linksWritten(part: CommandPart, root: string, from: string[] = [root]): WayOut[] {
  const links = new Links(root);
  return from.flatMap((cwd) => part.patterns.writes.flatMap((w) => (opened(w, cwd, root) ?? []).flatMap((f) => links.wayOut(absolute(f, cwd)) ?? [])));
}

/** A word as an absolute path, its .. and its links as they are: what comes after a link's name is where it leads. */
const absolute = (word: string, cwd: string) => (word.startsWith("/") ? word : `${cwd}/${word}`);

/** The folders the next part of the line may run in: a cd goes to another, if it works and is not in a pipe. */
export function foldersAfter(part: CommandPart, root: string, from: string[]): string[] {
  if (!/^(cd|pushd)$/.test(part.words[0] ?? "")) return from;
  const to = from.flatMap((cwd) => part.patterns.words.slice(1).flatMap((p, i) => (part.dynamic[i + 1] ? [] : (opened(p, cwd, root) ?? []))).map((w) => resolve(cwd, w)));
  return [...new Set([...from, ...to.filter((dir) => !outside(dir, root) && existsSync(dir))])];
}

/**
 * Commands that only read, which run without asking (as in Claude Code) when what they read is inside the working
 * folder. Each one is here because none of its options writes or runs something, or because those options are
 * checked below (UNSAFE).
 */
const READERS = new Set(
  "ls pwd cat head tail wc stat file tree du df which whereis type echo printf whoami id hostname uname date uptime basename dirname realpath readlink sort uniq cut nl diff cmp comm grep egrep fgrep rg jq md5 md5sum shasum sha1sum sha256sum strings od hexdump ps true false test [ sleep cd column tr find".split(" "),
);
/**
 * Options that make one of them write, delete or run another command, or read the files another file names. One letter
 * may come with others (sort -no out), and a long name may be cut (--outp=out).
 */
const UNSAFE: Record<string, RegExp> = {
  find: /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/,
  // --compress-program runs a program; --files0-from
  sort: /^(-[^-]*o|--o|--co|--fil)/,
  // -R writes a 00Tree.html in each folder
  tree: /^-[^-]*[oR]/,
  rg: /^--(pre|hostname-bin)/,
  // -C writes a compiled magic file; -f, --files-from
  file: /^(-[^-]*[Cf]|--co|--f)/,
  wc: /^--f/,
  du: /^--f/,
  // -c checks the files of a list
  ...Object.fromEntries("md5sum shasum sha1sum sha256sum".split(" ").map((sum) => [sum, /^(-[^-]*c|--c)/])),
  // a program may import a file from anywhere: import "d" as $d {search:"/etc"}; -f has the program in a file
  jq: /^(-[^-]*f|--from)|(?<!")\b(import|include)\s*["#@]/,
  // -f prints the lines of a file that are no date; not the s of -Iseconds
  date: /^(-[uRjn]*[sf]|--[sf])/,
  hostname: /^(-[^-]*[Fb]|--[fb])/,
  // the name of a variable may have a command in it: x[$(…)], even in quotes
  test: /^-v$/,
  "[": /^-v$/,
  printf: /^-v/,
};
/** They do not read files: what they are given is text, not a path. */
const NO_PATHS = new Set("echo printf which whereis type basename dirname sleep true false uname whoami id hostname date ps uptime pwd tr".split(" "));
/** git subcommands that only look; branch, tag, remote and stash only with what lists. */
const GIT_READ = new Set("status diff log show blame ls-files ls-tree rev-parse describe shortlog grep show-ref cat-file check-ignore".split(" "));
const GIT_LISTS: Record<string, RegExp> = {
  branch: /^(-a|-r|-v|-vv|--all|--remotes|--list|--verbose|--show-current|--no-color|--color)$/,
  tag: /^(-l|--list)$/,
  remote: /^(-v|--verbose)$/,
};

/** A word given to a command, as a path (the value of --file=path and of -f../path too): is it outside? */
function argOutside(word: string, dyn: boolean, root: string): boolean {
  if (dyn) return true;
  if (/^-[^-]/.test(word)) {
    if (/(^-[A-Za-z]+|\/)\.\.(\/|$)/.test(word)) return true;
    // -f/etc/hosts, when it is there: the / of cut -d/ and of git log -Ssrc/a is not where a path starts
    const path = /^-[A-Za-z]+(\/.+)/.exec(word)?.[1];
    if (path && outside(path, root) && existsSync(path)) return true;
  }
  const value = word.startsWith("-") ? (word.includes("=") ? word.slice(word.indexOf("=") + 1) : "") : word;
  if (!value || !/^[~\/]|(^|\/)\.\.(\/|$)/.test(value)) return false;
  return outside(value, root);
}

function gitReads(args: string[], dyn: boolean[], root: string): boolean {
  let i = 0;
  // git's own options before the subcommand: only these
  for (; i < args.length && args[i]!.startsWith("-"); i++) {
    if (args[i] === "--no-pager" || args[i] === "-P") continue;
    if (args[i] === "-C" && i + 1 < args.length && !argOutside(args[i + 1]!, dyn[i + 1]!, root)) {
      i++;
      continue;
    }
    return false;
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  const restDyn = dyn.slice(i + 1);
  if (!sub || dyn[i]) return false;
  if (rest.some((a, k) => argOutside(a, restDyn[k]!, root) || /^--(output|ext-diff)/.test(a))) return false;
  // git grep -O opens what it finds with a program
  if (sub === "grep" && rest.some((a) => /^(-[^-]*O|--op)/.test(a))) return false;
  if (GIT_READ.has(sub)) return true;
  if (GIT_LISTS[sub]) return rest.every((a) => GIT_LISTS[sub]!.test(a));
  if (sub === "stash") return rest[0] === "list" || rest[0] === "show";
  if (sub === "worktree") return rest[0] === "list";
  return false;
}

/**
 * Whether a part only reads, inside the working folder: then it runs without asking, as in Claude Code. It is looked at
 * as bash will run it, with its words opened, in each of the folders it may run in (`from`). Undefined when it does
 * not; else the links in the folder that it goes through to a place outside, which are asked about.
 */
export function readsThrough(part: CommandPart, root: string, from: string[] = [root]): WayOut[] | undefined {
  if (!part.words.length || part.dynamic[0] || part.writes.length) return undefined;
  const links = new Links(root);
  const ways = new Map<string, WayOut>();
  for (const cwd of from) {
    const files: string[] = [];
    for (const r of part.patterns.reads) {
      const given = opened(r, cwd, root);
      if (!given || given.some((f) => outside(f, root))) return undefined;
      files.push(...given);
    }
    const words: string[] = [];
    /** The same words, by the one that was written: s* may be many. */
    const written: string[][] = [];
    const dynamic: boolean[] = [];
    const listed: string[] = [];
    for (const [i, p] of part.patterns.words.entries()) {
      const dyn = part.dynamic[i]!;
      const given = dyn ? [part.words[i]!] : opened(p, cwd, root);
      // a wildcard lists a folder for any command, even one that reads no file: echo ../*
      if (!given || (isWild(p) && given.some((w) => argOutside(w, dyn, root)))) return undefined;
      words.push(...given);
      written.push(given);
      dynamic.push(...given.map(() => dyn));
      if (isWild(p)) listed.push(...given.filter((w) => w.includes("/")).map(dirname));
    }
    if (!wordsRead(words, dynamic, root)) return undefined;
    const found = linksFollowed(written, cwd, links);
    if (!found) return undefined;
    const read = [...files, ...listed, ...(NO_PATHS.has(words[0]!) ? [] : words.slice(1).flatMap(asPaths))];
    for (const way of [...found, ...read.flatMap((w) => links.wayOut(absolute(w, cwd)) ?? [])]) if (!ways.has(way.to)) ways.set(way.to, way);
  }
  return [...ways.values()];
}

/** Whether a part only reads, and nothing outside the folder, not even by a link. */
export const readsOnly = (part: CommandPart, root: string, from?: string[]): boolean => readsThrough(part, root, from)?.length === 0;

/** What a word may name: itself (after a --, also with a - first), or the value of an option (--file=path, -fpath, -rfpath). */
function asPaths(word: string): string[] {
  if (!word.startsWith("-")) return [word];
  if (word.includes("=")) return [word, word.slice(word.indexOf("=") + 1)];
  const letters = word.startsWith("--") ? 0 : (/^-[A-Za-z]*/.exec(word)![0].length);
  return [word, ...Array.from({ length: Math.max(0, letters - 1) }, (_, k) => word.slice(k + 2)).filter(Boolean)];
}

/** Options that make a command follow the links it finds in the folders it goes through; diff always does. */
const FOLLOWS: Record<string, RegExp> = {
  grep: /^(-[^-]*R|--der)/,
  rg: /^(-[^-]*L|--follow)/,
  find: /^(-[^-]*L|-follow)$/,
  ls: /^(-[^-]*L|--dereference)/,
  tree: /^-[^-]*l/,
  du: /^(-[^-]*L|--dereference)/,
  diff: /^/,
};

/** The grep of macOS follows links only with -S: its -R is -r, and any project with a .venv has a link out. */
const followed = (cmd: string): RegExp | undefined => (!/^[ef]?grep$/.test(cmd) ? FOLLOWS[cmd] : process.platform === "darwin" && Bun.which(cmd)?.startsWith("/usr/bin/") ? /^-[^-]*S/ : FOLLOWS.grep);

/** Letters of their options that take no value. After any other option a word may be its value: rg -A 3, tree -I dist. */
const NO_VALUE: Record<string, RegExp> = {
  grep: /^-[RSrnilLwcohHvxsqEFPaI]+$/,
  rg: /^-[LnilwcovxsSNHIFPau]+$/,
  find: /^-[HLPEXdsx]+$/,
  ls: /^-[LRlahHdA1trSFskpiG]+$/,
  tree: /^-[ladfipsughDtrcCAnFxJ]+$/,
  du: /^-[LsHhakcxmPl]+$/,
  diff: /^-[rquNaBbw]+$/,
};

/**
 * The links out of the folder that a command finds on its way, when it follows them; undefined when they can't be all
 * looked at. `words`: what each word written opened into. Given no path, the command goes through the folder it is in,
 * and a word that is also a name there may not be one: in rg -L src, src is what it looks for.
 */
function linksFollowed(words: string[][], cwd: string, links: Links): WayOut[] | undefined {
  const [[cmd, ...more], ...rest] = words as [[string, ...string[]], ...string[][]];
  const args = more.length ? [more, ...rest] : rest;
  const option = followed(cmd);
  if (!option || !args.flat().some((a) => option.test(a))) return [];
  const search = /grep$|^rg$/.test(cmd);
  const letters = NO_VALUE[/grep$/.test(cmd) ? "grep" : cmd];
  const takesNone = (w: string) => !w.startsWith("-") || w === "--" || (w.startsWith("--") ? w.includes("=") || option.test(w) : !!letters?.test(w));
  const sure = args.filter((a, i) => !a.some((w) => w.startsWith("-")) && (args[i - 1] ?? []).every(takesNone)).length;
  const given = args.flat().map((a) => absolute(a, cwd)).filter((a) => existsSync(a));
  return links.waysOutOf(given.length && sure > (search ? 1 : 0) ? given : [cwd, ...given]);
}

function wordsRead(words: string[], dynamic: boolean[], root: string): boolean {
  const [cmd, ...args] = words as [string, ...string[]];
  const dyn = dynamic.slice(1);
  if (cmd === "git") return gitReads(args, dyn, root);
  if (!READERS.has(cmd)) return false;
  if (UNSAFE[cmd] && args.some((a) => UNSAFE[cmd]!.test(a))) return false;
  const positional = args.filter((a) => !a.startsWith("-"));
  // uniq writes its second file, hostname and date set the clock or the name, cd - and cd alone leave the folder
  if (cmd === "uniq" && positional.length > 1) return false;
  if (cmd === "hostname" && positional.length) return false;
  if (cmd === "date" && positional.some((a) => !a.startsWith("+"))) return false;
  if (cmd === "cd" && (positional.length !== 1 || positional[0] === "-")) return false;
  if (NO_PATHS.has(cmd)) return true;
  return !args.some((a, k) => argOutside(a, dyn[k]!, root));
}

/** A word as it would be typed: quoted when it has spaces or symbols. */
export function shellWord(word: string): string {
  return /^[\w@%+=:,.\/-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

/** "npm run build commands", "rm -rf dist exactly", joined with "and". */
export function describeRules(rules: CommandRule[]): string {
  const items = rules.map((r) => `${r.words.map(shellWord).join(" ")}${r.exact ? " (exactly)" : " commands"}`);
  return items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : (items[0] ?? "");
}

export const sameRule = (a: CommandRule, b: CommandRule) => a.exact === b.exact && a.words.length === b.words.length && a.words.every((w, i) => w === b.words[i]);
