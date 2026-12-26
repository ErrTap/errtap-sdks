import { emitKeypressEvents } from 'node:readline';
import { stripVTControlCharacters as strip } from 'node:util';
import manifest from '../package.json' with { type: 'json' };

const out = process.stdout;
const fancy = Boolean(out.isTTY && process.env.TERM !== 'dumb');
const animated = fancy && !process.env.CI;
export const interactive = Boolean(animated && process.stdin.isTTY);
// getColorDepth honors NO_COLOR, FORCE_COLOR and terminals without 24-bit support.
const depth = fancy ? out.getColorDepth() : 1;

// Style word by word so wrapping a line never bleeds color into the rail.
const paint = (on, off) => text => depth < 4 ? String(text)
  : String(text).replace(/\S+/g, word => '\x1b[' + on + 'm' + word + '\x1b[' + off + 'm');
const tone = (rgb, indexed, basic) => paint(depth >= 24 ? '38;2;' + rgb : depth >= 8 ? '38;5;' + indexed : basic, 39);
export const pink = tone('255;79;150', 205, 95);
export const green = tone('74;201;134', 78, 32);
export const amber = tone('240;177;72', 215, 33);
export const red = tone('244;88;88', 203, 31);
export const dim = paint(2, 22);
export const bold = paint(1, 22);

function gradient(text) {
  if (depth < 24) return pink(text);
  return [...text].map((char, i) => {
    const at = i / (text.length - 1);
    return '\x1b[38;2;255;' + Math.round(79 + 66 * at) + ';' + Math.round(150 - 62 * at) + 'm' + char;
  }).join('') + '\x1b[39m';
}

const size = text => strip(text).length;
export const pad = (text, width) => text + ' '.repeat(Math.max(0, width - size(text)));

export function fit(text, max) {
  if (size(text) <= max) return text;
  let used = 0, result = '';
  for (const part of text.split(/(\x1b\[[\d;]*m)/)) {
    if (part.startsWith('\x1b')) { result += part; continue; }
    result += part.slice(0, Math.max(0, max - 1 - used));
    used += part.length;
  }
  return result + '…';
}

export function wrap(text, max) {
  const lines = [];
  for (const paragraph of String(text).split('\n')) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      if (line && size(line) + size(word) + 1 > max) { lines.push(line); line = word; }
      else line = line ? line + ' ' + word : word || ' ';
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

// A connected rail in terminals. Plain lines in pipes and CI logs.
function block(symbol, text, indent = 0, write = console.log) {
  const max = fancy ? Math.min(out.columns || 80, 96) - 3 - indent : Infinity;
  for (const [i, row] of wrap(text, max).entries()) {
    write((fancy ? (i ? dim('│') : symbol) + '  ' : '') + (i ? ' '.repeat(indent) : '') + row);
  }
}
const marks = { ok: green('✓'), warn: amber('▲'), fail: red('✗'), info: dim('·'), add: green('+'), edit: amber('~') };

export const line = text => block(dim('│'), text);
export const gap = () => { if (fancy) console.log(dim('│')); };
export const step = title => { gap(); block(pink('◇'), bold(title)); };
export const item = (mark, text) => block(dim('│'), marks[mark] + ' ' + text, 2);
export const outro = text => { gap(); block(fancy ? dim('└') : '', text); if (fancy) console.log(); };

export function banner(subtitle = 'Error tracking, uptime and releases') {
  return ['', '  ' + gradient('█▀▀ █▀█ █▀█ ▀█▀ ▄▀█ █▀█'),
    '  ' + gradient('██▄ █▀▄ █▀▄  █  █▀█ █▀▀') + '   ' + dim('v' + manifest.version), '', '  ' + dim(subtitle)].join('\n');
}
export const helpHeading = fancy ? banner() + '\n' : 'ErrTap CLI ' + manifest.version + '\n';

export function intro(title, big = false) {
  if (!fancy) return;
  if (big) console.log(banner());
  console.log('\n' + pink('◆') + '  ' + bold(big ? title : 'ErrTap') + (big ? '' : dim('  ' + title)));
}

export function table(rows) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map(row => size(row[i]))));
  return rows.map(row => row.map((cell, i) => pad(cell, widths[i])).join('   ').trimEnd());
}

export const bytes = n => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';

export class Cancelled extends Error {}

/** An error with the steps that resolve it. */
export function problem(message, ...steps) {
  return Object.assign(new Error(message), { steps });
}

export function fail(error) {
  const write = text => console.error(process.stderr.isTTY ? text : strip(text));
  if (error instanceof Cancelled) {
    if (fancy) write(dim('└') + '  ' + dim(error.message || 'Cancelled. No files changed.') + '\n');
    return 130;
  }
  if (fancy) write(dim('│'));
  block(red('■'), (fancy ? '' : '[errtap] ') + error.message, 0, write);
  for (const next of error.steps ?? []) block(dim('│'), dim('→') + ' ' + next, 2, write);
  if (fancy) write(dim('└') + '\n');
  return 1;
}

// Rollback must finish before Ctrl+C can end the process.
let critical = false;
process.on('SIGINT', () => {
  if (critical) return;
  if (fancy) out.write('\x1b[?25h\n');
  process.exit(130);
});
export async function uninterrupted(task) {
  critical = true;
  try { return await task(); } finally { critical = false; }
}

const frames = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
export async function spin(text, task) {
  if (!animated) return task(() => {});
  let detail = '', i = 0;
  const draw = () => out.write('\r\x1b[K' + fit(pink(frames[i++ % 10]) + '  ' + text + (detail && '  ' + dim(detail)), (out.columns || 80) - 1));
  out.write('\x1b[?25l');
  draw();
  const timer = setInterval(draw, 80);
  try {
    return await task(value => { detail = strip(value).replace(/[\x00-\x1f]+/g, ' ').trim(); });
  } finally {
    clearInterval(timer);
    out.write('\r\x1b[K\x1b[?25h');
  }
}

export function bar(done, total, width = 24) {
  const filled = Math.round(done / total * width);
  return '━'.repeat(filled) + '─'.repeat(width - filled) + '  ' + Math.round(done / total * 100) + '%';
}

// ponytail: rows are cut to the terminal width, resizing mid-question can leave a stale row
function prompt(render, onKey) {
  return new Promise((resolve, reject) => {
    const { stdin } = process;
    let drawn = 0;
    const draw = state => {
      const rows = render(state).map(row => fit(row, (out.columns || 80) - 1));
      out.write((drawn ? '\x1b[' + drawn + 'A' : '') + '\r\x1b[J' + rows.join('\n') + '\n');
      drawn = rows.length;
    };
    const end = (settle, value, state) => {
      stdin.off('keypress', press);
      stdin.setRawMode(false);
      stdin.pause();
      draw(state);
      out.write('\x1b[?25h');
      settle(value);
    };
    const press = (text, key) => {
      if ((key.ctrl && ['c', 'd'].includes(key.name)) || key.name === 'escape') return end(reject, new Cancelled(), 'cancelled');
      const answer = onKey(text, key);
      if (answer) end(resolve, answer.value, 'done');
      else draw();
    };
    emitKeypressEvents(stdin);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('keypress', press);
    out.write('\x1b[?25l');
    draw();
  });
}

const settled = (state, message, answer) => [dim('│'), (state === 'done' ? pink('◇') : red('■')) + '  ' + message + '  ' + dim(state === 'done' ? answer : 'cancelled')];
const question = message => [dim('│'), pink('◆') + '  ' + bold(message)];
const footer = keys => dim('└  ' + keys);

export const ui = {
  select(message, options, initial = 0) {
    let at = initial;
    const width = Math.max(...options.map(o => o.label.length));
    return prompt(state => state ? settled(state, message, options[at].label) : [
      ...question(message),
      ...options.map((o, i) => dim('│') + '  ' + (i === at ? pink('●') + ' ' + pad(o.label, width) : dim('○ ' + pad(o.label, width))) + (o.hint ? '   ' + dim(o.hint) : '')),
      footer('↑↓ move · enter select · esc cancel'),
    ], (text, key) => {
      if (key.name === 'return' || key.name === 'enter') return { value: options[at].value };
      if (['up', 'k'].includes(key.name)) at = (at + options.length - 1) % options.length;
      if (['down', 'j', 'tab'].includes(key.name)) at = (at + 1) % options.length;
      if (options[Number(text) - 1]) at = Number(text) - 1;
    });
  },
  confirm(message, on = true, hint = '') {
    return prompt(state => state ? settled(state, message, on ? 'Yes' : 'No') : [
      ...question(message),
      ...(hint ? wrap(hint, Math.min(out.columns || 80, 96) - 4).map(row => dim('│') + '  ' + dim(row)) : []),
      dim('│') + '  ' + (on ? pink('●') + ' Yes   ' + dim('○ No') : dim('○ Yes') + '   ' + pink('●') + ' No'),
      footer('←→ change · y/n answer · enter confirm'),
    ], (text, key) => {
      if (key.name === 'y' || key.name === 'n') { on = key.name === 'y'; return { value: on }; }
      if (key.name === 'return' || key.name === 'enter') return { value: on };
      if (['left', 'right', 'up', 'down', 'tab', 'space', 'h', 'l'].includes(key.name)) on = !on;
    });
  },
  text(message, hint, check) {
    let value = '', error = '';
    return prompt(state => state ? settled(state, message, 'entered') : [
      ...question(message),
      // Keep the end of a long value visible while it is pasted.
      dim('│') + '  ' + (value ? value.slice(-((out.columns || 80) - 8)) : dim(hint)) + pink('▏'),
      error ? red('└  ' + error) : footer('enter confirm · esc cancel'),
    ], (text, key) => {
      error = '';
      if (key.name === 'return' || key.name === 'enter') {
        value = value.trim();
        try { check(value); return { value }; } catch (e) { error = e.message; return; }
      }
      if (key.name === 'backspace') value = value.slice(0, -1);
      else if (key.ctrl && key.name === 'u') value = '';
      else if (text && !key.ctrl && !key.meta && text >= ' ') value += text;
    });
  },
};
