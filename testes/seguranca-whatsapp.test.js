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
const { Estado } = require('../src/estado');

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
    log: opcoes.log,
    agora: opcoes.agora,
    aoReceber: async (t, tel, extra) => {
      recebidas.push(extra && extra.proprio ? [t, tel, extra] : [t, tel]);
      return { mensagens: ['resposta 1', 'resposta 2'] };
    },
    aoPausar: opcoes.aoPausar || ((tel, min) => pausas.push([tel, min])),
  });
  wa.sock = {
    sendMessage: async (jid, conteudo) => {
      enviadas.push([jid, conteudo.text]);
      return { key: { id: 'B' + ++seq } };
    },
    sendPresenceUpdate: async () => {},
    signalRepository: { lidMapping: { getPNForLID: async (lid) => (opcoes.mapa || {})[lid] || null } },
    user: opcoes.user,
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

describe('conversa do bot com ele mesmo (self-chat)', () => {
  // Número do bot: 55 21 98301-9675 (o mesmo formato do log real; não é número de cliente).
  const EU = { id: '5521983019675:7@s.whatsapp.net', lid: '123456789012345:7@lid' };
  const MEU_PN = '5521983019675@s.whatsapp.net';
  const MEU_LID = '123456789012345@lid';

  test('mensagem do dono no próprio número é atendida e não pausa', async () => {
    const { wa, recebidas, enviadas, pausas } = montar({ user: EU });
    assert.equal(await wa.tratar(texto(MEU_PN, 'oi', { fromMe: true })), 'respondida');
    assert.deepEqual(recebidas, [['oi', '21983019675', { proprio: true }]]);
    assert.deepEqual(enviadas, [[MEU_PN, 'resposta 1'], [MEU_PN, 'resposta 2']]);
    assert.equal(pausas.length, 0);
  });

  test('self-chat por LID (com ou sem dispositivo) também é atendido com o número do bot', async () => {
    const { wa, recebidas, pausas } = montar({ user: EU });
    assert.equal(await wa.tratar(texto(MEU_LID, 'oi', { fromMe: true })), 'respondida');
    assert.equal(await wa.tratar(texto('123456789012345:7@lid', '1', { fromMe: true })), 'respondida');
    assert.deepEqual(recebidas.map((r) => r[1]), ['21983019675', '21983019675']);
    assert.equal(pausas.length, 0);
  });

  test('várias mensagens seguidas no self-chat nunca pausam (log real: 7 pausas em 15 s)', async () => {
    const logs = [];
    const { wa, pausas } = montar({ user: EU, limitador: new Limitador({ max: 50 }), log: (...a) => logs.push(a.join(' ')) });
    for (let i = 0; i < 7; i++) await wa.tratar(texto(MEU_PN, 'teste ' + i, { fromMe: true }));
    assert.equal(pausas.length, 0);
    assert.ok(!logs.some((l) => /pausado/.test(l)));
  });

  test('o eco das respostas do bot no self-chat não é respondido (sem laço)', async () => {
    const { wa, recebidas } = montar({ user: EU });
    await wa.tratar(texto(MEU_PN, 'oi', { fromMe: true }));
    const ids = Array.from(wa.enviadas);
    // eco com o mesmo id
    assert.equal(await wa.tratar(texto(MEU_PN, 'resposta 1', { fromMe: true, id: ids[0] })), 'ignorada');
    // eco com id diferente (outro aparelho), mesmo texto, dentro da janela
    assert.equal(await wa.tratar(texto(MEU_PN, 'resposta 2', { fromMe: true, id: 'OUTRO1' })), 'ignorada');
    assert.equal(recebidas.length, 1);
  });

  test('conversa de outro número continua pausando quando o dono responde', async () => {
    const { wa, pausas, recebidas } = montar({ user: EU });
    assert.equal(await wa.tratar(texto(PN, 'deixa comigo', { fromMe: true })), 'pausa');
    assert.deepEqual(pausas, [['11988887777', 30]]);
    assert.equal(recebidas.length, 0);
  });

  test('sem sessão (sock.user) nada é tratado como self-chat', async () => {
    const { wa, pausas } = montar();
    assert.equal(await wa.tratar(texto(MEU_PN, 'oi', { fromMe: true })), 'pausa');
    assert.equal(pausas.length, 1);
  });
});

describe('eco do bot e registro da pausa', () => {
  test('eco sem o mesmo id (mesmo chat + mesmo texto em até 10 s) não pausa', async () => {
    let t = 1000000;
    const { wa, pausas } = montar({ agora: () => t });
    await wa.tratar(texto(PN, 'oi'));
    t += 9000;
    assert.equal(await wa.tratar(texto(PN, 'resposta 2', { fromMe: true, id: 'ECO-OUTRO-ID' })), 'ignorada');
    assert.equal(pausas.length, 0);
  });

  test('mesmo texto depois da janela, ou em outro chat, é do dono e pausa', async () => {
    let t = 1000000;
    const { wa, pausas } = montar({ agora: () => t, limitador: new Limitador({ max: 50 }) });
    await wa.tratar(texto(PN, 'oi'));
    assert.equal(await wa.tratar(texto('5511977776666@s.whatsapp.net', 'resposta 1', { fromMe: true })), 'pausa');
    t += 11000;
    assert.equal(await wa.tratar(texto(PN, 'resposta 1', { fromMe: true })), 'pausa');
    assert.deepEqual(pausas.map((p) => p[0]), ['11977776666', '11988887777']);
  });

  test('o texto é lembrado antes do envio (eco que chega antes de sendMessage devolver)', async () => {
    const { wa, pausas } = montar();
    const enviar = wa.sock.sendMessage;
    let resultado;
    wa.sock.sendMessage = async (jid, c) => {
      resultado = await wa.tratar(texto(PN, c.text, { fromMe: true, id: 'AINDA-SEM-ID' }));
      return enviar(jid, c);
    };
    await wa.enviar(PN, 'Olá! Escolha uma opção');
    assert.equal(resultado, 'ignorada');
    assert.equal(pausas.length, 0);
  });

  test('pausa registrada no log uma vez por transição, não a cada mensagem', async () => {
    const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'marcaai-pausa-'));
    const estado = new Estado({ pasta });
    const logs = [];
    const { wa } = montar({
      limitador: new Limitador({ max: 50 }),
      log: (...a) => logs.push(a.join(' ')),
      aoPausar: (tel, min) => estado.pausar(tel, min),
    });
    for (let i = 0; i < 5; i++) assert.equal(await wa.tratar(texto(PN, 'msg do dono ' + i, { fromMe: true })), 'pausa');
    let linhas = logs.filter((l) => /dono respondeu/.test(l));
    assert.equal(linhas.length, 1);
    assert.ok(!linhas[0].includes('11988887777'), 'telefone mascarado');
    assert.match(linhas[0], /\*\*\*7777/);
    // retomou → nova transição → nova linha
    estado.retomar('11988887777');
    await wa.tratar(texto(PN, 'de novo', { fromMe: true }));
    linhas = logs.filter((l) => /dono respondeu/.test(l));
    assert.equal(linhas.length, 2);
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
