# Nuvem (Supabase) da Dopira

Tudo pronto no repositório, **ainda não aplicado**: o conector Supabase do Diego só enxerga a organização "Defema", e o projeto tem de ficar na organização do dono (dopiradefumados@hotmail.com).

## O que tem aqui

- `migrations/20261210120000_dopira_inicial.sql`: tabelas `produtos`, `estoque`, `cupons`, `promocoes`, `ajustes` (Pix) e `pedidos` (itens em jsonb, pagamento, cupom, status), RLS e Realtime em `pedidos`. Produtos entram **sem preço**; cupons PRIMEIRACOMPRA (20%) e DOMINGO (5%).
  - Público (anon): só **insere** encomenda (status `novo`, sem `pago`/`taxa`) e lê catálogo ativo, cupons ativos e válidos, promoções vigentes e o Pix. Não lê pedidos, estoque nem `usos` dos cupons.
  - Dono: autenticado **e** cadastrado em `private.donos`. Qualquer outra conta criada não vê nada.
  - Testado num Postgres 16 local com os papéis do Supabase (anon lendo pedidos, mudando status, alterando preços: tudo recusado).
- `cadastrar-dono.sql`: libera a conta do dono depois que ele criar o login.
- `../admin/js/nuvem.js` + `nuvem-config.js` + `vendor/supabase.js` (supabase-js 2.45.4, MIT): login do dono em Ajustes, encomendas em tempo real, sincronização de preços/cupons/promoções/Pix/estoque/pedidos, cache local e fila sem internet. Com `nuvem-config.js` vazio, nada muda no app.
- `../js/nuvem-site.js`: cliente do site sem biblioteca (fetch na API REST): `DopiraNuvem.publico()` e `DopiraNuvem.enviarPedido(enc)`.

## Passos quando a organização do dono aparecer

1. Criar o projeto `dopira` em `sa-east-1` (plano grátis) na organização do dono.
2. Aplicar a migração; rodar `get_advisors` (security).
3. Pegar a URL e a chave **publishable** (`sb_publishable_…`) e preencher `admin/js/nuvem-config.js`.
4. Authentication › URL Configuration: Site URL `https://datoso.github.io/dopira-defumados/admin/`.
5. O dono abre o Sistema Dopira › Ajustes › Nuvem › **Criar conta do dono** (e-mail e senha dele) e confirma o e-mail.
6. Rodar `cadastrar-dono.sql` e desligar "Allow new users to sign up".
7. Site (precisa da pasta do PC, `_fonte/`):
   - `build.py`: embutir `js/nuvem-site.js` (como já faz com `pix.js`), precedido de
     `window.DOPIRA_NUVEM={url:'…',chave:'sb_publishable_…'};`
   - `src.html`, no lugar do `fetch('precos.json'…)`:
     ```js
     if (!TAB && window.DopiraNuvem && DopiraNuvem.ligada) {
       DopiraNuvem.publico().then(j => { const t = montarTab(j); if (t){ TAB = t; atualizarPrecos(); } });
     } else if (!TAB && location.protocol === 'https:') { /* fetch('precos.json') como está */ }
     ```
   - `src.html`, no fim de `registrarPedido()`, depois do `l.push({...})`:
     ```js
     if (window.DopiraNuvem) DopiraNuvem.enviarPedido(l[l.length - 1]);
     ```
   - Rodar `build.py`, testar e publicar.

## Regras da sincronização (Sistema Dopira)

- Primeira vez num aparelho: se a nuvem já tem preços ou Pix, a nuvem manda; senão, sobe o catálogo do aparelho.
- Depois: o que mudar no aparelho sobe; se nada mudou nele, traz o que mudou na nuvem.
- Pedido excluído no app sai da nuvem. "Apagar todos os dados" só limpa o aparelho: os pedidos da nuvem voltam na próxima sincronização.
- Pedidos de exemplo nunca sobem.
