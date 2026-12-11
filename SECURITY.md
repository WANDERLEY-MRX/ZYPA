# Segurança — como reportar uma vulnerabilidade

O ZYPA é um app local para Windows, sem servidor, conta ou telemetria.
Mesmo assim, falhas no app, no canal de atualização ou no pipeline de
release importam — e relato responsável é bem-vindo.

## Como reportar

1. **Preferido:** reporte privado pelo GitHub, em
   **Security → Report a vulnerability** neste repositório
   (https://github.com/WANDERLEY-MRX/ZYPA/security/advisories/new),
   se a opção estiver disponível.
2. Se não estiver, abra uma issue **sem detalhes exploráveis** (sem passo a
   passo de exploração, sem payload) pedindo um canal privado, e aguarde o
   contato do mantenedor antes de publicar qualquer detalhe.

Inclua, pelo canal privado: versão do ZYPA, versão do Windows, o que
acontece, impacto que você enxerga e, se tiver, um passo a passo mínimo
para reproduzir em ambiente seu.

## O que esperar

- O mantenedor lê e responde quando conseguir — **não há SLA prometido**
  (é um projeto pessoal, sem equipe de plantão).
- Correção sai pelo canal normal de release automática; o manifesto de
  atualização é assinado, então só release oficial chega aos usuários.
- Crédito ao relator na release/notas, se você quiser.

## Fora de escopo

- SmartScreen/antivírus por ausência de certificado Authenticode
  (conhecido e documentado em `docs/SEGURANCA.md`).
- Conteúdo baixado pelo usuário e termos do YouTube.
- Ataques que exigem controle prévio da máquina/sessão do usuário
  (quem já executa código como o usuário não ganha nada pelo ZYPA).
- Engenharia social e sites falsos fora do repositório oficial: baixe só de
  https://github.com/WANDERLEY-MRX/ZYPA/releases e confira o SHA-256.

Modelo de segurança e riscos residuais: [docs/SEGURANCA.md](docs/SEGURANCA.md).
