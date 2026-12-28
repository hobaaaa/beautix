begin;

create table public.paytr_orders (
  merchant_oid text primary key check (merchant_oid ~ '^AX[0-9a-f]{32}$'),
  org_id uuid not null references public.organizations(id) on delete restrict,
  buyer_id uuid not null references auth.users(id) on delete restrict,
  country text not null check (country ~ '^[A-Z]{2}$'),
  currency text not null,
  amount integer not null,
  test_mode boolean not null,
  status text not null default 'pending' check (status in ('pending','success','failed')),
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  check ((country = 'TR' and currency = 'TL' and amount = 99000)
      or (country <> 'TR' and currency = 'USD' and amount = 1990))
);
alter table public.paytr_orders enable row level security;
revoke all on public.paytr_orders from public, anon, authenticated;
grant select on public.paytr_orders to service_role;
create index paytr_orders_org_date on public.paytr_orders(org_id, created_at desc);

create function public.create_paytr_order(p_oid text, p_org uuid, p_buyer uuid, p_country text, p_test boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.organizations where id=p_org for update;
  if not exists (
    select 1 from public.org_members m
    join public.organization_trials t on t.org_id=m.org_id and t.owner_user_id=m.user_id
    where m.org_id=p_org and m.user_id=p_buyer and m.role='admin'
  ) then raise exception 'billing_forbidden' using errcode='42501'; end if;
  if exists (select 1 from public.paytr_orders where org_id=p_org
      and status='pending' and created_at>now()-interval '30 minutes') then
    raise exception 'payment_pending';
  end if;
  insert into public.paytr_orders(merchant_oid, org_id, buyer_id, country, currency, amount, test_mode)
  values (p_oid,p_org,p_buyer,p_country,case when p_country='TR' then 'TL' else 'USD' end,
    case when p_country='TR' then 99000 else 1990 end,p_test);
end;
$$;

create function public.settle_paytr_order(p_oid text, p_status text, p_total integer,
    p_amount integer, p_currency text, p_test boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  payment public.paytr_orders%rowtype;
  period_start timestamptz;
begin
  select * into strict payment from public.paytr_orders where merchant_oid=p_oid for update;
  if payment.test_mode is distinct from p_test or payment.currency is distinct from p_currency
      or payment.amount is distinct from p_amount or p_status not in ('success','failed')
      or (p_status='success' and payment.amount is distinct from p_total) then
    raise exception 'payment_mismatch';
  end if;
  if payment.status=p_status then return; end if;
  if payment.status<>'pending' then raise exception 'payment_conflict'; end if;
  if p_status='success' then
    perform 1 from public.organizations where id=payment.org_id for update;
    select greatest(now(),t.ends_at,s.current_period_end) into strict period_start
    from public.organization_trials t
    left join public.organization_subscriptions s on s.org_id=t.org_id
    where t.org_id=payment.org_id;
    insert into public.organization_subscriptions(org_id,status,current_period_end)
    values(payment.org_id,'active',period_start+interval '1 month')
    on conflict(org_id) do update set status='active', current_period_end=excluded.current_period_end, updated_at=now();
  end if;
  update public.paytr_orders set status=p_status, settled_at=now() where merchant_oid=p_oid;
end;
$$;
revoke all on function public.create_paytr_order(text,uuid,uuid,text,boolean) from public,anon,authenticated;
revoke all on function public.settle_paytr_order(text,text,integer,integer,text,boolean) from public,anon,authenticated;
grant execute on function public.create_paytr_order(text,uuid,uuid,text,boolean) to service_role;
grant execute on function public.settle_paytr_order(text,text,integer,integer,text,boolean) to service_role;
notify pgrst, 'reload schema';
commit;
