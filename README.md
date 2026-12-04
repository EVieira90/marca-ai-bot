# Marca Aí Bot: WhatsApp de uma barbearia

Bot que conversa com o cliente no WhatsApp e marca, remarca e cancela horários, gravando tudo na planilha do Google (Apps Script). É uma barbearia, um número e uma agenda.

- Node.js 20+, **Baileys 7** (criptografia em WASM, sem navegador). Os motivos e os riscos estão em [SECURITY.md](SECURITY.md).
- Painel local em `http://127.0.0.1:3000` com duas telas: **Agenda** (padrão: agendados e cancelados de hoje, dos próximos 7 dias ou de todos os futuros, atualizada a cada 60 s, mais as conversas recentes) e **Configuração** (status e pareamento do WhatsApp, troca de número, diagnóstico da planilha e teste da conversa). A Agenda usa a ação `agendamentos` do `Codigo.gs` e exige `CHAVE_BOT`: depois de atualizar o `Codigo.gs`, republique a implantação.
- Na Agenda, cada agendado tem **Editar** (escolhe outro dia e horário livre do mesmo barbeiro) e **Cancelar** (com confirmação). As duas ações gravam na planilha (`reagendarDono` / `cancelarDono`, com `CHAVE_BOT` e trava) mesmo com o WhatsApp desconectado. Depois, o popup mostra a prévia exata da mensagem e o botão **Autorizar o bot a avisar o cliente**: nenhuma mensagem sai sem esse clique, e só com o WhatsApp conectado. Se o envio falhar, a alteração continua gravada. Exige republicar o `Codigo.gs` (a coluna `canceladoPor` da aba Reservas é criada sozinha no primeiro cancelamento).
- A revisão de segurança da versão anterior (spike) está em [REVISAO.md](REVISAO.md).

> ⚠️ **A pasta `dados/sessao/` equivale a acesso total à conta de WhatsApp do bot.** Quem tiver uma cópia dela lê e envia mensagens como o bot, sem precisar do celular. Ela fica fora do git, com permissão restrita. Nunca a envie por e-mail, nuvem ou pendrive sem criptografia.

```
Cliente no WhatsApp
        │
        ▼
src/whatsapp.js ──► src/mensagem.js (filtro) ──► src/conversa.js ──► src/bot.js + src/agenda.js
   (Baileys)        src/limitador.js (throttle)        │
                                                       └──► src/planilha.js ──► Apps Script /exec
src/servidor.js + public/  (painel 127.0.0.1)
```

| Pasta / arquivo | Para quê |
| --- | --- |
| `src/` | O serviço (cada arquivo explica seu papel no cabeçalho) |
| `public/` | Painel (HTML, CSS e JS separados por causa da CSP) |
| `planilha/Codigo.gs` | Código do Apps Script: versão de uma barbearia |
| `testes/` | `npm test` + planilha falsa + simulador do Apps Script + modo demonstração |
| `dados/` | Sessão do WhatsApp e memória das conversas (**fora do git**) |
| `.env` | A configuração: número do bot, URL da planilha, chave (**fora do git**) |

---

## 1. Preparar a planilha (uma vez)

1. Abra a planilha › **Extensões › Apps Script**.
2. No arquivo `Código.gs`, apague tudo e cole o conteúdo de `planilha/Codigo.gs`.
3. Crie outro arquivo chamado `agenda` (**+ › Script**) e cole o conteúdo de `src/agenda.js`.
4. Em **Configurações do projeto**, deixe o fuso como `America/Sao_Paulo`. O código já força esse fuso nas datas, mas assim os carimbos do editor também ficam certos.
5. No topo do `Codigo.gs`, preencha o bloco `CADASTRO` (nome, endereço, telefone e senha de 8+ caracteres do barbeiro). Escolha a função **cadastrar** e clique em **Executar**. As abas são criadas sozinhas.
6. **Apague a senha do bloco `CADASTRO`** e salve.
7. Na aba **Config**, copie o valor da linha `chaveBot` (64 caracteres). É a `CHAVE_BOT` do bot.
8. **Implantar › Gerenciar implantações › editar › Nova versão › Implantar.** Em "Quem tem acesso", deixe **Qualquer pessoa** (a página de clientes precisa disso). A URL termina em `/exec`.

A aba **Barbearias** precisa ter **exatamente uma** linha com `ativo` diferente de `não`. Com zero ou duas linhas ativas, a planilha responde com um erro explicando o problema. Nenhuma chamada usa mais `?b=slug`; se uma página antiga ainda mandar `b`, o parâmetro é ignorado.

Para trocar a chave do bot (se vazar): execute `trocarChaveBot()` e atualize o `.env`.

## 2. Configurar o `.env`

```bash
cp .env.example .env     # no Windows: copy .env.example .env
```

| Chave | O que é |
| --- | --- |
| `BOT_NUMERO` | Número **que vai ser o bot**, só dígitos com `55`. Ex.: `5511987654321`. **Único lugar** onde o número fica; o painel reescreve esta linha. Vazio = pareia por QR Code. |
| `URL_PLANILHA` | URL `/exec` do passo 1. Precisa ser `https` e não pode ter `?…`. |
| `CHAVE_BOT` | A `chaveBot` da aba Config. Sem ela o bot agenda, mas não remarca nem cancela. |
| `PAINEL_HOST` | Padrão `127.0.0.1`: só esta máquina abre o painel. |
| `PAINEL_PORTA` | Padrão `3000`. |
| `PAINEL_EXPOR_REDE` / `PAINEL_TOKEN` | Veja "Expor o painel na rede", abaixo. |
| `PAUSA_HUMANA_MINUTOS` | Quando você responder um cliente pelo celular do bot, o bot fica quieto naquela conversa por esse tempo (0 desliga). A conversa do número do bot com ele mesmo nunca pausa: é o jeito de testar sozinho. Para tirar a pausa antes do tempo, use **Retomar** em "Conversas recentes" no painel. |
| `NOME_PAINEL` | Só visual. |

Variáveis de ambiente do sistema têm prioridade sobre o `.env`.

### Expor o painel na rede (opt-in explícito)

Por padrão, o painel **não** é acessível de outro computador. Para liberar, são necessárias as três linhas abaixo; sem qualquer uma delas, o bot se recusa a subir:

```ini
PAINEL_HOST=0.0.0.0
PAINEL_EXPOR_REDE=sim
PAINEL_TOKEN=<32+ caracteres; gere com: node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))">
```

O painel pede o token ao abrir. Quem tiver o token controla o bot. O painel não tem HTTPS, então prefira um túnel SSH (`ssh -L 3000:127.0.0.1:3000 servidor`) a expor a porta.

## 3. Ligar

```bash
npm ci        # instala exatamente o que está no package-lock.json
npm start
```

Abra `http://127.0.0.1:3000`.

## 4. Conectar o número (pareamento por código)

Com `BOT_NUMERO` preenchido, o painel mostra um **código de 8 caracteres**:

1. No celular do número do bot: **WhatsApp › Aparelhos conectados › Conectar com número de telefone**.
2. Digite o código.
3. O painel passa para "conectado" e mostra o número.

A sessão fica em `dados/sessao/`. Nas próximas vezes o bot entra sozinho, sem código. Com `BOT_NUMERO` vazio, o painel mostra um **QR Code** (Aparelhos conectados › Conectar aparelho).

## 5. Trocar o número do bot

O número fica em **um único lugar**: `BOT_NUMERO` no `.env`.

1. **Pelo painel:** digite o novo número em "Trocar número do bot". O painel grava a linha `BOT_NUMERO` no `.env`, apaga a sessão antiga e gera um código novo para o novo celular.
2. **Se o número conectado for diferente do `.env`**, o painel avisa e oferece **"Usar este número no .env"**.
3. **Editando o `.env`:** salve, reinicie e clique em **"Reparear"** no painel (apaga a sessão e pede o pareamento do número novo).

Antes de trocar, desconecte o aparelho antigo no celular do número antigo (*Aparelhos conectados*).

## 6. Testar sem WhatsApp e sem Google

```bash
npm test      # 107 testes: conversa, segurança, Codigo.gs — tudo local
npm run demo  # painel com planilha FALSA em memória, sem WhatsApp
```

- `npm test` cobre agendar, remarcar, cancelar, dois barbeiros, entradas inválidas, planilha fora do ar, estado após reinício e os casos de segurança (painel em 127.0.0.1, CSRF/Host, token, corpo limitado, erro sem stack, chave só por POST, logs redigidos, throttle, mídia/grupos/LID, fuso). O `Codigo.gs` roda de verdade num sandbox com uma planilha de mentira. **Nenhum teste toca a planilha de produção nem conecta o WhatsApp.**
- `npm run demo` abre o painel em `http://127.0.0.1:3000` com a "Barbearia Demo". Não lê seu `.env`, não usa `dados/` e não conecta número.

No painel real, a aba "Testar a conversa" usa a planilha **configurada**: confirmar um horário ali grava uma reserva de verdade, marcada com `origem = painel`.

## 7. Como o cliente fala com o bot

Por número **ou** texto: `1`, `sim`, `tanto faz`, `amanhã`, `sábado`, `dia 8`, `10h`, `10:30`, `0` (volta um passo), `oi` (recomeça), `remarcar`, `cancelar`.

O bot **só lê texto** de conversas individuais, com até 500 caracteres. Grupos, status, canais e listas de transmissão são ignorados. Para foto, áudio, documento ou figurinha, o bot responde "só consigo ler texto" e não abre o arquivo. Mais de 8 mensagens por minuto do mesmo número são descartadas (com um aviso).

## 8. Problemas comuns

| Sintoma | O que checar |
| --- | --- |
| "Configuração insegura ou inválida" ao subir | Leia a lista impressa: normalmente é `PAINEL_HOST` fora do loopback sem opt-in/token, ou `URL_PLANILHA` com `?`. |
| Painel diz "URL_PLANILHA vazia" | Preencha o `.env` (termina em `/exec`). |
| Planilha "a planilha recusou o pedido" | `Codigo.gs` antigo (refaça o passo 1 e publique **nova versão**), ou zero/duas barbearias ativas. |
| Log "DEGRADADO: a planilha não tem a ação contexto" / painel "2 chamadas em paralelo" | `Codigo.gs` antigo: o bot funciona, mas cada mensagem custa duas idas ao Google em vez de uma. Refaça o passo 1 e publique **nova versão**; o bot volta sozinho a usar 1 chamada (sonda a cada 10 min ou no botão "Testar agora"). |
| Remarcar/cancelar não aparece | `CHAVE_BOT` vazia ou diferente da aba Config. |
| Código de pareamento não funciona | `BOT_NUMERO` tem que ser o mesmo do celular; confira DDD e o 9. |
| "Outro processo abriu esta mesma sessão" | Há outro bot rodando com a mesma `dados/sessao/`. Feche-o. |
| Cliente não recebe resposta e o log diz "LID não resolvido" | O WhatsApp não informou o número desse contato; peça que ele mande "oi" de novo mais tarde. |

Logs aparecem no terminal, com telefones como `***1234`. Para ver avisos do Baileys: `WA_LOG=warn npm start` (níveis mais detalhados são bloqueados porque despejam chaves).

## 9. Deixar no ar 24 h

O bot só atende enquanto o processo estiver rodando.

- **Computador da barbearia:** `npm start` numa janela que fique aberta; desative a suspensão do Windows.
- **Servidor Linux:** `npm ci && npm start` com `systemd` ou `pm2`, rodando com um usuário próprio. **Não copie** `dados/sessao/` de outra máquina: pareie de novo no servidor.

Mais detalhes de operação segura: [SECURITY.md §5](SECURITY.md#5-operação-segura-checklist).
