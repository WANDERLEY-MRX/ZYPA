# ZYPA

Baixador de vídeos e MP3 do YouTube para Windows 10/11 (x64), feito em Electron.
O app **não tem servidor próprio, conta ou login**: o download acontece na sua
máquina, com `yt-dlp` e `ffmpeg` embutidos no instalador. Ele fala com o
YouTube/Google (capas, análise e download do vídeo) e com o GitHub
(atualizações do app e, se faltar um componente, reparo verificado por hash).
Nenhum dado seu vai para um servidor do ZYPA — porque ele não existe.

## O que ele faz

- Baixa vídeo em MP4 (Máxima, 1080p, 720p, 480p ou 360p).
- Extrai áudio em MP3 (64 a 320 kbps).
- Baixa vários vídeos de uma vez: cole vários links (um por linha, separados
  por vírgula ou colados direto no campo de link) e eles entram numa fila de
  até 1000 itens por vez, com capa, progresso por item e downloads em
  sequência; um link com erro não interrompe os demais.
- Mostra título, canal, duração, capa e tamanho estimado antes de baixar.
- Escolhe a pasta de destino, mostra progresso, velocidade e tempo restante.
- Cancela o download sem deixar processo pendurado.
- Atualiza o `yt-dlp` quando o YouTube muda alguma coisa.
- Verifica atualizações do próprio app por um manifesto assinado.

## Instalar

1. Baixe `ZYPA-Setup-<versão>.exe` **só** da página oficial de Releases:
   https://github.com/WANDERLEY-MRX/ZYPA/releases/latest
2. (Recomendado) Confira o SHA-256 antes de executar: baixe o `checksums.txt`
   da mesma release e rode no PowerShell
   `Get-FileHash .\ZYPA-Setup-<versão>.exe -Algorithm SHA256` — o resultado
   precisa ser igual ao do arquivo. Se não conferir, apague e baixe de novo.
3. Execute o instalador. Ele instala **somente para o seu usuário** (não pede admin).
4. Abra o ZYPA pelo atalho da área de trabalho ou do menu Iniciar.

Também existe a versão `ZYPA-Portable-<versão>.exe`, que não instala nada.
Na versão portátil, os dados ficam em `ZYPA-Dados` ao lado do executável quando a
pasta é gravável; caso contrário, em `%APPDATA%\ZYPA`.

### Aviso do Windows

O ZYPA ainda **não tem certificado de assinatura de código**. Por isso o Windows
pode mostrar "O Windows protegeu o seu PC" (SmartScreen) na primeira execução.
Se você baixou da página oficial e o SHA-256 conferiu, clique em
**Mais informações → Executar assim mesmo**. Se o antivírus reclamar, confira
o hash primeiro; conferindo, libere o arquivo na quarentena do antivírus.

## Enviar pelo WhatsApp

Os dois arquivos (instalador e portátil, ~210 MB cada) cabem no limite de
documento do WhatsApp (2 GB) e podem ser enviados como **Documento**
(clipe → Documento), sem compressão. Quem recebe: baixar o documento,
executar o arquivo e, se o Windows mostrar "O Windows protegeu o seu PC",
clicar em **Mais informações → Executar assim mesmo** (ainda não há
certificado de assinatura; confira o SHA-256 em `checksums.txt` da release
se quiser certeza da integridade). Se algum cliente do WhatsApp recusar
`.exe`, envie o `.zip` correspondente da mesma release e peça para extrair
antes de executar.

## Code signing policy

O ZYPA **não tem assinatura de código (Authenticode) hoje**: os
instaladores e o portátil publicados são **não assinados**, e é por isso
que o Windows mostra o aviso do SmartScreen descrito acima.

A aplicação ao programa gratuito da SignPath Foundation foi **negada em
11 de dezembro de 2026**, por falta de sinais externos de confiança do
projeto (reconhecimento/uso público ainda insuficientes). Uma nova
aplicação só faz sentido quando esses sinais existirem; até lá, nenhuma
release é assinada e nenhuma atribuição de assinatura se aplica.

Política para quando houver assinatura:

- **O que seria assinado:** apenas os artefatos de release (instalador e
  portátil para Windows) buildados automaticamente no GitHub Actions a
  partir deste repositório público. Nenhuma build local seria assinada.
- **Quem aprovaria:** o mantenedor do projeto (Wanderley Serafim)
  aprovaria cada assinatura antes da publicação.
- **Estado atual:** sem certificado e sem aplicação em andamento —
  confira sempre o SHA-256 em `checksums.txt` da release. Detalhes em
  [docs/SIGNING.md](docs/SIGNING.md).

## Desenvolver

Requisitos: Windows 10/11 x64, Node.js 24+ e npm 11+.

```powershell
npm ci
npm run fetch:bin    # baixa yt-dlp/ffmpeg com SHA-256 fixado
npm start
```

Para gerar o instalador:

```powershell
npm run build
npm run verify
```

Os artefatos saem em `dist/`:

- `ZYPA-Setup-<versão>.exe`
- `ZYPA-Portable-<versão>.exe`
- `win-unpacked/` (usado na verificação)

## Estrutura

```
main.js              processo principal (janela, IPC, downloads, updates)
preload.js           ponte segura entre main e renderer
lib/                 lógica testável (segurança, versão, rede, yt-dlp...)
src/                 interface (HTML/CSS/JS) e fontes locais
scripts/             build, download de binários, assinatura, verificação
test/                testes com node:test
docs/                atualizações, segurança e release
bin/                 binários baixados (não vão para o Git)
```

## Segurança

- `contextIsolation`, `sandbox`, `nodeIntegration: false`.
- Fuses do Electron: sem `RunAsNode`, sem `NODE_OPTIONS`, sem inspect, asar obrigatório.
- CSP estrita, sem scripts/estilos inline e sem fontes remotas.
- Só links HTTPS do YouTube; somente hosts do GitHub para downloads.
- Nomes de arquivo e pastas validados contra path traversal.
- Manifesto de atualização assinado com Ed25519.
- Downloads de binários conferidos por SHA-256 antes de executar.

Detalhes em [docs/SEGURANCA.md](docs/SEGURANCA.md). Para reportar uma
vulnerabilidade, veja [SECURITY.md](SECURITY.md).

## Atualizações

O canal é o repositório público `WANDERLEY-MRX/ZYPA`, no GitHub Releases:

```
https://github.com/WANDERLEY-MRX/ZYPA/releases/latest/download/versao.json
```

O manifesto é assinado e o instalador é conferido por SHA-256. Veja
[docs/ATUALIZACOES.md](docs/ATUALIZACOES.md) e [docs/RELEASE.md](docs/RELEASE.md).

## Ativação por chave

O ZYPA é ativado com uma chave (`ZYPA-XXXXX-XXXXX-XXXXX-XXXXX`), recebida
na compra. **A mesma chave vale para 1 PC e 1 celular**: a primeira
ativação em cada um amarra a chave àquele aparelho, e um segundo PC ou
um segundo celular com a mesma chave é recusado pelo servidor de licenças. Planos: semana R$ 7,90, mês R$ 14,90, ano
R$ 24,90 e vitalício R$ 37,00 — compra pelo WhatsApp ou pela DM do
Instagram @wanderley.hq.

- Ativar precisa de internet uma vez. Depois, o app funciona offline por
  até 3 dias e renova a sessão sozinho quando há conexão; bloqueio ou
  vencimento pegam na hora com internet, e em no máximo 3 dias sem.
- A chave **não fica guardada** no PC: o app guarda só um token assinado,
  criptografado pelo Windows (DPAPI). Atrasar o relógio do PC não estende
  a sessão.
- Trocou de computador? Peça a liberação da chave para quem te vendeu.

## Privacidade (o que fica no seu PC)

- Sem conta e sem telemetria. O único servidor do ZYPA é o de licenças,
  e ele só recebe, na ativação/validação: a chave (na ativação), um
  **hash** de identificação do PC (nunca o identificador bruto nem dado
  pessoal) e um rótulo genérico do sistema (ex.: "Windows 10.0 · x64").
- O app guarda só no seu aparelho: configurações (`settings.json`), a
  ativação criptografada (`license.json`, sem a chave), logs locais com
  caminhos, chaves e tokens removidos, componentes atualizados e
  instaladores de atualização já baixados.
- Instalado: em `%APPDATA%\ZYPA`. Portátil: em `ZYPA-Dados` ao lado do
  executável (ou `%APPDATA%\ZYPA` se a pasta não for gravável).
- Desinstalar **não** apaga esses dados. Para apagar tudo, feche o app e
  exclua a pasta acima.
- Ao colar links, as capas vêm do Google (`i.ytimg.com`) e o download vem do
  YouTube — o Google vê seu IP e os vídeos pedidos, como em qualquer
  download. Parâmetros de rastreio do link (`si=`, `feature=` etc.) são
  removidos antes de qualquer pedido.
- O projeto Neon criado no início **não é usado** pelo app; está
  reservado/sem uso até decisão do mantenedor.

## Privacidade do mantenedor (histórico do repo)

Este repositório é público e o e-mail de autor dos commits humanos feitos
até aqui — **todos eles, incluindo o mais recente e a tag da primeira
release** — é o e-mail pessoal do mantenedor, visível para qualquer pessoa
e para coletores. Não é um vazamento de senha nem de chave, mas é exposição
real e permanente do endereço: apagar daqui não desfaz coletas já feitas, e
reescrever o histórico quebraria tags/releases publicadas. A decisão
registrada é não reescrever; commits futuros devem usar o e-mail `noreply`
do GitHub (passo a passo em [CONTRIBUTING.md](CONTRIBUTING.md)).

## Licença e créditos

Copyright 2026 Wanderley Serafim.

O código do ZYPA é licenciado sob a [Apache License 2.0](LICENSE). Os componentes
de terceiros embutidos mantêm suas próprias licenças (ver [NOTICE](NOTICE)):

- [yt-dlp](https://github.com/yt-dlp/yt-dlp) — Unlicense.
- [FFmpeg](https://github.com/FFmpeg-Builds/FFmpeg-Builds) — build LGPL pinado por SHA-256 (zip e cada exe) em `scripts/binaries.json`; licença em `bin/ffmpeg-LICENSE.txt`.
- [Inter](https://rsms.me/inter/) e [JetBrains Mono](https://www.jetbrains.com/lp/mono/) — SIL Open Font License.

Baixe apenas conteúdo que você tem direito de baixar. O ZYPA não contorna DRM,
login, idade ou bloqueio regional.
