/*
 * seguranca-whatsapp.test.js — o filtro de entrada do WhatsApp, sem conectar nada.
 * Usa um socket de mentira: nenhuma conexão real, nenhum pareamento.
 */
'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { tipoDoChat, classificar, MAX_TEXTO } = require('../src/mensagem');
const { WhatsApp, carregarBaileys, protegerSessao, AVISO_MIDIA, AVISO_LONGO, AVISO_LIMITE } = require('../src/whatsapp');
const { Limitador } = require('../src/limitador');

const PN = '5511988887777@s.whatsapp.net';
let seq = 0;
const msg = (remoteJid, message, extra = {}) => ({ key: Object.assign({ remoteJid, id: 'M' + ++seq, fromMe: false }, extra), message });
const texto = (jid, t, extra) => msg(jid, { conversation: t }, extra);

function montar(opcoes = {}) {
  const enviadas = [];
  const recebidas = [];
  const pausas = [];
  const wa = new WhatsApp({
    pastaSessao: fs.mkdtempSync(path.join(os.tmpdir(), 'marcaai-wa-')),
    pausaMinutos: 30,
    atrasoDigitando: false,
    limitador: opcoes.limitador || new Limitador({ max: 3, janelaMs: 60000 }),
    aoReceber: async (t, tel) => {
      recebidas.push([t, tel]);
      return { mensagens: ['resposta 1', 'resposta 2'] };
    },
    aoPausar: (tel, min) => pausas.push([tel, min]),
  });
  wa.sock = {
    sendMessage: async (jid, conteudo) => {
      enviadas.push([jid, conteudo.text]);
      return { key: { id: 'B' + ++seq } };
    },
    sendPresenceUpdate: async () => {},
    signalRepository: { lidMapping: { getPNForLID: async (lid) => (opcoes.mapa || {})[lid] || null } },
  };
  return { wa, enviadas, recebidas, pausas };
}

describe('quem pode falar com o bot', () => {
  test('grupos, status, broadcast, newsletter e bots são ignorados', () => {
    for (const jid of ['120363000000000000@g.us', 'status@broadcast', '1234567890@broadcast', '120363111111111111@newsletter',
      '13135550002@bot', '5511988887777@c.us', '', undefined, 'abc@s.whatsapp.net']) {
      assert.equal(tipoDoChat(jid), null, String(jid));
    }
    assert.equal(tipoDoChat(PN), 'pn');
    assert.equal(tipoDoChat('5511988887777:12@s.whatsapp.net'), 'pn');
    assert.equal(tipoDoChat('123456789012345@lid'), 'lid');
  });

  test('mensagem de grupo não chega à conversa', async () => {
    const { wa, recebidas, enviadas } = montar();
    assert.equal(await wa.tratar(texto('120363000000000000@g.us', 'oi')), 'ignorada');
    assert.equal(await wa.tratar(texto('status@broadcast', 'oi')), 'ignorada');
    assert.equal(await wa.tratar(texto('120363111111111111@newsletter', 'oi')), 'ignorada');
    assert.equal(recebidas.length, 0);
    assert.equal(enviadas.length, 0);
  });
});

describe('só texto, com tamanho máximo', () => {
  test('mídia nunca é lida (nem a legenda) e recebe aviso', async () => {
    const { wa, recebidas, enviadas } = montar({ limitador: new Limitador({ max: 50 }) });
    const midias = [
      { imageMessage: { caption: 'oi' } },
      { videoMessage: {} },
      { audioMessage: {} },
      { documentMessage: { fileName: 'x.exe' } },
      { documentWithCaptionMessage: { message: { documentMessage: { caption: 'oi' } } } },
      { stickerMessage: {} },
      { locationMessage: {} },
      { contactMessage: {} },
      { viewOnceMessageV2: { message: { imageMessage: { caption: 'oi' } } } },
      { ephemeralMessage: { message: { imageMessage: { caption: 'oi' } } } },
    ];
    for (const m of midias) assert.equal(await wa.tratar(msg(PN, m)), 'midia', JSON.stringify(m));
    assert.equal(recebidas.length, 0);
    assert.ok(enviadas.every(([, t]) => t === AVISO_MIDIA));
  });

  test('eventos que não são mensagem são ignorados em silêncio', async () => {
    const { wa, recebidas, enviadas } = montar();
    for (const m of [
      { reactionMessage: { text: '👍' } },
      { protocolMessage: { type: 0 } },
      { pollUpdateMessage: {} },
      { editedMessage: { message: { conversation: 'oi' } } },
      { buttonsResponseMessage: { selectedButtonId: '1' } },
    ]) {
      assert.equal(await wa.tratar(msg(PN, m)), 'ignorada');
    }
    assert.equal(recebidas.length + enviadas.length, 0);
  });

  test('texto acima do limite não é processado', async () => {
    const { wa, recebidas, enviadas } = montar();
    assert.equal(await wa.tratar(texto(PN, 'a'.repeat(MAX_TEXTO + 1))), 'longa');
    assert.equal(await wa.tratar(texto(PN, 'a'.repeat(100000))), 'longa');
    assert.equal(recebidas.length, 0);
    assert.equal(enviadas[0][1], AVISO_LONGO);
  });

  test('texto normal chega limpo, com telefone nacional', async () => {
    const { wa, recebidas, enviadas } = montar();
    const zw = String.fromCharCode(0x200b);
    assert.equal(await wa.tratar(texto(PN, '  o' + zw + 'i\u0007 ')), 'respondida');
    assert.deepEqual(recebidas[0], ['oi', '11988887777']);
    assert.deepEqual(enviadas.map((e) => e[1]), ['resposta 1', 'resposta 2']);
  });

  test('mensagem temporária (ephemeral) e texto estendido são aceitos', () => {
    assert.deepEqual(classificar(msg(PN, { ephemeralMessage: { message: { conversation: 'sim' } } })), { tipo: 'texto', texto: 'sim' });
    assert.deepEqual(classificar(msg(PN, { extendedTextMessage: { text: '1' } })), { tipo: 'texto', texto: '1' });
  });
});

describe('throttle por telefone', () => {
  test('passou do limite: descarta e avisa UMA vez', async () => {
    const { wa, recebidas, enviadas } = montar(); // max 3 por minuto
    const r = [];
    for (let i = 0; i < 6; i++) r.push(await wa.tratar(texto(PN, 'oi ' + i)));
    assert.deepEqual(r, ['respondida', 'respondida', 'respondida', 'bloqueada', 'bloqueada', 'bloqueada']);
    assert.equal(recebidas.length, 3);
    assert.equal(enviadas.filter(([, t]) => t === AVISO_LIMITE).length, 1);
  });

  test('um telefone não bloqueia outro', async () => {
    const { wa } = montar();
    for (let i = 0; i < 5; i++) await wa.tratar(texto(PN, 'x'));
    assert.equal(await wa.tratar(texto('5511977776666@s.whatsapp.net', 'oi')), 'respondida');
  });

  test('janela deslizante libera depois do tempo e o mapa tem teto', () => {
    const l = new Limitador({ max: 2, janelaMs: 1000, maxChaves: 100 });
    assert.equal(l.permitir('a', 0).ok, true);
    assert.equal(l.permitir('a', 10).ok, true);
    assert.deepEqual(l.permitir('a', 20), { ok: false, avisar: true });
    assert.deepEqual(l.permitir('a', 30), { ok: false, avisar: false });
    assert.equal(l.permitir('a', 1500).ok, true);
    for (let i = 0; i < 1000; i++) l.permitir('tel' + i, 0);
    assert.ok(l.tamanho <= 100);
  });
});

describe('número do cliente (LID do Baileys 7)', () => {
  test('LID com remoteJidAlt usa o número real', async () => {
    const { wa, recebidas } = montar();
    await wa.tratar(texto('123456789012345@lid', 'oi', { remoteJidAlt: '5511966665555@s.whatsapp.net' }));
    assert.equal(recebidas[0][1], '11966665555');
  });

  test('LID resolvido pelo mapeamento do Baileys', async () => {
    const { wa, recebidas } = montar({ mapa: { '999999999999@lid': '5521955554444@s.whatsapp.net' } });
    await wa.tratar(texto('999999999999@lid', 'oi'));
    assert.equal(recebidas[0][1], '21955554444');
  });

  test('LID sem número conhecido é ignorado (não grava reserva no número errado)', async () => {
    const { wa, recebidas } = montar();
    assert.equal(await wa.tratar(texto('888888888888@lid', 'oi')), 'sem-numero');
    assert.equal(recebidas.length, 0);
  });
});

describe('pausa quando o dono responde', () => {
  test('mensagem do celular do bot pausa a conversa daquele cliente', async () => {
    const { wa, pausas } = montar();
    assert.equal(await wa.tratar(texto(PN, 'deixa comigo', { fromMe: true })), 'pausa');
    assert.deepEqual(pausas, [['11988887777', 30]]);
  });

  test('mensagem enviada pelo próprio bot não pausa', async () => {
    const { wa, pausas } = montar();
    await wa.tratar(texto(PN, 'oi'));
    const id = Array.from(wa.enviadas)[0];
    assert.equal(await wa.tratar(texto(PN, 'resposta 1', { fromMe: true, id })), 'ignorada');
    assert.equal(pausas.length, 0);
  });
});

describe('sessão e biblioteca', () => {
  test('Baileys 7 carrega (WASM, sem navegador) — o teste para antes de conectar', async () => {
    const B = await carregarBaileys();
    assert.equal(typeof B.makeWASocket, 'function');
    assert.equal(typeof B.useMultiFileAuthState, 'function');
    assert.equal(B.DisconnectReason.loggedOut, 401);
    const versao = require('@whiskeysockets/baileys/package.json').version;
    assert.match(versao, /^7\./);
  });

  test('pasta da sessão é criada com permissão restrita (POSIX)', (t) => {
    const pasta = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'marcaai-sessao-')), 'sessao');
    protegerSessao(pasta);
    fs.writeFileSync(path.join(pasta, 'creds.json'), '{}', { mode: 0o644 });
    protegerSessao(pasta);
    if (process.platform === 'win32') {
      t.diagnostic('Windows: permissões vêm da ACL do perfil do usuário; chmod não se aplica');
      assert.ok(fs.existsSync(pasta));
      return;
    }
    assert.equal(fs.statSync(pasta).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(pasta, 'creds.json')).mode & 0o777, 0o600);
  });

  test('dados/ (sessão e conversas) fica fora do git', () => {
    const gi = fs.readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8');
    assert.match(gi, /^dados\/\*$/m);
    assert.match(gi, /^\.env$/m);
  });
});
