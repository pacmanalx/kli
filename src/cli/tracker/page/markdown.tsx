import { memo, type ReactNode } from "react";

/** An answer's markdown as React elements: nothing in it is ever taken as HTML, and links go only to http(s). */

const INLINE = /(`+)([\s\S]*?[^`])\1(?!`)|\*\*([\s\S]+?)\*\*|~~([\s\S]+?)~~|(?<![\w*])\*(?![\s*])([^*\n]+?)\*(?!\w)|(?<!\w)_(?![\s_])([^_\n]+?)_(?!\w)|\[([^\]\n]+)\]\(([^()\s]+(?:\([^()\s]*\))?)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/;

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text;
  for (let k = 0; rest; k++) {
    const m = INLINE.exec(rest);
    if (!m) {
      out.push(rest);
      break;
    }
    if (m.index) out.push(rest.slice(0, m.index));
    rest = rest.slice(m.index + m[0].length);
    if (m[2] !== undefined) out.push(<code key={k}>{m[2]}</code>);
    else if (m[3] !== undefined) out.push(<b key={k}>{inline(m[3])}</b>);
    else if (m[4] !== undefined) out.push(<s key={k}>{inline(m[4])}</s>);
    else if (m[5] !== undefined || m[6] !== undefined) out.push(<em key={k}>{inline((m[5] ?? m[6])!)}</em>);
    else {
      const url = m[8] ?? m[9]!;
      const label = m[7] !== undefined ? inline(m[7]) : url;
      out.push(/^https?:\/\//.test(url) ? <a key={k} href={url} target="_blank" rel="noopener noreferrer">{label}</a> : <span key={k} title={url}>{label}</span>);
    }
  }
  return out;
}

const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const FENCE = /^\s*(```+|~~~+)\s*([\w+-]*)/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));

function blocks(lines: string[]): ReactNode[] {
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i]!;
    const key = i;
    const fence = FENCE.exec(l);
    if (!l.trim()) i++;
    else if (fence) {
      const body: string[] = [];
      // a fence still open (an answer that comes) goes to the end
      for (i++; i < lines.length && !lines[i]!.trim().startsWith(fence[1]!); i++) body.push(lines[i]!);
      i++;
      out.push(<Code key={key} text={body.join("\n")} diff={fence[2] === "diff"} />);
    } else if (/^#{1,6}\s/.test(l)) {
      out.push(<h3 key={key} className={`h${/^#+/.exec(l)![0].length}`}>{inline(l.replace(/^#+\s+/, "").replace(/\s+#+$/, ""))}</h3>);
      i++;
    } else if (RULE.test(l)) {
      out.push(<hr key={key} />);
      i++;
    } else if (l.trimStart().startsWith(">")) {
      const body: string[] = [];
      while (i < lines.length && lines[i]!.trimStart().startsWith(">")) body.push(lines[i++]!.replace(/^\s*>\s?/, ""));
      out.push(<blockquote key={key}>{blocks(body)}</blockquote>);
    } else if (l.includes("|") && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] ?? "") && lines[i + 1]!.includes("|")) {
      const head = cells(l);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i]!.includes("|") && lines[i]!.trim(); i++) rows.push(cells(lines[i]!));
      out.push(
        <div key={key} className="table">
          <table>
            <thead><tr>{head.map((c, n) => <th key={n}>{inline(c)}</th>)}</tr></thead>
            <tbody>{rows.map((r, n) => <tr key={n}>{head.map((_, c) => <td key={c}>{inline(r[c] ?? "")}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
    } else if (ITEM.test(l)) {
      const [, pad, mark] = ITEM.exec(l)!;
      const indent = pad!.length;
      const ordered = /\d/.test(mark!);
      const items: string[][] = [];
      while (i < lines.length) {
        const m = ITEM.exec(lines[i]!);
        if (m && m[1]!.length <= indent) {
          if (m[1]!.length < indent || /\d/.test(m[2]!) !== ordered) break;
          items.push([m[3]!]);
        } else if (!lines[i]!.trim()) {
          // a blank line inside the list, when what comes next is still of it
          const next = lines[i + 1] ?? "";
          if (!/^\s{2,}\S/.test(next) && !ITEM.test(next)) break;
          items.at(-1)!.push("");
        } else if (/^\s/.test(lines[i]!)) items.at(-1)!.push(lines[i]!.replace(new RegExp(`^\\s{0,${indent + mark!.length + 1}}`), ""));
        else break;
        i++;
      }
      const li = items.map((it, n) => {
        const body = blocks(it);
        return <li key={n}>{body}</li>;
      });
      out.push(ordered ? <ol key={key} start={parseInt(mark!)}>{li}</ol> : <ul key={key}>{li}</ul>);
    } else {
      const body: string[] = [l];
      for (i++; i < lines.length; i++) {
        const n = lines[i]!;
        if (!n.trim() || FENCE.test(n) || /^#{1,6}\s/.test(n) || ITEM.test(n) || n.trimStart().startsWith(">") || RULE.test(n)) break;
        body.push(n);
      }
      out.push(<p key={key}>{inline(body.join("\n"))}</p>);
    }
  }
  return out;
}

export const Markdown = memo(({ text }: { text: string }) => <>{blocks(text.split("\n"))}</>);

/** Past this, code is not colored: it is there to be read, not to hold the page. */
const PLAIN = 30_000;
const WORDS = /("[^"\n]*"|'[^'\n]*'|\b(?:const|let|return|export|function|if|else|for|of|throw|new|import|from|async|await|def|class)\b|\b\d+\b)/;

export const Code = memo(({ text, diff }: { text: string; diff?: boolean }) => {
  if (text.length > PLAIN && !diff) return <pre>{text}</pre>;
  const paint = (l: string) => l.split(WORDS).map((p, i) => (i % 2 ? <span key={i} className={/^["']/.test(p) ? "str" : /^\d/.test(p) ? "num" : "kw"}>{p}</span> : p));
  return <pre>{text.split("\n").map((l, i) => <span key={i} className={diff && l.startsWith("+") ? "add" : diff && l.startsWith("-") ? "del" : "plain"}>{paint(l)}</span>)}</pre>;
});
