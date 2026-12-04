/*
 * conversa.js — o meio de campo.
 * Junta: texto que chegou + estado daquela conversa + agenda da planilha,
 * entrega tudo ao bot.js (o cérebro) e executa a ação que ele pedir.
 *
 * É o mesmo caminho para o WhatsApp de verdade e para o simulador do painel.
 * O simulador usa um estado separado ("sim:<telefone>") e marca a reserva com
 * origem "painel", para nunca se confundir com uma conversa real.
 */
'use strict';

const Bot = require('./bot');
const relogio = require('./relogio');
const { redigirTelefone } = require('./log');

const FALHA_AGENDA = 'Tive um problema para acessar a agenda agora. 😕\nPode tentar de novo em alguns minutos?';

class Conversa {
  constructor({ planilha, estado, log, relogio: rel }) {
    this.planilha = planilha;
    this.estado = estado;
    this.log = log || (() => {});
    this.relogio = rel || relogio;
    this.filas = new Map(); // chave -> promessa: uma mensagem por vez por telefone
  }

  /** Serializa o atendimento por telefone (o cliente pode mandar "oi" e "1" juntos). */
  async responder(texto, telefone, opcoes = {}) {
    const chave = opcoes.chaveEstado || telefone;
    const anterior = this.filas.get(chave) || Promise.resolve();
    const atual = anterior.catch(() => {}).then(() => this._responder(texto, telefone, chave, opcoes));
    this.filas.set(chave, atual);
    try {
      return await atual;
    } catch (e) {
      this.log('[conversa] erro inesperado:', e && e.message);
      return { ok: false, mensagens: ['Ops, me embananei aqui. Pode mandar *oi* de novo?'] };
    } finally {
      if (this.filas.get(chave) === atual) this.filas.delete(chave);
    }
  }

  /** Diagnóstico (painel): tempo total e quantas idas ao Apps Script a mensagem custou. */
  async _responder(texto, telefone, chave, opcoes) {
    const inicio = Date.now();
    const diag = { ms: 0, chamadas: 0, modo: '' };
    const r = await this._atender(texto, telefone, chave, opcoes, diag);
    diag.ms = Date.now() - inicio;
    return Object.assign(r, { diagnostico: diag });
  }

  async _atender(texto, telefone, chave, opcoes, diag) {
    const agora = opcoes.agora || this.relogio.agora();
    const memoria = this.estado.ler(chave);
    const estado = memoria.estado || {};

    // UMA ida à planilha (ação "contexto"): loja + reservas do cliente juntas.
    const c = await this.planilha.contexto(telefone);
    diag.chamadas = c.chamadas;
    diag.modo = c.modo;
    const loja = c.loja;
    const minhas = c.minhas;
    if (!loja.ok) return { ok: false, mensagens: [FALHA_AGENDA] };
    if (!minhas.ok) {
      this.log('[conversa] reservas do cliente indisponíveis para', redigirTelefone(telefone));
      return { ok: false, mensagens: ['Não consegui consultar seus horários agora. 😕\nTente de novo em instantes.'] };
    }

    const ctx = { telefone, minhas: minhas.reservas || [], agora };
    if (estado.apelido) ctx.apelido = estado.apelido;

    let r;
    try {
      r = Bot.responder(texto, estado, loja, ctx);
    } catch (e) {
      this.log('[conversa] erro no bot.js:', e && e.message);
      this.estado.gravar(chave, {});
      return { ok: false, mensagens: ['Ops, me embananei aqui. Pode mandar *oi* de novo?'] };
    }

    if (!r.acao) {
      this.estado.gravar(chave, r.estado);
      return { ok: true, mensagens: r.mensagens, etapa: r.estado && r.estado.etapa };
    }

    const acao = Object.assign({}, r.acao, { origem: opcoes.origem === 'painel' ? 'painel' : 'whatsapp' });
    const resp = await this.planilha.executar(acao);
    diag.chamadas += 1;
    let fim;
    try {
      fim = Bot.resultado(resp, acao, r.estado, loja, ctx);
    } catch (e) {
      this.log('[conversa] erro no resultado:', e && e.message);
      fim = { estado: {}, mensagens: ['Não consegui concluir. Mande *oi* para tentar de novo.'] };
    }
    this.estado.gravar(chave, fim.estado);
    this.log('[conversa]', acao.tipo, resp.ok ? 'ok' : 'falhou', '|', redigirTelefone(telefone), '|', acao.origem);
    return { ok: !!resp.ok, mensagens: fim.mensagens, etapa: fim.estado && fim.estado.etapa };
  }

  /** Simulador do painel: mesmo cérebro, estado separado, origem "painel". */
  simular(texto, telefone, opcoes = {}) {
    return this.responder(texto, telefone, Object.assign({}, opcoes, { chaveEstado: 'sim:' + telefone, origem: 'painel' }));
  }

  esquecerSimulacao(telefone) {
    this.estado.esquecer('sim:' + telefone);
  }
}

module.exports = { Conversa };
