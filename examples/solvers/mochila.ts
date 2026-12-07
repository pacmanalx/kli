// An example solver for solve() (docs/kli.md, "O solver"): what fits in a knapsack. A runbook names it in the
// config, "solvers": { "mochila": { "command": "bun /path/to/kli/examples/solvers/mochila.ts" } }, and calls
// solve("mochila", problem). TypeScript run by Bun, with no dependency, so that the contract can be seen running:
//
//   in  (stdin):  {"problem": {"capacidade": 30, "itens": [{"nome": "a", "tamanho": 8, "valor": 5, "obrigatorio": true}, …]},
//                  "seed": 1274478558, "limit": 30000}
//   out (stdout): {"status": "optimal", "solution": ["a", …], "objective": 17}
//                 {"status": "infeasible", "conflict": ["a", "b"]}   when the required items alone do not fit
//
// Exact, by dynamic programming over the sizes, which is quick for the sizes of an example (up to a few thousand
// items and a capacity of a few thousand). Among plans of the same value, the seed decides: the same seed gives the
// same plan. Anything that is not the answer (a problem it cannot read) goes to stderr, with a non-zero exit.

interface Item {
  nome: string;
  tamanho: number;
  valor: number;
  obrigatorio?: boolean;
}

/** The largest table it fills (items × capacity): past it, a real solver is the right tool. */
const MOST = 20_000_000;

function fail(why: string): never {
  console.error(`mochila: ${why}`);
  process.exit(2);
}

/** A small seeded generator (mulberry32): the same seed, the same numbers. */
function generator(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const input = JSON.parse(await Bun.stdin.text());
const problem = input.problem ?? fail('no "problem" in the input');
const capacity = problem.capacidade;
const items: Item[] = problem.itens ?? fail('the problem has no "itens"');
if (!Number.isInteger(capacity) || capacity < 0) fail(`"capacidade" is a whole number from 0, not ${JSON.stringify(capacity)}`);
if (!Array.isArray(items)) fail('"itens" is a list');
for (const [i, it] of items.entries()) {
  if (typeof it?.nome !== "string" || !it.nome) fail(`item ${i + 1} has no "nome"`);
  if (!Number.isInteger(it.tamanho) || it.tamanho < 0) fail(`"${it.nome}": "tamanho" is a whole number from 0`);
  if (typeof it.valor !== "number" || it.valor < 0) fail(`"${it.nome}": "valor" is a number from 0`);
}

const answer = (o: object) => console.log(JSON.stringify(o));
const required = items.filter((it) => it.obrigatorio);
const taken = required.reduce((sum, it) => sum + it.tamanho, 0);

if (taken > capacity) {
  // a set that is enough not to fit, not every required item: the largest first, until they pass the capacity
  const conflict: string[] = [];
  let size = 0;
  for (const it of [...required].sort((a, b) => b.tamanho - a.tamanho)) {
    conflict.push(it.nome);
    size += it.tamanho;
    if (size > capacity) break;
  }
  answer({ status: "infeasible", conflict });
} else {
  const room = capacity - taken;
  // the optional items in an order drawn from the seed: among plans of the same value, the order decides which
  const optional = items.filter((it) => !it.obrigatorio);
  const random = generator(Number(input.seed ?? 0));
  for (let i = optional.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [optional[i], optional[j]] = [optional[j]!, optional[i]!];
  }
  if (optional.length * (room + 1) > MOST) fail(`${optional.length} items in a capacity of ${room} is past what this example fills (${MOST}): use a real solver`);
  // best[c]: the most value in a size of c, with the items seen so far; took[i] marks where item i went in
  const best = new Float64Array(room + 1);
  const took = optional.map(() => new Uint8Array(room + 1));
  optional.forEach((it, i) => {
    for (let c = room; c >= it.tamanho; c--) {
      const with_ = best[c - it.tamanho]! + it.valor;
      if (with_ > best[c]!) {
        best[c] = with_;
        took[i]![c] = 1;
      }
    }
  });
  const chosen = new Set(required);
  let c = room;
  for (let i = optional.length - 1; i >= 0; i--)
    if (took[i]![c]) {
      chosen.add(optional[i]!);
      c -= optional[i]!.tamanho;
    }
  const solution = items.filter((it) => chosen.has(it));
  answer({ status: "optimal", solution: solution.map((it) => it.nome), objective: solution.reduce((sum, it) => sum + it.valor, 0) });
}
