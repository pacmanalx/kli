import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../src/core/config.ts";
import { resolveRef } from "../src/core/locations.ts";
import { checkRunbook } from "../src/core/runbook/check.ts";
import { parseRunbook } from "../src/core/runbook/parser.ts";
import { stackProblems } from "../src/core/stack.ts";

const root = join(import.meta.dir, "..");
const files = ["kli.example.json", ...readdirSync(join(root, "examples")).filter((f) => f.endsWith(".json")).map((f) => `examples/${f}`)];

const runbooks = readdirSync(join(root, "examples")).filter((f) => f.endsWith(".runbook"));

test.each(runbooks)("examples/%s reads and checks with no problem", (file) => {
  // by its whole path: a runbook it includes is next to it
  const checked = checkRunbook(parseRunbook(readFileSync(join(root, "examples", file), "utf8"), join(root, "examples", file)));
  expect(checked.errors).toEqual([]);
  expect(checked.points.length).toBeGreaterThan(0);
});

test.each(files)("%s loads as it is, and every model its stacks name is in it", (file) => {
  const config = loadConfig(join(root, file));
  const stacks = Object.entries(config.stacks ?? {});
  expect(stacks.length).toBeGreaterThan(0);
  for (const [name, stack] of stacks) {
    expect(stackProblems(name, stack)).toEqual([]);
    for (const node of Object.values(stack.nodes)) if (node.model) expect(() => resolveRef(config, node.model!)).not.toThrow();
  }
});
