/*
 * bot.js — o "cérebro" da conversa do WhatsApp, sem saber de onde vêm as mensagens.
 * Recebe o texto do cliente + o estado da conversa + os dados da barbearia
 * e devolve as respostas, o novo estado e, se for o caso, uma ação para a planilha
 * (reservar, remarcar ou cancelar).
 *
 * O mesmo arquivo serve para o simulador do painel e para o WhatsApp de verdade.
 * As regras de horário vêm do agenda.js.
 *
 * Segurança: o texto do cliente nunca é executado, aberto como URL nem
 * interpretado como comando. Só é comparado com padrões fixos. O único texto
 * livre que é guardado (o apelido) passa por limparApelido(), que impede
 * fórmula de planilha (=, +, -, @) e caracteres de controle.
 */
(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica(require('./agenda'));
  else raiz.Bot = fabrica(raiz.Agenda);
})(typeof self !== 'undefined' ? self : this, function (Agenda) {
  'use strict';

  var MAX_DIAS = 6;
  var SIM = /^(1|s|sim|quero|claro|pode|pode ser|bora|ok|isso|confirmo|confirmar|com certeza|por favor)\b/;
  var NAO = /^(n|nao|agora nao|depois|deixa|nao quero|nao obrigado)\b/;
  // Mesma frase da trava do reservar() no Codigo.gs (um agendamento ativo por cliente).
  var JA_TEM_HORARIO = 'Você já tem um horário marcado. Para trocar, é só remarcar.';

  // ---------- Utilidades de texto ----------
  function normalizar(t) {
    return String(t || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[!.?,;]+$/g, '');
  }
  function lista(opcoes) { return opcoes.map(function (o, i) { return (i + 1) + ' - ' + o; }).join('\n'); }
  function pergunta(titulo, opcoes, voltar) {
    return titulo + '\n\n' + lista(opcoes) + (voltar ? '\n\n0 - Voltar' : '');
  }
  // Apelido seguro para gravar na planilha e mostrar no painel.
  function limparApelido(texto) {
    var t = String(texto || '')
      .normalize('NFC')
      .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '')
      .replace(/[<>`"\\]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[=+\-@'|\s]+/, '')
      .trim();
    return Array.from(t).slice(0, 30).join('').trim();
  }

  function rotuloDia(iso) { return Agenda.descreverData(iso); }
  function quando(r) { return '*' + rotuloDia(r.data) + ' às ' + r.hora + '*'; }

  // Número da opção ("2", "2)", "opção 2"). -1 se não for.
  function numeroOpcao(t, total) {
    if (!/^\D{0,8}\d{1,2}\D{0,2}$/.test(t)) return -1;
    var n = parseInt(t.replace(/\D/g, ''), 10);
    return n >= 1 && n <= total ? n - 1 : -1;
  }

  // "10", "10h", "10h30", "10:30", "as 10 horas" → "10:00" / "10:30"
  function lerHora(t) {
    var m = t.match(/(\d{1,2})\s*(?:h|:|horas?)?\s*(\d{2})?/);
    if (!m) return null;
    var h = Number(m[1]), min = m[2] ? Number(m[2]) : 0;
    if (h > 23 || min > 59) return null;
    return (h < 10 ? '0' : '') + h + ':' + (min < 10 ? '0' : '') + min;
  }

  // "hoje", "amanhã", "sexta", "05/12", "dia 5" → data ISO que esteja nas opções
  function lerDia(t, dias, agora) {
    agora = agora || new Date();
    var hoje = Agenda.dataISO(agora);
    var amanha = Agenda.dataISO(new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() + 1));
    if (/\bhoje\b/.test(t)) return dias.indexOf(hoje) !== -1 ? hoje : null;
    if (/\bamanha\b/.test(t)) return dias.indexOf(amanha) !== -1 ? amanha : null;
    var m = t.match(/(\d{1,2})(?:\/(\d{1,2}))?/);
    for (var i = 0; i < dias.length; i++) {
      var r = normalizar(rotuloDia(dias[i]));                 // "sexta, 04/12"
      if (t.length >= 3 && /[a-z]/.test(t) && r.indexOf(t.replace(/^(na|no|dia)\s+/, '').slice(0, 3)) === 0) return dias[i];
      var d = dias[i].split('-');
      if (m && Number(m[1]) === Number(d[2]) && (!m[2] || Number(m[2]) === Number(d[1]))) return dias[i];
    }
    return null;
  }

  // ---------- Dados da barbearia ----------
  function equipe(loja, estado) {
    return loja.barbeiros.filter(function (b) { return !estado.barbeiroId || estado.barbeiroId === 'qualquer' || b.id === estado.barbeiroId; });
  }

  // Horários livres de um dia. Na remarcação o horário atual do cliente continua
  // contando como ocupado: oferecer o mesmo horário não troca nada.
  function livresNoDia(loja, estado, data, agora) {
    return Object.keys(Agenda.livresPorBarbeiro(equipe(loja, estado), loja.ocupados, data, agora));
  }

  function diasComHorario(loja, estado, agora) {
    return Agenda.proximosDiasVarios(equipe(loja, estado), 14, agora).filter(function (d) {
      return livresNoDia(loja, estado, d, agora).length > 0;
    }).slice(0, MAX_DIAS);
  }

  function esquecerTroca(estado) {
    estado.acao = null; estado.modo = null; estado.reservaAlvo = null; estado.barbeiroId = null;
  }

  // Algum barbeiro está no horário de atendimento agora?
  function abertaAgora(loja, agora) {
    agora = agora || new Date();
    var min = agora.getHours() * 60 + agora.getMinutes();
    var hhmm = function (x) { var p = x.split(':'); return +p[0] * 60 + +p[1]; };
    return loja.barbeiros.some(function (b) {
      return b.config.diasSemana.indexOf(agora.getDay()) !== -1 && hhmm(b.config.inicio) <= min && min < hhmm(b.config.fim);
    });
  }

  // ---------- Perguntas de cada etapa ----------
  function menu(estado, loja, ctx, extra) {
    estado.etapa = 'menu';
    var minhas = ctx.minhas || [];
    var temHorario = diasComHorario(loja, {}, ctx.agora).length > 0;
    var msgs = extra ? [extra] : [];
    if (minhas.length) {
      var r = minhas[0];
      var com = loja.barbeiros.length > 1 ? ' com ' + r.barbeiro : '';
      var txt = minhas.length === 1 ? 'Você tem um horário marcado: ' + quando(r) + com + '.'
                                    : 'Você tem ' + minhas.length + ' horários marcados. O próximo é ' + quando(r) + com + '.';
      // Um agendamento ativo por cliente: aqui só se troca ou cancela, nunca se cria outro.
      estado.opcoes = ['remarcarDia', 'remarcarHora', 'cancelar'];
      msgs.push(pergunta(txt, ['Remarcar para outro dia', 'Remarcar só o horário (mesmo dia)', 'Cancelar']));
      return msgs;
    }
    if (!temHorario) {
      estado.etapa = 'inicio';
      msgs.push('No momento não temos horários livres nos próximos dias. 😕\nTente de novo mais tarde, é só mandar *oi*.');
      return msgs;
    }
    estado.opcoes = ['agendar', 'nao'];
    msgs.push(pergunta('Gostaria de agendar seu corte?', ['Sim, quero agendar', 'Não, obrigado']));
    return msgs;
  }

  function perguntar(etapa, estado, loja, ctx) {
    estado.etapa = etapa;
    var agora = ctx.agora;
    if (etapa === 'menu') return menu(estado, loja, ctx);
    if (etapa === 'barbeiro') {
      estado.opcoes = ['qualquer'].concat(loja.barbeiros.map(function (b) { return b.id; }));
      return [pergunta('Com quem você quer cortar?', ['Tanto faz'].concat(loja.barbeiros.map(function (b) { return b.nome; })), true)];
    }
    if (etapa === 'dia') {
      var dias = diasComHorario(loja, estado, agora);
      if (!dias.length) return menu(estado, loja, ctx, 'Poxa, não há horários livres nos próximos dias. 😕');
      estado.opcoes = dias;
      return [pergunta('Qual dia fica bom?', dias.map(rotuloDia), true)];
    }
    if (etapa === 'hora') {
      var livres = livresNoDia(loja, estado, estado.data, agora);
      if (!livres.length && estado.modo === 'hora') {
        var dia = rotuloDia(estado.data);
        esquecerTroca(estado);
        return menu(estado, loja, ctx, 'Não há outro horário livre nesse dia (' + dia + '). 😕');
      }
      if (!livres.length) return ['Esse dia acabou de lotar.'].concat(perguntar('dia', estado, loja, ctx));
      estado.opcoes = livres;
      return [pergunta(rotuloDia(estado.data) + '. Qual horário?', livres, true)];
    }
    if (etapa === 'apelido') return ['Como podemos te chamar?'];
    if (etapa === 'qualReserva') {
      estado.opcoes = (ctx.minhas || []).map(function (r) { return r.id; });
      return [pergunta(estado.acao === 'cancelar' ? 'Qual horário você quer cancelar?' : 'Qual horário você quer remarcar?',
        (ctx.minhas || []).map(function (r) { return rotuloDia(r.data) + ' às ' + r.hora; }), true)];
    }
    if (etapa === 'confirmarCancelar') {
      return [pergunta('Cancelar o horário de ' + quando(estado.reservaAlvo) + '?', ['Sim, cancelar', 'Não, manter'])];
    }
    if (etapa === 'confirmar') {
      var com = '';
      if (loja.barbeiros.length > 1 && estado.barbeiroId && estado.barbeiroId !== 'qualquer') {
        com = ' com ' + loja.barbeiros.filter(function (b) { return b.id === estado.barbeiroId; })[0].nome;
      }
      var novo = quando({ data: estado.data, hora: estado.hora });
      var alvo = estado.reservaAlvo;
      var txt = !alvo ? 'Confirmando: ' + novo + com + ', para ' + estado.apelido + '.'
              : alvo.data === estado.data ? 'Trocando o horário de ' + rotuloDia(alvo.data) + ': *' + alvo.hora + '* por *' + estado.hora + '*' + com + '.'
              : 'Trocando ' + quando(alvo) + ' por ' + novo + com + '.';
      return [pergunta(txt, ['Confirmar', 'Escolher outro horário'])];
    }
    return [];
  }

  function voltar(estado, loja, ctx) {
    var anterior = {
      barbeiro: 'menu',
      dia: estado.reservaAlvo || loja.barbeiros.length < 2 ? 'menu' : 'barbeiro',
      hora: estado.modo === 'hora' ? 'menu' : 'dia', apelido: 'hora', confirmar: 'hora', qualReserva: 'menu', confirmarCancelar: 'menu'
    }[estado.etapa] || 'menu';
    if (anterior === 'menu') esquecerTroca(estado);
    return perguntar(anterior, estado, loja, ctx);
  }

  function comecarAgendamento(estado, loja, ctx) {
    // Quem já tem horário não abre um segundo: volta ao menu de remarcar/cancelar.
    if ((ctx.minhas || []).length) { esquecerTroca(estado); return menu(estado, loja, ctx, JA_TEM_HORARIO); }
    esquecerTroca(estado);
    estado.acao = 'agendar';
    return perguntar(loja.barbeiros.length > 1 ? 'barbeiro' : 'dia', estado, loja, ctx);
  }

  // modo 'dia': escolhe dia e horário; modo 'hora': só o horário, no dia da reserva atual.
  function escolherReserva(estado, loja, ctx, acao, modo) {
    estado.acao = acao;
    estado.modo = acao === 'remarcar' ? modo || 'dia' : null;
    var minhas = ctx.minhas || [];
    if (minhas.length > 1) return perguntar('qualReserva', estado, loja, ctx);
    return seguirComReserva(minhas[0], estado, loja, ctx);
  }

  function seguirComReserva(r, estado, loja, ctx) {
    estado.reservaAlvo = r;
    if (estado.acao === 'cancelar') return perguntar('confirmarCancelar', estado, loja, ctx);
    estado.barbeiroId = r.barbeiroId;      // remarca com o mesmo barbeiro
    estado.apelido = r.apelido || estado.apelido;
    if (estado.modo === 'hora') { estado.data = r.data; return perguntar('hora', estado, loja, ctx); }
    return perguntar('dia', estado, loja, ctx);
  }

  /*
   * responder(texto, estado, loja, ctx) → { mensagens, estado, acao? }
   *   estado: guardado por telefone entre uma mensagem e outra ({} na primeira vez)
   *   loja:   resposta da ação 'barbearia' da planilha
   *   ctx:    { telefone, minhas: resposta de 'minhasReservas', apelido?, agora? }
   *   acao:   { tipo: 'reservar' | 'remarcar' | 'cancelarCliente', ...dados } para o conector executar
   */
  function responder(texto, estado, loja, ctx) {
    estado = estado || {};
    ctx = ctx || {};
    var t = normalizar(texto);
    var r = function (mensagens, acao) { return { estado: estado, mensagens: mensagens, acao: acao }; };

    if (/^(obrigad|valeu|vlw|brigad)/.test(t)) return r(['Por nada! 😉 Quando precisar, é só mandar *oi*.']);

    // Atalhos que valem em qualquer etapa — inclusive na primeira mensagem,
    // para quem digita "quero remarcar" direto, sem passar pelo menu.
    if (/^(remarcar|trocar|mudar)/.test(t) && (ctx.minhas || []).length) return r(escolherReserva(estado, loja, ctx, 'remarcar'));
    if (/^(cancelar|desmarcar)/.test(t) && (ctx.minhas || []).length) return r(escolherReserva(estado, loja, ctx, 'cancelar'));

    // Primeira mensagem, ou um cumprimento a qualquer momento: abre o menu.
    if (!estado.etapa || estado.etapa === 'inicio' || /^(oi+|ola|opa|e ai|menu|inicio|comecar|bom dia|boa tarde|boa noite)\b/.test(t)) {
      estado = { apelido: ctx.apelido || estado.apelido || (ctx.minhas && ctx.minhas[0] && ctx.minhas[0].apelido) || '' };
      var aberta = abertaAgora(loja, ctx.agora);
      var ola = 'Olá! 👋 Aqui é da *' + loja.barbearia.nome + '*. ' +
        (aberta ? 'Estamos funcionando! ✂️' : 'Agora estamos fechados, mas você já pode marcar seu horário.');
      return r(menu(estado, loja, ctx, ola));
    }

    // Atalhos que valem em qualquer etapa.
    if (/^(agendar|marcar|novo horario)/.test(t) && estado.etapa !== 'confirmar') return r(comecarAgendamento(estado, loja, ctx));
    if (t === '0' || t === 'voltar') return r(voltar(estado, loja, ctx));

    var i, naoEntendi = function (dica) { return r(['Não entendi. ' + dica].concat(perguntar(estado.etapa, estado, loja, ctx))); };

    switch (estado.etapa) {
      case 'menu':
        i = numeroOpcao(t, estado.opcoes.length);
        var escolha = i >= 0 ? estado.opcoes[i] : SIM.test(t) && estado.opcoes[0] === 'agendar' && estado.opcoes.length === 2 ? 'agendar'
                    : NAO.test(t) && estado.opcoes.indexOf('nao') !== -1 ? 'nao' : null;
        if (escolha === 'agendar') return r(comecarAgendamento(estado, loja, ctx));
        if (escolha === 'remarcarDia') return r(escolherReserva(estado, loja, ctx, 'remarcar', 'dia'));
        if (escolha === 'remarcarHora') return r(escolherReserva(estado, loja, ctx, 'remarcar', 'hora'));
        if (escolha === 'cancelar') return r(escolherReserva(estado, loja, ctx, 'cancelar'));
        if (escolha === 'nao') { estado.etapa = 'inicio'; return r(['Tudo bem! Quando quiser, é só mandar *oi*. 👋']); }
        return naoEntendi('Responda com o número de uma opção.');

      case 'barbeiro':
        var nomes = ['tanto faz'].concat(loja.barbeiros.map(function (b) { return normalizar(b.nome); }));
        i = numeroOpcao(t, nomes.length);
        if (i < 0) i = /qualquer|tanto faz|indiferente/.test(t) ? 0 : nomes.indexOf(t);
        if (i < 0) return naoEntendi('Responda com o número do barbeiro.');
        estado.barbeiroId = estado.opcoes[i];
        return r(perguntar('dia', estado, loja, ctx));

      case 'dia':
        i = numeroOpcao(t, estado.opcoes.length);
        var dia = i >= 0 ? estado.opcoes[i] : lerDia(t, estado.opcoes, ctx.agora);
        if (!dia) return naoEntendi('Responda com o número do dia.');
        estado.data = dia;
        return r(perguntar('hora', estado, loja, ctx));

      case 'hora':
        i = numeroOpcao(t, estado.opcoes.length);
        var hora = i >= 0 && !/h|:/.test(t) ? estado.opcoes[i] : lerHora(t);
        if (!hora || estado.opcoes.indexOf(hora) === -1) {
          return naoEntendi(hora ? 'O horário ' + hora + ' não está livre nesse dia.' : 'Responda com o número do horário.');
        }
        estado.hora = hora;
        return r(perguntar(estado.apelido ? 'confirmar' : 'apelido', estado, loja, ctx));

      case 'apelido':
        var apelido = limparApelido(texto);
        if (apelido.length < 2 || /^[\d\s]+$/.test(apelido)) return r(['Me diga um nome ou apelido, por favor.']);
        estado.apelido = apelido;
        return r(perguntar('confirmar', estado, loja, ctx));

      case 'qualReserva':
        i = numeroOpcao(t, estado.opcoes.length);
        if (i < 0) return naoEntendi('Responda com o número do horário.');
        // Procura pelo id guardado (e não pela posição): se a lista mudou entre
        // uma mensagem e outra, a posição poderia apontar para outra reserva.
        var alvo = (ctx.minhas || []).filter(function (x) { return x.id === estado.opcoes[i]; })[0];
        if (!alvo) return r(menu(estado, loja, ctx, 'Seus horários mudaram. Veja de novo:'));
        return r(seguirComReserva(alvo, estado, loja, ctx));

      case 'confirmarCancelar':
        if (numeroOpcao(t, 2) === 0 || SIM.test(t)) {
          estado.etapa = 'aguardando';
          return r([], { tipo: 'cancelarCliente', id: estado.reservaAlvo.id, telefone: ctx.telefone });
        }
        if (numeroOpcao(t, 2) === 1 || NAO.test(t)) return r(menu(estado, loja, ctx, 'Combinado, seu horário continua marcado. 👍'));
        return r(['Responda 1 para cancelar ou 2 para manter.']);

      case 'confirmar':
        if (numeroOpcao(t, 2) === 0 || SIM.test(t)) {
          estado.etapa = 'aguardando';
          var pedido = { tipo: estado.reservaAlvo ? 'remarcar' : 'reservar', barbeiro: estado.barbeiroId || 'qualquer',
                         data: estado.data, hora: estado.hora, apelido: estado.apelido, telefone: ctx.telefone, origem: 'whatsapp' };
          if (estado.reservaAlvo) pedido.id = estado.reservaAlvo.id;
          return r([], pedido);
        }
        if (numeroOpcao(t, 2) === 1 || NAO.test(t)) return r(perguntar('hora', estado, loja, ctx));
        return r(['Responda 1 para confirmar ou 2 para escolher outro horário.']);

      case 'aguardando':
        return r(['Só um instante, estou confirmando com a agenda…']);
    }
    estado = {};
    return r(['Mande *oi* para começar.']);
  }

  // Depois que a planilha respondeu à ação pedida.
  function resultado(res, acao, estado, loja, ctx) {
    ctx = ctx || {};
    if (!res.ok && res.conexao) {
      estado.etapa = acao.tipo === 'cancelarCliente' ? 'confirmarCancelar' : 'confirmar';
      return { estado: estado, mensagens: ['Tive um problema para falar com a agenda. Responda 1 para tentar de novo.'] };
    }
    if (!res.ok) {
      if (acao.tipo === 'reservar' && res.erro === JA_TEM_HORARIO) {
        // Outro canal marcou um horário no meio da conversa: não insiste em criar o segundo.
        return { estado: { apelido: estado.apelido, etapa: 'inicio' }, mensagens: ['😕 ' + res.erro + '\nMande *oi* para ver seu horário.'] };
      }
      if (acao.tipo === 'cancelarCliente') return { estado: estado, mensagens: menu(estado, loja, ctx, '😕 ' + res.erro) };
      return { estado: estado, mensagens: ['😕 ' + res.erro].concat(perguntar('hora', estado, loja, ctx)) };
    }
    var fim = { apelido: estado.apelido, etapa: 'inicio' };
    if (acao.tipo === 'cancelarCliente') {
      return { estado: fim, mensagens: ['Pronto, seu horário de ' + quando(estado.reservaAlvo) + ' foi cancelado.\nQuando quiser marcar de novo, é só mandar *oi*.'] };
    }
    var com = loja.barbeiros.length > 1 ? ' com ' + res.reserva.barbeiro : '';
    var endereco = loja.barbearia.endereco ? '\n📍 ' + loja.barbearia.endereco : '';
    var remarcou = acao.tipo === 'remarcar';
    var titulo = remarcou ? '✅ Remarcado, ' + res.reserva.apelido + '! Seu novo horário' : '✅ Pronto, ' + res.reserva.apelido + '! Seu horário está marcado';
    var liberado = remarcou && estado.reservaAlvo ? '\nO horário de ' + quando(estado.reservaAlvo) + ' foi liberado.' : '';
    return { estado: fim, mensagens: [titulo + com + ':\n' + quando(res.reserva) + endereco + liberado + '\n\nSe precisar remarcar ou cancelar, é só mandar *oi*.'] };
  }

  return { responder: responder, resultado: resultado, lerHora: lerHora, lerDia: lerDia, limparApelido: limparApelido };
});
