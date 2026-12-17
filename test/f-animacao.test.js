// Frente F: animação do fluxo de download (coleção emilkowalski/skills).
// Regras estruturais: só transform/opacity (composite-only), durações de UI
// < 300ms, easing forte sem ease-in, entrada da fila limitada, reduced-motion
// cobrindo os loops novos e nenhum layout animado em item da fila.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const cssRaw = read('src/styles.css');
const css = cssRaw.replace(/\/\*[\s\S]*?\*\//g, '');
const renderer = read('src/renderer.js');
const html = read('src/index.html');

const LAYOUT_PROPS = ['width', 'height', 'top', 'left', 'right', 'bottom',
  'margin', 'padding'];

function ruleBody(selectorRe, label) {
  const m = css.match(selectorRe);
  assert.ok(m, `${label}: regra encontrada`);
  return m[1];
}
function keyframeBody(name) {
  const start = css.indexOf(`@keyframes ${name}{`);
  assert.notStrictEqual(start, -1, `@keyframes ${name} existe`);
  let depth = 0;
  for (let i = start; i < css.length; i++) {
    if (css[i] === '{') depth++;
    if (css[i] === '}' && --depth === 0) return css.slice(start, i + 1);
  }
  assert.fail(`@keyframes ${name} fecha`);
}

test('f: tokens de easing fortes das skills, sem ease-in de UI', () => {
  assert.match(css, /--ease-out:cubic-bezier\(0\.23,1,0\.32,1\)/);
  assert.match(css, /--ease-in-out:cubic-bezier\(0\.77,0,0\.175,1\)/);
  // ease-in puro (não ease-in-out) é proibido: atrasa o momento que o olho vê
  assert.doesNotMatch(css, /(?<![-\w])ease-in(?![-\w])/);
  assert.doesNotMatch(css, /transition:all\b/);
  assert.doesNotMatch(css, /scale\(0\)/);
});

test('f: toda duração de UI <= 300ms (loops de estado são a exceção)', () => {
  const decls = [...css.matchAll(/(transition|animation)(?:-duration)?:([^;}]+)/g)];
  assert.ok(decls.length >= 15, `declarações de movimento: ${decls.length}`);
  for (const [, kind, value] of decls) {
    if (kind === 'animation' && /\binfinite\b/.test(value)) continue; // shimmer/pulso
    // Exceção declarada (pedido do dono 2026-12-17, Magic UI
    // AnimatedThemeToggler): a troca de tema é um momento ocasional e
    // visível na tela inteira, não UI de rotina — duração própria de
    // 400ms ease-in-out, reduced-motion instantâneo.
    if (kind === 'animation' && /--zypa-theme-vt-duration/.test(value)) {
      for (const t of value.matchAll(/([\d.]+)(ms|s)\b/g)) {
        const ms = t[2] === 's' ? Number(t[1]) * 1000 : Number(t[1]);
        assert.ok(ms <= 400, `troca de tema tem ${ms}ms > 400ms`);
      }
      continue;
    }
    for (const t of value.matchAll(/([\d.]+)(ms|s)\b/g)) {
      const ms = t[2] === 's' ? Number(t[1]) * 1000 : Number(t[1]);
      assert.ok(ms <= 300, `${kind}:${value.trim()} tem ${ms}ms > 300ms`);
    }
  }
});

test('f: progresso é scaleX composite-only, nunca width', () => {
  const fill = ruleBody(/\.bar i\{([^}]*)\}/, '.bar i');
  assert.match(fill, /width:100%/);
  assert.match(fill, /transform:scaleX\(0\)/);
  assert.match(fill, /transform-origin:left/);
  assert.match(fill, /transition:transform 220ms linear/);
  assert.doesNotMatch(css, /transition:[^;}]*\bwidth\b/);
  assert.doesNotMatch(renderer, /\.style\.width/);
  assert.match(renderer, /fill\.style\.transform = `scaleX\(/);
  // reset instantâneo: barra nova não rebobina animando de volta
  assert.match(renderer, /setBarFill\(\$\('barDl'\), 0, true\)/);
});

test('f: convertendo/indeterminado têm brilho só com transform/opacity', () => {
  assert.match(css, /\.bar\.converting::after,\.bar\.indeterminate::after\{[^}]*animation:bar-shimmer/);
  assert.match(css, /\.bar\.indeterminate i\{transform:scaleX\(\.35\)!important\}/);
  const shimmer = keyframeBody('bar-shimmer');
  assert.match(shimmer, /translateX\(100%\)/);
  const converting = keyframeBody('converting');
  assert.match(converting, /opacity/);
  // indeterminado tira o aria-valuenow (sem % falso p/ leitor de tela)
  assert.match(renderer, /removeAttribute\('aria-valuenow'\)/);
  assert.match(renderer, /setBarIndeterminate\(r\.bar, !!item\.phase\)/);
});

test('f: nenhum keyframe anima layout', () => {
  for (const name of ['bootpop', 'queue-enter', 'chip-pop', 'bar-shimmer', 'converting']) {
    const body = keyframeBody(name);
    for (const prop of LAYOUT_PROPS) {
      assert.doesNotMatch(body, new RegExp(`(^|[;{])\\s*${prop}(-\\w+)?:`),
        `@keyframes ${name} não anima ${prop}`);
    }
  }
});

test('f: item da fila não anima layout e entrada é transform/opacity', () => {
  const item = ruleBody(/\.queue-item\{([^}]*)\}/, '.queue-item');
  const transition = item.match(/transition:([^;]+)/)[1];
  for (const prop of LAYOUT_PROPS) {
    assert.doesNotMatch(transition, new RegExp(`\\b${prop}\\b`),
      `.queue-item não transiciona ${prop}`);
  }
  assert.match(css, /\.queue-item\.queue-enter\{animation:queue-enter 240ms var\(--ease-out\) both; animation-delay:var\(--enter-delay,0ms\)\}/);
  assert.match(keyframeBody('queue-enter'), /opacity:0; transform:translateY\(6px\) scale\(\.99\)/);
  // saída mais rápida que a entrada (180ms na transition do item)
  assert.match(css, /\.queue-item\.queue-exit\{opacity:0; transform:translateX\(12px\)/);
  assert.match(transition, /transform 180ms/);
});

test('f: entrada da fila limitada a 8 itens novos, atraso não-uniforme', () => {
  const m = renderer.match(/ENTER_DELAYS_MS = \[([^\]]+)\]/);
  assert.ok(m, 'ENTER_DELAYS_MS existe');
  const delays = m[1].split(',').map((s) => Number(s.trim()));
  assert.ok(delays.length <= 8, `no máximo 8 entradas animadas: ${delays.length}`);
  assert.ok(Math.max(...delays) <= 200, 'último atraso curto: total < ~450ms');
  const gaps = delays.slice(1).map((d, i) => d - delays[i]);
  assert.ok(new Set(gaps).size > 1, `atrasos não-uniformes (sem metrônomo): ${gaps}`);
  // só item recém-adicionado entra no mapa; limpar a fila zera o mapa
  assert.match(renderer, /enterUids\.set\(uid, ENTER_DELAYS_MS\[enterCount\+\+\]\)/);
  assert.match(renderer, /enterUids\.clear\(\)/);
  // remoção espera a saída, mas reduced-motion remove já; lote pula o item
  assert.match(renderer, /reducedMotion\(\) \? 0 : 180/);
  assert.match(renderer, /item\._removing/);
});

test('f: chips de estado transicionam cor sem piscar e pop só na troca', () => {
  for (const sel of ['.qchip.analyzing', '.qchip.retrying', '.qchip.canceled',
    '.status-chip[data-state="converting"]', '.status-chip[data-state="error"]',
    '.status-chip[data-state="done"]']) {
    assert.ok(css.includes(sel), `${sel} existe`);
  }
  const qchip = ruleBody(/\.qchip\{([^}]*)\}/, '.qchip');
  assert.match(qchip, /transition:background-color 200ms ease,color 200ms ease,border-color 200ms ease/);
  // pop sem opacity: texto do chip não perde contraste no movimento
  assert.doesNotMatch(keyframeBody('chip-pop'), /opacity/);
  assert.match(renderer, /li\._chipKind !== chipKind/);
  assert.match(renderer, /chip\.dataset\.state !== k/);
  // nenhuma cor nova: chips só com tokens já validados em AA (frente E)
  assert.doesNotMatch(css.replace(/:root(?:\[data-theme="light"\])?\{[^}]*\}/g, ''),
    /#[0-9a-fA-F]{3,8}\b/);
});

test('f: botões têm press feedback e hover com movimento é gated', () => {
  for (const sel of ['.btn:active', '.mini:active', '.quals button:active',
    '.seg button:active', '.theme-switch button:active']) {
    const body = ruleBody(new RegExp(
      sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{([^}]*)\\}'), sel);
    assert.match(body, /transform:scale\(\.9[78]\)/, `${sel} scale de press`);
  }
  const btnHover = ruleBody(/\.btn:hover\{([^}]*)\}/, '.btn:hover base');
  assert.doesNotMatch(btnHover, /transform/, 'hover base sem movimento');
  assert.match(css, /@media \(hover:hover\) and \(pointer:fine\)\{\s*\.btn:hover\{transform:translateY\(-1px\)\}/);
  // foco visível intacto
  assert.match(css, /button:focus-visible, input:focus-visible, textarea:focus-visible\{outline:2px solid var\(--txt\)/);
});

test('f: toast/update/painéis entram por transition + @starting-style', () => {
  assert.match(css, /\.toast\{[^}]*transition:opacity 260ms var\(--ease-out\),transform 260ms var\(--ease-out\);\s*@starting-style\{opacity:0; transform:translateY\(10px\) scale\(\.97\)\}/);
  assert.match(css, /\.toast\.toast-out\{opacity:0;[^}]*transition-duration:180ms\}/);
  assert.doesNotMatch(css, /@keyframes slide/);
  assert.match(renderer, /classList\.add\('toast-out'\)/);
  assert.match(css, /\.update-bar\{[^}]*@starting-style\{opacity:0; transform:translateY\(-8px\)\}/);
  assert.match(css, /\.batch-panel,\.preview,\.progress,\.error,\.success\{[^}]*@starting-style\{opacity:0; transform:translateY\(6px\)/);
  // fila: uma entrada por container — painel parado, item novo anima
  assert.doesNotMatch(css, /\.queue\{[^}]*@starting-style/);
  // barra de atualização anuncia progresso
  assert.match(html, /id="updProgWrap" role="progressbar"[^>]*aria-valuenow="0"/);
  assert.match(renderer, /\$\('updProgWrap'\)\.setAttribute\('aria-valuenow'/);
});

test('f: números tabulares onde o valor muda sem parar', () => {
  assert.match(css, /#pctLabel,#speedLabel,#bootPct,\.queue-sub,\.queue-num\{font-variant-numeric:tabular-nums\}/);
});

test('f: reduced-motion mantém a regra global e desliga os loops novos', () => {
  const start = css.indexOf('@media (prefers-reduced-motion: reduce)');
  assert.notStrictEqual(start, -1, 'bloco reduced-motion existe');
  const block = css.slice(start);
  assert.match(block, /animation-duration:\.01ms!important/);
  assert.match(block, /transition-duration:\.01ms!important/);
  for (const sel of ['.bar.converting::after', '.bar.indeterminate::after',
    '.bar.converting i', '.queue-item.queue-enter', '.chip-pop', '.boot-logo']) {
    assert.ok(block.includes(sel), `reduced-motion cobre ${sel}`);
  }
  assert.match(block, /animation:none!important/);
  assert.match(block, /\.bar::after\{display:none\}/);
});
