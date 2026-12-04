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
    n = String(n || '');
    if (n.length === 13 && n.startsWith('55')) n = n.slice(2);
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

    const ul = $('conversas');
    ul.textContent = '';
    const lista = s.conversas || [];
    if (!lista.length) {
      const li = document.createElement('li');
      li.textContent = 'nenhuma ainda';
      ul.appendChild(li);
    }
    lista.forEach((c) => {
      const li = document.createElement('li');
      const a = document.createElement('span');
      a.textContent = c.telefone + (c.apelido ? ' · ' + c.apelido : '');
      const b = document.createElement('span');
      b.textContent = c.pausado ? 'pausado (dono atendendo)' : c.etapa;
      li.append(a, b);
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
})();
