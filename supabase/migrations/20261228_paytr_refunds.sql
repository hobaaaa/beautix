begin;
alter table public.paytr_orders
  add column refunded_at timestamptz,
  add column refund_reference text,
  add constraint paytr_refund_state check (
    (refunded_at is null and refund_reference is null) or
    (status='success' and refunded_at is not null and refund_reference is not null)
  );

-- Only record a refund already confirmed by PayTR. This function never sends money.
create function public.record_paytr_refund(p_oid text, p_reference text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  payment public.paytr_orders%rowtype;
  paid_at timestamptz;
  trial_end timestamptz;
  paid_end timestamptz;
begin
  if p_reference is null or length(btrim(p_reference)) not between 1 and 160 then
    raise exception 'refund_reference_required';
  end if;
  select * into strict payment from public.paytr_orders where merchant_oid=p_oid for update;
  if payment.status <> 'success' then raise exception 'payment_not_settled'; end if;
  if payment.refunded_at is not null then
    if payment.refund_reference <> btrim(p_reference) then raise exception 'refund_conflict'; end if;
    return;
  end if;
  perform 1 from public.organizations where id=payment.org_id for update;
  select ends_at into strict trial_end from public.organization_trials where org_id=payment.org_id;
  update public.paytr_orders set refunded_at=now(), refund_reference=btrim(p_reference)
    where merchant_oid=p_oid;
  -- Rebuild the remaining calendar months from confirmed payments in settlement order.
  for paid_at in select settled_at from public.paytr_orders
    where org_id=payment.org_id and status='success' and refunded_at is null
    order by settled_at, merchant_oid
  loop
    paid_end := greatest(trial_end,paid_at,paid_end) + interval '1 month';
  end loop;
  update public.organization_subscriptions
    set status=case when paid_end is null then 'cancelled' else 'active' end,
        current_period_end=coalesce(paid_end,trial_end), updated_at=now()
    where org_id=payment.org_id;
  if not found then raise exception 'subscription_missing'; end if;
end;
$$;
revoke all on function public.record_paytr_refund(text,text) from public,anon,authenticated;
grant execute on function public.record_paytr_refund(text,text) to service_role;
notify pgrst, 'reload schema';
commit;
