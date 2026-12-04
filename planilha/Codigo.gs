/*
 * Codigo.gs — roda dentro da planilha do Google (Extensões > Apps Script).
 * Transforma a planilha num pequeno "servidor" para várias barbearias.
 * A página do cliente, a página do barbeiro e, depois, o bot de WhatsApp
 * usam a mesma URL.
 *
 * As regras de horário NÃO estão aqui: vêm do agenda.js, colado como
 * outro arquivo neste mesmo projeto do Apps Script (objeto Agenda).
 */

// ===================================================================
// 1) CADASTRO — preencha e rode a função cadastrar() pelo editor.
//    Pode rodar de novo para incluir outra barbearia ou outro barbeiro:
//    o que já existe (mesmo slug / mesmo telefone) é atualizado, não duplicado.
// ===================================================================
var CADASTRO = {
  barbearia: {
    slug: 'minha-barbearia',               // vai no link: index.html?b=minha-barbearia
    nome: 'Minha Barbearia',
    mensagem: 'Corte e barba com hora marcada',
    endereco: ''
  },
  barbeiro: {
    nome: 'Seu nome',
    telefone: '11999999999',               // usuário do login (DDD + número)
    senha: 'troque-esta-senha',            // fica guardada embaralhada; apague daqui depois de rodar
    papel: 'dono',                         // 'dono' ou 'barbeiro'
    diasSemana: '2,3,4,5,6',               // 0 = domingo ... 6 = sábado
    inicio: '09:00', fim: '18:00', duracao: 30, intervalo: 0
  }
};

// ===================================================================
// 2) ESTRUTURA DAS ABAS
// ===================================================================
var ABAS = {
  Barbearias: ['id', 'slug', 'nome', 'mensagem', 'endereco', 'ativo', 'criadoEm', 'atualizadoEm'],
  Barbeiros: ['id', 'barbeariaId', 'nome', 'telefone', 'senhaHash', 'sal', 'papel', 'diasSemana',
              'inicio', 'fim', 'duracao', 'intervalo', 'ativo', 'criadoEm', 'atualizadoEm'],
  Clientes: ['telefone', 'apelido', 'ativo', 'criadoEm', 'atualizadoEm'],
  Reservas: ['id', 'barbeiroId', 'telefone', 'apelido', 'data', 'hora', 'status', 'origem', 'criadoEm', 'atualizadoEm'],
  Config: ['chave', 'valor', 'descricao']
};
// Regras gerais do sistema (valem para todas as barbearias). Ficam na aba Config;
// estes são só os valores iniciais, usados se a linha não existir lá.
var CONFIG_PADRAO = [
  ['horasLogin', '12', 'Horas que o login do barbeiro fica válido'],
  ['tentativasLogin', '5', 'Senhas erradas seguidas antes de bloquear'],
  ['minutosBloqueio', '15', 'Minutos de bloqueio depois das tentativas erradas'],
  ['chaveBot', '', 'Senha que o bot usa para remarcar/cancelar pelo cliente (gerada sozinha)']
];

// Mesma coisa que cfg(), mas devolve texto.
function cfgTexto(chave) {
  var linha = buscar('Config', 'chave', chave);
  return linha ? String(linha.valor) : '';
}

function cfg(chave) {
  var linha = buscar('Config', 'chave', chave);
  var padrao = CONFIG_PADRAO.filter(function (c) { return c[0] === chave; })[0];
  return Number(linha && linha.valor !== '' ? linha.valor : padrao[1]);
}

// Cria as abas que faltarem, com os cabeçalhos. Pode rodar quantas vezes quiser.
function prepararPlanilha() {
  var pl = SpreadsheetApp.getActive();
  Object.keys(ABAS).forEach(function (nome) {
    var aba = pl.getSheetByName(nome) || pl.insertSheet(nome);
    aba.getRange(1, 1, aba.getMaxRows(), ABAS[nome].length).setNumberFormat('@'); // texto puro
    if (aba.getLastRow() === 0) aba.appendRow(ABAS[nome]);
    aba.setFrozenRows(1);
  });
  // Coloca na aba Config as regras que ainda não estiverem lá.
  CONFIG_PADRAO.forEach(function (c) {
    var valor = c[0] === 'chaveBot' ? Utilities.getUuid().replace(/-/g, '') : c[1];
    if (!buscar('Config', 'chave', c[0])) adicionar('Config', { chave: c[0], valor: valor, descricao: c[2] });
  });
}

function cadastrar() {
  prepararPlanilha();
  var c = CADASTRO, agora = carimbo();
  c.barbearia.slug = String(c.barbearia.slug).trim().toLowerCase();
  var b = buscar('Barbearias', 'slug', c.barbearia.slug);
  var barbeariaId = b ? b.id : novoId('bb');
  salvarLinha('Barbearias', 'id', barbeariaId, {
    id: barbeariaId, slug: c.barbearia.slug, nome: c.barbearia.nome, mensagem: c.barbearia.mensagem,
    endereco: c.barbearia.endereco, ativo: 'sim', criadoEm: b ? b.criadoEm : agora, atualizadoEm: agora
  });

  var tel = Agenda.limparTelefone(c.barbeiro.telefone);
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
  Logger.log('Pronto! Link do cliente: index.html?b=' + c.barbearia.slug + ' · login: ' + tel);
}

// Troca a senha de um barbeiro já cadastrado. Edite os dois valores e rode.
function definirSenha() {
  var telefone = '11999999999', novaSenha = 'nova-senha';
  var br = buscar('Barbeiros', 'telefone', Agenda.limparTelefone(telefone));
  if (!br) throw new Error('Barbeiro não encontrado.');
  var sal = Utilities.getUuid();
  salvarLinha('Barbeiros', 'id', br.id, { senhaHash: hash(novaSenha, sal), sal: sal, atualizadoEm: carimbo() });
  Logger.log('Senha trocada para ' + br.nome);
}

// ===================================================================
// 3) PEDIDOS QUE CHEGAM DAS PÁGINAS E DO BOT
// ===================================================================
function doGet(e) { return responder(executar(e.parameter || {})); }
function doPost(e) { return responder(executar(JSON.parse(e.postData.contents || '{}'))); }

function executar(p) {
  memoria = {};
  try {
    switch (p.acao) {
      // ----- Público (cliente e bot) -----
      case 'barbearia': {
        var loja = barbeariaPorSlug(p.b);
        var equipe = barbeirosDe(loja.id);
        var ids = equipe.map(function (x) { return x.id; });
        return {
          ok: true,
          barbearia: { nome: loja.nome, mensagem: loja.mensagem, endereco: loja.endereco },
          barbeiros: equipe.map(function (x) { return { id: x.id, nome: x.nome, config: x.config }; }),
          ocupados: reservasAtivas().filter(function (r) { return ids.indexOf(r.barbeiroId) !== -1; })
                                    .map(function (r) { return { barbeiroId: r.barbeiroId, data: r.data, hora: r.hora }; })
        };
      }
      case 'livres': { // para o bot: ?acao=livres&b=slug&data=2026-12-04[&barbeiro=br01]
        var equipe2 = barbeirosDe(barbeariaPorSlug(p.b).id).filter(function (x) { return !p.barbeiro || x.id === p.barbeiro; });
        return { ok: true, data: p.data, livres: Agenda.livresPorBarbeiro(equipe2, reservasAtivas(), p.data) };
      }
      case 'reservar':
        return comTrava(function () { return reservar(p); });

      // ----- Bot (precisa da chaveBot da aba Config) -----
      case 'minhasReservas':
        exigirChaveBot(p);
        return { ok: true, reservas: reservasDoCliente(p).map(function (r) {
          return { id: r.id, data: r.data, hora: r.hora, barbeiroId: r.barbeiroId, barbeiro: r.barbeiro, apelido: r.apelido };
        }) };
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

      // ----- Barbeiro (precisa de login) -----
      case 'login': return login(p.telefone, p.senha);
      case 'sair': PropertiesService.getScriptProperties().deleteProperty('sessao:' + p.token); return { ok: true };
      case 'painel': return painel(sessao(p.token));
      case 'salvarHorario': {
        var eu = sessao(p.token), c = typeof p.config === 'string' ? JSON.parse(p.config) : p.config;
        salvarLinha('Barbeiros', 'id', eu.id, {
          diasSemana: c.diasSemana.join(','), inicio: c.inicio, fim: c.fim,
          duracao: String(c.duracao), intervalo: String(c.intervalo), atualizadoEm: carimbo()
        });
        return { ok: true };
      }
      case 'salvarBarbearia': {
        var dono = sessao(p.token);
        if (dono.papel !== 'dono') throw new Error('Só o dono pode alterar a barbearia.');
        salvarLinha('Barbearias', 'id', dono.barbeariaId, {
          nome: String(p.nome || '').trim(), mensagem: String(p.mensagem || '').trim(),
          endereco: String(p.endereco || '').trim(), atualizadoEm: carimbo()
        });
        return { ok: true };
      }
      case 'cancelar': {
        var quem = sessao(p.token);
        return comTrava(function () {
          var r = buscar('Reservas', 'id', p.id);
          if (!r) throw new Error('Agendamento não encontrado.');
          var dele = r.barbeiroId === quem.id;
          var daLoja = quem.papel === 'dono' && barbeirosDe(quem.barbeariaId, true).some(function (x) { return x.id === r.barbeiroId; });
          if (!dele && !daLoja) throw new Error('Esse agendamento não é seu.');
          salvarLinha('Reservas', 'id', r.id, { status: 'cancelado', atualizadoEm: carimbo() });
          return { ok: true };
        });
      }
    }
    return { ok: false, erro: 'Ação desconhecida.' };
  } catch (err) {
    return { ok: false, erro: err.message };
  }
}

// ignorarId: na remarcação, a reserva antiga não bloqueia o novo horário.
function reservar(p, ignorarId) {
  var loja = barbeariaPorSlug(p.b);
  var equipe = barbeirosDe(loja.id);
  var telefone = Agenda.limparTelefone(p.telefone);
  var cliente = buscar('Clientes', 'telefone', telefone);
  if (cliente && cliente.ativo === 'não') return { ok: false, erro: 'Não foi possível agendar. Fale com a barbearia.' };

  var ocupados = reservasAtivas().filter(function (r) { return r.id !== ignorarId; });
  var barbeiroId = Agenda.escolherBarbeiro(equipe, ocupados, p.data, p.hora, p.barbeiro);
  if (!barbeiroId) return { ok: false, erro: 'Esse horário não está mais disponível.' };
  var escolhido = equipe.filter(function (x) { return x.id === barbeiroId; })[0];

  // Reaproveita a validação de apelido/telefone/horário do agenda.js
  var r = Agenda.reservar(escolhido.config, Agenda.reservasDe(ocupados, barbeiroId), p);
  if (!r.ok) return r;

  var agora = carimbo();
  salvarLinha('Clientes', 'telefone', telefone, {
    telefone: telefone, apelido: r.reserva.apelido, ativo: cliente ? cliente.ativo : 'sim',
    criadoEm: cliente ? cliente.criadoEm : agora, atualizadoEm: agora
  });
  var nova = { id: r.reserva.id, barbeiroId: barbeiroId, telefone: telefone, apelido: r.reserva.apelido,
               data: r.reserva.data, hora: r.reserva.hora, status: 'confirmado',
               origem: p.origem === 'whatsapp' ? 'whatsapp' : 'site', criadoEm: agora, atualizadoEm: '' };
  adicionar('Reservas', nova);
  return { ok: true, reserva: { id: nova.id, data: nova.data, hora: nova.hora, apelido: nova.apelido,
                                barbeiroId: barbeiroId, barbeiro: escolhido.nome } };
}

function exigirChaveBot(p) {
  var chave = cfgTexto('chaveBot');
  if (!chave || String(p.chave) !== chave) throw new Error('Chave do bot inválida.');
}

// Próximos agendamentos confirmados de um telefone, nesta barbearia.
function reservasDoCliente(p) {
  var equipe = barbeirosDe(barbeariaPorSlug(p.b).id, true);
  var nomes = {};
  equipe.forEach(function (x) { nomes[x.id] = x.nome; });
  var tel = Agenda.limparTelefone(p.telefone), hoje = Agenda.dataISO(new Date());
  return reservasAtivas().filter(function (r) { return r.telefone === tel && nomes[r.barbeiroId] && r.data >= hoje; })
    .map(function (r) { r.barbeiro = nomes[r.barbeiroId]; return r; })
    .sort(function (a, b) { return (a.data + a.hora).localeCompare(b.data + b.hora); });
}

function reservaDoCliente(p) {
  var r = reservasDoCliente(p).filter(function (x) { return x.id === p.id; })[0];
  if (!r) throw new Error('Não encontrei esse agendamento.');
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
  var tel = Agenda.limparTelefone(telefone);
  var cache = CacheService.getScriptCache(), chaveErros = 'erros:' + tel;
  var erros = Number(cache.get(chaveErros) || 0), bloqueio = cfg('minutosBloqueio');
  if (erros >= cfg('tentativasLogin')) return { ok: false, erro: 'Muitas tentativas. Tente de novo em ' + bloqueio + ' minutos.' };

  var br = buscar('Barbeiros', 'telefone', tel);
  if (!br || br.ativo === 'não' || hash(String(senha || ''), br.sal) !== br.senhaHash) {
    cache.put(chaveErros, String(erros + 1), bloqueio * 60);
    return { ok: false, erro: 'Telefone ou senha incorretos.' };
  }
  cache.remove(chaveErros);
  // O login fica nas "Propriedades do script" (o cache do Google só guarda por até 6 h).
  var token = Utilities.getUuid();
  var props = PropertiesService.getScriptProperties();
  limparSessoes(props);
  props.setProperty('sessao:' + token, JSON.stringify({ id: br.id, expira: Date.now() + cfg('horasLogin') * 3600000 }));
  return { ok: true, token: token };
}

function sessao(token) {
  var bruto = token && PropertiesService.getScriptProperties().getProperty('sessao:' + token);
  var s = bruto ? JSON.parse(bruto) : null;
  var br = s && s.expira > Date.now() && buscar('Barbeiros', 'id', s.id);
  if (!br || br.ativo === 'não') throw new Error('SESSAO_EXPIRADA');
  return br;
}

// Apaga logins vencidos para não acumular.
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
  var hoje = Agenda.dataISO(new Date());
  return {
    ok: true,
    eu: { nome: eu.nome, papel: eu.papel, config: configDe(eu) },
    barbearia: { nome: loja.nome, mensagem: loja.mensagem, endereco: loja.endereco, slug: loja.slug },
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
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), formato);
  return String(v).trim();
}

// Cada aba é lida no máximo uma vez por pedido (deixa as respostas mais rápidas).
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

function adicionar(nome, obj) {
  delete memoria[nome];
  var cab = aba(nome).getRange(1, 1, 1, aba(nome).getLastColumn()).getValues()[0];
  aba(nome).appendRow(cab.map(function (c) { return obj[c] === undefined ? '' : obj[c]; }));
}

// Atualiza os campos informados da linha com coluna = valor; se não existir, cria.
function salvarLinha(nome, coluna, valor, campos) {
  delete memoria[nome];
  var a = aba(nome), valores = a.getDataRange().getValues(), cab = valores[0].map(String);
  var col = cab.indexOf(coluna);
  for (var i = 1; i < valores.length; i++) {
    if (String(valores[i][col]) === String(valor)) {
      Object.keys(campos).forEach(function (k) {
        var j = cab.indexOf(k);
        if (j !== -1) a.getRange(i + 1, j + 1).setValue(campos[k]);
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

function barbeariaPorSlug(slug) {
  var loja = slug && buscar('Barbearias', 'slug', String(slug).trim().toLowerCase());
  if (!loja || loja.ativo === 'não') throw new Error('Agenda não encontrada. Peça o link para a sua barbearia.');
  return loja;
}

// Barbeiros de uma barbearia, já com a config pronta para o agenda.js.
function barbeirosDe(barbeariaId, incluirInativos) {
  return lerTabela('Barbeiros').filter(function (x) {
    return x.barbeariaId === barbeariaId && (incluirInativos || x.ativo !== 'não');
  }).map(function (x) { x.config = configDe(x); return x; });
}

function reservasAtivas() {
  return lerTabela('Reservas').filter(function (r) { return r.status !== 'cancelado'; });
}

function novoId(prefixo) { return prefixo + Utilities.getUuid().slice(0, 8); }
function carimbo() { return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm'); }

// Impede que dois clientes peguem o mesmo horário ao mesmo tempo.
function comTrava(fn) {
  var trava = LockService.getScriptLock();
  trava.waitLock(10000);
  try { return fn(); } finally { trava.releaseLock(); }
}

function responder(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
