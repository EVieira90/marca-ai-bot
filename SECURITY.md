# Segurança — Marca Aí Bot

Documento vivo: modelo de ameaças, decisões e riscos conhecidos. As falhas da implementação de referência e as correções estão em [REVISAO.md](REVISAO.md).

## 1. O que existe e onde roda

```
Cliente (WhatsApp) ──► servidores do WhatsApp ──► Baileys (src/whatsapp.js)
                                                     │  filtro: só 1:1, só texto, ≤500 chars, throttle
                                                     ▼
                                     src/conversa.js ─► src/bot.js / src/agenda.js (puros)
                                                     │
                                                     ▼  POST JSON, chave no corpo, timeout
                                     src/planilha.js ──► Apps Script /exec ──► Google Sheets
Dono (navegador local) ──► painel 127.0.0.1:3000 (src/servidor.js + public/)
Disco: .env (chave), dados/sessao (sessão WhatsApp), dados/conversas.json (estado)
```

Um processo Node 20+ por barbearia, rodando 24 h no computador da barbearia ou numa VPS.

## 2. Ativos

| Ativo | Por que importa |
| --- | --- |
| `dados/sessao/` | **Equivale a acesso total à conta de WhatsApp do bot**: quem copiar a pasta lê e envia mensagens como o bot, sem precisar do celular. |
| `CHAVE_BOT` (`.env` e aba Config) | Permite listar, remarcar e cancelar reservas de **qualquer** telefone. |
| `PAINEL_TOKEN` | Dá controle do painel: trocar o número, desconectar, apagar a sessão. |
| Planilha (Reservas, Clientes) | Telefones e apelidos de clientes (dado pessoal — LGPD). |
| `dados/conversas.json` | Telefone + etapa da conversa + apelido. |
| Disponibilidade | Bot parado = barbearia sem agenda pelo WhatsApp. |

## 3. Atores e ameaças

| Ator | Pode | Ameaças consideradas | Controles |
| --- | --- | --- | --- |
| Qualquer pessoa no WhatsApp | Mandar mensagem ao bot | Flood (cota da planilha, banimento do número); texto gigante; mídia maliciosa; XSS no painel pelo apelido; fórmula na planilha; tentar fazer o bot abrir URL ou executar comando | Throttle por telefone (8/min, um aviso por janela, teto de 10 mil números); limite de 50 em andamento; texto ≤ 500 caracteres; mídia nunca baixada nem lida; o texto só é comparado com padrões fixos (sem `eval`, sem `child_process`, sem busca de URL, sem prévia de link); apelido saneado; painel sem `innerHTML` + CSP; `celula()` no Apps Script |
| Grupo, canal, status, broadcast | Gerar eventos | Bot respondendo em grupo, vazando agenda | Ignorados antes de qualquer processamento (`shouldIgnoreJid` + `tipoDoChat`) |
| Site malicioso aberto no navegador do dono | Fazer requisições ao `127.0.0.1` | CSRF (desconectar, apagar a sessão); DNS rebinding para ler o status | Host conferido; POST só com JSON + Origin da própria página + `Sec-Fetch-Site`; CSP `frame-ancestors 'none'` |
| Alguém na mesma rede (Wi-Fi da barbearia) | Conectar nas portas da máquina | Controlar o painel | Painel em `127.0.0.1`; rede só com opt-in + token de 32+ caracteres (o bot não sobe sem isso) |
| Outro usuário da mesma máquina / VPS | Ler arquivos | Roubar a sessão e a chave | `dados/` com `0700` e arquivos com `0600` (POSIX); `.env` regravado com `0600`. No Windows: ACL do perfil do usuário (ver §6) |
| Quem vê logs ou prints do terminal | Ler o terminal | Telefones e chave | Telefone `***1234`; qualquer sequência com 8+ dígitos é mascarada; a chave e o token viram `[redigido]`; o código de pareamento não vai para o log |
| Rede entre o bot e o Google | Observar o tráfego | Roubar a chave | HTTPS obrigatório (`http` só para a planilha falsa em `127.0.0.1`); chave no corpo do POST, nunca na URL |
| Planilha / Apps Script com defeito | Responder lixo, HTML ou erro | Derrubar o bot, vazar detalhe ao cliente, travar | Timeout de 10 s, leitura com no máx. 2 tentativas, escrita com 1; resposta ≤ 1 MB; formato validado; erros fora de uma lista fechada viram mensagem genérica |
| Dono/barbeiro | Usar o painel e o simulador | Reservas de teste misturadas às reais | Simulador com estado separado e `origem = painel` |

Fora de escopo: comprometimento da conta Google do dono, do celular do bot ou do próprio sistema operacional; ataques à infraestrutura do WhatsApp/Google.

## 4. Decisões

### 4.1 Biblioteca de WhatsApp: Baileys 7.x

**Escolha:** `@whiskeysockets/baileys@7.0.2`, versão exata, com integridade `sha512-rOIDM2G8…` no `package-lock.json`. É o mesmo artefato que a implementação de referência usou para validar o pareamento real (hash conferido no registro npm em 04/12/2026).

**Por quê:**

- **Sem navegador.** Fala o protocolo do WhatsApp Web direto por WebSocket. A criptografia (Signal) roda em WebAssembly (dependência `whatsapp-rust-bridge`). O `whatsapp-web.js` exige Puppeteer + Chromium: muito mais código de terceiros rodando (navegador inteiro), mais memória e uma superfície de ataque maior numa máquina que fica ligada 24 h.
- **Pareamento por código** (`requestPairingCode`), que dispensa ler QR quando o bot roda num servidor sem tela.
- **API de LID** (`remoteJidAlt`, `lidMapping.getPNForLID`) para descobrir o telefone real do cliente.
- Opções para reduzir o que o bot recebe: `shouldIgnoreJid` (grupos, broadcast, newsletter), `syncFullHistory: false`, `shouldSyncHistoryMessage: () => false`, sem prévia de link.

**Riscos aceitos e mitigação:**

| Risco | Mitigação |
| --- | --- |
| **Cliente não oficial.** O Baileys faz engenharia reversa do WhatsApp Web; usar automação assim vai contra os termos do WhatsApp e o número pode ser **banido**. | Número exclusivo do bot (nunca o pessoal do dono); throttle e limite de respostas para não parecer spam; o bot só responde a quem escreveu primeiro, nunca dispara mensagens. A alternativa oficial (WhatsApp Business Platform/Cloud API) tem custo e cadastro na Meta e fica para outra decisão. |
| **Versão muito recente.** A 7.0.0 saiu em 01/12/2026 e a 7.0.2 em 04/12/2026, então houve pouco tempo de escrutínio da comunidade. | Versão exata + lockfile com integridade; mesma versão já exercitada na referência; atualizar só depois de ler o changelog e rodar `npm test`; `npm audit` sem vulnerabilidades conhecidas no momento do commit. |
| **Scripts de instalação.** O pacote tem `preinstall` (`node ./engine-requirements.js`). | Instalação com `npm ci` (respeita o lockfile). Quem quiser endurecer mais pode usar `npm ci --ignore-scripts`; o `preinstall` só confere a versão do Node. |
| **Dependência WASM nativa de terceiros** (`whatsapp-rust-bridge`). | Vem fixada pelo lockfile. Não há como auditar o binário WASM neste PR (risco residual registrado). |
| **ESM.** O pacote é ESM e o projeto é CommonJS. | `import()` dinâmico em `carregarBaileys()`. Os testes carregam a biblioteca sem abrir conexão. |
| **Logs do Baileys** podem conter chaves e mensagens em `debug`/`trace`. | `WA_LOG` aceita só `warn`/`error`; o padrão é `silent`. |

### 4.2 Painel

- `127.0.0.1` por padrão (`PAINEL_HOST`). Expor na rede exige `PAINEL_EXPOR_REDE=sim` **e** `PAINEL_TOKEN` com 32+ caracteres. Sem isso, o processo sai com erro antes de abrir a porta.
- O token (quando existe) vale para toda a API e é comparado com `crypto.timingSafeEqual` sobre o SHA-256 dos dois lados (tamanhos diferentes não vazam). O navegador guarda o token só em `sessionStorage` (morre com a aba).
- **O painel não tem TLS.** Se precisar acessar de fora, prefira um túnel SSH (`ssh -L 3000:127.0.0.1:3000 servidor`) a expor a porta. Exposto na rede local, o token trafega em texto claro.
- Corpo JSON de até 4 KB; cada campo com tipo e tamanho conferidos; erros sem stack nem detalhe interno.
- Pela rede, o painel só consegue gravar `BOT_NUMERO` no `.env` (regex de dígitos, escrita atômica, `0600`).

### 4.3 Chave do bot

- Vai sempre no **corpo de um POST**. `Codigo.gs` recusa por GET as ações que a exigem. `URL_PLANILHA` com `?…` é recusada.
- Nunca aparece em log (redação automática), em resposta HTTP nem em mensagem de erro. O status do painel mostra só `chaveBot: true/false`.
- Comparação em tempo constante nos dois lados: `crypto.timingSafeEqual` no Node (planilha falsa/painel) e SHA-256 + XOR byte a byte no Apps Script, que não tem `crypto`.
- Gerada com 64 caracteres hex (`prepararPlanilha`). `trocarChaveBot()` faz a rotação; depois, atualize `CHAVE_BOT` no `.env`.

### 4.4 Planilha (Apps Script)

- Uma barbearia: **exatamente uma** linha ativa em Barbearias; 0 ou 2+ viram erro explícito. Um parâmetro `b` residual é aceito e ignorado.
- O web app continua público ("Qualquer pessoa"), pois as páginas de cliente precisam dele. Por isso `reservar` não exige chave: **qualquer um com a URL pode criar reservas**. Trate a URL como semi-secreta e troque a implantação se ela vazar.
- Texto livre nunca vira fórmula (`celula()`); erros inesperados ficam só no registro de execução do dono.
- "Hoje"/"agora" vêm de `America/Sao_Paulo` explícito, sem depender do fuso do projeto.

### 4.5 Fuso horário

`src/relogio.js` usa `Intl.DateTimeFormat` com `timeZone: 'America/Sao_Paulo'`; o `index.js` fixa `process.env.TZ` antes de carregar qualquer coisa. Nenhum `.toISOString()` no código (há teste que confere). A suíte passa com `TZ=UTC` e `TZ=Asia/Tokyo`.

### 4.6 Dados pessoais (LGPD)

Guardados: telefone, apelido e etapa da conversa (por até 7 dias sem atividade, no máximo 2.000 conversas, até 8 KB cada). Nada de conteúdo de mídia, histórico de mensagens ou nome do contato. Logs redigidos.

## 5. Operação segura (checklist)

1. Use um **número exclusivo** para o bot.
2. `npm ci` (não `npm install`) em produção.
3. Não exponha o painel; se for inevitável, `PAINEL_EXPOR_REDE=sim` + token gerado com `crypto.randomBytes(32)` e, de preferência, um túnel SSH.
4. **Nunca** copie, compartilhe ou faça backup sem criptografia de `dados/sessao/`. Se suspeitar de vazamento: no celular do bot, *Aparelhos conectados › desconectar* e depois "Reparear" no painel.
5. Se a `CHAVE_BOT` vazar: rode `trocarChaveBot()` no Apps Script e atualize o `.env`.
6. Windows: mantenha o projeto dentro da pasta do seu usuário (a ACL do perfil impede outros usuários de lerem `dados/`). Em pasta compartilhada, restrinja com `icacls dados /inheritance:r /grant:r "%USERNAME%:(OI)(CI)F"`.

## 6. Riscos conhecidos e pendências

| Item | Situação |
| --- | --- |
| Banimento do número por uso de cliente não oficial | Aceito (ver 4.1). |
| Baileys 7.0.2 recém-lançado; binário WASM não auditado | Aceito, com versão fixada e integridade no lockfile. |
| `chmod` não restringe nada no Windows | Depende da ACL do perfil do usuário; orientação em §5.6. Os testes de permissão rodam só em POSIX. |
| Painel exposto sem TLS | Documentado; recomendado túnel SSH. |
| Login do barbeiro (`Codigo.gs` `login`) ainda aceito por GET | **Pendente (M16).** As páginas antigas (`barbeiro.html`) não estão neste repositório e não foi possível confirmar se usam GET; restringir a POST pode quebrá-las. Próximo passo: migrar as páginas para POST e recusar `login` por GET. |
| `reservar` público no Apps Script | Por desenho (página do cliente). Mitigado por validação de data/hora/apelido e pelo `LockService`. Limitar volume por telefone no Apps Script fica para depois. |
| Contatos `@lid` sem número resolvível | São ignorados (o bot não responde). Preferimos isso a gravar a reserva com um identificador errado. Monitorar no log ("LID não resolvido"). |
| Retry manual de escrita após timeout ("responda 1 para tentar de novo") | O cliente pode repetir; a planilha recusa o horário duplicado (o `LockService` cuida da corrida). Em caso de dúvida, o cliente vê a reserva no menu ao mandar "oi". |

## 7. Como reportar

Problemas de segurança: fale direto com o mantenedor (não abra issue pública com detalhes de exploração).
