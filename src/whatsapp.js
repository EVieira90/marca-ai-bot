/*
 * whatsapp.js — o "cano" com o WhatsApp (Baileys 7, criptografia em WASM, sem navegador).
 *
 * Responsabilidades:
 *   - conectar (código de pareamento pelo BOT_NUMERO, ou QR Code);
 *   - guardar a sessão em dados/sessao com permissão restrita;
 *   - filtrar o que chega (só conversa individual, só texto, tamanho, throttle);
 *   - entregar texto + telefone para a conversa e enviar as respostas.
 *
 * Nada de regra de negócio aqui. O Baileys é carregado sob demanda (import
 * dinâmico, ele é ESM): os testes exercitam tudo isto sem abrir conexão.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const { tipoDoChat, digitosDoJid, classificar, textoCru, limparTexto, semDispositivo } = require('./mensagem');
const { Limitador } = require('./limitador');
const { redigirTelefone } = require('./log');
const config = require('./config');

const AVISO_MIDIA = 'Por aqui eu só consigo ler *texto*. 🙂\nManda *oi* que eu te mostro os horários.';
const AVISO_LONGO = 'Sua mensagem ficou grande demais para mim. 😅\nResponda só com o *número* da opção, ou mande *oi*.';
const AVISO_LIMITE = 'Recebi muitas mensagens seguidas. ⏳\nEspere um minutinho e mande *oi* de novo.';
const MAX_RESPOSTAS = 5;
const MAX_EM_ANDAMENTO = 50;
const MAX_RECONEXOES = 10;
const MAX_IDS_ENVIADOS = 500;
const JANELA_ECO_MS = 10000; // eco sem o mesmo id: mesmo chat + mesmo texto dentro desta janela
const MAX_ECOS = 200;

/** Restringe a pasta da sessão ao dono do processo (POSIX). No Windows vale a ACL do perfil do usuário. */
function protegerSessao(pasta) {
  fs.mkdirSync(pasta, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') return;
  try {
    fs.chmodSync(pasta, 0o700);
    for (const nome of fs.readdirSync(pasta)) {
      try {
        fs.chmodSync(path.join(pasta, nome), 0o600);
      } catch (e) {
        /* arquivo sumiu no meio do caminho */
      }
    }
  } catch (e) {
    /* sistema de arquivos sem suporte a chmod */
  }
}

async function carregarBaileys() {
  const mod = await import('@whiskeysockets/baileys');
  return Object.assign({}, mod, { makeWASocket: mod.makeWASocket || mod.default });
}

class WhatsApp {
  constructor(opcoes = {}) {
    this.sessao = opcoes.pastaSessao;
    this.numeroDesejado = opcoes.numero || '';
    this.pausaMinutos = opcoes.pausaMinutos || 0;
    this.aoReceber = opcoes.aoReceber; // async (texto, telefoneNacional, { proprio }) => { mensagens: [] }
    // (telefoneNacional, minutos) => true se a conversa acabou de ser pausada, false se já estava.
    this.aoPausar = opcoes.aoPausar || (() => {});
    this.log = opcoes.log || (() => {});
    this.limitador = opcoes.limitador || new Limitador();
    this.carregar = opcoes.carregarBaileys || carregarBaileys;
    this.atrasoDigitando = opcoes.atrasoDigitando === undefined ? true : opcoes.atrasoDigitando;

    this.sock = null;
    this._iniciando = null;
    this.reconexoes = 0;
    this.emAndamento = 0;
    this.enviadas = new Set(); // ids que o BOT enviou (para não confundir com resposta humana)
    this.ecos = []; // { jid, texto, em }: o que o bot enviou nos últimos segundos
    this.agora = opcoes.agora || (() => Date.now());
    this.info = {
      status: 'parado', // parado | conectar | aguardando-qr | pareando | conectado | desconectado | erro
      numero: '',
      qr: '',
      codigo: '',
      desde: 0,
      erro: '',
      recebidas: 0,
      enviadas: 0,
      ignoradas: 0,
      bloqueadas: 0,
    };
  }

  _mudar(patch) {
    Object.assign(this.info, patch);
  }

  resumo() {
    const n = this.info.numero;
    const d = this.numeroDesejado;
    return {
      status: this.info.status,
      numero: n,
      codigo: this.info.codigo,
      qr: this.info.qr,
      desde: this.info.desde,
      erro: this.info.erro,
      recebidas: this.info.recebidas,
      enviadas: this.info.enviadas,
      ignoradas: this.info.ignoradas,
      bloqueadas: this.info.bloqueadas,
      numeroDesejado: d,
      bate: !!d && !!n && n === d,
    };
  }

  /** Abre a conexão. Chamadas simultâneas reaproveitam a mesma tentativa. */
  iniciar() {
    if (this.sock) return Promise.resolve();
    if (!this._iniciando) {
      this._iniciando = this._abrir().finally(() => {
        this._iniciando = null;
      });
    }
    return this._iniciando;
  }

  async _abrir() {
    protegerSessao(this.sessao);
    this._mudar({ status: 'conectar', erro: '' });
    const B = await this.carregar();
    const { state, saveCreds } = await B.useMultiFileAuthState(this.sessao);
    protegerSessao(this.sessao);

    // Nível de log do Baileys: no máximo "warn". debug/trace despejam chaves e mensagens.
    const nivel = ['warn', 'error'].includes(process.env.WA_LOG) ? process.env.WA_LOG : 'silent';
    const logger = require('pino')({ level: nivel });

    const sock = B.makeWASocket({
      logger,
      browser: B.Browsers.ubuntu('Chrome'),
      auth: { creds: state.creds, keys: B.makeCacheableSignalKeyStore(state.keys, logger) },
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      generateHighQualityLinkPreview: false,
      shouldIgnoreJid: (jid) => /@(g\.us|broadcast|newsletter)$/.test(String(jid)),
      getMessage: async () => undefined,
    });
    this.sock = sock;

    sock.ev.on('creds.update', async () => {
      await saveCreds();
      protegerSessao(this.sessao);
    });
    sock.ev.on('connection.update', (u) => this._conexao(u, sock, B).catch((e) => this.log('[whatsapp] erro:', e.message)));
    sock.ev.on('messages.upsert', (u) => this._mensagens(u));
    sock.ev.on('call', (eventos) => {
      for (const c of eventos || []) if (c.status === 'offer') this.log('[whatsapp] chamada recebida (ignorada)');
    });

    if (!state.creds.registered && this.numeroDesejado) {
      setTimeout(() => this._pedirCodigo(sock), 1500);
    }
  }

  async _pedirCodigo(sock) {
    if (sock !== this.sock) return;
    try {
      this._mudar({ status: 'pareando' });
      const codigo = await sock.requestPairingCode(this.numeroDesejado);
      this.log('[whatsapp] código de pareamento gerado (veja no painel)');
      this._mudar({ status: 'pareando', codigo, erro: '' });
    } catch (e) {
      this.log('[whatsapp] falha ao pedir código de pareamento');
      this._mudar({ status: 'aguardando-qr', erro: 'Não consegui gerar o código. Use o QR Code.' });
    }
  }

  async _conexao(u, sock, B) {
    if (sock !== this.sock) return; // evento de um socket antigo
    const { connection, lastDisconnect, qr } = u;

    if (qr) {
      const QRCode = require('qrcode');
      const dataUrl = await QRCode.toDataURL(qr, { margin: 1, width: 320 });
      this._mudar({ qr: dataUrl, status: this.info.codigo ? 'pareando' : 'aguardando-qr' });
    }

    if (connection === 'open') {
      const numero = digitosDoJid(B.jidNormalizedUser(sock.user && sock.user.id));
      this.reconexoes = 0;
      this._mudar({ status: 'conectado', numero, qr: '', codigo: '', desde: Date.now(), erro: '' });
      this.log('[whatsapp] conectado como', redigirTelefone(numero));
      return;
    }

    if (connection === 'close') {
      const codigo = lastDisconnect && lastDisconnect.error && lastDisconnect.error.output
        ? lastDisconnect.error.output.statusCode
        : 0;
      this.sock = null;
      this.log('[whatsapp] conexão fechou, código', codigo || 'desconhecido');

      if (codigo === B.DisconnectReason.loggedOut || codigo === B.DisconnectReason.forbidden) {
        this._mudar({ status: 'desconectado', erro: 'A sessão foi encerrada no celular. Conecte de novo pelo painel.', qr: '' });
        return;
      }
      if (codigo === B.DisconnectReason.connectionReplaced) {
        this._mudar({ status: 'erro', erro: 'Outro processo abriu esta mesma sessão. Feche a outra janela do bot.', qr: '' });
        return;
      }
      if (codigo === B.DisconnectReason.restartRequired) return this.iniciar();

      this.reconexoes += 1;
      if (this.reconexoes > MAX_RECONEXOES) {
        this._mudar({ status: 'erro', erro: 'Não consegui reconectar. Use "Conectar" no painel.' });
        return;
      }
      const espera = Math.min(300000, 2000 * 2 ** (this.reconexoes - 1));
      this._mudar({ status: 'desconectado', erro: 'Conexão caiu. Tentando de novo...' });
      const t = setTimeout(() => this.iniciar().catch((e) => this.log('[whatsapp] reconexão falhou:', e.message)), espera);
      if (t.unref) t.unref();
    }
  }

  _mensagens({ messages, type }) {
    if (type !== 'notify') return;
    for (const m of messages || []) {
      if (this.emAndamento >= MAX_EM_ANDAMENTO) {
        this.info.bloqueadas++;
        continue;
      }
      this.emAndamento++;
      this.tratar(m)
        .catch((e) => this.log('[whatsapp] erro ao tratar mensagem:', e && e.message))
        .finally(() => {
          this.emAndamento--;
        });
    }
  }

  /** Descobre o telefone (só dígitos, com DDI) de um chat individual. '' se não souber. */
  async _telefone(key, tipo) {
    if (tipo === 'pn') return digitosDoJid(key.remoteJid);
    if (key.remoteJidAlt && tipoDoChat(key.remoteJidAlt) === 'pn') return digitosDoJid(key.remoteJidAlt);
    try {
      const repo = this.sock && this.sock.signalRepository && this.sock.signalRepository.lidMapping;
      const pn = repo ? await repo.getPNForLID(key.remoteJid) : null;
      return pn ? digitosDoJid(pn) : '';
    } catch (e) {
      return '';
    }
  }

  /** O chat é a conversa do número do bot com ele mesmo ("Você" / self-chat)? */
  _proprio(key) {
    const u = this.sock && this.sock.user;
    if (!u) return false;
    const meus = [u.id, u.lid].map(semDispositivo).filter(Boolean);
    return [key.remoteJid, key.remoteJidAlt].some((j) => {
      const alvo = semDispositivo(j);
      return !!alvo && meus.includes(alvo);
    });
  }

  /** Telefone (com DDI) do próprio bot, pelo JID da sessão. */
  _meuTelefone() {
    const u = this.sock && this.sock.user;
    return digitosDoJid(semDispositivo(u && u.id)) || this.info.numero || '';
  }

  /** Mensagem fromMe que é só o eco de algo que o próprio bot enviou? */
  _eco(key, m) {
    if (key.id && this.enviadas.has(key.id)) return true;
    const cru = textoCru(m);
    if (cru === null) return false;
    const texto = limparTexto(cru);
    const chats = [key.remoteJid, key.remoteJidAlt].map(semDispositivo).filter(Boolean);
    const limite = this.agora() - JANELA_ECO_MS;
    return this.ecos.some((e) => e.em >= limite && e.texto === texto && chats.includes(e.jid));
  }

  _lembrarEco(jid, texto) {
    const limite = this.agora() - JANELA_ECO_MS;
    this.ecos = this.ecos.filter((e) => e.em >= limite).slice(-(MAX_ECOS - 1));
    this.ecos.push({ jid: semDispositivo(jid), texto: limparTexto(texto), em: this.agora() });
  }

  /**
   * Trata uma mensagem do Baileys. Devolve o que foi feito (útil nos testes):
   * 'ignorada' | 'pausa' | 'bloqueada' | 'midia' | 'longa' | 'respondida' | 'sem-numero'
   */
  async tratar(m) {
    const key = (m && m.key) || {};
    const tipo = tipoDoChat(key.remoteJid);
    if (!tipo) {
      this.info.ignoradas++;
      return 'ignorada';
    }
    const jid = key.remoteJid;
    // Conversa do número do bot com ele mesmo: é como o dono testa sozinho.
    // Vira conversa de cliente comum (o bot responde) e nunca pausa.
    const proprio = this._proprio(key);

    if (key.fromMe) {
      // Eco do que o próprio bot mandou: nem pausa, nem é respondido (evita o bot falar sozinho).
      if (this._eco(key, m)) return 'ignorada';
      if (!proprio) {
        // Enviada pelo celular do bot para um cliente = dono assumiu a conversa.
        const tel = config.limparNumero(await this._telefone(key, tipo));
        if (this.pausaMinutos > 0 && tel) {
          const novo = this.aoPausar(tel, this.pausaMinutos);
          if (novo !== false) {
            this.log('[whatsapp] dono respondeu', redigirTelefone(tel), '- bot pausado por', this.pausaMinutos, 'min');
          }
          return 'pausa';
        }
        return 'ignorada';
      }
    }

    const c = classificar(m);
    if (c.tipo === 'ignorar' || c.tipo === 'vazio') {
      this.info.ignoradas++;
      return 'ignorada';
    }

    const completo = proprio ? this._meuTelefone() || (await this._telefone(key, tipo)) : await this._telefone(key, tipo);
    if (!completo) {
      this.log('[whatsapp] contato sem número visível (LID não resolvido), ignorado');
      this.info.ignoradas++;
      return 'sem-numero';
    }
    const telefone = config.limparNumero(completo);
    this.info.recebidas++;

    const vez = this.limitador.permitir(telefone);
    if (!vez.ok) {
      this.info.bloqueadas++;
      if (vez.avisar) {
        this.log('[whatsapp] limite de mensagens atingido por', redigirTelefone(telefone));
        await this.enviar(jid, AVISO_LIMITE);
      }
      return 'bloqueada';
    }

    if (c.tipo === 'midia') {
      await this.enviar(jid, AVISO_MIDIA);
      return 'midia';
    }
    if (c.tipo === 'longo') {
      await this.enviar(jid, AVISO_LONGO);
      return 'longa';
    }

    const r = await this.aoReceber(c.texto, telefone, { proprio });
    const mensagens = ((r && r.mensagens) || []).slice(0, MAX_RESPOSTAS);
    for (let i = 0; i < mensagens.length; i++) {
      if (i > 0 && this.atrasoDigitando) await new Promise((ok) => setTimeout(ok, 250));
      await this.enviar(jid, mensagens[i]);
    }
    return 'respondida';
  }

  async enviar(jid, texto) {
    if (!this.sock) return null;
    const t = String(texto).slice(0, 4000);
    if (this.atrasoDigitando) {
      try {
        await this.sock.sendPresenceUpdate('composing', jid);
        await new Promise((ok) => setTimeout(ok, Math.min(2000, 400 + t.length * 8)));
        await this.sock.sendPresenceUpdate('paused', jid);
      } catch (e) {
        /* presença é cosmética */
      }
    }
    // Lembra ANTES de enviar: o eco pode chegar antes de sendMessage devolver o id.
    this._lembrarEco(jid, t);
    try {
      const enviada = await this.sock.sendMessage(jid, { text: t });
      if (enviada && enviada.key && enviada.key.id) {
        this.enviadas.add(enviada.key.id);
        if (this.enviadas.size > MAX_IDS_ENVIADOS) this.enviadas.delete(this.enviadas.values().next().value);
      }
      this.info.enviadas++;
      return enviada;
    } catch (e) {
      this.log('[whatsapp] falha ao enviar mensagem');
      return null;
    }
  }

  /**
   * Aviso do dono ao cliente (painel: reagendado/cancelado). Uma tentativa só, sem fila:
   * desconectado ou falhou = { enviado: false, motivo } e quem chama informa o dono.
   * telefone: número nacional ou com 55. Nunca entra completo no log.
   */
  async enviarAviso(telefone, texto) {
    if (this.info.status !== 'conectado' || !this.sock) return { enviado: false, motivo: 'O WhatsApp do bot está desconectado.' };
    let d = String(telefone || '').replace(/\D/g, '');
    if (d.length === 10 || d.length === 11) d = '55' + d;
    if (!/^55\d{10,11}$/.test(d)) return { enviado: false, motivo: 'Telefone do cliente inválido.' };
    let jid = d + '@s.whatsapp.net';
    // Celular brasileiro com/sem o 9: o WhatsApp diz qual JID existe de verdade.
    if (typeof this.sock.onWhatsApp === 'function') {
      try {
        const [r] = (await this.sock.onWhatsApp(jid)) || [];
        if (r && r.exists === false) return { enviado: false, motivo: 'Esse número não tem WhatsApp.' };
        if (r && r.exists && typeof r.jid === 'string' && /@s\.whatsapp\.net$/.test(r.jid)) jid = r.jid;
      } catch (e) {
        /* consulta opcional: segue com o número como está */
      }
    }
    const enviada = await this.enviar(jid, texto);
    if (!enviada) return { enviado: false, motivo: 'O WhatsApp não aceitou a mensagem agora.' };
    this.log('[whatsapp] aviso do dono enviado para', redigirTelefone(d));
    return { enviado: true, motivo: '' };
  }

  async desconectar() {
    try {
      if (this.sock) await this.sock.logout();
    } catch (e) {
      /* já estava fechado */
    }
    this.sock = null;
    this._mudar({ status: 'desconectado', numero: '', qr: '', codigo: '', erro: '' });
  }

  /** Esquece a sessão (troca de número / reparear). */
  async limparSessao() {
    try {
      if (this.sock) this.sock.end(undefined);
    } catch (e) {
      /* ignora */
    }
    this.sock = null;
    fs.rmSync(this.sessao, { recursive: true, force: true });
    protegerSessao(this.sessao);
    this._mudar({ status: 'parado', numero: '', qr: '', codigo: '', erro: '' });
  }

  /** Troca o número do bot: quem chama já gravou no .env; aqui limpa a sessão e reconecta. */
  async trocarNumero(novoNumero) {
    this.numeroDesejado = novoNumero;
    await this.limparSessao();
    await this.iniciar();
  }
}

module.exports = { WhatsApp, carregarBaileys, protegerSessao, AVISO_MIDIA, AVISO_LONGO, AVISO_LIMITE };
