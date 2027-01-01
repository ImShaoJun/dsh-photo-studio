import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const css = await readFile(new URL('../src/client/workflow.css', import.meta.url), 'utf8');

function luminance(hex) {
  const rgb = hex.match(/../g).map(pair => parseInt(pair, 16) / 255);
  const [r, g, b] = rgb.map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

for (const selector of ['.phg', '.phg[data-tone="dark"]']) {
  test(selector + ' maintains readable action and status text on each surface', () => {
    const rule = css.split(selector + ' {')[1].split('}')[0];
    const colors = new Map([...rule.matchAll(/--([\w-]+): #([\da-f]{6});/gi)].map(([, name, hex]) => [name, luminance(hex)]));
    const check = (text, surface) => {
      const a = colors.get(text), b = colors.get(surface);
      const contrast = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      assert.ok(contrast >= 4.5, text + ' on ' + surface + ' has contrast ' + contrast.toFixed(2));
    };
    for (const surface of ['paper', 'panel', 'wash', 'sidebar', 'selected']) {
      for (const text of ['ink', 'body', 'muted', 'link']) check(text, surface);
    }
    check('on-accent', 'accent');
    check('on-accent', 'accent-hover');
    check('on-inactive', 'inactive');
  });
}
