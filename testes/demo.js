/*
 * demo.js — sobe o painel com uma PLANILHA FALSA em memória e SEM WhatsApp.
 * Para ver o bot funcionando (agendar, remarcar, cancelar) antes de mexer no
 * Apps Script. Nada é gravado no Google, nenhum número é conectado.
 *   npm run demo
 */
'use strict';

const path = require('path');
const os = require('os');
const fs = require('fs');
const { criarPlanilhaFalsa } = require('./planilha-falsa');

(async () => {
  const chave = 'demo-' + require('crypto').randomBytes(12).toString('hex');
  const falsa = criarPlanilhaFalsa({
    chave,
    barbearia: { nome: 'Barbearia Demo', mensagem: 'Corte e barba', endereco: 'Rua das Tesouras, 42' },
  });
  const url = await falsa.ouvir();

  // Demonstração isolada: não lê o .env real nem usa dados/ do bot.
  process.env.URL_PLANILHA = url;
  process.env.CHAVE_BOT = chave;
  process.env.BOT_NUMERO = '';
  process.env.SEM_WHATSAPP = '1';
  process.env.PAINEL_HOST = process.env.PAINEL_HOST || '127.0.0.1';
  process.env.PAINEL_PORTA = process.env.PAINEL_PORTA || '3000';

  const config = require('../src/config');
  const lerOriginal = config.ler;
  const pastaDados = fs.mkdtempSync(path.join(os.tmpdir(), 'marcaai-demo-'));
  config.ler = (o = {}) => lerOriginal(Object.assign({ arquivo: path.join(pastaDados, '.env'), pastaDados }, o));

  console.log('Planilha FALSA em memória (nada vai para o Google).');
  require('../src/index');
})();
