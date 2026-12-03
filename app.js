(() => {
  const cfg = window.FAIRSEAT_CONFIG || {};
  const configured = cfg.url && cfg.anonKey && !cfg.url.includes("YOUR_PROJECT") && !cfg.anonKey.includes("YOUR_SUPABASE");
  const client = configured && window.supabase ? window.supabase.createClient(cfg.url, cfg.anonKey) : null;
  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];
  let user = null;
  let authMode = "signin";
  let currentHold = null;
  let countdownTimer = null;
  let loadRequest = 0;

  const notice = (message, isError = false) => {
    const el = $("#notice"); el.textContent = message; el.classList.toggle("error", isError); el.classList.remove("hidden");
    if (!isError) setTimeout(() => el.classList.add("hidden"), 5000);
  };
  const clearNotice = () => $("#notice").classList.add("hidden");
  const errorText = (error) => {
    const text = error?.message || "Something went wrong. Please try again.";
    if (/Invalid login credentials/i.test(text)) return "That email and password didn't match. Try again or create an account.";
    if (/User already registered/i.test(text)) return "That email already has an account. Try signing in.";
    if (/hold has expired|hold expired/i.test(text)) return "That hold expired. Please choose another available seat.";
    if (/not enough seats|sold out/i.test(text)) return "Those seats were just taken. Refresh and try another event.";
    return text;
  };
  const setAuthUI = () => {
    $("#auth-open").classList.toggle("hidden", !!user);
    $("#sign-out").classList.toggle("hidden", !user);
    $("#user-label").textContent = user ? user.email : "";
    $$("[data-auth-link]").forEach(a => a.classList.toggle("hidden", !user));
    $("#organize").classList.toggle("hidden", !user);
    $("#my-bookings").classList.toggle("hidden", !user);
  };
  const setUser = (newUser) => { user = newUser; setAuthUI(); if (user) { loadEvents(); loadBookings(); } };
  const formatDate = (value) => new Intl.DateTimeFormat(undefined,{weekday:"short",month:"short",day:"numeric",hour:"numeric",minute:"2-digit"}).format(new Date(value));
  const escapeHTML = (value) => String(value || "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

  async function loadEvents() {
    const grid = $("#events-grid"), empty = $("#events-empty"), request = ++loadRequest;
    if (!client) { grid.innerHTML = '<div class="loading-card">Connect your Supabase project to show live events. Setup is in README.md.</div>'; return; }
    if (!user) { grid.innerHTML = '<div class="loading-card">Sign in to see events and live availability.</div>'; return; }
    grid.innerHTML = '<div class="loading-card">Finding the good stuff…</div>'; empty.classList.add("hidden");
    const {data,error} = await client.rpc("list_events");
    if (request !== loadRequest) return;
    if (error) { grid.innerHTML = '<div class="loading-card">Events could not load. Check the database setup and refresh.</div>'; notice(errorText(error), true); return; }
    const events = data || [];
    if (!events.length) { grid.innerHTML = ""; empty.classList.remove("hidden"); return; }
    grid.replaceChildren(...events.map(event => {
      const card = $("#event-card-template").content.firstElementChild.cloneNode(true);
      const left = Number(event.available_seats);
      $(".card-kind",card).textContent = event.category || "A GOOD GATHERING";
      $(".event-date",card).textContent = formatDate(event.starts_at);
      $(".event-name",card).textContent = event.name;
      $(".event-description",card).textContent = event.description || "Come as you are. There’s room for you.";
      $(".event-capacity",card).textContent = `${event.capacity} SEATS TOTAL`;
      $(".availability span",card).textContent = left ? `${left} left` : "Full for now";
      if (left < 5) $(".availability",card).classList.add("low");
      const button = $(".button-card",card), quantity=$(".seat-count",card); button.disabled = !left; quantity.max=String(left); quantity.disabled=!left;
      button.style.opacity = left ? "1" : ".55"; button.textContent = left ? "Hold ↗" : "Full";
      button.addEventListener("click",() => {const seats=Number(quantity.value);if(!Number.isInteger(seats)||seats<1||seats>left){notice(`Choose between 1 and ${left} available seats.`,true);return;}openHold(event,seats);});
      return card;
    }));
  }

  async function openHold(event,seats) {
    if (!user) { $("#auth-dialog").showModal(); return; }
    clearNotice();
    const {data,error} = await client.rpc("create_hold",{p_event_id:event.id,p_seats:seats});
    if (error) { notice(errorText(error),true); await loadEvents(); return; }
    currentHold = {id:data.id,eventId:event.id,eventName:event.name,expiresAt:data.expires_at,idempotencyKey:crypto.randomUUID()};
    $("#hold-title").textContent = "Your seat is held.";
    $("#hold-copy").textContent = `${event.name} — ${seats} seat${seats===1?"":"s"}, saved for you. Confirm before the timer runs out.`;
    $("#hold-error").textContent = ""; $("#confirm-hold").disabled = false;
    $("#hold-dialog").showModal(); updateCountdown();
    clearInterval(countdownTimer); countdownTimer = setInterval(updateCountdown,250);
    await loadEvents();
  }

  function updateCountdown() {
    if (!currentHold) return;
    const left = Math.max(0,Math.ceil((new Date(currentHold.expiresAt)-Date.now())/1000));
    const el = $("#hold-countdown"), wrap = $(".countdown-wrap");
    el.textContent = `${String(Math.floor(left/60)).padStart(2,"0")}:${String(left%60).padStart(2,"0")}`;
    wrap.classList.toggle("expiring",left<30);
    if (!left) { clearInterval(countdownTimer); $("#hold-title").textContent="That hold has expired."; $("#hold-copy").textContent="The seat is back in the event’s available seats."; $("#confirm-hold").disabled=true; currentHold=null; loadEvents(); }
  }

  async function confirmHold() {
    if (!currentHold) return;
    const btn = $("#confirm-hold"), original = btn.innerHTML; btn.disabled=true; btn.textContent="Saving your seat…"; $("#hold-error").textContent="";
    const snapshot = currentHold;
    const {data,error} = await client.rpc("confirm_hold",{p_hold_id:snapshot.id,p_idempotency_key:snapshot.idempotencyKey});
    btn.disabled=false; btn.innerHTML=original;
    if(error){$("#hold-error").textContent=errorText(error);return;}
    clearInterval(countdownTimer); currentHold=null; $("#hold-dialog").close();
    notice(`You're booked for ${snapshot.eventName}. See you there!`); await Promise.all([loadEvents(),loadBookings()]);
    document.querySelector("#my-bookings").scrollIntoView({behavior:"smooth",block:"start"});
  }

  async function cancelHold() {
    if (!currentHold) { $("#hold-dialog").close(); return; }
    const {error} = await client.rpc("cancel_hold",{p_hold_id:currentHold.id});
    if (error) { $("#hold-error").textContent=errorText(error); return; }
    clearInterval(countdownTimer); currentHold=null; $("#hold-dialog").close(); await loadEvents();
  }

  async function loadBookings() {
    if (!client || !user) return;
    const list=$("#bookings-list"); list.innerHTML='<div class="loading-card">Checking your plans…</div>';
    const {data,error}=await client.rpc("my_bookings");
    if(error){list.textContent="Your bookings could not load.";return;}
    if(!data?.length){list.innerHTML='<div class="empty-state"><span>✳</span><h3>Nothing on the calendar yet.</h3><p>Save a seat at an event you love.</p></div>';return;}
    list.replaceChildren(...data.map(item=>{
      const row=document.createElement("article");row.className="booking-row";
      const info=document.createElement("div"), title=document.createElement("h3"), meta=document.createElement("p");
      title.textContent=item.event_name;meta.textContent=`${formatDate(item.starts_at)} · ${item.seats} seat${item.seats===1?"":"s"}`;info.append(title,meta);
      const status=document.createElement("span");status.className="booking-status";status.textContent=item.status==="confirmed"?"CONFIRMED":"HOLD · "+formatDate(item.expires_at);
      row.append(info,status);
      if(item.status==="confirmed") { const cancel=document.createElement("button");cancel.textContent="Cancel booking";cancel.addEventListener("click",()=>cancelBooking(item.booking_id));row.append(cancel); }
      return row;
    }));
  }

  async function cancelBooking(id) { if(!confirm("Cancel this booking and release the seat?"))return;const {error}=await client.rpc("cancel_booking",{p_booking_id:id});if(error){notice(errorText(error),true);return;}notice("Booking cancelled and the seat released.");await Promise.all([loadBookings(),loadEvents()]); }

  $("#auth-open").addEventListener("click",()=>$("#auth-dialog").showModal());
  $("#auth-close").addEventListener("click",()=>$("#auth-dialog").close());
  $("#hold-close").addEventListener("click",cancelHold);
  $("#cancel-hold").addEventListener("click",cancelHold);
  $("#confirm-hold").addEventListener("click",confirmHold);
  $("#auth-toggle").addEventListener("click",()=>{authMode=authMode==="signin"?"signup":"signin";$("#auth-title").textContent=authMode==="signin"?"Good to see you.":"Come on in.";$("#auth-subtitle").textContent=authMode==="signin"?"Sign in or create an account to save a seat.":"Create an account to find and book events.";$("#auth-submit").textContent=authMode==="signin"?"Sign in":"Create account";$("#auth-toggle").textContent=authMode==="signin"?"New here? Create an account":"Already have an account? Sign in";$("#auth-error").textContent="";});
  $("#auth-form").addEventListener("submit",async e=>{e.preventDefault();if(!client){$("#auth-error").textContent="Connect your Supabase project first. See README.md.";return;}const f=new FormData(e.currentTarget),email=f.get("email"),password=f.get("password"),btn=$("#auth-submit");btn.disabled=true;$("#auth-error").textContent="";const result=authMode==="signup"?await client.auth.signUp({email,password}):await client.auth.signInWithPassword({email,password});btn.disabled=false;if(result.error){$("#auth-error").textContent=errorText(result.error);return;}if(authMode==="signup"&&!result.data.session){$("#auth-error").textContent="Check your inbox to confirm your email, then come back and sign in.";return;}$("#auth-dialog").close();e.currentTarget.reset();});
  $("#sign-out").addEventListener("click",async()=>{await client?.auth.signOut();notice("You’re signed out. See you next time.");});
  $("#refresh-events").addEventListener("click",loadEvents);$("#refresh-bookings").addEventListener("click",loadBookings);
  $("#create-event-form").addEventListener("submit",async e=>{e.preventDefault();if(!user)return;const form=e.currentTarget,data=new FormData(form),btn=form.querySelector("button[type=submit]");btn.disabled=true;const startsAt=new Date(data.get("starts_at")).toISOString();const {error}=await client.from("events").insert({owner_id:user.id,name:String(data.get("name")).trim(),description:String(data.get("description")).trim()||null,starts_at:startsAt,capacity:Number(data.get("capacity"))});btn.disabled=false;if(error){notice(errorText(error),true);return;}form.reset();notice("Your event is live. Invite your people!");await loadEvents();document.querySelector("#events").scrollIntoView({behavior:"smooth"});});

  if(client){client.auth.getSession().then(({data})=>setUser(data.session?.user||null));client.auth.onAuthStateChange((_event,session)=>setUser(session?.user||null));}
  else {setAuthUI();$("#events-grid").innerHTML='<div class="loading-card">Connect your Supabase project to show live events. Setup is in README.md.</div>';}
  if(client) setInterval(()=>{if(user)loadEvents();},10000);
})();
