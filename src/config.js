/*
 * config.js — tudo que o bot precisa saber sobre o mundo, em um lugar só (.env).
 *
 * Lê o .env com um leitor próprio (sem dependência) e permite que o painel
 * reescreva UMA linha dele: BOT_NUMERO. Nenhuma outra chave pode ser gravada
 * pela rede.
 *
 * Variáveis de ambiente do processo têm prioridade sobre o arquivo.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const RAIZ = path.resolve(__dirname, '..');
const ARQUIVO_ENV = path.join(RAIZ, '.env');

const HOSTS_LOCAIS = new Set(['127.0.0.1', '::1', 'localhost']);
const TAMANHO_MINIMO_TOKEN = 32;

/** Só estas chaves podem ser regravadas pelo painel, e só neste formato. */
const EDITAVEIS = {
  BOT_NUMERO: /^\d{12,13}$/,
};

class ErroConfig extends Error {}

/** Lê "CHAVE=valor" linha a linha. Aspas externas são removidas. */
function lerArquivoEnv(arquivo) {
  let texto = '';
  try {
    texto = fs.readFileSync(arquivo, 'utf8');
  } catch (e) {
    return {};
  }
  const saida = {};
  for (const linha of texto.split(/\r?\n/)) {
    const m = linha.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1);
    saida[m[1]] = v;
  }
  return saida;
}

/** Só os dígitos do número nacional: aceita "(11) 98765-4321", "+55 11 9..." etc. */
function limparNumero(valor) {
  let d = String(valor || '').replace(/\D/g, '');
  if (d.length > 11 && d.startsWith('55')) d = d.slice(2);
  return d;
}

/** "5511987654321" a partir de qualquer formato. Vazio se não parecer telefone BR. */
function numeroComPais(valor) {
  const d = limparNumero(valor);
  return d.length === 10 || d.length === 11 ? '55' + d : '';
}

function ehHostLocal(host) {
  const h = String(host || '').trim().toLowerCase();
  return HOSTS_LOCAIS.has(h) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

function ler(opcoes = {}) {
  const arquivo = opcoes.arquivo || ARQUIVO_ENV;
  const doArquivo = lerArquivoEnv(arquivo);
  const ambiente = opcoes.ambiente || process.env;
  const env = (chave, padrao = '') => {
    const v = ambiente[chave] !== undefined ? ambiente[chave] : doArquivo[chave];
    return v === undefined || v === null || String(v).trim() === '' ? padrao : String(v).trim();
  };
  const pastaDados = opcoes.pastaDados || path.join(RAIZ, 'dados');

  return {
    arquivoEnv: arquivo,
    botNumero: numeroComPais(env('BOT_NUMERO')),
    botNumeroBruto: env('BOT_NUMERO'),
    urlPlanilha: env('URL_PLANILHA'),
    chaveBot: env('CHAVE_BOT'),
    painelHost: env('PAINEL_HOST', '127.0.0.1'),
    painelPorta: Number(env('PAINEL_PORTA', '3000')),
    painelExporRede: env('PAINEL_EXPOR_REDE', 'nao').toLowerCase() === 'sim',
    painelToken: env('PAINEL_TOKEN'),
    pausaHumanaMinutos: Number(env('PAUSA_HUMANA_MINUTOS', '45')),
    nomePainel: env('NOME_PAINEL', 'Marca Aí Bot').slice(0, 60),
    pastaDados,
    pastaSessao: path.join(pastaDados, 'sessao'),
  };
}

/** Lista de problemas que impedem o bot de subir com segurança. */
function problemas(cfg) {
  const p = [];
  if (!Number.isInteger(cfg.painelPorta) || cfg.painelPorta < 1 || cfg.painelPorta > 65535) {
    p.push('PAINEL_PORTA inválida (use um número entre 1 e 65535).');
  }
  if (!ehHostLocal(cfg.painelHost)) {
    if (!cfg.painelExporRede) {
      p.push(
        'PAINEL_HOST=' + cfg.painelHost + ' expõe o painel na rede. Para isso é preciso ' +
          'PAINEL_EXPOR_REDE=sim e um PAINEL_TOKEN com pelo menos ' + TAMANHO_MINIMO_TOKEN + ' caracteres.'
      );
    } else if (String(cfg.painelToken || '').length < TAMANHO_MINIMO_TOKEN) {
      p.push('Painel exposto na rede exige PAINEL_TOKEN com pelo menos ' + TAMANHO_MINIMO_TOKEN + ' caracteres.');
    }
  }
  if (cfg.painelToken && cfg.painelToken.length < TAMANHO_MINIMO_TOKEN) {
    p.push('PAINEL_TOKEN curto demais (mínimo ' + TAMANHO_MINIMO_TOKEN + ' caracteres).');
  }
  if (cfg.urlPlanilha) {
    let u = null;
    try {
      u = new URL(cfg.urlPlanilha);
    } catch (e) {
      p.push('URL_PLANILHA não é uma URL válida.');
    }
    if (u && u.protocol !== 'https:' && !(u.protocol === 'http:' && ehHostLocal(u.hostname.replace(/^\[|\]$/g, '')))) {
      p.push('URL_PLANILHA precisa ser https:// (http só para planilha falsa local).');
    }
    if (u && (u.username || u.password || u.search)) {
      p.push('URL_PLANILHA não pode ter usuário, senha nem parâmetros (?...). Use só a URL /exec.');
    }
  }
  if (cfg.botNumeroBruto && !cfg.botNumero) {
    p.push('BOT_NUMERO inválido. Use 55 + DDD + número, ex.: 5511987654321.');
  }
  if (!Number.isFinite(cfg.pausaHumanaMinutos) || cfg.pausaHumanaMinutos < 0 || cfg.pausaHumanaMinutos > 1440) {
    p.push('PAUSA_HUMANA_MINUTOS deve ficar entre 0 e 1440.');
  }
  return p;
}

/**
 * Grava UMA chave permitida no .env, preservando comentários e ordem.
 * Escrita atômica (arquivo temporário + rename) e permissão 600 quando o
 * sistema suporta.
 */
function salvarEnv(chave, valor, arquivo = ARQUIVO_ENV) {
  const formato = EDITAVEIS[chave];
  if (!formato) throw new ErroConfig('Chave não editável: ' + chave);
  const v = String(valor);
  if (!formato.test(v)) throw new ErroConfig('Valor inválido para ' + chave);

  let texto = '';
  try {
    texto = fs.readFileSync(arquivo, 'utf8');
  } catch (e) {
    texto = '';
  }
  const linhas = texto === '' ? [] : texto.split(/\r?\n/);
  const alvo = new RegExp('^\\s*' + chave + '\\s*=');
  let achou = false;
  const novas = linhas.map((l) => {
    if (alvo.test(l)) {
      achou = true;
      return chave + '=' + v;
    }
    return l;
  });
  if (!achou) novas.push(chave + '=' + v);

  const tmp = arquivo + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, novas.join('\n').replace(/\n*$/, '\n'), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, arquivo);
  try {
    fs.chmodSync(arquivo, 0o600);
  } catch (e) {
    /* Windows: permissões vêm da pasta do usuário */
  }
}

module.exports = {
  RAIZ,
  ARQUIVO_ENV,
  TAMANHO_MINIMO_TOKEN,
  ErroConfig,
  ler,
  problemas,
  salvarEnv,
  lerArquivoEnv,
  limparNumero,
  numeroComPais,
  ehHostLocal,
};
