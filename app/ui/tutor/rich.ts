/** Текст в надписях: что из разметки можно, как он читается словами и где у него строки. */

const TAGS = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'SUB', 'SUP', 'BR', 'DIV', 'P', 'UL', 'OL', 'LI', 'SPAN', 'FONT']);
const STYLES = ['color', 'font-size', 'font-weight', 'font-style', 'text-decoration', 'text-align'];
const DROP = new Set(['SCRIPT', 'STYLE', 'TITLE', 'META', 'LINK', 'HEAD', 'TEMPLATE', 'IFRAME', 'OBJECT']);

/** Только знакомые теги и стили: вставленное из браузера или Word приносит что угодно. */
export function cleanHtml(html: string): string {
  const from = new DOMParser().parseFromString(html, 'text/html').body;
  const out = document.createElement('div');
  const copy = (source: Node, target: HTMLElement): void => {
    for (const node of source.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        target.append(node.textContent ?? '');
        continue;
      }
      if (!(node instanceof HTMLElement) || DROP.has(node.tagName)) continue;
      if (!TAGS.has(node.tagName)) {
        copy(node, target);
        if (/^(?:H[1-6]|TR|SECTION|ARTICLE|BLOCKQUOTE|PRE)$/u.test(node.tagName)) target.append(document.createElement('br'));
        continue;
      }
      const el = document.createElement(node.tagName === 'FONT' ? 'span' : node.tagName);
      for (const s of STYLES) {
        const value = node.style.getPropertyValue(s);
        if (value && !/url|expression|var\(/iu.test(value)) el.style.setProperty(s, value);
      }
      if (node.tagName === 'FONT' && node.getAttribute('color')) el.style.color = node.getAttribute('color') as string;
      copy(node, el);
      target.append(el);
    }
  };
  copy(from, out);
  return out.innerHTML;
}

/** Формат, выданный на всю надпись, снимает такой же с её кусков. */
export function withoutStyle(html: string, style: 'color' | 'font-size'): string {
  const box = document.createElement('div');
  box.innerHTML = html;
  box.querySelectorAll<HTMLElement>('[style]').forEach((el) => el.style.removeProperty(style));
  return box.innerHTML;
}

export interface TextRow {
  text: string;
  rect: { left: number; top: number; right: number; bottom: number };
}

/** Строки так, как их видно на экране; степень читается «^», индекс — «_». */
export function visualRows(root: HTMLElement): TextRow[] {
  const rows: TextRow[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let raised: Element | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? '';
    const parent = node.parentElement?.closest('sup, sub') ?? null;
    for (let i = 0; i < text.length && i < 4_000; i += 1) {
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const r = range.getBoundingClientRect();
      const char = text[i] as string;
      if (r.height === 0) continue;
      let row = rows.at(-1);
      const overlap = row ? Math.min(row.rect.bottom, r.bottom) - Math.max(row.rect.top, r.top) : 0;
      if (!row || overlap < Math.min(r.height, row.rect.bottom - row.rect.top) * 0.4) {
        row = { text: '', rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom } };
        rows.push(row);
      }
      if (parent && parent !== raised) row.text += parent.tagName === 'SUP' ? '^' : '_';
      raised = parent;
      row.text += char;
      row.rect.left = Math.min(row.rect.left, r.left);
      row.rect.right = Math.max(row.rect.right, r.right);
      row.rect.top = Math.min(row.rect.top, r.top);
      row.rect.bottom = Math.max(row.rect.bottom, r.bottom);
    }
  }
  return rows.map((r) => ({ ...r, text: r.text.replace(/\s+/gu, ' ').trim() })).filter((r) => r.text);
}
