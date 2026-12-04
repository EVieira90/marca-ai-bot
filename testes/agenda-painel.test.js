/*
 * agenda-painel.test.js — tela de Agenda do painel: ação "agendamentos" no
 * Codigo.gs, método agendamentos() do cliente HTTP (cache de 60 s) e as rotas
 * /api/agendamentos do painel. Planilha falsa, sem Google e sem WhatsApp.
 */
'use strict';

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { criarPlanilhaPronta } = require('./apps-script-falso');
const { criarPlanilhaFalsa } = require('./planilha-falsa');
const { Planilha, CACHE_AGENDA_MS } = require('../src/planilha');
const { criarServidor, somarDias } = require('../src/servidor');
const { Estado } = require('../src/estado');
const config = require('../src/config');
const relogio = require('../src/relogio');

const CHAVE = 'chave-agenda-1234567890abcdef';
const TOKEN = 'token-do-painel-com-mais-de-32-caracteres!!';
const HOJE = relogio.hojeISO();
const dia = (n) => somarDias(HOJE, n);

const abertas = [];
after(async () => {
  for (const f of abertas) await f.fechar().catch(() => {});
});

/** Reservas de exemplo: confirmadas fora de ordem, canceladas e uma do passado. */
function reservasExemplo() {
  return [
    { id: 'r3', barbeiroId: 'br01', telefone: '11933334444', apelido: 'Caio', data: dia(1), hora: '09:00', status: 'confirmado', origem: 'whatsapp' },
    { id: 'r1', barbeiroId: 'br01', telefone: '11911112222', apelido: 'Ana', data: dia(0), hora: '14:30', status: 'confirmado', origem: 'whatsapp' },
    { id: 'r2', barbeiroId: 'br01', telefone: '1122223333', apelido: 'Bia', data: dia(0), hora: '10:00', status: 'confirmado', origem: 'painel' },
    { id: 'r4', barbeiroId: 'br01', telefone: '11944445555', apelido: 'Duda', data: dia(10), hora: '11:00', status: 'confirmado', origem: 'site' },
    { id: 'c1', barbeiroId: 'br01', telefone: '11955556666', apelido: 'Edu', data: dia(0), hora: '15:00', status: 'cancelado', origem: 'whatsapp' },
    { id: 'c2', barbeiroId: 'br01', telefone: '11966667777', apelido: 'Fê', data: dia(3), hora: '16:00', status: 'cancelado', origem: 'whatsapp' },
    { id: 'p1', barbeiroId: 'br01', telefone: '11977778888', apelido: 'Gil', data: dia(-2), hora: '10:00', status: 'confirmado', origem: 'whatsapp' },
  ];
}

describe('Codigo.gs: ação agendamentos', () => {
  function montar() {
    const gs = criarPlanilhaPronta();
    for (const r of reservasExemplo()) gs.ctx.adicionar('Reservas', Object.assign({}, r, { barbeiroId: 'br1', criadoEm: HOJE + ' 08:00' }));
    return gs;
  }

  test('padrão: só confirmados, ordenados por data e hora, com todos os campos', () => {
    const gs = montar();
    const r = gs.post({ acao: 'agendamentos', chave: gs.chave });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.agendamentos.map((a) => a.id), ['p1', 'r2', 'r1', 'r3', 'r4']);
    assert.ok(r.agendamentos.every((a) => a.status === 'confirmado'));
    assert.deepEqual(Object.keys(r.agendamentos[0]).sort(),
      ['apelido', 'barbeiro', 'barbeiroId', 'criadoEm', 'data', 'hora', 'id', 'origem', 'status', 'telefone']);
    const ana = r.agendamentos.find((a) => a.id === 'r1');
    assert.equal(ana.barbeiro, 'Zé');
    assert.equal(ana.telefone, '11911112222');
    assert.equal(ana.origem, 'whatsapp');
    assert.equal(ana.criadoEm, HOJE + ' 08:00');
  });

  test('filtros de e ate', () => {
    const gs = montar();
    const hoje = gs.post({ acao: 'agendamentos', chave: gs.chave, de: dia(0), ate: dia(0) });
    assert.deepEqual(hoje.agendamentos.map((a) => a.id), ['r2', 'r1']);
    const semana = gs.post({ acao: 'agendamentos', chave: gs.chave, de: dia(0), ate: dia(6) });
    assert.deepEqual(semana.agendamentos.map((a) => a.id), ['r2', 'r1', 'r3']);
    const futuros = gs.post({ acao: 'agendamentos', chave: gs.chave, de: dia(0) });
    assert.deepEqual(futuros.agendamentos.map((a) => a.id), ['r2', 'r1', 'r3', 'r4']);
    assert.equal(gs.post({ acao: 'agendamentos', chave: gs.chave, de: '04/12/2026' }).erro, 'Data inválida.');
  });

  test('status=cancelado: só cancelados, data decrescente, no máximo 50', () => {
    const gs = montar();
    const r = gs.post({ acao: 'agendamentos', chave: gs.chave, status: 'cancelado' });
    assert.deepEqual(r.agendamentos.map((a) => a.id), ['c2', 'c1']);
    assert.ok(r.agendamentos.every((a) => a.status === 'cancelado'));
    for (let i = 0; i < 60; i++) {
      gs.ctx.adicionar('Reservas', { id: 'x' + i, barbeiroId: 'br1', telefone: '11900000000', apelido: 'X', data: dia(20 + i), hora: '10:00', status: 'cancelado' });
    }
    const muitos = gs.post({ acao: 'agendamentos', chave: gs.chave, status: 'cancelado' }).agendamentos;
    assert.equal(muitos.length, 50);
    assert.equal(muitos[0].id, 'x59', 'o mais distante primeiro');
    const todos = gs.post({ acao: 'agendamentos', chave: gs.chave, status: 'todos', de: dia(0), ate: dia(3) });
    assert.deepEqual(todos.agendamentos.map((a) => a.id), ['r2', 'r1', 'c1', 'r3', 'c2']);
    assert.equal(gs.post({ acao: 'agendamentos', chave: gs.chave, status: 'qualquer' }).erro, 'Status inválido.');
  });

  test('exige a chave do bot e só por POST', () => {
    const gs = montar();
    for (const chave of ['', 'errada-errada-errada', undefined]) {
      const r = gs.post({ acao: 'agendamentos', chave });
      assert.equal(r.ok, false);
      assert.equal(r.erro, 'Chave do bot inválida.');
      assert.equal(r.agendamentos, undefined);
    }
    const porGet = gs.get({ acao: 'agendamentos', chave: gs.chave });
    assert.equal(porGet.ok, false);
    assert.match(porGet.erro, /POST/);
  });
});

async function falsaNoAr(opcoes = {}) {
  const falsa = criarPlanilhaFalsa(Object.assign({ chave: CHAVE, reservas: reservasExemplo() }, opcoes));
  abertas.push(falsa);
  const url = await falsa.ouvir();
  return { falsa, url };
}

const contar = (falsa, acao) => falsa.dados.chamadas.filter((c) => c.acao === acao).length;

describe('cliente HTTP: planilha.agendamentos()', () => {
  test('POST com a chave no corpo, lista validada e cancelados fora por padrão', async () => {
    const { falsa, url } = await falsaNoAr();
    const planilha = new Planilha({ url, chave: CHAVE });
    const r = await planilha.agendamentos({ de: dia(0) });
    assert.equal(r.ok, true);
    assert.deepEqual(r.agendamentos.map((a) => a.id), ['r2', 'r1', 'r3', 'r4']);
    const c = falsa.dados.chamadas.at(-1);
    assert.equal(c.metodo, 'POST');
    assert.equal(c.corpo.chave, CHAVE);
    assert.ok(!c.url.includes(CHAVE));
    assert.deepEqual({ de: c.corpo.de, status: c.corpo.status }, { de: dia(0), status: 'confirmado' });
  });

  test('cache de 60 s por filtro; forcar lê de novo; expira depois de 60 s', async () => {
    const { falsa, url } = await falsaNoAr();
    const planilha = new Planilha({ url, chave: CHAVE });
    await planilha.agendamentos({ de: dia(0), ate: dia(0) });
    await planilha.agendamentos({ de: dia(0), ate: dia(0) });
    assert.equal(contar(falsa, 'agendamentos'), 1, 'segunda leitura veio do cache');
    await planilha.agendamentos({ de: dia(0), ate: dia(0), status: 'cancelado' });
    assert.equal(contar(falsa, 'agendamentos'), 2, 'outro filtro, outra entrada');
    await planilha.agendamentos({ de: dia(0), ate: dia(0) }, { forcar: true });
    assert.equal(contar(falsa, 'agendamentos'), 3, 'forcar ignora o cache');

    assert.equal(CACHE_AGENDA_MS, 60000);
    const real = Date.now;
    try {
      const base = real();
      Date.now = () => base + 59000;
      await planilha.agendamentos({ de: dia(0), ate: dia(0) });
      assert.equal(contar(falsa, 'agendamentos'), 3, '59 s: ainda do cache');
      Date.now = () => base + 61000;
      await planilha.agendamentos({ de: dia(0), ate: dia(0) });
      assert.equal(contar(falsa, 'agendamentos'), 4, '61 s: lê de novo');
    } finally {
      Date.now = real;
    }
  });

  test('pedidos simultâneos do mesmo filtro viram uma chamada só', async () => {
    const { falsa, url } = await falsaNoAr({ atrasoMs: 50 });
    const planilha = new Planilha({ url, chave: CHAVE });
    const [a, b] = await Promise.all([planilha.agendamentos({ de: dia(0) }), planilha.agendamentos({ de: dia(0) })]);
    assert.deepEqual(a, b);
    assert.equal(contar(falsa, 'agendamentos'), 1);
  });

  test('sem chave, filtro inválido ou planilha recusando: erro tratado, sem chamar à toa', async () => {
    const { falsa, url } = await falsaNoAr();
    assert.equal((await new Planilha({ url, chave: '' }).agendamentos()).semChave, true);
    const planilha = new Planilha({ url, chave: CHAVE });
    assert.equal((await planilha.agendamentos({ status: 'x' })).ok, false);
    assert.equal((await planilha.agendamentos({ de: '2026-1-1' })).ok, false);
    assert.equal(contar(falsa, 'agendamentos'), 0);
    const errada = await new Planilha({ url, chave: 'outra-chave-qualquer-123' }).agendamentos();
    assert.equal(errada.ok, false);
    assert.doesNotMatch(errada.erro, /Chave/);
  });
});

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

async function subirPainel(extraCfg = {}) {
  const { falsa, url } = await falsaNoAr();
  const logs = [];
  const planilha = new Planilha({ url, chave: CHAVE, log: (...a) => logs.push(a.join(' ')) });
  const cfg = Object.assign(config.ler({ arquivo: path.join(os.tmpdir(), 'nao-existe.env'), ambiente: {} }),
    { chaveBot: CHAVE, painelPorta: 0 }, extraCfg);
  const app = criarServidor({
    cfg,
    planilha,
    log: (...a) => logs.push(a.join(' ')),
    estado: new Estado({ pasta: fs.mkdtempSync(path.join(os.tmpdir(), 'marcaai-agenda-')) }),
    conversa: { simular: async () => ({ mensagens: [] }), esquecerSimulacao: () => {} },
    // WhatsApp desconectado: a agenda não pode depender dele.
    whatsapp: { resumo: () => ({ status: 'desconectado' }) },
    salvarNumero: () => {},
  });
  const srv = await new Promise((ok) => {
    const s = app.listen(0, '127.0.0.1', () => ok(s));
  });
  cfg.painelPorta = srv.address().port;
  return { srv, falsa, porta: cfg.painelPorta, logs };
}

describe('rotas do painel: /api/agendamentos', () => {
  let ctx;
  before(async () => {
    ctx = await subirPainel();
  });
  after(() => ctx.srv.close());

  const get = (q, extra) => pedir(ctx.porta, { caminho: '/api/agendamentos' + q, cabecalhos: extra });
  const atualizar = (obj, extra = {}) => pedir(ctx.porta, {
    metodo: 'POST', caminho: '/api/agendamentos/atualizar', corpo: JSON.stringify(obj),
    cabecalhos: Object.assign({ 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:' + ctx.porta }, extra),
  });

  test('hoje / 7dias / todos, com WhatsApp desconectado, telefone completo na resposta', async () => {
    const hoje = await get('?periodo=hoje');
    assert.equal(hoje.status, 200, hoje.texto);
    assert.deepEqual(hoje.json.agendamentos.map((a) => a.id), ['r2', 'r1']);
    assert.equal(hoje.json.de, dia(0));
    assert.equal(hoje.json.ate, dia(0));
    assert.equal(hoje.json.agendamentos[1].telefone, '11911112222');
    assert.deepEqual((await get('?periodo=7dias')).json.agendamentos.map((a) => a.id), ['r2', 'r1', 'r3']);
    const todos = await get('?periodo=todos');
    assert.deepEqual(todos.json.agendamentos.map((a) => a.id), ['r2', 'r1', 'r3', 'r4'], 'passado fica de fora');
    assert.equal(todos.json.ate, '');
    const canc = await get('?periodo=7dias&status=cancelado');
    assert.deepEqual(canc.json.agendamentos.map((a) => a.id), ['c2', 'c1']);
    assert.ok(ctx.logs.every((l) => !l.includes('11911112222')), 'telefone completo nunca no log');
  });

  test('GET responde do cache; POST atualizar força a leitura', async () => {
    const antes = contar(ctx.falsa, 'agendamentos');
    await get('?periodo=hoje');
    await get('?periodo=hoje');
    assert.equal(contar(ctx.falsa, 'agendamentos'), antes, 'já estava no cache do teste anterior');
    const r = await atualizar({ periodo: 'hoje', status: 'confirmado' });
    assert.equal(r.status, 200);
    assert.equal(contar(ctx.falsa, 'agendamentos'), antes + 1);
  });

  test('/api/status não chama a planilha', async () => {
    const antes = ctx.falsa.dados.chamadas.length;
    for (let i = 0; i < 3; i++) assert.equal((await pedir(ctx.porta, { caminho: '/api/status' })).status, 200);
    assert.equal(ctx.falsa.dados.chamadas.length, antes);
  });

  test('entrada inválida → 400; atualizar exige JSON e mesma origem', async () => {
    for (const q of ['?periodo=ontem', '?periodo=hoje&status=todos', '?status=<b>', '?periodo=hoje&periodo=todos']) {
      const r = await get(q);
      assert.equal(r.status, 400, q);
      assert.equal(r.json.ok, false);
    }
    const texto = await pedir(ctx.porta, { metodo: 'POST', caminho: '/api/agendamentos/atualizar', corpo: '{}', cabecalhos: { 'Content-Type': 'text/plain' } });
    assert.equal(texto.status, 415);
    assert.equal((await atualizar({}, { Origin: 'http://evil.example' })).status, 403);
    assert.equal((await get('?periodo=hoje', { Host: 'evil.example:' + ctx.porta })).status, 421);
  });

  test('planilha fora do ar → erro genérico, sem detalhe interno', async () => {
    ctx.falsa.comportamento.erroInterno = 'TypeError em Codigo.gs linha 42 C:\\segredo';
    try {
      const r = await atualizar({ periodo: 'todos' });
      assert.equal(r.status, 502);
      assert.equal(r.json.erro, 'Não consegui ler a agenda da planilha agora.');
      assert.ok(!r.texto.includes('segredo') && !r.texto.includes(CHAVE));
    } finally {
      ctx.falsa.comportamento.erroInterno = null;
    }
  });
});

describe('agenda com PAINEL_TOKEN', () => {
  let ctx;
  before(async () => {
    ctx = await subirPainel({ painelToken: TOKEN });
  });
  after(() => ctx.srv.close());

  test('sem token → 401 e a planilha nem é chamada; com token → 200', async () => {
    const sem = await pedir(ctx.porta, { caminho: '/api/agendamentos?periodo=hoje' });
    assert.equal(sem.status, 401);
    assert.equal(contar(ctx.falsa, 'agendamentos'), 0);
    const com = await pedir(ctx.porta, { caminho: '/api/agendamentos?periodo=hoje', cabecalhos: { Authorization: 'Bearer ' + TOKEN } });
    assert.equal(com.status, 200);
  });
});

describe('telas do painel', () => {
  const pub = path.join(__dirname, '..', 'public');
  const html = fs.readFileSync(path.join(pub, 'painel.html'), 'utf8');
  const js = fs.readFileSync(path.join(pub, 'painel.js'), 'utf8');

  const agenda = html.slice(html.indexOf('id="telaAgenda"'), html.indexOf('id="telaConfig"'));
  const configuracao = html.slice(html.indexOf('id="telaConfig"'));

  test('Agenda é a tela inicial; WhatsApp, Planilha, Conversas pausadas e Testar a conversa ficam em Configuração', () => {
    assert.match(html, /id="telaConfig" hidden/);
    assert.doesNotMatch(html, /id="telaAgenda"[^>]*hidden/);
    for (const id of ['agAgendados', 'agCancelados', 'btnAgAtualizar']) assert.ok(agenda.includes('id="' + id + '"'), id);
    for (const t of ['<h2>WhatsApp</h2>', '<h2>Planilha</h2>', '<h2>Conversas pausadas</h2>', '<h2>Testar a conversa</h2>']) {
      assert.ok(configuracao.includes(t), t);
    }
  });

  test('Agenda sem filtros de período e sem a lista de conversas recentes', () => {
    assert.doesNotMatch(agenda, /data-periodo|Hoje<\/button>|Próximos 7 dias|Todos os futuros/);
    assert.doesNotMatch(agenda, /id="conversas"|Conversas recentes/);
    assert.doesNotMatch(js, /\.filtro|agendaPeriodo|cabecalho-dia/);
    // sempre todos os futuros, nas duas formas de leitura
    assert.match(js, /periodo: 'todos'/);
    assert.match(js, /'\/api\/agendamentos\?periodo=todos&status='/);
  });

  test('topo da Agenda: sem linha de resumo; só "Atualizado às HH:MM." e atualização de 60 s mantida', () => {
    assert.doesNotMatch(agenda, /id="agResumo"/);
    assert.doesNotMatch(js, /agResumo|renderResumo|Lido da planilha|Atualiza sozinho/);
    assert.match(js, /'Atualizado às ' \+/);
    assert.match(js, /setInterval\(\(\) => \{[^}]*carregarAgenda\(false\)[^}]*\}, 60000\)/);
  });

  test('linhas com campos rotulados, sem "com" nem "via" colados no texto', () => {
    for (const rotulo of ["'Barbeiro'", "'Origem'"]) assert.ok(js.includes('campo(campos, ' + rotulo), rotulo);
    assert.match(js, /whatsapp: 'WhatsApp', painel: 'Painel', site: 'Site'/);
    assert.doesNotMatch(js, /'com ' \+|'via ' \+/);
    // coluna da esquerda: dia sobre a data; à direita, hora + cliente e os campos
    assert.match(js, /quando\.append\(el\('span', 'dia', nomeDia\(data, hoje\)\), el\('span', 'data', dataCurta\(data\)\)\)/);
    assert.match(js, /corpo\.append\(titulo, campos\)/);
    assert.match(js, /li\.append\(quando, corpo\)/);
  });

  test('seções Agendados e Cancelados expansíveis, com contagem; Cancelados começa recolhido', () => {
    const botao = (id) => (agenda.match(new RegExp('<button[^>]*id="' + id + '"[^>]*>')) || [''])[0];
    const ag = botao('tgAgendados');
    const ca = botao('tgCancelados');
    assert.match(ag, /aria-expanded="true"/);
    assert.match(ag, /aria-controls="agAgendados"/);
    assert.match(ca, /aria-expanded="false"/);
    assert.match(ca, /aria-controls="agCanceladosCorpo"/);
    assert.match(agenda, /<div id="agCanceladosCorpo" hidden>/);
    assert.ok(agenda.indexOf('id="agCancelados"') > agenda.indexOf('id="agCanceladosCorpo"'), 'lista de cancelados dentro do corpo recolhível');
    for (const id of ['agQtd', 'agQtdCanc']) assert.ok(agenda.includes('id="' + id + '"'), id);
    // estado pela seta (forma) e aria-expanded, não só por cor; sem texto "recolher/expandir"
    assert.match(js, /aberta \? '▾' : '▸'/);
    assert.match(js, /setAttribute\('aria-expanded', String\(aberta\)\)/);
    assert.doesNotMatch(agenda + js, /secao-acao|'recolher'|'expandir'/);
  });

  test('Conversas pausadas em Configuração: Retomar pela rota existente e estado vazio', () => {
    assert.ok(configuracao.includes('id="pausadas"'));
    assert.match(js, /filter\(\(c\) => c && c\.pausado\)/);
    assert.match(js, /acao\(btn, '\/api\/conversas\/pausa', \{ id: c\.id, minutos: 0 \}\)/);
    assert.match(js, /'Nenhuma conversa pausada\.'/);
  });

  test('painel sem innerHTML; cancelado marcado por rótulo de texto, não só por cor', () => {
    assert.doesNotMatch(js, /\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write/);
    assert.match(js, /'tag err', 'cancelado'/);
    assert.match(js, /setInterval\(\(\) => \{[^}]*carregarAgenda\(false\)[^}]*\}, 60000\)/);
  });
});
