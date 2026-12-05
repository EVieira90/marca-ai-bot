/*
 * horarios-barbeiro.test.js — o dono edita dias e horários de atendimento pelo painel.
 *  - Codigo.gs de verdade (sandbox): salvarConfigBarbeiro com chave, trava e cada limite.
 *  - Cliente HTTP (src/planilha.js): uma tentativa, chave no corpo, cache de loja/contexto descartado.
 *  - Rotas do painel: GET /api/config pelo cache, POST /api/config/barbeiro com erro por campo.
 *  - Painel: prévia (função pura, rodada isolada) e montagem só com textContent.
 */
'use strict';

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

// Lê um arquivo-fonte com fim de linha LF, mesmo em checkout Windows (core.autocrlf=true deixa CRLF).
const lerFonte = (arquivo) => fs.readFileSync(arquivo, 'utf8').replace(/\r\n/g, '\n');

const { criarPlanilhaPronta } = require('./apps-script-falso');
const { criarPlanilhaFalsa, CONFIG_ZE } = require('./planilha-falsa');
const { Planilha, validarConfigBarbeiro, ERROS_CONFIG, LIMITES_CONFIG } = require('../src/planilha');
const { criarServidor } = require('../src/servidor');
const { Estado } = require('../src/estado');
const Agenda = require('../src/agenda');
const config = require('../src/config');

const CHAVE = 'chave-horarios-1234567890abcdef';
const NOVA = { diasSemana: [1, 2, 3], inicio: '10:00', fim: '16:00', duracao: 45, intervalo: 15 };

// ---------------------------------------------------------------------------
// Codigo.gs
// ---------------------------------------------------------------------------
describe('Codigo.gs: salvarConfigBarbeiro', () => {
  function montar() {
    const gs = criarPlanilhaPronta();
    // barbeiro de outra barbearia (linha antiga/inativa): não pode ser alterado por esta
    gs.ctx.adicionar('Barbeiros', {
      id: 'brX', barbeariaId: 'bbOutra', nome: 'Fora', telefone: '11900000000', papel: 'barbeiro',
      diasSemana: '1', inicio: '08:00', fim: '09:00', duracao: '30', intervalo: '0', ativo: 'sim',
    });
    return gs;
  }
  const linha = (gs, id) => {
    const t = gs.abas.Barbeiros.linhas;
    const l = t.find((x) => x[0] === id);
    return Object.fromEntries(t[0].map((c, i) => [c, l[i] === undefined ? '' : String(l[i])]));
  };
  const pedido = (gs, extra) => Object.assign({ acao: 'salvarConfigBarbeiro', chave: gs.chave, barbeiroId: 'br1',
    diasSemana: [2, 3, 4, 5, 6], inicio: '09:00', fim: '18:00', duracao: 30, intervalo: 0 }, extra);

  test('grava e devolve a config salva no formato de configDe', () => {
    const gs = montar();
    const antes = linha(gs, 'br1');
    const r = gs.post(pedido(gs, { diasSemana: [6, 2, 4], inicio: '10:00', fim: '16:30', duracao: 45, intervalo: 15 }));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.barbeiro, { id: 'br1', nome: 'Zé', config: { diasSemana: [2, 4, 6], inicio: '10:00', fim: '16:30', duracao: 45, intervalo: 15 } });
    const l = linha(gs, 'br1');
    assert.deepEqual([l.diasSemana, l.inicio, l.fim, l.duracao, l.intervalo], ['2,4,6', '10:00', '16:30', '45', '15']);
    assert.match(l.atualizadoEm, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    for (const c of ['id', 'barbeariaId', 'nome', 'telefone', 'senhaHash', 'sal', 'papel', 'ativo', 'criadoEm']) assert.equal(l[c], antes[c], c);
    // a próxima leitura do bot já usa a config nova
    const loja = gs.post({ acao: 'contexto', chave: gs.chave, telefone: '11988887777' });
    assert.deepEqual(loja.barbeiros.find((b) => b.id === 'br1').config, r.barbeiro.config);
    assert.equal(gs.abas.Barbeiros.linhas.length, 3, 'nenhuma linha nova');
  });

  test('exige a chave do bot e só por POST', () => {
    const gs = montar();
    const antes = linha(gs, 'br1');
    assert.equal(gs.post(pedido(gs, { chave: undefined })).erro, 'Chave do bot inválida.');
    assert.equal(gs.post(pedido(gs, { chave: '' })).erro, 'Chave do bot inválida.');
    assert.equal(gs.post(pedido(gs, { chave: 'errada-errada-errada-123' })).erro, 'Chave do bot inválida.');
    const porGet = gs.get({ acao: 'salvarConfigBarbeiro', chave: gs.chave, barbeiroId: 'br1', inicio: '10:00', fim: '11:00', duracao: '30', intervalo: '0' });
    assert.equal(porGet.erro, 'Use POST para esta ação.');
    assert.deepEqual(linha(gs, 'br1'), antes, 'nada mudou');
  });

  test('barbeiro inexistente, de outra barbearia ou id malformado = "Barbeiro não encontrado."', () => {
    const gs = montar();
    for (const barbeiroId of ['nao-existe', 'brX', '', 'a b', '<b>', 'x'.repeat(41)]) {
      assert.equal(gs.post(pedido(gs, { barbeiroId })).erro, 'Barbeiro não encontrado.', JSON.stringify(barbeiroId));
    }
    assert.equal(linha(gs, 'brX').inicio, '08:00');
  });

  test('cada limite de validação, com erro público curto', () => {
    const gs = montar();
    const antes = linha(gs, 'br1');
    const casos = [
      [{ diasSemana: [] }, 'Marque ao menos um dia.'],
      [{ diasSemana: undefined }, 'Marque ao menos um dia.'],
      [{ diasSemana: [7] }, 'Dias da semana inválidos.'],
      [{ diasSemana: [-1] }, 'Dias da semana inválidos.'],
      [{ diasSemana: [2, 2] }, 'Dias da semana inválidos.'],
      [{ diasSemana: [1.5] }, 'Dias da semana inválidos.'],
      [{ diasSemana: ['x'] }, 'Dias da semana inválidos.'],
      [{ diasSemana: [{}] }, 'Dias da semana inválidos.'],
      [{ diasSemana: [0, 1, 2, 3, 4, 5, 6, 0] }, 'Dias da semana inválidos.'],
      [{ diasSemana: Array(50).fill(1) }, 'Dias da semana inválidos.'],
      [{ inicio: '9:00' }, 'Início inválido. Use HH:MM.'],
      [{ inicio: '24:00' }, 'Início inválido. Use HH:MM.'],
      [{ inicio: '' }, 'Início inválido. Use HH:MM.'],
      [{ fim: '18:60' }, 'Fim inválido. Use HH:MM.'],
      [{ fim: '6pm' }, 'Fim inválido. Use HH:MM.'],
      [{ inicio: '18:00', fim: '18:00' }, 'O fim precisa ser depois do início.'],
      [{ inicio: '18:00', fim: '09:00' }, 'O fim precisa ser depois do início.'],
      [{ duracao: 4 }, 'Duração deve ser de 5 a 240 minutos.'],
      [{ duracao: 241 }, 'Duração deve ser de 5 a 240 minutos.'],
      [{ duracao: 30.5 }, 'Duração deve ser de 5 a 240 minutos.'],
      [{ duracao: -30 }, 'Duração deve ser de 5 a 240 minutos.'],
      [{ duracao: 'trinta' }, 'Duração deve ser de 5 a 240 minutos.'],
      [{ duracao: undefined }, 'Duração deve ser de 5 a 240 minutos.'],
      [{ intervalo: -1 }, 'Intervalo deve ser de 0 a 60 minutos.'],
      [{ intervalo: 61 }, 'Intervalo deve ser de 0 a 60 minutos.'],
      [{ intervalo: 2.5 }, 'Intervalo deve ser de 0 a 60 minutos.'],
      [{ intervalo: undefined }, 'Intervalo deve ser de 0 a 60 minutos.'],
    ];
    for (const [extra, erro] of casos) {
      assert.deepEqual(gs.post(pedido(gs, extra)), { ok: false, erro }, JSON.stringify(extra));
    }
    assert.deepEqual(linha(gs, 'br1'), antes, 'nada foi gravado');
    // as bordas valem
    for (const extra of [{ duracao: 5, intervalo: 0 }, { duracao: 240, intervalo: 60, inicio: '00:00', fim: '23:59' }, { diasSemana: [0, 1, 2, 3, 4, 5, 6] }, { diasSemana: [0] }]) {
      assert.equal(gs.post(pedido(gs, extra)).ok, true, JSON.stringify(extra));
    }
  });

  test('respeita a trava: agenda ocupada = nada gravado', () => {
    const gs = montar();
    const original = gs.ctx.LockService;
    try {
      gs.ctx.LockService = { getScriptLock: () => ({ tryLock: () => false, releaseLock: () => {} }) };
      assert.equal(gs.post(pedido(gs, { inicio: '10:00' })).erro, 'A agenda está ocupada. Tente de novo.');
      assert.equal(linha(gs, 'br1').inicio, '08:00');
    } finally {
      gs.ctx.LockService = original;
    }
  });

  test('a ação antiga salvarHorario (sessão do barbeiro) continua lá e continua exigindo login', () => {
    const gs = montar();
    const r = gs.post({ acao: 'salvarHorario', token: 'qualquer', config: { diasSemana: [1], inicio: '10:00', fim: '11:00', duracao: 30, intervalo: 0 } });
    assert.deepEqual(r, { ok: false, erro: 'SESSAO_EXPIRADA' });
    assert.equal(linha(gs, 'br1').inicio, '08:00');
    const fonte = lerFonte(path.join(__dirname, '..', 'planilha', 'Codigo.gs'));
    assert.match(fonte, /case 'salvarHorario': \{\n\s+var eu = sessao\(p\.token\);/);
  });

  test('mesmos limites e mensagens no Codigo.gs e no servidor', () => {
    const gs = montar();
    assert.deepEqual({ ...gs.ctx.LIMITES_CONFIG }, { ...LIMITES_CONFIG });
    const fonte = lerFonte(path.join(__dirname, '..', 'planilha', 'Codigo.gs'));
    for (const msg of Object.keys(ERROS_CONFIG).filter((m) => m !== 'Barbeiro inválido.')) assert.ok(fonte.includes("'" + msg + "'"), msg);
  });
});

// ---------------------------------------------------------------------------
// src/planilha.js
// ---------------------------------------------------------------------------
const abertas = [];
after(async () => {
  for (const f of abertas) await f.fechar().catch(() => {});
});

async function falsaNoAr(opcoes = {}) {
  const falsa = criarPlanilhaFalsa(Object.assign({ chave: CHAVE }, opcoes));
  abertas.push(falsa);
  const url = await falsa.ouvir();
  return { falsa, url };
}
const contar = (falsa, acao) => falsa.dados.chamadas.filter((c) => c.acao === acao).length;

describe('validarConfigBarbeiro (servidor)', () => {
  const base = { barbeiroId: 'br01', diasSemana: [2, 3, 4, 5, 6], inicio: '09:00', fim: '18:00', duracao: 30, intervalo: 0 };
  const v = (extra) => validarConfigBarbeiro(Object.assign({}, base, extra));

  test('aceita e normaliza (dias em ordem)', () => {
    assert.deepEqual(v({ diasSemana: [6, 0, 3] }), { ok: true, barbeiroId: 'br01',
      config: { diasSemana: [0, 3, 6], inicio: '09:00', fim: '18:00', duracao: 30, intervalo: 0 } });
    assert.equal(v({ duracao: 5, intervalo: 60 }).ok, true);
    assert.equal(v({ duracao: 240 }).ok, true);
  });

  test('tipos estritos e limites, com o campo de cada erro', () => {
    const casos = [
      [{ barbeiroId: 7 }, 'barbeiroId'], [{ barbeiroId: 'a b' }, 'barbeiroId'], [{ barbeiroId: undefined }, 'barbeiroId'],
      [{ diasSemana: [] }, 'diasSemana'], [{ diasSemana: '2,3' }, 'diasSemana'], [{ diasSemana: [1, '2'] }, 'diasSemana'],
      [{ diasSemana: [1, 1] }, 'diasSemana'], [{ diasSemana: [7] }, 'diasSemana'], [{ diasSemana: [0.5] }, 'diasSemana'],
      [{ diasSemana: [0, 1, 2, 3, 4, 5, 6, 0] }, 'diasSemana'], [{ diasSemana: null }, 'diasSemana'],
      [{ inicio: 900 }, 'inicio'], [{ inicio: '9:00' }, 'inicio'], [{ inicio: '09:00:00' }, 'inicio'],
      [{ fim: '25:00' }, 'fim'], [{ fim: ['18:00'] }, 'fim'], [{ inicio: '18:00', fim: '17:59' }, 'fim'], [{ fim: '09:00' }, 'fim'],
      [{ duracao: '30' }, 'duracao'], [{ duracao: 4 }, 'duracao'], [{ duracao: 241 }, 'duracao'], [{ duracao: 30.5 }, 'duracao'],
      [{ duracao: NaN }, 'duracao'], [{ duracao: null }, 'duracao'],
      [{ intervalo: '0' }, 'intervalo'], [{ intervalo: -1 }, 'intervalo'], [{ intervalo: 61 }, 'intervalo'], [{ intervalo: null }, 'intervalo'],
    ];
    for (const [extra, campo] of casos) {
      const r = v(extra);
      assert.equal(r.ok, false, JSON.stringify(extra));
      assert.equal(r.campo, campo, JSON.stringify(extra));
      assert.equal(ERROS_CONFIG[r.erro], campo, r.erro);
    }
  });
});

describe('cliente HTTP: salvarConfigBarbeiro', () => {
  test('POST com a chave no corpo, só os campos conhecidos, devolve a config salva', async () => {
    const { falsa, url } = await falsaNoAr();
    const planilha = new Planilha({ url, chave: CHAVE });
    const r = await planilha.salvarConfigBarbeiro(Object.assign({ barbeiroId: 'br01', extra: 'x' }, NOVA));
    assert.deepEqual(r, { ok: true, barbeiro: Object.assign({ id: 'br01', nome: 'Zé' }, NOVA) });
    const c = falsa.dados.chamadas.at(-1);
    assert.equal(c.metodo, 'POST');
    assert.equal(c.corpo.chave, CHAVE);
    assert.ok(!c.url.includes(CHAVE));
    assert.deepEqual(Object.keys(c.corpo).sort(), ['acao', 'barbeiroId', 'chave', 'diasSemana', 'duracao', 'fim', 'inicio', 'intervalo']);
  });

  test('entrada inválida e chave vazia não chamam a planilha', async () => {
    const { falsa, url } = await falsaNoAr();
    const planilha = new Planilha({ url, chave: CHAVE });
    assert.deepEqual(await planilha.salvarConfigBarbeiro(Object.assign({ barbeiroId: 'br01' }, NOVA, { duracao: 300 })),
      { ok: false, campo: 'duracao', erro: 'Duração deve ser de 5 a 240 minutos.' });
    assert.equal((await new Planilha({ url, chave: '' }).salvarConfigBarbeiro(Object.assign({ barbeiroId: 'br01' }, NOVA))).semChave, true);
    assert.equal(falsa.dados.chamadas.length, 0);
  });

  test('escrita tem UMA tentativa só (timeout não repete) e descarta o cache mesmo assim', async () => {
    const { falsa, url } = await falsaNoAr();
    const planilha = new Planilha({ url, chave: CHAVE, timeoutMs: 30, esperaMs: 0 });
    await planilha.loja();
    falsa.comportamento.atrasoMs = 150;
    const r = await planilha.salvarConfigBarbeiro(Object.assign({ barbeiroId: 'br01' }, NOVA));
    falsa.comportamento.atrasoMs = 0;
    assert.equal(r.ok, false);
    assert.equal(r.conexao, true);
    assert.match(r.erro, /conferir se o horário foi salvo/);
    assert.equal(contar(falsa, 'salvarConfigBarbeiro'), 1);
    await new Promise((ok) => setTimeout(ok, 200)); // a resposta atrasada chega e é ignorada
    await planilha.loja();
    assert.equal(contar(falsa, 'barbearia'), 2, 'loja relida depois da escrita incerta');
  });

  test('recusa pública vira erro com campo; recusa interna vira genérica, sem detalhe no log', async () => {
    const { falsa, url } = await falsaNoAr();
    const logs = [];
    const planilha = new Planilha({ url, chave: CHAVE, log: (...a) => logs.push(a.join(' ')) });
    assert.deepEqual(await planilha.salvarConfigBarbeiro(Object.assign({ barbeiroId: 'ninguem' }, NOVA)),
      { ok: false, campo: 'barbeiroId', erro: 'Barbeiro não encontrado.' });
    falsa.comportamento.erroInterno = 'TypeError linha 42 C:\\segredo';
    const r = await planilha.salvarConfigBarbeiro(Object.assign({ barbeiroId: 'br01' }, NOVA));
    falsa.comportamento.erroInterno = null;
    assert.deepEqual(r, { ok: false, erro: 'A planilha recusou o pedido.' });
    assert.ok(logs.some((l) => l.includes('salvarConfigBarbeiro recusado')));
    assert.ok(logs.every((l) => !l.includes('segredo')));
  });

  test('cache: depois de salvar, o contexto seguinte já traz os horários novos', async () => {
    const { falsa, url } = await falsaNoAr();
    const planilha = new Planilha({ url, chave: CHAVE });
    const tel = '11988887777';
    const a = await planilha.contexto(tel);
    assert.deepEqual(a.loja.barbeiros[0].config, CONFIG_ZE);
    const b = await planilha.contexto(tel);
    assert.equal(b.chamadas, 0, 'antes de salvar: cache fresco');
    const eq = await planilha.configEquipe();
    assert.deepEqual(eq, { ok: true, barbeiros: [Object.assign({ id: 'br01', nome: 'Zé' }, CONFIG_ZE)] });
    assert.equal(contar(falsa, 'contexto') + contar(falsa, 'barbearia'), 1, 'configEquipe usou o cache do contexto');

    assert.equal((await planilha.salvarConfigBarbeiro(Object.assign({ barbeiroId: 'br01' }, NOVA))).ok, true);
    const c = await planilha.contexto(tel);
    assert.equal(c.chamadas, 1, 'cache descartado: a próxima mensagem relê');
    assert.deepEqual(c.loja.barbeiros[0].config, NOVA);
    // e a agenda oferecida ao cliente segue os horários novos
    assert.deepEqual(Agenda.gerarHorarios(c.loja.barbeiros[0].config, '2026-12-07'), ['10:00', '11:00', '12:00', '13:00', '14:00', '15:00']);
    assert.deepEqual(Agenda.gerarHorarios(c.loja.barbeiros[0].config, '2026-12-10'), [], 'quinta saiu');
  });

  test('leitura em voo antes de salvar não repõe a config velha no cache', async () => {
    // fetch de mentira: o "contexto" fica pendurado até o teste soltar.
    let soltarContexto;
    let config = CONFIG_ZE;
    const chamadas = [];
    const resposta = (obj) => ({ status: 200, body: new Response(JSON.stringify(obj)).body });
    const fetch = async (u, op) => {
      const p = JSON.parse(op.body);
      chamadas.push(p.acao);
      if (p.acao === 'salvarConfigBarbeiro') {
        config = { diasSemana: p.diasSemana, inicio: p.inicio, fim: p.fim, duracao: p.duracao, intervalo: p.intervalo };
        return resposta({ ok: true, barbeiro: { id: 'br01', nome: 'Zé', config } });
      }
      const loja = { ok: true, barbearia: { nome: 'B' }, barbeiros: [{ id: 'br01', nome: 'Zé', config }], ocupados: [], reservas: [] };
      if (p.acao === 'contexto' && !soltarContexto.usado) {
        soltarContexto.usado = true;
        await soltarContexto.promessa;
      }
      return resposta(loja);
    };
    soltarContexto = {};
    soltarContexto.promessa = new Promise((ok) => (soltarContexto.ok = ok));
    const planilha = new Planilha({ url: 'http://127.0.0.1:1/exec', chave: CHAVE, fetch });
    const velha = planilha.contexto('11988887777'); // leu antes da escrita (config velha)
    await new Promise((ok) => setImmediate(ok));
    assert.equal((await planilha.salvarConfigBarbeiro(Object.assign({ barbeiroId: 'br01' }, NOVA))).ok, true);
    soltarContexto.ok();
    assert.deepEqual((await velha).loja.barbeiros[0].config, CONFIG_ZE, 'a resposta velha serve só a quem pediu');
    const nova = await planilha.contexto('11988887777');
    assert.equal(nova.chamadas, 1, 'não ficou em cache');
    assert.deepEqual(nova.loja.barbeiros[0].config, NOVA);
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

async function subirPainel({ planilha: planilhaPronta, chave = CHAVE, falsaOpcoes = {} } = {}) {
  const logs = [];
  let falsa = null;
  let planilha = planilhaPronta;
  if (!planilha) {
    const f = await falsaNoAr(falsaOpcoes);
    falsa = f.falsa;
    planilha = new Planilha({ url: f.url, chave, log: (...a) => logs.push(a.join(' ')) });
  }
  const cfg = Object.assign(config.ler({ arquivo: path.join(os.tmpdir(), 'nao-existe.env'), ambiente: {} }), { chaveBot: chave, painelPorta: 0 });
  const app = criarServidor({
    cfg,
    planilha,
    whatsapp: { resumo: () => ({ status: 'desconectado' }) },
    log: (...a) => logs.push(a.join(' ')),
    estado: new Estado({ pasta: fs.mkdtempSync(path.join(os.tmpdir(), 'marcaai-horarios-')) }),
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
  return { srv, falsa, planilha, porta, logs, post, get };
}

describe('rotas: GET /api/config e POST /api/config/barbeiro', () => {
  let ctx;
  before(async () => {
    ctx = await subirPainel({ falsaOpcoes: { barbeiros: [
      { id: 'br01', nome: 'Zé', config: CONFIG_ZE },
      { id: 'br02', nome: 'Léo', config: { diasSemana: [1, 2], inicio: '13:00', fim: '20:00', duracao: 60, intervalo: 10 } },
    ] } });
  });
  after(() => ctx.srv.close());
  const valido = (extra) => Object.assign({ barbeiroId: 'br02' }, NOVA, extra);

  test('GET devolve nome, id, dias, início, fim, duração e intervalo de cada barbeiro, pelo cache', async () => {
    const r = await ctx.get('/api/config');
    assert.equal(r.status, 200, r.texto);
    assert.deepEqual(r.json.barbeiros, [
      Object.assign({ id: 'br01', nome: 'Zé' }, CONFIG_ZE),
      { id: 'br02', nome: 'Léo', diasSemana: [1, 2], inicio: '13:00', fim: '20:00', duracao: 60, intervalo: 10 },
    ]);
    const antes = ctx.falsa.dados.chamadas.length;
    await ctx.get('/api/config');
    await ctx.get('/api/config');
    assert.equal(ctx.falsa.dados.chamadas.length, antes, 'cache fresco: nenhuma ida ao Apps Script');
  });

  test('tipos e limites → 400 com o campo, sem chamar a planilha', async () => {
    const antes = ctx.falsa.dados.chamadas.length;
    const casos = [
      [{ barbeiroId: 2 }, 'barbeiroId'],
      [{ barbeiroId: '../x' }, 'barbeiroId'],
      [{ diasSemana: '1,2' }, 'diasSemana'],
      [{ diasSemana: [] }, 'diasSemana'],
      [{ diasSemana: [1, 1] }, 'diasSemana'],
      [{ diasSemana: [8] }, 'diasSemana'],
      [{ diasSemana: [1, '2'] }, 'diasSemana'],
      [{ inicio: 900 }, 'inicio'],
      [{ inicio: '9h' }, 'inicio'],
      [{ fim: '24:00' }, 'fim'],
      [{ inicio: '16:00', fim: '10:00' }, 'fim'],
      [{ duracao: '45' }, 'duracao'],
      [{ duracao: 4 }, 'duracao'],
      [{ duracao: 241 }, 'duracao'],
      [{ duracao: 30.5 }, 'duracao'],
      [{ intervalo: -1 }, 'intervalo'],
      [{ intervalo: 61 }, 'intervalo'],
      [{ intervalo: true }, 'intervalo'],
    ];
    for (const [extra, campo] of casos) {
      const r = await ctx.post('/api/config/barbeiro', valido(extra));
      assert.equal(r.status, 400, JSON.stringify(extra) + ' → ' + r.texto);
      assert.equal(r.json.ok, false);
      assert.equal(r.json.campo, campo, JSON.stringify(extra));
      assert.equal(ERROS_CONFIG[r.json.erro], campo);
      assert.ok(!/at |\.js:\d/.test(r.texto), 'sem stack');
    }
    assert.equal((await ctx.post('/api/config/barbeiro', '[1,2]')).status, 400);
    assert.equal((await ctx.post('/api/config/barbeiro', '{"barbeiroId":')).json.erro, 'JSON inválido.');
    assert.equal((await ctx.post('/api/config/barbeiro', valido(), { Origin: 'http://evil.example' })).status, 403);
    const texto = await pedir(ctx.porta, { metodo: 'POST', caminho: '/api/config/barbeiro', corpo: JSON.stringify(valido()), cabecalhos: { 'Content-Type': 'text/plain' } });
    assert.equal(texto.status, 415);
    assert.equal(ctx.falsa.dados.chamadas.length, antes, 'nenhuma ida à planilha');
  });

  test('salva, devolve a config e o GET/contexto seguintes já refletem os horários novos', async () => {
    const r = await ctx.post('/api/config/barbeiro', valido());
    assert.equal(r.status, 200, r.texto);
    assert.deepEqual(r.json, { ok: true, barbeiro: Object.assign({ id: 'br02', nome: 'Léo' }, NOVA) });
    assert.equal(ctx.falsa.dados.chamadas.filter((c) => c.acao === 'salvarConfigBarbeiro').length, 1);
    const g = await ctx.get('/api/config');
    assert.deepEqual(g.json.barbeiros[1], Object.assign({ id: 'br02', nome: 'Léo' }, NOVA));
    const conversa = await ctx.planilha.contexto('11988887777');
    assert.deepEqual(conversa.loja.barbeiros[1].config, NOVA);
    assert.ok(ctx.logs.some((l) => l.includes('horário do barbeiro br02 atualizado')));
  });

  test('recusa da planilha: pública com campo (409) ou genérica, sem detalhe', async () => {
    const ninguem = await ctx.post('/api/config/barbeiro', valido({ barbeiroId: 'ninguem' }));
    assert.equal(ninguem.status, 409);
    assert.deepEqual(ninguem.json, { ok: false, erro: 'Barbeiro não encontrado.', campo: 'barbeiroId' });
    ctx.falsa.comportamento.erroInterno = 'ReferenceError em Codigo.gs C:\\segredo ' + CHAVE;
    try {
      const r = await ctx.post('/api/config/barbeiro', valido());
      assert.equal(r.status, 409);
      assert.deepEqual(r.json, { ok: false, erro: 'A planilha recusou o pedido.' });
      const g = await ctx.get('/api/config');
      assert.equal(g.status, 502);
      assert.deepEqual(g.json, { ok: false, erro: 'Não consegui ler os horários da planilha agora.' });
      for (const t of [r.texto, g.texto]) assert.ok(!t.includes('segredo') && !t.includes(CHAVE));
    } finally {
      ctx.falsa.comportamento.erroInterno = null;
    }
    assert.ok(ctx.logs.every((l) => !l.includes('segredo') && !l.includes(CHAVE)));
  });

  test('erro inesperado → 500 genérico, detalhe só no log', async () => {
    const quebrada = {
      configEquipe: async () => { throw new Error('falhou em C:\\segredo\\planilha.js:12'); },
      salvarConfigBarbeiro: async () => { throw new Error('falhou em C:\\segredo\\planilha.js:99'); },
      ultimoDiagnostico: () => null,
    };
    const p = await subirPainel({ planilha: quebrada });
    try {
      const g = await p.get('/api/config');
      const s = await p.post('/api/config/barbeiro', valido());
      for (const r of [g, s]) {
        assert.equal(r.status, 500);
        assert.deepEqual(r.json, { ok: false, erro: 'Erro interno. Veja o terminal do bot.' });
      }
      assert.ok(p.logs.some((l) => l.includes('erro interno em GET /api/config')));
    } finally {
      p.srv.close();
    }
  });

  test('sem CHAVE_BOT: 502 com mensagem clara, nada enviado', async () => {
    const p = await subirPainel({ chave: '' });
    try {
      const r = await p.post('/api/config/barbeiro', valido({ barbeiroId: 'br01' }));
      assert.equal(r.status, 502);
      assert.match(r.json.erro, /CHAVE_BOT vazia/);
      assert.equal(p.falsa.dados.chamadas.filter((c) => c.acao === 'salvarConfigBarbeiro').length, 0);
    } finally {
      p.srv.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Painel (arquivos estáticos)
// ---------------------------------------------------------------------------
describe('painel: card Horários de atendimento', () => {
  const pub = path.join(__dirname, '..', 'public');
  const html = lerFonte(path.join(pub, 'painel.html'));
  const js = lerFonte(path.join(pub, 'painel.js'));
  const card = html.slice(html.indexOf('<section class="card horario"'), html.indexOf('</section>', html.indexOf('<section class="card horario"')));
  const blocoJs = js.slice(js.indexOf('// --- Configuração › Horários de atendimento'), js.indexOf('async function acao('));
  const puro = js.slice(js.indexOf('// <horario>'), js.indexOf('// </horario>'));
  const caixa = {};
  vm.runInNewContext(puro + '\nthis.previaHorario = previaHorario; this.vagasPorDia = vagasPorDia; this.validarHorario = validarHorario; this.descreverDias = descreverDias;', caixa);
  const cfg = (extra) => Object.assign({ diasSemana: [2, 3, 4, 5, 6], inicio: '09:00', fim: '18:00', duracao: 30, intervalo: 0 }, extra);

  test('prévia em texto, como pedida', () => {
    assert.equal(caixa.previaHorario(cfg()), 'Terça a sábado, das 09:00 às 18:00, cortes de 30 min, sem intervalo. 18 vagas por dia.');
    assert.equal(caixa.previaHorario(cfg({ diasSemana: [0, 1, 2, 3, 4, 5, 6], duracao: 45, intervalo: 15 })),
      'Todos os dias, das 09:00 às 18:00, cortes de 45 min, intervalo de 15 min. 9 vagas por dia.');
    assert.equal(caixa.previaHorario(cfg({ inicio: '09:00', fim: '09:30' })), 'Terça a sábado, das 09:00 às 09:30, cortes de 30 min, sem intervalo. 1 vaga por dia.');
    assert.equal(caixa.previaHorario(cfg({ inicio: '09:00', fim: '09:20' })),
      'Terça a sábado, das 09:00 às 09:20, cortes de 30 min, sem intervalo. Nenhuma vaga por dia: o corte não cabe entre o início e o fim.');
  });

  test('dias por extenso: faixas, listas e fim de semana', () => {
    const d = (dias) => caixa.descreverDias(dias);
    assert.equal(d([1, 3, 5]), 'Segunda, quarta e sexta');
    assert.equal(d([6, 0]), 'Sábado e domingo');
    assert.equal(d([1, 2, 3, 5]), 'Segunda a quarta e sexta');
    assert.equal(d([0]), 'Domingo');
    assert.equal(d([4, 5, 6, 0]), 'Quinta a domingo');
    assert.equal(d([1, 2, 3, 4, 5, 6]), 'Segunda a sábado');
  });

  test('vagas por dia = Agenda.gerarHorarios (a conta que o bot usa)', () => {
    for (const inicio of ['07:00', '08:15', '09:00', '13:40']) {
      for (const fim of ['12:00', '18:00', '19:45', '23:59']) {
        if (inicio >= fim) continue;
        for (const duracao of [5, 20, 30, 45, 60, 240]) {
          for (const intervalo of [0, 5, 15, 60]) {
            const c = { diasSemana: [0, 1, 2, 3, 4, 5, 6], inicio, fim, duracao, intervalo };
            assert.equal(caixa.vagasPorDia(c), Agenda.gerarHorarios(c, '2026-12-07').length, JSON.stringify(c));
          }
        }
      }
    }
  });

  test('validação do painel usa as mesmas mensagens e campos do servidor', () => {
    const casos = [{ diasSemana: [] }, { inicio: '' }, { fim: '' }, { inicio: '18:00', fim: '10:00' }, { duracao: NaN }, { duracao: 4 },
      { duracao: 241 }, { intervalo: NaN }, { intervalo: 61 }];
    for (const extra of casos) {
      const p = caixa.validarHorario(cfg(extra));
      const s = validarConfigBarbeiro(Object.assign({ barbeiroId: 'br01' }, cfg(extra)));
      assert.ok(p, JSON.stringify(extra));
      assert.deepEqual({ campo: p.campo, erro: p.erro }, { campo: s.campo, erro: s.erro }, JSON.stringify(extra));
      assert.equal(caixa.previaHorario(cfg(extra)), p.erro, 'prévia mostra o problema');
    }
    assert.equal(caixa.validarHorario(cfg()), null);
  });

  test('HTML: dias por extenso em caixas, campos time/number, aviso visível, seletor escondido por padrão', () => {
    assert.ok(card.length > 500, 'card encontrado');
    assert.match(card, /<h2 id="hrTitulo">Horários de atendimento<\/h2>/);
    for (const [v, nome] of [[1, 'Segunda'], [2, 'Terça'], [3, 'Quarta'], [4, 'Quinta'], [5, 'Sexta'], [6, 'Sábado'], [0, 'Domingo']]) {
      assert.match(card, new RegExp('<input type="checkbox" name="hrDia" value="' + v + '"> ' + nome + '</label>'));
    }
    assert.match(card, /<input id="hrInicio" type="time"/);
    assert.match(card, /<input id="hrFim" type="time"/);
    assert.match(card, /<input id="hrDuracao" type="number"[^>]*min="5" max="240"/);
    assert.match(card, /<input id="hrIntervalo" type="number"[^>]*min="0" max="60"/);
    assert.match(card, /<p class="hr-nota">Mudar o horário não move agendamentos já existentes\.<\/p>/);
    assert.match(card, /<div class="hr-campo" id="hrLinhaBarbeiro" hidden>/);
    assert.match(blocoJs, /\$\('hrLinhaBarbeiro'\)\.hidden = equipeHr\.length < 2;/);
    assert.match(card, /<hr class="pop-sep">\s*<p class="pop-msg" id="hrMsg"[^>]*><\/p>\s*<div class="pop-acoes">\s*<button type="submit" class="primario cheio" id="hrSalvar">Salvar<\/button>/,
      'separador antes do botão, como nas janelas');
    assert.match(card, /<p class="previa" id="hrPrevia" aria-live="polite"><\/p>/, 'prévia vazia no HTML; texto só pelo JS');
    for (const campo of ['barbeiroId', 'diasSemana', 'inicio', 'fim', 'duracao', 'intervalo']) assert.match(card, new RegExp('id="hrErro-' + campo + '"'));
  });

  test('JS: prévia, erros e nomes entram por textContent; nada de HTML', () => {
    assert.ok(blocoJs.length > 2000, 'bloco encontrado');
    assert.doesNotMatch(js, /\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|DOMParser|createContextualFragment/);
    assert.match(blocoJs, /\$\('hrPrevia'\)\.textContent = previaHorario\(c\);/);
    assert.match(blocoJs, /p\.textContent = erro \|\| '';/);
    assert.match(blocoJs, /el\('option', '', String\(b\.nome \|\| b\.id\)\)/, 'nome do barbeiro (da planilha) via el()/textContent');
    assert.match(blocoJs, /\$\('formHorario'\)\.addEventListener\('input'/, 'prévia atualizada ao digitar');
    assert.match(blocoJs, /api\('POST', '\/api\/config\/barbeiro', c\)/);
    assert.match(blocoJs, /if \(r && r\.campo && CAMPOS_HR\.indexOf\(r\.campo\) !== -1\) erroCampoHr\(r\.campo, r\.erro\);/, 'erro do servidor no campo certo');
    assert.equal(js.split("'/api/config/barbeiro'").length - 1, 1);
  });
});
