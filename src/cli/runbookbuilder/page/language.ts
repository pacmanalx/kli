import { delimitedIndent, foldInside, foldNodeProp, HighlightStyle, indentNodeProp, LanguageSupport, LRLanguage } from "@codemirror/language";
import { styleTags, Tag, tags as t } from "@lezer/highlight";
import { parser } from "./runbook-parser.ts";

/** The text a model is asked: of a question, and of a task. Their own colors, so the eye sees where a model comes in. */
export const questionText = Tag.define();
export const taskText = Tag.define();
const marker = Tag.define();

/** The runbook for CodeMirror: the colors of the Lezer grammar, the blocks that fold, the indent, the comments. */
export const runbookLanguage = LRLanguage.define({
  name: "runbook",
  parser: parser.configure({
    props: [
      styleTags({
        Keyword: t.controlKeyword,
        Logical: t.logicOperator,
        TypeName: t.typeName,
        Bool: t.bool,
        MarkerWord: t.modifier,
        Env: t.special(t.variableName),
        Identifier: t.variableName,
        Number: t.number,
        String: t.string,
        "Question/String": questionText,
        "Task/String": taskText,
        VarRef: t.special(t.string),
        Escape: t.escape,
        "${ }": t.special(t.brace),
        LineComment: t.lineComment,
        BlockComment: t.blockComment,
        Directive: t.processingInstruction,
        QuestionSign: marker,
        TaskSign: marker,
        Coalesce: t.operator,
        Operator: t.operator,
        "( )": t.paren,
        "[ ]": t.squareBracket,
        "{ }": t.brace,
        ". , ; :": t.punctuation,
      }),
      foldNodeProp.add({ Block: foldInside, BlockComment: (node) => ({ from: node.from + 2, to: node.to - 2 }) }),
      indentNodeProp.add({ Block: delimitedIndent({ closing: "}" }) }),
    ],
  }),
  languageData: {
    commentTokens: { line: "//", block: { open: "/*", close: "*/" } },
    closeBrackets: { brackets: ["(", "[", "{", '"'] },
    indentOnInput: /^\s*\}$/,
  },
});

/** The colors, from the page's palette (light and dark come from the CSS variables). */
export const runbookHighlight = HighlightStyle.define([
  { tag: [t.controlKeyword, t.logicOperator, t.modifier], color: "var(--kw)", fontWeight: "600" },
  { tag: t.typeName, color: "var(--type)" },
  { tag: [t.bool, t.number], color: "var(--num)" },
  { tag: t.string, color: "var(--str)" },
  { tag: [t.special(t.string), t.escape, t.special(t.brace)], color: "var(--ref)" },
  { tag: questionText, color: "var(--question)" },
  { tag: taskText, color: "var(--task)" },
  { tag: marker, color: "var(--accent)", fontWeight: "700" },
  { tag: [t.lineComment, t.blockComment], color: "var(--ink-3)", fontStyle: "italic" },
  { tag: t.processingInstruction, color: "var(--dir)" },
  { tag: t.special(t.variableName), color: "var(--kw)" },
  { tag: t.operator, color: "var(--ink-2)" },
]);

export function runbook(): LanguageSupport {
  return new LanguageSupport(runbookLanguage);
}
