-- Forward-only Auth persistence repair after the application-schema restore.
-- Rebuilds current Auth RPC contracts from tracked source migrations; does not replay history.
-- Source files: 20261026080831, 20261026084506, 20261026035340, 20261130000000.
-- Preserve data; reconcile additive columns needed by the current Auth repository.

ALTER TABLE public.auth_mfa_login_challenges
  ADD COLUMN IF NOT EXISTS consumed_at timestamptz,
  ADD COLUMN IF NOT EXISTS failed_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS locked_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.auth_mfa_login_challenges'::regclass AND conname='auth_mfa_login_challenges_failed_attempts_check') THEN
    ALTER TABLE public.auth_mfa_login_challenges
      ADD CONSTRAINT auth_mfa_login_challenges_failed_attempts_check CHECK (failed_attempts BETWEEN 0 AND 5);
  END IF;
END $$;

ALTER TABLE public.auth_admin_audit_events
  ADD COLUMN IF NOT EXISTS actor_provider text NOT NULL DEFAULT 'LEGACY',
  ADD COLUMN IF NOT EXISTS outcome text NOT NULL DEFAULT 'SUCCESS',
  ADD COLUMN IF NOT EXISTS before_role text,
  ADD COLUMN IF NOT EXISTS after_role text,
  ADD COLUMN IF NOT EXISTS before_status text,
  ADD COLUMN IF NOT EXISTS after_status text,
  ADD COLUMN IF NOT EXISTS reason_code text,
  ADD COLUMN IF NOT EXISTS request_id text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.auth_admin_audit_events'::regclass AND conname='auth_admin_audit_events_actor_provider_check') THEN
    ALTER TABLE public.auth_admin_audit_events ADD CONSTRAINT auth_admin_audit_events_actor_provider_check CHECK (actor_provider = 'LEGACY');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.auth_admin_audit_events'::regclass AND conname='auth_admin_audit_events_action_check') THEN
    ALTER TABLE public.auth_admin_audit_events ADD CONSTRAINT auth_admin_audit_events_action_check CHECK (action IN ('USER_ROLE_CHANGED','USER_SUSPENDED','USER_REACTIVATED','USER_SESSIONS_REVOKED','ADMIN_ACCESS_DENIED','ADMIN_MUTATION_FAILED'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.auth_admin_audit_events'::regclass AND conname='auth_admin_audit_events_outcome_check') THEN
    ALTER TABLE public.auth_admin_audit_events ADD CONSTRAINT auth_admin_audit_events_outcome_check CHECK (outcome IN ('SUCCESS','DENIED','FAILED'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.auth_admin_audit_events'::regclass AND conname='auth_admin_audit_events_reason_code_check') THEN
    ALTER TABLE public.auth_admin_audit_events ADD CONSTRAINT auth_admin_audit_events_reason_code_check CHECK (reason_code IS NULL OR reason_code IN ('ADMIN_REQUEST','SECURITY_REVIEW','COMPROMISED_ACCOUNT','POLICY_VIOLATION','OTHER'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.auth_admin_audit_events'::regclass AND conname='auth_admin_audit_events_before_role_check') THEN
    ALTER TABLE public.auth_admin_audit_events ADD CONSTRAINT auth_admin_audit_events_before_role_check CHECK (before_role IS NULL OR before_role IN ('USER','ADMIN'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.auth_admin_audit_events'::regclass AND conname='auth_admin_audit_events_after_role_check') THEN
    ALTER TABLE public.auth_admin_audit_events ADD CONSTRAINT auth_admin_audit_events_after_role_check CHECK (after_role IS NULL OR after_role IN ('USER','ADMIN'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.auth_admin_audit_events'::regclass AND conname='auth_admin_audit_events_before_status_check') THEN
    ALTER TABLE public.auth_admin_audit_events ADD CONSTRAINT auth_admin_audit_events_before_status_check CHECK (before_status IS NULL OR before_status IN ('ACTIVE','SUSPENDED'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.auth_admin_audit_events'::regclass AND conname='auth_admin_audit_events_after_status_check') THEN
    ALTER TABLE public.auth_admin_audit_events ADD CONSTRAINT auth_admin_audit_events_after_status_check CHECK (after_status IS NULL OR after_status IN ('ACTIVE','SUSPENDED'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.auth_admin_audit_events'::regclass AND conname='auth_admin_audit_events_success_shape_check') THEN
    ALTER TABLE public.auth_admin_audit_events ADD CONSTRAINT auth_admin_audit_events_success_shape_check CHECK (
      outcome <> 'SUCCESS'
      OR (
        actor_user_id IS NOT NULL AND target_user_id IS NOT NULL
        AND (
          (action = 'USER_ROLE_CHANGED' AND before_role IS NOT NULL AND after_role IS NOT NULL
            AND before_role <> after_role AND before_status IS NULL AND after_status IS NULL)
          OR (action = 'USER_SUSPENDED' AND before_status = 'ACTIVE' AND after_status = 'SUSPENDED'
            AND before_role IS NULL AND after_role IS NULL)
          OR (action = 'USER_REACTIVATED' AND before_status = 'SUSPENDED' AND after_status = 'ACTIVE'
            AND before_role IS NULL AND after_role IS NULL)
          OR (action = 'USER_SESSIONS_REVOKED' AND before_role IS NULL AND after_role IS NULL
            AND before_status IS NULL AND after_status IS NULL)
        )
      )
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.auth_admin_audit_events'::regclass AND conname='auth_admin_audit_events_request_id_check') THEN
    ALTER TABLE public.auth_admin_audit_events ADD CONSTRAINT auth_admin_audit_events_request_id_check CHECK (request_id IS NULL OR request_id ~ '^[A-Za-z0-9._:-]{1,128}$');
  END IF;
END $$;

create or replace function public.auth_create_refresh_session(
  p_session_id uuid,
  p_user_id uuid,
  p_family_id uuid,
  p_token_hash text,
  p_expires_at timestamptz,
  p_ip text,
  p_user_agent text
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_status text;
begin
  select u.status
  into v_status
  from public.users u
  where u.id = p_user_id
  for update;

  if not found or v_status <> 'ACTIVE' then
    return false;
  end if;

  insert into public.refresh_sessions (
    id, user_id, family_id, token_hash, expires_at, ip, user_agent
  ) values (
    p_session_id, p_user_id, p_family_id, p_token_hash, p_expires_at, nullif(p_ip, '')::inet, p_user_agent
  );

  return true;
end;
$$;

create or replace function public.auth_replace_mfa_recovery_codes(
  p_user_id uuid,
  p_code_hashes text[]
) returns void
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  perform 1 from public.users u
  where u.id = p_user_id and u.status = 'ACTIVE'
  for update;
  if not found then
    raise exception using errcode = '42501', message = 'Inactive account';
  end if;

  delete from public.mfa_recovery_codes
  where user_id = p_user_id and used_at is null;

  insert into public.mfa_recovery_codes (user_id, code_hash)
  select p_user_id, item
  from unnest(coalesce(p_code_hashes, array[]::text[])) as item;
end;
$$;

create or replace function public.auth_consume_mfa_recovery_code(
  p_user_id uuid,
  p_code_hash text
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_id uuid;
begin
  perform 1 from public.users u
  where u.id = p_user_id and u.status = 'ACTIVE'
  for update;
  if not found then return false; end if;

  select id into v_id
  from public.mfa_recovery_codes
  where user_id = p_user_id and code_hash = p_code_hash and used_at is null
    and exists (
      select 1 from public.users u
      where u.id = p_user_id and u.status = 'ACTIVE'
    )
  order by created_at, id
  limit 1
  for update skip locked;

  if v_id is null then return false; end if;

  update public.mfa_recovery_codes
  set used_at = now()
  where id = v_id and used_at is null;

  return found;
end;
$$;

create or replace function public.auth_consume_passkey_challenge(
  p_challenge text,
  p_purpose text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_row public.auth_passkey_challenges%rowtype;
begin
  delete from public.auth_passkey_challenges c
  where c.id = (
    select c2.id
    from public.auth_passkey_challenges c2
    where c2.challenge = p_challenge
      and c2.purpose = p_purpose
      and c2.expires_at > now()
      and (
        c2.purpose <> 'registration'
        or exists (
          select 1 from public.users u
          where u.id = c2.user_id and u.status = 'ACTIVE'
        )
      )
    order by c2.created_at desc
    limit 1
    for update skip locked
  )
  returning c.* into v_row;

  if not found then return null; end if;

  return jsonb_build_object(
    'id', v_row.id,
    'user_id', v_row.user_id,
    'challenge', v_row.challenge,
    'purpose', v_row.purpose,
    'expires_at', v_row.expires_at
  );
end;
$$;

create or replace function public.auth_rotate_refresh_session(
  p_token_hash text,
  p_next_session_id uuid,
  p_next_token_hash text,
  p_next_expires_at timestamptz,
  p_ip text default null,
  p_user_agent text default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_user_id uuid;
  v_session public.refresh_sessions%rowtype;
  v_user public.users%rowtype;
begin
  -- Lock order is user first, then session, matching the future lifecycle mutation RPC.
  select user_id into v_user_id
  from public.refresh_sessions
  where token_hash = p_token_hash;

  if not found then
    return jsonb_build_object('status', 'invalid');
  end if;

  select * into v_user
  from public.users
  where id = v_user_id
  for update;

  if not found then
    return jsonb_build_object('status', 'invalid');
  end if;

  if v_user.status <> 'ACTIVE' then
    update public.refresh_sessions
    set revoked_at = coalesce(revoked_at, now())
    where user_id = v_user_id and revoked_at is null;
    return jsonb_build_object('status', 'invalid');
  end if;

  select * into v_session
  from public.refresh_sessions
  where token_hash = p_token_hash
  for update;

  if not found or v_session.user_id <> v_user_id then
    return jsonb_build_object('status', 'invalid');
  end if;
  if v_session.expires_at <= now() then
    return jsonb_build_object('status', 'invalid');
  end if;

  if v_session.revoked_at is not null or v_session.replaced_by is not null then
    update public.refresh_sessions
    set revoked_at = coalesce(revoked_at, now())
    where family_id = v_session.family_id and revoked_at is null;

    return jsonb_build_object(
      'status', 'reuse-detected',
      'family_id', v_session.family_id
    );
  end if;

  insert into public.refresh_sessions
    (id, user_id, token_hash, family_id, expires_at, ip, user_agent)
  values
    (p_next_session_id, v_session.user_id, p_next_token_hash, v_session.family_id,
     p_next_expires_at, nullif(p_ip, '')::inet, p_user_agent);

  update public.refresh_sessions
  set replaced_by = p_next_session_id, revoked_at = now(), last_used_at = now()
  where id = v_session.id
    and revoked_at is null
    and replaced_by is null
    and expires_at > now();

  if not found then
    delete from public.refresh_sessions where id = p_next_session_id;
    update public.refresh_sessions
    set revoked_at = coalesce(revoked_at, now())
    where family_id = v_session.family_id and revoked_at is null;

    return jsonb_build_object(
      'status', 'reuse-detected',
      'family_id', v_session.family_id
    );
  end if;

  return jsonb_build_object(
    'status', 'rotated',
    'family_id', v_session.family_id,
    'user', jsonb_build_object(
      'id', v_user.id,
      'email', v_user.email,
      'role', v_user.role,
      'mfa_enabled', v_user.mfa_enabled,
      'status', v_user.status,
      'mfa_secret_encrypted', null
    )
  );
end;
$$;

create or replace function public.auth_create_mfa_login_challenge(
  p_user_id uuid,
  p_token_hash text,
  p_expires_at timestamptz
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if p_user_id is null
     or p_token_hash is null
     or p_token_hash !~ '^[a-f0-9]{64}$'
     or p_expires_at is null
     or p_expires_at <= clock_timestamp()
     or p_expires_at > clock_timestamp() + interval '5 minutes 15 seconds'
  then
    return false;
  end if;

  perform 1
  from public.users
  where id = p_user_id
    and mfa_enabled = true
    and mfa_secret_encrypted is not null
    and status = 'ACTIVE'
  for update;
  if not found then
    return false;
  end if;

  delete from public.auth_mfa_login_challenges
  where expires_at < clock_timestamp() - interval '24 hours'
     or consumed_at < clock_timestamp() - interval '24 hours'
     or locked_at < clock_timestamp() - interval '24 hours';

  insert into public.auth_mfa_login_challenges(user_id, token_hash, expires_at)
  values (p_user_id, p_token_hash, p_expires_at);

  return true;
exception when unique_violation then
  return false;
end;
$$;

create or replace function public.auth_get_mfa_login_challenge(
  p_token_hash text
) returns table(user_id uuid)
language sql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select c.user_id
  from public.auth_mfa_login_challenges c
  join public.users u on u.id = c.user_id
  where c.token_hash = p_token_hash
    and p_token_hash ~ '^[a-f0-9]{64}$'
    and c.expires_at > clock_timestamp()
    and c.consumed_at is null
    and c.locked_at is null
    and c.failed_attempts < 5
    and u.mfa_enabled = true
    and u.mfa_secret_encrypted is not null
    and u.status = 'ACTIVE'
  limit 1;
$$;

create or replace function public.auth_record_mfa_login_failure(
  p_token_hash text
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_updated boolean := false;
begin
  update public.auth_mfa_login_challenges c
  set failed_attempts = least(c.failed_attempts + 1, 5),
      locked_at = case when c.failed_attempts + 1 >= 5 then clock_timestamp() else c.locked_at end
  where c.token_hash = p_token_hash
    and p_token_hash ~ '^[a-f0-9]{64}$'
    and c.expires_at > clock_timestamp()
    and c.consumed_at is null
    and c.locked_at is null
    and c.failed_attempts < 5
    and exists (
      select 1 from public.users u
      where u.id = c.user_id and u.mfa_enabled = true
        and u.mfa_secret_encrypted is not null
        and u.status = 'ACTIVE'
    );

  v_updated := found;
  return v_updated;
end;
$$;

create or replace function public.auth_consume_mfa_login_challenge(
  p_token_hash text
) returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_challenge_id uuid;
  v_user_id uuid;
begin
  if p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}$' then
    return null;
  end if;

  -- Lock order is user first, then challenge, matching account lifecycle changes.
  select c.user_id into v_user_id
  from public.auth_mfa_login_challenges c
  where c.token_hash = p_token_hash
    and c.expires_at > clock_timestamp()
    and c.consumed_at is null
    and c.locked_at is null
    and c.failed_attempts < 5;

  if not found then return null; end if;

  perform 1
  from public.users u
  where u.id = v_user_id
    and u.status = 'ACTIVE'
    and u.mfa_enabled = true
    and u.mfa_secret_encrypted is not null
  for update;

  if not found then return null; end if;

  select c.id into v_challenge_id
  from public.auth_mfa_login_challenges c
  where c.token_hash = p_token_hash
    and c.user_id = v_user_id
    and c.expires_at > clock_timestamp()
    and c.consumed_at is null
    and c.locked_at is null
    and c.failed_attempts < 5
  for update;

  if not found then return null; end if;

  update public.auth_mfa_login_challenges
  set consumed_at = clock_timestamp()
  where id = v_challenge_id
    and consumed_at is null
    and expires_at > clock_timestamp()
    and locked_at is null
    and failed_attempts < 5;

  if not found then return null; end if;
  return v_user_id;
end;
$$;

create or replace function public.auth_consume_mfa_login_recovery(
  p_token_hash text,
  p_code_hash text
) returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_challenge_id uuid;
  v_user_id uuid;
  v_code_id uuid;
begin
  if p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}$'
     or p_code_hash is null or p_code_hash !~ '^[a-f0-9]{64}$'
  then
    return null;
  end if;

  select c.user_id into v_user_id
  from public.auth_mfa_login_challenges c
  where c.token_hash = p_token_hash
    and c.expires_at > clock_timestamp()
    and c.consumed_at is null
    and c.locked_at is null
    and c.failed_attempts < 5;

  if not found then return null; end if;

  -- Keep user -> challenge -> recovery-code lock ordering consistent.
  perform 1
  from public.users u
  where u.id = v_user_id
    and u.status = 'ACTIVE'
    and u.mfa_enabled = true
    and u.mfa_secret_encrypted is not null
  for update;

  if not found then return null; end if;

  select c.id into v_challenge_id
  from public.auth_mfa_login_challenges c
  where c.token_hash = p_token_hash
    and c.user_id = v_user_id
    and c.expires_at > clock_timestamp()
    and c.consumed_at is null
    and c.locked_at is null
    and c.failed_attempts < 5
  for update;

  if not found then return null; end if;

  select id into v_code_id
  from public.mfa_recovery_codes
  where user_id = v_user_id
    and code_hash = p_code_hash
    and used_at is null
  order by created_at, id
  limit 1
  for update skip locked;

  if not found then
    update public.auth_mfa_login_challenges
    set failed_attempts = least(failed_attempts + 1, 5),
        locked_at = case when failed_attempts + 1 >= 5 then clock_timestamp() else locked_at end
    where id = v_challenge_id and consumed_at is null;
    return null;
  end if;

  update public.mfa_recovery_codes
  set used_at = clock_timestamp()
  where id = v_code_id and used_at is null;
  if not found then return null; end if;

  update public.auth_mfa_login_challenges
  set consumed_at = clock_timestamp()
  where id = v_challenge_id and consumed_at is null
    and expires_at > clock_timestamp()
    and locked_at is null
    and failed_attempts < 5;
  if not found then
    raise exception using errcode = '40001', message = 'MFA challenge state changed';
  end if;

  return v_user_id;
end;
$$;

create or replace function public.auth_admin_update_user_role(
  p_actor_user_id uuid,
  p_target_user_id uuid,
  p_new_role text,
  p_reason_code text,
  p_request_id text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_actor public.users%rowtype;
  v_target public.users%rowtype;
  v_before_role text;
  v_active_admin_count integer;
begin
  perform pg_advisory_xact_lock(782345123, 1400923);

  select * into v_actor from public.users where id = p_actor_user_id for update;
  if not found or v_actor.role <> 'ADMIN' or v_actor.status <> 'ACTIVE' then
    perform public.auth_record_admin_audit_event(
      v_actor.id, null, 'ADMIN_ACCESS_DENIED', 'DENIED',
      null, null, null, null, 'POLICY_VIOLATION', p_request_id
    );
    return jsonb_build_object('status', 'denied');
  end if;

  if p_new_role is null or p_new_role not in ('USER', 'ADMIN') then
    perform public.auth_record_admin_audit_event(
      v_actor.id, null, 'ADMIN_MUTATION_FAILED', 'FAILED',
      null, null, null, null, 'POLICY_VIOLATION', p_request_id
    );
    return jsonb_build_object('status', 'invalid_role');
  end if;

  if p_target_user_id is null then
    perform public.auth_record_admin_audit_event(
      v_actor.id, null, 'ADMIN_MUTATION_FAILED', 'FAILED',
      null, null, null, null, 'OTHER', p_request_id
    );
    return jsonb_build_object('status', 'not_found');
  end if;

  select * into v_target from public.users where id = p_target_user_id for update;
  if not found then
    perform public.auth_record_admin_audit_event(
      v_actor.id, null, 'ADMIN_MUTATION_FAILED', 'FAILED',
      null, null, null, null, 'OTHER', p_request_id
    );
    return jsonb_build_object('status', 'not_found');
  end if;

  if p_actor_user_id = p_target_user_id then
    perform public.auth_record_admin_audit_event(
      v_actor.id, v_target.id, 'ADMIN_MUTATION_FAILED', 'DENIED',
      null, null, null, null, 'POLICY_VIOLATION', p_request_id
    );
    return jsonb_build_object('status', 'self_change');
  end if;

  if v_target.role = p_new_role then
    perform public.auth_record_admin_audit_event(
      v_actor.id, v_target.id, 'ADMIN_MUTATION_FAILED', 'FAILED',
      null, null, null, null, p_reason_code, p_request_id
    );
    return jsonb_build_object(
      'status', 'no_change',
      'user', jsonb_build_object(
        'id', v_target.id, 'email', v_target.email, 'role', v_target.role,
        'status', v_target.status, 'mfa_enabled', v_target.mfa_enabled
      )
    );
  end if;

  if v_target.role = 'ADMIN' and v_target.status = 'ACTIVE' and p_new_role = 'USER' then
    select count(*) into v_active_admin_count
    from public.users where role = 'ADMIN' and status = 'ACTIVE';
    if v_active_admin_count <= 1 then
      perform public.auth_record_admin_audit_event(
        v_actor.id, v_target.id, 'ADMIN_MUTATION_FAILED', 'DENIED',
        null, null, null, null, 'POLICY_VIOLATION', p_request_id
      );
      return jsonb_build_object('status', 'last_admin');
    end if;
  end if;

  v_before_role := v_target.role;
  update public.users set role = p_new_role, updated_at = now()
  where id = v_target.id
  returning * into v_target;

  perform public.auth_record_admin_audit_event(
    v_actor.id, v_target.id, 'USER_ROLE_CHANGED', 'SUCCESS',
    v_before_role, v_target.role, null, null, p_reason_code, p_request_id
  );

  return jsonb_build_object(
    'status', 'updated',
    'user', jsonb_build_object(
      'id', v_target.id, 'email', v_target.email, 'role', v_target.role,
      'status', v_target.status, 'mfa_enabled', v_target.mfa_enabled
    )
  );
end;
$$;

create or replace function public.auth_admin_update_user_status(
  p_actor_user_id uuid,
  p_target_user_id uuid,
  p_new_status text,
  p_reason_code text,
  p_request_id text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_actor public.users%rowtype;
  v_target public.users%rowtype;
  v_active_admin_count integer;
  v_revoked_count integer := 0;
  v_action text;
begin
  perform pg_advisory_xact_lock(782345123, 1400923);

  select * into v_actor from public.users where id = p_actor_user_id for update;
  if not found or v_actor.role <> 'ADMIN' or v_actor.status <> 'ACTIVE' then
    perform public.auth_record_admin_audit_event(
      v_actor.id, null, 'ADMIN_ACCESS_DENIED', 'DENIED',
      null, null, null, null, 'POLICY_VIOLATION', p_request_id
    );
    return jsonb_build_object('status', 'denied');
  end if;

  if p_new_status is null or p_new_status not in ('ACTIVE', 'SUSPENDED') then
    perform public.auth_record_admin_audit_event(
      v_actor.id, null, 'ADMIN_MUTATION_FAILED', 'FAILED',
      null, null, null, null, 'POLICY_VIOLATION', p_request_id
    );
    return jsonb_build_object('status', 'invalid_status');
  end if;

  if p_target_user_id is null then
    perform public.auth_record_admin_audit_event(
      v_actor.id, null, 'ADMIN_MUTATION_FAILED', 'FAILED',
      null, null, null, null, 'OTHER', p_request_id
    );
    return jsonb_build_object('status', 'not_found');
  end if;

  select * into v_target from public.users where id = p_target_user_id for update;
  if not found then
    perform public.auth_record_admin_audit_event(
      v_actor.id, null, 'ADMIN_MUTATION_FAILED', 'FAILED',
      null, null, null, null, 'OTHER', p_request_id
    );
    return jsonb_build_object('status', 'not_found');
  end if;

  if p_actor_user_id = p_target_user_id and p_new_status = 'SUSPENDED' then
    perform public.auth_record_admin_audit_event(
      v_actor.id, v_target.id, 'ADMIN_MUTATION_FAILED', 'DENIED',
      null, null, null, null, 'POLICY_VIOLATION', p_request_id
    );
    return jsonb_build_object('status', 'self_change');
  end if;

  if v_target.status = p_new_status then
    if p_new_status = 'SUSPENDED' then
      -- Repeated suspension still clears any legacy session rows.
      update public.refresh_sessions
      set revoked_at = coalesce(revoked_at, now())
      where user_id = v_target.id and revoked_at is null;
      get diagnostics v_revoked_count = row_count;
      if v_revoked_count > 0 then
        perform public.auth_record_admin_audit_event(
          v_actor.id, v_target.id, 'USER_SESSIONS_REVOKED', 'SUCCESS',
          null, null, null, null, p_reason_code, p_request_id
        );
      end if;
    end if;
    if v_revoked_count = 0 then
      perform public.auth_record_admin_audit_event(
        v_actor.id, v_target.id, 'ADMIN_MUTATION_FAILED', 'FAILED',
        null, null, null, null, p_reason_code, p_request_id
      );
    end if;
    return jsonb_build_object(
      'status', 'no_change',
      'user', jsonb_build_object(
        'id', v_target.id, 'email', v_target.email, 'role', v_target.role,
        'status', v_target.status, 'mfa_enabled', v_target.mfa_enabled
      ),
      'revoked_sessions', v_revoked_count
    );
  end if;

  if v_target.role = 'ADMIN' and v_target.status = 'ACTIVE' and p_new_status = 'SUSPENDED' then
    select count(*) into v_active_admin_count
    from public.users where role = 'ADMIN' and status = 'ACTIVE';
    if v_active_admin_count <= 1 then
      perform public.auth_record_admin_audit_event(
        v_actor.id, v_target.id, 'ADMIN_MUTATION_FAILED', 'DENIED',
        null, null, null, null, 'POLICY_VIOLATION', p_request_id
      );
      return jsonb_build_object('status', 'last_admin');
    end if;
  end if;

  update public.users set status = p_new_status, updated_at = now()
  where id = v_target.id
  returning * into v_target;

  if p_new_status = 'SUSPENDED' then
    update public.refresh_sessions
    set revoked_at = coalesce(revoked_at, now())
    where user_id = v_target.id and revoked_at is null;
    get diagnostics v_revoked_count = row_count;
    v_action := 'USER_SUSPENDED';
  else
    -- Do not restore sessions that may predate an out-of-band suspension.
    update public.refresh_sessions
    set revoked_at = coalesce(revoked_at, now())
    where user_id = v_target.id and revoked_at is null;
    get diagnostics v_revoked_count = row_count;
    v_action := 'USER_REACTIVATED';
  end if;

  perform public.auth_record_admin_audit_event(
    v_actor.id, v_target.id, v_action, 'SUCCESS',
    null, null, case when v_action = 'USER_SUSPENDED' then 'ACTIVE' else 'SUSPENDED' end,
    p_new_status, p_reason_code, p_request_id
  );

  return jsonb_build_object(
    'status', 'updated',
    'user', jsonb_build_object(
      'id', v_target.id, 'email', v_target.email, 'role', v_target.role,
      'status', v_target.status, 'mfa_enabled', v_target.mfa_enabled
    ),
    'revoked_sessions', v_revoked_count
  );
end;
$$;

create or replace function public.auth_admin_revoke_user_sessions(
  p_actor_user_id uuid,
  p_target_user_id uuid,
  p_reason_code text,
  p_request_id text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_actor public.users%rowtype;
  v_target public.users%rowtype;
  v_revoked_count integer := 0;
begin
  perform pg_advisory_xact_lock(782345123, 1400923);

  select * into v_actor from public.users where id = p_actor_user_id for update;
  if not found or v_actor.role <> 'ADMIN' or v_actor.status <> 'ACTIVE' then
    perform public.auth_record_admin_audit_event(
      v_actor.id, null, 'ADMIN_ACCESS_DENIED', 'DENIED',
      null, null, null, null, 'POLICY_VIOLATION', p_request_id
    );
    return jsonb_build_object('status', 'denied');
  end if;

  if p_target_user_id is null then
    perform public.auth_record_admin_audit_event(
      v_actor.id, null, 'ADMIN_MUTATION_FAILED', 'FAILED',
      null, null, null, null, 'OTHER', p_request_id
    );
    return jsonb_build_object('status', 'not_found');
  end if;

  select * into v_target from public.users where id = p_target_user_id for update;
  if not found then
    perform public.auth_record_admin_audit_event(
      v_actor.id, null, 'ADMIN_MUTATION_FAILED', 'FAILED',
      null, null, null, null, 'OTHER', p_request_id
    );
    return jsonb_build_object('status', 'not_found');
  end if;

  update public.refresh_sessions
  set revoked_at = coalesce(revoked_at, now())
  where user_id = v_target.id and revoked_at is null;
  get diagnostics v_revoked_count = row_count;

  perform public.auth_record_admin_audit_event(
    v_actor.id, v_target.id, 'USER_SESSIONS_REVOKED', 'SUCCESS',
    null, null, null, null, p_reason_code, p_request_id
  );

  return jsonb_build_object(
    'status', 'revoked',
    'user', jsonb_build_object('id', v_target.id, 'email', v_target.email),
    'revoked_sessions', v_revoked_count
  );
end;
$$;

create or replace function public.auth_record_admin_audit_event(
  p_actor_user_id uuid,
  p_target_user_id uuid,
  p_action text,
  p_outcome text,
  p_before_role text,
  p_after_role text,
  p_before_status text,
  p_after_status text,
  p_reason_code text,
  p_request_id text
) returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_id uuid;
begin
  if p_action is null or p_action not in (
    'USER_ROLE_CHANGED',
    'USER_SUSPENDED',
    'USER_REACTIVATED',
    'USER_SESSIONS_REVOKED',
    'ADMIN_ACCESS_DENIED',
    'ADMIN_MUTATION_FAILED'
  ) then
    raise exception using errcode = '22023', message = 'Unsupported audit action';
  end if;

  if p_outcome is null or p_outcome not in ('SUCCESS', 'DENIED', 'FAILED') then
    raise exception using errcode = '22023', message = 'Unsupported audit outcome';
  end if;

  if p_reason_code is not null and p_reason_code not in (
    'ADMIN_REQUEST', 'SECURITY_REVIEW', 'COMPROMISED_ACCOUNT',
    'POLICY_VIOLATION', 'OTHER'
  ) then
    raise exception using errcode = '22023', message = 'Unsupported audit reason';
  end if;

  if p_request_id is not null and p_request_id !~ '^[A-Za-z0-9._:-]{1,128}$' then
    raise exception using errcode = '22023', message = 'Invalid audit request id';
  end if;

  if p_outcome = 'SUCCESS' then
    if not exists (
      select 1 from public.users
      where id = p_actor_user_id and role = 'ADMIN'
    ) then
      raise exception using errcode = '42501', message = 'Administrator actor required';
    end if;
    if p_action not in (
      'USER_ROLE_CHANGED', 'USER_SUSPENDED', 'USER_REACTIVATED',
      'USER_SESSIONS_REVOKED'
    ) then
      raise exception using errcode = '22023', message = 'Invalid successful audit action';
    end if;
  elsif p_before_role is not null
     or p_after_role is not null
     or p_before_status is not null
     or p_after_status is not null then
    raise exception using errcode = '22023', message = 'Failed audit events cannot include before/after state';
  end if;

  insert into public.auth_admin_audit_events (
    actor_user_id, target_user_id, actor_provider, action, outcome,
    before_role, after_role, before_status, after_status, reason_code, request_id
  ) values (
    p_actor_user_id, p_target_user_id, 'LEGACY', p_action, p_outcome,
    p_before_role, p_after_role, p_before_status, p_after_status, p_reason_code, p_request_id
  ) returning id into v_id;

  return v_id;
end;
$$;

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

REVOKE ALL ON FUNCTION public.auth_create_refresh_session(uuid, uuid, uuid, text, timestamptz, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auth_replace_mfa_recovery_codes(uuid, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auth_consume_mfa_recovery_code(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auth_consume_passkey_challenge(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auth_rotate_refresh_session(text, uuid, text, timestamptz, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auth_create_mfa_login_challenge(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auth_get_mfa_login_challenge(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auth_record_mfa_login_failure(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auth_consume_mfa_login_challenge(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auth_consume_mfa_login_recovery(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auth_admin_update_user_role(uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auth_admin_update_user_status(uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auth_admin_revoke_user_sessions(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auth_record_admin_audit_event(uuid, uuid, text, text, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auth_create_oauth_transaction(uuid, text, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auth_issue_oauth_code(uuid, uuid, bigint, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auth_consume_oauth_code(text, text, text, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.auth_create_refresh_session(uuid, uuid, uuid, text, timestamptz, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.auth_replace_mfa_recovery_codes(uuid, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.auth_consume_mfa_recovery_code(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.auth_consume_passkey_challenge(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.auth_rotate_refresh_session(text, uuid, text, timestamptz, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.auth_create_mfa_login_challenge(uuid, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.auth_get_mfa_login_challenge(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.auth_record_mfa_login_failure(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.auth_consume_mfa_login_challenge(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.auth_consume_mfa_login_recovery(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.auth_admin_update_user_role(uuid, uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.auth_admin_update_user_status(uuid, uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.auth_admin_revoke_user_sessions(uuid, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.auth_record_admin_audit_event(uuid, uuid, text, text, text, text, text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.auth_create_oauth_transaction(uuid, text, text, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.auth_issue_oauth_code(uuid, uuid, bigint, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.auth_consume_oauth_code(text, text, text, text) TO service_role;

-- Auth tables are backend-only; the NestJS service uses the service-role client.
REVOKE ALL PRIVILEGES ON TABLE
  public.users, public.refresh_sessions, public.mfa_recovery_codes,
  public.auth_passkey_challenges, public.auth_passkey_credentials,
  public.auth_mfa_login_challenges, public.auth_oauth_transactions,
  public.auth_admin_audit_events
FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.users, public.refresh_sessions, public.mfa_recovery_codes,
  public.auth_passkey_challenges, public.auth_passkey_credentials,
  public.auth_mfa_login_challenges, public.auth_oauth_transactions
TO service_role;

-- Audit rows remain write-only through the validated SECURITY DEFINER RPC.
REVOKE ALL PRIVILEGES ON TABLE public.auth_admin_audit_events FROM service_role;

NOTIFY pgrst, 'reload schema';
