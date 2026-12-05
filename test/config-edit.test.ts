import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, putLocation, putProvider, removeLocation, removeProvider, saveConfig, setFallback } from "../src/core/config.ts";
import type { Config } from "../src/core/types.ts";

const config: Config = {
  locations: {
    mac: { type: "machine", providers: { ollama: { type: "server", port: 11434, model: "lfm3" }, agy: { type: "cli", command: "agy" } } },
    gpubox: { type: "machine", ssh: "admin@192.168.10.230", providers: { ollama: { type: "server", port: 11435, tunnel: true, model: "lfm3" } } },
  },
  model: "gpubox/ollama/lfm3",
  fallback: { models: ["mac/ollama/lfm3", "mac/agy"] },
};

test("renaming a location or a provider takes the model and the fallback along", () => {
  const renamed = putLocation(config, "box", config.locations.gpubox!, "gpubox");
  expect(Object.keys(renamed.locations)).toEqual(["mac", "box"]); // same place in the list
  expect(renamed.model).toBe("box/ollama/lfm3");
  const p = putProvider(config, "mac", "antigravity", { type: "cli", command: "agy" }, "agy");
  expect(p.fallback).toEqual({ models: ["mac/ollama/lfm3", "mac/antigravity"] });
});

test("setFallback: the models written in full, the effort kept or changed, none = no fallback", () => {
  const one = setFallback(config, { models: ["mac/ollama"] });
  expect(one.fallback).toEqual({ models: ["mac/ollama/lfm3"] });
  const off = setFallback(one, { effort: false });
  expect(off.fallback).toEqual({ models: ["mac/ollama/lfm3"], effort: false });
  // new models keep the effort; repeated names go once
  expect(setFallback(off, { models: ["mac/agy", "mac/agy", "gpubox"] }).fallback).toEqual({ models: ["mac/agy", "gpubox/ollama/lfm3"], effort: false });
  expect(setFallback(off, { effort: true }).fallback).toEqual({ models: ["mac/ollama/lfm3"], effort: true });
  expect(setFallback(off, { models: [] }).fallback).toBeUndefined();
  expect(() => setFallback({ ...config, fallback: undefined }, { effort: false })).toThrow(/no fallback model/);
  expect(() => setFallback(config, { models: ["nowhere"] })).toThrow(/nowhere/);
});

test("the last model of the fallback going away leaves no fallback, and says so", () => {
  const { config: c, changed } = removeLocation({ ...config, fallback: { models: ["gpubox/ollama/lfm3"], effort: false } }, "gpubox");
  expect(c.fallback).toBeUndefined();
  expect(changed).toContain("the fallback had no other model: nothing takes what fails");
});

test("a name already taken is refused", () => {
  expect(() => putLocation(config, "mac", { type: "machine", providers: {} })).toThrow(/already exists/);
  expect(() => putProvider(config, "mac", "agy", { type: "cli", command: "claude" })).toThrow(/already has/);
});

test("deleting stops the model and the fallback from pointing there", () => {
  const { config: c, changed } = removeLocation(config, "gpubox");
  expect(c.model).toBeUndefined();
  expect(changed).toEqual(["model gpubox/ollama/lfm3 removed"]);
  const r = removeProvider(config, "mac", "agy");
  expect(r.config.fallback).toEqual({ models: ["mac/ollama/lfm3"] });
  expect(r.changed).toEqual(["left the fallback"]);
});

test("saving keeps the previous file next to it", () => {
  const dir = mkdtempSync(join(tmpdir(), "kli-save-"));
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify(config));
  saveConfig(path, putLocation(config, "vertex", { type: "google", project: "p", model: "gemini-3.5-flash" }));
  expect(Object.keys(loadConfig(path).locations)).toContain("vertex");
  expect(JSON.parse(readFileSync(`${path}.bak`, "utf8")).locations.vertex).toBeUndefined();
});
