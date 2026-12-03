-- FairSeat database setup. Run this once in Supabase SQL Editor.
create extension if not exists pgcrypto;

create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 100),
  description text check (description is null or length(description) <= 500),
  starts_at timestamptz not null,
  capacity integer not null check (capacity between 1 and 10000),
  created_at timestamptz not null default now()
);

create table if not exists public.holds (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  seats integer not null check (seats between 1 and 10000),
  status text not null default 'pending' check (status in ('pending','confirmed','cancelled','expired')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  hold_id uuid not null unique references public.holds(id),
  user_id uuid not null references auth.users(id) on delete cascade,
  seats integer not null check (seats between 1 and 10000),
  status text not null default 'confirmed' check (status in ('confirmed','cancelled')),
  idempotency_key uuid not null,
  created_at timestamptz not null default now(),
  unique(user_id,idempotency_key)
);

create index if not exists holds_active_event_idx on public.holds(event_id,expires_at) where status='pending';
create index if not exists bookings_active_event_idx on public.bookings(event_id) where status='confirmed';
create index if not exists bookings_user_idx on public.bookings(user_id,created_at desc);

alter table public.events enable row level security;
alter table public.holds enable row level security;
alter table public.bookings enable row level security;

drop policy if exists "Signed in users can read events" on public.events;
create policy "Signed in users can read events" on public.events for select to authenticated using (true);
drop policy if exists "Users can create their own events" on public.events;
create policy "Users can create their own events" on public.events for insert to authenticated with check (owner_id = (select auth.uid()) and starts_at > now());
drop policy if exists "Organizers can update their own events" on public.events;
create policy "Organizers can update their own events" on public.events for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()) and starts_at > now());
drop policy if exists "Organizers can delete their own events" on public.events;
drop policy if exists "Users can read their own holds" on public.holds;
create policy "Users can read their own holds" on public.holds for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "Users can read their own bookings" on public.bookings;
create policy "Users can read their own bookings" on public.bookings for select to authenticated using (user_id = (select auth.uid()));

revoke all on public.holds, public.bookings from anon, authenticated;
grant select,insert,update,delete on public.events to authenticated;

create or replace function public.list_events()
returns table(id uuid,owner_id uuid,name text,description text,starts_at timestamptz,capacity integer,available_seats bigint)
language sql stable security definer set search_path = public
as $$
  select e.id,e.owner_id,e.name,e.description,e.starts_at,e.capacity,
    greatest(0,e.capacity - coalesce((select sum(h.seats) from public.holds h where h.event_id=e.id and h.status='pending' and h.expires_at>now()),0)
    - coalesce((select sum(b.seats) from public.bookings b where b.event_id=e.id and b.status='confirmed'),0))::bigint
  from public.events e where e.starts_at > now() order by e.starts_at;
$$;
grant execute on function public.list_events() to authenticated;

create or replace function public.keep_event_capacity_valid()
returns trigger language plpgsql security definer set search_path=public
as $$
declare v_used bigint;
begin
  if tg_op='DELETE' then
    if exists(select 1 from public.bookings where event_id=old.id and status='confirmed') then
      raise exception 'An event with confirmed bookings cannot be deleted';
    end if;
    return old;
  end if;
  if new.starts_at<=now() then raise exception 'Events must start in the future'; end if;
  if new.capacity<>old.capacity then
    select coalesce((select sum(seats) from public.holds where event_id=old.id and status='pending' and expires_at>now()),0)
      + coalesce((select sum(seats) from public.bookings where event_id=old.id and status='confirmed'),0) into v_used;
    if new.capacity<v_used then raise exception 'Capacity cannot be less than active holds and confirmed bookings'; end if;
  end if;
  return new;
end; $$;
drop trigger if exists event_capacity_guard on public.events;
create trigger event_capacity_guard before update or delete on public.events for each row execute function public.keep_event_capacity_valid();
revoke all on function public.keep_event_capacity_valid() from public,anon,authenticated;

create or replace function public.create_hold(p_event_id uuid,p_seats integer default 1)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare v_user uuid:=auth.uid(); v_event public.events%rowtype; v_active bigint; v_booked bigint; v_hold public.holds%rowtype;
begin
  if v_user is null then raise exception 'Sign in required'; end if;
  if p_seats is null or p_seats<1 or p_seats>10000 then raise exception 'Choose between 1 and 10000 seats'; end if;
  select * into v_event from public.events where id=p_event_id for update;
  if not found or v_event.starts_at<=now() then raise exception 'Event not found or already started'; end if;
  select coalesce(sum(seats),0) into v_active from public.holds where event_id=p_event_id and status='pending' and expires_at>now();
  select coalesce(sum(seats),0) into v_booked from public.bookings where event_id=p_event_id and status='confirmed';
  if v_active+v_booked+p_seats>v_event.capacity then raise exception 'Not enough seats are available'; end if;
  update public.holds set status='expired' where event_id=p_event_id and status='pending' and expires_at<=now();
  insert into public.holds(event_id,user_id,seats,expires_at) values(p_event_id,v_user,p_seats,now()+interval '2 minutes') returning * into v_hold;
  return jsonb_build_object('id',v_hold.id,'expires_at',v_hold.expires_at,'seats',v_hold.seats);
end; $$;

create or replace function public.confirm_hold(p_hold_id uuid,p_idempotency_key uuid)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare v_user uuid:=auth.uid(); v_hold public.holds%rowtype; v_event public.events%rowtype; v_booking public.bookings%rowtype;
begin
  if v_user is null then raise exception 'Sign in required'; end if;
  if p_idempotency_key is null then raise exception 'An idempotency key is required'; end if;
  select * into v_hold from public.holds where id=p_hold_id and user_id=v_user for update;
  if not found then raise exception 'Hold not found'; end if;
  select * into v_booking from public.bookings where user_id=v_user and idempotency_key=p_idempotency_key;
  if found then
    if v_booking.hold_id<>v_hold.id then raise exception 'Idempotency key was already used for another hold'; end if;
    return jsonb_build_object('id',v_booking.id,'event_id',v_booking.event_id,'seats',v_booking.seats,'status',v_booking.status);
  end if;
  select * into v_event from public.events where id=v_hold.event_id for update;
  if v_hold.status='confirmed' then
    select * into v_booking from public.bookings where hold_id=v_hold.id;
    if found then return jsonb_build_object('id',v_booking.id,'event_id',v_booking.event_id,'seats',v_booking.seats,'status',v_booking.status); end if;
  end if;
  if v_hold.status<>'pending' or v_hold.expires_at<=now() then
    update public.holds set status='expired' where id=v_hold.id and status='pending';
    raise exception 'Hold has expired or is no longer active';
  end if;
  insert into public.bookings(event_id,hold_id,user_id,seats,idempotency_key)
  values(v_hold.event_id,v_hold.id,v_user,v_hold.seats,p_idempotency_key)
  on conflict(user_id,idempotency_key) do nothing;
  select * into v_booking from public.bookings where user_id=v_user and idempotency_key=p_idempotency_key;
  if v_booking.hold_id<>v_hold.id then raise exception 'Idempotency key was already used for another hold'; end if;
  update public.holds set status='confirmed' where id=v_hold.id;
  return jsonb_build_object('id',v_booking.id,'event_id',v_booking.event_id,'seats',v_booking.seats,'status',v_booking.status);
end; $$;

create or replace function public.cancel_hold(p_hold_id uuid)
returns boolean language plpgsql security definer set search_path = public
as $$
declare v_user uuid:=auth.uid(); v_hold public.holds%rowtype;
begin
  if v_user is null then raise exception 'Sign in required'; end if;
  select * into v_hold from public.holds where id=p_hold_id and user_id=v_user for update;
  if not found then raise exception 'Hold not found'; end if;
  if v_hold.status='confirmed' then raise exception 'This hold is already a booking'; end if;
  if v_hold.status='pending' then update public.holds set status='cancelled' where id=v_hold.id; end if;
  return true;
end; $$;

create or replace function public.cancel_booking(p_booking_id uuid)
returns boolean language plpgsql security definer set search_path = public
as $$
declare v_user uuid:=auth.uid(); v_booking public.bookings%rowtype;
begin
  if v_user is null then raise exception 'Sign in required'; end if;
  select * into v_booking from public.bookings where id=p_booking_id and user_id=v_user for update;
  if not found then raise exception 'Booking not found'; end if;
  if v_booking.status='confirmed' then
    update public.bookings set status='cancelled' where id=v_booking.id;
    update public.holds set status='cancelled' where id=v_booking.hold_id;
  end if;
  return true;
end; $$;

create or replace function public.my_bookings()
returns table(booking_id uuid,event_name text,starts_at timestamptz,seats integer,status text,expires_at timestamptz)
language sql stable security definer set search_path = public
as $$
  select b.id,e.name,e.starts_at,b.seats,b.status,null::timestamptz
  from public.bookings b join public.events e on e.id=b.event_id where b.user_id=auth.uid()
  union all
  select null::uuid,e.name,e.starts_at,h.seats,'hold'::text,h.expires_at
  from public.holds h join public.events e on e.id=h.event_id where h.user_id=auth.uid() and h.status='pending' and h.expires_at>now()
  order by 3;
$$;

revoke all on function public.create_hold(uuid,integer),public.confirm_hold(uuid,uuid),public.cancel_hold(uuid),public.cancel_booking(uuid),public.my_bookings() from public,anon;
grant execute on function public.create_hold(uuid,integer),public.confirm_hold(uuid,uuid),public.cancel_hold(uuid),public.cancel_booking(uuid),public.my_bookings() to authenticated;
