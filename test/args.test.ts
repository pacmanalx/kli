import { expect, test } from "bun:test";
import { ArgsError, buildPrompt, parseArgs } from "../src/cli/args.ts";

test("loose prompt, options in any position", () => {
  expect(parseArgs(["what", "is", "--json", "2+2"])).toEqual({ command: "prompt", prompt: "what is 2+2", model: undefined, days: undefined, print: false, json: true });
  expect(parseArgs(["--model=mac/ollama/lfm3", "hi"]).model).toBe("mac/ollama/lfm3");
  expect(parseArgs(["-m", "vertex/gemini-3.5-flash", "hi"])).toMatchObject({ prompt: "hi", model: "vertex/gemini-3.5-flash" });
  expect(parseArgs(["-p", "hi"])).toMatchObject({ command: "prompt", prompt: "hi", print: true });
});

test("subcommands", () => {
  expect(parseArgs(["locations"]).command).toBe("locations");
  expect(parseArgs(["models"])).toMatchObject({ command: "models", id: undefined });
  expect(parseArgs(["models", "mac/ollama"])).toMatchObject({ command: "models", id: "mac/ollama" });
  expect(parseArgs(["check", "gpubox"])).toMatchObject({ command: "check", id: "gpubox" });
  expect(parseArgs(["sessions", "2026"])).toMatchObject({ command: "sessions", id: "2026" });
  expect(parseArgs(["--help"]).command).toBe("help");
  expect(parseArgs(["-v"]).command).toBe("version");
  // with more words, or with -p, a subcommand name is just the start of a prompt
  expect(parseArgs(["models", "of", "AI"])).toMatchObject({ command: "prompt", prompt: "models of AI" });
  expect(parseArgs(["-p", "golem"])).toMatchObject({ command: "prompt", prompt: "golem" });
  expect(parseArgs(["--", "--json"])).toMatchObject({ command: "prompt", prompt: "--json", json: false });
});

test("kli run takes a .runbook and main's arguments as name=value; without a .runbook, run is a word of a prompt", () => {
  expect(parseArgs(["run", "hello.runbook", "quem=Ana", "n=3", "--permission-mode", "acceptEdits"])).toEqual({
    command: "run",
    id: "hello.runbook",
    vars: { quem: "Ana", n: "3" },
    dry: false,
    model: undefined,
    print: false,
    json: false,
    permissionMode: "acceptEdits",
  });
  expect(parseArgs(["run", "--dry", "x.runbook"])).toMatchObject({ command: "run", id: "x.runbook", dry: true });
  expect(parseArgs(["run", "x.runbook", "texto=a=b c"]).vars).toEqual({ texto: "a=b c" });
  expect(parseArgs(["run", "the", "tests"])).toMatchObject({ command: "prompt", prompt: "run the tests" });
  // a runbook's name with something stuck after it (two command lines joined) is not sent to a model
  expect(() => parseArgs(["run", "runbooks/ola.runbookcd", "/home/x"])).toThrow('runbook not found: runbooks/ola.runbookcd (kli run takes a file that ends in .runbook or .rb; to ask a model, quote the request: kli "run …")');
  expect(parseArgs(["run the ola.runbookcd thing"])).toMatchObject({ command: "prompt", prompt: "run the ola.runbookcd thing" });
  expect(() => parseArgs(["run", "x.runbook", "solto"])).toThrow("after the runbook, kli run takes main's arguments as name=value, not solto");
  expect(() => parseArgs(["run", "x.runbook", "--stack", "s"])).toThrow(/--stack does not go with kli run/);
  expect(() => parseArgs(["--dry", "hi"])).toThrow("--dry goes with kli run: kli run --dry hello.runbook");
});

test("kli run, kli prereg and kli runbookbuilder take a .rb as a .runbook; a word with .rb inside stays a prompt", () => {
  expect(parseArgs(["run", "ops/x.rb", "n=1"])).toMatchObject({ command: "run", id: "ops/x.rb", vars: { n: "1" } });
  expect(parseArgs(["run", "--dry", "x.rb"])).toMatchObject({ command: "run", id: "x.rb", dry: true });
  expect(parseArgs(["run", "x.rb", "--replay"])).toMatchObject({ command: "run", id: "x.rb", replay: {} });
  expect(parseArgs(["prereg", "x.rb", "--pulse", "14:00"])).toMatchObject({ command: "prereg", id: "x.rb", pulse: "14:00" });
  expect(parseArgs(["runbookbuilder", "x.rb"])).toMatchObject({ command: "runbookbuilder", id: "x.rb" });
  // Ruby's: rspec's file:line, and a .rb that is not the whole word
  expect(parseArgs(["run", "spec/x_spec.rb:12"])).toMatchObject({ command: "prompt", prompt: "run spec/x_spec.rb:12" });
  expect(parseArgs(["run", "x.rbs"])).toMatchObject({ command: "prompt", prompt: "run x.rbs" });
  // runbookbuilder with more than a file is a prompt, as before
  expect(parseArgs(["runbookbuilder", "is", "great"])).toMatchObject({ command: "prompt", prompt: "runbookbuilder is great" });
});

test("kli run --seed takes a run's seed: hex digits, up to 64, zeros put on the left; only with kli run", () => {
  expect(parseArgs(["run", "x.runbook", "--seed", "9F2C"])).toMatchObject({ command: "run", seed: "0".repeat(60) + "9f2c" });
  expect(parseArgs(["run", "--seed=" + "a".repeat(64), "x.runbook", "n=1"])).toMatchObject({ command: "run", id: "x.runbook", vars: { n: "1" }, seed: "a".repeat(64) });
  expect(parseArgs(["run", "x.runbook"])).not.toHaveProperty("seed");
  expect(() => parseArgs(["run", "x.runbook", "--seed", "zz"])).toThrow("--seed takes the seed of a run: hex digits, up to 64 (a run's seed, as kli sessions and the end of kli run show it)");
  expect(() => parseArgs(["run", "x.runbook", "--seed"])).toThrow(/--seed takes the seed of a run/);
  expect(() => parseArgs(["--seed", "1", "hi"])).toThrow("--seed goes with kli run: kli run hello.runbook --seed 9f2c…");
});

test("kli prereg takes a runbook, main's arguments and the time of the pulse; kli run --prereg takes the pre-registration, and not --seed", () => {
  expect(parseArgs(["prereg", "x.runbook", "n=8", "--pulse", "14:00", "-m", "laptop/o/big"])).toEqual({ command: "prereg", id: "x.runbook", vars: { n: "8" }, model: "laptop/o/big", pulse: "14:00", print: false, json: false });
  expect(parseArgs(["run", "x.runbook", "--prereg", "x.prereg.json"])).toMatchObject({ command: "run", id: "x.runbook", prereg: "x.prereg.json" });
  expect(parseArgs(["run", "--dry", "x.runbook", "--prereg=x.prereg.json"])).toMatchObject({ command: "run", dry: true, prereg: "x.prereg.json" });
  expect(() => parseArgs(["prereg", "x.runbook"])).toThrow("kli prereg needs the time of the pulse the seed will come from: kli prereg x.runbook --pulse 14:00 (NIST's first pulse from then on)");
  expect(() => parseArgs(["prereg", "--pulse", "14:00"])).toThrow("kli prereg needs a runbook: kli prereg hello.runbook --pulse 14:00");
  expect(() => parseArgs(["prereg", "x.txt", "--pulse", "14:00"])).toThrow("kli prereg takes a file that ends in .runbook or .rb, not x.txt");
  expect(() => parseArgs(["prereg", "x.runbook", "--pulse", "14:00", "--seed", "1"])).toThrow("--seed does not go with kli prereg: the seed is the pulse's");
  expect(() => parseArgs(["run", "x.runbook", "--prereg", "p.json", "--seed", "1"])).toThrow("--seed and --prereg: the pre-registration's pulse gives the seed; choose one");
  expect(() => parseArgs(["run", "x.runbook", "--pulse", "14:00"])).toThrow(/^--pulse goes with kli prereg/);
  expect(() => parseArgs(["--prereg", "p.json", "hi"])).toThrow("--prereg goes with kli run: kli run x.runbook --prereg x.prereg.json");
  expect(() => parseArgs(["--pulse", "14:00", "hi"])).toThrow("--pulse goes with kli prereg: kli prereg x.runbook --pulse 14:00");
});

test("unknown options, --model without a value, and the options that went away", () => {
  expect(() => parseArgs(["--xyz"])).toThrow(ArgsError);
  expect(() => parseArgs(["--model"])).toThrow(ArgsError);
  expect(() => parseArgs(["--provider", "gemini"])).toThrow(/--model location\/provider\/model/);
  expect(() => parseArgs(["--profile=kli.chat"])).toThrow(/--profile is gone/);
});

test("piped input becomes context; with no prompt, it is the prompt", () => {
  expect(buildPrompt("review", "diff\n")).toBe("<input>\ndiff\n</input>\n\nreview");
  expect(buildPrompt(undefined, "  hi  ")).toBe("hi");
  expect(buildPrompt(" hi ", "")).toBe("hi");
});
