/**
 * An rfentropy's API (rfent serve), faked with the shapes the real one answers: /api/health with its checks, /api/seed
 * with bytes in hex, /api/quality with its tests (and the plain numbers it puts among them). `sick` fails one of the
 * checks; `seed` changes what /api/seed answers; `noQuality` answers 500 there.
 */
export const SEED = "1276321cc8a7db1ad4c918ae4024823633b62ba877171196f938690b64b89494";

export function fakeRfentropy(o: { sick?: boolean; seed?: unknown; noQuality?: boolean } = {}) {
  const asked: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      asked.push(url.pathname + url.search);
      if (url.pathname === "/api/health")
        return Response.json({
          ok: !o.sick,
          checks: [
            { name: "service", ok: true, detail: "rfentropyd: active" },
            { name: "device", ok: true, detail: "/dev/rfentropy" },
            { name: "produce", ok: true, detail: "65536/65536B" },
            { name: "entropy", ok: !o.sick, detail: o.sick ? "H=6.120 bias=0.5800" : "H=7.997 bias=0.5007" },
            { name: "continuity", ok: true, detail: "RCT maxrun=3 (<12)" },
          ],
        });
      if (url.pathname === "/api/seed") return Response.json({ bytes: Number(url.searchParams.get("bytes")), format: url.searchParams.get("format"), seed: o.seed ?? SEED });
      if (url.pathname === "/api/quality")
        return o.noQuality
          ? new Response("Internal Server Error", { status: 500 })
          : Response.json({
              n: Number(url.searchParams.get("bytes")),
              tests: {
                shannon: { value: 7.99702, verdict: "PASS" },
                min_entropy: { value: 7.776, verdict: "PASS" },
                chi2: { value: 269.7, p: 0.2581, verdict: "PASS" },
                monobit_p: { value: 0.6605, verdict: "PASS" },
                runs_p: { value: 0.8318, verdict: "PASS" },
                corr_lag1: { value: -0.00708, verdict: "WEAK" },
                bias: { value: 0.500303, verdict: "PASS" },
                compress: { value: 1.0004, verdict: "PASS" },
                mean: 127.5,
                std: 73.9,
              },
            });
      return new Response("not found", { status: 404 });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, asked, stop: () => server.stop(true) };
}
