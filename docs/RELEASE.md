# Release do ZYPA

## Pré-requisitos

- Windows 10/11 x64.
- Node.js 24+ e npm 11+.
- Repositório público `WANDERLEY-MRX/ZYPA`.
- Secret `ZYPA_UPDATE_PRIVATE_KEY` no GitHub (conteúdo do PEM Ed25519).
- Chave privada local em `~/.zypa/update-signing-key.pem` (para builds locais).

## Build local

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
| `versao.json` | manifesto assinado do release |
| `checksums.txt` | SHA-256 dos artefatos |

## Publicação automática

O workflow `.github/workflows/release.yml` dispara em tags `v*`:

```powershell
npm version patch
git push --follow-tags
```

Ele executa:

1. checkout + Node 24;
2. `npm ci`;
3. `npm test`;
4. `npm run build` (o `prebuild` baixa os binários fixados);
5. `make:manifest` + `sign:update` com o secret;
6. `npm run verify`;
7. upload dos quatro arquivos no GitHub Release.

## Conferência pós-publicação

1. Abra `https://github.com/WANDERLEY-MRX/ZYPA/releases/latest`.
2. Confirme que `versao.json` está nos assets.
3. Baixe `versao.json` e confira a assinatura:

```powershell
node -e "const m=require('./versao.json'); const {verifyManifestSignature}=require('./lib/version'); const {publicKey}=require('./lib/update-pubkey'); console.log(verifyManifestSignature(m, publicKey))"
```

4. Instale o Setup em uma máquina limpa (ou VM) e faça um download de teste.
5. Confira `dist/checksums.txt` contra os arquivos publicados.

## Checklist

- [ ] `package.json` com a versão nova.
- [ ] `lib/update-pubkey.js` é a chave pública correta.
- [ ] Secret do GitHub atualizado.
- [ ] Tag `v<versão>` criada.
- [ ] Workflow verde.
- [ ] `versao.json` publicado.
- [ ] Instalador testado numa máquina limpa.
- [ ] SmartScreen explicado na página de release.
