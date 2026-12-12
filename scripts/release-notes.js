// Notas da release a partir do CHANGELOG.md (fonte única do "o que mudou").
// Uso: node scripts/release-notes.js [versão] [--short]
//   sem --short: seção inteira da versão (ou a mais recente) em markdown,
//                para o corpo da release no GitHub.
//   --short:     primeira linha útil da seção (resumo p/ manifesto/app).
'use strict';
const fs = require('fs');
const path = require('path');

/** Seções "## X.Y.Z — título" do CHANGELOG, na ordem do arquivo. */
function changelogSections(text) {
  const sections = [];
  const re = /^##\s+(\d+\.\d+\.\d+)\s*[—-]\s*(.+)$/gm;
  let m;
  const hits = [];
  while ((m = re.exec(String(text || ''))) !== null) {
    hits.push({ version: m[1], title: m[2].trim(), start: m.index, bodyStart: re.lastIndex });
  }
  for (let i = 0; i < hits.length; i++) {
    const end = i + 1 < hits.length ? hits[i + 1].start : String(text).length;
    sections.push({
      version: hits[i].version,
      title: hits[i].title,
      body: String(text).slice(hits[i].bodyStart, end).trim()
    });
  }
  return sections;
}

/**
 * Notas da versão pedida; se o CHANGELOG ainda não tem a seção dela
 * (versão automática do CI), usa a seção mais recente — nunca inventa
 * texto nem cai para mensagem de commit.
 */
function releaseNotes(text, version) {
  const sections = changelogSections(text);
  if (!sections.length) return { version: version || '', title: '', body: '', short: '' };
  const found = sections.find((s) => s.version === version) || sections[0];
  const firstBullet = found.body.split(/\r?\n/)
    .map((l) => l.replace(/^[-*]\s+/, '').replace(/\*\*/g, '').trim())
    .filter(Boolean)[0] || found.title;
  return {
    version: found.version,
    title: found.title,
    body: `## ${found.version} — ${found.title}\n\n${found.body}`,
    short: `${found.title} — ${firstBullet}`.slice(0, 300)
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const short = args.includes('--short');
  const version = args.find((a) => /^\d+\.\d+\.\d+$/.test(a)) || '';
  const changelog = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8');
  const notes = releaseNotes(changelog, version);
  process.stdout.write((short ? notes.short : notes.body) + '\n');
}

module.exports = { changelogSections, releaseNotes };
