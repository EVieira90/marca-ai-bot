/*
 * editar-agendamento.test.js — o dono cancela e reagenda pelo painel.
 *  - Codigo.gs de verdade (sandbox): cancelarDono / reagendarDono com chave e trava.
 *  - Cliente HTTP (src/planilha.js): uma tentativa, chave no corpo, cache invalidado.
 *  - Rotas do painel: validação, erro genérico, livres, aviso só com clique e WhatsApp conectado.
 *  - Texto do aviso (src/avisos.js) e envio (src/whatsapp.js) sem WhatsApp real.
 */
'use strict';

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Lê um arquivo-fonte com fim de linha LF, mesmo em checkout Windows (core.autocrlf=true deixa CRLF).
const lerFonte = (arquivo) => fs.readFileSync(arquivo, 'utf8').replace(/\r\n/g, '\n');

const { criarPlanilhaPronta } = require('./apps-script-falso');
const { criarPlanilhaFalsa } = require('./planilha-falsa');
const { Planilha } = require('../src/planilha');
const { criarServidor, somarDias } = require('../src/servidor');
const { Estado } = require('../src/estado');
const { WhatsApp } = require('../src/whatsapp');
const { textoAviso } = require('../src/avisos');
const Agenda = require('../src/agenda');
const config = require('../src/config');
const relogio = require('../src/relogio');

const CHAVE = 'chave-editar-1234567890abcdef';
const HOJE = relogio.hojeISO();
const dia = (n) => somarDias(HOJE, n);

/** Próximo dia (a partir de amanhã) em que o Zé da planilha falsa atende (terça a sábado). */
function diaUtil(aPartirDe = 1) {
  for (let i = aPartirDe; i < aPartirDe + 8; i++) {
    const [a, m, d] = dia(i).split('-').map(Number);
    const semana = new Date(a, m - 1, d, 12).getDay();
    if (semana >= 2 && semana <= 6) return dia(i);
  }
  throw new Error('sem dia útil');
}

// ---------------------------------------------------------------------------
// Codigo.gs
// ---------------------------------------------------------------------------
describe('Codigo.gs: cancelarDono e reagendarDono', () => {
  function montar() {
    const gs = criarPlanilhaPronta();
    const base = { barbeiroId: 'br1', status: 'confirmado', origem: 'whatsapp', criadoEm: HOJE + ' 08:00' };
    gs.ctx.adicionar('Reservas', Object.assign({ id: 'r1', telefone: '11911112222', apelido: 'Ana', data: dia(2), hora: '10:00' }, base));
    gs.ctx.adicionar('Reservas', Object.assign({ id: 'r2', telefone: '11933334444', apelido: 'Bia', data: dia(2), hora: '11:00' }, base));
    gs.ctx.adicionar('Reservas', Object.assign({ id: 'c1', telefone: '11955556666', apelido: 'Edu', data: dia(3), hora: '09:00' }, base, { status: 'cancelado' }));
    return gs;
  }
  const linha = (gs, id) => {
    const t = gs.abas.Reservas.linhas;
    const cab = t[0];
    const l = t.find((x) => x[0] === id);
    return Object.fromEntries(cab.map((c, i) => [c, l[i] === undefined ? '' : String(l[i])]));
  };
  const CAMPOS = ['apelido', 'barbeiro', 'barbeiroId', 'criadoEm', 'data', 'hora', 'id', 'origem', 'status', 'telefone'];

  test('exigem a chave do bot e só por POST', () => {
    const gs = montar();
    for (const acao of ['cancelarDono', 'reagendarDono']) {
      const p = { acao, id: 'r1', data: dia(4), hora: '15:00' };
      assert.equal(gs.post(p).erro, 'Chave do bot inválida.', acao + ' sem chave');
      assert.equal(gs.post(Object.assign({ chave: 'errada-errada-errada-123' }, p)).erro, 'Chave do bot inválida.');
      assert.equal(gs.get(Object.assign({ chave: gs.chave }, p)).erro, 'Use POST para esta ação.');
    }
    assert.equal(linha(gs, 'r1').status, 'confirmado', 'nada mudou');
    assert.equal(linha(gs, 'r1').data, dia(2));
  });

  test('cancelarDono: marca cancelado, atualizadoEm e canceladoPor=dono; devolve no formato de agendamentos', () => {
    const gs = montar();
    const r = gs.post({ acao: 'cancelarDono', chave: gs.chave, id: 'r1' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(Object.keys(r.reserva).sort(), CAMPOS);
    assert.equal(r.reserva.status, 'cancelado');
    assert.equal(r.reserva.barbeiro, 'Zé');
    assert.equal(r.barbearia, 'Barbearia Única');
    const l = linha(gs, 'r1');
    assert.equal(l.status, 'cancelado');
    assert.equal(l.canceladoPor, 'dono');
    assert.match(l.atualizadoEm, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    assert.equal(linha(gs, 'r2').status, 'confirmado', 'só a reserva pedida');
  });

  test('cancelarDono: id inexistente, já cancelado e id inválido = erro público', () => {
    const gs = montar();
    assert.equal(gs.post({ acao: 'cancelarDono', chave: gs.chave, id: 'nao-existe' }).erro, 'Agendamento não encontrado.');
    assert.equal(gs.post({ acao: 'cancelarDono', chave: gs.chave, id: 'c1' }).erro, 'Esse agendamento já foi cancelado.');
    for (const id of ['', 'x'.repeat(41), 'a b', '<script>', '../r1']) {
      assert.equal(gs.post({ acao: 'cancelarDono', chave: gs.chave, id }).erro, 'Agendamento inválido.', JSON.stringify(id));
    }
  });

  test('cancelarDono em planilha antiga (sem a coluna canceladoPor): cria a coluna e grava', () => {
    const gs = montar();
    const t = gs.abas.Reservas.linhas;
    assert.equal(t[0].pop(), 'canceladoPor');
    for (const l of t.slice(1)) l.length = Math.min(l.length, t[0].length);
    assert.equal(gs.post({ acao: 'cancelarDono', chave: gs.chave, id: 'r2' }).ok, true);
    assert.equal(t[0].at(-1), 'canceladoPor');
    assert.equal(linha(gs, 'r2').canceladoPor, 'dono');
  });

  test('reagendarDono: mesmo id, barbeiro e cliente; só data e hora mudam', () => {
    const gs = montar();
    const antes = linha(gs, 'r1');
    const r = gs.post({ acao: 'reagendarDono', chave: gs.chave, id: 'r1', data: dia(4), hora: '15:30' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(Object.keys(r.reserva).sort(), CAMPOS);
    assert.deepEqual([r.reserva.id, r.reserva.data, r.reserva.hora, r.reserva.status], ['r1', dia(4), '15:30', 'confirmado']);
    const depois = linha(gs, 'r1');
    for (const c of ['id', 'barbeiroId', 'telefone', 'apelido', 'origem', 'criadoEm', 'status']) assert.equal(depois[c], antes[c], c);
    assert.equal(depois.data, dia(4));
    assert.equal(depois.hora, '15:30');
    assert.notEqual(depois.atualizadoEm, '');
    assert.equal(gs.abas.Reservas.linhas.length, 4, 'nenhuma linha nova');
  });

  test('reagendarDono: horário ocupado, inexistente, cancelado, igual ao atual e passado = erro público', () => {
    const gs = montar();
    const p = (extra) => gs.post(Object.assign({ acao: 'reagendarDono', chave: gs.chave, id: 'r1', data: dia(2), hora: '11:00' }, extra));
    assert.equal(p({}).erro, 'Esse horário não está livre para o barbeiro.', 'r2 já ocupa 11:00');
    assert.equal(p({ hora: '20:00' }).erro, 'Esse horário não está livre para o barbeiro.', 'fora do expediente');
    assert.equal(p({ id: 'nao-existe' }).erro, 'Agendamento não encontrado.');
    assert.equal(p({ id: 'c1', hora: '12:00' }).erro, 'Esse agendamento já foi cancelado.');
    assert.equal(p({ hora: '10:00' }).erro, 'Esse já é o horário do agendamento.');
    assert.equal(p({ data: dia(-1), hora: '12:00' }).erro, 'Escolha uma data de hoje em diante.');
    assert.equal(linha(gs, 'r1').hora, '10:00', 'nada mudou');
  });

  test('reagendarDono: data e hora com formato errado são recusadas', () => {
    const gs = montar();
    const p = (extra) => gs.post(Object.assign({ acao: 'reagendarDono', chave: gs.chave, id: 'r1', data: dia(4), hora: '12:00' }, extra));
    for (const data of ['2026-1-1', '04/12/2026', '2026-02-30', '', 'amanhã']) assert.equal(p({ data }).erro, 'Data inválida.', data);
    for (const hora of ['9:00', '24:00', '12:60', '12h', '']) assert.equal(p({ hora }).erro, 'Horário inválido.', hora);
  });

  test('reagendarDono: o próprio horário não bloqueia o vizinho (adiantar meia hora)', () => {
    const gs = montar();
    assert.equal(gs.post({ acao: 'reagendarDono', chave: gs.chave, id: 'r2', data: dia(2), hora: '11:30' }).ok, true);
    assert.equal(gs.post({ acao: 'reagendarDono', chave: gs.chave, id: 'r2', data: dia(2), hora: '11:00' }).ok, true);
  });

  test('respeitam a trava: agenda ocupada = nada gravado; escrita só com a trava na mão', () => {
    const gs = montar();
    const original = gs.ctx.LockService;
    try {
      gs.ctx.LockService = { getScriptLock: () => ({ tryLock: () => false, releaseLock: () => { throw new Error('não travou'); } }) };
      assert.equal(gs.post({ acao: 'cancelarDono', chave: gs.chave, id: 'r1' }).erro, 'A agenda está ocupada. Tente de novo.');
      assert.equal(gs.post({ acao: 'reagendarDono', chave: gs.chave, id: 'r1', data: dia(4), hora: '15:00' }).erro, 'A agenda está ocupada. Tente de novo.');
      assert.equal(linha(gs, 'r1').status, 'confirmado');
      assert.equal(linha(gs, 'r1').data, dia(2));

      let travado = false;
      const eventos = [];
      gs.ctx.LockService = {
        getScriptLock: () => ({
          tryLock: () => { eventos.push('trava'); travado = true; return true; },
          releaseLock: () => { eventos.push('solta'); travado = false; },
        }),
      };
      const aba = gs.abas.Reservas;
      const getRange = aba.getRange;
      const escritas = [];
      aba.getRange = (...a) => {
        const r = getRange(...a);
        const setValue = r.setValue;
        r.setValue = (v) => { escritas.push(travado); return setValue.call(r, v); };
        return r;
      };
      assert.equal(gs.post({ acao: 'reagendarDono', chave: gs.chave, id: 'r1', data: dia(4), hora: '15:00' }).ok, true);
      assert.equal(gs.post({ acao: 'cancelarDono', chave: gs.chave, id: 'r1' }).ok, true);
      assert.deepEqual(eventos, ['trava', 'solta', 'trava', 'solta']);
      assert.ok(escritas.length >= 5 && escritas.every(Boolean), 'toda escrita aconteceu com a trava');
      // erro público dentro da trava também solta a trava
      eventos.length = 0;
      assert.equal(gs.post({ acao: 'cancelarDono', chave: gs.chave, id: 'r1' }).ok, false);
      assert.deepEqual(eventos, ['trava', 'solta']);
    } finally {
      gs.ctx.LockService = original;
    }
  });
});

// ---------------------------------------------------------------------------
// src/planilha.js
// ---------------------------------------------------------------------------
const abertas = [];
after(async () => {
  for (const f of abertas) await f.fechar().catch(() => {});
});

function reservasExemplo() {
  const d1 = diaUtil(1);
  return [
    { id: 'r1', barbeiroId: 'br01', telefone: '11911112222', apelido: 'Ana', data: d1, hora: '10:00', status: 'confirmado', origem: 'whatsapp' },
    { id: 'r2', barbeiroId: 'br01', telefone: '11933334444', apelido: 'Bia', data: d1, hora: '11:00', status: 'confirmado', origem: 'painel' },
    { id: 'c1', barbeiroId: 'br01', telefone: '11955556666', apelido: 'Edu', data: d1, hora: '15:00', status: 'cancelado', origem: 'whatsapp' },
  ];
}

async function falsaNoAr(opcoes = {}) {
  const falsa = criarPlanilhaFalsa(Object.assign({ chave: CHAVE, reservas: reservasExemplo() }, opcoes));
  abertas.push(falsa);
  const url = await falsa.ouvir();
  return { falsa, url };
}
const contar = (falsa, acao) => falsa.dados.chamadas.filter((c) => c.acao === acao).length;

describe('cliente HTTP: cancelarDono / reagendarDono / livres', () => {
  test('POST com a chave no corpo (nunca na URL) e reserva validada', async () => {
    const { falsa, url } = await falsaNoAr();
    const planilha = new Planilha({ url, chave: CHAVE });
    const r = await planilha.cancelarDono('r1');
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.reserva.status, 'cancelado');
    assert.equal(r.barbearia, 'Barbearia Teste');
    const c = falsa.dados.chamadas.at(-1);
    assert.equal(c.metodo, 'POST');
    assert.equal(c.corpo.chave, CHAVE);
    assert.deepEqual(Object.keys(c.corpo).sort(), ['acao', 'chave', 'id']);
    assert.ok(!c.url.includes(CHAVE));
  });

  test('escrita tem UMA tentativa só (timeout não repete)', async () => {
    const { falsa, url } = await falsaNoAr({ atrasoMs: 150 });
    const planilha = new Planilha({ url, chave: CHAVE, timeoutMs: 30, esperaMs: 0 });
    const a = await planilha.cancelarDono('r1');
    const b = await planilha.reagendarDono('r2', diaUtil(1), '16:00');
    assert.equal(a.ok, false);
    assert.equal(a.conexao, true);
    assert.match(a.erro, /Atualize a agenda/);
    assert.equal(b.ok, false);
    assert.equal(contar(falsa, 'cancelarDono'), 1);
    assert.equal(contar(falsa, 'reagendarDono'), 1);
  });

  test('depois de escrever, o cache da agenda e o da loja/contexto são descartados', async () => {
    const { falsa, url } = await falsaNoAr();
    const planilha = new Planilha({ url, chave: CHAVE });
    await planilha.agendamentos({ de: HOJE });
    await planilha.loja();
    await planilha.agendamentos({ de: HOJE });
    await planilha.loja();
    assert.equal(contar(falsa, 'agendamentos'), 1);
    assert.equal(contar(falsa, 'barbearia'), 1);
    assert.equal((await planilha.reagendarDono('r1', diaUtil(1), '16:00')).ok, true);
    const lista = await planilha.agendamentos({ de: HOJE });
    await planilha.loja();
    assert.equal(contar(falsa, 'agendamentos'), 2, 'agenda relida');
    assert.equal(contar(falsa, 'barbearia'), 2, 'loja (horários ocupados) relida');
    assert.equal(lista.agendamentos.find((x) => x.id === 'r1').hora, '16:00');
    // recusa da planilha também descarta (a agenda pode ter mudado por outro lado)
    await planilha.cancelarDono('c1');
    await planilha.agendamentos({ de: HOJE });
    assert.equal(contar(falsa, 'agendamentos'), 3);
  });

  test('leitura em voo antes da escrita não repõe dado velho no cache', async () => {
    const { falsa, url } = await falsaNoAr({ atrasoMs: 40 });
    const planilha = new Planilha({ url, chave: CHAVE });
    const lendo = planilha.agendamentos({ de: HOJE });
    await new Promise((ok) => setTimeout(ok, 5));
    await planilha.cancelarDono('r1');
    await lendo;
    await planilha.agendamentos({ de: HOJE });
    assert.equal(contar(falsa, 'agendamentos'), 2);
  });

  test('erros: id/data/hora inválidos não chamam a planilha; recusa interna vira genérica', async () => {
    const { falsa, url } = await falsaNoAr();
    const logs = [];
    const planilha = new Planilha({ url, chave: CHAVE, log: (...a) => logs.push(a.join(' ')) });
    assert.equal((await planilha.cancelarDono('a b')).erro, 'Agendamento inválido.');
    assert.equal((await planilha.reagendarDono('r1', '2026-1-1', '10:00')).erro, 'Data inválida.');
    assert.equal((await planilha.reagendarDono('r1', diaUtil(1), '25:00')).erro, 'Horário inválido.');
    assert.equal(falsa.dados.chamadas.length, 0);
    assert.equal((await new Planilha({ url, chave: '' }).cancelarDono('r1')).semChave, true);
    assert.equal((await planilha.cancelarDono('nao-existe')).erro, 'Agendamento não encontrado.');
    falsa.comportamento.erroInterno = 'TypeError linha 42 C:\\segredo';
    const r = await planilha.cancelarDono('r1');
    falsa.comportamento.erroInterno = null;
    assert.equal(r.erro, 'A planilha recusou o pedido.');
    assert.ok(logs.every((l) => !l.includes('segredo')));
  });

  test('livres: só os horários do barbeiro pedido, via ação "livres"', async () => {
    const { falsa, url } = await falsaNoAr({
      barbeiros: [
        { id: 'br01', nome: 'Zé', config: { diasSemana: [0, 1, 2, 3, 4, 5, 6], inicio: '09:00', fim: '11:00', duracao: 30, intervalo: 0 } },
        { id: 'br02', nome: 'Léo', config: { diasSemana: [0, 1, 2, 3, 4, 5, 6], inicio: '14:00', fim: '15:00', duracao: 30, intervalo: 0 } },
      ],
      reservas: [{ id: 'r1', barbeiroId: 'br01', telefone: '11911112222', apelido: 'Ana', data: dia(2), hora: '09:30', status: 'confirmado' }],
    });
    const planilha = new Planilha({ url, chave: CHAVE });
    assert.deepEqual(await planilha.livres(dia(2), 'br01'), { ok: true, horarios: ['09:00', '10:00', '10:30'] });
    assert.deepEqual(await planilha.livres(dia(2), 'br02'), { ok: true, horarios: ['14:00', '14:30'] });
    assert.equal(falsa.dados.chamadas.at(-1).corpo.barbeiro, 'br02');
    assert.equal((await planilha.livres('ontem', 'br01')).ok, false);
  });
});

// ---------------------------------------------------------------------------
// Rotas do painel
// ---------------------------------------------------------------------------
function pedir(porta, { metodo = 'GET', caminho = '/', cabecalhos = {}, corpo } = {}) {
  return new Promise((ok, falha) => {
    const req = http.request(
      { host: '127.0.0.1', port: porta, method: metodo, path: caminho, headers: Object.assign({ Host: '127.0.0.1:' + porta }, cabecalhos) },
      (res) => {
        let t = '';
        res.on('data', (c) => (t += c));
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(t); } catch (e) { json = null; }
          ok({ status: res.statusCode, texto: t, json });
        });
      }
    );
    req.on('error', falha);
    if (corpo !== undefined) req.write(corpo);
    req.end();
  });
}

/** WhatsApp de mentira: status controlado pelo teste, envios registrados. */
function whatsappFalso() {
  const w = {
    status: 'desconectado',
    enviados: [],
    falhar: false,
    atrasoMs: 0,
    resumo: () => ({ status: w.status }),
    enviarAviso: async (telefone, texto) => {
      w.enviados.push([telefone, texto]);
      if (w.atrasoMs) await new Promise((ok) => setTimeout(ok, w.atrasoMs));
      return w.falhar ? { enviado: false, motivo: 'O WhatsApp não aceitou a mensagem agora.' } : { enviado: true, motivo: '' };
    },
  };
  return w;
}

async function subirPainel() {
  const { falsa, url } = await falsaNoAr();
  const logs = [];
  const planilha = new Planilha({ url, chave: CHAVE, log: (...a) => logs.push(a.join(' ')) });
  const cfg = Object.assign(config.ler({ arquivo: path.join(os.tmpdir(), 'nao-existe.env'), ambiente: {} }), { chaveBot: CHAVE, painelPorta: 0 });
  const whatsapp = whatsappFalso();
  const app = criarServidor({
    cfg,
    planilha,
    whatsapp,
    log: (...a) => logs.push(a.join(' ')),
    estado: new Estado({ pasta: fs.mkdtempSync(path.join(os.tmpdir(), 'marcaai-editar-')) }),
    conversa: { simular: async () => ({ mensagens: [] }), esquecerSimulacao: () => {} },
    salvarNumero: () => {},
  });
  const srv = await new Promise((ok) => {
    const s = app.listen(0, '127.0.0.1', () => ok(s));
  });
  cfg.painelPorta = srv.address().port;
  const porta = cfg.painelPorta;
  const post = (caminho, obj, extra = {}) => pedir(porta, {
    metodo: 'POST', caminho, corpo: typeof obj === 'string' ? obj : JSON.stringify(obj),
    cabecalhos: Object.assign({ 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:' + porta }, extra),
  });
  const get = (caminho) => pedir(porta, { caminho });
  return { srv, falsa, porta, logs, whatsapp, post, get };
}

describe('rotas: cancelar, reagendar, livres e avisar', () => {
  let ctx;
  before(async () => {
    ctx = await subirPainel();
  });
  after(() => ctx.srv.close());

  test('validação de entrada → 400 sem chamar a planilha; só JSON e mesma origem', async () => {
    const antes = ctx.falsa.dados.chamadas.length;
    const casos = [
      ['/api/agendamentos/cancelar', {}],
      ['/api/agendamentos/cancelar', { id: 'a b' }],
      ['/api/agendamentos/cancelar', { id: 123 }],
      ['/api/agendamentos/cancelar', { id: 'x'.repeat(41) }],
      ['/api/agendamentos/reagendar', { id: 'r1', data: '2026-1-1', hora: '10:00' }],
      ['/api/agendamentos/reagendar', { id: 'r1', data: dia(-1), hora: '10:00' }],
      ['/api/agendamentos/reagendar', { id: 'r1', data: dia(31), hora: '10:00' }],
      ['/api/agendamentos/reagendar', { id: 'r1', data: '2026-02-30', hora: '10:00' }],
      ['/api/agendamentos/reagendar', { id: 'r1', data: dia(2), hora: '9:00' }],
      ['/api/agendamentos/reagendar', { id: 'r1', data: dia(2) }],
      ['/api/agendamentos/avisar', { id: 'r1', tipo: 'outro' }],
      ['/api/agendamentos/avisar', { id: '<b>', tipo: 'cancelado' }],
    ];
    for (const [rota, corpo] of casos) {
      const r = await ctx.post(rota, corpo);
      assert.equal(r.status, 400, rota + ' ' + JSON.stringify(corpo) + ' → ' + r.texto);
      assert.equal(r.json.ok, false);
    }
    for (const q of ['', '?barbeiroId=a%20b', '?barbeiroId=br01&data=ontem', '?barbeiroId=br01&data=' + dia(40)]) {
      assert.equal((await ctx.get('/api/agendamentos/livres' + q)).status, 400, q);
    }
    assert.equal(ctx.falsa.dados.chamadas.length, antes, 'nenhuma ida à planilha');
    assert.equal((await ctx.post('/api/agendamentos/cancelar', { id: 'r1' }, { Origin: 'http://evil.example' })).status, 403);
    const texto = await pedir(ctx.porta, { metodo: 'POST', caminho: '/api/agendamentos/cancelar', corpo: '{"id":"r1"}', cabecalhos: { 'Content-Type': 'text/plain' } });
    assert.equal(texto.status, 415);
    assert.equal(ctx.falsa.dados.reservas.find((x) => x.id === 'r1').status, 'confirmado');
  });

  test('livres: dias com vaga do barbeiro (sem data) e horários do dia (com data)', async () => {
    const d = await ctx.get('/api/agendamentos/livres?barbeiroId=br01');
    assert.equal(d.status, 200, d.texto);
    assert.ok(d.json.dias.length > 0);
    assert.ok(d.json.dias.every((x) => x >= HOJE && x <= dia(30)));
    assert.ok(d.json.dias.every((x) => {
      const [a, m, dd] = x.split('-').map(Number);
      const s = new Date(a, m - 1, dd, 12).getDay();
      return s >= 2 && s <= 6;
    }), 'só dias em que o Zé atende');
    const h = await ctx.get('/api/agendamentos/livres?barbeiroId=br01&data=' + diaUtil(1));
    assert.equal(h.status, 200);
    assert.ok(!h.json.horarios.includes('10:00') && !h.json.horarios.includes('11:00'), 'ocupados ficam de fora');
    assert.ok(h.json.horarios.includes('09:00'));
    assert.deepEqual((await ctx.get('/api/agendamentos/livres?barbeiroId=ninguem')).json, { ok: true, dias: [] });
  });

  test('reagendar com WhatsApp desconectado: grava, invalida o cache, devolve a prévia e loga sem telefone', async () => {
    const d1 = diaUtil(1);
    const antes = await ctx.get('/api/agendamentos?periodo=todos');
    assert.equal(antes.json.agendamentos.find((x) => x.id === 'r1').hora, '10:00');
    const r = await ctx.post('/api/agendamentos/reagendar', { id: 'r1', data: d1, hora: '16:00' });
    assert.equal(r.status, 200, r.texto);
    assert.equal(r.json.reserva.hora, '16:00');
    assert.equal(r.json.reserva.id, 'r1');
    assert.equal(r.json.aviso.tipo, 'reagendado');
    assert.equal(r.json.aviso.whatsappConectado, false);
    assert.equal(r.json.aviso.texto, textoAviso('reagendado', { apelido: 'Ana', barbearia: 'Barbearia Teste', data: d1, hora: '16:00' }));
    const depois = await ctx.get('/api/agendamentos?periodo=todos');
    assert.equal(depois.json.agendamentos.find((x) => x.id === 'r1').hora, '16:00', 'GET não devolveu o cache velho');
    assert.equal(ctx.whatsapp.enviados.length, 0, 'nada enviado sem clique');
    assert.ok(ctx.logs.some((l) => l.includes('reagendado pelo dono') && l.includes('***2222')));
    assert.ok(ctx.logs.every((l) => !l.includes('11911112222')));
  });

  test('horário ocupado e erro interno → mensagem pública ou genérica, sem detalhe', async () => {
    const d1 = diaUtil(1);
    const ocupado = await ctx.post('/api/agendamentos/reagendar', { id: 'r2', data: d1, hora: '16:00' });
    assert.equal(ocupado.status, 409);
    assert.equal(ocupado.json.erro, 'Esse horário não está livre para o barbeiro.');
    ctx.falsa.comportamento.erroInterno = 'ReferenceError em Codigo.gs C:\\segredo ' + CHAVE;
    try {
      const r = await ctx.post('/api/agendamentos/cancelar', { id: 'r2' });
      assert.equal(r.status, 409);
      assert.equal(r.json.erro, 'A planilha recusou o pedido.');
      assert.ok(!r.texto.includes('segredo') && !r.texto.includes(CHAVE));
    } finally {
      ctx.falsa.comportamento.erroInterno = null;
    }
    assert.equal((await ctx.post('/api/agendamentos/cancelar', { id: 'nao-existe' })).json.erro, 'Agendamento não encontrado.');
  });

  test('avisar com WhatsApp desconectado: não envia e diz que a alteração está salva', async () => {
    ctx.whatsapp.status = 'desconectado';
    const r = await ctx.post('/api/agendamentos/avisar', { id: 'r1', tipo: 'reagendado' });
    assert.equal(r.status, 200);
    assert.deepEqual([r.json.ok, r.json.enviado], [true, false]);
    assert.match(r.json.motivo, /desconectado/);
    assert.equal(ctx.whatsapp.enviados.length, 0);
  });

  test('avisar sem alteração feita pelo painel, ou com o tipo trocado → 404, nada enviado', async () => {
    ctx.whatsapp.status = 'conectado';
    assert.equal((await ctx.post('/api/agendamentos/avisar', { id: 'r2', tipo: 'cancelado' })).status, 404);
    assert.equal((await ctx.post('/api/agendamentos/avisar', { id: 'r1', tipo: 'cancelado' })).status, 404);
    assert.equal(ctx.whatsapp.enviados.length, 0);
  });

  test('avisar conectado: uma mensagem por clique, com o texto exato da prévia; clique repetido não reenvia', async () => {
    ctx.whatsapp.status = 'conectado';
    ctx.whatsapp.atrasoMs = 30;
    const cancelado = await ctx.post('/api/agendamentos/cancelar', { id: 'r2' });
    assert.equal(cancelado.status, 200, cancelado.texto);
    assert.equal(cancelado.json.aviso.whatsappConectado, true);
    const previa = cancelado.json.aviso.texto;
    // dois cliques quase juntos
    const [a, b] = await Promise.all([
      ctx.post('/api/agendamentos/avisar', { id: 'r2', tipo: 'cancelado' }),
      ctx.post('/api/agendamentos/avisar', { id: 'r2', tipo: 'cancelado' }),
    ]);
    assert.deepEqual([a.json.enviado, b.json.enviado].sort(), [false, true]);
    const c = await ctx.post('/api/agendamentos/avisar', { id: 'r2', tipo: 'cancelado' });
    assert.equal(c.json.enviado, false);
    assert.match(c.json.motivo, /já foi avisado/);
    assert.deepEqual(ctx.whatsapp.enviados, [['11933334444', previa]]);
    assert.ok(ctx.logs.some((l) => l.includes('aviso cancelado') && l.includes('enviado') && l.includes('***4444')));
    assert.ok(ctx.logs.every((l) => !l.includes('11933334444')));
    ctx.whatsapp.atrasoMs = 0;
  });

  test('falha no envio não desfaz o cancelamento e permite tentar de novo', async () => {
    ctx.falsa.dados.reservas.push({ id: 'r9', barbeiroId: 'br01', telefone: '11977778888', apelido: 'Gil', data: diaUtil(1), hora: '17:00', status: 'confirmado' });
    ctx.whatsapp.status = 'conectado';
    ctx.whatsapp.falhar = true;
    assert.equal((await ctx.post('/api/agendamentos/cancelar', { id: 'r9' })).status, 200);
    const r = await ctx.post('/api/agendamentos/avisar', { id: 'r9', tipo: 'cancelado' });
    assert.deepEqual([r.json.ok, r.json.enviado], [true, false]);
    assert.match(r.json.motivo, /A alteração já está salva/);
    assert.equal(ctx.falsa.dados.reservas.find((x) => x.id === 'r9').status, 'cancelado', 'continua cancelado');
    ctx.whatsapp.falhar = false;
    assert.equal((await ctx.post('/api/agendamentos/avisar', { id: 'r9', tipo: 'cancelado' })).json.enviado, true);
    assert.equal(ctx.whatsapp.enviados.filter((e) => e[0] === '11977778888').length, 2, 'cada clique, uma tentativa');
  });
});

// ---------------------------------------------------------------------------
// Texto do aviso e envio pelo WhatsApp
// ---------------------------------------------------------------------------
describe('texto do aviso', () => {
  test('modelos de reagendamento e cancelamento', () => {
    assert.equal(textoAviso('reagendado', { apelido: 'Ana', barbearia: 'Barbearia Única', data: '2026-12-04', hora: '10:00' }),
      'Olá, Ana! Seu horário na Barbearia Única passou para *sexta, 04/12 às 10:00*. Se não puder, é só responder aqui.');
    assert.equal(textoAviso('cancelado', { apelido: 'Ana', barbearia: 'Barbearia Única', data: '2026-12-06', hora: '09:30' }),
      'Olá, Ana! Seu horário de *domingo, 06/12 às 09:30* foi cancelado. Quando quiser marcar de novo, é só mandar *oi*.');
    assert.match(textoAviso('cancelado', { apelido: '', data: '2026-12-06', hora: '09:30' }), /^Olá! Seu horário/);
    assert.throws(() => textoAviso('outro', {}));
  });

  test('apelido não injeta marcação nem quebra de linha', () => {
    const t = textoAviso('cancelado', { apelido: '*Ana*\n_x_ ~y~', data: '2026-12-06', hora: '09:30' });
    assert.ok(t.startsWith('Olá, Anax y!'), t);
    assert.ok(!t.includes('\n'));
  });

  test('dia da semana segue America/Sao_Paulo, qualquer que seja o fuso da máquina', () => {
    const original = process.env.TZ;
    const esperado = textoAviso('reagendado', { apelido: 'Ana', barbearia: 'B', data: '2026-12-04', hora: '23:30' });
    try {
      for (const tz of ['UTC', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'America/Sao_Paulo']) {
        process.env.TZ = tz;
        assert.equal(textoAviso('reagendado', { apelido: 'Ana', barbearia: 'B', data: '2026-12-04', hora: '23:30' }), esperado, tz);
      }
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
    assert.match(esperado, /sexta, 04\/12 às 23:30/);
    assert.equal(Agenda.descreverData('2026-12-04'), 'Sexta, 04/12');
    const fonte = lerFonte(path.join(__dirname, '..', 'src', 'avisos.js'));
    assert.doesNotMatch(fonte, /toISOString|getUTC|new Date\(\)/);
  });
});

describe('WhatsApp.enviarAviso', () => {
  function montar(status, existe = true) {
    const logs = [];
    const enviadas = [];
    const wa = new WhatsApp({ pastaSessao: fs.mkdtempSync(path.join(os.tmpdir(), 'marcaai-aviso-')), atrasoDigitando: false, log: (...a) => logs.push(a.join(' ')) });
    wa.info.status = status;
    wa.sock = {
      sendMessage: async (jid, c) => { enviadas.push([jid, c.text]); return { key: { id: 'A1' } }; },
      sendPresenceUpdate: async () => {},
      onWhatsApp: async (jid) => [{ jid: jid.replace('5511988887777', '551188887777'), exists: existe }],
    };
    return { wa, logs, enviadas };
  }

  test('desconectado: não envia nada', async () => {
    const { wa, enviadas } = montar('desconectado');
    assert.deepEqual(await wa.enviarAviso('11988887777', 'oi'), { enviado: false, motivo: 'O WhatsApp do bot está desconectado.' });
    wa.sock = null;
    wa.info.status = 'conectado';
    assert.equal((await wa.enviarAviso('11988887777', 'oi')).enviado, false);
    assert.equal(enviadas.length, 0);
  });

  test('conectado: uma mensagem, no JID que o WhatsApp confirma, log sem telefone completo', async () => {
    const { wa, enviadas, logs } = montar('conectado');
    assert.deepEqual(await wa.enviarAviso('11988887777', 'Olá, Ana!'), { enviado: true, motivo: '' });
    assert.deepEqual(enviadas, [['551188887777@s.whatsapp.net', 'Olá, Ana!']]);
    assert.ok(wa.enviadas.has('A1'), 'eco do próprio aviso não pausa a conversa');
    assert.ok(logs.every((l) => !l.includes('988887777') && !l.includes('88887777@')));
  });

  test('número sem WhatsApp ou inválido: não envia', async () => {
    const semConta = montar('conectado', false);
    assert.equal((await semConta.wa.enviarAviso('11988887777', 'oi')).motivo, 'Esse número não tem WhatsApp.');
    assert.equal((await semConta.wa.enviarAviso('123', 'oi')).motivo, 'Telefone do cliente inválido.');
    assert.equal(semConta.enviadas.length, 0);
  });
});

// ---------------------------------------------------------------------------
// Painel (arquivos estáticos)
// ---------------------------------------------------------------------------
describe('painel: botões e popup', () => {
  const pub = path.join(__dirname, '..', 'public');
  const html = lerFonte(path.join(pub, 'painel.html'));
  const js = lerFonte(path.join(pub, 'painel.js'));
  const css = lerFonte(path.join(pub, 'painel.css'));
  const popupJs = js.slice(js.indexOf('// --- popup: editar / cancelar'), js.indexOf('async function acao('));

  test('popup não monta HTML com dado externo: só el()/textContent', () => {
    assert.ok(popupJs.length > 1000, 'bloco do popup encontrado');
    assert.doesNotMatch(js, /\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|DOMParser|createContextualFragment/);
    assert.doesNotMatch(popupJs, /\.html\(|srcdoc|\.setAttribute\('on/);
    assert.match(html, /<dialog class="popup" id="popup" aria-labelledby="popTitulo">/);
    const dialogo = html.slice(html.indexOf('<dialog'), html.indexOf('</dialog>'));
    assert.match(dialogo, /<div id="popCorpo"><\/div>/, 'corpo vazio no HTML; conteúdo só pelo JS');
  });

  test('Editar e Cancelar só nos agendados, à direita, sem mudar as colunas existentes', () => {
    assert.match(js, /const editavel = !cancelado/);
    assert.match(js, /li\.append\(quando, corpo\);\n    if \(editavel\)/);
    assert.match(css, /\.agenda \.item\.com-acoes \{ grid-template-columns: 6\.5rem minmax\(0, 1fr\) auto; \}/);
    assert.match(css, /\.agenda \.item \{ display: grid; grid-template-columns: 6\.5rem minmax\(0, 1fr\);/, 'layout original intacto');
  });

  test('Esc, clique fora e foco preso', () => {
    assert.match(popupJs, /popup\.showModal\(\)/, 'modal nativo: Esc fecha e o resto da página fica inerte');
    assert.match(popupJs, /if \(e\.target === popup\) fecharPopup\(\)/);
    assert.match(popupJs, /e\.key !== 'Tab'/);
    assert.match(css, /dialog\.popup \{ padding: 0;/);
  });

  test('decisão de avisar na própria janela: "e avisar" / "sem avisar", Voltar discreto, separadores', () => {
    assert.match(popupJs, /abrirPopup\('Cancelar horário\?', origem\)/);
    assert.match(popupJs, /rodapeDecisao\(corpo, 'Cancelar sem avisar', 'Cancelar e avisar', 'perigo', 'perigo cheio'\)/);
    assert.match(popupJs, /rodapeDecisao\(corpo, 'Salvar sem avisar', 'Salvar e avisar', 'primario', 'primario cheio'\)/);
    assert.match(popupJs, /botaoPop\('Voltar', 'discreto'\)/);
    assert.match(popupJs, /const SEM_WHATSAPP = 'WhatsApp desconectado: não dá para avisar agora\.'/);
    assert.match(popupJs, /botaoAviso\.botao\.disabled = !ligado \|\| !botaoAviso\.pronto\(\)/, 'com aviso: bloqueado sem WhatsApp');
    assert.doesNotMatch(popupJs, /livre para outros clientes|Autorizar o bot/);
    assert.ok((popupJs.match(/separador\(\)/g) || []).length >= 5, 'linhas entre dados / mensagem / botões');
    assert.match(css, /\.pop-sep \{ border: 0; border-top: 1px solid var\(--line\);/);
    // as duas opções gravam; só "e avisar" passa avisar=true
    for (const verbo of ['cancelar', 'reagendar']) assert.equal(js.split("'/api/agendamentos/" + verbo + "'").length - 1, 1, verbo);
    assert.match(popupJs, /sem\.onclick = \(\) => executar\(false\);\n\s+com\.onclick = \(\) => executar\(true\);/);
  });

  test('aviso só no clique: rota chamada em um único lugar, e só se o texto do servidor for o da prévia', () => {
    assert.equal(js.split("'/api/agendamentos/avisar'").length - 1, 1);
    const fn = popupJs.slice(popupJs.indexOf('async function avisarCliente'), popupJs.indexOf('/** Já gravou'));
    assert.ok(fn.includes("'/api/agendamentos/avisar'"));
    const concluir = popupJs.slice(popupJs.indexOf('function concluir('), popupJs.indexOf('function abrirCancelar('));
    assert.match(concluir, /if \(!avisar\) \{ msgPop\(nota, 'Cliente não avisado\.'\); return; \}/);
    assert.match(concluir, /if \(aviso\.texto !== previaMostrada\)/);
    assert.ok(concluir.indexOf('aviso.texto !== previaMostrada') < concluir.lastIndexOf('avisarCliente(r.reserva.id'));
    assert.match(popupJs, /el\('blockquote', 'previa', previa\)/);
  });

  test('prévia do painel é idêntica ao texto que o servidor envia (src/avisos.js)', () => {
    const vm = require('vm');
    const trecho = js.slice(js.indexOf('// <aviso>'), js.indexOf('// </aviso>'));
    assert.ok(trecho.includes('function textoAvisoPainel'));
    const caixa = {};
    vm.runInNewContext(trecho + '\nthis.textoAvisoPainel = textoAvisoPainel;', caixa);
    const casos = [
      { apelido: 'Ana', barbearia: 'Barbearia Única', data: '2026-12-04', hora: '10:00' },
      { apelido: '', barbearia: '', data: '2026-12-06', hora: '09:30' },
      { apelido: '*Ana*\n_x_ ~y~\u200b', barbearia: 'Loja *Top*', data: '2027-01-02', hora: '18:30' },
      { apelido: 'x'.repeat(50), barbearia: 'y'.repeat(100), data: '2026-02-28', hora: '23:59' },
      { apelido: '  Zé  ', barbearia: 'Barbearia do Zé', data: '2026-12-08', hora: '08:00' },
    ];
    for (const c of casos) {
      for (const tipo of ['reagendado', 'cancelado']) assert.equal(caixa.textoAvisoPainel(tipo, c), textoAviso(tipo, c), tipo + ' ' + JSON.stringify(c));
    }
  });

  test('botões da agenda pintados: Editar neutro/primário, Cancelar perigo, com texto', () => {
    assert.match(js, /el\('button', 'editar', 'Editar'\)/);
    assert.match(js, /el\('button', 'perigo', 'Cancelar'\)/);
    assert.match(css, /\.agenda \.acoes \.editar \{ color: var\(--gold\); border-color: #6b5426; background: #1f1a10; \}/);
    assert.match(css, /\.agenda \.acoes \.perigo \{ color: #f08a83; border-color: #7a2f2a; background: #241414; \}/);
  });
});
