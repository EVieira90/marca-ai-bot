/*
 * index.js — liga tudo.
 *   npm start                 → bot + painel (http://127.0.0.1:3000)
 *   SEM_WHATSAPP=1 npm start  → só o painel (não conecta o WhatsApp)
 */
'use strict';

// O processo inteiro pensa no horário da barbearia, seja qual for o fuso da máquina.
process.env.TZ = 'America/Sao_Paulo';

const fs = require('fs');

const config = require('./config');
const { criarLog } = require('./log');
const { Planilha } = require('./planilha');
const { Estado } = require('./estado');
const { Conversa } = require('./conversa');
const { WhatsApp, protegerSessao } = require('./whatsapp');
const { criarServidor } = require('./servidor');

const cfg = config.ler();
const log = criarLog({ segredos: () => [cfg.chaveBot, cfg.painelToken] });

const erros = config.problemas(cfg);
if (erros.length) {
  console.error('\nConfiguração insegura ou inválida no .env — o bot não vai subir:\n');
  for (const e of erros) console.error('  • ' + e);
  console.error('\nVeja o README (seção "Configurar o .env").\n');
  process.exit(1);
}

fs.mkdirSync(cfg.pastaDados, { recursive: true, mode: 0o700 });
protegerSessao(cfg.pastaSessao);

const planilha = new Planilha({ url: cfg.urlPlanilha, chave: cfg.chaveBot, log });
const estado = new Estado({ pasta: cfg.pastaDados, log });
const conversa = new Conversa({ planilha, estado, log });

const whatsapp = new WhatsApp({
  pastaSessao: cfg.pastaSessao,
  numero: cfg.botNumero,
  pausaMinutos: cfg.pausaHumanaMinutos,
  log,
  aoPausar: (telefone, minutos) => estado.pausar(telefone, minutos),
  aoReceber: async (texto, telefone, opcoes = {}) => {
    // O dono está atendendo. A conversa do bot com ele mesmo (teste do dono) nunca fica pausada.
    if (!opcoes.proprio && estado.pausado(telefone)) return { mensagens: [] };
    return conversa.responder(texto, telefone);
  },
});

const app = criarServidor({
  cfg,
  conversa,
  whatsapp,
  planilha,
  estado,
  log,
  salvarNumero: (numero) => {
    config.salvarEnv('BOT_NUMERO', numero, cfg.arquivoEnv);
    cfg.botNumero = numero;
  },
});

const hostUrl = cfg.painelHost.includes(':') ? '[' + cfg.painelHost + ']' : cfg.painelHost;
const servidor = app.listen(cfg.painelPorta, cfg.painelHost, () => {
  const linha = '─'.repeat(58);
  console.log('\n' + linha);
  console.log('  ' + cfg.nomePainel);
  console.log(linha);
  console.log('  Painel:       http://' + hostUrl + ':' + cfg.painelPorta + (config.ehHostLocal(cfg.painelHost) ? '' : '  ⚠ EXPOSTO NA REDE (token exigido)'));
  console.log('  Planilha:     ' + (planilha.configurada ? 'configurada' : '⚠ URL_PLANILHA vazia no .env'));
  console.log('  Chave do bot: ' + (cfg.chaveBot ? 'ok' : '⚠ vazia (não remarca/cancela)'));
  console.log('  Número:       ' + (cfg.botNumero ? 'configurado' : 'vazio → conecta por QR Code'));
  console.log(linha + '\n');
  planilha.testar().catch(() => {});
});

servidor.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error('\nA porta ' + cfg.painelPorta + ' já está em uso. O bot já está aberto em outra janela?');
    console.error('Feche a outra janela, ou mude PAINEL_PORTA no .env.\n');
  } else {
    console.error('\nNão consegui abrir o painel:', e.code || e.message, '\n');
  }
  process.exit(1);
});

if (process.env.SEM_WHATSAPP === '1') {
  log('SEM_WHATSAPP=1 — só o painel. O WhatsApp não será conectado.');
} else {
  whatsapp.iniciar().catch((e) => log('[whatsapp] não consegui iniciar:', e.message));
}

function encerrar() {
  log('fechando...');
  estado.salvar();
  servidor.close();
  setTimeout(() => process.exit(0), 300).unref();
}
process.on('SIGINT', encerrar);
process.on('SIGTERM', encerrar);
process.on('unhandledRejection', (e) => log('[erro não tratado]', e && e.message ? e.message : 'desconhecido'));

module.exports = { app, servidor, cfg };
