import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBrowser } from "../src/cli/model-browser.ts";
import type { Overlay } from "../src/cli/overlay.ts";
import { loadConfig, putLocation, putMcpServer, putProvider, removeLocation, removeMcpServer, setModel } from "../src/core/config.ts";
import { Core } from "../src/core/index.ts";
import type { Config } from "../src/core/types.ts";

const dir = mkdtempSync(join(tmpdir(), "kli-default-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const config: Config = {
  locations: {
    desk: { type: "machine", ssh: "desk", providers: { "llama.cpp": { type: "server", port: 8080, tunnel: true, model: "qwen" } } },
    vertex: { type: "google", project: "p", model: "gemini-3.5-flash-lite" },
  },
  model: "desk/llama.cpp/qwen",
};

test("the model chosen is the default from then on: in the file, for the next session", () => {
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify(config));
  const core = new Core(loadConfig(path), path);
  expect(core.setDefaultModel("vertex/gemini-4-argon")).toBe("vertex/google/gemini-4-argon");
  expect(core.defaultModel()).toBe("vertex/google/gemini-4-argon");
  // a new session, as after leaving and coming back
  expect(new Core(loadConfig(path), path).defaultModel()).toBe("vertex/google/gemini-4-argon");
  expect(JSON.parse(readFileSync(`${path}.bak`, "utf8")).model).toBe("desk/llama.cpp/qwen");
});

test("/trackmode stays in the config for the next sessions, and off takes it out", () => {
  const { path, a, b, file } = two(config);
  expect(a.config.trackmode).toBeUndefined();
  b.setEntropy("lab", "http://gpubox:8787");
  a.setTrackmode(true);
  expect(file()).toMatchObject({ trackmode: true, entropy: { lab: { url: "http://gpubox:8787" } } });
  expect(new Core(loadConfig(path), path).config.trackmode).toBe(true);
  a.setTrackmode(false);
  expect("trackmode" in file()).toBe(false);
  writeFileSync(path, JSON.stringify({ ...config, trackmode: "on" }));
  expect(() => loadConfig(path)).toThrow('"trackmode" is true or false');
});

test("a model the config does not have is refused", () => {
  expect(() => setModel(config, "nowhere/x")).toThrow(/not declared/);
  expect(setModel(config, "desk").model).toBe("desk/llama.cpp/qwen");
});

/** Two klis open on one config file. */
function two(config: Config): { path: string; a: Core; b: Core; file: () => Config } {
  const path = join(mkdtempSync(join(dir, "two-")), "config.json");
  writeFileSync(path, JSON.stringify(config));
  return { path, a: new Core(loadConfig(path), path), b: new Core(loadConfig(path), path), file: () => JSON.parse(readFileSync(path, "utf8")) as Config };
}

test("an open kli saves only what it changes: what another one wrote since stays", () => {
  const { a, b, file } = two(config);
  b.change((c) => putMcpServer(c, "rag", { command: "uvx", args: ["rag-mcp"] }));
  b.setFallback({ models: ["vertex"] });
  b.setEntropy("lab", "http://gpubox:8787");
  a.setDefaultModel("vertex/gemini-4-argon");
  expect(file()).toMatchObject({
    model: "vertex/google/gemini-4-argon",
    mcpServers: { rag: { command: "uvx", args: ["rag-mcp"] } },
    fallback: { models: ["vertex/google/gemini-3.5-flash-lite"] },
    entropy: { lab: { url: "http://gpubox:8787" } },
  });
  // and it goes on with all of it
  expect(a.config.mcpServers).toEqual({ rag: { command: "uvx", args: ["rag-mcp"] } });
  // what the other took out does not come back
  b.change((c) => removeMcpServer(c, "rag"));
  a.setEntropy("lab");
  expect(file().mcpServers).toBeUndefined();
  expect(file().entropy).toBeUndefined();
});

test("another kli's /model is for the next sessions: the one open keeps the model that answers in it", () => {
  const { path, a, b, file } = two(config);
  b.setDefaultModel("vertex/gemini-4-argon");
  a.setEntropy("lab", "http://gpubox:8787");
  expect(file().model).toBe("vertex/google/gemini-4-argon");
  expect(a.defaultModel()).toBe("desk/llama.cpp/qwen");
  expect(new Core(loadConfig(path), path).defaultModel()).toBe("vertex/google/gemini-4-argon");
  // a rename is followed here too, and leaves the file's model alone
  a.change((c) => putLocation(c, "box", c.locations.desk!, "desk"));
  expect(a.defaultModel()).toBe("box/llama.cpp/qwen");
  expect(file().model).toBe("vertex/google/gemini-4-argon");
  // its own /model goes to the file, also when the file already said it
  expect(a.setDefaultModel("vertex/gemini-4-argon")).toBe("vertex/google/gemini-4-argon");
  expect(a.defaultModel()).toBe("vertex/google/gemini-4-argon");
  // the model that answers goes away: the file's answers
  b.refresh();
  b.setDefaultModel("box");
  a.change((c) => removeLocation(c, "vertex").config);
  expect(a.defaultModel()).toBe("box/llama.cpp/qwen");
  expect(file().model).toBe("box/llama.cpp/qwen");
});

test("a kli with no model in the config keeps answering with the first location's when another chooses one", () => {
  const { a, b } = two({ locations: config.locations });
  b.setDefaultModel("vertex");
  a.setEntropy("lab", "http://gpubox:8787");
  expect(a.defaultModel()).toBe("desk/llama.cpp/qwen");
});

test("a config file that does not load now is left as it is, and the change says why", () => {
  const { path, a } = two(config);
  writeFileSync(path, '{ "locations": ');
  expect(() => a.setEntropy("lab", "http://gpubox:8787")).toThrow(/nothing was saved, because the config file changed and does not load now: cannot read/);
  expect(readFileSync(path, "utf8")).toBe('{ "locations": ');
  expect(a.config.entropy).toBeUndefined();
  a.refresh(); // nothing changes, nothing breaks
  expect(a.defaultModel()).toBe("desk/llama.cpp/qwen");
  // a file that is gone is written again
  rmSync(path);
  a.setEntropy("lab", "http://gpubox:8787");
  expect(loadConfig(path)).toMatchObject({ model: "desk/llama.cpp/qwen", entropy: { lab: { url: "http://gpubox:8787" } } });
});

test("refresh takes what the file has now, and keeps the same config when nothing changed", () => {
  const { a, b } = two(config);
  const before = a.config;
  a.refresh();
  expect(a.config).toBe(before);
  b.change((c) => putProvider(c, "desk", "ollama", { type: "server", port: 11434, tunnel: true }));
  a.refresh();
  expect(Object.keys((a.config.locations.desk as { providers: object }).providers)).toEqual(["llama.cpp", "ollama"]);
});

/** /model's screens on a core: the keys go to the newest one, as in the full screen. */
function browse(core: Core) {
  const overlays: Overlay[] = [];
  openBrowser({ core, current: () => core.defaultModel(), choose: () => {}, moved: () => {}, push: (o) => overlays.push(o), pop: () => void overlays.pop(), close: () => void overlays.splice(0), update: () => {} });
  return {
    keys: (...keys: string[]) => keys.forEach((k) => overlays.at(-1)!.key(k)),
    shown: () => overlays.at(-1)!.rows(120, 40).rows.join("\n").replace(/\x1b\[[0-9;]*m/g, ""),
  };
}
const DOWN = "\x1b[B";

test("/model: a location's form saves what it shows, and leaves the providers another kli added", async () => {
  const { a, b, file } = two(config);
  const { keys, shown } = browse(a);
  keys("text:e");
  expect(shown()).toContain("Edit location · desk");
  // the form is open when another kli finds a server on the same machine, and takes the other location out
  b.change((c) => putProvider(c, "desk", "ollama", { type: "server", port: 11434, tunnel: true }));
  b.change((c) => removeLocation(c, "vertex").config);
  // Save is the first button, under the five fields
  keys(DOWN, DOWN, DOWN, DOWN, DOWN, "\r");
  await Bun.sleep(0);
  expect(shown()).toContain("saved desk");
  expect(Object.keys(file().locations)).toEqual(["desk"]);
  expect(Object.keys((file().locations.desk as { providers: object }).providers)).toEqual(["llama.cpp", "ollama"]);
});

test("/model: opening it shows what another kli saved, and a location gone while it was open says so", () => {
  const { a, b, file } = two(config);
  b.change((c) => putProvider(c, "desk", "ollama", { type: "server", port: 11434, tunnel: true }));
  const { keys, shown } = browse(a);
  expect(shown()).toContain("llama.cpp · ollama");
  // into desk, and a provider saved there reads the file again, which lost vertex meanwhile
  keys("\r");
  b.change((c) => removeLocation(c, "vertex").config);
  keys("text:e");
  expect(shown()).toContain("Edit provider · desk/llama.cpp");
  keys(DOWN, DOWN, DOWN, DOWN, DOWN, "\r");
  expect(shown()).toContain("saved desk/llama.cpp");
  expect(Object.keys(file().locations)).toEqual(["desk"]);
  keys("\x1b", DOWN, "\r");
  expect(shown()).toContain("vertex is no longer in the config");
});
