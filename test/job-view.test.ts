import { expect, test } from "bun:test";
import { jobView, jobViewKey, jobViewRows, type Followed } from "../src/cli/job-view.ts";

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
