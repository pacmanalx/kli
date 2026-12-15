import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discover, discoveryScript, serverSlots } from "../src/core/discover.ts";
import { CLI_PRESETS } from "../src/core/presets.ts";
import { HarnessProvider, harnessArgs } from "../src/core/providers/harness.ts";
import type { Provider } from "../src/core/providers/provider.ts";
import { Router } from "../src/core/router.ts";
import { sshCommand, sshWhy, Tunnels } from "../src/core/tunnels.ts";

const dir = mkdtempSync(join(tmpdir(), "kli-remote-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const script = (name: string, body: string) => {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
};
// stands in for ssh: drops the options and the destination, then runs the remote command here, in a home of its own
const fakeSsh = script(
  "ssh",
  `while [ $# -gt 0 ]; do case "$1" in -o|-J|-L) shift 2;; -N) shift;; *) shift; break;; esac; done\nmkdir -p "${dir}/home"\nHOME="${dir}/home" exec sh -c "$*"`,
);
const fake = join(import.meta.dir, "fixtures", "fake-harness.ts");

test("the ssh command: keys only, the jump, the extra options, then the destination", () => {
  expect(sshCommand({ type: "machine", ssh: "admin@192.168.10.230", jump: "desk", sshOptions: ["-o", "X=1"], providers: {} })).toEqual([
    "ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-J", "desk", "-o", "X=1", "admin@192.168.10.230",
  ]);
});

test("a machine whose key ssh does not know yet: the failure says how to accept it, once, by hand", async () => {
  const gpubox = { type: "machine" as const, ssh: "admin@192.168.10.230", jump: "desk", providers: {} };
  const hint = "the key of admin@192.168.10.230 is not in ~/.ssh/known_hosts yet, and Kli's ssh never asks. Accept it once by hand, checking the fingerprint: ssh -J desk admin@192.168.10.230 true (in a Kli session, start it with !)";
  expect(sshWhy(sshCommand(gpubox), "Host key verification failed.\n")).toBe(hint);
  const changed = "@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\nHost key for 192.168.10.230 has changed and you have requested strict checking.\nHost key verification failed.\n";
  expect(sshWhy(sshCommand(gpubox), changed)).toStartWith("the key of 192.168.10.230 is not the one in ~/.ssh/known_hosts. If that machine was reinstalled, remove the old key (ssh-keygen -R 192.168.10.230)");
  expect(sshWhy(sshCommand(gpubox), "ssh: connect to host 192.168.10.230 port 22: Operation timed out\n")).toBe("ssh: connect to host 192.168.10.230 port 22: Operation timed out");
  // what the tunnel and the search of the machine say
  process.env.KLI_SSH = script("ssh-unknown", 'echo "Host key verification failed." >&2; exit 255');
  try {
    await expect(new Tunnels().port(gpubox, 11435)).rejects.toThrow(`ssh tunnel to admin@192.168.10.230 failed: ${hint}`);
    await expect(discover({ ...gpubox, providers: {} })).rejects.toThrow(`ssh to admin@192.168.10.230 failed: ${hint}`);
  } finally {
    delete process.env.KLI_SSH;
  }
});

test("a tunnel whose ssh ended (the Mac slept, the network fell) opens again, and the provider follows its port", async () => {
  // stands in for ssh -N -L: writes down its pid, then listens on the local port
  const pids = join(dir, "tunnel-pids");
  const forward = join(dir, "fake-tunnel.ts");
  writeFileSync(
    forward,
    `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n");
const spec = process.argv[process.argv.indexOf("-L") + 1]!;
Bun.listen({ hostname: "127.0.0.1", port: Number(spec.split(":")[1]), socket: { data() {} } });`,
  );
  process.env.KLI_SSH = script("ssh-tunnel", `exec "${process.execPath}" "${forward}" "$@"`);
  const urls: string[] = [];
  const config = { locations: { box: { type: "machine" as const, ssh: "user@box", providers: { ollama: { type: "server" as const, port: 11434, tunnel: true } } } } };
  const router = new Router(config, (name, cfg): Provider => {
    urls.push("url" in cfg ? cfg.url! : "");
    return { name, model: cfg.model, chat: async () => ({ text: "ok" }) };
  });
  const target = router.target("box/ollama/m");
  try {
    const first = await router.connect(target);
    expect(await router.connect(target)).toBe(first); // alive: the same tunnel and the same provider
    process.kill(Number(readFileSync(pids, "utf8").trim().split("\n").at(-1)));
    let again = first;
    for (let i = 0; i < 30 && again === first; i++) {
      await Bun.sleep(100);
      again = await router.connect(target);
    }
    expect(again).not.toBe(first);
    expect(readFileSync(pids, "utf8").trim().split("\n")).toHaveLength(2);
    expect(urls).toHaveLength(2);
    expect(urls[1]).not.toBe(urls[0]);
    expect(await Bun.connect({ hostname: "127.0.0.1", port: Number(new URL(urls[1]!).port), socket: { data() {} } }).then((s) => (s.end(), true))).toBe(true);
  } finally {
    router.tunnels.close();
    delete process.env.KLI_SSH;
  }
});

test("with no model, the {model} argument and its flag are left out", () => {
  expect(harnessArgs(["-p", "{prompt}", "--model", "{model}"], "oi", "")).toEqual(["-p", "oi"]);
  expect(harnessArgs(["-p", "{prompt}", "--model", "{model}"], "it's", "sonnet")).toEqual(["-p", "it's", "--model", "sonnet"]);
  // what the prompt says is not taken for a placeholder
  expect(harnessArgs(["-p", "{prompt}", "--model", "{model}"], "what do {model} and {system} do?", "sonnet", [], "S")).toEqual(["-p", "what do {model} and {system} do?", "--model", "sonnet"]);
});

test("a CLI on another machine runs over ssh, the prompt quoted for the shell there", async () => {
  process.env.KLI_SSH = fakeSsh;
  try {
    const p = new HarnessProvider("box/claude", {
      type: "harness",
      command: process.execPath,
      model: "m",
      args: [fake, "claude-whole", "{prompt}"],
      format: "claude",
      ssh: sshCommand({ type: "machine", ssh: "user@box", providers: {} }),
    });
    const r = await p.chat({ messages: [{ role: "user", content: `it's "quoted" $HOME` }] });
    expect(r.text).toBe(`got ${`it's "quoted" $HOME`.length} chars`);
    // Claude Code's own arguments arrive whole, the JSON of its settings and the empty ones too
    const { modes } = CLI_PRESETS.claude!;
    const given = new HarnessProvider("box/claude", {
      type: "harness",
      command: process.execPath,
      model: "m",
      args: [fake, "given", "{mode}"],
      modes,
      ssh: sshCommand({ type: "machine", ssh: "user@box", providers: {} }),
    });
    const there = JSON.parse((await given.chat({ messages: [{ role: "user", content: "oi" }], workspace: { root: process.cwd(), mode: "default" } })).text);
    expect(there.args).toEqual(modes.isolated.map((a) => (a === "{system}" ? "" : a)));
  } finally {
    delete process.env.KLI_SSH;
  }
});

test("finding what another machine has: its CLIs, and its localhost ports through a tunnel", async () => {
  process.env.KLI_SSH = script("ssh-discover", 'printf "cli claude\\ncli kimi\\nport 11434\\nport 9\\nport 8080\\nslots 8080 4\\nslots 11434 x\\n"');
  try {
    expect(await discover({ type: "machine", ssh: "user@box", providers: {} })).toEqual({
      claude: { type: "cli", command: "claude" },
      kimi: { type: "cli", command: "kimi" },
      ollama: { type: "server", port: 11434, tunnel: true },
      // llama.cpp says in /props how many requests it answers at once
      "llama.cpp": { type: "server", port: 8080, tunnel: true, slots: 4 },
    });
  } finally {
    delete process.env.KLI_SSH;
  }
});

test("the script of the ssh round trip, in a real bash: the open ports, and the slots of the one that says them", async () => {
  const llama = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => (new URL(req.url).pathname === "/props" ? Response.json({ total_slots: 3 }) : new Response("nope", { status: 404 })) });
  const other = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("nope", { status: 404 }) });
  const closed = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const shut = closed.port!;
  closed.stop(true);
  try {
    const proc = Bun.spawn(["bash", "-c", discoveryScript(["kli-no-such-cli"], [llama.port!, other.port!, shut])], { stdout: "pipe" });
    const out = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(0);
    expect(out.trim().split("\n")).toEqual([`port ${llama.port}`, `slots ${llama.port} 3`, `port ${other.port}`]);
    expect(await serverSlots(`http://127.0.0.1:${llama.port}`)).toBe(3);
    expect(await serverSlots(`http://127.0.0.1:${other.port}`)).toBeUndefined();
    expect(await serverSlots(`http://127.0.0.1:${shut}`)).toBeUndefined();
  } finally {
    llama.stop(true);
    other.stop(true);
  }
});
