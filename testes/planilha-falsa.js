/*
 * planilha-falsa.js — um Apps Script de mentira, em memória, só em 127.0.0.1.
 * Serve para testar a conversa inteira (inclusive reservar/remarcar/cancelar)
 * sem tocar na planilha de produção e sem internet.
 *
 * Fala o mesmo JSON do Codigo.gs e registra cada chamada (método, query, corpo)
 * para os testes conferirem, por exemplo, que a chave nunca vai na URL.
 */
'use strict';

const http = require('http');
const crypto = require('crypto');
const Agenda = require('../src/agenda');

const ACOES_DO_BOT = new Set(['contexto', 'minhasReservas', 'agendamentos', 'remarcar', 'cancelarCliente', 'cancelarDono', 'reagendarDono',
  'salvarConfigBarbeiro']);

function chaveIgual(recebida, esperada) {
  const a = crypto.createHash('sha256').update(String(recebida || '')).digest();
  const b = crypto.createHash('sha256').update(String(esperada || '')).digest();
  return crypto.timingSafeEqual(a, b);
}

const CONFIG_ZE = { diasSemana: [2, 3, 4, 5, 6], inicio: '09:00', fim: '18:00', duracao: 30, intervalo: 0 };

function criarPlanilhaFalsa(opcoes = {}) {
  const dados = {
    chave: opcoes.chave || 'chave-teste-1234567890',
    barbearia: opcoes.barbearia || { nome: 'Barbearia Teste', mensagem: 'Corte e barba', endereco: 'Rua A, 10' },
    barbeiros: opcoes.barbeiros || [{ id: 'br01', nome: 'Zé', config: CONFIG_ZE }],
    reservas: opcoes.reservas ? opcoes.reservas.slice() : [],
    chamadas: [],
  };
  const comportamento = {
    atrasoMs: opcoes.atrasoMs || 0, // simula planilha lenta
    semContexto: !!opcoes.semContexto, // simula Codigo.gs antigo, sem a ação "contexto"
    erroInterno: null, // força { ok:false, erro: <texto> } em todas as ações
  };

  const ativas = () => dados.reservas.filter((r) => r.status !== 'cancelado');
  const nacional = (t) => Agenda.numeroNacional(t);

  function responder(p) {
    if (comportamento.erroInterno) return { ok: false, erro: comportamento.erroInterno };
    if (p.acao === 'contexto' && comportamento.semContexto) return { ok: false, erro: 'Ação desconhecida.' };
    if (ACOES_DO_BOT.has(p.acao) && !chaveIgual(p.chave, dados.chave)) return { ok: false, erro: 'Chave do bot inválida.' };

    if (p.acao === 'contexto') {
      return Object.assign(responder({ acao: 'barbearia' }), { reservas: responder({ acao: 'minhasReservas', telefone: p.telefone, chave: p.chave }).reservas });
    }
    if (p.acao === 'barbearia') {
      const ids = dados.barbeiros.map((b) => b.id);
      return {
        ok: true,
        barbearia: dados.barbearia,
        barbeiros: dados.barbeiros.map((b) => ({ id: b.id, nome: b.nome, config: b.config })),
        ocupados: ativas()
          .filter((r) => ids.includes(r.barbeiroId))
          .map((r) => ({ barbeiroId: r.barbeiroId, data: r.data, hora: r.hora })),
      };
    }
    if (p.acao === 'minhasReservas') {
      const nomes = Object.fromEntries(dados.barbeiros.map((b) => [b.id, b.nome]));
      const hoje = opcoes.hojeISO || '2026-12-01';
      return {
        ok: true,
        reservas: ativas()
          .filter((r) => nacional(r.telefone) === nacional(p.telefone) && r.data >= hoje)
          .sort((a, b) => (a.data + a.hora).localeCompare(b.data + b.hora))
          .map((r) => ({ id: r.id, data: r.data, hora: r.hora, barbeiroId: r.barbeiroId, barbeiro: nomes[r.barbeiroId], apelido: r.apelido })),
      };
    }
    if (p.acao === 'livres') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(p.data))) return { ok: false, erro: 'Data inválida.' };
      const equipe = dados.barbeiros.filter((b) => !p.barbeiro || b.id === p.barbeiro);
      return { ok: true, data: p.data, livres: Agenda.livresPorBarbeiro(equipe, ativas(), p.data, opcoes.agora) };
    }
    if (p.acao === 'cancelarDono' || p.acao === 'reagendarDono') {
      const nomes = Object.fromEntries(dados.barbeiros.map((b) => [b.id, b.nome]));
      const r = dados.reservas.find((x) => x.id === p.id);
      if (!r) return { ok: false, erro: 'Agendamento não encontrado.' };
      if (r.status === 'cancelado') return { ok: false, erro: 'Esse agendamento já foi cancelado.' };
      if (p.acao === 'cancelarDono') {
        r.status = 'cancelado';
        r.canceladoPor = 'dono';
      } else {
        const ocupados = ativas().filter((x) => x.id !== r.id);
        if (Agenda.escolherBarbeiro(dados.barbeiros, ocupados, p.data, p.hora, r.barbeiroId, opcoes.agora) !== r.barbeiroId) {
          return { ok: false, erro: 'Esse horário não está livre para o barbeiro.' };
        }
        r.data = p.data;
        r.hora = p.hora;
      }
      return { ok: true, barbearia: dados.barbearia.nome, reserva: { id: r.id, data: r.data, hora: r.hora, apelido: r.apelido, telefone: r.telefone,
        barbeiro: nomes[r.barbeiroId] || '', barbeiroId: r.barbeiroId, origem: r.origem || '', status: r.status === 'cancelado' ? 'cancelado' : 'confirmado', criadoEm: r.criadoEm || '' } };
    }
    if (p.acao === 'salvarConfigBarbeiro') {
      // Validação completa fica no Codigo.gs (testado à parte); aqui só grava o que o cliente HTTP mandou.
      const b = dados.barbeiros.find((x) => x.id === p.barbeiroId);
      if (!b) return { ok: false, erro: 'Barbeiro não encontrado.' };
      b.config = { diasSemana: p.diasSemana.map(Number), inicio: p.inicio, fim: p.fim, duracao: Number(p.duracao), intervalo: Number(p.intervalo) };
      return { ok: true, barbeiro: { id: b.id, nome: b.nome, config: b.config } };
    }
    if (p.acao === 'agendamentos') {
      const status = p.status || 'confirmado';
      if (!['confirmado', 'cancelado', 'todos'].includes(status)) return { ok: false, erro: 'Status inválido.' };
      const nomes = Object.fromEntries(dados.barbeiros.map((b) => [b.id, b.nome]));
      const base = status === 'confirmado' ? ativas() : dados.reservas.filter((r) => status === 'todos' || r.status === 'cancelado');
      const lista = base
        .filter((r) => (!p.de || r.data >= p.de) && (!p.ate || r.data <= p.ate))
        .map((r) => ({ id: r.id, data: r.data, hora: r.hora, apelido: r.apelido, telefone: r.telefone, barbeiro: nomes[r.barbeiroId] || '',
          barbeiroId: r.barbeiroId, origem: r.origem || '', status: r.status === 'cancelado' ? 'cancelado' : 'confirmado', criadoEm: r.criadoEm || '' }))
        .sort((a, b) => (a.data + a.hora).localeCompare(b.data + b.hora));
      return { ok: true, agendamentos: status === 'cancelado' ? lista.reverse().slice(0, 50) : lista };
    }
    if (p.acao === 'reservar' || p.acao === 'remarcar') {
      let ignorar = null;
      if (p.acao === 'remarcar') {
        const antiga = ativas().find((r) => r.id === p.id && nacional(r.telefone) === nacional(p.telefone));
        if (!antiga) return { ok: false, erro: 'Não encontrei esse agendamento.' };
        ignorar = antiga.id;
      } else {
        // Mesma trava do Codigo.gs: um agendamento ativo por cliente.
        const hoje = opcoes.hojeISO || '2026-12-01';
        if (ativas().some((r) => nacional(r.telefone) === nacional(p.telefone) && r.data >= hoje)) {
          return { ok: false, erro: 'Você já tem um horário marcado. Para trocar, é só remarcar.' };
        }
      }
      const ocupados = ativas().filter((r) => r.id !== ignorar);
      const barbeiroId = Agenda.escolherBarbeiro(dados.barbeiros, ocupados, p.data, p.hora, p.barbeiro, opcoes.agora);
      if (!barbeiroId) return { ok: false, erro: 'Esse horário não está mais disponível.' };
      const escolhido = dados.barbeiros.find((b) => b.id === barbeiroId);
      const r = Agenda.reservar(escolhido.config, Agenda.reservasDe(ocupados, barbeiroId), p, opcoes.agora);
      if (!r.ok) return r;
      const nova = {
        id: r.reserva.id,
        barbeiroId,
        telefone: nacional(r.reserva.telefone),
        apelido: r.reserva.apelido,
        data: r.reserva.data,
        hora: r.reserva.hora,
        status: 'confirmado',
        origem: ['whatsapp', 'painel'].includes(p.origem) ? p.origem : 'site',
      };
      dados.reservas.push(nova);
      if (ignorar) dados.reservas = dados.reservas.map((x) => (x.id === ignorar ? Object.assign({}, x, { status: 'cancelado' }) : x));
      return { ok: true, reserva: { id: nova.id, data: nova.data, hora: nova.hora, apelido: nova.apelido, barbeiroId, barbeiro: escolhido.nome } };
    }
    if (p.acao === 'cancelarCliente') {
      const r = ativas().find((x) => x.id === p.id && nacional(x.telefone) === nacional(p.telefone));
      if (!r) return { ok: false, erro: 'Não encontrei esse agendamento.' };
      r.status = 'cancelado';
      return { ok: true };
    }
    return { ok: false, erro: 'Ação desconhecida.' };
  }

  const servidor = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let corpo = '';
    req.on('data', (c) => (corpo += c));
    req.on('end', () => {
      const query = Object.fromEntries(url.searchParams);
      let p = query;
      if (req.method === 'POST') {
        try {
          p = JSON.parse(corpo || '{}');
        } catch (e) {
          p = {};
        }
      } else if (ACOES_DO_BOT.has(p.acao)) {
        p = { acao: '__get_recusado__' };
      }
      dados.chamadas.push({ metodo: req.method, url: req.url, query, corpo: req.method === 'POST' ? p : null, acao: p.acao });
      const enviar = () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(responder(p)));
      };
      if (comportamento.atrasoMs) setTimeout(enviar, comportamento.atrasoMs);
      else enviar();
    });
  });

  return {
    dados,
    comportamento,
    responder,
    ouvir: () =>
      new Promise((ok) => {
        servidor.listen(0, '127.0.0.1', () => ok('http://127.0.0.1:' + servidor.address().port + '/exec'));
      }),
    fechar: () =>
      new Promise((ok) => {
        servidor.closeAllConnections && servidor.closeAllConnections();
        servidor.close(() => ok());
      }),
  };
}

module.exports = { criarPlanilhaFalsa, CONFIG_ZE };
