/*
 * Codigo.gs — roda dentro da planilha do Google (Extensões › Apps Script).
 *
 * Versão de UMA barbearia:
 *  - Nenhuma ação lê "slug". A planilha usa a ÚNICA linha ativa da aba Barbearias.
 *  - Um parâmetro "b" que ainda chegue de páginas antigas (?b=minha-loja) é aceito
 *    e ignorado: nenhuma função o lê, e nada quebra por causa dele.
 *
 * Segurança:
 *  - Ações do bot (contexto, minhasReservas, agendamentos, remarcar, cancelarCliente) e do painel do
 *    dono (cancelarDono, reagendarDono, salvarConfigBarbeiro) só por POST, com a chaveBot no corpo
 *    JSON. GET com essas ações é recusado. Toda escrita roda dentro de comTrava (LockService).
 *  - chaveBot comparada em tempo constante (hash SHA-256 + XOR byte a byte).
 *  - Texto livre (apelido, nome...) é gravado como texto: valores que começam com
 *    = + - @ recebem um apóstrofo na frente, para nunca virarem fórmula.
 *  - Erro inesperado devolve mensagem genérica; o detalhe fica só no registro de
 *    execução do Apps Script (console.error), que só o dono vê.
 *  - "Hoje" e "agora" são calculados em America/Sao_Paulo explicitamente.
 *
 * As regras de horário vêm do agenda.js, colado como outro arquivo (objeto Agenda).
 */

var FUSO = 'America/Sao_Paulo';

// ===================================================================
// 1) CADASTRO — preencha e rode a função cadastrar() pelo editor.
//    Rodar de novo com o mesmo telefone ATUALIZA o cadastro, não duplica.
//    Depois de rodar, APAGUE a senha daqui.
// ===================================================================
var CADASTRO = {
  barbearia: {
    nome: 'Minha Barbearia',
    mensagem: 'Corte e barba com hora marcada',
    endereco: '',
    whatsapp: ''                           // número do bot, só informativo
  },
  barbeiro: {
    nome: 'Seu nome',
    telefone: '11999999999',               // usuário do login (DDD + número)
    senha: '',                             // preencha, rode cadastrar() e apague
    papel: 'dono',                         // 'dono' ou 'barbeiro'
    diasSemana: '2,3,4,5,6',               // 0 = domingo ... 6 = sábado
    inicio: '09:00', fim: '18:00', duracao: 30, intervalo: 0
  }
};

// ===================================================================
// 2) ESTRUTURA DAS ABAS
// ===================================================================
var ABAS = {
  Barbearias: ['id', 'nome', 'mensagem', 'endereco', 'whatsapp', 'ativo', 'criadoEm', 'atualizadoEm'],
  Barbeiros: ['id', 'barbeariaId', 'nome', 'telefone', 'senhaHash', 'sal', 'papel', 'diasSemana',
              'inicio', 'fim', 'duracao', 'intervalo', 'ativo', 'criadoEm', 'atualizadoEm'],
  Clientes: ['telefone', 'apelido', 'ativo', 'criadoEm', 'atualizadoEm'],
  Reservas: ['id', 'barbeiroId', 'telefone', 'apelido', 'data', 'hora', 'status', 'origem', 'criadoEm', 'atualizadoEm', 'canceladoPor'],
  Config: ['chave', 'valor', 'descricao']
};

var CONFIG_PADRAO = [
  ['horasLogin', '12', 'Horas que o login do barbeiro fica válido'],
  ['tentativasLogin', '5', 'Senhas erradas seguidas antes de bloquear'],
  ['minutosBloqueio', '15', 'Minutos de bloqueio depois das tentativas erradas'],
  ['chaveBot', '', 'Senha que o bot usa para remarcar/cancelar pelo cliente (gerada sozinha)']
];

// Ações que exigem a chave do bot. Só aceitas por POST.
var ACOES_DO_BOT = { contexto: true, minhasReservas: true, agendamentos: true, remarcar: true, cancelarCliente: true,
                     cancelarDono: true, reagendarDono: true, salvarConfigBarbeiro: true };
var LIMITE_CANCELADOS = 50;
var JA_TEM_HORARIO = 'Você já tem um horário marcado. Para trocar, é só remarcar.';

// Mensagens que podem ser devolvidas como estão (o resto vira erro genérico).
function ErroPublico(mensagem) { this.message = mensagem; this.publico = true; }

function cfgTexto(chave) {
  var linha = buscar('Config', 'chave', chave);
  return linha ? String(linha.valor) : '';
}

function cfg(chave) {
  var linha = buscar('Config', 'chave', chave);
  var padrao = CONFIG_PADRAO.filter(function (c) { return c[0] === chave; })[0];
  return Number(linha && linha.valor !== '' ? linha.valor : (padrao ? padrao[1] : 0));
}

// Cria as abas que faltarem, com os cabeçalhos. Pode rodar quantas vezes quiser.
function prepararPlanilha() {
  var pl = SpreadsheetApp.getActive();
  Object.keys(ABAS).forEach(function (nome) {
    var aba = pl.getSheetByName(nome) || pl.insertSheet(nome);
    aba.getRange(1, 1, aba.getMaxRows(), ABAS[nome].length).setNumberFormat('@'); // texto puro
    if (aba.getLastRow() === 0) aba.appendRow(ABAS[nome]);
    ABAS[nome].forEach(function (coluna) { garantirColuna(nome, coluna); }); // planilha antiga: colunas novas no fim
    aba.setFrozenRows(1);
  });
  CONFIG_PADRAO.forEach(function (c) {
    var valor = c[0] === 'chaveBot' ? (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '') : c[1];
    if (!buscar('Config', 'chave', c[0])) adicionar('Config', { chave: c[0], valor: valor, descricao: c[2] });
  });
}

function cadastrar() {
  prepararPlanilha();
  var c = CADASTRO, agora = carimbo();
  if (!c.barbeiro.senha || c.barbeiro.senha.length < 8) throw new Error('Preencha CADASTRO.barbeiro.senha (mínimo 8 caracteres).');

  // Barbearia: existe uma só. Se já houver uma linha, atualiza a primeira.
  var b = lerTabela('Barbearias')[0];
  var barbeariaId = b ? b.id : novoId('bb');
  salvarLinha('Barbearias', 'id', barbeariaId, {
    id: barbeariaId, nome: c.barbearia.nome, mensagem: c.barbearia.mensagem,
    endereco: c.barbearia.endereco, whatsapp: String(c.barbearia.whatsapp || ''),
    ativo: 'sim', criadoEm: b ? b.criadoEm : agora, atualizadoEm: agora
  });

  var tel = telNacional(c.barbeiro.telefone);
  var br = buscar('Barbeiros', 'telefone', tel);
  var sal = Utilities.getUuid();
  var barbeiroId = br ? br.id : novoId('br');
  salvarLinha('Barbeiros', 'id', barbeiroId, {
    id: barbeiroId, barbeariaId: barbeariaId, nome: c.barbeiro.nome, telefone: tel,
    senhaHash: hash(c.barbeiro.senha, sal), sal: sal, papel: c.barbeiro.papel,
    diasSemana: c.barbeiro.diasSemana, inicio: c.barbeiro.inicio, fim: c.barbeiro.fim,
    duracao: String(c.barbeiro.duracao), intervalo: String(c.barbeiro.intervalo),
    ativo: 'sim', criadoEm: br ? br.criadoEm : agora, atualizadoEm: agora
  });
  // A chave do bot NÃO é escrita no log: copie da aba Config, linha chaveBot.
  Logger.log('Pronto! Login do barbeiro: ' + tel + '. A chave do bot está na aba Config (linha chaveBot).');
}

// Troca a senha de um barbeiro já cadastrado. Edite os dois valores, rode e apague.
function definirSenha() {
  var telefone = '', novaSenha = '';
  if (!telefone || !novaSenha || novaSenha.length < 8) throw new Error('Preencha telefone e uma senha com 8+ caracteres.');
  var br = buscar('Barbeiros', 'telefone', telNacional(telefone));
  if (!br) throw new Error('Barbeiro não encontrado.');
  var sal = Utilities.getUuid();
  salvarLinha('Barbeiros', 'id', br.id, { senhaHash: hash(novaSenha, sal), sal: sal, atualizadoEm: carimbo() });
  Logger.log('Senha trocada para ' + br.nome);
}

// Gera uma chaveBot nova (use se a antiga vazou). Depois atualize CHAVE_BOT no .env do bot.
function trocarChaveBot() {
  prepararPlanilha();
  salvarLinha('Config', 'chave', 'chaveBot', { valor: (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '') });
  Logger.log('Chave nova gerada. Copie da aba Config (linha chaveBot) para o .env do bot.');
}

// ===================================================================
// 3) PEDIDOS QUE CHEGAM DO BOT E DAS PÁGINAS
// ===================================================================
function doGet(e) {
  var p = copiarParametros(e && e.parameter);
  if (ACOES_DO_BOT[p.acao]) return responder({ ok: false, erro: 'Use POST para esta ação.' });
  return responder(executar(p));
}

function doPost(e) {
  var p;
  try {
    p = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return responder({ ok: false, erro: 'JSON inválido.' });
  }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return responder({ ok: false, erro: 'Pedido inválido.' });
  return responder(executar(copiarParametros(p)));
}

// Só strings simples (e o objeto config de salvarHorario). O "b" residual vem junto e é ignorado.
// diasSemana (salvarConfigBarbeiro) pode vir como lista: até 8 itens, cada um virando texto curto
// (8 já basta para a validação recusar lista com mais de 7 dias).
function copiarParametros(origem) {
  var p = {};
  Object.keys(origem || {}).forEach(function (k) {
    var v = origem[k];
    if (k === 'config' && v && typeof v === 'object') p[k] = v;
    else if (k === 'diasSemana' && Array.isArray(v)) {
      p[k] = v.slice(0, 8).map(function (x) { return x !== null && typeof x !== 'object' ? String(x).slice(0, 10) : ''; });
    }
    else if (v !== null && v !== undefined && typeof v !== 'object') p[k] = String(v).slice(0, 200);
  });
  return p;
}

function executar(p) {
  memoria = {};
  try {
    switch (p.acao) {
      // ----- Público (bot, página do cliente) -----
      case 'barbearia':
        return dadosDaLoja();
      case 'livres': { // acao=livres&data=2026-12-04[&barbeiro=br01]
        exigirData(p.data);
        var equipe2 = barbeirosDe(barbearia().id).filter(function (x) { return !p.barbeiro || x.id === p.barbeiro; });
        return { ok: true, data: p.data, livres: Agenda.livresPorBarbeiro(equipe2, reservasAtivas(), p.data, agoraSP()) };
      }
      case 'reservar':
        return comTrava(function () { return reservar(p); });

      // ----- Bot (precisa da chaveBot da aba Config, só via POST) -----
      case 'minhasReservas':
        exigirChaveBot(p);
        return { ok: true, reservas: reservasPublicas(p) };
      case 'contexto': { // barbearia + minhasReservas numa execução só (uma ida ao Google por mensagem)
        exigirChaveBot(p);
        var ctx = dadosDaLoja();
        ctx.reservas = reservasPublicas(p);
        return ctx;
      }
      case 'agendamentos': // agenda do dono para o painel local: de, ate (yyyy-MM-dd) e status, todos opcionais
        exigirChaveBot(p);
        return { ok: true, agendamentos: agendamentos(p) };
      case 'cancelarCliente':
        exigirChaveBot(p);
        return comTrava(function () {
          var r = reservaDoCliente(p);
          salvarLinha('Reservas', 'id', r.id, { status: 'cancelado', atualizadoEm: carimbo() });
          return { ok: true };
        });
      case 'remarcar':
        exigirChaveBot(p);
        return comTrava(function () {
          var antiga = reservaDoCliente(p);
          var nova = reservar(p, antiga.id); // o horário antigo conta como livre durante a troca
          if (!nova.ok) return nova;
          salvarLinha('Reservas', 'id', antiga.id, { status: 'cancelado', atualizadoEm: carimbo() });
          return nova;
        });

      // ----- Painel local do dono (chaveBot, só via POST, sempre dentro da trava) -----
      case 'cancelarDono':
        exigirChaveBot(p);
        exigirIdReserva(p.id);
        return comTrava(function () { return cancelarDono(p.id); });
      case 'reagendarDono':
        exigirChaveBot(p);
        exigirIdReserva(p.id);
        exigirData(p.data);
        exigirHora(p.hora);
        return comTrava(function () { return reagendarDono(p.id, p.data, p.hora); });
      case 'salvarConfigBarbeiro': { // dias e horários de um barbeiro, editados no painel do dono
        exigirChaveBot(p);
        var nova = validarConfigBarbeiro(p);
        return comTrava(function () { return salvarConfigBarbeiro(p.barbeiroId, nova); });
      }

      // ----- Barbeiro (precisa de login) -----
      case 'login': return login(p.telefone, p.senha);
      case 'sair':
        if (p.token) PropertiesService.getScriptProperties().deleteProperty('sessao:' + p.token);
        return { ok: true };
      case 'painel': return painel(sessao(p.token));
      case 'salvarHorario': {
        var eu = sessao(p.token);
        var c = typeof p.config === 'string' ? JSON.parse(p.config) : p.config;
        if (!c || !Array.isArray(c.diasSemana) || !/^\d{2}:\d{2}$/.test(String(c.inicio)) || !/^\d{2}:\d{2}$/.test(String(c.fim)) ||
            !(Number(c.duracao) > 0) || !(Number(c.intervalo || 0) >= 0)) {
          throw new ErroPublico('Horário inválido.');
        }
        salvarLinha('Barbeiros', 'id', eu.id, {
          diasSemana: c.diasSemana.map(Number).filter(function (n) { return n >= 0 && n <= 6; }).join(','),
          inicio: c.inicio, fim: c.fim, duracao: String(Number(c.duracao)), intervalo: String(Number(c.intervalo || 0)),
          atualizadoEm: carimbo()
        });
        return { ok: true };
      }
      case 'salvarBarbearia': {
        var dono = sessao(p.token);
        if (dono.papel !== 'dono') throw new ErroPublico('Só o dono pode alterar a barbearia.');
        salvarLinha('Barbearias', 'id', dono.barbeariaId, {
          nome: String(p.nome || '').trim().slice(0, 80), mensagem: String(p.mensagem || '').trim().slice(0, 200),
          endereco: String(p.endereco || '').trim().slice(0, 200), atualizadoEm: carimbo()
        });
        return { ok: true };
      }
      case 'cancelar': {
        var quem = sessao(p.token);
        return comTrava(function () {
          var r = buscar('Reservas', 'id', p.id);
          if (!r) throw new ErroPublico('Agendamento não encontrado.');
          var dele = r.barbeiroId === quem.id;
          var daLoja = quem.papel === 'dono' && barbeirosDe(quem.barbeariaId, true).some(function (x) { return x.id === r.barbeiroId; });
          if (!dele && !daLoja) throw new ErroPublico('Esse agendamento não é seu.');
          salvarLinha('Reservas', 'id', r.id, { status: 'cancelado', atualizadoEm: carimbo() });
          return { ok: true };
        });
      }
    }
    return { ok: false, erro: 'Ação desconhecida.' };
  } catch (err) {
    if (err && err.publico) return { ok: false, erro: err.message };
    console.error('executar(' + p.acao + '): ' + (err && err.message));
    return { ok: false, erro: 'Erro interno na planilha.' };
  }
}

// Barbearia + equipe (com config) + horários ocupados: o que o bot precisa para montar a agenda.
function dadosDaLoja() {
  var loja = barbearia();
  var equipe = barbeirosDe(loja.id);
  var ids = equipe.map(function (x) { return x.id; });
  return {
    ok: true,
    barbearia: { nome: loja.nome, mensagem: loja.mensagem, endereco: loja.endereco, whatsapp: loja.whatsapp },
    barbeiros: equipe.map(function (x) { return { id: x.id, nome: x.nome, config: x.config }; }),
    ocupados: reservasAtivas().filter(function (r) { return ids.indexOf(r.barbeiroId) !== -1; })
                              .map(function (r) { return { barbeiroId: r.barbeiroId, data: r.data, hora: r.hora }; })
  };
}

// Reservas futuras do telefone, só com os campos que o bot usa.
function reservasPublicas(p) {
  return reservasDoCliente(p).map(function (r) {
    return { id: r.id, data: r.data, hora: r.hora, barbeiroId: r.barbeiroId, barbeiro: r.barbeiro, apelido: r.apelido };
  });
}

// Agenda completa para o painel do dono. status: confirmado (padrão), cancelado ou todos.
// Confirmado e todos: data e hora crescentes. Cancelado: data decrescente, no máximo 50.
function agendamentos(p) {
  var status = p.status || 'confirmado';
  if (status !== 'confirmado' && status !== 'cancelado' && status !== 'todos') throw new ErroPublico('Status inválido.');
  if (p.de) exigirData(p.de);
  if (p.ate) exigirData(p.ate);
  var nomes = {};
  barbeirosDe(barbearia().id, true).forEach(function (x) { nomes[x.id] = x.nome; });
  var base = status === 'confirmado' ? reservasAtivas()
    : lerTabela('Reservas').filter(function (r) { return status === 'todos' || r.status === 'cancelado'; });
  var lista = base.filter(function (r) { return (!p.de || r.data >= p.de) && (!p.ate || r.data <= p.ate); })
    .map(function (r) { return agendamentoPublico(r, nomes); })
    .sort(function (a, b) { return (a.data + a.hora).localeCompare(b.data + b.hora); });
  return status === 'cancelado' ? lista.reverse().slice(0, LIMITE_CANCELADOS) : lista;
}

// Uma linha da aba Reservas no formato da ação agendamentos (o painel usa o mesmo formato em tudo).
function agendamentoPublico(r, nomes) {
  return { id: r.id, data: r.data, hora: r.hora, apelido: r.apelido, telefone: r.telefone,
           barbeiro: nomes[r.barbeiroId] || '', barbeiroId: r.barbeiroId, origem: r.origem,
           status: r.status === 'cancelado' ? 'cancelado' : 'confirmado', criadoEm: r.criadoEm };
}

function nomesDaEquipe() {
  var nomes = {};
  barbeirosDe(barbearia().id, true).forEach(function (x) { nomes[x.id] = x.nome; });
  return nomes;
}

// Reserva confirmada pelo id (painel do dono). Inexistente ou já cancelada = erro público.
function reservaConfirmada(id) {
  var r = buscar('Reservas', 'id', id);
  if (!r) throw new ErroPublico('Agendamento não encontrado.');
  if (r.status === 'cancelado') throw new ErroPublico('Esse agendamento já foi cancelado.');
  return r;
}

// Chamada só dentro de comTrava. Devolve a reserva no formato de agendamentos.
function cancelarDono(id) {
  var r = reservaConfirmada(id);
  garantirColuna('Reservas', 'canceladoPor');
  salvarLinha('Reservas', 'id', r.id, { status: 'cancelado', atualizadoEm: carimbo(), canceladoPor: 'dono' });
  var nova = buscar('Reservas', 'id', r.id);
  return { ok: true, reserva: agendamentoPublico(nova, nomesDaEquipe()), barbearia: barbearia().nome };
}

// Chamada só dentro de comTrava. Mesmo id, barbeiro e cliente; muda só data e hora.
function reagendarDono(id, data, hora) {
  var r = reservaConfirmada(id);
  if (data < hojeSP()) throw new ErroPublico('Escolha uma data de hoje em diante.');
  if (r.data === data && r.hora === hora) throw new ErroPublico('Esse já é o horário do agendamento.');
  var equipe = barbeirosDe(barbearia().id);
  if (!equipe.some(function (x) { return x.id === r.barbeiroId; })) {
    throw new ErroPublico('O barbeiro deste agendamento não está ativo.');
  }
  // A própria reserva não ocupa o horário novo (ex.: adiantar meia hora no mesmo dia).
  var ocupados = reservasAtivas().filter(function (x) { return x.id !== r.id; });
  if (Agenda.escolherBarbeiro(equipe, ocupados, data, hora, r.barbeiroId, agoraSP()) !== r.barbeiroId) {
    throw new ErroPublico('Esse horário não está livre para o barbeiro.');
  }
  salvarLinha('Reservas', 'id', r.id, { data: data, hora: hora, atualizadoEm: carimbo() });
  var nova = buscar('Reservas', 'id', r.id);
  return { ok: true, reserva: agendamentoPublico(nova, nomesDaEquipe()), barbearia: barbearia().nome };
}

// Limites dos horários editados pelo painel do dono (o servidor local confere os mesmos).
var LIMITES_CONFIG = { duracaoMin: 5, duracaoMax: 240, intervaloMin: 0, intervaloMax: 60 };

// Inteiro sem sinal vindo do JSON (número ou texto de dígitos). Qualquer outra coisa = NaN.
function inteiro(v) {
  return /^\d{1,4}$/.test(String(v)) ? Number(v) : NaN;
}

// salvarConfigBarbeiro: confere tudo ANTES de pegar a trava. Devolve a config já normalizada.
function validarConfigBarbeiro(p) {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(String(p.barbeiroId || ''))) throw new ErroPublico('Barbeiro não encontrado.');
  var dias = p.diasSemana;
  if (typeof dias === 'string') dias = dias === '' ? [] : dias.split(',');
  if (!Array.isArray(dias) || dias.length === 0) throw new ErroPublico('Marque ao menos um dia.');
  var vistos = {};
  var lista = dias.map(function (d) {
    var n = inteiro(String(d).trim());
    if (!(n >= 0 && n <= 6) || vistos[n]) throw new ErroPublico('Dias da semana inválidos.');
    vistos[n] = true;
    return n;
  }).sort();
  var hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!hhmm.test(String(p.inicio))) throw new ErroPublico('Início inválido. Use HH:MM.');
  if (!hhmm.test(String(p.fim))) throw new ErroPublico('Fim inválido. Use HH:MM.');
  if (String(p.inicio) >= String(p.fim)) throw new ErroPublico('O fim precisa ser depois do início.');
  var duracao = inteiro(p.duracao), intervalo = inteiro(p.intervalo);
  if (!(duracao >= LIMITES_CONFIG.duracaoMin && duracao <= LIMITES_CONFIG.duracaoMax)) {
    throw new ErroPublico('Duração deve ser de 5 a 240 minutos.');
  }
  if (!(intervalo >= LIMITES_CONFIG.intervaloMin && intervalo <= LIMITES_CONFIG.intervaloMax)) {
    throw new ErroPublico('Intervalo deve ser de 0 a 60 minutos.');
  }
  return { diasSemana: lista, inicio: String(p.inicio), fim: String(p.fim), duracao: duracao, intervalo: intervalo };
}

// Chamada só dentro de comTrava. Só barbeiro desta barbearia (ativo ou não). Agendamentos já
// existentes não mudam: a config nova vale para as próximas ofertas de horário.
function salvarConfigBarbeiro(barbeiroId, c) {
  var br = barbeirosDe(barbearia().id, true).filter(function (x) { return x.id === barbeiroId; })[0];
  if (!br) throw new ErroPublico('Barbeiro não encontrado.');
  salvarLinha('Barbeiros', 'id', br.id, {
    diasSemana: c.diasSemana.join(','), inicio: c.inicio, fim: c.fim,
    duracao: String(c.duracao), intervalo: String(c.intervalo), atualizadoEm: carimbo()
  });
  var salvo = buscar('Barbeiros', 'id', br.id);
  return { ok: true, barbeiro: { id: salvo.id, nome: salvo.nome, config: configDe(salvo) } };
}

// ignorarId: na remarcação, a reserva antiga não bloqueia o novo horário.
function reservar(p, ignorarId) {
  exigirData(p.data);
  if (!/^\d{2}:\d{2}$/.test(String(p.hora))) throw new ErroPublico('Horário inválido.');
  var loja = barbearia();
  var equipe = barbeirosDe(loja.id);
  var telefone = telNacional(p.telefone);
  var apelido = limparTextoLivre(p.apelido, 30);
  var cliente = buscar('Clientes', 'telefone', telefone);
  if (cliente && cliente.ativo === 'não') return { ok: false, erro: 'Não foi possível agendar. Fale com a barbearia.' };
  // Um agendamento ativo por cliente (bot, site e simulador do painel). A remarcação
  // (ignorarId) troca o horário existente, então passa direto.
  if (!ignorarId && telefone.length >= 10) {
    var hoje = hojeSP();
    var jaTem = reservasAtivas().some(function (r) { return telNacional(r.telefone) === telefone && r.data >= hoje; });
    if (jaTem) throw new ErroPublico(JA_TEM_HORARIO);
  }

  var agora = agoraSP();
  var ocupados = reservasAtivas().filter(function (r) { return r.id !== ignorarId; });
  var barbeiroId = Agenda.escolherBarbeiro(equipe, ocupados, p.data, p.hora, p.barbeiro, agora);
  if (!barbeiroId) return { ok: false, erro: 'Esse horário não está mais disponível.' };
  var escolhido = equipe.filter(function (x) { return x.id === barbeiroId; })[0];

  var r = Agenda.reservar(escolhido.config, Agenda.reservasDe(ocupados, barbeiroId),
    { data: p.data, hora: p.hora, apelido: apelido, telefone: telefone }, agora);
  if (!r.ok) return r;

  var quando = carimbo();
  salvarLinha('Clientes', 'telefone', telefone, {
    telefone: telefone, apelido: r.reserva.apelido, ativo: cliente ? cliente.ativo : 'sim',
    criadoEm: cliente ? cliente.criadoEm : quando, atualizadoEm: quando
  });
  var origem = p.origem === 'whatsapp' || p.origem === 'painel' ? p.origem : 'site';
  var nova = { id: r.reserva.id, barbeiroId: barbeiroId, telefone: telefone, apelido: r.reserva.apelido,
               data: r.reserva.data, hora: r.reserva.hora, status: 'confirmado',
               origem: origem, criadoEm: quando, atualizadoEm: '' };
  adicionar('Reservas', nova);
  return { ok: true, reserva: { id: nova.id, data: nova.data, hora: nova.hora, apelido: nova.apelido,
                                barbeiroId: barbeiroId, barbeiro: escolhido.nome } };
}

function exigirIdReserva(id) {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(String(id || ''))) throw new ErroPublico('Agendamento inválido.');
}

function exigirHora(hora) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(hora))) throw new ErroPublico('Horário inválido.');
}

// Comparação da chave em tempo constante: compara os hashes byte a byte, sem sair no primeiro erro.
function exigirChaveBot(p) {
  var chave = cfgTexto('chaveBot');
  if (!chave || chave.length < 16 || !iguaisTempoConstante(String(p.chave || ''), chave)) {
    throw new ErroPublico('Chave do bot inválida.');
  }
}

function iguaisTempoConstante(a, b) {
  var ha = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, a, Utilities.Charset.UTF_8);
  var hb = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, b, Utilities.Charset.UTF_8);
  var diferenca = ha.length ^ hb.length;
  for (var i = 0; i < ha.length && i < hb.length; i++) diferenca |= (ha[i] ^ hb[i]);
  return diferenca === 0;
}

// Próximos agendamentos confirmados de um telefone.
function reservasDoCliente(p) {
  var tel = telNacional(p.telefone);
  if (tel.length < 10) throw new ErroPublico('Telefone inválido. Use DDD + número.');
  var nomes = {};
  barbeirosDe(barbearia().id, true).forEach(function (x) { nomes[x.id] = x.nome; });
  var hoje = hojeSP();
  return reservasAtivas().filter(function (r) { return telNacional(r.telefone) === tel && nomes[r.barbeiroId] && r.data >= hoje; })
    .map(function (r) { r.barbeiro = nomes[r.barbeiroId]; return r; })
    .sort(function (a, b) { return (a.data + a.hora).localeCompare(b.data + b.hora); });
}

function reservaDoCliente(p) {
  var r = reservasDoCliente(p).filter(function (x) { return x.id === p.id; })[0];
  if (!r) throw new ErroPublico('Não encontrei esse agendamento.');
  return r;
}

// ===================================================================
// 4) LOGIN DO BARBEIRO
// ===================================================================
function hash(senha, sal) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, sal + ':' + senha, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function login(telefone, senha) {
  var tel = telNacional(telefone);
  var cache = CacheService.getScriptCache(), chaveErros = 'erros:' + tel;
  var erros = Number(cache.get(chaveErros) || 0), bloqueio = cfg('minutosBloqueio');
  if (erros >= cfg('tentativasLogin')) return { ok: false, erro: 'Muitas tentativas. Tente de novo em ' + bloqueio + ' minutos.' };

  var br = buscar('Barbeiros', 'telefone', tel);
  if (!br || br.ativo === 'não' || !iguaisTempoConstante(hash(String(senha || ''), br.sal), br.senhaHash)) {
    cache.put(chaveErros, String(erros + 1), bloqueio * 60);
    return { ok: false, erro: 'Telefone ou senha incorretos.' };
  }
  cache.remove(chaveErros);
  var token = Utilities.getUuid() + Utilities.getUuid();
  var props = PropertiesService.getScriptProperties();
  limparSessoes(props);
  props.setProperty('sessao:' + token, JSON.stringify({ id: br.id, expira: Date.now() + cfg('horasLogin') * 3600000 }));
  return { ok: true, token: token };
}

function sessao(token) {
  var bruto = token && PropertiesService.getScriptProperties().getProperty('sessao:' + token);
  var s = null;
  try { s = bruto ? JSON.parse(bruto) : null; } catch (e) { s = null; }
  var br = s && s.expira > Date.now() && buscar('Barbeiros', 'id', s.id);
  if (!br || br.ativo === 'não') throw new ErroPublico('SESSAO_EXPIRADA');
  return br;
}

function limparSessoes(props) {
  var todas = props.getProperties(), agora = Date.now();
  Object.keys(todas).forEach(function (k) {
    if (k.indexOf('sessao:') === 0) {
      try { if (JSON.parse(todas[k]).expira < agora) props.deleteProperty(k); } catch (e) { props.deleteProperty(k); }
    }
  });
}

function painel(eu) {
  var loja = buscar('Barbearias', 'id', eu.barbeariaId) || {};
  var equipe = eu.papel === 'dono' ? barbeirosDe(eu.barbeariaId, true) : [];
  var hoje = hojeSP();
  return {
    ok: true,
    eu: { nome: eu.nome, papel: eu.papel, config: configDe(eu) },
    barbearia: { nome: loja.nome, mensagem: loja.mensagem, endereco: loja.endereco, whatsapp: loja.whatsapp },
    equipe: equipe.map(function (x) { return { nome: x.nome, telefone: x.telefone, ativo: x.ativo }; }),
    reservas: reservasAtivas().filter(function (r) { return r.barbeiroId === eu.id && r.data >= hoje; })
      .map(function (r) { return { id: r.id, data: r.data, hora: r.hora, apelido: r.apelido, telefone: r.telefone }; })
  };
}

// ===================================================================
// 5) LEITURA E ESCRITA NA PLANILHA (genérico, por nome de coluna)
// ===================================================================
function aba(nome) {
  var a = SpreadsheetApp.getActive().getSheetByName(nome);
  if (!a) throw new Error('Aba "' + nome + '" não encontrada. Rode prepararPlanilha().');
  return a;
}

function texto(v, formato) {
  if (v instanceof Date) return Utilities.formatDate(v, FUSO, formato);
  return String(v).replace(/^'/, '').trim();
}

var memoria = {};

function lerTabela(nome) {
  if (memoria[nome]) return memoria[nome];
  var valores = aba(nome).getDataRange().getValues();
  var cab = valores[0].map(String);
  var linhas = valores.slice(1).filter(function (l) { return String(l[0]) !== ''; }).map(function (l) {
    var o = {};
    cab.forEach(function (c, i) {
      o[c] = texto(l[i], c === 'data' ? 'yyyy-MM-dd' : /^(hora|inicio|fim)$/.test(c) ? 'HH:mm' : 'yyyy-MM-dd HH:mm');
    });
    return o;
  });
  return (memoria[nome] = linhas);
}

function buscar(nome, coluna, valor) {
  return lerTabela(nome).filter(function (o) { return String(o[coluna]) === String(valor); })[0] || null;
}

// Nunca deixa um texto virar fórmula: =, +, -, @ (e tab/CR) no começo ganham apóstrofo.
function celula(v) {
  if (v === undefined || v === null) return '';
  var s = String(v);
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}

function adicionar(nome, obj) {
  delete memoria[nome];
  var a = aba(nome);
  var cab = a.getRange(1, 1, 1, a.getLastColumn()).getValues()[0];
  a.appendRow(cab.map(function (c) { return celula(obj[c]); }));
  var ultima = a.getLastRow();
  a.getRange(ultima, 1, 1, cab.length).setNumberFormat('@');
}

// Coluna nova numa aba que já existia (ex.: canceladoPor): acrescenta o cabeçalho no fim.
function garantirColuna(nome, coluna) {
  var a = aba(nome);
  var ultima = a.getLastColumn();
  var cab = ultima ? a.getRange(1, 1, 1, ultima).getValues()[0].map(String) : [];
  if (cab.indexOf(coluna) !== -1) return;
  a.getRange(1, cab.length + 1).setNumberFormat('@').setValue(coluna);
  delete memoria[nome];
}

function salvarLinha(nome, coluna, valor, campos) {
  delete memoria[nome];
  var a = aba(nome), valores = a.getDataRange().getValues(), cab = valores[0].map(String);
  var col = cab.indexOf(coluna);
  for (var i = 1; i < valores.length; i++) {
    if (texto(valores[i][col], 'yyyy-MM-dd HH:mm') === String(valor)) {
      Object.keys(campos).forEach(function (k) {
        var j = cab.indexOf(k);
        if (j !== -1) a.getRange(i + 1, j + 1).setNumberFormat('@').setValue(celula(campos[k]));
      });
      return;
    }
  }
  adicionar(nome, campos);
}

// ===================================================================
// 6) UTILIDADES
// ===================================================================
function configDe(br) {
  return {
    diasSemana: String(br.diasSemana || '').split(',').filter(function (s) { return s.trim() !== ''; }).map(Number),
    inicio: br.inicio, fim: br.fim, duracao: Number(br.duracao), intervalo: Number(br.intervalo || 0)
  };
}

// A única barbearia. É aqui que o "uma loja só" vive: exatamente UMA linha ativa.
function barbearia() {
  var lojas = lerTabela('Barbearias').filter(function (x) { return x.ativo !== 'não'; });
  if (lojas.length === 0) throw new ErroPublico('Nenhuma barbearia ativa. Rode cadastrar() no Apps Script.');
  if (lojas.length > 1) throw new ErroPublico('Há mais de uma barbearia ativa na aba Barbearias. Deixe só uma com ativo = sim.');
  return lojas[0];
}

function barbeirosDe(barbeariaId, incluirInativos) {
  return lerTabela('Barbeiros').filter(function (x) {
    return x.barbeariaId === barbeariaId && (incluirInativos || x.ativo !== 'não');
  }).map(function (x) { x.config = configDe(x); return x; });
}

function reservasAtivas() {
  return lerTabela('Reservas').filter(function (r) { return r.status !== 'cancelado'; });
}

// Só os dígitos do número nacional (tira o 55 do começo, se vier).
function telNacional(tel) {
  var d = String(tel || '').replace(/\D/g, '');
  if (d.length > 11 && d.indexOf('55') === 0) d = d.slice(2);
  return d.slice(0, 13);
}

function limparTextoLivre(v, max) {
  return String(v || '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/^[=+\-@'\s]+/, '').trim().slice(0, max);
}

function exigirData(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso))) throw new ErroPublico('Data inválida.');
  var p = String(iso).split('-').map(Number), d = new Date(p[0], p[1] - 1, p[2]);
  if (d.getFullYear() !== p[0] || d.getMonth() !== p[1] - 1 || d.getDate() !== p[2]) throw new ErroPublico('Data inválida.');
}

// "Agora" em São Paulo, como Date cujos campos locais são a hora de parede de SP.
function agoraSP() {
  var p = Utilities.formatDate(new Date(), FUSO, 'yyyy-MM-dd-HH-mm-ss').split('-').map(Number);
  return new Date(p[0], p[1] - 1, p[2], p[3], p[4], p[5]);
}

function hojeSP() { return Utilities.formatDate(new Date(), FUSO, 'yyyy-MM-dd'); }
function novoId(prefixo) { return prefixo + Utilities.getUuid().slice(0, 8); }
function carimbo() { return Utilities.formatDate(new Date(), FUSO, 'yyyy-MM-dd HH:mm'); }

function comTrava(fn) {
  var trava = LockService.getScriptLock();
  if (!trava.tryLock(10000)) return { ok: false, erro: 'A agenda está ocupada. Tente de novo.' };
  try { return fn(); } finally { trava.releaseLock(); }
}

function responder(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
