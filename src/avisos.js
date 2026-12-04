/*
 * avisos.js — texto que o bot manda ao cliente quando o DONO reagenda ou cancela
 * um horário pelo painel. Função pura: o painel mostra exatamente este texto como
 * prévia, e é exatamente ele que sai quando o dono clica em "Autorizar".
 *
 * Fuso: "sexta, 11/12" sai da data da reserva (yyyy-MM-dd, calendário de
 * America/Sao_Paulo, como a planilha grava). Nenhuma conta passa por UTC.
 */
'use strict';

const Agenda = require('./agenda');

const TIPOS = new Set(['reagendado', 'cancelado']);

/** Texto livre vindo da planilha (apelido, nome da loja) sem controle nem marcação do WhatsApp. */
function limpar(v, max) {
  return String(v || '')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[*_~`]/g, '')
    .trim()
    .slice(0, max);
}

/** "2026-12-11", "10:00" → "sexta, 11/12 às 10:00". */
function quando(data, hora) {
  const d = Agenda.descreverData(data); // "Sexta, 11/12" (dia da semana da própria data)
  return d.charAt(0).toLowerCase() + d.slice(1) + ' às ' + hora;
}

/**
 * textoAviso('reagendado' | 'cancelado', { apelido, barbearia, data, hora })
 * data/hora: o horário NOVO no reagendamento; o horário cancelado no cancelamento.
 */
function textoAviso(tipo, { apelido, barbearia, data, hora }) {
  if (!TIPOS.has(tipo)) throw new Error('tipo de aviso inválido');
  const nome = limpar(apelido, 30);
  const ola = nome ? 'Olá, ' + nome + '!' : 'Olá!';
  if (tipo === 'reagendado') {
    const loja = limpar(barbearia, 80) || 'barbearia';
    return ola + ' Seu horário na ' + loja + ' passou para *' + quando(data, hora) + '*. Se não puder, é só responder aqui.';
  }
  return ola + ' Seu horário de *' + quando(data, hora) + '* foi cancelado. Quando quiser marcar de novo, é só mandar *oi*.';
}

module.exports = { textoAviso, TIPOS };
