import { cutMiddle } from "./jobs.ts";

/** What the model hears, with its next prompt, of what happened while it was not asked. */

/** What the model gets of a command's screen at most. */
const MAX_NOTE = 20_000;

/** The notes, then the person's words (none when only something happened). */
export function withNotes(notes: string[], text: string): string {
  const told = notes.map((n) => `<note from="kli">\n${n}\n</note>`).join("\n");
  return !told ? text : text ? `${told}\n\n${text}` : told;
}

/** A command the person ran with !. */
export function shellNote(command: string, r: { code: number | null; output?: string }): string {
  const shown = r.output === undefined ? "(what it printed was not recorded)" : cutMiddle(r.output, MAX_NOTE) || "(no output)";
  return `The person ran this command themselves, in the terminal, in the working directory:\n$ ${command}\n${shown}\n[exit code ${r.code ?? "none"}]`;
}

/** Another session's conversation was put before this one's (m in /timemachine). */
export function mergeNote(from: string, m: { root?: string; at?: string; prompts: string[] }): string {
  const short = (p: string) => `"${p.replace(/\s+/g, " ").trim().slice(0, 200)}"`;
  const n = m.prompts.length;
  const which = n === 1 ? `Its one turn, ${short(m.prompts[0]!)}, now comes first` : `Its ${n} turns, from ${short(m.prompts[0]!)} to ${short(m.prompts.at(-1)!)}, now come first`;
  return `The person merged another session, ${from}, into this one. ${which} in this conversation; what comes after is this session's own, and it is the one that goes on.${m.root ? ` The other session worked in the folder ${m.root}: its relative paths are from there.` : ""}${m.at ? ` It was last used on ${m.at.slice(0, 10)}, and files may have changed since.` : ""}`;
}

/** A turn a CLI took by itself after its answer. */
export function laterNote(provider: string, tools: string[], text: string, error?: string): string {
  const did = tools.length ? ` It used ${tools.join(", ")}.` : "";
  return `After its answer, ${provider} went on with work it had left running (a background command or a schedule of its own).${did} It said:\n${text || error || "(nothing)"}`;
}
