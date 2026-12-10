/* =====================================================================
   do'Pira Defumados · site ⇄ nuvem (Supabase), sem biblioteca externa.
   - DopiraNuvem.publico(): lê preços, promoções, cupons ativos e Pix
     no mesmo formato do precos.json (serve direto em montarTab).
     Guarda a última leitura no localStorage para funcionar sem internet.
   - DopiraNuvem.enviarPedido(enc): grava a encomenda (o mesmo objeto que
     registrarPedido() guarda em 'dopira-pedidos-site'). O público só
     consegue INSERIR; não lê pedidos. Reenvio da mesma encomenda não duplica.
     Sem internet, fica numa fila e sobe quando a conexão voltar.
   Endereço e chave publishable vêm de window.DOPIRA_NUVEM (vazio = desligado).
   ===================================================================== */
(function () {
'use strict';
const CFG = window.DOPIRA_NUVEM || {};
const ligada = !!(CFG.url && CFG.chave);
const CACHE = 'dopira-nuvem-publico', FILA = 'dopira-nuvem-fila';
const ler = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
const gravar = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
const H = () => ({ apikey: CFG.chave, Authorization: 'Bearer ' + CFG.chave, 'Content-Type': 'application/json' });
const rest = (caminho, op = {}) => fetch(CFG.url.replace(/\/$/, '') + '/rest/v1/' + caminho, { ...op, headers: { ...H(), ...(op.headers || {}) } });
const n = v => (v === null || v === undefined ? null : Number(v));

async function lerTabela(t, colunas, extra = '') {
  const r = await rest(`${t}?select=${colunas}${extra}`);
  if (!r.ok) throw new Error(`${t}: ${r.status}`);
  return r.json();
}
/** Formato igual ao precos.json gerado pelo Sistema Dopira. */
async function publico() {
  if (!ligada) return null;
  try {
    const [pr, pm, cu, aj] = await Promise.all([
      lerTabela('produtos', 'id,nome,venda,preco,desconto,peso_medio,peso_aprox,ativo', '&order=ordem'),
      lerTabela('promocoes', 'nome,desconto,produtos,inicio,fim,ativo'),
      lerTabela('cupons', 'codigo,tipo,valor,minimo,validade,primeira_compra,antecedencia,ativo,descricao'),
      lerTabela('ajustes', 'pix_chave,pix_nome,pix_cidade')
    ]);
    const a = aj[0];
    const j = {
      gerado: new Date().toISOString(), origem: 'nuvem',
      produtos: pr.map(p => ({ id: p.id, nome: p.nome, venda: p.venda, preco: n(p.preco), desconto: Number(p.desconto) || 0, pesoMedio: n(p.peso_medio), pesoAprox: n(p.peso_aprox), ativo: p.ativo })),
      promocoes: pm.map(p => ({ nome: p.nome, desconto: Number(p.desconto), produtos: p.produtos || [], inicio: p.inicio || '', fim: p.fim || '', ativo: true })),
      cupons: cu.map(c => ({ codigo: c.codigo, tipo: c.tipo, valor: Number(c.valor), minimo: Number(c.minimo) || 0, validade: c.validade || '', primeiraCompra: c.primeira_compra, antecedencia: c.antecedencia || 0, ativo: true, descricao: c.descricao })),
      pix: a && a.pix_chave && a.pix_nome ? { chave: a.pix_chave, nome: a.pix_nome, cidade: a.pix_cidade } : null
    };
    gravar(CACHE, j);
    return j;
  } catch (e) {
    return ler(CACHE);   // sem internet: última leitura
  }
}

function linha(enc) {
  const itens = Object.entries(enc.itens || {}).filter(([, q]) => Number(q) > 0).map(([prod, q]) => ({ prod, qtd: Number(q) }));
  const troco = String(enc.troco || '').replace(/[^\d,.]/g, '').replace(/\.(?=\d{3})/g, '').replace(',', '.');
  return {
    envio_id: String(enc.id || '').slice(0, 40) || null,
    cliente: String(enc.nome || '').slice(0, 120), telefone: String(enc.telefone || '').slice(0, 30),
    domingo: enc.domingo || null, modo: enc.modo === 'Retirada' ? 'Retirada' : 'Entrega',
    endereco: String(enc.endereco || '').slice(0, 300), referencia: String(enc.referencia || '').slice(0, 300), obs: String(enc.obs || '').slice(0, 1000),
    itens, cupom: String(enc.cupom || '').slice(0, 30),
    pagamento: ['Pix', 'Dinheiro', 'Cartão'].includes(enc.pagamento) ? enc.pagamento : '',
    troco_para: enc.pagamento === 'Dinheiro' && Number(troco) > 0 ? Number(troco) : null
  };
}
async function subir(l) {
  const r = await rest('pedidos', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(l) });
  if (r.ok || r.status === 409) return true;   // 409 = essa encomenda já estava lá
  if (r.status >= 400 && r.status < 500) { try { console.warn('Encomenda recusada pela nuvem', r.status, await r.text()); } catch (e) {} return true; }   // não adianta tentar de novo
  return false;
}
async function esvaziarFila() {
  const fila = ler(FILA) || [];
  if (!fila.length || !navigator.onLine) return;
  const resta = [];
  for (const l of fila) { try { if (!(await subir(l))) resta.push(l); } catch (e) { resta.push(l); } }
  gravar(FILA, resta);
}
/** Grava a encomenda na nuvem. Não bloqueia o WhatsApp: sempre resolve. */
async function enviarPedido(enc) {
  if (!ligada || !enc) return false;
  const l = linha(enc);
  if (!l.itens.length) return false;
  try { if (await subir(l)) return true; } catch (e) {}
  const fila = (ler(FILA) || []).filter(x => x.envio_id !== l.envio_id); fila.push(l); gravar(FILA, fila.slice(-20));
  return false;
}
if (ligada) {
  window.addEventListener('online', esvaziarFila);
  setTimeout(esvaziarFila, 1500);
}
window.DopiraNuvem = { ligada, publico, enviarPedido };
})();
