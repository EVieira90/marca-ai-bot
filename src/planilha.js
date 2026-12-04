/*
 * planilha.js — o único ponto do bot que fala com o Google Sheets (Apps Script /exec).
 *
 * Decisões de segurança:
 *  - Toda chamada é POST com corpo JSON. A chave do bot vai no corpo, nunca na URL
 *    (URL acaba em log de proxy, histórico e cabeçalho Referer).
 *  - Timeout por tentativa e número máximo de tentativas. Sem retry infinito.
 *  - Só LEITURAS são repetidas. Escritas (reservar, remarcar, cancelar) têm uma
 *    tentativa só: repetir depois de um timeout poderia gravar duas vezes ou
 *    responder "horário ocupado" para quem acabou de conseguir o horário.
 *  - Resposta com tamanho máximo e formato validado antes de chegar ao bot.js.
 *  - A mensagem de erro que chega ao cliente do WhatsApp vem de uma lista fechada;
 *    detalhe interno da planilha nunca é repassado.
 */
'use strict';

const LIMITE_RESPOSTA = 1024 * 1024; // 1 MB

/** Erros de negócio que podem ser mostrados ao cliente como estão. */
const ERROS_PUBLICOS = new Set([
  'Esse horário não está mais disponível.',
  'Não encontrei esse agendamento.',
  'Não foi possível agendar. Fale com a barbearia.',
  'Informe seu apelido.',
  'Telefone inválido. Use DDD + número.',
]);
const ERRO_GENERICO = 'Não consegui concluir agora. Tente de novo em instantes.';

const LEITURAS = new Set(['barbearia', 'minhasReservas']);
const ESCRITAS = {
  reservar: ['barbeiro', 'data', 'hora', 'apelido', 'telefone', 'origem'],
  remarcar: ['id', 'barbeiro', 'data', 'hora', 'apelido', 'telefone', 'origem'],
  cancelarCliente: ['id', 'telefone'],
};
const PRECISA_CHAVE = new Set(['minhasReservas', 'remarcar', 'cancelarCliente']);

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

function dormir(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Lê o corpo com limite de tamanho (evita resposta gigante estourar a memória). */
async function lerComLimite(resp, limite) {
  if (!resp.body) return '';
  const leitor = resp.body.getReader();
  const pedacos = [];
  let total = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    total += value.byteLength;
    if (total > limite) {
      try {
        await leitor.cancel();
      } catch (e) {
        /* ignora */
      }
      throw new Error('resposta grande demais');
    }
    pedacos.push(value);
  }
  return Buffer.concat(pedacos.map((p) => Buffer.from(p))).toString('utf8');
}

/** Garante que os dados da loja têm o formato que agenda.js/bot.js esperam. */
function validarLoja(res) {
  const barbeiros = (Array.isArray(res.barbeiros) ? res.barbeiros : [])
    .filter((b) => b && typeof b.id === 'string' && b.config && typeof b.config === 'object')
    .map((b) => {
      const c = b.config;
      const dias = (Array.isArray(c.diasSemana) ? c.diasSemana : []).map(Number).filter((n) => n >= 0 && n <= 6);
      const duracao = Number(c.duracao);
      const intervalo = Number(c.intervalo || 0);
      if (!HHMM.test(String(c.inicio)) || !HHMM.test(String(c.fim)) || !(duracao > 0) || !(intervalo >= 0)) return null;
      return {
        id: b.id.slice(0, 40),
        nome: String(b.nome || 'Barbeiro').slice(0, 40),
        config: { diasSemana: dias, inicio: String(c.inicio), fim: String(c.fim), duracao, intervalo },
      };
    })
    .filter(Boolean);
  const ocupados = (Array.isArray(res.ocupados) ? res.ocupados : [])
    .filter((o) => o && ISO.test(String(o.data)) && HHMM.test(String(o.hora)))
    .map((o) => ({ barbeiroId: String(o.barbeiroId), data: String(o.data), hora: String(o.hora) }));
  const b = res.barbearia && typeof res.barbearia === 'object' ? res.barbearia : {};
  return {
    ok: true,
    barbearia: {
      nome: String(b.nome || 'Barbearia').slice(0, 80),
      mensagem: String(b.mensagem || '').slice(0, 200),
      endereco: String(b.endereco || '').slice(0, 200),
    },
    barbeiros,
    ocupados,
  };
}

function validarReservas(lista) {
  return (Array.isArray(lista) ? lista : [])
    .filter((r) => r && typeof r.id === 'string' && ISO.test(String(r.data)) && HHMM.test(String(r.hora)))
    .slice(0, 20)
    .map((r) => ({
      id: r.id.slice(0, 40),
      data: r.data,
      hora: r.hora,
      barbeiroId: String(r.barbeiroId || ''),
      barbeiro: String(r.barbeiro || '').slice(0, 40),
      apelido: String(r.apelido || '').slice(0, 30),
    }));
}

class Planilha {
  /**
   * opcoes: { url, chave, timeoutMs=10000, tentativasLeitura=2, esperaMs=500,
   *           cacheMs=15000, log, fetch }
   */
  constructor(opcoes = {}) {
    this.url = opcoes.url || '';
    this.chave = opcoes.chave || '';
    this.timeoutMs = opcoes.timeoutMs || 10000;
    this.tentativasLeitura = Math.min(Math.max(opcoes.tentativasLeitura || 2, 1), 3);
    this.esperaMs = opcoes.esperaMs === undefined ? 500 : opcoes.esperaMs;
    this.cacheMs = opcoes.cacheMs === undefined ? 15000 : opcoes.cacheMs;
    this.log = opcoes.log || (() => {});
    this._fetch = opcoes.fetch || globalThis.fetch;
    this._cache = null; // { em, dados }
    this._diagnostico = null; // { em, dados }
  }

  get configurada() {
    return typeof this.url === 'string' && this.url.trim() !== '';
  }

  /** Uma chamada: POST JSON. Devolve sempre um objeto { ok, ... }, nunca lança. */
  async chamar(acao, params = {}, opcoes = {}) {
    if (!this.configurada) return { ok: false, conexao: true, erro: 'URL_PLANILHA não configurada.' };
    const corpo = Object.assign({}, params, { acao });
    if (PRECISA_CHAVE.has(acao)) corpo.chave = this.chave;

    const tentativas = opcoes.tentativas || (LEITURAS.has(acao) ? this.tentativasLeitura : 1);
    for (let i = 0; i < tentativas; i++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
      try {
        const resp = await this._fetch(this.url, {
          method: 'POST',
          signal: ctrl.signal,
          redirect: 'follow',
          headers: { 'Content-Type': 'application/json', 'User-Agent': 'marca-ai-bot/1.0' },
          body: JSON.stringify(corpo),
        });
        const texto = await lerComLimite(resp, LIMITE_RESPOSTA);
        let dados;
        try {
          dados = JSON.parse(texto);
        } catch (e) {
          // Página HTML do Google (login, implantação errada). Não adianta repetir.
          this.log('[planilha]', acao, 'resposta não é JSON (HTTP ' + resp.status + ')');
          return { ok: false, conexao: true, erro: 'A planilha respondeu algo inesperado.' };
        }
        if (!dados || typeof dados !== 'object') return { ok: false, conexao: true, erro: 'Resposta vazia.' };
        return dados;
      } catch (e) {
        const abortou = e && (e.name === 'AbortError' || e.name === 'TimeoutError');
        this.log('[planilha]', acao, 'tentativa', i + 1 + '/' + tentativas, abortou ? 'timeout' : 'falha de rede');
        if (i < tentativas - 1) await dormir(this.esperaMs * (i + 1));
      } finally {
        clearTimeout(timer);
      }
    }
    return { ok: false, conexao: true, erro: 'A agenda não respondeu.' };
  }

  /** Barbearia + equipe + horários ocupados (o que o bot.js precisa). Cache curto. */
  async loja(opcoes = {}) {
    const agoraMs = Date.now();
    if (!opcoes.forcar && this._cache && agoraMs - this._cache.em < this.cacheMs) return this._cache.dados;
    const res = await this.chamar('barbearia');
    if (res.ok) {
      const dados = validarLoja(res);
      if (!dados.barbeiros.length) return { ok: false, erro: 'Nenhum barbeiro ativo na planilha.' };
      this._cache = { em: agoraMs, dados };
      return dados;
    }
    // Falhou: cache de até 1 minuto ainda serve (a planilha revalida na hora de gravar).
    if (this._cache && agoraMs - this._cache.em < 60000) return Object.assign({}, this._cache.dados, { velho: true });
    this.log('[planilha] barbearia indisponível:', res.conexao ? 'conexão' : 'erro da planilha');
    return { ok: false, conexao: !!res.conexao, erro: 'agenda indisponível' };
  }

  limparCache() {
    this._cache = null;
  }

  /** Reservas futuras do cliente. Sem chave, lista vazia (agenda funciona, remarcar não). */
  async minhasReservas(telefone) {
    if (!this.chave) return { ok: true, reservas: [], semChave: true };
    const res = await this.chamar('minhasReservas', { telefone });
    if (!res.ok) return { ok: false, conexao: !!res.conexao };
    return { ok: true, reservas: validarReservas(res.reservas) };
  }

  /** Executa a ação pedida pelo bot.js. Só campos conhecidos seguem para a planilha. */
  async executar(acao) {
    const campos = acao && ESCRITAS[acao.tipo];
    if (!campos) return { ok: false, erro: ERRO_GENERICO };
    const params = {};
    for (const c of campos) if (acao[c] !== undefined && acao[c] !== null) params[c] = String(acao[c]).slice(0, 60);
    const res = await this.chamar(acao.tipo, params);
    if (res.ok) {
      this.limparCache();
      if (res.reserva && typeof res.reserva === 'object') {
        const r = res.reserva;
        return {
          ok: true,
          reserva: {
            id: String(r.id || ''),
            data: String(r.data || ''),
            hora: String(r.hora || ''),
            apelido: String(r.apelido || '').slice(0, 30),
            barbeiroId: String(r.barbeiroId || ''),
            barbeiro: String(r.barbeiro || '').slice(0, 40),
          },
        };
      }
      return { ok: true };
    }
    if (res.conexao) return { ok: false, conexao: true, erro: ERRO_GENERICO };
    const publico = ERROS_PUBLICOS.has(res.erro);
    if (!publico) this.log('[planilha]', acao.tipo, 'recusado pela planilha (detalhe interno omitido)');
    return { ok: false, erro: publico ? res.erro : ERRO_GENERICO };
  }

  /** Diagnóstico para o painel. Guardado por 60 s: o painel não martela a planilha. */
  async testar(opcoes = {}) {
    const agoraMs = Date.now();
    if (!opcoes.forcar && this._diagnostico && agoraMs - this._diagnostico.em < 60000) return this._diagnostico.dados;
    const inicio = Date.now();
    const res = await this.chamar('barbearia', {}, { tentativas: 1 });
    const dados = {
      ok: !!res.ok,
      erro: res.ok ? '' : res.conexao ? 'sem resposta da planilha' : 'a planilha recusou o pedido',
      ms: Date.now() - inicio,
      nome: res.ok && res.barbearia ? String(res.barbearia.nome || '').slice(0, 80) : '',
      barbeiros: res.ok && Array.isArray(res.barbeiros) ? res.barbeiros.length : 0,
      em: agoraMs,
    };
    this._diagnostico = { em: agoraMs, dados };
    return dados;
  }

  /** Último diagnóstico sem chamar a planilha (para o status do painel). */
  ultimoDiagnostico() {
    return this._diagnostico ? this._diagnostico.dados : null;
  }
}

module.exports = { Planilha, ERROS_PUBLICOS, ERRO_GENERICO, validarLoja };
