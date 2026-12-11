# Contribuindo com o ZYPA

## E-mail nos commits (privacidade)

Este repositório é público: o e-mail de autor de cada commit fica visível
para qualquer pessoa (e para coletores de spam). Use o e-mail `noreply` do
GitHub nos commits futuros:

1. No GitHub: **Settings → Emails** → ative
   **"Keep my email addresses private"** e copie seu e-mail no formato
   `ID+usuario@users.noreply.github.com`.
2. No seu git local:

```powershell
git config user.name "Seu Nome"
git config user.email "ID+usuario@users.noreply.github.com"
```

Correção de uma versão anterior deste texto, que subestimava o problema:
o e-mail pessoal do mantenedor está exposto como autor em **todos os
commits humanos do histórico até aqui, incluindo o mais recente (HEAD) e
a tag da primeira release** — não só nos primeiros commits. Como o
repositório é público, qualquer pessoa (e coletores de spam) pode ler esse
endereço. Reescrever o histórico (force-push) quebraria tags e releases
publicadas e não desfaz coletas já feitas; a decisão registrada do
mantenedor é não reescrever. O que dá para fazer — e deve ser feito já —
é configurar o e-mail `noreply` acima **antes do próximo commit**, para a
exposição parar de crescer.

## Regras rápidas

- Nunca commite segredo: chave privada de atualização (`*.pem`, `*.key`,
  backups `*.pem.bak-*`, `*private-key*`, `*signing-key*`), `.env`, token.
  O `.gitignore` cobre esses padrões, mas confira o `git status`.
- Vulnerabilidade não vai em issue pública com detalhe explorável: veja
  `SECURITY.md`.
- A chave privada de assinatura de update vive fora do repo
  (`~/.zypa/update-signing-key.pem`) e no secret `ZYPA_UPDATE_PRIVATE_KEY`.
- Rode `npm test` antes de subir. Push na `main` tocando código do app gera
  release automática — veja `docs/ATUALIZACOES.md`. Para subir sem gerar
  release, inclua `[skip release]` na mensagem do commit.
- Mudança só de documentação/CI não gera release — inclusive bump de
  action do Dependabot (só `.github/**`). Bump npm do Dependabot gera
  release de propósito, porque muda o binário embarcado: revise antes do
  merge.
