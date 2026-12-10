-- =====================================================================
-- Dopira Defumados · banco inicial (Supabase)
-- Público (anon): só INSERE encomenda e LÊ catálogo, promoções, cupons
-- ativos e o Pix. Nunca lê pedidos.
-- Dono (autenticado E cadastrado em private.donos): lê e edita tudo.
-- Sem preços nem dados inventados: produtos entram com preço nulo.
-- =====================================================================

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- ---------- quem é dono ----------
create table if not exists private.donos (
  user_id uuid primary key references auth.users (id) on delete cascade,
  criado timestamptz not null default now()
);

create or replace function private.e_dono()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from private.donos where user_id = (select auth.uid()));
$$;
revoke execute on function private.e_dono() from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.e_dono() to authenticated;

-- atualiza a coluna "atualizado"
create or replace function private.tocar()
returns trigger language plpgsql set search_path = '' as $$
begin new.atualizado := now(); return new; end $$;

-- ---------- produtos (preços públicos) ----------
create table if not exists public.produtos (
  id          text primary key check (id ~ '^[a-z0-9-]{1,40}$'),
  nome        text not null check (char_length(nome) between 1 and 80),
  venda       text not null default 'kg' check (venda in ('kg', 'un')),
  preco       numeric(10,2) check (preco is null or preco >= 0),   -- R$ por kg ou por unidade; null = sob consulta
  desconto    numeric(5,2) not null default 0 check (desconto between 0 and 100),
  peso_medio  numeric(8,3) check (peso_medio is null or peso_medio > 0),  -- kg por peça (venda kg)
  peso_aprox  numeric(8,3) check (peso_aprox is null or peso_aprox > 0),  -- kg por unidade (venda un)
  ativo       boolean not null default true,
  ordem       int not null default 0,
  atualizado  timestamptz not null default now()
);
create trigger produtos_tocar before update on public.produtos for each row execute function private.tocar();

-- estoque fica fora da tabela pública
create table if not exists public.estoque (
  produto_id  text primary key references public.produtos (id) on delete cascade,
  estoque     numeric(10,3) not null default 0,
  estoque_min numeric(10,3) not null default 0,
  atualizado  timestamptz not null default now()
);
create trigger estoque_tocar before update on public.estoque for each row execute function private.tocar();

-- ---------- cupons ----------
create table if not exists public.cupons (
  codigo          text primary key check (codigo ~ '^[A-Z0-9_-]{2,30}$'),
  tipo            text not null default '%' check (tipo in ('%', 'R$')),
  valor           numeric(10,2) not null check (valor >= 0),
  minimo          numeric(10,2) not null default 0 check (minimo >= 0),
  validade        date,
  primeira_compra boolean not null default false,
  antecedencia    int not null default 0 check (antecedencia between 0 and 60),
  ativo           boolean not null default true,
  descricao       text not null default '' check (char_length(descricao) <= 200),
  usos            int not null default 0,
  atualizado      timestamptz not null default now(),
  check (tipo <> '%' or valor <= 100)
);
create trigger cupons_tocar before update on public.cupons for each row execute function private.tocar();

-- ---------- promoções ----------
create table if not exists public.promocoes (
  id         text primary key check (char_length(id) between 1 and 40),
  nome       text not null check (char_length(nome) between 1 and 80),
  desconto   numeric(5,2) not null check (desconto between 0 and 100),
  produtos   text[] not null default '{}',     -- vazio = todos
  inicio     date,
  fim        date,
  ativo      boolean not null default true,
  atualizado timestamptz not null default now()
);
create trigger promocoes_tocar before update on public.promocoes for each row execute function private.tocar();

-- ---------- ajustes públicos (Pix) · uma linha só ----------
create table if not exists public.ajustes (
  id         smallint primary key default 1 check (id = 1),
  pix_chave  text not null default '' check (char_length(pix_chave) <= 77),
  pix_tipo   text not null default 'celular',
  pix_nome   text not null default '' check (char_length(pix_nome) <= 25),
  pix_cidade text not null default 'Pirapozinho' check (char_length(pix_cidade) <= 15),
  atualizado timestamptz not null default now()
);
create trigger ajustes_tocar before update on public.ajustes for each row execute function private.tocar();
insert into public.ajustes (id) values (1) on conflict do nothing;

-- ---------- pedidos ----------
create table if not exists public.pedidos (
  id          uuid primary key default gen_random_uuid(),
  num         bigint generated always as identity unique,
  envio_id    text unique check (envio_id is null or char_length(envio_id) <= 40),  -- id gerado pelo site (evita duplicar no reenvio)
  criado      timestamptz not null default now(),
  origem      text not null default 'site' check (origem in ('site', 'manual')),
  cliente     text not null default '' check (char_length(cliente) <= 120),
  telefone    text not null default '' check (char_length(telefone) <= 30),
  domingo     date,
  modo        text not null default 'Entrega' check (modo in ('Entrega', 'Retirada')),
  endereco    text not null default '' check (char_length(endereco) <= 300),
  referencia  text not null default '' check (char_length(referencia) <= 300),
  obs         text not null default '' check (char_length(obs) <= 1000),
  itens       jsonb not null check (jsonb_typeof(itens) = 'array' and jsonb_array_length(itens) between 1 and 40 and pg_column_size(itens) < 8000),
  cupom       text not null default '' check (char_length(cupom) <= 30),
  pagamento   text not null default '' check (pagamento in ('', 'Pix', 'Dinheiro', 'Cartão')),
  troco_para  numeric(10,2) check (troco_para is null or troco_para >= 0),
  taxa        numeric(10,2) not null default 0 check (taxa >= 0),
  status      text not null default 'novo' check (status in ('novo', 'confirmado', 'pronto', 'entregue', 'cancelado')),
  pago        boolean not null default false,
  extra       jsonb not null default '{}'::jsonb,   -- dados internos do Sistema Dopira (baixa, cupom aplicado, pesos)
  atualizado  timestamptz not null default now()
);
create trigger pedidos_tocar before update on public.pedidos for each row execute function private.tocar();
create index if not exists pedidos_criado_idx on public.pedidos (criado desc);
create index if not exists pedidos_domingo_status_idx on public.pedidos (domingo, status);

-- ---------- privilégios ----------
revoke all on public.produtos, public.estoque, public.cupons, public.promocoes, public.ajustes, public.pedidos from anon, authenticated;

grant select (id, nome, venda, preco, desconto, peso_medio, peso_aprox, ativo, ordem) on public.produtos to anon;
grant select (codigo, tipo, valor, minimo, validade, primeira_compra, antecedencia, ativo, descricao) on public.cupons to anon;
grant select (id, nome, desconto, produtos, inicio, fim, ativo) on public.promocoes to anon;
grant select (pix_chave, pix_tipo, pix_nome, pix_cidade) on public.ajustes to anon;
-- o público só escolhe estas colunas; status, pago, taxa, num, criado e extra ficam no padrão
grant insert (envio_id, cliente, telefone, domingo, modo, endereco, referencia, obs, itens, cupom, pagamento, troco_para) on public.pedidos to anon;

grant select, insert, update, delete on public.produtos, public.estoque, public.cupons, public.promocoes, public.pedidos to authenticated;
grant select, update on public.ajustes to authenticated;

-- ---------- RLS ----------
alter table public.produtos  enable row level security;
alter table public.estoque   enable row level security;
alter table public.cupons    enable row level security;
alter table public.promocoes enable row level security;
alter table public.ajustes   enable row level security;
alter table public.pedidos   enable row level security;

-- público
create policy produtos_publico  on public.produtos  for select to anon using (ativo);
create policy cupons_publico    on public.cupons    for select to anon using (ativo and (validade is null or validade >= (now() at time zone 'America/Sao_Paulo')::date));
create policy promocoes_publico on public.promocoes for select to anon using (ativo and (fim is null or fim >= (now() at time zone 'America/Sao_Paulo')::date));
create policy ajustes_publico   on public.ajustes   for select to anon using (true);
create policy pedidos_publico_insere on public.pedidos for insert to anon
  with check (origem = 'site' and status = 'novo' and not pago and taxa = 0 and extra = '{}'::jsonb);

-- dono (autenticado + cadastrado em private.donos)
create policy produtos_dono  on public.produtos  for all to authenticated using ((select private.e_dono())) with check ((select private.e_dono()));
create policy estoque_dono   on public.estoque   for all to authenticated using ((select private.e_dono())) with check ((select private.e_dono()));
create policy cupons_dono    on public.cupons    for all to authenticated using ((select private.e_dono())) with check ((select private.e_dono()));
create policy promocoes_dono on public.promocoes for all to authenticated using ((select private.e_dono())) with check ((select private.e_dono()));
create policy ajustes_dono   on public.ajustes   for all to authenticated using ((select private.e_dono())) with check ((select private.e_dono()));
create policy pedidos_dono   on public.pedidos   for all to authenticated using ((select private.e_dono())) with check ((select private.e_dono()));

-- ---------- Realtime: o Sistema Dopira recebe pedidos novos na hora ----------
alter publication supabase_realtime add table public.pedidos;

-- ---------- dados iniciais (os mesmos do site; preço e peso ficam vazios até o dono definir) ----------
insert into public.produtos (id, nome, venda, peso_aprox, ordem) values
  ('brisket',    'Brisket',             'kg', null, 1),
  ('beef-ribs',  'Beef ribs',           'kg', null, 2),
  ('cupim',      'Cupim',               'kg', null, 3),
  ('panceta',    'Panceta',             'un', 0.5,  4),
  ('costela',    'Costela',             'kg', null, 5),
  ('linguica',   'Linguiça calabresa',  'kg', null, 6),
  ('costelinha', 'Costelinha defumada', 'kg', null, 7),
  ('kit',        'Kit churrasco',       'un', null, 8)
on conflict (id) do nothing;
insert into public.estoque (produto_id) select id from public.produtos on conflict do nothing;

insert into public.cupons (codigo, tipo, valor, primeira_compra, antecedencia, descricao) values
  ('PRIMEIRACOMPRA', '%', 20, true,  0, '20% de desconto no pedido'),
  ('DOMINGO',        '%', 5,  false, 1, '5% de desconto para quem pede antes do domingo')
on conflict (codigo) do nothing;
