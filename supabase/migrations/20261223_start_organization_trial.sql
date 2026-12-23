begin;

create table public.organization_trials (
  org_id uuid primary key references public.organizations(id) on delete restrict,
  owner_user_id uuid not null unique references auth.users(id) on delete restrict,
  started_at timestamptz not null,
  ends_at timestamptz not null,
  check (ends_at - started_at = interval '336 hours')
);

alter table public.organization_trials enable row level security;
revoke all on public.organization_trials from public, anon, authenticated;

create function public.start_organization_trial(p_name text, p_locale text)
returns table (organization_id uuid, trial_started_at timestamptz, trial_ends_at timestamptz)
language plpgsql security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  new_org uuid;
  started timestamptz;
begin
  -- Serialize retries by this account, including two first-time requests.
  perform 1 from auth.users u
    where u.id = actor and u.email is not null and u.email_confirmed_at is not null
      and not coalesce(u.is_anonymous, false)
    for update;
  if not found then
    raise exception 'confirmed_account_required' using errcode = '42501';
  end if;

  return query
    select t.org_id, t.started_at, t.ends_at
    from public.organization_trials t
    join public.org_members m on m.org_id = t.org_id and m.user_id = actor
    where t.owner_user_id = actor and m.role = 'admin';
  if found then return; end if;

  -- Existing memberships need explicit workspace selection before supporting multiple workspaces.
  if exists (select 1 from public.org_members where user_id = actor)
     or exists (select 1 from public.organization_trials where owner_user_id = actor) then
    raise exception 'existing_workspace' using errcode = '42501';
  end if;
  if p_name is null or length(btrim(p_name)) not between 1 and 120
     or p_locale is null or p_locale not in ('tr', 'en') then
    raise exception 'invalid_workspace_details' using errcode = '22023';
  end if;

  insert into public.organizations (name) values (btrim(p_name)) returning id into new_org;
  insert into public.organization_profiles (org_id, name, public_slug, default_locale)
    values (new_org, btrim(p_name), 'salon-' || replace(new_org::text, '-', ''), p_locale);
  insert into public.org_members (org_id, user_id, role) values (new_org, actor, 'admin');
  started := clock_timestamp();
  insert into public.organization_trials (org_id, owner_user_id, started_at, ends_at)
    values (new_org, actor, started, started + interval '336 hours');
  return query select new_org, started, started + interval '336 hours';
end;
$$;

revoke all on function public.start_organization_trial(text,text) from public, anon;
grant execute on function public.start_organization_trial(text,text) to authenticated;
notify pgrst, 'reload schema';
commit;
