; ZYPA — personalização do instalador assistido (NSIS/MUI2 via electron-builder).
;
; Só usa hooks documentados do electron-builder 26.x (customWelcomePage,
; customFinishPage, customUnWelcomePage, customHeader). O fluxo continua o
; assistido padrão: boas-vindas -> modo de instalação -> pasta -> progresso
; -> conclusão (com abrir o ZYPA). Per-user sem admin e
; deleteAppDataOnUninstall=false vêm do package.json (build.nsis) — não
; duplicar aqui.
;
; Arte: build/installerSidebar.bmp, build/uninstallerSidebar.bmp (164x314) e
; build/installerHeader.bmp (150x57), gerados por scripts/make-installer-art.js.
; BMP é exceção declarada à regra WebP: o MUI2 só aceita BMP nessas imagens.
; Contraste: os textos das paginas MUI2 usam o padrao do Windows (preto
; sobre branco/cinza claro do dialogo, 21:1 / ~18.4:1) sem override de
; MUI_TEXTCOLOR/MUI_BGCOLOR, para nao quebrar tema do sistema/alto
; contraste; a arte navy/branco tem razoes calculadas em
; scripts/make-installer-art.js. Prova visual final so no Windows.
; Textos em PT-BR (language 1046 no package.json); o makensis roda com
; -INPUTCHARSET UTF8, então os acentos deste arquivo são seguros.

; --- Boas-vindas (instalador) ---
; skipPageIfUpdated: numa atualização automática a página é pulada, igual à
; página de pasta do template padrão — atualizar não ganha clique extra.
!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "Bem-vindo ao ZYPA"
  !define MUI_WELCOMEPAGE_TEXT "Este assistente vai instalar o ZYPA no seu computador.$\r$\n$\r$\nO ZYPA baixa vídeos e MP3 do YouTube: cole o link, escolha o formato e pronto.$\r$\n$\r$\nA instalação é só para o seu usuário e não pede senha de administrador. Clique em Avançar para continuar."
  !insertmacro skipPageIfUpdated
  !insertmacro MUI_PAGE_WELCOME
!macroend

; --- Conclusão (instalador) ---
; Definir customFinishPage substitui a página final padrão do template,
; então a função StartApp abaixo reproduz a padrão (abre pelo atalho, com
; --updated numa atualização). Depende de runAfterFinish=true no
; package.json; se um dia desligar lá, remova também este macro.
!macro customFinishPage
  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  !define MUI_FINISHPAGE_TITLE "ZYPA instalado"
  !define MUI_FINISHPAGE_TEXT "O ZYPA foi instalado e já pode ser usado.$\r$\n$\r$\nCole um link do YouTube, escolha MP4 ou MP3 e baixe. Bom uso!"
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !define MUI_FINISHPAGE_RUN_TEXT "Abrir o ZYPA agora"
  !insertmacro MUI_PAGE_FINISH
!macroend

; --- Boas-vindas (desinstalador) ---
; Substitui a página padrão do desinstalador; o restante do fluxo
; (modo, progresso, conclusão) segue o template.
!macro customUnWelcomePage
  !define MUI_UNWELCOMEPAGE_TITLE "Desinstalar o ZYPA"
  !define MUI_UNWELCOMEPAGE_TEXT "Este assistente vai remover o ZYPA do seu computador.$\r$\n$\r$\nSuas configurações e seus downloads não são apagados — só o programa é removido. Se reinstalar depois, está tudo como você deixou.$\r$\n$\r$\nClique em Avançar para continuar."
  !insertmacro MUI_UNPAGE_WELCOME
!macroend

; --- Cabeçalho ---
; customHeader é inserido depois das páginas pelo template, então aqui só
; cabe o que não é define de página: a assinatura no rodapé do assistente.
!macro customHeader
  BrandingText "ZYPA"
!macroend
