import { expect, test } from "bun:test";
import { agentListed, jobOverlay, jobView, jobViewKey, jobViewRows, type Followed } from "../src/cli/job-view.ts";

/** A job whose output and state the test changes. */
function fake(text = "", running = true): Followed & { text: string; ended: boolean; stops: number } {
  const job = {
    id: "b1",
    what: "npm run dev",
    text,
    ended: !running,
    stops: 0,
    get running() {
      return !job.ended;
    },
    get code() {
      return job.ended ? 0 : undefined;
    },
    status: () => (job.ended ? "exited with code 0 after 4.2s" : "running for 12s"),
    output: () => job.text,
    stop: () => {
      job.stops++;
    },
  };
  return job;
}

const lines = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `line ${from + i}`).join("\n") + "\n";
/** The output rows of a frame: the ones under the │. */
const shown = (rows: string[]) => rows.filter((r) => r.startsWith("   │ ")).map((r) => r.slice(5));

test("/jobs b1 shows what the job is, how it is, and the end of its output, within the rows and the width it has", () => {
  const view = jobView(fake(lines(50)));
  const rows = jobViewRows(view, 60, 15, 0, false);
  expect(rows[0]).toBe(" ● b1  npm run dev");
  expect(rows[1]).toBe("   running for 12s · 50 lines");
  expect(shown(rows)).toEqual(Array.from({ length: 10 }, (_, i) => `line ${41 + i}`));
  expect(rows.at(-1)).toBe(" ↑/↓ PgUp/PgDn scroll · k stops it · Esc leaves it running");
  expect(rows.length).toBeLessThanOrEqual(15);
  for (const r of rows) expect(Bun.stringWidth(r)).toBeLessThanOrEqual(60);
});

test("at the end the view follows what comes, as tail -f", () => {
  const job = fake(lines(20));
  const view = jobView(job);
  expect(shown(jobViewRows(view, 60, 10, 0, false)).at(-1)).toBe("line 20");
  job.text += lines(3, 21);
  expect(shown(jobViewRows(view, 60, 10, 0, false)).at(-1)).toBe("line 23");
});

test("scrolled up, the same lines stay in view while more comes, and End follows the end again", () => {
  const job = fake(lines(30));
  const view = jobView(job);
  jobViewRows(view, 60, 10, 0, false);
  jobViewKey(view, "\x1b[A");
  jobViewKey(view, "\x1b[A");
  let rows = jobViewRows(view, 60, 10, 0, false);
  expect(shown(rows).at(-1)).toBe("line 28");
  expect(rows[1]).toBe("   running for 12s · 30 lines · 2 below");
  expect(rows.at(-1)).toContain("End follows ·");
  job.text += lines(5, 31);
  rows = jobViewRows(view, 60, 10, 0, false);
  expect(shown(rows).at(-1)).toBe("line 28");
  expect(rows[1]).toBe("   running for 12s · 35 lines · 7 below");
  jobViewKey(view, "\x1b[F");
  expect(shown(jobViewRows(view, 60, 10, 0, false)).at(-1)).toBe("line 35");
});

test("Home goes to the first line, a page at a time with PgUp and PgDn, never past the ends", () => {
  const view = jobView(fake(lines(100)));
  jobViewRows(view, 60, 15, 0, false); // 10 rows of output
  jobViewKey(view, "\x1b[H");
  let rows = shown(jobViewRows(view, 60, 15, 0, false));
  expect(rows[0]).toBe("line 1");
  expect(rows.length).toBe(10);
  jobViewKey(view, "\x1b[5~"); // already at the top
  expect(shown(jobViewRows(view, 60, 15, 0, false))[0]).toBe("line 1");
  jobViewKey(view, "\x1b[6~");
  rows = shown(jobViewRows(view, 60, 15, 0, false));
  expect(rows[0]).toBe("line 10"); // a page less one row: the last row stays in sight
  jobViewKey(view, "\x1b[F");
  jobViewKey(view, "\x1b[6~"); // already at the end
  expect(shown(jobViewRows(view, 60, 15, 0, false)).at(-1)).toBe("line 100");
  // all of it fits: nothing to scroll
  const small = jobView(fake(lines(3)));
  jobViewKey(small, "\x1b[A");
  expect(shown(jobViewRows(small, 60, 15, 0, false))).toEqual(["line 1", "line 2", "line 3"]);
  expect(small.below).toBe(0);
});

test("a long line wraps under the │: the whole output is there, nothing cut at the border", () => {
  const long = "word ".repeat(30).trim();
  const rows = shown(jobViewRows(jobView(fake(long + "\n")), 40, 20, 0, false));
  expect(rows.length).toBeGreaterThan(1);
  expect(rows.join(" ")).toBe(long);
});

test("k stops a running job once; Esc, Enter, q, Ctrl+B and Ctrl+C go back to the prompt", () => {
  const job = fake(lines(2));
  const view = jobView(job);
  expect(jobViewKey(view, "text:k")).toBeUndefined();
  expect(jobViewKey(view, "text:k")).toBeUndefined();
  expect(job.stops).toBe(1);
  expect(jobViewRows(view, 60, 10, 0, false).at(-1)).toBe(" stopping… · Esc back");
  for (const key of ["\x1b", "\r", "text:q", "\x02", "\x03"]) expect(jobViewKey(view, key)).toBe("close");
  // a job that ended: no k to offer, and k does nothing
  const done = fake(lines(2), false);
  const ended = jobView(done);
  const rows = jobViewRows(ended, 60, 10, 0, false);
  expect(rows[1]).toBe("   exited with code 0 after 4.2s · 2 lines");
  expect(rows.at(-1)).toBe(" ↑/↓ PgUp/PgDn scroll · Esc back");
  jobViewKey(ended, "text:k");
  expect(done.stops).toBe(0);
});

test("a job that printed nothing says so; a runbook brings rows of its own, without scrolling", () => {
  expect(jobViewRows(jobView(fake("")), 60, 10, 0, false)[3]).toBe("   nothing printed yet");
  expect(jobViewRows(jobView(fake("", false)), 60, 10, 0, false)[3]).toBe("   it printed nothing");
  const tree: Followed = {
    id: "r1",
    what: "runbook docs (topic=x)",
    running: true,
    status: () => "running for 3s · 2 inferences",
    rows: (cols, room) => ["✓ read the guide", "◐ write the summary"].slice(-room).map((l) => l.slice(0, cols)),
    stop: () => {},
  };
  const rows = jobViewRows(jobView(tree), 60, 10, 0, false);
  expect(rows).toEqual([" ● r1  runbook docs (topic=x)", "   running for 3s · 2 inferences", "", "   ✓ read the guide", "   ◐ write the summary", "", " k stops it · Esc leaves it running"]);
});

/** What a CLI agent said after its answer, in markdown, as a real one ends: the pending things. */
const SAID = [
  "Done.",
  "",
  "**Pending:**",
  "- **For the parser rewrite:** decide whether the old syntax still counts as valid. Without it, the test suite drops from 412 cases to about 230.",
  "- **The note to the team** was not sent yet. It waits for your ok on the text.",
].join("\n");
const ASKED = "rewrite the config parser for 2.0 and draft the note to the team";

test("/jobs lists a CLI agent with what was asked and the end of what it said, its markdown drawn, a long line cut", () => {
  expect(agentListed({ asked: ASKED, output: () => SAID }, 40, false)).toEqual([
    "› rewrite the config parser for 2.0 and",
    "  draft the note to the team",
    "│ Pending:",
    "│ - For the parser rewrite: decide",
    "│   whether the old syntax still counts",
    "│   as valid. Without it, the test suit…\x1b[0m",
    "│ - The note to the team was not sent",
    "│   yet. It waits for your ok on the",
    "│   text.",
  ]);
  // with color: the › in its color, the bold drawn, the │ dim
  const colored = agentListed({ asked: "go", output: () => "**ok**" }, 40, true);
  expect(colored).toEqual(["\x1b[38;2;196;122;74m›\x1b[0m go", "\x1b[2m│\x1b[0m \x1b[1mok\x1b[0m"]);
  // nothing asked (a wake-up) and nothing said: no rows; a long request is cut
  expect(agentListed({ output: () => "" }, 40, false)).toEqual([]);
  const long = agentListed({ asked: "word ".repeat(40).trim(), output: () => "" }, 200, false);
  expect(long).toHaveLength(1);
  expect(long[0]!.endsWith("…")).toBe(true);
  expect(Bun.stringWidth(long[0]!)).toBe(2 + 120);
});

test("/jobs a1 shows what was asked under the title, and what the agent said as markdown, wrapped to the view", () => {
  const agent: Followed = {
    id: "a2",
    what: "mac/claude (CLI agent)",
    asked: ASKED,
    markdown: true,
    running: false,
    code: 0,
    status: () => "exited with code 0 after 12m 33s",
    output: () => SAID,
    stop: () => {},
  };
  const rows = jobViewRows(jobView(agent), 60, 14, 0, false);
  expect(rows.slice(0, 4)).toEqual([" ● a2  mac/claude (CLI agent)", "   › rewrite the config parser for 2.0 and draft the note t…\x1b[0m", "   exited with code 0 after 12m 33s · 8 lines", ""]);
  expect(shown(rows)).toEqual([
    "Done.",
    "",
    "Pending:",
    "- For the parser rewrite: decide whether the old",
    "  syntax still counts as valid. Without it, the test",
    "  suite drops from 412 cases to about 230.",
    "- The note to the team was not sent yet. It waits for",
    "  your ok on the text.",
  ]);
  expect(rows.length).toBeLessThanOrEqual(14);
  for (const r of rows) expect(Bun.stringWidth(r)).toBeLessThanOrEqual(60);
  // narrower, the markdown is drawn again at the new width
  const narrow = shown(jobViewRows(jobView(agent), 40, 30, 0, false));
  expect(narrow).toContain("- For the parser rewrite: decide");
  for (const r of narrow) expect(Bun.stringWidth(r)).toBeLessThanOrEqual(34);
});
test("the terminal and the /tracker page each scroll the output at their own width, and k stops it once", () => {
  let stops = 0;
  const text = Array.from({ length: 30 }, (_, i) => `line ${i + 1} ${"word ".repeat(20)}`).join("\n");
  const o = jobOverlay({ ...fake(text), stop: () => void stops++ }, () => {});
  const draw = () => [o.rows(150, 20), o.rows(44, 20, true)].map((d) => d.rows.map((r) => Bun.stripANSI(r)).join("\n")) as [string, string];
  const alone = jobOverlay(fake(text), () => {});
  for (const key of ["", "\x1b[H", "\x1b[B", "\x1b[6~", "\x1b[A", "\x1b[F"]) {
    if (key) for (const x of [o, alone]) x.key(key);
    const [terminal, page] = draw();
    // the terminal is the same as with no page open
    expect(terminal).toBe(alone.rows(150, 20).rows.map((r) => Bun.stripANSI(r)).join("\n"));
    if (key === "\x1b[H") for (const side of [terminal, page]) expect(side).toContain("line 1 ");
    if (key === "\x1b[F") for (const side of [terminal, page]) expect(side).toContain("word");
    if (key === "\x1b[F") expect(page).toContain("30 lines\n");
  }
  o.key("text:k");
  expect(stops).toBe(1);
  for (const side of draw()) expect(side).toContain("stopping…");
});
