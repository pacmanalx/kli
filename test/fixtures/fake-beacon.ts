import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * NIST's beacon 2.0, faked with two pulses it really published (05/12/2026, 22:00 and 22:01 UTC, chain 2) and the
 * certificate that signed them: Kli checks them as it checks NIST's, with no network. `edit` changes a pulse on its way
 * out, to see Kli refuse it; `out` says whether a pulse is out yet (one still ahead answers 404, as NIST does);
 * `anyCertificate` gives NIST's certificate for any id asked.
 */
export const PULSES = [2051206, 2051207].map((i) => JSON.parse(readFileSync(join(import.meta.dir, "nist", `pulse-${i}.json`), "utf8")) as { pulse: Record<string, any> });
export const CERTIFICATE = readFileSync(join(import.meta.dir, "nist", "certificate.pem"), "utf8");
export const AT_2200 = new Date("2026-12-05T22:00:00Z");

export function fakeBeacon(o: { edit?: (pulse: Record<string, any>) => void; out?: () => boolean; anyCertificate?: boolean } = {}) {
  const asked: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      asked.push(path);
      const send = (p: { pulse: Record<string, any> }) => {
        const copy = structuredClone(p);
        o.edit?.(copy.pulse);
        return Response.json(copy);
      };
      if (path === "/beacon/2.0/pulse/last") return send(PULSES[PULSES.length - 1]!);
      const time = /^\/beacon\/2\.0\/pulse\/time\/(\d+)$/.exec(path);
      if (time) {
        const found = PULSES.find((p) => Date.parse(p.pulse.timeStamp) >= Number(time[1]));
        return found && (o.out?.() ?? true) ? send(found) : new Response("Pulse Not Available.", { status: 404 });
      }
      const cert = /^\/beacon\/2\.0\/certificate\/([0-9a-f]+)$/.exec(path);
      if (cert) return o.anyCertificate || cert[1] === PULSES[0]!.pulse.certificateId ? new Response(CERTIFICATE) : new Response("Certificate Not Found", { status: 404 });
      return new Response("not found", { status: 404 });
    },
  });
  return { url: `http://127.0.0.1:${server.port}/beacon/2.0`, asked, stop: () => server.stop(true) };
}
