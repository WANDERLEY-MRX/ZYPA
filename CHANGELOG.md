# O que mudou no ZYPA

Cada versão, em português claro: o que você ganha ao atualizar.
Quem já tem o ZYPA instalado atualiza pelo próprio app, sem baixar nada na mão.

## 1.7.3 — Colar que enxerga o link copiado

- **Botão Colar corrigido de verdade.** Copiar um link de alguns aplicativos (WhatsApp, compartilhar do navegador) deixava o conteúdo num formato que a leitura antiga não enxergava — o app dizia que a área de transferência não tinha link válido mesmo com o link copiado. Agora ele lê em vários formatos, tenta de novo se a cópia ainda estiver chegando e só avisa "área de transferência vazia" quando ela está vazia mesmo.
- Inclui tudo da 1.7.2 abaixo.

## 1.7.2 — Nome de verdade na fila

- **"Buscando nome…" não fica eterno.** Se a busca do título começava enquanto o app estava ocupado, ela morria em silêncio e o item ficava sem nome. Agora ela reagenda até liberar, tenta de novo em erro temporário e o título real substitui o aviso assim que chega.
- **Cartão do download mais bonito e honesto:** nome real em destaque, barra de progresso suave e tempo restante calculado de verdade — "82% · 4,9 MB/s · faltam 12s", nada de "ETA —" eterno.
- Inclui tudo da 1.7.1 abaixo.

## 1.7.1 — Colar que cola, lote que se organiza

- **Botão Colar corrigido.** Antes ele podia deixar `[object Promise]` no campo em vez do link. Agora cola o link de verdade — e se a área de transferência estiver vazia ou com outra coisa, ele avisa e não apaga o que você já tinha digitado.
- **Vários arquivos ganham uma pasta só.** Baixando em lote, o ZYPA cria uma pasta curta chamada **ZYPA lote** dentro de onde você escolheu salvar e coloca todos os arquivos lá dentro. Você escolhe o lugar; o nome dá para editar antes ou renomear depois. Se já existir uma pasta com esse nome, ele cria outra numerada — nunca mistura nem sobrescreve.
- **MP3 mostra só qualidade de MP3. MP4, só a do vídeo.** Nada de campo que não serve para o formato escolhido.
- **Qualidade mínima pede confirmação.** Escolher 360p ou 64 kbps avisa que imagem e áudio ficam bem piores, e oferece trocar para 720p ou 192 kbps. A melhor qualidade entra direto, sem aviso.
- **Links de embed, clip e `www.youtu.be` agora entram.** Antes alguns links legítimos eram recusados.
- **Cancelar cancela de verdade**, inclusive na conversão final e na pausa entre vídeos do lote. E cancelar um item não cancela mais o próximo por engano.
- **Sua pasta salva não some** se o HD externo estiver fora na hora de abrir o app.
- Atualização, download de componentes e instalação ficaram mais honestos: erro de disco cheio ou sem permissão agora diz o que é, em vez de "falha de rede".

## 1.7.0 — A versão da auditoria completa

- **Retry automático:** se um vídeo do lote falhar por erro temporário (limite do YouTube, rede), o ZYPA tenta de novo sozinho, com pausa entre tentativas. Aquele "1 de 15 deu erro e no clique funcionou" se resolve sem clique.
- **MP3 sai MP3 de verdade**, sempre com extensão `.mp3` — nunca MPEG.
- **Um campo só para links:** cole um ou vários; vários viram fila automaticamente. Botão direito cola também, com menu completo.
- **Nome completo na fila antes de baixar**, com acentos certos — você vê exatamente o arquivo que vai nascer.
- **Instalador novo**, em português, sem precisar de administrador.
- **Animação moderna** ao baixar e contraste corrigido no tema claro e no escuro.
- Licença Apache-2.0 e pedido de certificado de assinatura enviado, para o aviso do Windows sumir nas próximas versões.
- Correções de segurança e de fila vindas de uma auditoria completa do app e do repositório; a suíte de testes saltou de 52 para 241.

## 1.6.1 — Blindagem

- Correções de segurança da primeira auditoria: o app não executa mais binário plantado na pasta de dados, não lê configuração de fora, e a atualização só aceita manifesto assinado, dentro da validade e sem voltar para versão antiga.
- Dependências (yt-dlp/ffmpeg) conferidas por hash na abertura; se faltar alguma, baixa da fonte oficial e só usa se o hash conferir.
- Verificação de atualização: alterou o repositório, sai versão nova e o app detecta sozinho.

## 1.5.0 — Primeira versão pública

- Colar link do YouTube e baixar em MP4 (até a qualidade máxima do vídeo) ou só o áudio em MP3 (64 a 320 kbps).
- Fila em lote sem limite de itens, com capa, progresso e cancelamento.
- Tudo roda no seu PC: sem conta, sem servidor, com yt-dlp e ffmpeg embutidos.
- Instalador e versão portátil para Windows 10/11.
