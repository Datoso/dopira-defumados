/* =====================================================================
   Sistema Dopira · nuvem (Supabase)
   - Login do dono (e-mail e senha do próprio dono).
   - Recebe as encomendas do site na hora (Realtime) e de tempos em tempos.
   - Envia para a nuvem: preços, promoções, cupons, Pix, estoque e as
     mudanças nos pedidos (status, pago, itens, pedidos feitos à mão).
   - Sem internet, tudo continua no localStorage; ao voltar, sincroniza.
   Se DOPIRA_NUVEM.url estiver vazio, este módulo não faz nada.
   ===================================================================== */
(function () {
'use strict';
const CFG = window.DOPIRA_NUVEM || {};
const configurada = !!(CFG.url && CFG.chave && window.supabase && window.supabase.createClient);
let sb = null, sessao = null, canal = null, estadoNuvem = configurada ? 'saiu' : 'desligada', ultimoErro = '';
let timer = null, rodando = false, deNovo = false, salvandoAqui = false;
const ouvintes = [];
const avisar = () => ouvintes.forEach(f => { try { f(); } catch (e) {} });
const setEstado = (s, erro = '') => { estadoNuvem = s; ultimoErro = erro; avisar(); };

if (configurada) {
  sb = window.supabase.createClient(CFG.url, CFG.chave, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'dopira-nuvem-sessao' }
  });
}

/* ---------- marcadores guardados junto do estado do app ---------- */
const meta = () => { const e = D.estado; if (!e.nuvem || typeof e.nuvem !== 'object') e.nuvem = {}; if (!Array.isArray(e.nuvem.ids)) e.nuvem.ids = []; return e.nuvem; };
function salvarLocal() { salvandoAqui = true; try { D.salvar(); } finally { salvandoAqui = false; } }
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));
const nz = v => (v === undefined || v === '' ? null : v);

/* ---------- catálogo: local ⇄ nuvem ---------- */
function catalogoLocal() {
  const e = D.estado;
  return {
    produtos: e.produtos.map((p, i) => ({ id: p.id, nome: p.nome, venda: p.venda, preco: nz(p.preco), desconto: Number(p.desconto) || 0,
      peso_medio: p.pesoMedio > 0 ? p.pesoMedio : null, peso_aprox: p.pesoAprox > 0 ? p.pesoAprox : null, ativo: p.ativo !== false, ordem: i + 1 })),
    estoque: e.produtos.map(p => ({ produto_id: p.id, estoque: Number(p.estoque) || 0, estoque_min: Number(p.estoqueMin) || 0 })),
    cupons: e.cupons.map(c => ({ codigo: c.codigo, tipo: c.tipo, valor: Number(c.valor) || 0, minimo: Number(c.minimo) || 0, validade: c.validade || null,
      primeira_compra: !!c.primeiraCompra, antecedencia: Number(c.antecedencia) || 0, ativo: c.ativo !== false, descricao: c.descricao || '', usos: Number(c.usos) || 0 })),
    promocoes: e.promocoes.map(p => ({ id: String(p.id || D.novoId('pr')).slice(0, 40), nome: p.nome, desconto: Number(p.desconto) || 0, produtos: p.produtos || [],
      inicio: p.inicio || null, fim: p.fim || null, ativo: p.ativo !== false })),
    ajustes: { id: 1, pix_chave: e.pix.chave || '', pix_tipo: e.pix.tipo || 'celular', pix_nome: e.pix.nome || '', pix_cidade: e.pix.cidade || 'Pirapozinho' }
  };
}
const assinCat = () => JSON.stringify(catalogoLocal());

async function lerCatalogoNuvem() {
  const [pr, es, cu, po, aj] = await Promise.all([
    sb.from('produtos').select('*').order('ordem'), sb.from('estoque').select('*'), sb.from('cupons').select('*'),
    sb.from('promocoes').select('*'), sb.from('ajustes').select('*').eq('id', 1).maybeSingle()
  ]);
  for (const r of [pr, es, cu, po, aj]) if (r.error) throw r.error;
  return { produtos: pr.data, estoque: es.data, cupons: cu.data, promocoes: po.data, ajustes: aj.data };
}
const numOuNull = v => (v === null || v === undefined ? null : Number(v));
function aplicarCatalogo(n) {
  const e = D.estado, est = new Map(n.estoque.map(x => [x.produto_id, x]));
  const antigos = new Map(e.produtos.map(p => [p.id, p]));
  e.produtos = n.produtos.map(x => {
    const a = antigos.get(x.id) || {}, s = est.get(x.id);
    return D.produtoBase({ ...a, id: x.id, nome: x.nome, venda: x.venda, preco: numOuNull(x.preco), desconto: Number(x.desconto) || 0,
      pesoMedio: numOuNull(x.peso_medio), pesoAprox: numOuNull(x.peso_aprox), ativo: x.ativo,
      estoque: s ? Number(s.estoque) : (a.estoque || 0), estoqueMin: s ? Number(s.estoque_min) : (a.estoqueMin || 0) });
  });
  const cAnt = new Map(e.cupons.map(c => [c.codigo, c]));
  e.cupons = n.cupons.map(x => ({ ...(cAnt.get(x.codigo) || { id: D.novoId('c') }), codigo: x.codigo, tipo: x.tipo, valor: Number(x.valor), minimo: Number(x.minimo),
    validade: x.validade || '', primeiraCompra: x.primeira_compra, antecedencia: x.antecedencia, ativo: x.ativo, descricao: x.descricao, usos: x.usos }));
  e.promocoes = n.promocoes.map(x => ({ id: x.id, nome: x.nome, desconto: Number(x.desconto), produtos: x.produtos || [], inicio: x.inicio || '', fim: x.fim || '', ativo: x.ativo }));
  if (n.ajustes) e.pix = { chave: n.ajustes.pix_chave, tipo: n.ajustes.pix_tipo, nome: n.ajustes.pix_nome, cidade: n.ajustes.pix_cidade };
}
async function enviarCatalogo(c, nuvem) {
  const chk = r => { if (r.error) throw r.error; };
  chk(await sb.from('produtos').upsert(c.produtos, { onConflict: 'id' }));
  chk(await sb.from('estoque').upsert(c.estoque, { onConflict: 'produto_id' }));
  chk(await sb.from('cupons').upsert(c.cupons, { onConflict: 'codigo' }));
  chk(await sb.from('promocoes').upsert(c.promocoes, { onConflict: 'id' }));
  chk(await sb.from('ajustes').upsert(c.ajustes, { onConflict: 'id' }));
  // o que foi apagado aqui sai da nuvem também (produtos não: pedidos antigos dependem deles)
  const fora = (lista, chave, locais) => lista.map(x => x[chave]).filter(k => !locais.includes(k));
  const cFora = fora(nuvem.cupons, 'codigo', c.cupons.map(x => x.codigo));
  if (cFora.length) chk(await sb.from('cupons').delete().in('codigo', cFora));
  const pFora = fora(nuvem.promocoes, 'id', c.promocoes.map(x => x.id));
  if (pFora.length) chk(await sb.from('promocoes').delete().in('id', pFora));
}
const nuvemTemDados = n => n.produtos.some(p => p.preco !== null) || (n.ajustes && n.ajustes.pix_chave) || n.promocoes.length > 0;

async function sincronizarCatalogo() {
  const m = meta(), local = catalogoLocal(), atual = JSON.stringify(local);
  const n = await lerCatalogoNuvem();
  const primeira = m.catAssin === undefined || m.catAssin === null;
  // primeira vez neste aparelho: se a nuvem já tem preços, ela manda; senão, sobe o que está aqui
  const subir = primeira ? !nuvemTemDados(n) : m.catAssin !== atual;
  if (subir) { await enviarCatalogo(local, n); m.catAssin = atual; }
  else if (assinCat() === atual) { aplicarCatalogo(n); m.catAssin = assinCat(); }   // traz o que mudou em outro aparelho (se nada mudou aqui durante a leitura)
}

/* ---------- pedidos ---------- */
const STATUS_OK = ['novo', 'confirmado', 'pronto', 'entregue', 'cancelado'];
function payloadPedido(p) {
  return {
    id: p.nuvemId, origem: p.origem === 'site' ? 'site' : 'manual', criado: p.criado,
    cliente: String(p.cliente || '').slice(0, 120), telefone: String(p.telefone || '').slice(0, 30), domingo: p.domingo || null,
    modo: p.modo === 'Retirada' ? 'Retirada' : 'Entrega', endereco: String(p.endereco || '').slice(0, 300), referencia: String(p.referencia || '').slice(0, 300),
    obs: String(p.obs || '').slice(0, 1000),
    itens: p.itens.map(it => ({ prod: it.prod, qtd: Number(it.qtd) || 0, ...(it.peso > 0 ? { peso: it.peso } : {}), ...(it.preco !== undefined && it.preco !== null ? { preco: it.preco } : {}) })),
    cupom: String(p.cupom || '').slice(0, 30), pagamento: D.PAGAMENTOS.includes(p.pagamento) ? p.pagamento : '',
    troco_para: p.trocoPara > 0 ? p.trocoPara : null, taxa: Math.max(0, Number(p.taxa) || 0),
    status: STATUS_OK.includes(p.status) ? p.status : 'novo', pago: !!p.pago
  };
}
const assinPed = p => { const x = payloadPedido(p); delete x.id; return JSON.stringify(x); };
const enviavel = p => p.origem !== 'exemplo' && Array.isArray(p.itens) && p.itens.length > 0;

/** Converte uma linha da nuvem nos campos do pedido local. */
function camposDaNuvem(r) {
  const itens = [], fora = [];
  (Array.isArray(r.itens) ? r.itens : []).forEach(it => {
    if (!it || typeof it !== 'object') return;
    const q = Number(it.qtd) || 0; if (!(q > 0)) return;
    if (D.produto(it.prod)) itens.push({ prod: it.prod, qtd: q, ...(Number(it.peso) > 0 ? { peso: Number(it.peso) } : {}), ...(it.preco !== undefined && it.preco !== null ? { preco: Number(it.preco) } : {}) });
    else fora.push(`${q}x ${String(it.prod || '?').slice(0, 40)}`);
  });
  let obs = r.obs || '';
  if (fora.length && !obs.includes('Itens fora do catálogo')) obs = `${obs ? obs + ' · ' : ''}Itens fora do catálogo: ${fora.join(', ')}`;
  return { cliente: r.cliente, telefone: r.telefone, domingo: r.domingo || D.proximoDomingo(), modo: r.modo, endereco: r.endereco, referencia: r.referencia,
    obs, itens, cupom: r.cupom, pagamento: r.pagamento, trocoPara: numOuNull(r.troco_para), taxa: Number(r.taxa) || 0, pago: !!r.pago };
}

async function sincronizarPedidos() {
  const m = meta(), e = D.estado;
  const { data: linhas, error } = await sb.from('pedidos').select('*').order('criado', { ascending: false }).limit(1000);
  if (error) throw error;
  const porId = new Map(e.pedidos.filter(p => p.nuvemId).map(p => [p.nuvemId, p]));
  let novos = 0;
  const apagarNaNuvem = [];
  for (const r of linhas) {
    let p = porId.get(r.id);
    if (!p && r.envio_id) {   // a mesma encomenda pode ter chegado antes pelo localStorage deste aparelho
      p = e.pedidos.find(x => !x.nuvemId && x.envioId === r.envio_id);
      if (p) { p.nuvemId = r.id; porId.set(r.id, p); }
    }
    if (!p) {
      if (m.ids.includes(r.id)) { apagarNaNuvem.push(r.id); continue; }   // foi excluído aqui
      const c = camposDaNuvem(r);
      p = D.novoPedido({ origem: r.origem === 'manual' ? 'manual' : 'site', criado: r.criado, envioId: r.envio_id || undefined, nuvemId: r.id, ...c });
      if (r.status !== 'novo') D.mudarStatus(p, r.status);
      if (r.envio_id && !e.importados.includes(r.envio_id)) e.importados.push(r.envio_id);
      p.nuvemAssin = assinPed(p); p.nuvemAtualizado = r.atualizado;
      if (r.origem === 'site' && r.status === 'novo') novos++;
    } else {
      const mudouAqui = p.nuvemAssin !== assinPed(p);
      const mudouLa = r.atualizado !== p.nuvemAtualizado;
      if (mudouLa && !mudouAqui) {   // mudou em outro aparelho: traz
        Object.assign(p, camposDaNuvem(r));
        if (p.status !== r.status) D.mudarStatus(p, r.status);
        p.nuvemAssin = assinPed(p); p.nuvemAtualizado = r.atualizado;
      }
    }
    if (!m.ids.includes(r.id)) m.ids.push(r.id);
  }
  if (apagarNaNuvem.length) {
    const { error: er } = await sb.from('pedidos').delete().in('id', apagarNaNuvem);
    if (er) throw er;
    m.ids = m.ids.filter(id => !apagarNaNuvem.includes(id));
  }
  // sobe o que mudou aqui (e pedidos feitos à mão que ainda não estão na nuvem)
  const subir = e.pedidos.filter(p => enviavel(p) && (!p.nuvemId || p.nuvemAssin !== assinPed(p)));
  if (subir.length) {
    subir.forEach(p => { if (!p.nuvemId) p.nuvemId = uuid(); });
    const fotos = subir.map(assinPed);   // o que foi enviado (mudanças feitas durante o envio sobem na próxima vez)
    const { data: volta, error: er } = await sb.from('pedidos').upsert(subir.map(payloadPedido), { onConflict: 'id' }).select('id, atualizado');
    if (er) throw er;
    const t = new Map((volta || []).map(x => [x.id, x.atualizado]));
    subir.forEach((p, i) => { p.nuvemAssin = fotos[i]; if (t.has(p.nuvemId)) p.nuvemAtualizado = t.get(p.nuvemId); if (!m.ids.includes(p.nuvemId)) m.ids.push(p.nuvemId); });
  }
  return novos;
}

/* ---------- ciclo de sincronização ---------- */
async function sincronizar() {
  if (!sb || !sessao) return;
  if (!navigator.onLine) { setEstado('offline'); return; }
  if (rodando) { deNovo = true; return; }
  rodando = true; setEstado('sincronizando');
  try {
    await sincronizarCatalogo();
    const novos = await sincronizarPedidos();
    meta().sinc = new Date().toISOString();
    salvarLocal();
    setEstado('ok');
    if (novos) UI.toast(novos === 1 ? 'Nova encomenda do site' : `${novos} encomendas novas do site`);
    if (window.App) App.redesenhar();
  } catch (er) {
    let msg = er && (er.message || er.error_description) || String(er);
    if (er && (er.code === '42501' || /row-level security/i.test(msg))) msg = 'Esta conta ainda não foi liberada como dono do Sistema Dopira.';
    else if (/fetch|network/i.test(msg)) msg = 'Sem conexão com a nuvem.';
    setEstado(navigator.onLine ? 'erro' : 'offline', msg);
  } finally {
    rodando = false;
    if (deNovo) { deNovo = false; agendar(500); }
  }
}
function agendar(ms = 2000) { if (!sessao) return; clearTimeout(timer); timer = setTimeout(sincronizar, ms); }

function ligarRealtime() {
  if (!sb || canal) return;
  canal = sb.channel('pedidos-dono')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'pedidos' }, () => agendar(300))
    .subscribe();
}
function desligarRealtime() { if (canal) { sb.removeChannel(canal); canal = null; } }

/* ---------- login ---------- */
async function entrar(email, senha) {
  const { data, error } = await sb.auth.signInWithPassword({ email, password: senha });
  if (error) throw error;
  return data;
}
async function criarConta(email, senha) {
  const { data, error } = await sb.auth.signUp({ email, password: senha, options: { emailRedirectTo: location.href.split('#')[0] } });
  if (error) throw error;
  return { confirmar: !data.session };
}
async function sair() { desligarRealtime(); await sb.auth.signOut(); }
async function trocarSenha(email) {
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.href.split('#')[0] });
  if (error) throw error;
}

if (sb) {
  sb.auth.onAuthStateChange((ev, s) => {
    const antes = !!sessao; sessao = s;
    if (s) { ligarRealtime(); if (!antes) agendar(100); else avisar(); }
    else { desligarRealtime(); setEstado('saiu'); }
  });
  D.aoMudar(() => { if (!salvandoAqui) agendar(2000); });
  window.addEventListener('online', () => agendar(300));
  window.addEventListener('offline', () => setEstado('offline'));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) agendar(300); });
  setInterval(() => { if (!document.hidden) agendar(0); }, 120000);   // reserva, caso o Realtime caia
}

window.Nuvem = {
  configurada, entrar, criarConta, sair, trocarSenha, sincronizar: () => sincronizar(),
  get estado() { return estadoNuvem; }, get erro() { return ultimoErro; },
  get email() { return sessao && sessao.user ? sessao.user.email : ''; },
  get ultima() { return D.estado.nuvem && D.estado.nuvem.sinc || ''; },
  aoMudar: f => ouvintes.push(f)
};
})();
