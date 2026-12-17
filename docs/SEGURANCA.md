# Segurança do ZYPA

Este documento descreve o modelo de segurança do app e o que **não** está coberto.
O ZYPA é um app local sem telemetria. Desde a 1.8.0 ele ativa com chave
de licença: o único backend é o painel de licenças (ativar/validar), que
recebe a chave, um código embaralhado do PC e o rótulo do aparelho — nunca
links, fila ou arquivos. A trava de licença é defendida no servidor
(token Ed25519, 1 PC + 1 celular por chave, bloqueio online); o app local não guarda
a chave, só a sessão assinada e criptografada pelo Windows.

## Limites de confiança

- O renderer é tratado como não confiável.
- O processo principal valida **toda** entrada vinda do renderer.
- O yt-dlp/ffmpeg são componentes locais, baixados de fontes fixadas e conferidos
  por SHA-256 antes de executar.
- O GitHub Releases é a única origem de atualização; o manifesto é assinado.

## Controles implementados

### Janela e renderer

- `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`.
- `webSecurity: true`, sem `allowRunningInsecureContent`.
- `devTools` desligado quando empacotado; F12/Ctrl+Shift+I bloqueados.
- Navegação, redirects, `window.open`, webviews e permissões negados.
- A interface é servida por um protocolo próprio `zypa://app/...`, não por
  `file://`. O handler só entrega arquivos dentro de `src/`, com MIME types
  explícitos e bloqueio de path traversal.
- CSP estrita (meta + header): `default-src 'self'`, `script-src 'self'`,
  `style-src 'self'`, `font-src 'self'`, `connect-src 'none'`.
- Fontes e estilos locais; nenhuma requisição ao Google Fonts em runtime.
- Conteúdo dinâmico sempre via `textContent`/`createElement`, nunca `innerHTML`.

### IPC

- Canais explícitos, sem canal genérico.
- `assertSender` confere se a chamada veio da janela principal e do frame principal.
- Erros são convertidos em `{ ok:false, code, message }`; stack e caminhos internos
  não vão para o renderer.
- Clipboard usa a API do Electron (não `navigator.clipboard`).

### URLs e arquivos

- Somente `https://` e hosts do YouTube (`youtube.com`, `youtu.be`,
  `music.youtube.com`, `m.youtube.com`, `youtube-nocookie.com`).
- Bloqueia credenciais na URL, portas não padrão e hosts parecidos
  (`youtube.com.evil.com`).
- Nome de arquivo: remove `%`, `<>:"/\|?*`, controles e caracteres de direção
  Unicode; neutraliza `CON`, `NUL`, `COM1`…; limita a 120 caracteres.
- Pasta de destino: caminho absoluto, existente, diretório e gravável.
- Arquivo final e "mostrar na pasta" são conferidos contra a pasta escolhida
  (path traversal).
- Clipboard limitado a 1 MB na escrita.

### Processos

- `spawn` com `shell: false` e argumentos em array (sem injeção de shell).
- `--` antes da URL no yt-dlp.
- Timeout de análise (90 s) e de download (2 h).
- Cancelar e fechar o app matam a árvore de processos (`taskkill /T /F`).
- stdout/stderr com limite de memória.

### Rede

- Downloads via `net.request` do Electron, com timeout, limite de redirects e
  allowlist de hosts (`github.com`, `objects.githubusercontent.com`,
  `release-assets.githubusercontent.com`, `github-releases.githubusercontent.com`).
- Limite de tamanho por tipo de download.
- Redirecionamento para host fora da allowlist é abortado.

### Binários

- Versões e SHA-256 fixados em `scripts/binaries.json` — do zip do ffmpeg
  **e de cada exe** (`ffmpeg.exe`/`ffprobe.exe`).
- `scripts/fetch-binaries.js` baixa somente HTTPS, confere o hash dos exes
  existentes antes de reaproveitar (nenhum marcador em disco dispensa a
  verificação), valida a listagem do zip contra path traversal antes de
  extrair e confere o hash dos exes depois de extrair.
- Fontes locais com SHA-256 pinado em `scripts/fetch-fonts.js`.
- No runtime, o yt-dlp é validado por hash e por execução (`--version`) antes de
  substituir o binário embutido.
- FFmpeg é build LGPL do projeto FFmpeg-Builds (`FFmpeg-Builds/FFmpeg-Builds`, a URL pinada em `scripts/binaries.json`), com a licença incluída no instalador.

### Atualizações

- Manifesto Ed25519; a chave pública está embutida no app.
- Manifesto sempre traz `expiresAt` assinado (300 dias); o assinador
  recusa assinar sem validade, vencido ou acima do teto, e o app recusa
  manifesto sem validade — não há caminho legado sem `expiresAt`.
- Release: tag só publica se o commit for ancestral da main; o job que
  assina executa scripts da main, com o secret só nele; actions pinadas
  por SHA; `npm audit --omit=dev` e `npm audit --audit-level=high`
  bloqueantes no CI e no job de testes do release.
- SHA-256 e tamanho do instalador conferidos após o download.
- Versão, URL, hash, assinatura e tamanho validados antes de qualquer download.
- `releases/latest/download/versao.json` é o único endereço consultado.

### Empacotamento

- asar obrigatório; `OnlyLoadAppFromAsar` e `EnableEmbeddedAsarIntegrityValidation`.
- `RunAsNode`, `NODE_OPTIONS`, `--inspect` e privilégios extras de `file://`
  desligados via fuses (`GrantFileProtocolExtraPrivileges: false`). Como a UI usa
  `zypa://`, o app não depende de `file://` para funcionar.
- `node_modules` não entra no asar; `scripts/`, `test/` e mapas também não.
- O código distribuído vai minificado (terser via `scripts/prepare-pack.js`,
  staging `.pack/`): sem comentários, sem source map, `package.json` enxuto.
  Isso dificulta a leitura casual do asar, não impede inspeção de quem tem o
  PC — app local sempre pode ser aberto. A defesa real da licença é o
  servidor (token assinado, 1 PC + 1 celular por chave, bloqueio online); nenhum segredo
  mora no app, só chaves públicas.
- Instalador por usuário (`perMachine: false`, `allowElevation: false`).

## Riscos residuais e o que falta

1. **Sem assinatura Authenticode.** O Windows vai mostrar SmartScreen/UAC de
   "editor desconhecido". Isso não é uma falha do app; é ausência de certificado.
   Compre um certificado EV/OV e configure `CSC_LINK`/`CSC_KEY_PASSWORD`.
2. **Sem DRM/ativação.** Qualquer pessoa com o instalador pode usar o app. Se
   houver cobrança, implemente licenciamento no **servidor** (licença assinada,
   validação online/offline com chave pública), nunca uma senha fixa no cliente.
3. **yt-dlp muda com frequência.** O botão "Atualizar yt-dlp" baixa a versão
   mais recente e confere o SHA-256 oficial; ainda assim, mudanças do YouTube
   podem quebrar downloads até a próxima atualização.
4. **Antivírus.** Executáveis Electron não assinados e binários grandes podem
   gerar falso positivo. Assinatura de código reduz muito esse risco.
5. **O usuário controla a máquina.** Um usuário local com acesso ao `userData`
   pode substituir binários; o app confere hash do yt-dlp embutido, mas um
   atacante com esse nível de acesso já controla a sessão do usuário.
6. **Conteúdo baixado.** O ZYPA não burla DRM, login, idade ou bloqueio regional.
   O uso deve respeitar direitos autorais e os Termos do YouTube.
7. **Chave única de update, sem revogação/dual-key.** Se a chave privada
   vazar ou for perdida, apps instalados só aceitam manifesto assinado por
   ela: rotação exige publicar versão com a nova chave pública antes de
   trocar o secret (ver `docs/ATUALIZACOES.md`), e quem nunca atualizar fica
   no canal antigo. Dual-key com overlap é trabalho futuro, não feito.
8. **Sem proveniência de build assinada.** `checksums.txt` vem da mesma
   release que os instaladores; ele prova integridade contra corrupção/
   troca parcial, não contra comprometimento da conta/release. Attestation
   de proveniência e Authenticode seguem pendentes de decisão/custo.
9. **E-mail pessoal do mantenedor no histórico público.** Todos os commits
   humanos até aqui expõem o endereço como autor. Não é segredo nem chave,
   mas é exposição permanente; histórico não será reescrito (quebraria
   tags/releases e não desfaz coleta). Commits futuros: e-mail `noreply`
   do GitHub (ver `CONTRIBUTING.md`).

## Duplicações conhecidas (mantidas de propósito)

- **Ícones (~364 KB cada):** `build/icon.ico` é idêntico a
  `assets/icon-dark.ico`, mas os dois são referenciados: o primeiro pelo
  electron-builder (instalador/janela do executável, `package.json`) e o
  segundo pelo app em runtime (ícone da janela por tema, `main.js`, dentro
  do asar via `assets/**`). Remover qualquer um quebra build ou runtime;
  deduplicar exige mudar `package.json`/`main.js` juntos.
- **Fontes (~710 KB repetidos):** os pesos da mesma família/subset são o
  mesmo arquivo de fonte variável gravado uma vez por peso, e
  `src/fonts/fonts.css` referencia cada arquivo. Deduplicar exige reescrever
  o CSS para um `@font-face` variável por família/subset e revalidar a
  interface; não foi feito nesta frente.

## Checklist antes de cada release

- [ ] `npm test` passou.
- [ ] `npm run build` gerou NSIS + portátil.
- [ ] `npm run make:manifest` e `npm run sign:update` foram executados.
- [ ] `npm run verify` passou (asar, fuses, binários, hashes).
- [ ] `versao.json` está anexado ao release com o nome exato.
- [ ] O secret `ZYPA_UPDATE_PRIVATE_KEY` está configurado no GitHub.
- [ ] A chave privada não está no repositório nem no zip.
