/*
 * limitador.js — throttle por telefone (janela deslizante).
 *
 * Cada telefone pode mandar até `max` mensagens a cada `janelaMs`. Passou disso,
 * as mensagens são descartadas sem consultar a planilha; o cliente recebe UM aviso
 * por janela. O mapa tem tamanho máximo para não virar vetor de esgotamento de memória.
 */
'use strict';

class Limitador {
  constructor(opcoes = {}) {
    this.max = opcoes.max || 8;
    this.janelaMs = opcoes.janelaMs || 60000;
    this.maxChaves = opcoes.maxChaves || 10000;
    this.mapa = new Map(); // chave -> { marcas: number[], avisado: boolean }
  }

  /**
   * → { ok: true } | { ok: false, avisar: boolean }
   * `avisar` só é true na primeira mensagem bloqueada da janela.
   */
  permitir(chave, agoraMs = Date.now()) {
    let item = this.mapa.get(chave);
    if (item) this.mapa.delete(chave); // reinsere no fim = mais recente
    else item = { marcas: [], avisado: false };

    item.marcas = item.marcas.filter((t) => agoraMs - t < this.janelaMs);
    if (!item.marcas.length) item.avisado = false;

    let resposta;
    if (item.marcas.length < this.max) {
      item.marcas.push(agoraMs);
      resposta = { ok: true };
    } else {
      resposta = { ok: false, avisar: !item.avisado };
      item.avisado = true;
    }
    this.mapa.set(chave, item);
    while (this.mapa.size > this.maxChaves) this.mapa.delete(this.mapa.keys().next().value);
    return resposta;
  }

  get tamanho() {
    return this.mapa.size;
  }
}

module.exports = { Limitador };
