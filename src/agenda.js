/*
 * agenda.js — regras de horários da barbearia, sem tela e sem banco.
 * Funções puras: recebem a configuração e as reservas, devolvem resultados.
 * Funciona no Node (require('./agenda')) e no Apps Script (colado como arquivo
 * "agenda" no projeto da planilha), para os dois usarem exatamente a mesma lógica.
 *
 * FUSO: todas as funções leem os campos LOCAIS de `agora` (getHours, getDay...).
 * Quem chama deve passar o "relógio de parede" de America/Sao_Paulo
 * (src/relogio.js no Node, agoraSP() no Codigo.gs). O padrão `new Date()` só é
 * correto quando o processo já roda com TZ=America/Sao_Paulo (o index.js força isso).
 */
(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica();
  else raiz.Agenda = fabrica();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var NOMES_DIAS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

  var CONFIG_PADRAO = {
    diasSemana: [2, 3, 4, 5, 6], // 0 = domingo ... 6 = sábado
    inicio: '09:00',
    fim: '18:00',
    duracao: 30,   // minutos de cada corte
    intervalo: 0   // minutos de pausa entre um corte e outro (0 = sem pausa)
  };

  function paraMinutos(hhmm) {
    var p = hhmm.split(':');
    return Number(p[0]) * 60 + Number(p[1]);
  }

  function paraHora(min) {
    var h = Math.floor(min / 60), m = min % 60;
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }

  // "2026-12-04" -> Date local (evita o fuso UTC do new Date('2026-12-04'))
  function lerData(iso) {
    var p = iso.split('-');
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  }

  function dataISO(d) {
    var m = d.getMonth() + 1, dia = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (dia < 10 ? '0' : '') + dia;
  }

  function atende(config, iso) {
    return config.diasSemana.indexOf(lerData(iso).getDay()) !== -1;
  }

  // Todos os horários do dia, ocupados ou não.
  function gerarHorarios(config, iso) {
    if (!atende(config, iso)) return [];
    var inicio = paraMinutos(config.inicio), fim = paraMinutos(config.fim);
    var passo = Number(config.duracao) + Number(config.intervalo || 0);
    var lista = [];
    if (Number(config.duracao) <= 0) return lista;
    for (var t = inicio; t + Number(config.duracao) <= fim; t += passo) lista.push(paraHora(t));
    return lista;
  }

  // Horários que ainda podem ser reservados (tira os ocupados e os que já passaram).
  function horariosLivres(config, reservas, iso, agora) {
    agora = agora || new Date();
    var ocupados = reservas.filter(function (r) { return r.data === iso; })
                           .map(function (r) { return r.hora; });
    var hoje = dataISO(agora) === iso;
    var minAgora = agora.getHours() * 60 + agora.getMinutes();
    return gerarHorarios(config, iso).filter(function (h) {
      if (ocupados.indexOf(h) !== -1) return false;
      if (hoje && paraMinutos(h) <= minAgora) return false;
      return true;
    });
  }

  // Próximos dias em que a barbearia atende, a partir de hoje.
  function proximosDias(config, quantidade, agora) {
    agora = agora || new Date();
    var dias = [], d = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate());
    for (var i = 0; i < 60 && dias.length < quantidade; i++) {
      var iso = dataISO(d);
      if (atende(config, iso)) dias.push(iso);
      d.setDate(d.getDate() + 1);
    }
    return dias;
  }

  function limparTelefone(tel) {
    return String(tel || '').replace(/\D/g, '');
  }

  // Só os dígitos do número nacional (tira +55 se vier junto).
  function numeroNacional(tel) {
    var d = limparTelefone(tel);
    if (d.length > 11 && d.indexOf('55') === 0) d = d.slice(2);
    return d.slice(0, 11);
  }

  // Máscara brasileira: (11) 91234-5678 ou (11) 1234-5678. Aceita número incompleto (enquanto digita).
  function formatarTelefone(tel) {
    var d = numeroNacional(tel);
    if (!d) return '';
    if (d.length <= 2) return '(' + d;
    var ddd = d.slice(0, 2), resto = d.slice(2);
    var corte = resto.length > 8 ? 5 : 4;
    return '(' + ddd + ') ' + resto.slice(0, corte) + (resto.length > corte ? '-' + resto.slice(corte) : '');
  }

  // Valida e devolve a nova lista de reservas. Não grava nada: quem chama decide onde salvar.
  function reservar(config, reservas, pedido, agora) {
    var apelido = String(pedido.apelido || '').trim();
    var telefone = limparTelefone(pedido.telefone);
    if (!apelido) return { ok: false, erro: 'Informe seu apelido.' };
    if (telefone.length < 10 || telefone.length > 13) return { ok: false, erro: 'Telefone inválido. Use DDD + número.' };
    if (horariosLivres(config, reservas, pedido.data, agora).indexOf(pedido.hora) === -1)
      return { ok: false, erro: 'Esse horário não está mais disponível.' };
    var quando = agora || new Date();
    var criadoEm = dataISO(quando) + ' ' + paraHora(quando.getHours() * 60 + quando.getMinutes()); // hora de parede, sem UTC
    var reserva = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), data: pedido.data, hora: pedido.hora,
                    apelido: apelido, telefone: telefone, criadoEm: criadoEm };
    return { ok: true, reserva: reserva, reservas: reservas.concat([reserva]) };
  }

  function cancelar(reservas, id) {
    return reservas.filter(function (r) { return r.id !== id; });
  }

  // ---------- Vários barbeiros ----------
  // barbeiros: [{ id, config }]  ·  reservas: [{ barbeiroId, data, hora }] (só as confirmadas)

  function reservasDe(reservas, barbeiroId) {
    return reservas.filter(function (r) { return r.barbeiroId === barbeiroId; });
  }

  // { '09:00': ['br01', 'br02'], ... }: quem está livre em cada horário do dia.
  function livresPorBarbeiro(barbeiros, reservas, iso, agora) {
    var mapa = {};
    barbeiros.forEach(function (b) {
      horariosLivres(b.config, reservasDe(reservas, b.id), iso, agora).forEach(function (h) {
        (mapa[h] = mapa[h] || []).push(b.id);
      });
    });
    var ordenado = {};
    Object.keys(mapa).sort().forEach(function (h) { ordenado[h] = mapa[h]; });
    return ordenado;
  }

  // Dias em que pelo menos um dos barbeiros atende.
  function proximosDiasVarios(barbeiros, quantidade, agora) {
    var dias = {};
    barbeiros.forEach(function (b) { proximosDias(b.config, quantidade, agora).forEach(function (d) { dias[d] = true; }); });
    return Object.keys(dias).sort().slice(0, quantidade);
  }

  // Decide o barbeiro do agendamento. Com 'qualquer' (ou vazio), escolhe quem tem menos cortes no dia.
  function escolherBarbeiro(barbeiros, reservas, iso, hora, barbeiroId, agora) {
    var livres = livresPorBarbeiro(barbeiros, reservas, iso, agora)[hora] || [];
    if (barbeiroId && barbeiroId !== 'qualquer') return livres.indexOf(barbeiroId) !== -1 ? barbeiroId : null;
    if (!livres.length) return null;
    var carga = function (id) { return reservas.filter(function (r) { return r.barbeiroId === id && r.data === iso; }).length; };
    return livres.slice().sort(function (a, b) { return carga(a) - carga(b); })[0];
  }

  function descreverData(iso) {
    var d = lerData(iso);
    return NOMES_DIAS[d.getDay()] + ', ' + String(d.getDate()).padStart(2, '0') + '/' +
           String(d.getMonth() + 1).padStart(2, '0');
  }

  return {
    NOMES_DIAS: NOMES_DIAS, CONFIG_PADRAO: CONFIG_PADRAO,
    gerarHorarios: gerarHorarios, horariosLivres: horariosLivres, proximosDias: proximosDias,
    reservar: reservar, cancelar: cancelar,
    reservasDe: reservasDe, livresPorBarbeiro: livresPorBarbeiro, proximosDiasVarios: proximosDiasVarios, escolherBarbeiro: escolherBarbeiro,
    limparTelefone: limparTelefone, numeroNacional: numeroNacional, formatarTelefone: formatarTelefone,
    descreverData: descreverData, dataISO: dataISO
  };
});
