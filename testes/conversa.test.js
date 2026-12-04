/*
 * conversa.test.js — a conversa completa sem WhatsApp e sem Google.
 * Planilha falsa em memória (127.0.0.1): agendar, remarcar, cancelar, dois
 * barbeiros, entradas inválidas, planilha fora do ar, cache e estado após reinício.
 */
'use strict';

const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { criarPlanilhaFalsa } = require('./planilha-falsa');
const { Planilha } = require('../src/planilha');
const { Estado } = require('../src/estado');
const { Conversa } = require('../src/conversa');
const Agenda = require('../src/agenda');

const AGORA = new Date(2026, 11, 7, 9, 0, 0); // segunda, 07/12/2026, 09:00 (relógio de SP)
const CHAVE = 'chave-teste-1234567890';
const abertas = [];

function pastaTemp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'marcaai-'));
}

async function montar(opcoes = {}) {
  const falsa = criarPlanilhaFalsa(Object.assign({ chave: CHAVE, agora: AGORA }, opcoes));
  const url = await falsa.ouvir();
  abertas.push(falsa);
  const planilha = new Planilha({ url, chave: CHAVE, cacheMs: 0, esperaMs: 10 });
  const pasta = pastaTemp();
  const estado = new Estado({ pasta });
  const conversa = new Conversa({ planilha, estado });
  const falar = (texto, tel) => conversa.responder(texto, tel, { agora: AGORA });
  return { falsa, conversa, estado, planilha, pasta, falar };
}

const txt = (r) => (r.mensagens || []).join('\n');

after(async () => {
  for (const f of abertas) await f.fechar().catch(() => {});
});

async function agendarPrimeiroHorario(falar, tel, nome) {
  await falar('oi', tel);
  await falar('1', tel);
  await falar('1', tel);
  await falar('1', tel);
  await falar(nome, tel);
  return falar('1', tel);
}

describe('um barbeiro: agendar do começo ao fim', () => {
  test('fluxo completo grava a reserva certa', async () => {
    const { falsa, falar } = await montar();
    const tel = '11988887777';

    let r = await falar('oi', tel);
    assert.equal(r.mensagens.length, 2, 'saudação + pergunta');
    assert.match(txt(r), /Barbearia Teste/);
    assert.match(txt(r), /Gostaria de agendar/);

    r = await falar('1', tel);
    assert.match(txt(r), /Qual dia/);
    assert.match(txt(r), /Terça, 08\/12/);

    r = await falar('1', tel);
    assert.match(txt(r), /Qual horário/);

    r = await falar('1', tel);
    assert.match(txt(r), /Como podemos te chamar/);

    r = await falar('Maria', tel);
    assert.match(txt(r), /Confirmando/);

    r = await falar('1', tel);
    assert.match(txt(r), /Pronto, Maria/);

    assert.equal(falsa.dados.reservas.length, 1);
    const reserva = falsa.dados.reservas[0];
    assert.equal(reserva.origem, 'whatsapp');
    assert.equal(reserva.apelido, 'Maria');
    assert.equal(reserva.telefone, tel);
    assert.equal(reserva.barbeiroId, 'br01');
    assert.equal(reserva.data, '2026-12-08');
    assert.equal(reserva.hora, '09:00');

    r = await falar('oi', tel);
    assert.match(txt(r), /Você tem um horário marcado/);
    assert.match(txt(r), /Remarcar/);
  });
});

describe('remarcar', () => {
  test('troca o horário e cancela o antigo', async () => {
    const { falsa, falar } = await montar();
    const tel = '11977776666';
    await agendarPrimeiroHorario(falar, tel, 'João');
    assert.equal(falsa.dados.reservas.length, 1);

    let r = await falar('remarcar', tel);
    assert.match(txt(r), /Qual dia/);
    r = await falar('2', tel);
    assert.match(txt(r), /Qual horário/);
    r = await falar('1', tel);
    assert.match(txt(r), /Trocando/);
    r = await falar('1', tel);
    assert.match(txt(r), /Remarcado/);

    const ativas = falsa.dados.reservas.filter((x) => x.status === 'confirmado');
    assert.equal(ativas.length, 1);
    assert.equal(falsa.dados.reservas.filter((x) => x.status === 'cancelado').length, 1);
    assert.notEqual(ativas[0].data, '2026-12-08');
  });
});

describe('cancelar', () => {
  test('pede confirmação, permite desistir e depois cancela', async () => {
    const { falsa, falar } = await montar();
    const tel = '11966665555';
    await agendarPrimeiroHorario(falar, tel, 'Ana');

    let r = await falar('cancelar', tel);
    assert.match(txt(r), /Cancelar o horário/);
    r = await falar('2', tel);
    assert.match(txt(r), /continua marcado/);
    assert.equal(falsa.dados.reservas.filter((x) => x.status === 'confirmado').length, 1);

    await falar('cancelar', tel);
    r = await falar('1', tel);
    assert.match(txt(r), /foi cancelado/);
    assert.equal(falsa.dados.reservas.filter((x) => x.status === 'confirmado').length, 0);
  });

  test('com dois horários, escolhe pelo id e não pela posição', async () => {
    const { falsa, falar } = await montar();
    const tel = '11955550000';
    await agendarPrimeiroHorario(falar, tel, 'Bia');
    await agendarPrimeiroHorario(falar, tel, 'Bia'); // segundo horário (09:30)
    let r = await falar('cancelar', tel);
    assert.match(txt(r), /Qual horário você quer cancelar/);
    // Enquanto o cliente pensa, o barbeiro cancela o PRIMEIRO pela página dele.
    falsa.dados.reservas[0].status = 'cancelado';
    r = await falar('1', tel); // "1" apontava para o primeiro, que sumiu
    assert.match(txt(r), /Seus horários mudaram/);
    assert.equal(falsa.dados.reservas.filter((x) => x.status === 'confirmado').length, 1, 'o outro horário segue marcado');
  });
});

describe('dois barbeiros', () => {
  test('pergunta com quem, aceita nome e hora digitada, volta até o menu', async () => {
    const { falar } = await montar({
      barbeiros: [
        { id: 'br01', nome: 'Zé', config: { diasSemana: [2, 3, 4, 5, 6], inicio: '09:00', fim: '18:00', duracao: 30, intervalo: 0 } },
        { id: 'br02', nome: 'Rafa', config: { diasSemana: [2, 3, 4, 5, 6], inicio: '10:00', fim: '19:00', duracao: 30, intervalo: 0 } },
      ],
    });
    const tel = '11955554444';
    await falar('oi', tel);
    let r = await falar('1', tel);
    assert.match(txt(r), /Com quem/);
    r = await falar('Rafa', tel);
    assert.match(txt(r), /Qual dia/);
    await falar('1', tel);
    r = await falar('10:00', tel);
    assert.match(txt(r), /Como podemos/);
    await falar('0', tel);
    await falar('0', tel);
    r = await falar('0', tel);
    assert.ok(r.mensagens.length > 0);
  });

  test('"tanto faz" escolhe quem tem menos cortes no dia', async () => {
    const { falsa, falar } = await montar({
      barbeiros: [
        { id: 'br01', nome: 'Zé', config: { diasSemana: [2], inicio: '09:00', fim: '10:00', duracao: 30, intervalo: 0 } },
        { id: 'br02', nome: 'Rafa', config: { diasSemana: [2], inicio: '09:00', fim: '10:00', duracao: 30, intervalo: 0 } },
      ],
      reservas: [{ id: 'x1', barbeiroId: 'br01', telefone: '11900000000', apelido: 'X', data: '2026-12-08', hora: '09:30', status: 'confirmado' }],
    });
    const tel = '11944440000';
    await falar('oi', tel);
    await falar('1', tel);
    await falar('tanto faz', tel);
    await falar('1', tel);
    await falar('09:00', tel);
    await falar('Caio', tel);
    const r = await falar('1', tel);
    assert.match(txt(r), /Pronto, Caio/);
    assert.equal(falsa.dados.reservas.at(-1).barbeiroId, 'br02');
  });
});

describe('entradas inválidas', () => {
  test('texto estranho, número fora da lista e vazio não quebram', async () => {
    const { falar } = await montar();
    const tel = '11944443333';
    await falar('oi', tel);
    await falar('1', tel);
    let r = await falar('banana', tel);
    assert.match(txt(r), /Não entendi/);
    r = await falar('99', tel);
    assert.match(txt(r), /Não entendi/);
    r = await falar('dia 8', tel);
    assert.match(txt(r), /Qual horário/);
    r = await falar('', tel);
    assert.ok(r.mensagens.length > 0);
  });

  test('horário ocupado digitado é recusado', async () => {
    const { falar } = await montar({
      reservas: [{ id: 'x1', barbeiroId: 'br01', telefone: '11900000000', apelido: 'X', data: '2026-12-08', hora: '10:00', status: 'confirmado' }],
    });
    const tel = '11933330000';
    await falar('oi', tel);
    await falar('1', tel);
    await falar('1', tel);
    const r = await falar('10h', tel);
    assert.match(txt(r), /10:00 não está livre/);
  });

  test('apelido só com números é recusado', async () => {
    const { falar } = await montar();
    const tel = '11922220000';
    await falar('oi', tel);
    await falar('1', tel);
    await falar('1', tel);
    await falar('1', tel);
    const r = await falar('12345', tel);
    assert.match(txt(r), /nome ou apelido/);
  });

  test('horário tomado por outro cliente no meio da conversa', async () => {
    const { falsa, falar } = await montar();
    const tel = '11921210000';
    await falar('oi', tel);
    await falar('1', tel);
    await falar('1', tel);
    await falar('1', tel);
    await falar('Lia', tel);
    falsa.dados.reservas.push({ id: 'z', barbeiroId: 'br01', telefone: '11000000000', apelido: 'Z', data: '2026-12-08', hora: '09:00', status: 'confirmado' });
    const r = await falar('1', tel);
    assert.match(txt(r), /não está mais disponível/);
    assert.match(txt(r), /Qual horário/);
  });
});

describe('planilha fora do ar', () => {
  test('erro tratado com mensagem amigável, sem detalhe interno', async () => {
    const planilha = new Planilha({ url: 'http://127.0.0.1:9/exec', chave: CHAVE, cacheMs: 0, timeoutMs: 800, esperaMs: 10 });
    const conversa = new Conversa({ planilha, estado: new Estado({ pasta: pastaTemp() }) });
    const r = await conversa.responder('oi', '11933332222', { agora: AGORA });
    assert.equal(r.ok, false);
    assert.match(txt(r), /problema para acessar a agenda/);
    assert.doesNotMatch(txt(r), /127\.0\.0\.1|ECONNREFUSED|fetch/i);
  });

  test('cache recente segura uma queda curta', async () => {
    const { falsa, planilha } = await montar();
    planilha.cacheMs = 0;
    const primeira = await planilha.loja();
    assert.equal(primeira.ok, true);
    await falsa.fechar();
    const segunda = await planilha.loja();
    assert.equal(segunda.ok, true);
    assert.equal(segunda.velho, true);
  });
});

describe('cache e chave', () => {
  test('sem chave: agenda funciona, mas não consulta reservas', async () => {
    const falsa = criarPlanilhaFalsa({ chave: CHAVE });
    abertas.push(falsa);
    const url = await falsa.ouvir();
    const semChave = new Planilha({ url, chave: '', cacheMs: 0 });
    const r = await semChave.minhasReservas('11999998888');
    assert.ok(r.ok && r.semChave);
    assert.equal(falsa.dados.chamadas.length, 0);
  });

  test('cache evita chamada repetida e forçar ignora o cache', async () => {
    const falsa = criarPlanilhaFalsa({ chave: CHAVE });
    abertas.push(falsa);
    const url = await falsa.ouvir();
    const comCache = new Planilha({ url, chave: CHAVE, cacheMs: 60000 });
    await comCache.loja();
    const antes = falsa.dados.chamadas.length;
    await comCache.loja();
    assert.equal(falsa.dados.chamadas.length, antes);
    await comCache.loja({ forcar: true });
    assert.equal(falsa.dados.chamadas.length, antes + 1);
  });

  test('chave errada: o bot avisa sem expor o motivo', async () => {
    const { conversa, planilha } = await montar();
    planilha.chave = 'chave-errada-000000000';
    const r = await conversa.responder('oi', '11910101010', { agora: AGORA });
    assert.equal(r.ok, false);
    assert.doesNotMatch(txt(r), /chave/i);
  });
});

describe('estado sobrevive ao reinício', () => {
  test('retoma da etapa em que parou', async () => {
    const { conversa, estado, pasta } = await montar();
    const tel = '11922221111';
    await conversa.responder('oi', tel, { agora: AGORA });
    await conversa.responder('1', tel, { agora: AGORA });
    estado.salvar();

    const novo = new Conversa({ planilha: conversa.planilha, estado: new Estado({ pasta }) });
    const r = await novo.responder('1', tel, { agora: AGORA });
    assert.match(txt(r), /Qual horário/);
  });

  test('simulador do painel não mexe na conversa real e grava origem "painel"', async () => {
    const { falsa, conversa, estado } = await montar();
    const tel = '11920202020';
    await conversa.responder('oi', tel, { agora: AGORA });
    await conversa.responder('1', tel, { agora: AGORA }); // conversa real na etapa "dia"
    for (const t of ['oi', '1', '1', '1', 'Teste', '1']) await conversa.simular(t, tel, { agora: AGORA });
    assert.equal(estado.ler(tel).estado.etapa, 'dia', 'conversa real intacta');
    assert.equal(falsa.dados.reservas.at(-1).origem, 'painel');
  });
});

describe('regras de horário (agenda.js)', () => {
  test('gera, filtra ocupados e respeita dia fechado', () => {
    const cfg = Agenda.CONFIG_PADRAO;
    const horarios = Agenda.gerarHorarios(cfg, '2026-12-08');
    assert.equal(horarios[0], '09:00');
    assert.equal(horarios.at(-1), '17:30');
    assert.equal(Agenda.gerarHorarios(cfg, '2026-12-07').length, 0, 'segunda fechado');
    const livres = Agenda.horariosLivres(cfg, [{ data: '2026-12-08', hora: '09:00' }], '2026-12-08', new Date(2026, 11, 7, 9, 0));
    assert.ok(!livres.includes('09:00'));
    assert.equal(livres.length, 17);
  });

  test('horários que já passaram hoje somem da lista', () => {
    const livres = Agenda.horariosLivres(Agenda.CONFIG_PADRAO, [], '2026-12-08', new Date(2026, 11, 8, 12, 10));
    assert.equal(livres[0], '12:30');
  });

  test('criadoEm usa a hora de parede, sem UTC', () => {
    const r = Agenda.reservar(Agenda.CONFIG_PADRAO, [], { data: '2026-12-08', hora: '15:00', apelido: 'A', telefone: '11999990000' },
      new Date(2026, 11, 7, 22, 30));
    assert.equal(r.reserva.criadoEm, '2026-12-07 22:30');
  });
});
