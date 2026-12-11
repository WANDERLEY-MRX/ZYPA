# Auditoria de segurança — ZYPA

## Auditoria total — 2026-12-10 (referência atual)

A referência vigente é a **auditoria total de 2026-12-10** sobre a main
`1a59bd5` (blindagem v4.0.0, perfil STANDARD, caça por cobertura +
verificação adversarial independente; relatório e achados completos ficam
fora do repo, com o mantenedor). Ela cobre runtime, supply chain, release
e repositório — não só a versão 1.5.0 auditada abaixo.

Achados de supply chain/release dessa auditoria e o tratamento nesta
frente:

| Achado | Tratamento |
|---|---|
| SC-01 marcador do ffmpeg plantável dispensava hash no build local | Hash SHA-256 pinado de `ffmpeg.exe` e `ffprobe.exe` em `scripts/binaries.json`, conferido sempre em `fetch-binaries.js` (marcador removido) e no `verify-build.js` |
| SC-17 proveniência do ffmpeg divergente (docs creditavam BtbN, URL é FFmpeg-Builds) | Fonte única e real: `FFmpeg-Builds/FFmpeg-Builds` em `binaries.json`, README e SEGURANCA |
| Extração do zip do build sem validar listagem | `validateZipEntries` confere a listagem (zip-slip/absoluto/drive) antes de extrair; exatamente 1 exe de cada; hash pós-extração |
| SC-07 publish executava código da ref com o secret | Tag só publica se ancestral da main; job publish faz checkout da main para assinar; secret só nesse job |
| SC-15 CI sem `npm audit`; merge Dependabot publica release | Audit de produção bloqueante no CI e no release (completo dev como aviso); bump de action não gera release (`.github/**` fora dos paths), bump npm gera de propósito e está documentado |
| SC-16 backup de chave fora do `.gitignore`; ACL Windows | Padrões de backup/chave no `.gitignore`; `generate-update-key.js` restringe ACL via `icacls` no Windows |
| SC-18 menores de supply chain | Fontes com SHA-256 pinado em `fetch-fonts.js`; `next-version.js` ignora tag futura envenenada |
| verify-build com buracos | Hash dos exes, MZ dos instaladores, cobertura do asar (toda a `lib/`, ícones, sem chave/`.env`/testes), manifesto completo (expiresAt, portátil, URLs exatas), fuses sem pulo silencioso |
| Manifesto sem `expiresAt` aceito / validade de 180 dias mata o canal | `make:manifest` sempre gera `expiresAt` (365 dias); `sign:update` recusa assinar sem validade, vencido ou acima do teto de 400 dias |
| E-mail pessoal exposto subestimado nos docs | README/CONTRIBUTING corrigidos: todos os commits humanos até aqui, incluindo HEAD; noreply daqui em diante |
| Sem SECURITY.md | Criado (reporte privado pelo GitHub, sem promessa de SLA) |

Residuais que continuam decisão do mantenedor (não corrigidos aqui):
sem Authenticode/proveniência de build assinada (SC-08), chave única de
update sem dual-key/revogação (SC-09), licença Apache-2.0 aplicada em 2026-12-10 (decisão do dono),
histórico de e-mail não reescrito, duplicações de ícone/fontes mantidas
porque ambas as cópias são referenciadas (ver `docs/SEGURANCA.md`).

---

## Auditoria da 1.5.0 (histórico)

Escopo: app Electron para Windows 10/11 x64, sem backend. Data: 10/12/2026.
Perfil: blindagem STANDARD (AppSec + Zero-Trust), revisão de código e build.

## Veredito

**Pronto para distribuir com ressalvas conhecidas.** Não foram encontradas falhas
críticas ou altas exploráveis no runtime. As ressalvas são: ausência de assinatura
Authenticode (SmartScreen) e ausência de licenciamento/DRM — ambas decisionais,
não falhas de código.

## Achados e tratamento

| # | Achado | Severidade | Veredito | Tratamento |
| --- | --- | --- | --- | --- |
| 1 | App baixava yt-dlp/ffmpeg em runtime, sem hash fixo | alta | confirmado → corrigido | binários embutidos no instalador + SHA-256 fixado em `scripts/binaries.json` |
| 2 | Atualização sem assinatura; `updateUrl` vazio | alta | confirmado → corrigido | manifesto Ed25519 + SHA-256 + allowlist de host + CI |
| 3 | `shell.openExternal` e navegação sem validação | média | confirmado → corrigido | navegação/webview/window.open negados; sem `openExternal` |
| 4 | Sem CSP, fontes e estilos remotos | média | confirmado → corrigido | CSP estrita; fontes locais; sem `innerHTML` |
| 5 | `file://` com privilégios extras | média | confirmado → corrigido | protocolo `zypa://` restrito a `src/`; fuse de privilégios de `file://` desligado |
| 6 | Path traversal em nome/pasta e arquivo final | média | confirmado → corrigido | sanitização + `isPathInside`/`assertInside` |
| 7 | Kill apenas do yt-dlp, não da árvore | média | confirmado → corrigido | `taskkill /T /F`; timeout de 2 h |
| 8 | Downloads sem timeout/limite de redirect/host | média | confirmado → corrigido | `net.request` + allowlist + limites |
| 9 | IPC sem validação de origem | média | confirmado → corrigido | `assertSender` + erros públicos sem stack |
| 10 | Duas instâncias e dados misturados | baixa | confirmado → corrigido | single-instance lock; userData separado no portátil |
| 11 | Dependências de build desatualizadas | baixa | residual | dev-only; `npm audit --omit=dev` = 0; runtime não leva `node_modules` |
| 12 | Sem certificado de assinatura | média (operacional) | residual aceito | documentado; `CSC_LINK` pronto para quando houver certificado |
| 13 | Sem DRM/ativação | decisão de produto | residual aceito | documentado; integração futura deve ser server-side |

## Evidências executadas

- `npm test`: **42 testes, 42 passando** (inclui a fila em lote: parsing de
  vários links colados, deduplicação watch/youtu.be/shorts e leitura sem
  limite de quantidade).
- `npm run verify`: asar, fuses, binários, hashes, manifesto e checksums **OK**.
- Instalador NSIS: instalação silenciosa em pasta limpa, app abre, dependências
  embutidas detectadas, desinstalação **OK**.
- Portátil: extrai, cria `ZYPA-Dados` e executa **OK**.
- Download real de teste (MP3) no app empacotado: **OK**.
- `npm audit --omit=dev`: **0 vulnerabilidades** de produção.

## Fuses verificados

`RunAsNode` off, `EnableCookieEncryption` on, `NODE_OPTIONS` off,
`--inspect` off, `EnableEmbeddedAsarIntegrityValidation` on,
`OnlyLoadAppFromAsar` on, `GrantFileProtocolExtraPrivileges` off.

## Riscos residuais

1. SmartScreen/UAC de editor desconhecido até haver certificado.
2. Antivírus pode marcar binários grandes/não assinados (falso positivo).
3. yt-dlp depende de mudanças do YouTube; o botão de atualização baixa a versão
   oficial e confere o SHA-256, mas pode haver janela de indisponibilidade.
4. Usuário com acesso local ao `userData` pode substituir binários; nesse nível
   de acesso a máquina já está comprometida.
5. Conteúdo baixado deve respeitar direitos autorais e os Termos do YouTube.

## Gate

- [x] Nenhum segredo no repositório/zips (chave privada fora).
- [x] Nenhuma vulnerabilidade de produção conhecida.
- [x] Caminhos de rede, arquivo, processo e atualização validados.
- [x] Build reproduzível por script e CI.
- [x] Instalador testado em instalação limpa.
- [ ] Certificado Authenticode (pendente de compra).
- [ ] Licenciamento/DRM (decisão futura).

## Blindagem v4.0.0 — 2026-12-10 (perfil STANDARD, modo correção)

Reauditoria completa com caça por cobertura (3 caçadores) + verificação
adversarial independente. Achados confirmados principais e tratamento:

| Achado | Sev. | Tratamento |
|---|---|---|
| yt-dlp lia config/plugins do ambiente (`yt-dlp.conf` com `--exec`) | high | `--ignore-config --no-plugin-dirs` em análise, download e `--version`; cwd neutro e env enxuta nos processos filhos |
| Binário plantado em `ZYPA-Dados/bin` (portátil) executado no boot sem hash | high | Portátil só executa o embutido; instalado só executa binário gravável com SHA-256 conferindo com o registro da instalação verificada |
| `settings.json` plantado com pasta UNC disparava SMB no boot | medium | Pastas UNC/dispositivo recusadas |
| `manifest.json` gravável não-assinado sobrescrevia o pin de binários | medium | Manifesto lido só do embutido, URLs amarradas aos repos oficiais |
| CI: job único com escrita + secret após `npm ci` | medium | Jobs separados (teste/build leitura; assinar/publicar é o único com escrita+secret), actions por SHA, CI em push/PR, release automática |
| ffmpeg existente sem verificação no build; `bin/**` embarcava extras | medium (local) | Marcador do zip pinado, `extraResources` com allowlist exata, verify enumera `resources/bin` |
| Lote low/info (IPC, clipboard, fila, privacidade/LGPD, update replay, etc.) | low/info | Corrigidos: pasta só via diálogo, tetos, semáforo de análise, manifesto com validade+piso+URL amarrada, rastreio removido dos links, aviso de privacidade, hash no README |

Residuais aceitos/pendentes de decisão: sem Authenticode (SmartScreen),
sem licenciamento/DRM, e-mail pessoal já exposto no histórico (commits
futuros com e-mail noreply — ver CONTRIBUTING.md), projeto Neon sem uso
(app é local). Testes: 51/51.
