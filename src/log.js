/*
 * log.js — o único jeito de escrever no terminal.
 *
 *  - Telefones aparecem só com os 4 últimos dígitos (***7777).
 *  - Qualquer sequência longa de dígitos é mascarada por garantia (JIDs, LIDs).
 *  - Segredos registrados (chave do bot, token do painel) viram [redigido].
 *  - Erros entram só com a mensagem, nunca com stack de objetos de requisição.
 */
'use strict';

const relogio = require('./relogio');

/** "5511988887777" → "***7777". */
function redigirTelefone(valor) {
  const d = String(valor == null ? '' : valor).replace(/\D/g, '');
  if (!d) return '—';
  if (d.length <= 4) return '***';
  return '***' + d.slice(-4);
}

/** Mascara números de 8+ dígitos (telefone, JID, LID) dentro de um texto qualquer. */
function mascararNumeros(texto) {
  // Só sequências contínuas: datas ("2026-12-08") e horas continuam legíveis.
  return String(texto).replace(/\d{8,}/g, (d) => redigirTelefone(d));
}

function paraTexto(valor) {
  if (valor instanceof Error) return valor.name + ': ' + valor.message;
  if (typeof valor === 'string') return valor;
  try {
    return JSON.stringify(valor);
  } catch (e) {
    return String(valor);
  }
}

/**
 * criarLog({ segredos, saida }) → log(...partes)
 *   segredos: função que devolve a lista atual de segredos a redigir.
 *   saida:    para testes; padrão console.log.
 */
function criarLog(opcoes = {}) {
  const segredos = opcoes.segredos || (() => []);
  const saida = opcoes.saida || ((linha) => console.log(linha));

  function limpar(texto) {
    let t = texto;
    for (const s of segredos()) {
      if (s && String(s).length >= 4) t = t.split(String(s)).join('[redigido]');
    }
    return mascararNumeros(t).replace(/[\r\n]+/g, ' ⏎ ');
  }

  const log = (...partes) => {
    saida('[' + relogio.carimbo() + '] ' + limpar(partes.map(paraTexto).join(' ')));
  };
  log.limpar = limpar;
  return log;
}

module.exports = { criarLog, redigirTelefone, mascararNumeros };
