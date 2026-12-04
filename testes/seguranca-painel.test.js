/*
 * seguranca-painel.test.js — o painel HTTP.
 * Escuta em 127.0.0.1, Host conferido, CSRF barrado, token com timingSafeEqual,
 * corpo limitado, entrada validada, erro sem stack, nada de HTML montado com dado externo.
 */
'use strict';

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');

const config = require('../src/config');
const { criarServidor, segredoIgual } = require('../src/servidor');
const { Estado } = require('../src/estado');
const os = require('os');

const CHAVE = 'chave-super-secreta-do-bot-123456';
const TOKEN = 'token-do-painel-com-mais-de-32-caracteres!!';

function cfgBase(extra = {}) {
  return Object.assign(
    config.ler({ arquivo: path.join(os.tmpdir(), 'nao-existe.env'), ambiente: {} }),
    { chaveBot: CHAVE, painelPorta: 0 },
    extra
  );
}

function dublês() {
  const chamadas = [];
  const estado = new Estado({ pasta: fs.mkdtempSync(path.join(os.tmpdir(), 'marcaai-painel-')) });
  estado.gravar('11988887777', { etapa: 'dia', apelido: '<img src=x onerror=alert(1)>' });
  return {
    chamadas,
    estado,
    conversa: {
      simular: async (texto, tel) => {
        chamadas.push(['simular', texto, tel]);
        return { mensagens: ['ok'], etapa: 'menu' };
      },
      esquecerSimulacao: (tel) => chamadas.push(['esquecer', tel]),
    },
    whatsapp: {
      resumo: () => ({ status: 'parado' }),
      iniciar: async () => chamadas.push(['iniciar']),
      limparSessao: async () => chamadas.push(['limpar']),
      desconectar: async () => {
        throw new Error('falha interna em C:\\segredo\\caminho token=' + CHAVE);
      },
      trocarNumero: async (n) => chamadas.push(['trocar', n]),
    },
    planilha: { configurada: true, ultimoDiagnostico: () => null, limparCache: () => {}, testar: async () => ({ ok: true }) },
  };
}

/** Sobe o painel no host da config, porta aleatória. */
async function subir(cfg) {
  const d = dublês();
  const logs = [];
  const app = criarServidor(
    Object.assign({ cfg, log: (...a) => logs.push(a.join(' ')), salvarNumero: (n) => d.chamadas.push(['salvar', n]) }, d)
  );
  const srv = await new Promise((ok) => {
    const s = app.listen(0, cfg.painelHost, () => ok(s));
  });
  cfg.painelPorta = srv.address().port; // hosts válidos são calculados por requisição a partir daqui
  return { srv, d, logs, porta: srv.address().port, endereco: srv.address().address, app };
}

/** Requisição crua (precisamos controlar Host e Origin, que o fetch não deixa). */
function pedir(porta, { metodo = 'GET', caminho = '/', cabecalhos = {}, corpo } = {}) {
  return new Promise((ok, falha) => {
    const req = http.request(
      { host: '127.0.0.1', port: porta, method: metodo, path: caminho, headers: Object.assign({ Host: '127.0.0.1:' + porta }, cabecalhos) },
      (res) => {
        let t = '';
        res.on('data', (c) => (t += c));
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(t);
          } catch (e) {
            json = null;
          }
          ok({ status: res.statusCode, headers: res.headers, texto: t, json });
        });
      }
    );
    req.on('error', falha);
    if (corpo !== undefined) req.write(corpo);
    req.end();
  });
}

const postJson = (porta, caminho, obj, extra = {}) =>
  pedir(porta, {
    metodo: 'POST',
    caminho,
    corpo: typeof obj === 'string' ? obj : JSON.stringify(obj),
    cabecalhos: Object.assign({ 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:' + porta }, extra),
  });

describe('painel local (padrão)', () => {
  let ctx;
  before(async () => {
    ctx = await subir(cfgBase());
  });
  after(() => ctx.srv.close());

  test('padrão da config é 127.0.0.1 e o servidor escuta só no loopback', () => {
    assert.equal(cfgBase().painelHost, '127.0.0.1');
    assert.equal(ctx.endereco, '127.0.0.1');
  });

  test('cabeçalhos de segurança e CSP sem script inline', async () => {
    const r = await pedir(ctx.porta, { caminho: '/' });
    assert.equal(r.status, 200);
    assert.match(r.headers['content-security-policy'], /script-src 'self'/);
    assert.doesNotMatch(r.headers['content-security-policy'], /unsafe-inline|unsafe-eval/);
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['x-frame-options'], 'DENY');
    assert.equal(r.headers['x-powered-by'], undefined);
  });

  test('Host estranho é recusado (DNS rebinding)', async () => {
    const r = await pedir(ctx.porta, { caminho: '/api/status', cabecalhos: { Host: 'evil.example:' + ctx.porta } });
    assert.equal(r.status, 421);
  });

  test('POST de outra origem é recusado (CSRF)', async () => {
    const r = await postJson(ctx.porta, '/api/conectar', {}, { Origin: 'http://evil.example' });
    assert.equal(r.status, 403);
    const r2 = await postJson(ctx.porta, '/api/conectar', {}, { 'Sec-Fetch-Site': 'cross-site' });
    assert.equal(r2.status, 403);
    assert.ok(!ctx.d.chamadas.some((c) => c[0] === 'iniciar'));
  });

  test('POST "simples" (text/plain, formulário) é recusado', async () => {
    const r = await pedir(ctx.porta, {
      metodo: 'POST', caminho: '/api/reparar', corpo: '{}', cabecalhos: { 'Content-Type': 'text/plain' },
    });
    assert.equal(r.status, 415);
    assert.ok(!ctx.d.chamadas.some((c) => c[0] === 'limpar'));
  });

  test('corpo acima de 4 KB → 413 sem stack', async () => {
    const r = await postJson(ctx.porta, '/api/simular', { texto: 'x'.repeat(6000), telefone: '11999990000' });
    assert.equal(r.status, 413);
    assert.deepEqual(Object.keys(r.json), ['ok', 'erro']);
    assert.doesNotMatch(r.texto, /\bat \w|node_modules|\.js:\d/);
  });

  test('JSON quebrado → 400 sem stack', async () => {
    const r = await postJson(ctx.porta, '/api/simular', '{"texto":');
    assert.equal(r.status, 400);
    assert.doesNotMatch(r.texto, /\bat \w|node_modules|SyntaxError|\.js:\d/);
  });

  test('erro interno → 500 genérico, detalhe e chave fora da resposta', async () => {
    const r = await postJson(ctx.porta, '/api/desconectar', {});
    assert.equal(r.status, 500);
    assert.doesNotMatch(r.texto, /segredo|caminho|chave-super/);
    assert.equal(r.json.erro, 'Erro interno. Veja o terminal do bot.');
  });

  test('rota inexistente e método errado → JSON curto', async () => {
    assert.equal((await pedir(ctx.porta, { caminho: '/api/nada' })).status, 404);
    assert.equal((await pedir(ctx.porta, { metodo: 'DELETE', caminho: '/api/status' })).status, 405);
  });

  test('validação de entrada nas rotas', async () => {
    assert.equal((await postJson(ctx.porta, '/api/simular', { texto: 123, telefone: '11999990000' })).status, 400);
    assert.equal((await postJson(ctx.porta, '/api/simular', { texto: 'oi', telefone: '12' })).status, 400);
    assert.equal((await postJson(ctx.porta, '/api/simular', { texto: 'a'.repeat(501), telefone: '11999990000' })).status, 400);
    assert.equal((await postJson(ctx.porta, '/api/simular', ['oi'])).status, 400);
    assert.equal((await postJson(ctx.porta, '/api/numero', { numero: '123' })).status, 400);
    assert.equal((await postJson(ctx.porta, '/api/numero', { numero: { $ne: 1 } })).status, 400);
    const ok = await postJson(ctx.porta, '/api/simular', { texto: 'oi', telefone: '(11) 99999-0000' });
    assert.equal(ok.status, 200);
    assert.deepEqual(ctx.d.chamadas.find((c) => c[0] === 'simular'), ['simular', 'oi', '11999990000']);
  });

  test('troca de número grava só o número validado e reinicia a sessão', async () => {
    const r = await postJson(ctx.porta, '/api/numero', { numero: '+55 (11) 98765-4321' });
    assert.equal(r.status, 200);
    assert.ok(ctx.d.chamadas.some((c) => c[0] === 'salvar' && c[1] === '5511987654321'));
    assert.ok(ctx.d.chamadas.some((c) => c[0] === 'trocar' && c[1] === '5511987654321'));
  });

  test('status não expõe a chave nem telefone completo', async () => {
    const r = await pedir(ctx.porta, { caminho: '/api/status' });
    assert.equal(r.status, 200);
    assert.ok(!r.texto.includes(CHAVE));
    assert.ok(!r.texto.includes('11988887777'));
    assert.equal(r.json.conversas[0].telefone, '***7777');
    assert.equal(r.json.chaveBot, true);
  });

  test('limpar pausa: valida telefone e minutos', async () => {
    const r = (corpo) => postJson(ctx.porta, '/api/conversas/pausa', corpo);
    for (const corpo of [
      {},
      { telefone: '11988887777' },
      { telefone: '11988887777', minutos: -1 },
      { telefone: '11988887777', minutos: 1441 },
      { telefone: '11988887777', minutos: 1.5 },
      { telefone: '11988887777', minutos: '0' },
      { telefone: '123', minutos: 0 },
      { telefone: 11988887777, minutos: 0 },
      { telefone: { $ne: 1 }, minutos: 0 },
      { telefone: 'x'.repeat(31), minutos: 0 },
      { id: 'nao-e-hex', minutos: 0 },
      { id: 'a'.repeat(24), minutos: 0 },
    ]) {
      const res = await r(corpo);
      assert.equal(res.status, 400, JSON.stringify(corpo));
      assert.equal(res.json.ok, false);
      assert.doesNotMatch(res.texto, /at |\.js:/);
    }
  });

  test('limpar pausa: só JSON, da própria origem e do Host certo', async () => {
    const corpo = JSON.stringify({ telefone: '11988887777', minutos: 0 });
    const outraOrigem = await postJson(ctx.porta, '/api/conversas/pausa', corpo, { Origin: 'http://evil.example' });
    assert.equal(outraOrigem.status, 403);
    const textoPuro = await pedir(ctx.porta, { metodo: 'POST', caminho: '/api/conversas/pausa', corpo, cabecalhos: { 'Content-Type': 'text/plain' } });
    assert.equal(textoPuro.status, 415);
    const host = await postJson(ctx.porta, '/api/conversas/pausa', corpo, { Host: 'evil.example:' + ctx.porta });
    assert.equal(host.status, 421);
  });

  test('limpar pausa por telefone: o bot volta a responder; minutos > 0 pausa', async () => {
    const est = ctx.d.estado;
    est.pausar('11988887777', 45);
    assert.equal(est.pausado('11988887777'), true);
    const r = await postJson(ctx.porta, '/api/conversas/pausa', { telefone: '(11) 98888-7777', minutos: 0 });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true, pausado: false, pausadoAte: 0 });
    assert.equal(est.pausado('11988887777'), false);
    assert.ok(ctx.logs.some((l) => /pausa removida/.test(l) && l.includes('***7777') && !l.includes('11988887777')));

    const p = await postJson(ctx.porta, '/api/conversas/pausa', { telefone: '11988887777', minutos: 10 });
    assert.equal(p.status, 200);
    assert.equal(p.json.pausado, true);
    assert.equal(est.pausado('11988887777'), true);
    est.retomar('11988887777');
  });

  test('limpar pausa pelo id opaco do status (o painel não recebe o telefone completo)', async () => {
    const est = ctx.d.estado;
    est.pausar('11988887777', 45);
    const s = await pedir(ctx.porta, { caminho: '/api/status' });
    const c = s.json.conversas.find((x) => x.telefone === '***7777');
    assert.equal(c.pausado, true);
    assert.ok(c.pausadoAte > Date.now());
    assert.match(c.id, /^[0-9a-f]{24}$/);
    assert.ok(!s.texto.includes('11988887777'));
    const r = await postJson(ctx.porta, '/api/conversas/pausa', { id: c.id, minutos: 0 });
    assert.equal(r.status, 200);
    assert.equal(est.pausado('11988887777'), false);
  });

  test('log do erro interno não contém a chave quando o log redige segredos', () => {
    const { criarLog } = require('../src/log');
    const saida = [];
    const log = criarLog({ segredos: () => [CHAVE], saida: (l) => saida.push(l) });
    for (const linha of ctx.logs) log(linha);
    assert.ok(saida.length > 0);
    assert.ok(saida.every((l) => !l.includes(CHAVE)));
  });
});

describe('token do painel', () => {
  let ctx;
  before(async () => {
    ctx = await subir(cfgBase({ painelToken: TOKEN }));
  });
  after(() => ctx.srv.close());

  test('sem token ou com token errado → 401', async () => {
    assert.equal((await pedir(ctx.porta, { caminho: '/api/status' })).status, 401);
    const errado = await pedir(ctx.porta, { caminho: '/api/status', cabecalhos: { Authorization: 'Bearer ' + TOKEN.slice(0, -1) + '?' } });
    assert.equal(errado.status, 401);
    assert.ok(!errado.texto.includes(TOKEN));
  });

  test('token certo → 200', async () => {
    const r = await pedir(ctx.porta, { caminho: '/api/status', cabecalhos: { Authorization: 'Bearer ' + TOKEN } });
    assert.equal(r.status, 200);
  });

  test('comparação usa crypto.timingSafeEqual', () => {
    const fonte = fs.readFileSync(path.join(__dirname, '..', 'src', 'servidor.js'), 'utf8');
    assert.match(fonte, /crypto\.timingSafeEqual/);
    assert.equal(segredoIgual('abc', 'abc'), true);
    assert.equal(segredoIgual('abc', 'abcd'), false);
    assert.equal(segredoIgual('', ''), false, 'segredo vazio nunca confere');
  });
});

describe('exposição em rede só com opt-in explícito', () => {
  const base = () => cfgBase({ painelPorta: 3000 });

  test('0.0.0.0 sem opt-in é recusado', () => {
    const p = config.problemas(Object.assign(base(), { painelHost: '0.0.0.0' }));
    assert.ok(p.some((x) => /PAINEL_EXPOR_REDE=sim/.test(x)));
  });

  test('opt-in sem token forte é recusado', () => {
    const p = config.problemas(Object.assign(base(), { painelHost: '0.0.0.0', painelExporRede: true, painelToken: 'curto' }));
    assert.ok(p.length > 0);
  });

  test('opt-in + token de 32+ caracteres é aceito', () => {
    const p = config.problemas(Object.assign(base(), { painelHost: '0.0.0.0', painelExporRede: true, painelToken: TOKEN }));
    assert.deepEqual(p, []);
  });

  test('config lida do .env respeita PAINEL_HOST e o opt-in', () => {
    const cfg = config.ler({ arquivo: 'x', ambiente: { PAINEL_HOST: '192.168.0.10', PAINEL_EXPOR_REDE: 'SIM', PAINEL_TOKEN: TOKEN } });
    assert.equal(cfg.painelHost, '192.168.0.10');
    assert.equal(cfg.painelExporRede, true);
    assert.deepEqual(config.problemas(cfg), []);
  });
});

describe('arquivos do painel', () => {
  const pub = path.join(__dirname, '..', 'public');

  test('painel.js nunca monta HTML com dado externo', () => {
    const js = fs.readFileSync(path.join(pub, 'painel.js'), 'utf8');
    assert.doesNotMatch(js, /\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
  });

  test('painel.html não tem script nem estilo inline', () => {
    const html = fs.readFileSync(path.join(pub, 'painel.html'), 'utf8');
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/);
    assert.doesNotMatch(html, /\son\w+=|<style|\sstyle=/);
  });
});
