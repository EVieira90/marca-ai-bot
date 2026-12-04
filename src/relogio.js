/*
 * relogio.js — "que dia e que hora são" na barbearia, sempre em America/Sao_Paulo.
 *
 * Regra do projeto: nunca descobrir o dia de hoje com toISOString() (isso é UTC:
 * depois das 21h em Brasília já seria "amanhã"). Tudo passa por Intl com o fuso
 * explícito, independentemente do fuso da máquina.
 */
'use strict';

const FUSO = 'America/Sao_Paulo';

const formatador = new Intl.DateTimeFormat('en-CA', {
  timeZone: FUSO,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** Campos do relógio de parede de São Paulo para um instante. */
function partes(instante = new Date()) {
  const p = {};
  for (const { type, value } of formatador.formatToParts(instante)) p[type] = value;
  return {
    ano: Number(p.year),
    mes: Number(p.month),
    dia: Number(p.day),
    hora: Number(p.hour),
    minuto: Number(p.minute),
    segundo: Number(p.second),
  };
}

/**
 * Date cujos campos LOCAIS (getHours, getDay...) são a hora de São Paulo.
 * É o que agenda.js e bot.js esperam receber como `agora`.
 */
function agora(instante = new Date()) {
  const p = partes(instante);
  return new Date(p.ano, p.mes - 1, p.dia, p.hora, p.minuto, p.segundo);
}

const dois = (n) => String(n).padStart(2, '0');

/** "2026-12-04" de hoje em São Paulo. */
function hojeISO(instante = new Date()) {
  const p = partes(instante);
  return p.ano + '-' + dois(p.mes) + '-' + dois(p.dia);
}

/** "2026-12-04 21:30:05" em São Paulo (para logs). */
function carimbo(instante = new Date()) {
  const p = partes(instante);
  return hojeISO(instante) + ' ' + dois(p.hora) + ':' + dois(p.minuto) + ':' + dois(p.segundo);
}

module.exports = { FUSO, partes, agora, hojeISO, carimbo };
