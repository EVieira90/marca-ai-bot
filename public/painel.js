/*
 * painel.js — interface do painel local.
 * Regra: todo texto vindo do servidor (que pode ter vindo de um cliente do
 * WhatsApp, como o apelido) entra na página por textContent. Nunca innerHTML.
 */
'use strict';

(function () {
  const $ = (id) => document.getElementById(id);
  let ultimo = null;
  let token = '';
  try { token = sessionStorage.getItem('painelToken') || ''; } catch (e) { token = ''; }

  function cabecalhos(json) {
    const h = {};
    if (json) h['Content-Type'] = 'application/json';
    if (token) h.Authorization = 'Bearer ' + token;
    return h;
  }

  async function api(metodo, url, corpo) {
    const r = await fetch(url, {
      method: metodo,
      headers: cabecalhos(metodo !== 'GET'),
      body: metodo === 'GET' ? undefined : JSON.stringify(corpo || {}),
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (r.status === 401) { $('boxToken').hidden = false; throw new Error('token'); }
    const dados = await r.json().catch(() => ({ ok: false, erro: 'resposta inválida' }));
    return dados;
  }

  function hora() {
    const d = new Date();
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  /** Balão do simulador. *negrito* vira <strong> via DOM, sem HTML. */
  function balao(texto, quem) {
    const div = document.createElement('div');
    div.className = 'msg ' + quem;
    String(texto).split(/(\*[^*\n]+\*)/).forEach((parte) => {
      if (/^\*[^*]+\*$/.test(parte)) {
        const b = document.createElement('strong');
        b.textContent = parte.slice(1, -1);
        div.appendChild(b);
      } else {
        div.appendChild(document.createTextNode(parte));
      }
    });
    if (quem !== 'info') div.appendChild(document.createTextNode('  ' + hora()));
    $('conversa').appendChild(div);
    $('conversa').scrollTop = $('conversa').scrollHeight;
  }

  function fmtNum(n) {
    n = String(n || '').replace(/\D/g, '');
    if ((n.length === 12 || n.length === 13) && n.startsWith('55')) n = n.slice(2);
    if (n.length === 10) return '(' + n.slice(0, 2) + ') ' + n.slice(2, 6) + '-' + n.slice(6);
    if (n.length !== 11) return n || '—';
    return '(' + n.slice(0, 2) + ') ' + n.slice(2, 7) + '-' + n.slice(7);
  }

  function dur(seg) {
    if (!seg) return '—';
    const h = Math.floor(seg / 3600), m = Math.floor((seg % 3600) / 60);
    return h ? h + 'h ' + m + 'min' : m + 'min';
  }

  function tag(el, classe, texto) {
    el.textContent = '';
    const s = document.createElement('span');
    s.className = 'tag ' + classe;
    s.textContent = texto;
    el.appendChild(s);
  }

  function render(s) {
    ultimo = s;
    $('boxToken').hidden = true;
    $('boxExposto').hidden = !s.exposto;
    $('nome').textContent = s.nome || 'Marca Aí Bot';
    const w = s.whatsapp || {};
    const conectado = w.status === 'conectado';
    const mapa = {
      conectado: ['on', 'conectado'], pareando: ['wait', 'aguardando código'],
      'aguardando-qr': ['wait', 'aguardando QR'], conectar: ['wait', 'iniciando…'],
      desconectado: ['off', 'desconectado'], erro: ['off', 'erro'], parado: ['off', 'parado'],
    };
    const par = mapa[w.status] || ['off', String(w.status || '—')];
    $('dot').className = 'dot ' + par[0];
    $('statusTxt').textContent = par[1];
    $('subConexao').textContent = conectado ? 'Bot no ar. É só o cliente mandar mensagem.' : 'Conecte o número que vai atender os clientes.';

    $('boxConectado').hidden = !conectado;
    $('boxPareando').hidden = !(w.status === 'pareando' && w.codigo);
    $('boxQr').hidden = !(!conectado && w.qr && w.status !== 'pareando');

    if (conectado) {
      $('numero').textContent = fmtNum(w.numero);
      $('uptime').textContent = dur(Math.round((Date.now() - (w.desde || Date.now())) / 1000));
      $('msgs').textContent = (w.recebidas || 0) + ' recebidas · ' + (w.enviadas || 0) + ' enviadas';
      $('filtradas').textContent = (w.ignoradas || 0) + ' / ' + (w.bloqueadas || 0);
      $('avisoNumero').hidden = !(w.numeroDesejado && !w.bate);
    }
    if (w.codigo) $('codigo').textContent = String(w.codigo);
    if (w.qr && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(w.qr)) $('qr').src = w.qr;
    $('erroConexao').hidden = !w.erro;
    $('erroConexao').textContent = w.erro || '';

    const p = s.planilha;
    if (!s.planilhaConfigurada) tag($('plStatus'), 'err', 'URL_PLANILHA vazia');
    else if (!p) tag($('plStatus'), 'warn', 'ainda não testada');
    else tag($('plStatus'), p.ok ? 'ok' : 'err', p.ok ? 'respondendo' : (p.erro || 'falhou'));
    $('plNome').textContent = (p && p.nome) || '—';
    $('plEquipe').textContent = p && p.ok ? String(p.barbeiros) : '—';
    $('plMs').textContent = p && p.ms ? p.ms + ' ms' : '—';
    tag($('plChave'), s.chaveBot ? 'ok' : 'warn', s.chaveBot ? 'configurada' : 'vazia');
    if (s.planilhaModo === 'compatibilidade') tag($('plModo'), 'warn', '2 chamadas em paralelo (republique o Codigo.gs)');
    else tag($('plModo'), 'ok', '1 chamada (contexto)');

    renderPausadas(s.conversas || []);
  }

  /** "14:30" se for hoje; "05/12 14:30" se for outro dia. */
  function ateQuando(ms) {
    const d = new Date(ms);
    const hhmm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    if (d.toDateString() === new Date().toDateString()) return hhmm;
    return String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0') + ' ' + hhmm;
  }

  /** Configuração › Conversas pausadas: telefone mascarado, até quando e Retomar. */
  function renderPausadas(conversas) {
    const ul = $('pausadas');
    ul.textContent = '';
    const lista = conversas.filter((c) => c && c.pausado);
    if (!lista.length) {
      ul.appendChild(el('li', 'vazio', 'Nenhuma conversa pausada.'));
      return;
    }
    lista.forEach((c) => {
      const li = el('li', 'pausada');
      const quem = el('span', '', String(c.telefone || '—') + (c.apelido ? ' · ' + c.apelido : ''));
      const lado = el('span', 'pausado');
      const ate = Number(c.pausadoAte);
      lado.appendChild(document.createTextNode(ate ? 'pausada até ' + ateQuando(ate) : 'pausada'));
      if (typeof c.id === 'string' && c.id) {
        const btn = el('button', 'mini', 'Retomar');
        btn.type = 'button';
        btn.title = 'O bot volta a responder esta conversa agora';
        btn.onclick = () => acao(btn, '/api/conversas/pausa', { id: c.id, minutos: 0 });
        lado.appendChild(btn);
      }
      li.append(quem, lado);
      ul.appendChild(li);
    });
  }

  async function atualizar() {
    try {
      render(await api('GET', '/api/status'));
    } catch (e) {
      if (e.message !== 'token') {
        $('dot').className = 'dot off';
        $('statusTxt').textContent = 'painel sem resposta';
      }
    }
  }
  setInterval(() => { if (!document.hidden) atualizar(); }, 3000);

  // --- navegação: Agenda (padrão) e Configuração ---
  function mostrarTela(nome) {
    const config = nome === 'configuracao';
    $('telaAgenda').hidden = config;
    $('telaConfig').hidden = !config;
    $('abaAgenda').setAttribute('aria-current', config ? 'false' : 'page');
    $('abaConfig').setAttribute('aria-current', config ? 'page' : 'false');
    if (!config) carregarAgenda(false);
  }
  document.querySelectorAll('.aba').forEach((b) => {
    b.onclick = () => {
      const nome = b.getAttribute('data-tela');
      history.replaceState(null, '', nome === 'configuracao' ? '#configuracao' : '#agenda');
      mostrarTela(nome);
    };
  });

  // --- agenda: sempre todos os agendados de hoje em diante ---
  const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  const ORIGENS = { whatsapp: 'WhatsApp', painel: 'Painel', site: 'Site' };
  let pedidoAgenda = 0;

  /** "agora" em São Paulo como "yyyy-MM-dd HH:mm" (o navegador pode estar em outro fuso). */
  function agoraSP() {
    const p = {};
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).forEach((x) => { p[x.type] = x.value; });
    return p.year + '-' + p.month + '-' + p.day + ' ' + p.hour + ':' + p.minute;
  }

  function somarDias(iso, n) {
    const [a, m, d] = iso.split('-').map(Number);
    const x = new Date(a, m - 1, d + n, 12);
    return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
  }

  /** "hoje", "amanhã" ou "sex, 11/12". */
  function nomeDia(iso, hoje) {
    if (iso === hoje) return 'hoje';
    if (iso === somarDias(hoje, 1)) return 'amanhã';
    const [a, m, d] = iso.split('-').map(Number);
    return DIAS[new Date(a, m - 1, d, 12).getDay()] + ', ' + String(d).padStart(2, '0') + '/' + String(m).padStart(2, '0');
  }

  function el(tag, classe, texto) {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto !== undefined) e.textContent = texto;
    return e;
  }

  /** Campo pequeno "Rótulo / valor" abaixo do título da linha. */
  function campo(dl, rotulo, valor) {
    const div = el('div', 'campo');
    div.append(el('dt', '', rotulo), el('dd', '', valor));
    dl.appendChild(div);
  }

  /**
   * Um agendamento. Título: dia, hora e cliente. Abaixo, campos rotulados.
   * Todo dado da planilha entra por textContent.
   */
  function itemAgenda(a, hoje) {
    const cancelado = a.status === 'cancelado';
    const li = el('li', 'item' + (cancelado ? ' cancelado' : ''));
    const titulo = el('div', 'titulo');
    titulo.appendChild(el('span', 'dia', nomeDia(String(a.data || ''), hoje)));
    titulo.appendChild(el('span', 'hora', a.hora));
    titulo.appendChild(el('span', 'nome', a.apelido || 'sem apelido'));
    if (cancelado) titulo.appendChild(el('span', 'tag err', 'cancelado'));
    const campos = el('dl', 'campos');
    campo(campos, 'Barbeiro', a.barbeiro || '—');
    const origem = String(a.origem || '').toLowerCase();
    campo(campos, 'Origem', ORIGENS[origem] || a.origem || '—');
    campo(campos, 'Telefone', fmtNum(a.telefone));
    li.append(titulo, campos);
    return li;
  }

  function vazio(ul, texto) {
    ul.textContent = '';
    ul.appendChild(el('li', 'vazio', texto));
  }

  function renderLista(ul, lista, hoje, textoVazio) {
    if (!lista.length) return vazio(ul, textoVazio);
    ul.textContent = '';
    lista.forEach((a) => ul.appendChild(itemAgenda(a, hoje)));
  }

  /** Agendados por data e hora (a planilha já manda assim; ordenar de novo não custa). */
  function renderAgendados(lista, hoje) {
    $('agQtd').textContent = '(' + lista.length + ')';
    const ordenada = lista.slice().sort((x, y) => (x.data + ' ' + x.hora < y.data + ' ' + y.hora ? -1 : x.data + ' ' + x.hora > y.data + ' ' + y.hora ? 1 : 0));
    renderLista($('agAgendados'), ordenada, hoje, 'Nenhum horário agendado daqui para frente.');
  }

  function renderCancelados(lista, hoje) {
    $('agQtdCanc').textContent = '(' + lista.length + ')';
    renderLista($('agCancelados'), lista, hoje, 'Nenhum cancelamento de hoje em diante.');
  }

  /** "4 agendados · próximo hoje às 14:30". */
  function renderResumo(lista, hoje) {
    const n = lista.length;
    const agora = agoraSP();
    const proximo = lista.find((a) => a.data + ' ' + a.hora >= agora);
    let t = n === 0 ? 'Nenhum agendado' : n === 1 ? '1 agendado' : n + ' agendados';
    if (proximo) t += ' · próximo ' + nomeDia(proximo.data, hoje) + ' às ' + proximo.hora;
    else if (n) t += ' · nenhum horário restante';
    $('agResumo').textContent = t;
  }

  async function carregarAgenda(forcar) {
    const meu = ++pedidoAgenda;
    $('btnAgAtualizar').disabled = true;
    const pedir = (status) => forcar
      ? api('POST', '/api/agendamentos/atualizar', { periodo: 'todos', status })
      : api('GET', '/api/agendamentos?periodo=todos&status=' + status);
    try {
      const [ag, ca] = await Promise.all([pedir('confirmado'), pedir('cancelado')]);
      if (meu !== pedidoAgenda) return; // um pedido mais novo já saiu
      const erro = (!ag.ok && ag.erro) || (!ca.ok && ca.erro) || '';
      $('agErro').hidden = !erro;
      $('agErro').textContent = erro;
      if (ag.ok) {
        const lista = ag.agendamentos || [];
        renderAgendados(lista, ag.hoje);
        renderResumo(lista, ag.hoje);
        const d = new Date(ag.atualizadoEm || Date.now());
        $('agAtualizado').textContent = 'Lido da planilha às ' + String(d.getHours()).padStart(2, '0') + ':' +
          String(d.getMinutes()).padStart(2, '0') + '. Atualiza sozinho a cada 60 s.';
      } else {
        $('agResumo').textContent = 'Agenda indisponível';
      }
      if (ca.ok) renderCancelados(ca.agendamentos || [], ca.hoje);
    } catch (e) {
      if (meu === pedidoAgenda && e.message !== 'token') {
        $('agErro').hidden = false;
        $('agErro').textContent = 'Falha ao falar com o painel.';
      }
    } finally {
      if (meu === pedidoAgenda) $('btnAgAtualizar').disabled = false;
    }
  }

  /** Expandir/recolher seção: seta + texto + aria-expanded (não depende de cor). */
  function ligarSecao(botao) {
    const alvo = $(botao.getAttribute('aria-controls'));
    const aplicar = (aberta) => {
      botao.setAttribute('aria-expanded', String(aberta));
      botao.querySelector('.seta').textContent = aberta ? '▾' : '▸';
      botao.querySelector('.secao-acao').textContent = aberta ? 'recolher' : 'expandir';
      alvo.hidden = !aberta;
    };
    aplicar(botao.getAttribute('aria-expanded') === 'true');
    botao.onclick = () => aplicar(botao.getAttribute('aria-expanded') !== 'true');
  }
  ligarSecao($('tgAgendados'));
  ligarSecao($('tgCancelados'));

  $('btnAgAtualizar').onclick = () => carregarAgenda(true);
  setInterval(() => { if (!document.hidden && !$('telaAgenda').hidden) carregarAgenda(false); }, 60000);

  async function acao(botao, url, corpo, pergunta) {
    if (pergunta && !confirm(pergunta)) return;
    botao.disabled = true;
    try {
      const r = await api('POST', url, corpo);
      if (r && r.ok === false && r.erro) alert(r.erro);
    } catch (e) { /* token pedido */ }
    botao.disabled = false;
    atualizar();
  }

  $('btnConectar').onclick = () => acao($('btnConectar'), '/api/conectar');
  $('btnReparar').onclick = () => acao($('btnReparar'), '/api/reparar', {}, 'Isso apaga a sessão atual e pede um novo pareamento. Continuar?');
  $('btnDesconectar').onclick = () => acao($('btnDesconectar'), '/api/desconectar', {}, 'Desconectar o WhatsApp do bot?');
  $('btnPlanilha').onclick = () => acao($('btnPlanilha'), '/api/planilha/testar');
  $('btnUsarConectado').onclick = () => acao($('btnUsarConectado'), '/api/numero', { numero: String(ultimo.whatsapp.numero || '') });
  $('formNumero').onsubmit = (e) => {
    e.preventDefault();
    const numero = $('novoNumero').value;
    acao(e.submitter || $('formNumero').querySelector('button'), '/api/numero', { numero },
      'Trocar o número do bot? A sessão atual será apagada e um novo código de pareamento será gerado.');
  };
  $('formToken').onsubmit = (e) => {
    e.preventDefault();
    token = $('token').value.trim();
    try { sessionStorage.setItem('painelToken', token); } catch (err) { /* só nesta página */ }
    $('token').value = '';
    atualizar();
    if (!$('telaAgenda').hidden) carregarAgenda(false);
  };

  // --- simulador ---
  const telefone = () => ($('tel').value || '').replace(/\D/g, '');
  $('formSim').onsubmit = (e) => e.preventDefault();
  let ocupado = false;
  async function enviar(texto) {
    texto = String(texto || '').trim();
    if (!texto || ocupado) return;
    const tel = telefone();
    if (tel.length < 10 || tel.length > 11) { alert('Digite um telefone de teste com DDD.'); return; }
    balao(texto, 'eu');
    $('texto').value = '';
    ocupado = true;
    // "digitando…" aparece na hora, antes de a planilha responder.
    const digitando = document.createElement('div');
    digitando.className = 'msg digitando';
    digitando.textContent = 'digitando…';
    $('conversa').appendChild(digitando);
    $('conversa').scrollTop = $('conversa').scrollHeight;
    const inicio = performance.now();
    try {
      const r = await api('POST', '/api/simular', { texto, telefone: tel });
      digitando.remove();
      if (!r.ok) balao('⚠ ' + (r.erro || 'erro'), 'info');
      (r.mensagens || []).forEach((m) => balao(m, 'ele'));
      mostrarTempo(Math.round(performance.now() - inicio), r.diagnostico);
    } catch (err) {
      digitando.remove();
      balao('⚠ falha ao falar com o painel', 'info');
    } finally {
      ocupado = false;
    }
  }
  /** Diagnóstico da última mensagem: tempo visto pelo navegador + idas ao Apps Script. */
  function mostrarTempo(msNavegador, d) {
    d = d || {};
    const chamadas = Number(d.chamadas) || 0;
    const partes = [msNavegador + ' ms'];
    partes.push(chamadas === 1 ? '1 chamada à planilha' : chamadas + ' chamadas à planilha');
    if (d.modo) partes.push(String(d.modo));
    $('plUltima').textContent = partes.join(' · ');
  }

  $('formMsg').onsubmit = (e) => { e.preventDefault(); enviar($('texto').value); };
  document.querySelectorAll('[data-t]').forEach((b) => { b.onclick = () => enviar(b.getAttribute('data-t')); });
  $('btnReiniciar').onclick = async () => {
    try { await api('POST', '/api/simular/reiniciar', { telefone: telefone() }); } catch (e) { /* ignora */ }
    $('conversa').textContent = '';
    balao('Conversa reiniciada. Mande "oi".', 'info');
  };

  atualizar();
  mostrarTela(location.hash === '#configuracao' ? 'configuracao' : 'agenda');
})();
