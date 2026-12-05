import { expect, test } from "bun:test";
import { validateConfig } from "../src/core/config.ts";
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
