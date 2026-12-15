/**
 * The release binaries, what a GitHub release carries: macOS and Linux, arm64 and x64, in dist/release, with their
 * SHA-256 sums. `bun build --compile` reaches every target from one machine, and signs the darwin-arm64 one (ad hoc),
 * which Apple silicon needs to run it, on Linux as on a Mac: the release is built on Linux. The VS Code extension's
 * .vsix goes with them (scripts/vsix.ts).
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { vsix } from "./vsix.ts";

const TARGETS = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"];
const root = join(import.meta.dir, "..");
const out = join(root, "dist", "release");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const sums: string[] = [];
for (const target of TARGETS) {
  const name = `kli-${target}`;
  const build = Bun.spawnSync(
    [process.execPath, "build", "src/cli/main.ts", "--compile", `--target=bun-${target}`, "--define", 'process.env.NODE_ENV="production"', "--outfile", join(out, name)],
    { cwd: root, stdout: "inherit", stderr: "inherit" },
  );
  if (build.exitCode !== 0) process.exit(build.exitCode ?? 1);
  sums.push(`${createHash("sha256").update(readFileSync(join(out, name))).digest("hex")}  ${name}`);
}
const extension = await vsix(out);
sums.push(`${createHash("sha256").update(readFileSync(join(out, extension))).digest("hex")}  ${extension}`);
writeFileSync(join(out, "SHA256SUMS"), sums.join("\n") + "\n");
console.log(sums.join("\n"));
