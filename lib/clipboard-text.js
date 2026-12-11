'use strict';

/* Leitura da área de transferência em vários formatos (botão Colar).
 *
 * Bug real (1.7.2): copiar de alguns apps (WhatsApp, compartilhar do
 * navegador etc.) pode deixar o conteúdo só como HTML/RTF, sem texto
 * puro. O clipboard.readText() do Electron voltava vazio e o botão
 * Colar dizia "não contém um link válido" mesmo com o link copiado.
 *
 * Aqui a leitura tenta, nesta ordem: texto puro → hrefs/texto do HTML
 * → links/texto do RTF, com retry curto (a área de transferência do
 * Windows às vezes está momentaneamente travada pelo app que copiou —
 * renderização atrasada). Funções puras + leitor injetável: testável
 * sem Electron. */

function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => {
      const n = parseInt(h, 16);
      return Number.isSafeInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .replace(/&#(\d+);/g, (_, d) => {
      const n = Number(d);
      return Number.isSafeInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

/**
 * Texto aproveitável de um fragmento HTML da área de transferência.
 * Se houver âncoras, os hrefs são o que importa (link copiado como
 * HTML costuma vir como <a href="...">título</a>); senão, o texto
 * visível sem tags.
 */
function extractTextFromHtml(html) {
  const s = String(html || '');
  if (!s.trim()) return '';
  const hrefs = [];
  const re = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let m;
  while ((m = re.exec(s)) !== null) {
    const href = decodeEntities(m[1] || m[2] || m[3] || '').trim();
    if (/^https?:\/\//i.test(href) && !hrefs.includes(href)) hrefs.push(href);
  }
  if (hrefs.length) return hrefs.join('\n');
  const text = s
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(text).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

/**
 * Texto aproveitável de RTF: URLs dos campos HYPERLINK primeiro;
 * senão o texto sem palavras de controle.
 */
function extractTextFromRtf(rtf) {
  const s = String(rtf || '');
  if (!s.trim()) return '';
  const urls = [];
  const re = /HYPERLINK\s+"([^"]+)"/gi;
  let m;
  while ((m = re.exec(s)) !== null) {
    const url = m[1].trim();
    if (/^https?:\/\//i.test(url) && !urls.includes(url)) urls.push(url);
  }
  if (urls.length) return urls.join('\n');
  const text = s
    .replace(/\{\\\*[^}]*\}/g, ' ') // destinos ignoráveis (fonttbl etc.)
    .replace(/\\'([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\par[d]?\b/g, '\n')
    .replace(/\\tab\b/g, ' ')
    .replace(/\\[a-zA-Z]+-?\d* ?/g, '')
    .replace(/[{}]/g, '');
  return text.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Lê a área de transferência tentando todos os formatos.
 * `clip` é o clipboard do Electron (ou mock com a mesma cara):
 * readText/readHTML/readRTF/availableFormats, todos opcionais.
 * Retorna { text, source: 'text'|'html'|'rtf'|'', formats: string[] }.
 * Nunca lança: formato que quebra é ignorado e o próximo é tentado.
 */
async function readClipboardMultiFormat(clip, opts) {
  const attempts = Math.max(1, Math.min(5, (opts && opts.attempts) || 3));
  const delayMs = Math.max(0, Math.min(500, (opts && opts.delayMs != null) ? opts.delayMs : 60));
  const sleep = (opts && opts.sleep) || defaultSleep;
  let formats = [];
  try {
    if (clip && typeof clip.availableFormats === 'function') {
      const f = clip.availableFormats();
      if (Array.isArray(f)) formats = f.filter((x) => typeof x === 'string').slice(0, 32);
    }
  } catch { /* diagnóstico é opcional */ }

  const tryRead = (fn) => {
    try {
      const v = typeof fn === 'function' ? fn.call(clip) : '';
      return typeof v === 'string' ? v : '';
    } catch { return ''; }
  };

  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0 && delayMs > 0) await sleep(delayMs);
    const text = tryRead(clip && clip.readText);
    if (text.trim()) return { text, source: 'text', formats };
    const fromHtml = extractTextFromHtml(tryRead(clip && clip.readHTML));
    if (fromHtml) return { text: fromHtml, source: 'html', formats };
    const fromRtf = extractTextFromRtf(tryRead(clip && clip.readRTF));
    if (fromRtf) return { text: fromRtf, source: 'rtf', formats };
  }
  return { text: '', source: '', formats };
}

module.exports = { extractTextFromHtml, extractTextFromRtf, readClipboardMultiFormat, decodeEntities };
