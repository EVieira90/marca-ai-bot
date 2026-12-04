/*
 * servidor.js — painel local (padrão http://127.0.0.1:3000).
 *
 * Camadas de proteção, nesta ordem:
 *  1. Escuta em 127.0.0.1 por padrão (index.js). Rede só com opt-in + token.
 *  2. Cabeçalho Host conferido quando o painel é local (barra DNS rebinding).
 *  3. Token opcional (obrigatório fora do loopback) em Authorization: Bearer,
 *     comparado com crypto.timingSafeEqual.
 *  4. Toda escrita é POST com Content-Type application/json e Origin igual ao
 *     do painel (barra CSRF a partir de outro site aberto no navegador).
 *  5. Corpo JSON de até 4 KB; cada campo validado.
 *  6. Erro para o navegador sem stack trace nem detalhe interno.
 *  7. CSP sem script inline; nenhum dado vindo do cliente é tratado como HTML.
 */
'use strict';

const path = require('path');
const crypto = require('crypto');
const express = require('express');

const config = require('./config');
const { redigirTelefone } = require('./log');
const { MAX_TEXTO } = require('./mensagem');
const relogio = require('./relogio');

const PUBLICO = path.join(config.RAIZ, 'public');

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** Comparação em tempo constante (hash antes, para tamanhos diferentes não vazarem). */
function segredoIgual(recebido, esperado) {
  const a = crypto.createHash('sha256').update(String(recebido || ''), 'utf8').digest();
  const b = crypto.createHash('sha256').update(String(esperado || ''), 'utf8').digest();
  return crypto.timingSafeEqual(a, b) && !!esperado;
}

class ErroEntrada extends Error {
  constructor(mensagem) {
    super(mensagem);
    this.status = 400;
    this.publico = true;
  }
}

function texto(corpo, campo, max) {
  const v = corpo[campo];
  if (typeof v !== 'string') throw new ErroEntrada('Campo "' + campo + '" ausente ou inválido.');
  if (v.length > max) throw new ErroEntrada('Campo "' + campo + '" grande demais.');
  return v;
}

function telefoneTeste(corpo) {
  const d = config.limparNumero(texto(corpo, 'telefone', 30));
  if (d.length !== 10 && d.length !== 11) throw new ErroEntrada('Telefone de teste inválido. Use DDD + número.');
  return d;
}

const MAX_PAUSA_MINUTOS = 1440;

/** minutos inteiros de 0 (limpa a pausa) a 1440 (24 h). */
function minutosPausa(corpo) {
  const v = corpo.minutos;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > MAX_PAUSA_MINUTOS) {
    throw new ErroEntrada('Minutos inválidos. Use um número inteiro de 0 a ' + MAX_PAUSA_MINUTOS + '.');
  }
  return v;
}

const PERIODOS = { hoje: 0, '7dias': 6, todos: null };
const STATUS_PAINEL = new Set(['confirmado', 'cancelado']);

/** "2026-12-04" + n dias, sem passar por UTC/toISOString. */
function somarDias(iso, n) {
  const [a, m, d] = iso.split('-').map(Number);
  const x = new Date(a, m - 1, d + n, 12);
  return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
}

/** periodo/status do painel → filtros da planilha. Sempre a partir de hoje (São Paulo). */
function filtroAgenda(fonte) {
  const periodo = fonte.periodo === undefined ? 'hoje' : fonte.periodo;
  const status = fonte.status === undefined ? 'confirmado' : fonte.status;
  if (typeof periodo !== 'string' || !Object.prototype.hasOwnProperty.call(PERIODOS, periodo)) {
    throw new ErroEntrada('Período inválido. Use hoje, 7dias ou todos.');
  }
  if (typeof status !== 'string' || !STATUS_PAINEL.has(status)) throw new ErroEntrada('Status inválido. Use confirmado ou cancelado.');
  const de = relogio.hojeISO();
  const ate = PERIODOS[periodo] === null ? '' : somarDias(de, PERIODOS[periodo]);
  return { periodo, status, de, ate };
}

/**
 * criarServidor({ cfg, conversa, whatsapp, planilha, estado, log, salvarNumero })
 * cfg: objeto de config.ler() (host, porta, token...).
 */
function criarServidor({ cfg, conversa, whatsapp, planilha, estado, log, salvarNumero }) {
  const registrar = log || (() => {});

  // Identificador opaco de cada conversa para o painel (o telefone completo não sai daqui).
  // Chave aleatória por processo: o id não serve fora desta execução do bot.
  const chaveIds = crypto.randomBytes(32);
  const idConversa = (tel) => crypto.createHmac('sha256', chaveIds).update(String(tel)).digest('hex').slice(0, 24);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);
  app.set('etag', false);

  const local = config.ehHostLocal(cfg.painelHost);
  const nomesLocais = ['127.0.0.1', 'localhost', '[::1]'];
  const hostValido = (h) => nomesLocais.some((n) => String(h || '').toLowerCase() === n + ':' + cfg.painelPorta);
  const origemValida = (o) => nomesLocais.some((n) => String(o || '').toLowerCase() === 'http://' + n + ':' + cfg.painelPorta);

  // --- cabeçalhos de segurança em tudo ---
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'no-store',
    });
    next();
  });

  // --- 2) Host (anti DNS rebinding) quando o painel é local ---
  app.use((req, res, next) => {
    if (local && !hostValido(req.headers.host)) {
      return res.status(421).json({ ok: false, erro: 'Host não permitido.' });
    }
    next();
  });

  // --- 3) Token (se configurado) para toda a API ---
  app.use('/api', (req, res, next) => {
    if (!cfg.painelToken) return next();
    const m = String(req.headers.authorization || '').match(/^Bearer (.+)$/);
    if (m && segredoIgual(m[1], cfg.painelToken)) return next();
    return res.status(401).json({ ok: false, erro: 'Token do painel ausente ou incorreto.' });
  });

  // --- 4) Escritas: só JSON e só da própria origem ---
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    if (req.method !== 'POST') return res.status(405).json({ ok: false, erro: 'Método não permitido.' });
    if (!req.is('application/json')) return res.status(415).json({ ok: false, erro: 'Use Content-Type: application/json.' });
    const origem = req.headers.origin;
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') {
      return res.status(403).json({ ok: false, erro: 'Origem não permitida.' });
    }
    if (origem !== undefined && local && !origemValida(origem)) {
      return res.status(403).json({ ok: false, erro: 'Origem não permitida.' });
    }
    next();
  });

  // --- 5) Corpo JSON pequeno ---
  app.use('/api', express.json({ limit: '4kb', strict: true, type: 'application/json' }));

  app.use(express.static(PUBLICO, { index: 'painel.html', maxAge: 0, dotfiles: 'deny', redirect: false }));

  app.get('/saude', (req, res) => res.json({ ok: true }));

  app.get('/api/status', (req, res) => {
    res.json({
      ok: true,
      nome: cfg.nomePainel,
      pausaMinutos: cfg.pausaHumanaMinutos,
      chaveBot: !!cfg.chaveBot,
      planilhaConfigurada: planilha.configurada,
      planilha: planilha.ultimoDiagnostico(),
      planilhaModo: planilha.modo,
      whatsapp: whatsapp.resumo(),
      conversas: estado.resumo(redigirTelefone, 30, idConversa),
      exposto: !local,
    });
  });

  // Agenda do dono. Não depende do WhatsApp; a planilha guarda 60 s por filtro.
  async function responderAgenda(res, filtro, forcar) {
    const r = await planilha.agendamentos({ de: filtro.de, ate: filtro.ate, status: filtro.status }, { forcar });
    if (!r.ok) {
      const erro = r.semChave ? 'CHAVE_BOT vazia no .env: a agenda precisa da chave do bot.' : 'Não consegui ler a agenda da planilha agora.';
      return res.status(502).json({ ok: false, erro });
    }
    res.json({ ok: true, periodo: filtro.periodo, status: filtro.status, de: filtro.de, ate: filtro.ate,
      hoje: filtro.de, atualizadoEm: r.em, agendamentos: r.agendamentos });
  }

  app.get('/api/agendamentos', async (req, res) => {
    await responderAgenda(res, filtroAgenda(req.query || {}), false);
  });

  app.post('/api/agendamentos/atualizar', async (req, res) => {
    await responderAgenda(res, filtroAgenda(req.body || {}), true);
  });

  app.post('/api/simular', async (req, res) => {
    const corpo = req.body || {};
    const msg = texto(corpo, 'texto', MAX_TEXTO).trim();
    if (!msg) throw new ErroEntrada('Texto vazio.');
    const tel = telefoneTeste(corpo);
    const r = await conversa.simular(msg, tel);
    const d = r.diagnostico || {};
    res.json({
      ok: true,
      mensagens: (r.mensagens || []).map(String),
      etapa: String(r.etapa || ''),
      // Só números e um rótulo fixo: tempo da resposta e idas ao Apps Script.
      diagnostico: { ms: Number(d.ms) || 0, chamadas: Number(d.chamadas) || 0, modo: String(d.modo || '').slice(0, 20) },
    });
  });

  app.post('/api/simular/reiniciar', (req, res) => {
    conversa.esquecerSimulacao(telefoneTeste(req.body || {}));
    res.json({ ok: true });
  });

  // Pausa de uma conversa: { telefone | id, minutos }. minutos 0 = o bot volta a responder.
  // O painel manda o `id` opaco do /api/status; `telefone` serve para quem sabe o número.
  app.post('/api/conversas/pausa', (req, res) => {
    const corpo = req.body || {};
    const minutos = minutosPausa(corpo);
    let tel = '';
    if (corpo.id !== undefined) {
      const id = texto(corpo, 'id', 64);
      if (!/^[0-9a-f]{24}$/.test(id)) throw new ErroEntrada('Conversa inválida.');
      tel = estado.telefoneDoId(id, idConversa);
      if (!tel) throw new ErroEntrada('Conversa não encontrada. Atualize a página.');
    } else {
      tel = config.limparNumero(texto(corpo, 'telefone', 30));
      if (!/^\d{10,15}$/.test(tel)) throw new ErroEntrada('Telefone inválido. Use DDD + número.');
    }
    if (minutos === 0) {
      if (estado.retomar(tel)) registrar('[painel] pausa removida para', redigirTelefone(tel), '- bot volta a responder');
    } else if (estado.pausar(tel, minutos)) {
      registrar('[painel] conversa', redigirTelefone(tel), 'pausada por', minutos, 'min');
    }
    res.json({ ok: true, pausado: estado.pausado(tel), pausadoAte: estado.ler(tel).pausadoAte || 0 });
  });

  app.post('/api/numero', async (req, res) => {
    const novo = config.numeroComPais(texto(req.body || {}, 'numero', 30));
    if (!novo) throw new ErroEntrada('Número inválido. Use 55 + DDD + número.');
    salvarNumero(novo);
    registrar('[painel] número do bot trocado para', redigirTelefone(novo), '- nova sessão');
    await whatsapp.trocarNumero(novo);
    res.json({ ok: true, numero: novo });
  });

  app.post('/api/conectar', async (req, res) => {
    await whatsapp.iniciar();
    res.json({ ok: true });
  });

  app.post('/api/reparar', async (req, res) => {
    await whatsapp.limparSessao();
    await whatsapp.iniciar();
    res.json({ ok: true });
  });

  app.post('/api/desconectar', async (req, res) => {
    await whatsapp.desconectar();
    res.json({ ok: true });
  });

  app.post('/api/planilha/testar', async (req, res) => {
    planilha.limparCache();
    res.json(await planilha.testar({ forcar: true }));
  });

  app.use((req, res) => res.status(404).json({ ok: false, erro: 'Não encontrado.' }));

  // --- 6) Erros: resposta genérica, detalhe só no log (redigido) ---
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err && err.publico) return res.status(err.status).json({ ok: false, erro: err.message });
    if (err && err.type === 'entity.too.large') return res.status(413).json({ ok: false, erro: 'Corpo grande demais.' });
    if (err && err.type === 'entity.parse.failed') return res.status(400).json({ ok: false, erro: 'JSON inválido.' });
    if (err && err.status >= 400 && err.status < 500) return res.status(err.status).json({ ok: false, erro: 'Pedido inválido.' });
    registrar('[painel] erro interno em', req.method, req.path, '-', err && err.message);
    res.status(500).json({ ok: false, erro: 'Erro interno. Veja o terminal do bot.' });
  });

  return app;
}

module.exports = { criarServidor, segredoIgual, filtroAgenda, somarDias, MAX_PAUSA_MINUTOS };
