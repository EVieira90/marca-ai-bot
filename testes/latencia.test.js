/*
 * latencia.test.js — uma ida à planilha por mensagem (ação "contexto"), queda
 * paralela para planilha antiga e cache que sobrevive a uma gravação.
 */
'use strict';

const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { criarPlanilhaFalsa } = require('./planilha-falsa');
const { criarPlanilhaPronta } = require('./apps-script-falso');
const { Planilha } = require('../src/planilha');
const { Estado } = require('../src/estado');
const { Conversa } = require('../src/conversa');

const AGORA = new Date(2026, 11, 7, 9, 0, 0); // segunda, 07/12/2026, 09:00 (SP)
const CHAVE = 'chave-teste-1234567890';
const TEL = '11912345678';
const abertas = [];
after(async () => {
  for (const f of abertas) await f.fechar().catch(() => {});
});

async function montar(opcoesFalsa = {}, opcoesPlanilha = {}) {
  const falsa = criarPlanilhaFalsa(Object.assign({ chave: CHAVE, agora: AGORA }, opcoesFalsa));
  abertas.push(falsa);
  const url = await falsa.ouvir();
  const logs = [];
  const planilha = new Planilha(Object.assign({ url, chave: CHAVE, cacheMs: 0, cacheReservasMs: 0, esperaMs: 10,
    log: (...a) => logs.push(a.join(' ')) }, opcoesPlanilha));
  const conversa = new Conversa({ planilha, estado: new Estado({ pasta: fs.mkdtempSync(path.join(os.tmpdir(), 'lat-')) }) });
  const falar = (t, tel = TEL) => conversa.responder(t, tel, { agora: AGORA });
  /** Ações chamadas na planilha durante fn(). */
  const durante = async (fn) => {
    const antes = falsa.dados.chamadas.length;
    const r = await fn();
    return { r, acoes: falsa.dados.chamadas.slice(antes).map((c) => c.acao) };
  };
  return { falsa, planilha, conversa, falar, durante, logs };
}

function diaFuturo(n) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });
  return f.format(new Date(Date.now() + n * 86400000));
}

describe('Codigo.gs: ação contexto', () => {
  test('devolve a loja igual a "barbearia" + as reservas futuras do telefone', () => {
    const gs = criarPlanilhaPronta();
    gs.post({ acao: 'reservar', data: diaFuturo(2), hora: '10:00', apelido: 'Rui', telefone: '11977776666', origem: 'whatsapp' });
    gs.post({ acao: 'reservar', data: diaFuturo(3), hora: '11:00', apelido: 'Ana', telefone: '11955554444', origem: 'whatsapp' });

    const ctx = gs.post({ acao: 'contexto', telefone: '5511977776666', chave: gs.chave });
    assert.equal(ctx.ok, true, JSON.stringify(ctx));
    const loja = gs.post({ acao: 'barbearia' });
    assert.deepEqual({ barbearia: ctx.barbearia, barbeiros: ctx.barbeiros, ocupados: ctx.ocupados },
      { barbearia: loja.barbearia, barbeiros: loja.barbeiros, ocupados: loja.ocupados });
    assert.equal(ctx.ocupados.length, 2);
    assert.deepEqual(ctx.reservas, gs.post({ acao: 'minhasReservas', telefone: '11977776666', chave: gs.chave }).reservas);
    assert.equal(ctx.reservas.length, 1);
    assert.equal(ctx.reservas[0].apelido, 'Rui');
    assert.deepEqual(Object.keys(ctx.reservas[0]).sort(), ['apelido', 'barbeiro', 'barbeiroId', 'data', 'hora', 'id']);
  });

  test('exige a chave do bot e só por POST', () => {
    const gs = criarPlanilhaPronta();
    for (const chave of ['', 'errada-errada-errada', undefined]) {
      const r = gs.post({ acao: 'contexto', telefone: '11977776666', chave });
      assert.equal(r.ok, false);
      assert.equal(r.barbeiros, undefined, 'sem chave não vaza nem a loja por este caminho');
      assert.ok(!JSON.stringify(r).includes(gs.chave));
    }
    const porGet = gs.get({ acao: 'contexto', telefone: '11977776666', chave: gs.chave });
    assert.equal(porGet.ok, false);
    assert.match(porGet.erro, /POST/);
  });

  test('ações antigas continuam com o mesmo contrato', () => {
    const gs = criarPlanilhaPronta();
    const loja = gs.post({ acao: 'barbearia' });
    assert.deepEqual(Object.keys(loja).sort(), ['barbearia', 'barbeiros', 'ocupados', 'ok']);
    const minhas = gs.post({ acao: 'minhasReservas', telefone: '11977776666', chave: gs.chave });
    assert.deepEqual(Object.keys(minhas).sort(), ['ok', 'reservas']);
    assert.equal(gs.post({ acao: 'livres', data: diaFuturo(2) }).ok, true);
  });
});

describe('uma chamada por mensagem', () => {
  test('cada mensagem faz UMA chamada (contexto), com a chave no corpo', async () => {
    const { falsa, falar, durante } = await montar();
    for (const t of ['oi', '1', '0', '2', 'oi', '3']) {
      const { r, acoes } = await durante(() => falar(t));
      assert.deepEqual(acoes, ['contexto'], 'mensagem "' + t + '"');
      assert.equal(r.diagnostico.chamadas, 1);
      assert.equal(r.diagnostico.modo, 'contexto');
      assert.ok(Number.isFinite(r.diagnostico.ms));
    }
    for (const c of falsa.dados.chamadas) {
      assert.equal(c.metodo, 'POST');
      assert.equal(c.url, '/exec');
      assert.equal(c.corpo.chave, CHAVE);
    }
  });

  test('sem chave do bot: só "barbearia", uma chamada', async () => {
    const { falar, durante, planilha } = await montar();
    planilha.chave = '';
    const { r, acoes } = await durante(() => falar('oi'));
    assert.deepEqual(acoes, ['barbearia']);
    assert.equal(r.ok, true);
  });

  test('cache quente: mensagens seguidas não chamam a planilha', async () => {
    const { falar, durante } = await montar({}, { cacheMs: 15000, cacheReservasMs: 12000 });
    assert.deepEqual((await durante(() => falar('oi'))).acoes, ['contexto']);
    const { r, acoes } = await durante(() => falar('1'));
    assert.deepEqual(acoes, []);
    assert.equal(r.diagnostico.chamadas, 0);
  });

  test('cache das reservas do cliente nunca passa de 15 s', () => {
    assert.equal(new Planilha({ cacheReservasMs: 600000 }).cacheReservasMs, 15000);
    assert.equal(new Planilha({}).cacheReservasMs, 12000);
  });

  test('chave errada: mensagem amigável, sem cair para a compatibilidade', async () => {
    const { falar, durante, planilha } = await montar();
    planilha.chave = 'chave-errada-000000000';
    const { r, acoes } = await durante(() => falar('oi'));
    assert.equal(r.ok, false);
    assert.doesNotMatch(r.mensagens.join(' '), /chave/i);
    assert.deepEqual(acoes, ['contexto']);
    assert.equal(planilha.modo, 'contexto');
  });
});

describe('planilha antiga (sem contexto)', () => {
  test('cai para barbearia + minhasReservas em paralelo e avisa no log', async () => {
    const { falar, durante, planilha, logs } = await montar({ semContexto: true, atrasoMs: 300 });

    const primeira = await durante(() => falar('oi'));
    assert.equal(primeira.r.ok, true);
    assert.equal(primeira.acoes[0], 'contexto');
    assert.deepEqual(primeira.acoes.slice(1).sort(), ['barbearia', 'minhasReservas']);
    assert.equal(planilha.modo, 'compatibilidade');
    assert.equal(logs.filter((l) => /DEGRADADO/.test(l)).length, 1);

    // Daqui em diante, nem tenta "contexto": duas chamadas, ao mesmo tempo.
    const inicio = Date.now();
    const segunda = await durante(() => falar('1'));
    const ms = Date.now() - inicio;
    assert.deepEqual(segunda.acoes.sort(), ['barbearia', 'minhasReservas']);
    assert.ok(ms < 550, 'em paralelo (~300 ms), não em sequência (~600 ms): ' + ms + ' ms');
    assert.equal(segunda.r.diagnostico.modo, 'compatibilidade');
    assert.equal(segunda.r.diagnostico.chamadas, 2);
    assert.equal(logs.filter((l) => /DEGRADADO/.test(l)).length, 1, 'avisa uma vez, não a cada mensagem');
  });

  test('depois de republicada, volta a usar contexto (sonda em paralelo)', async () => {
    const { falsa, falar, durante, planilha, logs } = await montar({ semContexto: true });
    await falar('oi');
    assert.equal(planilha.modo, 'compatibilidade');

    falsa.comportamento.semContexto = false; // dono republicou o Codigo.gs
    planilha._semContextoDesde -= 10 * 60 * 1000; // passaram 10 minutos
    const sondagem = await durante(() => falar('1'));
    assert.deepEqual(sondagem.acoes.sort(), ['barbearia', 'contexto', 'minhasReservas']);
    assert.equal(planilha.modo, 'contexto');
    assert.ok(logs.some((l) => /voltou a responder/.test(l)));

    assert.deepEqual((await durante(() => falar('0'))).acoes, ['contexto']);
  });

  test('o botão "Testar agora" (limparCache) também volta a tentar contexto', async () => {
    const { falsa, falar, durante, planilha } = await montar({ semContexto: true });
    await falar('oi');
    falsa.comportamento.semContexto = false;
    planilha.limparCache();
    assert.deepEqual((await durante(() => falar('1'))).acoes, ['contexto']);
  });
});

describe('depois de gravar, o cache é ajustado e não descartado', () => {
  test('reservar: próxima mensagem não chama a planilha e já vê o horário ocupado', async () => {
    const { falar, durante, planilha } = await montar({}, { cacheMs: 60000, cacheReservasMs: 15000 });
    for (const t of ['oi', '1', '1', '1', 'Rui']) await falar(t);
    const gravou = await durante(() => falar('1'));
    assert.deepEqual(gravou.acoes, ['reservar'], 'confirmar = só a escrita');
    assert.match(gravou.r.mensagens.join('\n'), /[Cc]onfirmad|[Aa]gendad|[Mm]arcad/);

    const depois = await durante(() => falar('oi'));
    assert.deepEqual(depois.acoes, [], 'nada de voltar a buscar tudo');
    const reserva = planilha._reservas.get(TEL).reservas[0];
    assert.ok(reserva && reserva.id);
    assert.ok(planilha._cache.dados.ocupados.some((o) => o.data === reserva.data && o.hora === reserva.hora));
  });

  test('cancelar: libera o horário no cache e tira da lista do cliente', async () => {
    const { falsa, falar, durante, planilha } = await montar({}, { cacheMs: 60000, cacheReservasMs: 15000 });
    for (const t of ['oi', '1', '1', '1', 'Rui', '1']) await falar(t);
    const r = planilha._reservas.get(TEL).reservas[0];
    await falar('oi');
    await falar('3');
    const cancelou = await durante(() => falar('1'));
    assert.deepEqual(cancelou.acoes, ['cancelarCliente']);
    assert.equal(falsa.dados.reservas[0].status, 'cancelado');
    assert.deepEqual(planilha._reservas.get(TEL).reservas, []);
    assert.ok(!planilha._cache.dados.ocupados.some((o) => o.data === r.data && o.hora === r.hora));
  });

  test('horário tomado por outro: o cache velho é descartado', async () => {
    const { planilha } = await montar({}, { cacheMs: 60000, cacheReservasMs: 15000 });
    await planilha.contexto(TEL);
    const outro = await planilha.executar({ tipo: 'reservar', data: '2026-12-08', hora: '09:00', apelido: 'A', telefone: '11900000001' });
    assert.equal(outro.ok, true);
    const recusado = await planilha.executar({ tipo: 'reservar', data: '2026-12-08', hora: '09:00', apelido: 'B', telefone: TEL });
    assert.equal(recusado.ok, false);
    assert.equal(planilha._cache, null);
    assert.equal(planilha._reservas.has(TEL), false);
  });
});
