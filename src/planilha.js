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
 *
 * Latência: cada ida ao Apps Script custa 2–3 s. Por isso a conversa pede tudo de
 * uma vez com a ação "contexto" (loja + reservas do cliente). Planilha antiga, sem
 * "contexto", cai para barbearia + minhasReservas EM PARALELO, com aviso no log.
 * Caches curtos (loja 15 s, reservas do cliente 12 s) não arriscam horário
 * duplicado: a planilha revalida a disponibilidade dentro do LockService ao gravar.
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
  'Você já tem um horário marcado. Para trocar, é só remarcar.', // trava de um agendamento por cliente
]);
const ERRO_GENERICO = 'Não consegui concluir agora. Tente de novo em instantes.';

const LEITURAS = new Set(['barbearia', 'minhasReservas', 'contexto', 'agendamentos', 'livres']);
const ESCRITAS = {
  reservar: ['barbeiro', 'data', 'hora', 'apelido', 'telefone', 'origem'],
  remarcar: ['id', 'barbeiro', 'data', 'hora', 'apelido', 'telefone', 'origem'],
  cancelarCliente: ['id', 'telefone'],
};
const PRECISA_CHAVE = new Set(['contexto', 'minhasReservas', 'agendamentos', 'remarcar', 'cancelarCliente', 'cancelarDono', 'reagendarDono',
  'salvarConfigBarbeiro']);

/** Recusas do Codigo.gs às ações do dono que podem aparecer no painel como estão. */
const ERROS_DONO = new Set([
  'Agendamento não encontrado.',
  'Esse agendamento já foi cancelado.',
  'Esse horário não está livre para o barbeiro.',
  'Esse já é o horário do agendamento.',
  'Escolha uma data de hoje em diante.',
  'O barbeiro deste agendamento não está ativo.',
  'A agenda está ocupada. Tente de novo.',
  'Agendamento inválido.',
  'Data inválida.',
  'Horário inválido.',
]);
const ID_RESERVA = /^[A-Za-z0-9_-]{1,40}$/;

/**
 * Horários de um barbeiro editados pelo painel do dono. Mesmos limites e mesmas mensagens
 * do Codigo.gs (validarConfigBarbeiro). Cada recusa diz o campo, para o painel marcar.
 */
const LIMITES_CONFIG = Object.freeze({ duracaoMin: 5, duracaoMax: 240, intervaloMin: 0, intervaloMax: 60 });
const ERROS_CONFIG = Object.freeze({
  'Barbeiro não encontrado.': 'barbeiroId',
  'Barbeiro inválido.': 'barbeiroId',
  'Marque ao menos um dia.': 'diasSemana',
  'Dias da semana inválidos.': 'diasSemana',
  'Início inválido. Use HH:MM.': 'inicio',
  'Fim inválido. Use HH:MM.': 'fim',
  'O fim precisa ser depois do início.': 'fim',
  'Duração deve ser de 5 a 240 minutos.': 'duracao',
  'Intervalo deve ser de 0 a 60 minutos.': 'intervalo',
});

/** { ok:true, config } ou { ok:false, campo, erro }. Tipos estritos: números são number, horas são "HH:MM". */
function validarConfigBarbeiro(c) {
  const falha = (erro) => ({ ok: false, campo: ERROS_CONFIG[erro], erro });
  if (!c || typeof c !== 'object') return falha('Barbeiro inválido.');
  if (typeof c.barbeiroId !== 'string' || !ID_RESERVA.test(c.barbeiroId)) return falha('Barbeiro inválido.');
  const dias = c.diasSemana;
  if (!Array.isArray(dias) || dias.length === 0) return falha(Array.isArray(dias) ? 'Marque ao menos um dia.' : 'Dias da semana inválidos.');
  if (dias.length > 7 || !dias.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) || new Set(dias).size !== dias.length) {
    return falha('Dias da semana inválidos.');
  }
  if (typeof c.inicio !== 'string' || !HHMM.test(c.inicio)) return falha('Início inválido. Use HH:MM.');
  if (typeof c.fim !== 'string' || !HHMM.test(c.fim)) return falha('Fim inválido. Use HH:MM.');
  if (c.inicio >= c.fim) return falha('O fim precisa ser depois do início.');
  const L = LIMITES_CONFIG;
  if (!Number.isInteger(c.duracao) || c.duracao < L.duracaoMin || c.duracao > L.duracaoMax) return falha('Duração deve ser de 5 a 240 minutos.');
  if (!Number.isInteger(c.intervalo) || c.intervalo < L.intervaloMin || c.intervalo > L.intervaloMax) return falha('Intervalo deve ser de 0 a 60 minutos.');
  return {
    ok: true,
    barbeiroId: c.barbeiroId,
    config: { diasSemana: dias.slice().sort((a, b) => a - b), inicio: c.inicio, fim: c.fim, duracao: c.duracao, intervalo: c.intervalo },
  };
}
const STATUS_AGENDA = new Set(['confirmado', 'cancelado', 'todos']);
const CACHE_AGENDA_MS = 60000;
const MAX_AGENDAMENTOS = 500;

/** Resposta do Codigo.gs para ação que ele não conhece (planilha ainda não republicada). */
const ACAO_DESCONHECIDA = 'Ação desconhecida.';
const REPROVAR_CONTEXTO_MS = 10 * 60 * 1000; // planilha antiga: tenta "contexto" de novo a cada 10 min
const MAX_CACHE_RESERVAS = 500;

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

/** Agenda do dono (ação "agendamentos"): só itens com data/hora válidas e campos de tamanho limitado. */
function validarAgendamentos(lista) {
  return (Array.isArray(lista) ? lista : [])
    .filter((r) => r && typeof r.id === 'string' && ISO.test(String(r.data)) && HHMM.test(String(r.hora)))
    .slice(0, MAX_AGENDAMENTOS)
    .map((r) => ({
      id: r.id.slice(0, 40),
      data: r.data,
      hora: r.hora,
      apelido: String(r.apelido || '').slice(0, 30),
      telefone: String(r.telefone || '').replace(/\D/g, '').slice(0, 13),
      barbeiro: String(r.barbeiro || '').slice(0, 40),
      barbeiroId: String(r.barbeiroId || '').slice(0, 40),
      origem: String(r.origem || '').slice(0, 20),
      status: r.status === 'cancelado' ? 'cancelado' : 'confirmado',
      criadoEm: String(r.criadoEm || '').slice(0, 20),
    }));
}

class Planilha {
  /**
   * opcoes: { url, chave, timeoutMs=10000, tentativasLeitura=2, esperaMs=500,
   *           cacheMs=15000, cacheReservasMs=12000, log, fetch }
   */
  constructor(opcoes = {}) {
    this.url = opcoes.url || '';
    this.chave = opcoes.chave || '';
    this.timeoutMs = opcoes.timeoutMs || 10000;
    this.tentativasLeitura = Math.min(Math.max(opcoes.tentativasLeitura || 2, 1), 3);
    this.esperaMs = opcoes.esperaMs === undefined ? 500 : opcoes.esperaMs;
    this.cacheMs = opcoes.cacheMs === undefined ? 15000 : opcoes.cacheMs;
    this.cacheReservasMs = Math.min(opcoes.cacheReservasMs === undefined ? 12000 : opcoes.cacheReservasMs, 15000);
    this.log = opcoes.log || (() => {});
    this._fetch = opcoes.fetch || globalThis.fetch;
    this._cache = null; // { em, dados }
    this._diagnostico = null; // { em, dados }
    this._reservas = new Map(); // telefone -> { em, reservas }
    this._semContextoDesde = 0; // > 0: a planilha não tem a ação "contexto" (versão antiga)
    this._agenda = new Map(); // "de|ate|status" -> { em, dados }
    this._agendaEmVoo = new Map(); // mesma chave -> Promise (duas abas pedindo junto = uma chamada)
    this._geracaoAgenda = 0; // muda a cada escrita do dono: leitura que começou antes não entra no cache
    this._geracaoLoja = 0; // idem para a loja (equipe + horários): config salva não é sobrescrita por leitura velha
  }

  /** "contexto" (uma chamada) ou "compatibilidade" (planilha antiga: duas em paralelo). */
  get modo() {
    return this._semContextoDesde ? 'compatibilidade' : 'contexto';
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
    if (!opcoes.forcar && this._lojaFresca(agoraMs)) return this._cache.dados;
    const geracao = this._geracaoLoja;
    const res = await this.chamar('barbearia');
    if (res.ok) return this._guardarLoja(res, agoraMs, geracao);
    return this._lojaFalhou(res, agoraMs);
  }

  _lojaFresca(agoraMs) {
    return !!this._cache && agoraMs - this._cache.em < this.cacheMs;
  }

  /** geracao: a da hora em que a leitura saiu. Se a loja foi invalidada no meio, não guarda (dado velho). */
  _guardarLoja(res, agoraMs, geracao) {
    const dados = validarLoja(res);
    if (!dados.barbeiros.length) return { ok: false, erro: 'Nenhum barbeiro ativo na planilha.' };
    if (geracao === undefined || geracao === this._geracaoLoja) this._cache = { em: agoraMs, dados };
    return dados;
  }

  _lojaFalhou(res, agoraMs) {
    // Falhou: cache de até 1 minuto ainda serve (a planilha revalida na hora de gravar).
    if (this._cache && agoraMs - this._cache.em < 60000) return Object.assign({}, this._cache.dados, { velho: true });
    this.log('[planilha] barbearia indisponível:', res.conexao ? 'conexão' : 'erro da planilha');
    return { ok: false, conexao: !!res.conexao, erro: 'agenda indisponível' };
  }

  /** Descarta tudo (botão "Testar agora" do painel) e volta a tentar a ação "contexto". */
  limparCache() {
    this._cache = null;
    this._reservas.clear();
    this._agenda.clear();
    this._semContextoDesde = 0;
  }

  /**
   * Agenda do dono para o painel: { ok, agendamentos, em } ou { ok:false, erro }.
   * de/ate: "yyyy-MM-dd" (opcionais). status: confirmado (padrão), cancelado ou todos.
   * Cache de 60 s por combinação de filtros; opcoes.forcar ignora o cache.
   */
  async agendamentos({ de, ate, status } = {}, opcoes = {}) {
    status = status || 'confirmado';
    if (!STATUS_AGENDA.has(status) || (de && !ISO.test(de)) || (ate && !ISO.test(ate))) {
      return { ok: false, erro: 'Filtro inválido.' };
    }
    if (!this.chave) return { ok: false, semChave: true, erro: 'CHAVE_BOT vazia no .env.' };
    const chave = (de || '') + '|' + (ate || '') + '|' + status;
    const agoraMs = Date.now();
    const c = this._agenda.get(chave);
    if (!opcoes.forcar && c && agoraMs - c.em < CACHE_AGENDA_MS) return c.dados;
    if (!opcoes.forcar && this._agendaEmVoo.has(chave)) return this._agendaEmVoo.get(chave);

    const params = { status };
    if (de) params.de = de;
    if (ate) params.ate = ate;
    const geracao = this._geracaoAgenda;
    const promessa = this.chamar('agendamentos', params).then((res) => {
      if (!res.ok) {
        if (!res.conexao) this.log('[planilha] agendamentos recusado pela planilha (detalhe interno omitido)');
        return { ok: false, conexao: !!res.conexao, erro: res.conexao ? 'A planilha não respondeu.' : 'A planilha recusou o pedido.' };
      }
      const dados = { ok: true, agendamentos: validarAgendamentos(res.agendamentos), em: agoraMs };
      for (const [k, v] of this._agenda) if (agoraMs - v.em >= CACHE_AGENDA_MS) this._agenda.delete(k);
      if (geracao === this._geracaoAgenda) this._agenda.set(chave, { em: agoraMs, dados });
      return dados;
    });
    this._agendaEmVoo.set(chave, promessa);
    try {
      return await promessa;
    } finally {
      if (this._agendaEmVoo.get(chave) === promessa) this._agendaEmVoo.delete(chave);
    }
  }

  _reservasFrescas(telefone, agoraMs) {
    const c = this._reservas.get(telefone);
    return c && agoraMs - c.em < this.cacheReservasMs ? c.reservas : null;
  }

  _guardarReservas(telefone, reservas, agoraMs) {
    if (!(this.cacheReservasMs > 0)) return;
    this._reservas.delete(telefone);
    this._reservas.set(telefone, { em: agoraMs, reservas });
    if (this._reservas.size > MAX_CACHE_RESERVAS) {
      for (const [tel, c] of this._reservas) {
        if (this._reservas.size <= MAX_CACHE_RESERVAS && agoraMs - c.em < this.cacheReservasMs) break;
        this._reservas.delete(tel);
      }
    }
  }

  /** Reservas futuras do cliente. Sem chave, lista vazia (agenda funciona, remarcar não). */
  async minhasReservas(telefone, opcoes = {}) {
    if (!this.chave) return { ok: true, reservas: [], semChave: true };
    const agoraMs = Date.now();
    const frescas = !opcoes.forcar && this._reservasFrescas(telefone, agoraMs);
    if (frescas) return { ok: true, reservas: frescas };
    const res = await this.chamar('minhasReservas', { telefone });
    if (!res.ok) return { ok: false, conexao: !!res.conexao };
    const reservas = validarReservas(res.reservas);
    this._guardarReservas(telefone, reservas, agoraMs);
    return { ok: true, reservas };
  }

  /**
   * Tudo o que a conversa precisa para responder UMA mensagem:
   *   { loja, minhas, chamadas, modo }  (loja e minhas no mesmo formato de loja()/minhasReservas())
   * Caminho normal: no máximo UMA chamada HTTP (ação "contexto").
   * Planilha antiga: barbearia + minhasReservas em paralelo (nunca em sequência).
   */
  async contexto(telefone) {
    const agoraMs = Date.now();
    if (!this.chave) {
      const fresca = this._lojaFresca(agoraMs);
      const loja = await this.loja();
      return { loja, minhas: { ok: true, reservas: [], semChave: true }, chamadas: fresca ? 0 : 1, modo: 'barbearia' };
    }

    const frescas = this._reservasFrescas(telefone, agoraMs);
    if (this._lojaFresca(agoraMs) && frescas) {
      return { loja: this._cache.dados, minhas: { ok: true, reservas: frescas }, chamadas: 0, modo: 'cache' };
    }

    if (!this._semContextoDesde) {
      const geracao = this._geracaoLoja;
      const res = await this.chamar('contexto', { telefone });
      if (res.ok) {
        const loja = this._guardarLoja(res, agoraMs, geracao);
        const reservas = validarReservas(res.reservas);
        this._guardarReservas(telefone, reservas, agoraMs);
        return { loja, minhas: { ok: true, reservas }, chamadas: 1, modo: 'contexto' };
      }
      if (res.conexao || res.erro !== ACAO_DESCONHECIDA) {
        // Mesma regra de antes: sem as reservas do cliente a conversa não segue.
        if (!res.conexao) this.log('[planilha] contexto recusado pela planilha (detalhe interno omitido)');
        const loja = this._lojaFalhou(res, agoraMs);
        return { loja, minhas: { ok: false, conexao: !!res.conexao }, chamadas: 1, modo: 'contexto' };
      }
      this._semContextoDesde = agoraMs;
      this.log('[planilha] DEGRADADO: a planilha não tem a ação "contexto" (Codigo.gs antigo).',
        'Usando barbearia + minhasReservas em paralelo (2 chamadas por mensagem). Republique o Codigo.gs.');
      const [loja, minhas] = await Promise.all([this.loja(), this.minhasReservas(telefone)]);
      return { loja, minhas, chamadas: 3, modo: 'compatibilidade' };
    }

    // Planilha antiga. A cada 10 min vê se ela já foi republicada, junto (em paralelo)
    // com a queda: a sondagem nunca soma uma ida a mais no tempo de resposta.
    const sondar = agoraMs - this._semContextoDesde >= REPROVAR_CONTEXTO_MS;
    const chamadas = (this._lojaFresca(agoraMs) ? 0 : 1) + (frescas ? 0 : 1) + (sondar ? 1 : 0);
    const [loja, minhas, sonda] = await Promise.all([
      this.loja(),
      this.minhasReservas(telefone),
      sondar ? this.chamar('contexto', { telefone }, { tentativas: 1 }) : null,
    ]);
    if (sonda && sonda.ok) {
      this._semContextoDesde = 0;
      this.log('[planilha] a ação "contexto" voltou a responder: 1 chamada por mensagem.');
    } else if (sondar) {
      this._semContextoDesde = Date.now();
    }
    return { loja, minhas, chamadas, modo: 'compatibilidade' };
  }

  /**
   * Depois de gravar, ajusta o cache com o que a própria planilha devolveu, em vez de
   * jogar tudo fora (o que obrigaria a próxima mensagem a buscar tudo de novo).
   * O carimbo de tempo NÃO é renovado: o resto da agenda continua expirando no prazo.
   * Se não der para ajustar com certeza, descarta só o que ficou duvidoso.
   */
  _aposGravar(acao, reserva) {
    const tel = acao.telefone;
    const cacheRes = this._reservas.get(tel);
    const antiga = acao.id && cacheRes ? cacheRes.reservas.find((r) => r.id === acao.id) : null;
    const precisaAntiga = acao.tipo === 'remarcar' || acao.tipo === 'cancelarCliente';

    if (this._cache) {
      if (precisaAntiga && !antiga) {
        this._cache = null; // não sei qual horário liberou: busca de novo
      } else {
        let ocupados = this._cache.dados.ocupados;
        if (antiga) {
          let tirou = false;
          ocupados = ocupados.filter((o) => {
            if (!tirou && o.barbeiroId === antiga.barbeiroId && o.data === antiga.data && o.hora === antiga.hora) return !(tirou = true);
            return true;
          });
        }
        if (reserva) ocupados = ocupados.concat([{ barbeiroId: reserva.barbeiroId, data: reserva.data, hora: reserva.hora }]);
        this._cache = { em: this._cache.em, dados: Object.assign({}, this._cache.dados, { ocupados }) };
      }
    }

    if (cacheRes && (!precisaAntiga || antiga)) {
      let lista = cacheRes.reservas.filter((r) => !antiga || r.id !== antiga.id);
      if (reserva) {
        lista = lista
          .concat([{ id: reserva.id, data: reserva.data, hora: reserva.hora, barbeiroId: reserva.barbeiroId, barbeiro: reserva.barbeiro, apelido: reserva.apelido }])
          .sort((a, b) => (a.data + a.hora).localeCompare(b.data + b.hora));
      }
      this._reservas.set(tel, { em: cacheRes.em, reservas: lista });
    } else {
      this._reservas.delete(tel);
    }
  }

  /** Executa a ação pedida pelo bot.js. Só campos conhecidos seguem para a planilha. */
  async executar(acao) {
    const campos = acao && ESCRITAS[acao.tipo];
    if (!campos) return { ok: false, erro: ERRO_GENERICO };
    const params = {};
    for (const c of campos) if (acao[c] !== undefined && acao[c] !== null) params[c] = String(acao[c]).slice(0, 60);
    const res = await this.chamar(acao.tipo, params);
    if (res.ok) {
      let reserva = null;
      if (res.reserva && typeof res.reserva === 'object') {
        const r = res.reserva;
        reserva = {
          id: String(r.id || ''),
          data: String(r.data || ''),
          hora: String(r.hora || ''),
          apelido: String(r.apelido || '').slice(0, 30),
          barbeiroId: String(r.barbeiroId || ''),
          barbeiro: String(r.barbeiro || '').slice(0, 40),
        };
      }
      const valida = reserva && reserva.id && ISO.test(reserva.data) && HHMM.test(reserva.hora);
      if (acao.tipo !== 'cancelarCliente' && !valida) {
        this._cache = null; // resposta sem a reserva: não dá para ajustar o cache com certeza
        this._reservas.delete(acao.telefone);
      } else {
        this._aposGravar(acao, valida ? reserva : null);
      }
      return reserva ? { ok: true, reserva } : { ok: true };
    }
    // A planilha viu a agenda mudar (outro cliente pegou o horário): o cache está velho.
    if (!res.conexao) {
      this._cache = null;
      this._reservas.delete(acao.telefone);
    }
    if (res.conexao) return { ok: false, conexao: true, erro: ERRO_GENERICO };
    const publico = ERROS_PUBLICOS.has(res.erro);
    if (!publico) this.log('[planilha]', acao.tipo, 'recusado pela planilha (detalhe interno omitido)');
    return { ok: false, erro: publico ? res.erro : ERRO_GENERICO };
  }

  /**
   * Escrita do dono (cancelarDono / reagendarDono). Uma tentativa só (chamar() já faz
   * isso para o que não é leitura). Depois de escrever — e também quando não dá para
   * saber se escreveu (timeout) — descarta o cache da agenda, da loja e das reservas
   * dos clientes: a próxima leitura vem da planilha.
   */
  async _escritaDono(acao, params) {
    if (!this.chave) return { ok: false, semChave: true, erro: 'CHAVE_BOT vazia no .env.' };
    const res = await this.chamar(acao, params);
    this._invalidarAgenda();
    if (!res.ok) {
      if (res.conexao) return { ok: false, conexao: true, erro: 'A planilha não respondeu. Atualize a agenda para conferir se a alteração foi gravada.' };
      const publico = ERROS_DONO.has(res.erro);
      if (!publico) this.log('[planilha]', acao, 'recusado pela planilha (detalhe interno omitido)');
      return { ok: false, erro: publico ? res.erro : 'A planilha recusou o pedido.' };
    }
    const reserva = validarAgendamentos([res.reserva])[0];
    if (!reserva) return { ok: false, erro: 'A planilha respondeu algo inesperado. Atualize a agenda.' };
    return { ok: true, reserva, barbearia: String(res.barbearia || '').slice(0, 80) };
  }

  /** Agenda, loja (horários ocupados) e reservas dos clientes: tudo pode ter mudado. */
  _invalidarAgenda() {
    this._geracaoAgenda++;
    this._geracaoLoja++;
    this._agenda.clear();
    this._agendaEmVoo.clear();
    this._cache = null;
    this._reservas.clear();
  }

  /** O dono cancela um agendamento pelo painel. */
  async cancelarDono(id) {
    if (!ID_RESERVA.test(String(id || ''))) return { ok: false, erro: 'Agendamento inválido.' };
    return this._escritaDono('cancelarDono', { id });
  }

  /** O dono muda data/hora de um agendamento (mesmo id, barbeiro e cliente). */
  async reagendarDono(id, data, hora) {
    if (!ID_RESERVA.test(String(id || ''))) return { ok: false, erro: 'Agendamento inválido.' };
    if (!ISO.test(String(data))) return { ok: false, erro: 'Data inválida.' };
    if (!HHMM.test(String(hora))) return { ok: false, erro: 'Horário inválido.' };
    return this._escritaDono('reagendarDono', { id, data, hora });
  }

  /**
   * Config (dias e horários) de cada barbeiro ativo, para o painel. Vem da mesma leitura que a
   * conversa usa (contexto/barbearia): com cache fresco, nenhuma ida ao Apps Script.
   */
  async configEquipe() {
    const loja = await this.loja();
    if (!loja.ok) return { ok: false, conexao: !!loja.conexao, erro: 'Não consegui ler a equipe da planilha.' };
    return {
      ok: true,
      barbeiros: loja.barbeiros.map((b) => Object.assign({ id: b.id, nome: b.nome }, b.config)),
    };
  }

  /**
   * O dono muda dias/horários de um barbeiro pelo painel. Uma tentativa (escrita), com a chave.
   * Depois de gravar — ou sem saber se gravou (timeout) — a loja e o contexto em cache são
   * descartados: a próxima mensagem de cliente já monta a agenda com os horários novos.
   * Agendamentos já marcados não mudam.
   */
  async salvarConfigBarbeiro(dados) {
    const v = validarConfigBarbeiro(dados);
    if (!v.ok) return v;
    if (!this.chave) return { ok: false, semChave: true, erro: 'CHAVE_BOT vazia no .env.' };
    const res = await this.chamar('salvarConfigBarbeiro', Object.assign({ barbeiroId: v.barbeiroId }, v.config));
    this._invalidarLoja();
    if (!res.ok) {
      if (res.conexao) return { ok: false, conexao: true, erro: 'A planilha não respondeu. Atualize a página para conferir se o horário foi salvo.' };
      const campo = ERROS_CONFIG[res.erro];
      if (!campo) {
        this.log('[planilha] salvarConfigBarbeiro recusado pela planilha (detalhe interno omitido)');
        return { ok: false, erro: 'A planilha recusou o pedido.' };
      }
      return { ok: false, campo, erro: res.erro };
    }
    const b = res.barbeiro && typeof res.barbeiro === 'object' ? res.barbeiro : null;
    const loja = b && validarLoja({ barbeiros: [b] }).barbeiros[0];
    if (!loja || loja.id !== v.barbeiroId) return { ok: false, erro: 'A planilha respondeu algo inesperado. Atualize a página.' };
    return { ok: true, barbeiro: Object.assign({ id: loja.id, nome: loja.nome }, loja.config) };
  }

  /** Equipe/horários e o contexto da conversa (loja + reservas) voltam a ser lidos da planilha. */
  _invalidarLoja() {
    this._geracaoLoja++;
    this._cache = null;
    this._reservas.clear();
  }

  /**
   * Horários livres de um barbeiro numa data (ação "livres" da planilha, sem cache:
   * é a conferência final antes de o dono escolher). { ok, horarios: ['09:00', ...] }
   */
  async livres(data, barbeiroId) {
    if (!ISO.test(String(data)) || !ID_RESERVA.test(String(barbeiroId || ''))) return { ok: false, erro: 'Filtro inválido.' };
    const res = await this.chamar('livres', { data, barbeiro: barbeiroId });
    if (!res.ok) return { ok: false, conexao: !!res.conexao, erro: 'Não consegui ler os horários livres.' };
    const mapa = res.livres && typeof res.livres === 'object' ? res.livres : {};
    const horarios = Object.keys(mapa)
      .filter((h) => HHMM.test(h) && Array.isArray(mapa[h]) && mapa[h].map(String).includes(barbeiroId))
      .sort();
    return { ok: true, horarios };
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

module.exports = {
  Planilha, ERROS_PUBLICOS, ERROS_DONO, ERRO_GENERICO, validarLoja, validarAgendamentos, CACHE_AGENDA_MS,
  validarConfigBarbeiro, LIMITES_CONFIG, ERROS_CONFIG,
};
