# Release do ZYPA

## O caminho normal: automático por push na main

**Alterou código do app na `main` → release nova publicada, e o app
detecta na verificação de atualização.** Não precisa criar tag na mão.

Dispara quando o push toca: `main.js`, `preload.js`, `lib/**`, `src/**`,
`assets/**`, `package.json`, `package-lock.json` ou `scripts/**`.
Push só de docs/CI (`.github/**`, `*.md`, `docs/**`) **não** gera release —
inclusive merge de Dependabot que só sobe versão de action. Merge de
Dependabot npm (muda `package.json`/lockfile) **gera** release de propósito:
muda o binário embarcado. Para subir código sem gerar release, inclua
`[skip release]` na mensagem do commit.

Versão automática (`scripts/next-version.js`, aplicada só no runner, sem
commit de bump e sem loop):

- `package.json` acima da maior tag → vale o `package.json`
  (bump manual minor/major);
- senão → maior tag + patch (1.6.1 → 1.6.2 → …);
- tag com major muito acima do `package.json` é ignorada
  (anti-envenenamento de numeração).

## Pipeline (`.github/workflows/release.yml`)

Três jobs, permissões mínimas, actions pinadas por SHA completo:

1. **test** (leitura): checkout completo; se for tag, confere que o commit
   da tag é **ancestral da main** (tag fora da main não publica);
   `npm ci`, `npm test`, `npm audit --omit=dev --audit-level=high`.
2. **build** (leitura, sem secret): decide a versão, aplica no runner,
   `npm run build` (o `prebuild` baixa yt-dlp/ffmpeg pinados por SHA-256,
   inclusive hash de cada exe), `npm run verify` (manifesto ainda não
   existe aqui) e guarda Setup + Portable como artefato.
3. **publish** (único com `contents: write` e com o secret
   `ZYPA_UPDATE_PRIVATE_KEY`): faz checkout **da main** — os scripts que
   assinam são os da main confiável, nunca os da ref que disparou —,
   baixa os instaladores do build, gera e assina o manifesto
   (`make:manifest` + `sign:update`), confere a assinatura contra a chave
   pública embutida, gera `checksums.txt` e publica a release
   `v<versão>` com os quatro arquivos.

O CI comum (`.github/workflows/ci.yml`, push/PR na main) roda testes +
`npm audit --omit=dev` bloqueante; o audit completo (devDependencies de
build, que não embarcam) roda como aviso, sem travar o CI.

## Tag manual (continua funcionando)

```powershell
npm version minor   # ou patch/major
git push --follow-tags
```

A tag precisa bater com o `package.json` **e** apontar para commit
ancestral da main; senão o workflow recusa antes de qualquer assinatura.

## Pré-requisitos

- Secret `ZYPA_UPDATE_PRIVATE_KEY` no GitHub (conteúdo do PEM Ed25519).
- Chave pública correspondente em `lib/update-pubkey.js`.
- Para build local: Windows 10/11 x64, Node.js 24+, npm 11+ e a chave
  privada em `~/.zypa/update-signing-key.pem`.

## Build local (sem publicar)

```powershell
npm ci
npm test
npm run build
npm run make:manifest -- --notes "Resumo da versão"
npm run sign:update
npm run verify
```

Artefatos em `dist/`:

| Arquivo | Uso |
| --- | --- |
| `ZYPA-Setup-<versão>.exe` | instalador NSIS por usuário |
| `ZYPA-Portable-<versão>.exe` | executável portátil |
| `versao.json` | manifesto assinado (validade de 365 dias) |
| `checksums.txt` | SHA-256 dos artefatos |

## Conferência pós-publicação

1. Abra https://github.com/WANDERLEY-MRX/ZYPA/releases/latest e confirme os
   quatro arquivos.
2. Baixe `versao.json` e confira a assinatura:

```powershell
node -e "const m=require('./versao.json'); const {verifyManifestSignature}=require('./lib/version'); const {publicKey}=require('./lib/update-pubkey'); console.log(verifyManifestSignature(m, publicKey))"
```

3. Confira `checksums.txt` contra os arquivos publicados.
4. Instale o Setup em máquina limpa (ou VM) e faça um download de teste.
5. Na primeira release depois de mexer no workflow, acompanhe o job
   **publish** até o fim: é ele que exercita assinatura e publicação.

## Checklist

- [ ] Workflow verde (test → build → publish).
- [ ] `versao.json` publicado e assinatura conferindo.
- [ ] Instalador testado numa máquina limpa.
- [ ] SmartScreen explicado na página de release (sem Authenticode).
