# Assinatura de código (SignPath) — estado e passo a passo

## Estado atual: NÃO assinado

Hoje o ZYPA **não tem assinatura de código (Authenticode)**. É por isso que o
Windows mostra o aviso do SmartScreen ("O Windows protegeu o seu PC") na
primeira execução. O que já existe é outra coisa: o manifesto de atualização
(`versao.json`) é assinado com Ed25519 e os instaladores são conferidos por
SHA-256 — isso protege a atualização, mas não tira o aviso do Windows.

A aplicação ao programa gratuito da **SignPath Foundation** foi
**negada em 11 de dezembro de 2026**, por falta de sinais externos de
confiança do projeto. Não há aplicação em andamento, não há certificado
e **nenhuma release é assinada**. O passo de assinatura **não** está no
workflow de release — ele só entra se um dia houver conta aprovada.
Reaplicar só faz sentido com mais reconhecimento/uso público do projeto
(ou com certificado pago, decisão do dono). Nada neste documento deve
ser lido como "já é assinado" — e o README só pode afirmar assinatura
depois da primeira release de fato assinada e conferida.

## O que existe no repositório (preparação, não assinatura)

- Modelo da Artifact Configuration em
  `docs/signpath-artifact-configuration.xml` (assinaria
  `ZYPA-Setup-*.exe` e `ZYPA-Portable-*.exe` dentro do ZIP que o GitHub
  Actions envia), pronto para colar no painel se um dia houver conta.
- O desenho do passo futuro no workflow: submeter a solicitação no job
  `publish`, **antes** de gerar o manifesto e os checksums (o SHA-256
  publicado precisa ser o do arquivo já assinado), com revisão manual do
  dono e falha fechada se algum `.exe` não voltar assinado. Esse passo
  **não** está no `release.yml` hoje.

Limite conhecido: isso assina o instalador e o Portable **por fora**. O
`ZYPA.exe` instalado na pasta do usuário continua sem assinatura própria —
para o SmartScreen do download, o que conta é o arquivo baixado (Setup/
Portable). Assinar também o executável interno exige um passo extra no
build (assinar o `win-unpacked` antes de empacotar o NSIS) e fica como
melhoria futura, se um dia fizer falta.

## Pendências do dono (nesta ordem)

### 1. Licença open source aprovada pela OSI no repositório

A SignPath Foundation só assina projeto com licença aprovada pela OSI
publicada no repositório. **Cumprido em 2026-12-10:** o dono escolheu
Apache-2.0; `LICENSE`, `NOTICE` e o campo `license` do `package.json`
estão aplicados. Restam MFA, política pública e a aplicação (itens 2–4).

### 2. MFA na conta do GitHub

**Cumprido:** 2FA ativo na conta dona do repositório (por SMS, por
decisão do dono). É requisito do SignPath para quem pode
submeter/aprovar assinaturas — e protege a conta que publica as
releases.

### 3. Política de assinatura de código (code signing policy) pública

O SignPath pede uma página pública no repositório (ex.: seção no README ou
`docs/CODE-SIGNING-POLICY.md`) declarando, no mínimo:

- quem são os mantenedores/revisores e quem pode aprovar uma assinatura;
- que toda release assinada é construída pelo GitHub Actions a partir do
  código público deste repositório (build confiável, sem binário manual);
- compromisso de privacidade: o que o app coleta (hoje: nada sai da
  máquina além do download pedido pelo usuário);
- canal de contato para relatar abuso/malware.

A seção "Code signing policy" do README declara o estado real (sem
assinatura, aplicação negada). Só afirmar assinatura quando ela existir
de fato.

### 4. Aplicação na SignPath Foundation — NEGADA em 2026-12-11

A aplicação foi enviada e **negada em 11 de dezembro de 2026** por falta
de sinais externos de confiança. Reaplicar só com mais
reconhecimento/uso público (estrelas, downloads, menções) ou trocar de
rota (certificado pago). Enquanto isso, nada muda: releases sem
assinatura e README sem atribuição de assinatura.

### 5. Configurar o projeto no SignPath

Com a conta aprovada, no painel do SignPath:

1. Criar o **Project** (slug, ex.: `zypa`) ligado ao repositório GitHub e
   habilitar o **GitHub Actions Trusted Build System** para o workflow
   `release.yml`.
2. Criar a **Artifact Configuration** colando o conteúdo de
   `docs/signpath-artifact-configuration.xml` e anotar o slug dela.
3. Conferir as **Signing Policies**: `test-signing` (certificado de teste,
   para validar o encanamento) e `release-signing` (certificado real).
4. Definir papéis: quem submete (o token do CI) e quem **aprova**
   manualmente cada assinatura (o dono). A revisão manual é o coração do
   modelo: nenhuma release é assinada sem um humano olhar.

### 6. Secrets e variáveis no GitHub

Em Settings → Secrets and variables → Actions do repositório:

| Nome | Tipo | Valor |
| --- | --- | --- |
| `SIGNPATH_API_TOKEN` | secret | Token de API do usuário submitter do SignPath. Nunca vai para o código. |
| `SIGNPATH_ORGANIZATION_ID` | variable | ID da organização no SignPath. |
| `SIGNPATH_PROJECT_SLUG` | variable | Slug do projeto (passo 5.1). |
| `SIGNPATH_SIGNING_POLICY_SLUG` | variable | `test-signing` primeiro; `release-signing` depois. |
| `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG` | variable | Slug da configuração (passo 5.2). |
| `SIGNPATH_ENABLED` | variable | `true` — **por último**, só com tudo acima pronto. |

### 7. Primeiro teste com `test-signing`

Com `SIGNPATH_SIGNING_POLICY_SLUG=test-signing` e `SIGNPATH_ENABLED=true`,
disparar uma release e aprovar a solicitação no painel do SignPath dentro
da janela de 1 hora do workflow. O certificado de teste é autoassinado (o
Windows continua avisando — é só para provar o encanamento). Conferir:

- o workflow espera a aprovação e só então gera manifesto/checksums;
- os hashes do `checksums.txt` conferem com os `.exe` publicados;
- recusar uma solicitação de teste faz a release falhar sem publicar.

### 8. Virar para `release-signing` e só então anunciar

Trocar a variável para `release-signing`, lançar uma release, aprovar, e
conferir no Windows (PowerShell):

```powershell
Get-AuthenticodeSignature .\ZYPA-Setup-<versão>.exe | Format-List Status, SignerCertificate
```

`Status` precisa ser `Valid`. Só depois disso:

- atualizar o README removendo o aviso de "não tem certificado" e
  incluindo a atribuição exigida pela SignPath Foundation, **exatamente**
  assim, sem traduzir nem resumir:

  > Free code signing provided by SignPath.io, certificate by SignPath Foundation

- A atribuição **não** pode entrar antes da aprovação e da primeira
  assinatura real — afirmar antes seria falso.

Expectativa honesta: certificado OV (o da Foundation) não apaga o
SmartScreen no primeiro dia. O aviso some conforme o arquivo acumula
reputação (downloads sem reclamação). Assinatura é o pré-requisito para a
reputação existir e para o Windows mostrar o publicador verificado em vez
de "editor desconhecido" — não é um interruptor instantâneo.

## Desligar / voltar atrás

Hoje não há o que desligar: nenhum passo de assinatura roda no
workflow. Se um dia ele entrar (gated por variável, como desenhado
acima), apagar a variável volta ao comportamento atual: release sem
assinatura, manifesto e checksums como sempre.
