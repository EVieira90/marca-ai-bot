/*
 * mensagem.js — decide o que fazer com cada mensagem que chega do WhatsApp.
 * Funções puras (sem Baileys), para poder testar sem conectar nada.
 *
 *  - Só conversa individual: grupos, status, broadcast, newsletter, canais,
 *    bots e chamadas são ignorados.
 *  - Só texto: mídia (foto, áudio, vídeo, documento, figurinha, localização,
 *    contato...) nunca é baixada nem lida, nem a legenda. O cliente recebe um aviso.
 *  - Eventos que não são mensagem (reação, edição, apagar, enquete, recibo) são ignorados.
 *  - Texto maior que MAX_TEXTO não é processado.
 */
'use strict';

const MAX_TEXTO = 500;

const MIDIA = [
  'imageMessage',
  'videoMessage',
  'ptvMessage',
  'audioMessage',
  'documentMessage',
  'documentWithCaptionMessage',
  'stickerMessage',
  'locationMessage',
  'liveLocationMessage',
  'contactMessage',
  'contactsArrayMessage',
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
  'lottieStickerMessage',
  'albumMessage',
];

/** Tipo do JID remoto: 'pn' (número), 'lid' (identificador oculto) ou null (ignorar). */
function tipoDoChat(jid) {
  const j = String(jid || '');
  if (!j || j === 'status@broadcast') return null;
  if (/^\d{6,20}(:\d+)?@s\.whatsapp\.net$/.test(j)) return 'pn';
  if (/^\d{6,30}(:\d+)?@lid$/.test(j)) return 'lid';
  return null; // @g.us, @broadcast, @newsletter, @bot, @call, @c.us, hosted...
}

/** Dígitos de um JID de número ("5511...@s.whatsapp.net" ou "5511...:3@s.whatsapp.net"). */
function digitosDoJid(jid) {
  const m = String(jid || '').match(/^(\d{6,20})(?::\d+)?@s\.whatsapp\.net$/);
  return m ? m[1] : '';
}

/** Tira o envelope de mensagem temporária (modo "mensagens temporárias"). */
function conteudo(message) {
  let m = message || {};
  for (let i = 0; i < 3 && m && m.ephemeralMessage && m.ephemeralMessage.message; i++) m = m.ephemeralMessage.message;
  return m || {};
}

/** Remove caracteres de controle e invisíveis; mantém quebras de linha simples. */
function limparTexto(texto) {
  return String(texto)
    .normalize('NFC')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '')
    .trim();
}

/** Texto da mensagem como veio (sem limpar nem cortar). null se não for texto. */
function textoCru(m) {
  const c = conteudo(m && m.message);
  if (typeof c.conversation === 'string') return c.conversation;
  if (c.extendedTextMessage && typeof c.extendedTextMessage.text === 'string') return c.extendedTextMessage.text;
  return null;
}

/** "5511...:3@s.whatsapp.net" → "5511...@s.whatsapp.net" (o mesmo para @lid). '' se não for chat individual. */
function semDispositivo(jid) {
  const m = String(jid || '').match(/^(\d{6,30})(?::\d+)?@(s\.whatsapp\.net|lid)$/);
  return m ? m[1] + '@' + m[2] : '';
}

/**
 * classificar(m) → { tipo, texto? }
 *   tipo: 'ignorar' | 'midia' | 'longo' | 'vazio' | 'texto'
 * `m` é o objeto de mensagem do Baileys (só message e key são lidos).
 */
function classificar(m) {
  if (!m || !m.message || !m.key) return { tipo: 'ignorar' };
  const c = conteudo(m.message);
  if (MIDIA.some((k) => c[k])) return { tipo: 'midia' };

  let bruto = null;
  if (typeof c.conversation === 'string') bruto = c.conversation;
  else if (c.extendedTextMessage && typeof c.extendedTextMessage.text === 'string') bruto = c.extendedTextMessage.text;
  if (bruto === null) return { tipo: 'ignorar' }; // reação, edição, protocolo, enquete, botões...

  if (bruto.length > MAX_TEXTO * 4) return { tipo: 'longo' }; // nem normaliza textos absurdos
  const texto = limparTexto(bruto);
  if (Array.from(texto).length > MAX_TEXTO) return { tipo: 'longo' };
  if (!texto) return { tipo: 'vazio' };
  return { tipo: 'texto', texto };
}

module.exports = { MAX_TEXTO, tipoDoChat, digitosDoJid, classificar, limparTexto, textoCru, semDispositivo };
