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

O histórico antigo já expôs o e-mail pessoal do mantenedor nos primeiros
commits e na tag `v1.5.0`. Reescrever o histórico (force-push) quebraria a
tag e a release publicada e não desfaz coletas já feitas — é uma decisão
consciente do mantenedor, não um passo automático.

## Regras rápidas

- Nunca commite segredo: chave privada de atualização (`*.pem`), `.env`,
  token. O `.gitignore` cobre os padrões comuns, mas confira o `git status`.
- A chave privada de assinatura de update vive fora do repo
  (`~/.zypa/update-signing-key.pem`) e no secret `ZYPA_UPDATE_PRIVATE_KEY`.
- Rode `npm test` antes de subir. Push na `main` tocando código do app gera
  release automática — veja `docs/ATUALIZACOES.md`. Para subir sem gerar
  release, inclua `[skip release]` na mensagem do commit.
- Mudança só de documentação/CI não gera release.
