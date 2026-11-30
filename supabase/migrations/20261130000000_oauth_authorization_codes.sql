-- OAuth 2.1 authorization-code + PKCE (S256) handoff for registered first-party clients.
-- Authorization codes and transaction state are short-lived, single-use, and stored hashed where secret.
create table if not exists public.auth_oauth_transactions (
  id uuid primary key,
  client_id text not null,
  redirect_uri text not null,
  state text not null,
  code_challenge text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  user_id uuid references public.users(id) on delete cascade,
  mfa_verified_at bigint,
  code_hash text unique,
  code_expires_at timestamptz,
  consumed_at timestamptz,
  constraint auth_oauth_transactions_state_length check (char_length(state) between 32 and 256),
  constraint auth_oauth_transactions_challenge_length check (char_length(code_challenge) = 43)
);

create index if not exists auth_oauth_transactions_expiry_idx
  on public.auth_oauth_transactions (expires_at);
create index if not exists auth_oauth_transactions_code_hash_idx
  on public.auth_oauth_transactions (code_hash) where code_hash is not null;

alter table public.auth_oauth_transactions enable row level security;

create or replace function public.auth_create_oauth_transaction(
  p_id uuid,
  p_client_id text,
  p_redirect_uri text,
  p_state text,
  p_code_challenge text,
  p_expires_at timestamptz
) returns boolean
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  delete from public.auth_oauth_transactions where expires_at < now() - interval '1 day';

  insert into public.auth_oauth_transactions
    (id, client_id, redirect_uri, state, code_challenge, expires_at)
  values
    (p_id, p_client_id, p_redirect_uri, p_state, p_code_challenge, p_expires_at);
  return true;
exception when others then
  return false;
end;
$$;

create or replace function public.auth_issue_oauth_code(
  p_transaction_id uuid,
  p_user_id uuid,
  p_mfa_verified_at bigint,
  p_code_hash text,
  p_code_expires_at timestamptz
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_row public.auth_oauth_transactions%rowtype;
begin
  update public.auth_oauth_transactions
  set user_id = p_user_id, mfa_verified_at = p_mfa_verified_at, code_hash = p_code_hash, code_expires_at = p_code_expires_at
  where id = p_transaction_id
    and user_id is null
    and code_hash is null
    and consumed_at is null
    and expires_at > now()
  returning * into v_row;

  if not found then return null; end if;
  return jsonb_build_object('state', v_row.state, 'redirect_uri', v_row.redirect_uri, 'client_id', v_row.client_id);
end;
$$;

create or replace function public.auth_consume_oauth_code(
  p_code_hash text,
  p_client_id text,
  p_redirect_uri text,
  p_code_challenge text
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_result jsonb;
begin
  update public.auth_oauth_transactions
  set consumed_at = now()
  where code_hash = p_code_hash
    and client_id = p_client_id
    and redirect_uri = p_redirect_uri
    and code_challenge = p_code_challenge
    and user_id is not null
    and consumed_at is null
    and code_expires_at > now()
    and expires_at > now()
  returning jsonb_build_object('user_id', user_id, 'mfa_verified_at', mfa_verified_at) into v_result;

  return v_result;
end;
$$;

revoke all on public.auth_oauth_transactions from public, anon, authenticated, service_role;
grant select on public.auth_oauth_transactions to service_role;
revoke all on function public.auth_create_oauth_transaction(uuid, text, text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.auth_issue_oauth_code(uuid, uuid, bigint, text, timestamptz) from public, anon, authenticated;
revoke all on function public.auth_consume_oauth_code(text, text, text, text) from public, anon, authenticated;
grant execute on function public.auth_create_oauth_transaction(uuid, text, text, text, text, timestamptz) to service_role;
grant execute on function public.auth_issue_oauth_code(uuid, uuid, text, timestamptz) to service_role;
grant execute on function public.auth_consume_oauth_code(text, text, text, text) to service_role;
