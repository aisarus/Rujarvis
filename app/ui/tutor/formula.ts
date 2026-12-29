import katex from 'katex';

import { INK } from './drawings';
import { mathParts } from './mathText';

/** `full` — в строке, но в полный рост: дробь в варианте ответа должна читаться. */
export function formula(tex: string, display: boolean, full = false): HTMLElement {
  const el = document.createElement(display ? 'div' : 'span');
  el.className = display ? 'formula' : 'formula inline';
  el.dir = 'ltr';
  el.dataset.plain = tex;
  katex.render(full ? `\\displaystyle ${tex}` : tex, el, { displayMode: display, throwOnError: false, strict: 'ignore', trust: false, errorColor: INK.blue });
  return el;
}

/** Текст, в котором формулы нарисованы, а не показаны кодом. */
export function withMath<E extends HTMLElement>(el: E, text: string, full = false): E {
  for (const part of mathParts(text)) el.append(part.math ? formula(part.text, false, full) : part.text);
  return el;
}
