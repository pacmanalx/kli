import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expand } from "../src/core/expand.ts";
import { covers, describeRules, foldersAfter, parseCommand, readsOnly, ruleFor, writesOutside, type CommandPart } from "../src/core/shell.ts";

const base = mkdtempSync(join(tmpdir(), "kli-shell-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));
/** A folder with these files, and one beside it. */
function folder(name: string, files: string[]): string {
  const root = join(base, name, "proj");
  mkdirSync(root, { recursive: true });
  for (const f of ["../outra/x", ...files]) {
    mkdirSync(join(root, f, ".."), { recursive: true });
    writeFileSync(join(root, f), "");
  }
  return root;
}
/** Whether Kli lets the line run without a question, each part where the ones before it left the line. */
function free(command: string, root: string): boolean {
  const p = parseCommand(command);
  let from = [root];
  return (
    !("opaque" in p) &&
    p.parts.every((part) => {
      const here = from;
      from = foldersAfter(part, root, from);
      return readsOnly(part, root, here);
    })
  );
}

const parts = (command: string): CommandPart[] => {
  const p = parseCommand(command);
  if ("opaque" in p) throw new Error(`opaque: ${p.opaque}`);
  return p.parts;
};
const words = (command: string) => parts(command).map((p) => p.words.join(" "));
const rule = (command: string) => {
  const r = ruleFor(parts(command)[0]!);
  return r && `${r.words.join(" ")}${r.exact ? " (exactly)" : ""}`;
};

test("a line is split into its parts, with the quotes taken off and the redirections apart", () => {
  expect(words(`cd web && npm run build; npm test | tee out.log & echo "a  b" 'c;d' \\; x`)).toEqual(["cd web", "npm run build", "npm test", "tee out.log", "echo a  b c;d ; x"]);
  expect(words("a || b\nc |& d")).toEqual(["a", "b", "c", "d"]);
  const [build] = parts("npm run build > build.log 2>&1");
  expect(build).toMatchObject({ words: ["npm", "run", "build"], writes: ["build.log"] });
  expect(parts("make 2>/dev/null >>out.txt &> all.log")[0]!.writes).toEqual(["out.txt", "all.log"]);
  expect(parts("grep x <<< 'text' < in.txt # a comment > nothing")[0]).toMatchObject({ words: ["grep", "x"], writes: [] });
  expect(parts('echo $HOME "${X}" \'$Y\'')[0]!.dynamic).toEqual([false, true, true, false]);
});

test("what can hide another command is opaque: always asked", () => {
  for (const c of ["echo $(rm -rf ~)", "echo `id`", "diff <(ls a) <(ls b)", "(cd x && rm y)", "cat <<EOF\nx\nEOF", "for f in *; do rm $f; done", "if true; then x; fi", "echo 'open"])
    expect("opaque" in parseCommand(c)).toBe(true);
});

test("the rule: the command and its subcommands; exactly as asked when one word would allow too much", () => {
  expect(rule("npm run build -- --prod")).toBe("npm run build");
  expect(rule("git push --force origin main")).toBe("git push");
  expect(rule("gcloud run deploy api --region us-central1")).toBe("gcloud run deploy");
  expect(rule("python3 scripts/deploy.py --env prod")).toBe("python3 scripts/deploy.py");
  expect(rule("npm --version")).toBe("npm --version (exactly)");
  expect(rule("python3 -c 'import os'")).toBe("python3 -c import os (exactly)");
  expect(rule("make")).toBe("make (exactly)");
  expect(rule("rm -rf dist")).toBe("rm -rf dist (exactly)");
  expect(rule("ssh desk 'systemctl restart app'")).toBe("ssh desk systemctl restart app (exactly)");
  expect(rule("NODE_ENV=production npm run build")).toBe("NODE_ENV=production npm run build (exactly)");
  expect(rule("cat ../../etc/passwd")).toBe("cat ../../etc/passwd (exactly)");
  expect(rule("rm -rf $DIR")).toBeUndefined();
  expect(rule("$CMD build")).toBeUndefined();
});

test("a rule covers the commands that start with it, never a different subcommand", () => {
  const build = ruleFor(parts("npm run build")[0]!)!;
  expect(covers(build, parts("npm run build --watch")[0]!)).toBe(true);
  expect(covers(build, parts("npm publish")[0]!)).toBe(false);
  expect(covers(build, parts("npm run build:prod")[0]!)).toBe(false);
  expect(covers(build, parts("npm run $X")[0]!)).toBe(false);
  const rm = ruleFor(parts("rm -rf dist")[0]!)!;
  expect(covers(rm, parts("rm -rf dist")[0]!)).toBe(true);
  expect(covers(rm, parts("rm -rf dist ~")[0]!)).toBe(false);
  expect(describeRules([build, rm])).toBe("npm run build commands and rm -rf dist (exactly)");
});

test("redirections that write outside the folder are found", () => {
  const [p] = parts("echo x > ~/.zshrc 2>&1 >> notes.txt > /tmp/a > $OUT");
  expect(writesOutside(p!, "/work/project")).toEqual(["~/.zshrc", "/tmp/a", "$OUT"]);
});

test("commands that only read inside the folder: as in Claude Code, they need no permission", () => {
  const root = "/work/project";
  const reads = (command: string) => parts(command).every((p) => readsOnly(p, root));
  for (const c of ["ls -la", "ls src", "pwd", "cat README.md | head -20", "git status", "git --no-pager log --oneline -5", "git diff HEAD~1 -- src", "git branch -a", "find . -name '*.ts'", "grep -rn TODO src", "wc -l src/*.ts", "cd src && ls", "echo /etc/passwd", "du -sh .", "tree -L 2", "rg vendas"])
    expect([c, reads(c)]).toEqual([c, true]);
  for (const c of [
    "ls ~",
    "cat /etc/passwd",
    "cat ../../secret",
    "cd .. && ls",
    "cd",
    "ls > files.txt",
    "cat < /etc/hosts",
    "find . -delete",
    "find . -exec rm {} ;",
    "sort -o out.txt in.txt",
    "uniq in.txt out.txt",
    "rg --pre ./run.sh x",
    "git push",
    "git branch novo",
    "git -c alias.x=!rm x",
    "git diff --output=x.patch",
    "cat $FILE",
    "npm run build",
    "sed -i s/a/b/ x",
    "date 1030120026",
    "ls && rm x",
  ])
    expect([c, reads(c)]).toEqual([c, false]);
});

test("a word is looked at as bash opens it: the same words as the bash of this machine, or more", () => {
  const root = folder("bash", ["a", "b", "ab", "1", ".h", "d/a", "d/b1", "d/.x/b", "A", "é", "[a]", "{a,b}", "~q", "a b"]);
  const words = ["{a,b}", "{a,b}{1,2}", "x{a,{b,c}}y", "{a}", "{}", "{},b}", "{a},b}", "{{a,b}", "{a,b}}", "{a{b,c}}", "{a,b", "a,b}", "{a\\,b}", "'{a,b}'", "{'a,b',c}", "\\{a,b}", "{1..3}", "{3..1}", "{01..03}", "{a..c}", "{1..a}", "{a..{b,c}}", "{a..b','c}", '{..a","}', '{../outra/[x","]}', "{a..b\\,c}", "{../}{a,b}", "{../x}{,}b", "{3..1..2}{a,b}", "{x..{1..3}}{a,b}", '{a","b}', '{a..{b","c}}', "{../x,y}", "{..,d}/x", "-{n,o}", "*", "*/", "*/*", "d/*", ".*", ".?", ".[.]", ".[!.]*", "?", "??", "[ab]", "[!a]", "[^a]*", "[a-c]", "[[:alpha:]]", "[]a]", "[a", "\\[a\\]", "'*'", "\\*", "a\\ b", "\"a b\"", "d/*/b", "d/.*/b", "../*/x", "../o*", ".?/outra/*", ".?/{outra,proj}/?", "nada*", "{d,.?/outra}/*", "é*"];
  const run = Bun.spawnSync(["bash", "-c", words.map((w) => `printf '%s\\n' ${w}; echo @@`).join("\n")], { cwd: root });
  const given = run.stdout.toString().split("@@\n");
  for (const [i, word] of words.entries()) {
    const part = parts(`ls ${word}`)[0]!;
    const kli = expand(part.patterns.words[1]!, root, () => false)!.map((w) => w.replace(/^\.\/~/, "~"));
    const bash = given[i]!.split("\n").slice(0, -1);
    expect({ word, missed: bash.filter((w) => !kli.includes(w)) }).toEqual({ word, missed: [] });
  }
  // what can't be known: another person's home, and more words than it is worth looking at
  for (const word of ["~root/x", "{1..999999}", "{1..999}{1..999}"]) expect({ word, words: expand(word, root, () => false) }).toEqual({ word, words: undefined });
});

test("a command that leaves the folder only once bash has opened its words asks; what stays in it is free", () => {
  const root = folder("sai", ["src/x", "src/a.ts", "b.ts", "~$nota.docx"]);
  for (const c of ["cat {../outra,src}/x", "ls .?/outra", "ls .{.,}/outra", "cat .*/outra/x", "ls src/.?/../outra", "cat ~root/.profile", "cat {~root,src}/x", 'cat {../outra/[x","]}', "cat {src/../../outra/[x','],}", "cat < .?/outra/x", "cat < {/etc/hosts,}", "cat $'/etc/hosts'", "cat $'\\x2fetc/hosts'", 'cat $"/etc/hosts"', "cd src && cat .?/../outra/x", "cd s* && ls .?/../outra"])
    expect([c, free(c, root)]).toEqual([c, false]);
  // a wildcard lists a folder for a command that reads no file
  for (const c of ["echo ../outra/*", "echo .?/outra/*", "echo /etc/*", "printf '%s ' ../*", "echo $HOME/*"]) expect([c, free(c, root)]).toEqual([c, false]);
  // and an option that writes or deletes is one however it is written
  for (const c of ["find . {-delete,-print}", "sort {-o,out} b.ts", "sort -{n,o} out b.ts", 'sort {-ozz..","} b.ts', "uniq {a,b}.ts", "uniq src/*"]) expect([c, free(c, root)]).toEqual([c, false]);
  for (const c of ["cat {src/a,b}.ts", "ls *", "ls */*.ts", "ls -d .[!.]*", "ls src/{x,a.ts}", "grep -rn 'a{1,2}.*' src", 'grep -rn "fo*[0-9]" .', "grep -n $'\\t' b.ts", "find . -name '*.ts'", "ls app/[id]/page.tsx", "echo $?", "ls; echo \"exit: $?\"", "echo ${HOME}", "echo ${USER:-x}", "echo /etc/hosts ../x {a,b}", "cd src && ls *", "git diff HEAD~1 -- src/*.ts"])
    expect([c, free(c, root)]).toEqual([c, true]);
  // where a line writes, too
  for (const c of ["echo x > .?/outra/x", "echo x > {../outra,}/x", "echo x > ~root/x"]) expect([c, writesOutside(parts(c)[0]!, root).length]).toEqual([c, 1]);
  expect(writesOutside(parts("echo x > 'app/[id]/page.tsx'")[0]!, root)).toEqual([]);
  // {rm,-rf} x is an rm: allowed only as it was asked
  expect(rule("{rm,-rf} dist")).toBe("{rm,-rf} dist (exactly)");
});

test("no way of quoting hides a command from Kli: the hidden touch runs only in the lines it asks about", () => {
  const root = folder("aspas", []);
  const lines = [`echo $'a\\' 'b ; touch z #'`, `echo $'\\'' ; touch z #'`, "echo ${x:-a #} ; touch z", 'echo "${x:-"a #"}" ; touch z', "echo ${x:-'}' #} ; touch z"];
  for (const c of lines) {
    Bun.spawnSync(["bash", "-c", c], { cwd: root });
    expect({ c, hidden: existsSync(join(root, "z")), free: free(c, root) }).toEqual({ c, hidden: true, free: false });
    rmSync(join(root, "z"));
  }
  for (const c of ["echo ${x@P}", 'echo "${x@P}"', "echo $[1]", "echo ${x:-<(id)}"]) expect([c, "opaque" in parseCommand(c)]).toEqual([c, true]);
  expect(parts(`echo $'it\\'s\\n' $"a b"`)[0]).toMatchObject({ words: ["echo", "it's\n", "a b"], dynamic: [false, false, false] });
});

test("an option that writes, or runs a program, is found with other letters, cut short, or with its value next to it", () => {
  const root = folder("opcoes", ["in", "src/a"]);
  for (const c of ["sort -no out in", "sort -uoout in", "sort --outp=out in", "sort --compress-program=./x in", "sort --files0-from=in", "tree -ao out", "tree -R -L 1", "rg --hostname-bin=./x a", "file -bC -m in", "date -us 10:00", "date -f/etc/hosts", "date --file=/etc/hosts", "hostname -Fin", "git grep -O./x a", "git grep -nO a", "git grep --open-files-in-pager=./x a", "test -v 'x[$(id)]'", "[ -v 'x[$(id)]' ]", "printf -v 'x[$(id)]' y", "grep -f/etc/hosts in", "grep -rf../outra/x .", "grep -f./../../outra/x in", "git log -S../../x"])
    expect([c, free(c, root)]).toEqual([c, false]);
  for (const c of ["sort -rnk2 in", "sort -t, -k1,1n in", "sort --check in", "tree -L 2", "tree -a --noreport", "file -b in", "date -Iseconds", "date -u +%s", "date -R", "hostname -f", "git grep -n a", "git grep -io a", "git log -Ssrc/a", "git log -5 ..main", "cut -d/ -f1 in", "grep -Isrc/a in", "grep -rno a .", "[ -f in ]", "test -d src", "printf '%s-v' x", "head -5 in", "rg -g'!dist' a"])
    expect([c, free(c, root)]).toEqual([c, true]);
});

test("a file that names the files to read asks: they may be anywhere; so does a jq program that imports", () => {
  const root = folder("listas", ["in", "lista", "f.jq"]);
  for (const c of ["file -f lista", "file -bf lista", "file -flista", "file --files-from lista", "file --f lista", "file --co -m in", "wc --files0-from=lista", "wc -l --f=lista", "du --files0-from=lista", "du --fi=lista", "md5sum -c lista", "shasum -a 256 -c lista", "sha256sum --check lista", "sha1sum --c lista", "jq -n 'import \"d\" as $d {search:\"../outra\"}; $d'", "jq -n 'include \"m\" {search:\"/etc\"}; x'", "jq -n 'import#\n\"d\" as $d; $d'", "jq -nf f.jq", "jq --from-file f.jq in"])
    expect([c, free(c, root)]).toEqual([c, false]);
  for (const c of ["file -b in", "file -F : in", "wc -lc in", "du -sh .", "shasum -a 256 in", "md5sum in", "jq .include in", "jq -r '.import, .a' in", "jq -c '.[\"include\"]' in"])
    expect([c, free(c, root)]).toEqual([c, true]);
});

test("a command that follows links is looked at where it goes: a word may be the text or an option's value, and no path", () => {
  const root = folder("segue", ["src/a", "docs/b", "pkg/c", "1"]);
  symlinkSync("../../outra", join(root, "pkg/fora"));
  symlinkSync("../outra", join(root, "-fora"));
  const grep = process.platform === "darwin" && Bun.which("grep")?.startsWith("/usr/bin/") ? "grep -rS" : "grep -R";
  const asks = ["rg -L src", "rg --follow src", "rg -L sr*", "rg -L s{rc,rc}", "rg -L -A 1 src", "rg -L -g src docs", "rg -L -e src", "{rg,-L} src", "cd src && rg -L ../docs ..", `${grep} src`, `${grep}n src`, `${grep} -A 1 src`, `${grep} -m 1 src`, "find -L -name src", "find -L -type d -newer src", "tree -l -I src", "tree -l -P src", "tree -l -L 1", "du -L -I src", "du -aL -d 1", "ls -LR -I src", "ls -LR", "rg -L x pkg", "ls -RL docs pkg", "cat -- -fora/x", "ls -- -fora/"];
  for (const c of asks) expect([c, free(c, root)]).toEqual([c, false]);
  // with its path given, only what is in it counts
  for (const c of ["rg -L src docs", "rg -Ln src src docs", "rg -L a{1,2} src", "rg --follow -g'!x' -n x src", `${grep} src docs`, `${grep}n --include=*.ts a src`, "find -L src -name a", "find -L ./src ./docs -type f", "tree -l src", "tree -la src -I dist", "du -shL src", "ls -lRL src docs", "diff -r src docs", "diff src docs", "rg src", "grep -rn src", "find . -name src"])
    expect([c, free(c, root)]).toEqual([c, true]);
});

// the grep of GNU, whose long names may be cut
if (process.platform !== "darwin")
  test("grep --der follows links as --dereference-recursive does", () => {
    const root = folder("corta", ["src/a"]);
    symlinkSync("../outra", join(root, "fora"));
    for (const c of ["grep --dereference-recursive x", "grep --der x", "grep --deref src"]) expect([c, free(c, root)]).toEqual([c, false]);
  });
