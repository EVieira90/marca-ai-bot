# Marca Aí: como configurar (várias barbearias)

Você já tem a planilha e a URL publicada. Agora é só trocar o código, cadastrar a primeira barbearia e publicar uma nova versão.

## Arquivos
| Arquivo | Para quê |
| --- | --- |
| `index.html` | Página do cliente. Abra com o link da barbearia: `index.html?b=slug-da-barbearia` |
| `barbeiro.html` | Página do barbeiro, com o login. Não aparece para clientes. |
| `estilo.css`, `api.js` | Visual e conexão com a planilha, usados pelas duas páginas |
| `agenda.js` | Regras de horários (as páginas, a planilha e o futuro bot usam o mesmo) |
| `config.js` | A URL da planilha (já preenchida) |
| `planilha/Codigo.gs` | O código que fica dentro da planilha |

## 1. Atualizar o código da planilha
1. Na planilha, abra **Extensões > Apps Script**.
2. No arquivo `Código.gs`, apague tudo e cole o novo `planilha/Codigo.gs`.
3. No arquivo `agenda`, apague tudo e cole o `agenda.js` (ele ganhou as regras para vários barbeiros).
4. Salve (Ctrl+S).

## 2. Cadastrar a barbearia e o primeiro barbeiro
1. No topo do `Código.gs`, preencha o bloco `CADASTRO`:
   - **slug**: o nome curto que vai no link, sem espaços nem acentos (ex.: `barbearia-do-ze`).
   - **nome** e **mensagem**: aparecem no topo da página do cliente.
   - **telefone** e **senha**: o login do barbeiro. Use `papel: 'dono'` para você.
   - **diasSemana**, **inicio**, **fim**, **duracao**, **intervalo**: o horário desse barbeiro.
2. Escolha a função **cadastrar** e clique em **Executar**. As abas novas são criadas sozinhas.
3. **Apague a senha do bloco `CADASTRO`** e salve. Na planilha ela fica guardada embaralhada.
4. Para outro barbeiro da mesma barbearia, preencha o bloco de novo (mesmo slug, outro telefone, `papel: 'barbeiro'`) e rode **cadastrar** de novo. Rodar com um telefone que já existe atualiza o cadastro em vez de duplicar.

As abas antigas (**Reservas** antiga e **Config**) podem ser apagadas antes do passo 2, já que combinamos não migrar os dados. Se preferir manter, apague só a aba **Reservas** antiga para ela ser recriada com as colunas novas.

## 3. Publicar a nova versão
**Implantar > Gerenciar implantações > lápis > Versão: Nova versão > Implantar.** A URL continua a mesma.

## 4. Usar
- **Cliente:** `index.html?b=seu-slug`. Pelo bot, dá para mandar também o telefone: `index.html?b=seu-slug&tel=11999999999`.
- **Barbeiro:** abra `barbeiro.html` e entre com telefone e senha. O dono vê também os dados da barbearia, o link para clientes (com botão Copiar) e a equipe.
- **Trocar senha:** no Apps Script, edite os dois valores da função **definirSenha** e rode.
- **Bloquear um cliente:** na aba **Clientes**, mude `ativo` para `não`. Ele passa a ver "Não foi possível agendar. Fale com a barbearia."
- **Desativar um barbeiro ou uma barbearia:** mude `ativo` para `não` na aba correspondente.

## Bom saber
- O login dura 12 horas. Depois de 5 senhas erradas seguidas, aquele telefone fica bloqueado por 15 minutos.
- Cancelar não apaga a linha: a reserva fica com `status = cancelado` e `atualizadoEm` preenchido.
- Com "Tanto faz", a planilha escolhe o barbeiro livre que tem menos cortes naquele dia.

## Testar o bot (simulador)
1. Abra `simulador.html`. Ele funciona depois que o código novo da planilha estiver publicado (passos 1 a 3).
2. Preencha o **slug** da barbearia, um **telefone de cliente** e a **chave do bot**, que fica na aba **Config**, linha `chaveBot`, e é gerada sozinha. Sem a chave, o bot agenda, mas não consegue remarcar nem cancelar. Mande **oi**.
3. Responda pelos números ou com palavras: "sim", "tanto faz", "amanhã", "sábado", "dia 7", "10h", "10:30". **0** volta um passo, e **oi** recomeça.
   Quem já tem horário marcado vê logo de cara as opções Agendar outro, Remarcar e Cancelar.
4. As reservas feitas no simulador vão para a planilha de verdade, com `origem = whatsapp`. Cancele pela área do barbeiro depois do teste.

O "cérebro" da conversa fica em `bot.js` e será o mesmo quando o WhatsApp de verdade for conectado.
