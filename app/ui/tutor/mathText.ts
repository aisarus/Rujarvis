/** Где в тексте формулы: банк вопросов и модель пишут их то в долларах, то в скобках, то вовсе голыми. */

export interface MathPart {
  text: string;
  math: boolean;
}

const MARKED = /(\$\$[^$]+\$\$|\$[^$]+\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\])/u;
/** Вся строка — одна команда LaTeX без знаков доллара. */
const BARE = /^\\[a-zA-Z]+[\s{(_^\\\d]/u;

export function mathParts(text: string): MathPart[] {
  if (BARE.test(text.trim()) && !/[\p{Script=Cyrillic}\p{Script=Hebrew}]/u.test(text)) return [{ text: text.trim(), math: true }];
  return text
    .split(MARKED)
    .filter(Boolean)
    .map((part) => (MARKED.test(part) ? { text: part.replace(/^(?:\$\$?|\\[([])|(?:\$\$?|\\[)\]])$/gu, '').trim(), math: true } : { text: part, math: false }));
}
