/*
 * api.js — conversa com a planilha do Google. Usado pela página do cliente e pela do barbeiro.
 * Usa GET com os dados na URL: o Apps Script responde POST com um redirecionamento
 * que o navegador bloqueia quando a página é aberta direto do computador (file://).
 */
var Api = {
  configurado: typeof URL_PLANILHA === 'string' && URL_PLANILHA.trim() !== '',

  chamar: function (dados) {
    if (!Api.configurado) return Promise.resolve({ ok: false, conexao: true, erro: 'Falta colar a URL da planilha no config.js.' });
    var q = Object.keys(dados).map(function (k) {
      var v = typeof dados[k] === 'object' ? JSON.stringify(dados[k]) : dados[k];
      return encodeURIComponent(k) + '=' + encodeURIComponent(v == null ? '' : v);
    }).join('&');
    // A planilha pode levar alguns segundos para "acordar"; após 30 s desistimos com aviso.
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl && setTimeout(function () { ctrl.abort(); }, 30000);
    return fetch(URL_PLANILHA + (URL_PLANILHA.indexOf('?') === -1 ? '?' : '&') + q, { signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) { return r.text(); })
      .then(function (t) {
        try { return JSON.parse(t); }
        catch (e) { return { ok: false, conexao: true, erro: 'A planilha respondeu algo inesperado. Confira se a implantação está como "Qualquer pessoa".' }; }
      })
      .catch(function (e) {
        return { ok: false, conexao: true, erro: e && e.name === 'AbortError' ? 'A agenda demorou demais para responder.' : 'Não conseguimos falar com a agenda agora.' };
      })
      .finally(function () { if (timer) clearTimeout(timer); });
  }
};
