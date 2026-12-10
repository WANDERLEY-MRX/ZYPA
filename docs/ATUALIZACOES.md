# Atualizações do ZYPA

## Como funciona

1. O app instalado lê `zypa.updateUrl` do `package.json` (embutido no asar).
2. Busca o manifesto em `releases/latest/download/versao.json`.
3. Valida o formato, o host, o SHA-256 e a **assinatura Ed25519**.
4. Se a versão for maior que a instalada, mostra o aviso.
5. Ao baixar, confere novamente o SHA-256 e o tamanho antes de abrir o instalador.

Sem assinatura válida, a atualização é recusada. Não existe "modo permissivo".

## Chaves

- A chave **pública** fica em `lib/update-pubkey.js` e é embutida no app.
- A chave **privada** fica fora do repositório, em `~/.zypa/update-signing-key.pem`.
- No GitHub Actions, a chave privada vai no secret `ZYPA_UPDATE_PRIVATE_KEY`.

Gerar um par novo (só faça isso antes do primeiro release ou numa rotação
planejada, pois todos os apps antigos passariam a recusar atualizações):

```powershell
node scripts/generate-update-key.js
```

O script grava a chave privada em `~/.zypa/update-signing-key.pem` e atualiza
`lib/update-pubkey.js`. Depois, copie o conteúdo do `.pem` para o secret
`ZYPA_UPDATE_PRIVATE_KEY` no GitHub (Settings → Secrets and variables → Actions).

> Nunca comite a chave privada. `.gitignore` bloqueia `*.pem`, mas confira antes
> de cada push.

## Assinar um release

```powershell
npm run build
npm run make:manifest -- --notes "O que mudou nesta versão"
npm run sign:update
npm run verify
```

Isso gera `update/versao.json` e uma cópia em `dist/versao.json`.

O manifesto tem este formato:

```json
{
  "version": "1.5.0",
  "notes": "Correções e melhorias",
  "url": "https://github.com/WANDERLEY-MRX/ZYPA/releases/download/v1.5.0/ZYPA-Setup-1.5.0.exe",
  "sha256": "…64 caracteres hex…",
  "size": 123456789,
  "signature": "…base64…"
}
```

A assinatura cobre o JSON canônico de todos os campos, exceto `signature`.

## Publicar

1. Rode `npm version patch` (ou `minor`/`major`) e envie a tag:
   `git push --follow-tags`.
2. O workflow `.github/workflows/release.yml` roda em tags `v*`.
3. Ele testa, baixa os binários fixados, gera o build, assina o manifesto,
   verifica o pacote e publica no GitHub Releases:
   - `ZYPA-Setup-<versão>.exe`
   - `ZYPA-Portable-<versão>.exe`
   - `versao.json`
   - `checksums.txt`
4. Confira em **Releases** se `versao.json` está anexado com esse nome exato.
   O endereço `releases/latest/download/versao.json` depende disso.

## Rotação de chave

1. Gere um par novo com `--force` **em uma máquina segura**.
2. Publique uma versão do app que já contenha a nova chave pública.
3. Só depois troque o secret do CI e assine os releases seguintes com a nova chave.
4. Guarde a chave antiga até que todos os usuários tenham atualizado.

Se a chave privada vazar, o atacante consegue assinar um manifesto aceito pelos
apps que confiam naquela chave pública. Trate como credencial crítica.
