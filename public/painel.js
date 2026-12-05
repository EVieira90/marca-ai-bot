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
    atualizarBotaoAviso();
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
    else if (!carregouHr) carregarHorarios();
  }
  document.querySelectorAll('.aba').forEach((b) => {
    b.onclick = () => {
      const nome = b.getAttribute('data-tela');
      history.replaceState(null, '', nome === 'configuracao' ? '#configuracao' : '#agenda');
      mostrarTela(nome);
    };
  });

  // --- agenda: sempre todos os agendados de hoje em diante ---
  const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
  const ORIGENS = { whatsapp: 'WhatsApp', painel: 'Painel', site: 'Site' };
  let pedidoAgenda = 0;
  let hojeAgenda = '';

  function somarDias(iso, n) {
    const [a, m, d] = iso.split('-').map(Number);
    const x = new Date(a, m - 1, d + n, 12);
    return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
  }

  /** "hoje", "amanhã" ou o dia da semana por extenso ("sexta"). */
  function nomeDia(iso, hoje) {
    if (iso === hoje) return 'hoje';
    if (iso === somarDias(hoje, 1)) return 'amanhã';
    const [a, m, d] = iso.split('-').map(Number);
    return DIAS[new Date(a, m - 1, d, 12).getDay()] || '—';
  }

  /** "2026-12-11" → "11/12". */
  function dataCurta(iso) {
    const [, m, d] = iso.split('-');
    return d && m ? d + '/' + m : '—';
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
   * Um agendamento. Esquerda: dia (HOJE/AMANHÃ/SEXTA) sobre a data DD/MM.
   * Direita: hora e cliente; abaixo, campos rotulados.
   * Todo dado da planilha entra por textContent.
   */
  function itemAgenda(a, hoje) {
    const cancelado = a.status === 'cancelado';
    const editavel = !cancelado && typeof a.id === 'string' && a.id !== '';
    const li = el('li', 'item' + (cancelado ? ' cancelado' : '') + (editavel ? ' com-acoes' : ''));
    const data = String(a.data || '');
    const quando = el('div', 'quando');
    quando.append(el('span', 'dia', nomeDia(data, hoje)), el('span', 'data', dataCurta(data)));
    const corpo = el('div', 'corpo');
    const titulo = el('div', 'titulo');
    titulo.appendChild(el('span', 'hora', a.hora));
    titulo.appendChild(el('span', 'nome', a.apelido || 'sem apelido'));
    if (cancelado) titulo.appendChild(el('span', 'tag err', 'cancelado'));
    const campos = el('dl', 'campos');
    campo(campos, 'Barbeiro', a.barbeiro || '—');
    const origem = String(a.origem || '').toLowerCase();
    campo(campos, 'Origem', ORIGENS[origem] || a.origem || '—');
    campo(campos, 'Telefone', fmtNum(a.telefone));
    corpo.append(titulo, campos);
    li.append(quando, corpo);
    if (editavel) {
      // Botões discretos à direita: nada muda na planilha nem sai pelo WhatsApp sem o popup.
      const acoes = el('div', 'acoes');
      const editar = el('button', 'editar', 'Editar');
      editar.type = 'button';
      editar.setAttribute('aria-label', 'Editar o horário de ' + (a.apelido || 'cliente sem apelido') + ' (' + a.hora + ')');
      editar.onclick = () => abrirEditar(a, editar);
      const cancelar = el('button', 'perigo', 'Cancelar');
      cancelar.type = 'button';
      cancelar.setAttribute('aria-label', 'Cancelar o horário de ' + (a.apelido || 'cliente sem apelido') + ' (' + a.hora + ')');
      cancelar.onclick = () => abrirCancelar(a, cancelar);
      acoes.append(editar, cancelar);
      li.appendChild(acoes);
    }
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
        hojeAgenda = ag.hoje || hojeAgenda;
        const lista = ag.agendamentos || [];
        renderAgendados(lista, ag.hoje);
        const d = new Date(ag.atualizadoEm || Date.now());
        $('agAtualizado').textContent = 'Atualizado às ' + String(d.getHours()).padStart(2, '0') + ':' +
          String(d.getMinutes()).padStart(2, '0') + '.';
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

  /** Expandir/recolher seção: seta ▾/▸ + aria-expanded (não depende de cor). */
  function ligarSecao(botao) {
    const alvo = $(botao.getAttribute('aria-controls'));
    const aplicar = (aberta) => {
      botao.setAttribute('aria-expanded', String(aberta));
      botao.querySelector('.seta').textContent = aberta ? '▾' : '▸';
      alvo.hidden = !aberta;
    };
    aplicar(botao.getAttribute('aria-expanded') === 'true');
    botao.onclick = () => aplicar(botao.getAttribute('aria-expanded') !== 'true');
  }
  ligarSecao($('tgAgendados'));
  ligarSecao($('tgCancelados'));

  $('btnAgAtualizar').onclick = () => carregarAgenda(true);

  // --- popup: editar / cancelar um agendamento ---
  // Tudo montado com el()/textContent. Esc e clique fora fecham; Tab fica preso no popup.
  // A decisão de avisar é tomada na própria janela: "... e avisar" ou "... sem avisar".
  // A mensagem só sai no clique em "... e avisar", só com o WhatsApp conectado, e só se o
  // texto do servidor for igual à prévia mostrada (senão mostra o texto e pede outro clique).
  const popup = $('popup');
  let popSessao = 0; // resposta que chega depois de fechar/reabrir o popup é ignorada
  let popOrigem = null;
  let recarregarAoFechar = false;
  let botaoAviso = null; // { botao, nota, pronto } da janela aberta
  const SEM_WHATSAPP = 'WhatsApp desconectado: não dá para avisar agora.';

  // <aviso> Mesmo texto de src/avisos.js (o teste compara os dois).
  const DIAS_AVISO = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
  const INVISIVEIS = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;
  function limparAviso(v, max) {
    return String(v || '').replace(INVISIVEIS, '').replace(/[*_~`]/g, '').trim().slice(0, max);
  }
  function quandoAviso(data, horaTxt) {
    const [a, m, d] = String(data).split('-').map(Number);
    return DIAS_AVISO[new Date(a, m - 1, d, 12).getDay()] + ', ' + String(d).padStart(2, '0') + '/' +
      String(m).padStart(2, '0') + ' às ' + horaTxt;
  }
  function textoAvisoPainel(tipo, dados) {
    const nome = limparAviso(dados.apelido, 30);
    const ola = nome ? 'Olá, ' + nome + '!' : 'Olá!';
    if (tipo === 'reagendado') {
      return ola + ' Seu horário na ' + (limparAviso(dados.barbearia, 80) || 'barbearia') + ' passou para *' +
        quandoAviso(dados.data, dados.hora) + '*. Se não puder, é só responder aqui.';
    }
    return ola + ' Seu horário de *' + quandoAviso(dados.data, dados.hora) + '* foi cancelado. Quando quiser marcar de novo, é só mandar *oi*.';
  }
  // </aviso>

  const nomeLoja = () => (ultimo && ultimo.planilha && ultimo.planilha.nome) || '';
  const whatsappConectado = () => !!(ultimo && ultimo.whatsapp && ultimo.whatsapp.status === 'conectado');

  /** "sexta, 11/12 às 10:00" (ou "amanhã, 05/12 às 10:00"). */
  function quandoTexto(data, horaTxt) {
    return nomeDia(String(data), hojeAgenda) + ', ' + dataCurta(String(data)) + ' às ' + horaTxt;
  }

  function botaoPop(texto, classe) {
    const b = el('button', classe || '', texto);
    b.type = 'button';
    return b;
  }

  const separador = () => el('hr', 'pop-sep');

  function msgPop(p, texto, tipo) {
    p.className = 'pop-msg' + (tipo ? ' ' + tipo : '');
    p.textContent = texto || '';
  }

  function novaMsg() {
    const p = el('p', 'pop-msg');
    p.setAttribute('aria-live', 'polite');
    return p;
  }

  /** Limpa o popup, dá o título e abre (modal). Devolve o corpo e o número desta sessão. */
  function abrirPopup(titulo, origem) {
    if (origem) popOrigem = origem;
    botaoAviso = null;
    $('popTitulo').textContent = titulo;
    $('popCorpo').textContent = '';
    if (!popup.open) popup.showModal();
    return { corpo: $('popCorpo'), sessao: ++popSessao };
  }

  function fecharPopup() {
    if (popup.open) popup.close();
  }

  popup.addEventListener('close', () => {
    popSessao++;
    botaoAviso = null;
    $('popCorpo').textContent = '';
    if (recarregarAoFechar) {
      recarregarAoFechar = false;
      carregarAgenda(true);
    }
    if (popOrigem && document.contains(popOrigem)) popOrigem.focus();
    popOrigem = null;
  });
  // O <dialog> não tem padding (a caixa interna tem): clique nele mesmo é clique no fundo.
  popup.addEventListener('click', (e) => { if (e.target === popup) fecharPopup(); });
  $('popFechar').onclick = fecharPopup;
  popup.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const focaveis = Array.from(popup.querySelectorAll('button, select, input, [tabindex]:not([tabindex="-1"])'))
      .filter((x) => !x.disabled && x.getClientRects().length > 0);
    if (!focaveis.length) { e.preventDefault(); return; }
    const primeiro = focaveis[0];
    const derradeiro = focaveis[focaveis.length - 1];
    if (e.shiftKey && (document.activeElement === primeiro || !popup.contains(document.activeElement))) {
      e.preventDefault();
      derradeiro.focus();
    } else if (!e.shiftKey && (document.activeElement === derradeiro || !popup.contains(document.activeElement))) {
      e.preventDefault();
      primeiro.focus();
    }
  });

  /** "... e avisar": só habilitado com o WhatsApp conectado (status lido a cada 3 s). */
  function atualizarBotaoAviso() {
    if (!botaoAviso) return;
    const ligado = whatsappConectado();
    botaoAviso.botao.disabled = !ligado || !botaoAviso.pronto();
    botaoAviso.nota.textContent = ligado ? '' : SEM_WHATSAPP;
    botaoAviso.nota.hidden = ligado;
  }

  /** Rodapé comum: nota do WhatsApp, mensagem de status e os três botões. */
  function rodapeDecisao(corpo, rotuloSem, rotuloCom, classeSem, classeCom) {
    const msg = novaMsg();
    const nota = el('p', 'pop-nota');
    const voltar = botaoPop('Voltar', 'discreto');
    voltar.onclick = fecharPopup;
    const sem = botaoPop(rotuloSem, classeSem);
    const com = botaoPop(rotuloCom, classeCom);
    const acoes = el('div', 'pop-acoes');
    acoes.append(voltar, sem, com);
    corpo.append(separador(), msg, nota, acoes);
    return { msg, nota, voltar, sem, com };
  }

  /** Um clique = um pedido de envio. Falhou: diz o motivo e oferece tentar de novo (outro clique). */
  async function avisarCliente(id, tipo, nota, acoes, sessao) {
    msgPop(nota, 'Enviando aviso…');
    let r = null;
    try {
      r = await api('POST', '/api/agendamentos/avisar', { id, tipo });
    } catch (e) { r = null; }
    if (sessao !== popSessao) return;
    if (r && r.enviado) {
      msgPop(nota, 'Cliente avisado pelo WhatsApp.', 'certo');
      return;
    }
    msgPop(nota, (r && (r.motivo || r.erro)) || 'Não consegui enviar. A alteração já está salva.', 'falha');
    const outra = botaoPop('Tentar avisar de novo', 'primario');
    outra.onclick = () => { outra.remove(); avisarCliente(id, tipo, nota, acoes, sessao); };
    acoes.appendChild(outra);
  }

  /** Já gravou: resultado na mesma janela e, se o dono pediu, o envio do aviso. */
  function concluir(titulo, linha, r, previaMostrada, avisar) {
    recarregarAoFechar = true;
    const { corpo, sessao } = abrirPopup(titulo);
    corpo.appendChild(el('p', 'pop-linha', linha));
    const nota = novaMsg();
    const acoes = el('div', 'pop-acoes');
    const fechar = botaoPop('Fechar');
    fechar.onclick = fecharPopup;
    acoes.appendChild(fechar);
    corpo.append(separador(), nota, acoes);
    fechar.focus();
    if (!avisar) { msgPop(nota, 'Cliente não avisado.'); return; }
    const aviso = r.aviso || {};
    if (aviso.texto !== previaMostrada) {
      // Texto do servidor diferente da prévia (ex.: nome da barbearia mudou): nada sai sem ver o texto real.
      const bloco = [separador(), el('p', 'pop-rotulo', 'Mensagem ao cliente'), el('blockquote', 'previa', String(aviso.texto || ''))];
      corpo.insertBefore(bloco[2], nota.previousSibling);
      corpo.insertBefore(bloco[1], bloco[2]);
      corpo.insertBefore(bloco[0], bloco[1]);
      msgPop(nota, 'O texto mudou. Confira acima antes de enviar.', 'falha');
      if (!aviso.texto) return;
      const enviar = botaoPop('Enviar esta mensagem', 'primario cheio');
      enviar.onclick = () => { enviar.remove(); avisarCliente(r.reserva.id, aviso.tipo, nota, acoes, sessao); };
      acoes.appendChild(enviar);
      return;
    }
    avisarCliente(r.reserva.id, aviso.tipo, nota, acoes, sessao);
  }

  function abrirCancelar(a, origem) {
    const { corpo, sessao } = abrirPopup('Cancelar horário?', origem);
    const linha = (a.apelido || 'sem apelido') + ' · ' + quandoTexto(a.data, a.hora);
    const previa = textoAvisoPainel('cancelado', { apelido: a.apelido, data: a.data, hora: a.hora });
    corpo.append(el('p', 'pop-linha', linha), separador(), el('p', 'pop-rotulo', 'Mensagem ao cliente'), el('blockquote', 'previa', previa));
    const { msg, nota, voltar, sem, com } = rodapeDecisao(corpo, 'Cancelar sem avisar', 'Cancelar e avisar', 'perigo', 'perigo cheio');
    let ocupado = false;
    botaoAviso = { botao: com, nota, pronto: () => !ocupado };
    async function executar(avisar) {
      if (ocupado) return;
      ocupado = true;
      sem.disabled = true;
      com.disabled = true;
      msgPop(msg, 'Cancelando…');
      let r = null;
      try { r = await api('POST', '/api/agendamentos/cancelar', { id: a.id }); } catch (e) { r = null; }
      if (sessao !== popSessao || !popup.open) { if (r && r.ok) carregarAgenda(true); return; }
      if (!r || !r.ok) {
        ocupado = false;
        sem.disabled = false;
        msgPop(msg, (r && r.erro) || 'Não consegui cancelar. Nada foi alterado.', 'falha');
        atualizarBotaoAviso();
        return;
      }
      concluir('Horário cancelado', linha, r, previa, avisar);
    }
    sem.onclick = () => executar(false);
    com.onclick = () => executar(true);
    atualizarBotaoAviso();
    voltar.focus();
  }

  function abrirEditar(a, origem) {
    const { corpo, sessao } = abrirPopup('Editar horário', origem);
    const viva = () => sessao === popSessao && popup.open;
    corpo.append(
      el('p', 'pop-linha', (a.apelido || 'sem apelido') + ' · ' + (a.barbeiro || '—')),
      el('p', 'pop-sub', 'Agora: ' + quandoTexto(a.data, a.hora)),
      separador()
    );
    const rotulo = el('label', 'pop-rotulo', 'Novo dia');
    rotulo.htmlFor = 'popData';
    const sel = el('select');
    sel.id = 'popData';
    sel.disabled = true;
    sel.appendChild(el('option', '', 'Carregando dias…'));
    const rotHoras = el('p', 'pop-rotulo', 'Horário livre');
    rotHoras.id = 'popRotHoras';
    const horas = el('div', 'horarios');
    horas.setAttribute('role', 'group');
    horas.setAttribute('aria-labelledby', 'popRotHoras');
    horas.appendChild(el('span', 'sub', 'Escolha o dia.'));
    const previa = el('blockquote', 'previa vazia', 'Escolha o dia e o horário.');
    corpo.append(rotulo, sel, rotHoras, horas, separador(), el('p', 'pop-rotulo', 'Mensagem ao cliente'), previa);
    const { msg, nota, sem, com } = rodapeDecisao(corpo, 'Salvar sem avisar', 'Salvar e avisar', 'primario', 'primario cheio');
    let escolhida = '';
    let previaTexto = '';
    let ocupado = false;
    botaoAviso = { botao: com, nota, pronto: () => !ocupado && !!escolhida };
    const atualizarBotoes = () => {
      sem.disabled = ocupado || !escolhida;
      atualizarBotaoAviso();
    };
    const limparEscolha = (texto) => {
      escolhida = '';
      previaTexto = '';
      previa.className = 'previa vazia';
      previa.textContent = texto;
      atualizarBotoes();
    };
    atualizarBotoes();
    const base = '/api/agendamentos/livres?barbeiroId=' + encodeURIComponent(a.barbeiroId || '');

    (async () => {
      let r = null;
      try { r = await api('GET', base); } catch (e) { r = null; }
      if (!viva()) return;
      sel.textContent = '';
      if (!r || !r.ok) {
        sel.appendChild(el('option', '', '—'));
        msgPop(msg, (r && r.erro) || 'Não consegui ler os dias livres.', 'falha');
        return;
      }
      const dias = (r.dias || []).filter((d) => typeof d === 'string');
      if (!dias.length) {
        sel.appendChild(el('option', '', 'Sem vaga nos próximos 30 dias'));
        return;
      }
      const vazio = el('option', '', 'Escolha o dia');
      vazio.value = '';
      sel.appendChild(vazio);
      dias.forEach((d) => {
        const o = el('option', '', nomeDia(d, hojeAgenda) + ', ' + dataCurta(d));
        o.value = d;
        sel.appendChild(o);
      });
      sel.disabled = false;
      sel.focus();
    })();

    async function carregarHoras() {
      limparEscolha('Escolha o dia e o horário.');
      horas.textContent = '';
      const dia = sel.value;
      if (!dia) { horas.appendChild(el('span', 'sub', 'Escolha o dia.')); return; }
      horas.appendChild(el('span', 'sub', 'Carregando…'));
      let r = null;
      try { r = await api('GET', base + '&data=' + encodeURIComponent(dia)); } catch (e) { r = null; }
      if (!viva() || sel.value !== dia) return;
      horas.textContent = '';
      if (!r || !r.ok) {
        horas.appendChild(el('span', 'sub', (r && r.erro) || 'Não consegui ler os horários livres.'));
        return;
      }
      const lista = (r.horarios || []).filter((h) => typeof h === 'string' && !(dia === a.data && h === a.hora));
      if (!lista.length) { horas.appendChild(el('span', 'sub', 'Nenhum horário livre nesse dia.')); return; }
      lista.forEach((h) => {
        const b = botaoPop(h);
        b.setAttribute('aria-pressed', 'false');
        b.onclick = () => {
          escolhida = h;
          horas.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
          previaTexto = textoAvisoPainel('reagendado', { apelido: a.apelido, barbearia: nomeLoja(), data: dia, hora: h });
          previa.className = 'previa';
          previa.textContent = previaTexto;
          msgPop(msg, '');
          atualizarBotoes();
        };
        horas.appendChild(b);
      });
    }
    sel.onchange = carregarHoras;

    async function executar(avisar) {
      if (ocupado || !sel.value || !escolhida) return;
      ocupado = true;
      sel.disabled = true;
      atualizarBotoes();
      msgPop(msg, 'Salvando…');
      let r = null;
      try { r = await api('POST', '/api/agendamentos/reagendar', { id: a.id, data: sel.value, hora: escolhida }); } catch (e) { r = null; }
      if (!viva()) { if (r && r.ok) carregarAgenda(true); return; }
      if (!r || !r.ok) {
        ocupado = false;
        sel.disabled = false;
        await carregarHoras(); // o horário pode ter sido ocupado: mostra a lista atual
        msgPop(msg, (r && r.erro) || 'Não consegui salvar. Nada foi alterado.', 'falha');
        return;
      }
      concluir('Horário alterado', (r.reserva.apelido || 'sem apelido') + ' · ' + quandoTexto(r.reserva.data, r.reserva.hora),
        r, previaTexto, avisar);
    }
    sem.onclick = () => executar(false);
    com.onclick = () => executar(true);
  }

  setInterval(() => { if (!document.hidden && !$('telaAgenda').hidden) carregarAgenda(false); }, 60000);

  // --- Configuração › Horários de atendimento ---
  // Tudo por textContent. Prévia e validação rodam a cada tecla; o servidor e o Codigo.gs
  // validam de novo (mesmos limites e mensagens) e respondem com o campo errado.

  // <horario> Funções puras (o teste roda este trecho isolado).
  const NOMES_DIA_HR = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
  const ORDEM_HR = [1, 2, 3, 4, 5, 6, 0]; // semana começando na segunda, como na barbearia
  const HHMM_HR = /^([01]\d|2[0-3]):[0-5]\d$/;
  const minutosHr = (h) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3, 5));

  /** [2,3,4,5,6] → "Terça a sábado"; [1,3,5] → "Segunda, quarta e sexta"; 7 dias → "Todos os dias". */
  function descreverDias(dias) {
    const marcados = ORDEM_HR.filter((d) => dias.indexOf(d) !== -1);
    if (marcados.length === 7) return 'Todos os dias';
    const partes = [];
    let i = 0;
    while (i < marcados.length) {
      let j = i;
      while (j + 1 < marcados.length && ORDEM_HR.indexOf(marcados[j + 1]) === ORDEM_HR.indexOf(marcados[j]) + 1) j++;
      if (j - i >= 2) partes.push(NOMES_DIA_HR[marcados[i]] + ' a ' + NOMES_DIA_HR[marcados[j]]);
      else for (let k = i; k <= j; k++) partes.push(NOMES_DIA_HR[marcados[k]]);
      i = j + 1;
    }
    const texto = partes.length > 1 ? partes.slice(0, -1).join(', ') + ' e ' + partes[partes.length - 1] : partes[0] || '';
    return texto.charAt(0).toUpperCase() + texto.slice(1);
  }

  /** Mesma conta de Agenda.gerarHorarios: um corte cabe se termina até o fim. */
  function vagasPorDia(c) {
    const inicio = minutosHr(c.inicio), fim = minutosHr(c.fim);
    let n = 0;
    for (let t = inicio; t + c.duracao <= fim; t += c.duracao + c.intervalo) n++;
    return n;
  }

  /** null se está tudo certo; senão { campo, erro } com a mesma mensagem do servidor. */
  function validarHorario(c) {
    if (!c.diasSemana.length) return { campo: 'diasSemana', erro: 'Marque ao menos um dia.' };
    if (!HHMM_HR.test(c.inicio)) return { campo: 'inicio', erro: 'Início inválido. Use HH:MM.' };
    if (!HHMM_HR.test(c.fim)) return { campo: 'fim', erro: 'Fim inválido. Use HH:MM.' };
    if (c.inicio >= c.fim) return { campo: 'fim', erro: 'O fim precisa ser depois do início.' };
    if (!Number.isInteger(c.duracao) || c.duracao < 5 || c.duracao > 240) return { campo: 'duracao', erro: 'Duração deve ser de 5 a 240 minutos.' };
    if (!Number.isInteger(c.intervalo) || c.intervalo < 0 || c.intervalo > 60) return { campo: 'intervalo', erro: 'Intervalo deve ser de 0 a 60 minutos.' };
    return null;
  }

  /** "Terça a sábado, das 09:00 às 18:00, cortes de 30 min, sem intervalo. 18 vagas por dia." */
  function previaHorario(c) {
    const erro = validarHorario(c);
    if (erro) return erro.erro;
    const vagas = vagasPorDia(c);
    return descreverDias(c.diasSemana) + ', das ' + c.inicio + ' às ' + c.fim + ', cortes de ' + c.duracao + ' min, ' +
      (c.intervalo ? 'intervalo de ' + c.intervalo + ' min' : 'sem intervalo') + '. ' +
      (vagas === 0 ? 'Nenhuma vaga por dia: o corte não cabe entre o início e o fim.' : vagas === 1 ? '1 vaga por dia.' : vagas + ' vagas por dia.');
  }
  // </horario>

  const CAMPOS_HR = ['barbeiroId', 'diasSemana', 'inicio', 'fim', 'duracao', 'intervalo'];
  const ENTRADA_HR = { barbeiroId: 'hrBarbeiro', inicio: 'hrInicio', fim: 'hrFim', duracao: 'hrDuracao', intervalo: 'hrIntervalo' };
  const caixasDia = () => Array.from(document.querySelectorAll('input[name="hrDia"]'));
  let equipeHr = [];
  let carregouHr = false;
  let salvandoHr = false;

  /** Número inteiro do campo, ou NaN (vazio, decimal ou texto). */
  function inteiroCampo(id) {
    const t = $(id).value.trim();
    return /^\d{1,4}$/.test(t) ? Number(t) : NaN;
  }

  function lerHorario() {
    return {
      barbeiroId: $('hrBarbeiro').value,
      diasSemana: caixasDia().filter((c) => c.checked).map((c) => Number(c.value)),
      inicio: $('hrInicio').value,
      fim: $('hrFim').value,
      duracao: inteiroCampo('hrDuracao'),
      intervalo: inteiroCampo('hrIntervalo'),
    };
  }

  /** Mostra (ou limpa, com erro vazio) a mensagem embaixo de um campo. */
  function erroCampoHr(campo, erro) {
    const p = $('hrErro-' + campo);
    if (p) { p.textContent = erro || ''; p.hidden = !erro; }
    const entrada = ENTRADA_HR[campo] ? $(ENTRADA_HR[campo]) : null;
    if (entrada) entrada.setAttribute('aria-invalid', erro ? 'true' : 'false');
  }

  function limparErrosHr() {
    CAMPOS_HR.forEach((c) => erroCampoHr(c, ''));
  }

  function atualizarPreviaHr() {
    const c = lerHorario();
    const erro = validarHorario(c);
    $('hrPrevia').textContent = previaHorario(c);
    $('hrPrevia').className = 'previa' + (erro ? ' vazia' : '');
    $('hrSalvar').disabled = salvandoHr || !c.barbeiroId;
  }

  function preencherHorario(id) {
    const b = equipeHr.find((x) => x.id === id) || equipeHr[0];
    if (!b) return;
    $('hrBarbeiro').value = b.id;
    caixasDia().forEach((cx) => { cx.checked = b.diasSemana.indexOf(Number(cx.value)) !== -1; });
    $('hrInicio').value = b.inicio;
    $('hrFim').value = b.fim;
    $('hrDuracao').value = String(b.duracao);
    $('hrIntervalo').value = String(b.intervalo);
    limparErrosHr();
    msgPop($('hrMsg'), '');
    atualizarPreviaHr();
  }

  async function carregarHorarios() {
    msgPop($('hrCarregando'), 'Carregando…');
    let r = null;
    try { r = await api('GET', '/api/config'); } catch (e) { r = null; }
    if (!r || !r.ok || !Array.isArray(r.barbeiros) || !r.barbeiros.length) {
      msgPop($('hrCarregando'), (r && r.erro) || 'Não consegui ler os horários agora.', 'falha');
      return;
    }
    carregouHr = true;
    const atual = $('hrBarbeiro').value;
    equipeHr = r.barbeiros.filter((b) => b && typeof b.id === 'string' && Array.isArray(b.diasSemana));
    const sel = $('hrBarbeiro');
    sel.textContent = '';
    equipeHr.forEach((b) => {
      const o = el('option', '', String(b.nome || b.id));
      o.value = b.id;
      sel.appendChild(o);
    });
    $('hrLinhaBarbeiro').hidden = equipeHr.length < 2; // um barbeiro só: sem seletor
    msgPop($('hrCarregando'), '');
    $('hrCarregando').hidden = true;
    $('formHorario').hidden = false;
    preencherHorario(atual);
  }

  $('hrBarbeiro').onchange = () => preencherHorario($('hrBarbeiro').value);
  $('formHorario').addEventListener('input', () => {
    limparErrosHr();
    msgPop($('hrMsg'), '');
    atualizarPreviaHr();
  });
  $('formHorario').onsubmit = async (e) => {
    e.preventDefault();
    if (salvandoHr) return;
    const c = lerHorario();
    const erro = validarHorario(c);
    limparErrosHr();
    if (erro) { erroCampoHr(erro.campo, erro.erro); msgPop($('hrMsg'), 'Confira o campo marcado.', 'falha'); return; }
    salvandoHr = true;
    atualizarPreviaHr();
    msgPop($('hrMsg'), 'Salvando…');
    let r = null;
    try { r = await api('POST', '/api/config/barbeiro', c); } catch (err) { r = null; }
    salvandoHr = false;
    if (r && r.ok && r.barbeiro) {
      equipeHr = equipeHr.map((b) => (b.id === r.barbeiro.id ? r.barbeiro : b));
      preencherHorario(r.barbeiro.id);
      msgPop($('hrMsg'), 'Horário salvo. As próximas conversas já usam esses horários.', 'certo');
      return;
    }
    if (r && r.campo && CAMPOS_HR.indexOf(r.campo) !== -1) erroCampoHr(r.campo, r.erro);
    msgPop($('hrMsg'), (r && r.erro) || 'Não consegui salvar. Tente de novo.', 'falha');
    atualizarPreviaHr();
  };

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
    else if (!carregouHr) carregarHorarios();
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
