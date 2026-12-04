/*
 * estado.js — onde cada cliente parou na conversa, por telefone.
 * Gravado em dados/conversas.json para sobreviver a reinício.
 *
 * Proteções contra esgotamento de memória/disco:
 *  - no máximo `maxConversas` telefones (o mais antigo sai primeiro);
 *  - cada estado é limitado a `maxBytes` depois de serializado;
 *  - conversas paradas há mais de `dias` são podadas a cada gravação.
 * O arquivo é gravado de forma atômica e com permissão 600 (quando o sistema permite).
 */
'use strict';

const fs = require('fs');
const path = require('path');

const DIA_MS = 24 * 60 * 60 * 1000;

class Estado {
  constructor(opcoes = {}) {
    this.arquivo = opcoes.arquivo || path.join(opcoes.pasta || '.', 'conversas.json');
    this.dias = opcoes.dias || 7;
    this.maxConversas = opcoes.maxConversas || 2000;
    this.maxBytes = opcoes.maxBytes || 8 * 1024;
    this.log = opcoes.log || (() => {});
    this.dados = new Map(); // telefone -> { estado, pausadoAte, atualizadoEm } (ordem = recência)
    this._timer = null;
    this._carregar();
  }

  _carregar() {
    let bruto = {};
    try {
      bruto = JSON.parse(fs.readFileSync(this.arquivo, 'utf8')) || {};
    } catch (e) {
      bruto = {};
    }
    const itens = Object.entries(bruto)
      .filter(([tel, item]) => /^\w{1,40}(:\w{1,20})?$/.test(tel) && item && typeof item === 'object')
      .sort((a, b) => (a[1].atualizadoEm || 0) - (b[1].atualizadoEm || 0));
    for (const [tel, item] of itens) {
      this.dados.set(tel, {
        estado: item.estado && typeof item.estado === 'object' ? item.estado : {},
        pausadoAte: Number(item.pausadoAte) || 0,
        atualizadoEm: Number(item.atualizadoEm) || 0,
      });
    }
    this._podar();
  }

  _podar(agoraMs = Date.now()) {
    const limite = agoraMs - this.dias * DIA_MS;
    for (const [tel, item] of this.dados) {
      if ((item.atualizadoEm || 0) < limite && (item.pausadoAte || 0) < agoraMs) this.dados.delete(tel);
    }
    while (this.dados.size > this.maxConversas) {
      this.dados.delete(this.dados.keys().next().value); // o menos recente
    }
  }

  _tocar(telefone, item) {
    this.dados.delete(telefone);
    this.dados.set(telefone, item);
    this._podar();
    this._agendarGravacao();
  }

  /** Gravação agrupada: várias mensagens seguidas = um único write. */
  _agendarGravacao() {
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      this.salvar();
    }, 800);
    if (this._timer.unref) this._timer.unref();
  }

  salvar() {
    try {
      fs.mkdirSync(path.dirname(this.arquivo), { recursive: true, mode: 0o700 });
      const tmp = this.arquivo + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.dados)), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, this.arquivo);
    } catch (e) {
      this.log('[estado] não consegui salvar:', e.code || 'erro');
    }
  }

  ler(telefone) {
    const item = this.dados.get(telefone);
    return { estado: item && item.estado ? item.estado : {}, pausadoAte: (item && item.pausadoAte) || 0 };
  }

  gravar(telefone, estado) {
    if (!estado || typeof estado !== 'object') return;
    let seguro = estado;
    if (Buffer.byteLength(JSON.stringify(estado)) > this.maxBytes) {
      this.log('[estado] estado grande demais, recomeçando a conversa');
      seguro = {};
    }
    const atual = this.dados.get(telefone) || {};
    this._tocar(telefone, { estado: seguro, pausadoAte: atual.pausadoAte || 0, atualizadoEm: Date.now() });
  }

  /**
   * Pausa (ou estende a pausa de) uma conversa.
   * Devolve true só na transição "não pausado → pausado"; false se já estava pausada
   * (assim quem chama registra a pausa uma vez, não a cada mensagem do dono).
   */
  pausar(telefone, minutos) {
    if (!minutos || minutos <= 0) return false;
    const novo = !this.pausado(telefone);
    const atual = this.dados.get(telefone) || { estado: {} };
    this._tocar(telefone, {
      estado: atual.estado || {},
      pausadoAte: Date.now() + minutos * 60000,
      atualizadoEm: Date.now(),
    });
    return novo;
  }

  /** Tira a pausa. Devolve true se a conversa estava pausada. */
  retomar(telefone) {
    const item = this.dados.get(telefone);
    if (!item) return false;
    const estava = this.pausado(telefone);
    if (item.pausadoAte) {
      item.pausadoAte = 0;
      this._agendarGravacao();
    }
    return estava;
  }

  /** Telefone guardado cujo id opaco (ver resumo) é `id`. '' se não houver. */
  telefoneDoId(id, idDe) {
    for (const tel of this.dados.keys()) {
      if (!tel.startsWith('sim:') && idDe(tel) === id) return tel;
    }
    return '';
  }

  pausado(telefone) {
    const item = this.dados.get(telefone);
    return !!(item && item.pausadoAte && item.pausadoAte > Date.now());
  }

  esquecer(telefone) {
    this.dados.delete(telefone);
    this._agendarGravacao();
  }

  get tamanho() {
    return this.dados.size;
  }

  /**
   * Resumo para o painel (mais recentes primeiro). Telefone vai redigido.
   * `idDe(tel)` (opcional) gera um identificador opaco para o painel agir sobre a
   * conversa (ex.: retomar) sem receber o telefone completo.
   */
  resumo(redigir, limite = 30, idDe) {
    this._podar();
    const lista = [];
    for (const [tel, item] of this.dados) {
      if (tel.startsWith('sim:')) continue;
      lista.push({
        telefone: redigir ? redigir(tel) : tel,
        etapa: (item.estado && item.estado.etapa) || '—',
        apelido: String((item.estado && item.estado.apelido) || '').slice(0, 30),
        pausado: this.pausado(tel),
        pausadoAte: this.pausado(tel) ? item.pausadoAte : 0,
        ...(idDe ? { id: idDe(tel) } : {}),
        atualizadoEm: item.atualizadoEm || 0,
      });
    }
    return lista.reverse().slice(0, limite);
  }
}

module.exports = { Estado };
