'use strict';

// Configuração da ativação por licença.
//
// Painel real publicado pelo Lovable (2026-12-13), com a chave
// pública dele fixada abaixo (pin).
//
// Para testar localmente contra um painel rodando na sua máquina, sem
// editar este arquivo: rode o app em modo de desenvolvimento com
//   ZYPA_LICENSE_URL=http://localhost:3000 npm start
// (a variável só é aceita fora do app empacotado; http só em localhost).
//
// LICENSE_PUBLIC_KEY_PEM: opcional, mas recomendado antes da release —
// cole aqui a chave pública de GET /api/chave-publica do painel real.
// Com ela preenchida, o app só aceita token assinado por essa chave
// (pin), mesmo que o servidor devolva outra. Vazia = busca a chave no
// painel via HTTPS e guarda em cache para verificar offline.
// É chave PÚBLICA: nenhum segredo mora no app.
module.exports = {
  LICENSE_SERVER_URL: 'https://lovable-project-studio-367.lovable.app',
  LICENSE_PUBLIC_KEY_PEM: '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAlehE7VutS/SowMPnrRInFBlEWneqzUvwRiYg6WSwmAg=\n-----END PUBLIC KEY-----\n'
};
