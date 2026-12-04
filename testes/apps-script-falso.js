/*
 * apps-script-falso.js — roda o planilha/Codigo.gs de verdade dentro de um
 * sandbox (node:vm) com SpreadsheetApp, Utilities etc. de mentira, em memória.
 * Nada sai da máquina: serve para testar o Codigo.gs sem a planilha de produção.
 */
'use strict';

const fs = require('fs');
const vm = require('vm');
const path = require('path');
const crypto = require('crypto');

const RAIZ = path.resolve(__dirname, '..');

function criarAba(nome) {
  const linhas = [];
  const garantir = (r, c) => {
    while (linhas.length < r) linhas.push([]);
    while (linhas[r - 1].length < c) linhas[r - 1].push('');
  };
  const intervalo = (r, c, nr = 1, nc = 1) => ({
    getValues: () => {
      const out = [];
      for (let i = 0; i < nr; i++) {
        const l = linhas[r - 1 + i] || [];
        const row = [];
        for (let j = 0; j < nc; j++) row.push(l[c - 1 + j] === undefined ? '' : l[c - 1 + j]);
        out.push(row);
      }
      return out;
    },
    setNumberFormat() {
      return this;
    },
    setValue(v) {
      garantir(r, c);
      linhas[r - 1][c - 1] = v;
      return this;
    },
  });
  return {
    nome,
    linhas,
    getDataRange: () => ({
      getValues: () => (linhas.length ? linhas.map((l) => l.slice()) : [['']]),
    }),
    getRange: intervalo,
    appendRow: (arr) => linhas.push(arr.slice()),
    getLastRow: () => linhas.length,
    getLastColumn: () => (linhas[0] ? linhas[0].length : 0),
    getMaxRows: () => Math.max(1000, linhas.length),
    setFrozenRows: () => {},
  };
}

function formatar(data, fuso, formato) {
  const p = {};
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: fuso, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  for (const { type, value } of f.formatToParts(data)) p[type] = value;
  return formato
    .replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day)
    .replace('HH', p.hour).replace('mm', p.minute).replace('ss', p.second);
}

function criarAppsScript() {
  const abas = {};
  const registros = { logger: [], erros: [] };
  const mapa = () => {
    const m = new Map();
    return {
      get: (k) => (m.has(k) ? m.get(k) : null),
      getProperty: (k) => (m.has(k) ? m.get(k) : null),
      put: (k, v) => m.set(k, v),
      setProperty: (k, v) => m.set(k, v),
      remove: (k) => m.delete(k),
      deleteProperty: (k) => m.delete(k),
      getProperties: () => Object.fromEntries(m),
    };
  };
  const cache = mapa();
  const props = mapa();

  const ctx = {
    SpreadsheetApp: {
      getActive: () => ({
        getSheetByName: (n) => abas[n] || null,
        insertSheet: (n) => (abas[n] = criarAba(n)),
      }),
    },
    Utilities: {
      getUuid: () => crypto.randomUUID(),
      DigestAlgorithm: { SHA_256: 'sha256' },
      Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, texto) =>
        Array.from(crypto.createHash(alg).update(String(texto), 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b)),
      formatDate: formatar,
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {} }) },
    CacheService: { getScriptCache: () => cache },
    PropertiesService: { getScriptProperties: () => props },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (s) => ({ setMimeType: () => ({ conteudo: s }) }),
    },
    Logger: { log: (m) => registros.logger.push(String(m)) },
    Session: { getScriptTimeZone: () => 'UTC' }, // de propósito: o código não pode depender disso
    console: { error: (m) => registros.erros.push(String(m)), log: () => {} },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(RAIZ, 'src', 'agenda.js'), 'utf8'), ctx, { filename: 'agenda.js' });
  vm.runInContext(fs.readFileSync(path.join(RAIZ, 'planilha', 'Codigo.gs'), 'utf8'), ctx, { filename: 'Codigo.gs' });

  return {
    ctx,
    abas,
    registros,
    get: (parametros) => JSON.parse(ctx.doGet({ parameter: parametros }).conteudo),
    post: (corpo) =>
      JSON.parse(ctx.doPost({ postData: { contents: typeof corpo === 'string' ? corpo : JSON.stringify(corpo) } }).conteudo),
  };
}

/** Planilha pronta: 1 barbearia ativa, 1 barbeiro que atende todo dia 08:00–20:00. */
function criarPlanilhaPronta() {
  const gs = criarAppsScript();
  gs.ctx.prepararPlanilha();
  gs.ctx.adicionar('Barbearias', { id: 'bb1', nome: 'Barbearia Única', mensagem: 'oi', endereco: 'Rua 1', ativo: 'sim' });
  gs.ctx.adicionar('Barbeiros', {
    id: 'br1', barbeariaId: 'bb1', nome: 'Zé', telefone: '11911112222', papel: 'dono',
    diasSemana: '0,1,2,3,4,5,6', inicio: '08:00', fim: '20:00', duracao: '30', intervalo: '0', ativo: 'sim',
  });
  const chave = gs.ctx.cfgTexto('chaveBot');
  return Object.assign(gs, { chave });
}

module.exports = { criarAppsScript, criarPlanilhaPronta };
