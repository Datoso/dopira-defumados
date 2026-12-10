-- Rode DEPOIS que o dono criar a conta dele no Sistema Dopira (Ajustes › Entrar na nuvem › Criar conta).
-- Só quem estiver em private.donos lê pedidos e edita preços.
insert into private.donos (user_id)
select id from auth.users where lower(email) = 'dopiradefumados@hotmail.com'
on conflict do nothing;
-- Depois, no painel do Supabase: Authentication › Sign In / Providers › desligar "Allow new users to sign up".
