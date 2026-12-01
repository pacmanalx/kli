import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { lintGutter, lintKeymap, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { EditorState, RangeSetBuilder, StateEffect, StateField, type Extension } from "@codemirror/state";
import {
  crosshairCursor,
  Decoration,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  hoverTooltip,
  keymap,
  lineNumbers,
  rectangularSelection,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";
import { runbook, runbookHighlight } from "./language.ts";

/**
 * The runbookbuilder's editor: CodeMirror 6, whole (colors, folding, search, several cursors, brackets, history), with
 * what the server says of the text put in it: the problems, the colors of a text alone that a model is asked, the last
 * run's measures at the end of each line, and the line a run is on.
 */

export interface Analysis {
  problems: { from: number; to: number; line: number; message: string }[];
  marks: { start: number; end: number; kind: "question" | "task" }[];
  lenses: { line: number; text: string }[];
}

export interface EditorHooks {
  changed: (text: string) => void;
  cursor: (offset: number) => void;
  save: () => void;
  complete: (text: string, at: number) => Promise<{ from: number; items: { label: string; kind: string; detail?: string; insert?: string }[] }>;
  hover: (text: string, at: number) => Promise<{ start: number; end: number; text: string } | null>;
  definition: (text: string, at: number) => void;
}

/** What the server found in the text, put in the editor at once (one analysis gives the problems, marks and lenses). */
const analyzed = StateEffect.define<Analysis>();
const running = StateEffect.define<number | null>();

class Lens extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  override eq(other: Lens) {
    return other.text === this.text;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-lens";
    span.textContent = this.text;
    return span;
  }
}

const decorations = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    set = set.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(analyzed)) continue;
      const doc = tr.state.doc;
      const ranges: { from: number; to: number; deco: Decoration }[] = [];
      for (const m of e.value.marks) if (m.end <= doc.length) ranges.push({ from: m.start, to: m.end, deco: Decoration.mark({ class: m.kind === "question" ? "cm-question" : "cm-task" }) });
      for (const l of e.value.lenses)
        if (l.line <= doc.lines) {
          const end = doc.line(l.line).to;
          ranges.push({ from: end, to: end, deco: Decoration.widget({ widget: new Lens(l.text), side: 1 }) });
        }
      ranges.sort((a, b) => a.from - b.from || a.to - b.to);
      const b = new RangeSetBuilder<Decoration>();
      for (const r of ranges) b.add(r.from, r.to, r.deco);
      set = b.finish();
    }
    return set;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const runLine = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    set = set.map(tr.changes);
    for (const e of tr.effects)
      if (e.is(running)) {
        if (e.value === null || e.value > tr.state.doc.lines) set = Decoration.none;
        else {
          const line = tr.state.doc.line(e.value);
          set = Decoration.set([Decoration.line({ class: "cm-running" }).range(line.from)]);
        }
      }
    return set;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** A little of markdown, as the hover sends it: **bold**, `code`, _italic_, paragraphs. */
export function markdown(text: string): string {
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return esc
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/(^|\s)_([^_]+)_(?=\s|$)/g, "$1<i>$2</i>")
    .split("\n\n")
    .join("<br>");
}

const KIND: Record<string, Completion["type"]> = { keyword: "keyword", type: "type", function: "function", variable: "variable", field: "property", model: "constant", skill: "namespace", file: "text", value: "enum" };

export function createEditor(parent: HTMLElement, doc: string, hooks: EditorHooks): EditorView {
  const fromServer = async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const word = ctx.matchBefore(/[\p{L}\p{N}_$./<"#:-]*/u);
    if (!ctx.explicit && (!word || word.from === word.to)) return null;
    const r = await hooks.complete(ctx.state.doc.toString(), ctx.pos);
    if (ctx.aborted || !r.items.length) return null;
    return { from: r.from, options: r.items.map((i) => ({ label: i.label, type: KIND[i.kind] ?? "text", ...(i.detail && { detail: i.detail }), ...(i.insert && { apply: i.insert }) })), validFor: /^[\p{L}\p{N}_]*$/u };
  };
  const extensions: Extension[] = [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    foldGutter(),
    lintGutter(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    runbook(),
    syntaxHighlighting(runbookHighlight),
    bracketMatching(),
    closeBrackets(),
    autocompletion({ override: [fromServer], activateOnTyping: true }),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    decorations,
    runLine,
    hoverTooltip(async (view, pos) => {
      const h = await hooks.hover(view.state.doc.toString(), pos);
      if (!h) return null;
      return {
        pos: h.start,
        end: h.end,
        above: true,
        create: () => {
          const dom = document.createElement("div");
          dom.className = "cm-hover";
          dom.innerHTML = markdown(h.text);
          return { dom };
        },
      };
    }),
    keymap.of([
      { key: "Mod-s", run: () => (hooks.save(), true), preventDefault: true },
      { key: "F12", run: (view) => (hooks.definition(view.state.doc.toString(), view.state.selection.main.head), true) },
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...foldKeymap,
      ...completionKeymap,
      ...lintKeymap,
      indentWithTab,
    ]),
    EditorView.domEventHandlers({
      // Cmd or Ctrl and a click: where the name is declared
      click: (event, view) => {
        if (!(event.metaKey || event.ctrlKey)) return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos === null) return false;
        hooks.definition(view.state.doc.toString(), pos);
        return true;
      },
    }),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) hooks.changed(u.state.doc.toString());
      if (u.selectionSet || u.docChanged) hooks.cursor(u.state.selection.main.head);
    }),
    EditorView.lineWrapping,
  ];
  return new EditorView({ parent, state: EditorState.create({ doc, extensions }) });
}

/** Puts an analysis in the editor: the problems (in the gutter and under the text), the marks, the lenses. */
export function showAnalysis(view: EditorView, a: Analysis): void {
  const length = view.state.doc.length;
  const diagnostics: Diagnostic[] = a.problems.map((p) => ({ from: Math.min(p.from, length), to: Math.min(Math.max(p.to, p.from), length), severity: "error", message: p.message, source: "kli" }));
  view.dispatch(setDiagnostics(view.state, diagnostics), { effects: analyzed.of(a) });
}

/** The line a run is on, lit; null puts it out. */
export function showRunning(view: EditorView, line: number | null): void {
  view.dispatch({ effects: running.of(line) });
}

/** Replaces the whole text (a file opened, or loaded again after a change outside), keeping nothing of the old one. */
export function setText(view: EditorView, text: string): void {
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
}

/** Puts the cursor on a line (and column), in sight. */
export function goTo(view: EditorView, line: number, col = 1): void {
  const l = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines)));
  const pos = Math.min(l.from + col - 1, l.to);
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
  view.focus();
}
