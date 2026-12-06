// A solver for the tests, by solve()'s contract (docs/kli.md): {"problem", "seed", "limit"?} as JSON on its input,
// one JSON object on its output. What it does comes from the problem's "acao".
import { writeFileSync } from "node:fs";

const input = JSON.parse(await Bun.stdin.text());
const p = input.problem;
const answer = (o: unknown) => console.log(JSON.stringify(o));

switch (p.acao) {
  // the items in order, their sum as the objective; the status in capitals, as CP-SAT names it
  case "sum":
    answer({ status: "OPTIMAL", solution: [...p.items].sort((a: number, b: number) => a - b), objective: p.items.reduce((a: number, b: number) => a + b, 0), extra: "left out" });
    break;
  case "infeasible":
    answer({ status: "infeasible", conflict: ["max 2 per day", "6 classes on Tuesday"] });
    break;
  // what it got, whole
  case "echo":
    answer({ status: "feasible", solution: JSON.stringify(input) });
    break;
  // where it runs, and whether it can write in a folder of the person's
  case "where": {
    let wrote = "yes";
    try {
      writeFileSync(p.path, "x");
    } catch (e) {
      wrote = (e as NodeJS.ErrnoException).code ?? "no";
    }
    answer({ status: "optimal", solution: [process.cwd(), wrote] });
    break;
  }
  case "crash":
    console.error("no license for this solver");
    process.exit(3);
  case "junk":
    console.log("Solving...\nDone.");
    break;
  case "status":
    answer({ status: "unknown" });
    break;
  case "wait":
    await Bun.sleep(60_000);
    break;
}
