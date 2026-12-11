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

> Nunca comite a chave privada. `.gitignore` bloqueia `*.pem`, `*.key`,
> backups (`*.pem.bak-*`) e padrões de chave de assinatura, mas confira
> antes de cada push.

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
  "expiresAt": "2027-12-10T00:00:00.000Z",
  "portable": { "url": "…/ZYPA-Portable-1.5.0.exe", "sha256": "…", "size": 123456789 },
  "signature": "…base64…"
}
```

A assinatura cobre o JSON canônico de todos os campos, exceto `signature`.

## Publicar (automático — o caminho normal)

**Alterou o repo → o app se atualiza.** Não precisa criar tag na mão:

1. Você faz push na `main` tocando código do app (`main.js`, `preload.js`,
   `lib/`, `src/`, `assets/`, `package.json`, `scripts/`).
2. O CI roda os testes. Se algum falhar, **nada é publicado**.
3. Passando, o CI gera o instalador e o portátil, assina o manifesto
   `versao.json` com o secret `ZYPA_UPDATE_PRIVATE_KEY` e publica uma
   release nova no GitHub.
4. A versão é automática e nunca colide: se você subiu a versão no
   `package.json` (ex.: 1.5.0 → 1.6.0), vale a sua; senão, é a maior
   release existente + 1 no patch (1.6.0 → 1.6.1 → 1.6.2…). Nenhum commit
   de "bump" é criado, então não há loop.
5. O app instalado verifica ao abrir (checagem silenciosa, ~8 s depois) e
   também no botão de verificar atualização. Achando versão maior, ele
   avisa; ao aceitar, baixa o instalador, confere assinatura + SHA-256,
   abre o instalador e fecha. **A instalação em si ainda pede seu clique**
   no instalador (não é atualização silenciosa em segundo plano) e o
   SmartScreen pode aparecer, porque ainda não há certificado Authenticode.

Push só de documentação/CI **não** gera release. Para subir código sem
gerar release, inclua `[skip release]` na mensagem do commit.

Segurança do pipeline: testes e build rodam com permissão só de leitura e
sem o secret; só o job final (assinar + publicar) tem escrita e acesso à
chave. Todas as actions são fixadas por SHA completo.

## Publicar (manual, por tag — continua funcionando)

1. Rode `npm version minor` (ou `patch`/`major`) e envie a tag:
   `git push --follow-tags`.
2. O mesmo workflow roda, conferindo que a tag bate com o `package.json`
   **e que o commit da tag é ancestral da main** (tag fora da main não
   publica nem executa código com o secret; o job de assinatura usa os
   scripts da main), e publica os quatro arquivos na release.

Arquivos de cada release:

- `ZYPA-Setup-<versão>.exe` (instalador)
- `ZYPA-Portable-<versão>.exe` (portátil)
- `versao.json` (manifesto assinado — o endereço
  `releases/latest/download/versao.json` depende desse nome exato)
- `checksums.txt` (SHA-256 dos arquivos)

O manifesto traz validade assinada (`expiresAt`, 365 dias — o assinador
recusa gerar manifesto sem validade ou acima do teto de 400 dias) e o hash
do portátil; o app recusa manifesto vencido, de outro repositório ou com
versão menor que a maior já vista. Se passar um ano sem release nova, o
manifesto da última release vence e o canal para de oferecer atualização:
publique uma release (nem que seja só para renovar o manifesto) antes
disso.

## Rotação de chave

1. Gere um par novo com `--force` **em uma máquina segura**.
2. Publique uma versão do app que já contenha a nova chave pública.
3. Só depois troque o secret do CI e assine os releases seguintes com a nova chave.
4. Guarde a chave antiga até que todos os usuários tenham atualizado.

Se a chave privada vazar, o atacante consegue assinar um manifesto aceito pelos
apps que confiam naquela chave pública. Trate como credencial crítica.
