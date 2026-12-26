import { dim, fit, green, item, line, red } from './terminal.mjs';

// ponytail: quadratic LCS after trimming equal ends, fine for the few small files setup edits
export function diffLines(before, after) {
  const split = text => text ? text.replace(/\r?\n$/, '').split(/\r?\n/) : [];
  const a = split(before), b = split(after);
  let head = 0, tail = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  while (tail < a.length - head && tail < b.length - head && a.at(-1 - tail) === b.at(-1 - tail)) tail++;
  const x = a.slice(head, a.length - tail), y = b.slice(head, b.length - tail);
  const longest = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      longest[i][j] = x[i] === y[j] ? longest[i + 1][j + 1] + 1 : Math.max(longest[i + 1][j], longest[i][j + 1]);
    }
  }
  const same = text => [' ', text];
  const rows = a.slice(0, head).map(same);
  for (let i = 0, j = 0; i < x.length || j < y.length;) {
    if (i < x.length && j < y.length && x[i] === y[j]) { rows.push(same(x[i++])); j++; }
    else if (i < x.length && (j === y.length || longest[i + 1][j] >= longest[i][j + 1])) rows.push(['-', x[i++]]);
    else rows.push(['+', y[j++]]);
  }
  return rows.concat(a.slice(a.length - tail).map(same));
}

export function listChanges(changes, originals, prefix = '') {
  for (const [path, text] of changes) {
    const old = originals.get(path);
    const rows = diffLines(String(old ?? ''), text);
    const count = sign => rows.filter(row => row[0] === sign).length;
    const total = old === null ? dim('new · ' + count('+') + (count('+') === 1 ? ' line' : ' lines')) : green('+' + count('+')) + ' ' + red('−' + count('-'));
    item(old === null ? 'add' : 'edit', prefix + path + '  ' + total);
  }
}

export function showDiff(changes, originals) {
  for (const [path, text] of changes) {
    const rows = diffLines(String(originals.get(path) ?? ''), text);
    const near = rows.map((_, i) => rows.slice(Math.max(0, i - 2), i + 3).some(row => row[0] !== ' '));
    line('');
    line(path);
    let hidden = false;
    for (const [i, [sign, source]] of rows.entries()) {
      if (!near[i]) { hidden = true; continue; }
      if (hidden) line(dim('  ⋯'));
      hidden = false;
      const row = fit(sign + ' ' + source.replaceAll('\t', '  '), Math.min(process.stdout.columns || 80, 96) - 4);
      line((sign === '+' ? green : sign === '-' ? red : dim)(row));
    }
  }
}
