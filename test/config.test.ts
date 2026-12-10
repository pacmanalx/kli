import { expect, test } from "bun:test";
import { entropyName, entropyUrl, setEntropy, validateConfig } from "../src/core/config.ts";
import { connectionNow, resolveRef } from "../src/core/locations.ts";
import { CLI_PRESETS } from "../src/core/presets.ts";
import { ConfigError } from "../src/core/types.ts";

const base = () => ({
  locations: {
    mac: { type: "machine", providers: { ollama: { type: "server", port: 11434, model: "lfm3" } } },
    vertex: { type: "google", project: "p" },
  },
  model: "mac/ollama/lfm3",
  fallback: ["vertex/gemini-3.5-flash"],
});

test("a valid config passes", () => {
  expect(validateConfig(base()).model).toBe("mac/ollama/lfm3");
});

test("a model or a fallback that names nothing is rejected", () => {
  const c = base();
  c.fallback = ["mac/nope/x"];
  expect(() => validateConfig(c)).toThrow(/fallback "mac\/nope\/x": mac has no provider "nope"/);
});

test("the fallback: a list (older configs) is read as its models; the object is checked field by field", () => {
  expect(validateConfig(base()).fallback).toEqual({ models: ["vertex/gemini-3.5-flash"] });
  const object = { ...base(), fallback: { models: ["vertex/gemini-3.5-flash"], effort: false } };
  expect(validateConfig(object).fallback).toEqual({ models: ["vertex/gemini-3.5-flash"], effort: false });
  // an empty list is no fallback
  expect(validateConfig({ ...base(), fallback: { models: [] } }).fallback).toBeUndefined();
  for (const wrong of [{ models: "vertex" }, { effort: true }, { models: ["vertex"], effort: "yes" }, "vertex", { models: [""] }])
    expect(() => validateConfig({ ...base(), fallback: wrong })).toThrow(/"fallback" is \{ "models"/);
  expect(() => validateConfig({ ...base(), fallback: { models: ["mac/nope/x"] } })).toThrow(/fallback "mac\/nope\/x"/);
});

test("the sources of entropy: a name each, never \"nist\" nor \"system\" (built in), and the address of an rfentropy's API", () => {
  const entropy = { lab: { url: "http://lab:8787" }, "here.1": { url: "https://127.0.0.1:8787/" } };
  expect(validateConfig({ ...base(), entropy }).entropy).toEqual(entropy);
  expect(() => validateConfig({ ...base(), entropy: ["http://lab:8787"] })).toThrow(/"entropy" is an object: name → \{ "url": "http:\/\/…:8787" \}/);
  expect(() => validateConfig({ ...base(), entropy: { nist: { url: "http://lab:8787" } } })).toThrow(/entropy "nist" is NIST's beacon, built in: give the source another name/);
  expect(() => validateConfig({ ...base(), entropy: { system: { url: "http://lab:8787" } } })).toThrow(/entropy "system" is this machine's generator, built in: give the source another name/);
  expect(() => validateConfig({ ...base(), entropy: { "a b": { url: "http://lab:8787" } } })).toThrow(/entropy "a b": use letters, digits, dot, dash or underscore/);
  for (const wrong of [{}, { url: "lab:8787" }, { url: 8787 }, "http://lab:8787"])
    expect(() => validateConfig({ ...base(), entropy: { lab: wrong } })).toThrow(/entropy "lab": "url" is the address of its rfentropy's API, as "http:\/\/gpubox:8787"/);
});

test("/entropy: an address as typed is made whole, the source takes its name from the host, and goes in or out of the config", () => {
  expect(entropyUrl("http://gpubox:8787/")).toBe("http://gpubox:8787");
  expect(entropyUrl("gpubox:8787")).toBe("http://gpubox:8787");
  // a bare host is rfent serve's port; a port typed stays, http's own too
  expect(entropyUrl("gpubox")).toBe("http://gpubox:8787");
  expect(entropyUrl("gpubox:80")).toBe("http://gpubox");
  expect(entropyUrl("[::1]")).toBe("http://[::1]:8787");
  expect(entropyUrl("https://entropy.example.org")).toBe("https://entropy.example.org");
  expect(entropyUrl("http://lab:8787/rf")).toBe("http://lab:8787/rf");
  expect(() => entropyUrl("ftp://gpubox")).toThrow(/is not an http address/);
  expect(() => entropyUrl("http://")).toThrow(/is not an address/);
  expect(entropyName("http://127.0.0.1:8787")).toBe("local");
  expect(entropyName("http://localhost:8787")).toBe("local");
  expect(entropyName("http://gpubox.tail1234.ts.net:8787")).toBe("gpubox");
  expect(entropyName("http://192.168.10.230:8787")).toBe("192-168-10-230");
  // in, replaced, out; the last one out takes "entropy" with it
  const one = setEntropy(base() as never, "lab", "http://lab:8787");
  expect(one.entropy).toEqual({ lab: { url: "http://lab:8787" } });
  expect(setEntropy(one, "lab", "http://lab:9000").entropy).toEqual({ lab: { url: "http://lab:9000" } });
  expect(setEntropy(one, "lab").entropy).toBeUndefined();
  expect(() => setEntropy(one, "rf")).toThrow('there is no source of entropy "rf" (there is lab)');
  expect(() => setEntropy(one, "nist", "http://lab:8787")).toThrow(/NIST's beacon, built in/);
});

test("agentArgs: a CLI Kli knows gets them as an agent, never in plan mode nor isolated; the config says where they cannot go", () => {
  const withChrome = (p: Record<string, unknown>, where: Record<string, unknown> = {}) => ({
    ...base(),
    locations: { ...base().locations, laptop: { type: "machine", ...where, providers: { claude: { type: "cli", command: "claude", model: "opus", ...p } } } },
  });
  const c = validateConfig(withChrome({ agentArgs: ["--chrome"] }));
  const modes = (connectionNow(c, resolveRef(c, "laptop/claude/opus")) as { modes?: Record<string, string[]> }).modes!;
  expect(modes.agent).toEqual([...CLI_PRESETS.claude!.modes.agent, "--chrome"]);
  expect(modes.plan).toEqual(CLI_PRESETS.claude!.modes.plan);
  expect(modes.isolated).toEqual(CLI_PRESETS.claude!.modes.isolated);
  // the preset itself is not changed for the other CLIs
  expect(CLI_PRESETS.claude!.modes.agent).not.toContain("--chrome");
  expect(() => validateConfig(withChrome({ agentArgs: "--chrome" }))).toThrow(/"agentArgs" is a list of arguments, as \["--chrome"\]/);
  expect(() => validateConfig(withChrome({ agentArgs: ["--chrome"], args: ["-p", "{prompt}"] }))).toThrow(/a CLI with "args" of its own runs as they say/);
  expect(() => validateConfig(withChrome({ agentArgs: ["--chrome"], command: "my-cli" }))).toThrow(/"agentArgs" is for a CLI Kli knows \(claude, agy, opencode, kimi\)/);
  expect(() => validateConfig(withChrome({ agentArgs: ["--chrome"] }, { ssh: "admin@192.168.10.230" }))).toThrow(/a CLI on another machine runs isolated/);
});

test("a config from before locations says so", () => {
  expect(() => validateConfig({ providers: {}, profiles: {} })).toThrow(/before locations/);
});

test("reports every problem at once", () => {
  const c = {
    locations: {
      a: { type: "bedrock" },
      g: { type: "google" },
      api: { type: "api" },
      m: { type: "machine", providers: { s: { type: "server" }, c: { type: "cli" }, t: { type: "server", port: 1, tunnel: true } } },
    },
  };
  try {
    validateConfig(c);
    throw new Error("should have failed");
  } catch (e) {
    expect(e).toBeInstanceOf(ConfigError);
    const m = (e as Error).message;
    for (const part of ['type "bedrock"', 'location "g": missing "project"', 'location "api": missing "url"', 'provider "m/s": missing "port"', 'provider "m/c": missing "command"', 'provider "m/t": a tunnel needs'])
      expect(m).toContain(part);
  }
});
