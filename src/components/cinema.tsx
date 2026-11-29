"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { CinemaEvent, ReservationView } from "@/lib/types";
import { api, RequestError } from "@/lib/client-api";
import { WaitlistPanel } from "./waitlist";
import { FilmArt } from "./film-art";
import { earnedPoints, maxPoints } from "@/lib/loyalty";

const storageKey = "kadr.reservationId";
const rows = Array.from("ABCDEFGH");
const time = (value: string) => new Intl.DateTimeFormat("pl-PL", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Warsaw" }).format(new Date(value));
const day = (value: string) => new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Warsaw" }).format(new Date(value));
const message = (e: unknown) => e instanceof Error ? e.message : "Coś poszło nie tak. Spróbuj ponownie.";
const money = (amount: number) => new Intl.NumberFormat("pl-PL", { style: "currency", currency: "PLN", maximumFractionDigits: amount % 100 ? 2 : 0 }).format(amount / 100);
function remember(id: string | null) { try { if (id) localStorage.setItem(storageKey, id); else localStorage.removeItem(storageKey); } catch { /* Rezerwacja działa także bez dostępu do storage. */ } }

export function Cinema({ initialReservationId, returnMode }: { initialReservationId?: string; returnMode?: "success" | "cancel" }) {
  const [events, setEvents] = useState<CinemaEvent[]>([]);
  const [selectedEvent, setSelectedEvent] = useState<CinemaEvent | null>(null);
  const [mapSeats, setMapSeats] = useState<string[]>([]);
  const [soldOut, setSoldOut] = useState(false);
  const [taken, setTaken] = useState<string[]>([]);
  const [selectedSeat, setSelectedSeat] = useState<string | null>(null);
  const [reservation, setReservation] = useState<ReservationView | null>(null);
  const reservationRef = useRef(reservation); reservationRef.current = reservation;
  const [initializing, setInitializing] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [mapLoading, setMapLoading] = useState(true);
  const [mapError, setMapError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [balance, setBalance] = useState<number | null>(null);
  const [loyaltyMessage, setLoyaltyMessage] = useState("");
  const [loyaltyLoading, setLoyaltyLoading] = useState(false);
  const [loyaltyAttempt, setLoyaltyAttempt] = useState(0);
  const [pointsInput, setPointsInput] = useState("0");
  const [seconds, setSeconds] = useState(0);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [confirmationDelayed, setConfirmationDelayed] = useState(false);
  const [pollAttempt, setPollAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    async function load() {
      setInitializing(true); setLoadFailed(false); setError("");
      try {
        const { data } = await api<CinemaEvent[]>("/api/events");
        if (!alive) return;
        setEvents(data); setSelectedEvent(data[0] ?? null);
        let id: string | null = initialReservationId ?? null;
        if (!id) try { id = localStorage.getItem(storageKey); } catch { /* optional storage */ }
        if (id) {
          try {
            const restored = await api<ReservationView>(`/api/reservations/${encodeURIComponent(id)}`);
            if (!alive) return;
            remember(id); setReservation(restored.data); setSelectedEvent(restored.data.event); setSelectedSeat(restored.data.seatId);
          } catch (e) {
            if (!initialReservationId && e instanceof RequestError && [400, 404].includes(e.status)) remember(null);
            else throw e;
          }
        }
      } catch (e) { if (alive) { setError(message(e)); setLoadFailed(true); } }
      finally { if (alive) setInitializing(false); }
    }
    void load();
    return () => { alive = false; };
  }, [loadAttempt, initialReservationId]);

  const refreshMap = useCallback(async (event: CinemaEvent) => {
    const { data } = await api<{ event: CinemaEvent; takenSeats: string[]; seats: string[]; soldOut: boolean }>(`/api/events/${encodeURIComponent(event.id)}`);
    return data;
  }, []);

  useEffect(() => {
    if (!selectedEvent) return;
    let alive = true, pending = false;
    setMapLoading(true); setTaken([]); setSoldOut(false); setMapSeats([]); setMapError("");
    const update = async () => {
      if (pending) return;
      pending = true;
      try {
        const map = await refreshMap(selectedEvent);
        const seats = map.takenSeats;
        if (!alive) return;
        setTaken(seats); setMapSeats(map.seats); setSoldOut(map.soldOut); setMapError("");
        if (!reservationRef.current) setSelectedSeat((current) => {
          if (current && seats.includes(current)) { setError("Ktoś właśnie zajął wybrany fotel. Wybierz inne miejsce."); return null; }
          return current;
        });
      } catch (e) { if (alive) setMapError(message(e)); }
      finally { pending = false; if (alive) setMapLoading(false); }
    };
    void update();
    const timer = setInterval(() => void update(), 5000);
    window.addEventListener("focus", update);
    return () => { alive = false; clearInterval(timer); window.removeEventListener("focus", update); };
  }, [selectedEvent, refreshMap]);

  useEffect(() => {
    if (!reservation || reservation.status !== "held") return;
    const until = new Date(reservation.expiresAt).getTime() - new Date(reservation.serverNow).getTime();
    const start = performance.now();
    const tick = () => setSeconds(Math.max(0, Math.ceil((until - (performance.now() - start)) / 1000)));
    tick(); const interval = setInterval(tick, 250);
    return () => clearInterval(interval);
  }, [reservation]);

  useEffect(() => {
    if (!reservation || (reservation.status === "paid" && reservation.loyaltyStatus !== "pending" && !["pending", "sending"].includes(reservation.emailStatus))) return;
    if (reservation.status === "expired" && !returnMode && reservation.refundStatus !== "pending") return;
    let alive = true, pending = false;
    const update = async () => {
      if (pending || inFlight.current) return;
      pending = true;
      try {
        const { data } = await api<ReservationView>(`/api/reservations/${reservation.reservationId}`);
        if (alive && !inFlight.current) {
          setReservation((current) => current?.reservationId === data.reservationId ? data : current);
          setError("");
        }
      } catch (e) { if (alive) setError(message(e)); }
      finally { pending = false; }
    };
    const timer = setInterval(() => void update(), 2000);
    window.addEventListener("focus", update);
    return () => { alive = false; clearInterval(timer); window.removeEventListener("focus", update); };
  }, [reservation?.reservationId, reservation?.status, reservation?.refundStatus, reservation?.loyaltyStatus, reservation?.emailStatus, returnMode, pollAttempt]);

  useEffect(() => {
    if (reservation?.checkoutLocked) setPointsInput(String(reservation.pointsUsed));
  }, [reservation?.checkoutLocked, reservation?.pointsUsed]);

  useEffect(() => {
    const normalized = email.trim().toLowerCase();
    setBalance(null); setLoyaltyMessage(""); setLoyaltyLoading(false);
    if (reservation && reservation.status !== "held") return;
    if (!reservation && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) return;
    const controller = new AbortController();
    let alive = true;
    const timer = setTimeout(async () => {
      setLoyaltyLoading(true);
      try {
        const path = reservation ? `/api/reservations/${reservation.reservationId}/loyalty` : `/api/loyalty?email=${encodeURIComponent(normalized)}`;
        const { data } = await api<{ points: number }>(path, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) });
        if (alive) setBalance(data.points);
      } catch (e) { if (alive) setLoyaltyMessage(message(e)); }
      finally { if (alive) setLoyaltyLoading(false); }
    }, reservation ? 0 : 900);
    return () => { alive = false; clearTimeout(timer); controller.abort(); };
  }, [email, reservation?.reservationId, reservation?.status, loyaltyAttempt]);

  useEffect(() => {
    if (returnMode !== "success") return;
    setConfirmationDelayed(false);
    const timer = setTimeout(() => setConfirmationDelayed(true), 60000);
    return () => clearTimeout(timer);
  }, [returnMode, pollAttempt]);

  function chooseEvent(event: CinemaEvent) {
    if (reservation || busy) return;
    setSelectedEvent(event); setSelectedSeat(null); setError("");
  }
  function seatKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const offset: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -10, ArrowDown: 10 };
    if (!(event.key in offset)) return;
    event.preventDefault();
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(".seat-map button"));
    let next = index + offset[event.key];
    while (next >= 0 && next < buttons.length) {
      if (!buttons[next].disabled) { buttons[next].focus(); break; }
      next += offset[event.key];
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current || !selectedEvent || !selectedSeat || reservation) return;
    inFlight.current = true; setBusy(true); setError("");
    try {
      const { data, serverNow } = await api<{ reservationId: string; expiresAt: string; amount: number }>("/api/reservations", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId: selectedEvent.id, seatId: selectedSeat, customerName: name, email })
      });
      remember(data.reservationId);
      setReservation({ ...data, event: selectedEvent, seatId: selectedSeat, status: "held", serverNow: serverNow!, pointsUsed: 0, cardAmount: data.amount, loyaltyStatus: "none", checkoutLocked: false, emailStatus: "none" });
      setPointsInput("0");
      setName(""); setEmail(""); setTaken((prev) => [...new Set([...prev, selectedSeat])]);
    } catch (e) {
      setError(message(e));
      if (e instanceof RequestError && e.status === 409) {
        setSelectedSeat(null);
        try { setTaken((await refreshMap(selectedEvent)).takenSeats); } catch { /* error already visible */ }
      }
    } finally { inFlight.current = false; setBusy(false); }
  }
  async function buy() {
    if (inFlight.current || !reservation) return;
    inFlight.current = true; setBusy(true); setError("");
    try {
      const { data } = await api<{ url: string }>(`/api/reservations/${reservation.reservationId}/checkout`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ points: usedPoints }), signal: AbortSignal.timeout(45000) });
      window.location.assign(data.url);
    } catch (e) {
      setError(message(e));
      if (e instanceof RequestError && e.status === 410) setReservation({ ...reservation, status: "expired" });
      if (e instanceof RequestError && e.status === 409) {
        try { const { data } = await api<ReservationView>(`/api/reservations/${reservation.reservationId}`); setReservation(data); }
        catch { /* Pierwotny komunikat pozostaje widoczny. */ }
      }
    } finally { inFlight.current = false; setBusy(false); }
  }
  function reset() { remember(null); if (initialReservationId) { window.location.assign("/"); return; } setReservation(null); setSelectedSeat(null); setError(""); setBalance(null); setPointsInput("0"); }
  const row = (reservation?.seatId ?? selectedSeat)?.slice(0, 1);
  const seatNumber = (reservation?.seatId ?? selectedSeat)?.slice(1);
  const purchased = reservation?.status === "paid";
  const awaitingPayment = returnMode === "success" && reservation?.status === "held";
  const limit = maxPoints(reservation?.amount ?? selectedEvent?.price ?? 0, balance ?? 0);
  const enteredPoints = pointsInput === "" ? 0 : Number(pointsInput);
  const pointsValid = !!reservation?.checkoutLocked || (Number.isInteger(enteredPoints) && enteredPoints >= 0 && enteredPoints <= limit);
  const usedPoints = reservation?.checkoutLocked ? reservation.pointsUsed : pointsValid ? enteredPoints : 0;
  const cardAmount = (reservation?.amount ?? selectedEvent?.price ?? 0) - usedPoints;
  const loyaltyHint = <div className="loyalty-balance" role="status" aria-live="polite">{loyaltyLoading ? "Sprawdzamy punkty…" : balance !== null ? <>Twoje saldo: <strong>{balance} pkt</strong> ({money(balance)})</> : loyaltyMessage ? <>{loyaltyMessage} Możesz zapłacić całość kartą.<button type="button" className="text-button" disabled={busy} onClick={() => setLoyaltyAttempt(n => n + 1)}>Sprawdź punkty ponownie</button></> : "1000 punktów na start · 100 pkt = 1 zł"}</div>;

  return <div className="app-shell">
    <a href="#repertuar" className="skip-link">Przejdź do repertuaru</a>
    <header className="site-header">
      <a href="/" className="brand" aria-label="Kino KADR — strona główna">
        <span className="brand-mark" aria-hidden="true">KADR</span>
        <span className="brand-name">Kino KADR<span>Rezerwacja biletów</span></span>
      </a>
      <div className="header-date"><span>Repertuar na</span>{selectedEvent ? <time dateTime={selectedEvent.startsAt}>{day(selectedEvent.startsAt)}</time> : <span>Wczytywanie…</span>}</div>
    </header>

    <main>
      {error && <div role="alert" className="notice error-notice">{error}{loadFailed && <button onClick={() => setLoadAttempt((n) => n + 1)}>Spróbuj ponownie</button>}</div>}
      {initializing ? <div className="loading-panel" role="status">Wczytujemy repertuar i rezerwację…</div> : loadFailed || !events.length ? <div className="loading-panel">Nie udało się odczytać repertuaru lub zapisanej rezerwacji.</div> : <div className="booking-layout">
        <div className="booking-main">
          <section id="repertuar" aria-labelledby="repertuar-title">
            <div className="section-heading"><h1 id="repertuar-title">Repertuar</h1><span>{events.length} seanse</span></div>
            <p className="section-instruction">Wybierz seans, a następnie miejsce na sali.</p>
            <div className="film-grid">{events.map((event) => <button key={event.id} className={`film-card ${selectedEvent?.id === event.id ? "selected-film" : ""}`} aria-pressed={selectedEvent?.id === event.id} disabled={!!reservation || busy} onClick={() => chooseEvent(event)} aria-label={`Wybierz seans ${event.title}, ${day(event.startsAt)}, ${time(event.startsAt)}, ${event.hall}`}>
              <div className="art-container"><FilmArt kind={event.artwork} title={event.title}/></div>
              <div className="film-info">
                <h3>{event.title}</h3>
                <p className="film-genre">{event.genre} · {event.duration} min · {event.ageRating}</p>
                <time className="film-date" dateTime={event.startsAt}>{day(event.startsAt)}</time>
                <div className="showtime"><strong>{time(event.startsAt)}</strong><span>{event.hall}</span></div>
                <p className="film-price">{money(event.price)} / fotel</p>
                <span className="film-selection">{selectedEvent?.id === event.id ? "✓ Wybrany seans" : "Wybierz seans"}</span>
              </div>
            </button>)}</div>
          </section>

          <section className="hall-section" aria-labelledby="hall-title">
            <div className="section-heading"><h2 id="hall-title">Wybierz miejsce</h2><span className="hall-label">{selectedEvent?.hall} · {mapSeats.length} foteli</span></div>
            <div className="hall-panel" aria-busy={mapLoading}>
              <div className="screen" aria-hidden="true"><div/><span>Ekran</span></div>
              {mapError && <div className="notice map-notice" role="status">{mapError} Mapa może być nieaktualna.</div>}
              <p className={`map-scroll-hint ${mapSeats.length === 2 ? "compact-hint" : ""}`} id="map-scroll-hint">Przesuń mapę w bok, aby zobaczyć pozostałe fotele.</p>
              {mapLoading ? <div className="map-loading" role="status">Sprawdzamy wolne fotele…</div> : <div className="map-scroll" role="region" aria-label={`Mapa foteli — ${selectedEvent?.hall}`} aria-describedby="map-scroll-hint" tabIndex={0}><div className={`seat-map ${mapSeats.length === 2 ? "small-map" : ""}`}>
                {rows.filter(r => mapSeats.some(seat => seat.startsWith(r))).map((r,ri)=><div className="seat-row" key={r}><span className="row-label" aria-hidden="true">{r}</span>{Array.from({length:10},(_,i)=>{
                  const id = `${r}${i+1}`;
                  if (!mapSeats.includes(id)) return null;
                  const own = reservation?.status !== "expired" && reservation?.seatId === id;
                  const selected = selectedSeat === id && (!reservation || own), occupied = taken.includes(id) && !own;
                  return <button key={id} type="button" className={`seat ${selected ? "chosen-seat" : ""} ${occupied ? "taken-seat" : ""} ${i===4 ? "aisle-after" : ""}`} data-seat={id} aria-label={`Rząd ${r}, miejsce ${i+1}${occupied ? ", zajęte" : selected ? ", wybrane" : ", dostępne"}`} aria-pressed={selected} disabled={occupied || !!reservation || busy} onKeyDown={(e)=>seatKey(e,ri*10+i)} onClick={()=>{setSelectedSeat(id);setError("");}}><span className="seat-number">{i+1}</span>{(occupied || selected) && <span className="seat-state" aria-hidden="true">{occupied ? "×" : "✓"}</span>}</button>;
                })}<span className="row-label" aria-hidden="true">{r}</span></div>)}
              </div></div>}
              <div className="seat-legend"><span><i className="legend-seat"/> Dostępny</span><span><i className="legend-seat legend-selected">✓</i> Twój wybór</span><span><i className="legend-seat legend-taken">×</i> Zajęty</span></div>
              <p className="map-footnote">Klawiatura: Tab i strzałki do poruszania się, Enter do wyboru fotela.</p>
            </div>
          </section>
        </div>

        <aside className={`summary-panel ${purchased ? "ticket-panel" : ""}`} aria-labelledby="summary-title">
          <h2 id="summary-title">{purchased ? "Twój bilet" : "Twoja rezerwacja"}</h2>
          <div className="summary-film"><h3>{selectedEvent?.title}</h3><p>{selectedEvent && <time dateTime={selectedEvent.startsAt}>{day(selectedEvent.startsAt)}</time>}</p></div>
          <dl className="booking-details"><div><dt>Godzina</dt><dd>{selectedEvent && time(selectedEvent.startsAt)}</dd></div><div><dt>Sala</dt><dd>{selectedEvent?.hall.replace("Sala ", "")}</dd></div><div><dt>Rząd</dt><dd>{row ?? "—"}</dd></div><div><dt>Fotel</dt><dd>{seatNumber ?? "—"}</dd></div></dl>
          <p className="booking-price">{purchased ? "Zapłacono" : "Cena biletu"}: <strong>{money(reservation?.amount ?? selectedEvent?.price ?? 0)}</strong></p>
          {!reservation ? <>
            {selectedEvent && <WaitlistPanel key={selectedEvent.id} eventId={selectedEvent.id} soldOut={soldOut}/>}
            {!soldOut && <><p className="reservation-explainer">Wybierz fotel i podaj dane. Po rezerwacji zapłać kartą przed końcem odliczania.</p>
            <form onSubmit={submit} aria-label="Rezerwacja fotela">
              <p className="form-caption">{selectedSeat ? `Twój wybór: Rząd ${row}, miejsce ${seatNumber}` : "Najpierw wybierz wolny fotel na mapie."}</p>
              <label htmlFor="customer-name">Twoje imię</label><input id="customer-name" name="customerName" placeholder="np. Aleksandra" autoComplete="given-name" value={name} onChange={(e)=>setName(e.target.value)} required maxLength={100} disabled={busy}/>
              <label htmlFor="customer-email">Adres e-mail</label><input id="customer-email" name="email" type="email" placeholder="ty@przyklad.pl" autoComplete="email" value={email} onChange={(e)=>setEmail(e.target.value)} required maxLength={254} disabled={busy}/>
              {loyaltyHint}
              <button className="primary-button" type="submit" disabled={!selectedSeat || mapLoading || busy}>{busy ? "Rezerwujemy fotel…" : "Zarezerwuj"}</button>
              <p className="privacy-note">E-mail służy obsłudze rezerwacji, konta punktowego i wysyłce biletu.</p>
            </form></>}
          </> : purchased ? <div className="ticket-content">
            <p className="ticket-confirmation">Zakup potwierdzony.</p>
            <div className="ticket-code"><span>Kod biletu</span><strong data-testid="ticket-code">{reservation.code}</strong><p>Zachowaj kod lub wydrukuj bilet.</p></div>
            <dl className="payment-summary"><div><dt>Zapłacono kartą</dt><dd>{money(reservation.cardAmount)}</dd></div><div><dt>Zapłacono punktami</dt><dd>{reservation.pointsUsed} pkt ({money(reservation.pointsUsed)})</dd></div><div><dt>Zebrane punkty</dt><dd>{reservation.loyaltyStatus === "pending" ? "Naliczamy…" : `${reservation.pointsEarned ?? 0} pkt`}</dd></div></dl>
            {reservation.loyaltyStatus === "pending" && <p className="privacy-note" role="status">Zakup jest potwierdzony. Kończymy naliczanie punktów i przygotowujemy mail z biletem.</p>}
            {reservation.emailStatus !== "none" && <p className="privacy-note" role="status">{reservation.emailStatus === "delivered" ? "Mail z biletem został doręczony." : reservation.emailStatus === "accepted" ? "Mail z biletem został przekazany do wysyłki." : ["bounced", "failed"].includes(reservation.emailStatus) ? "Nie udało się doręczyć maila. Twój bilet pozostaje ważny — możesz go wydrukować tutaj." : reservation.emailStatus === "review" ? "Wysyłka maila wymaga sprawdzenia przez obsługę kina. Bilet możesz wydrukować tutaj." : "Mail z biletem czeka na wysłanie."}</p>}
            <button className="primary-button" onClick={()=>window.print()}>Drukuj bilet</button><button className="text-button" onClick={reset}>Wybierz kolejny seans</button>
          </div> : reservation.status === "expired" ? <div className="expired-content" role="status"><p>Rezerwacja wygasła, fotel wrócił do puli</p><span>Możesz ponownie wybrać dostępne miejsce.</span><p>{reservation.refundStatus === "refunded" ? "Płatność została zwrócona na kartę." : reservation.refundStatus === "failed" ? "Zwrot wymaga pomocy kina. Zachowaj identyfikator rezerwacji: " + reservation.reservationId : reservation.refundStatus === "pending" ? "Zwrot płatności jest w toku." : "Jeśli płatność dotrze po terminie, zostanie automatycznie zwrócona."}</p><button className="text-button" onClick={() => { setConfirmationDelayed(false); setPollAttempt((n) => n + 1); setLoadAttempt((n) => n + 1); }}>Sprawdź ponownie</button><button className="primary-button" onClick={reset}>Wybieram ponownie</button></div> : <div className="active-content">
            {returnMode === "cancel" && <p role="status">Płatność została przerwana. Możesz spróbować ponownie przed końcem rezerwacji.</p>}
            <div className="countdown"><span>Trzymamy Twój fotel jeszcze</span><strong role="timer" aria-label="Pozostały czas rezerwacji">{String(Math.floor(seconds/60)).padStart(2,"0")}:{String(seconds%60).padStart(2,"0")}</strong><p>{seconds === 0 ? "Sprawdzamy ważność rezerwacji na serwerze…" : "Zamień rezerwację w bilet, zanim upłynie czas."}</p></div>
            {!awaitingPayment && <div className="loyalty-control">{loyaltyHint}<label htmlFor="use-points">Użyj punktów</label><div className="points-entry"><input id="use-points" type="number" inputMode="numeric" min="0" max={reservation.checkoutLocked ? reservation.pointsUsed : limit} step="1" value={pointsInput} onChange={e => setPointsInput(e.target.value)} disabled={busy || reservation.checkoutLocked || balance === null} aria-describedby="points-hint" aria-invalid={!pointsValid}/><button type="button" className="text-button" disabled={busy || reservation.checkoutLocked || balance === null || limit === 0} onClick={() => setPointsInput(String(limit))}>Użyj maks.</button></div><p id="points-hint" className="privacy-note">{reservation.checkoutLocked ? "Liczba punktów jest ustalona dla rozpoczętej płatności." : `Możesz użyć do ${limit} pkt, maksymalnie połowę ceny biletu.`} 1 pkt = 1 gr.</p>{!pointsValid && <p className="points-error" role="alert">Wpisz liczbę całkowitą od 0 do {limit}.</p>}<dl className="payment-summary"><div><dt>Punktami</dt><dd>{usedPoints} pkt ({money(usedPoints)})</dd></div><div><dt>Do dopłaty kartą</dt><dd>{money(cardAmount)}</dd></div><div><dt>Zbierzesz za zakup</dt><dd>{earnedPoints(cardAmount)} pkt</dd></div></dl></div>}
            {awaitingPayment ? <div role="status"><p>{confirmationDelayed ? "Potwierdzenie płatności trwa dłużej. Nadal sprawdzamy jej status." : "Płatność w toku… Czekamy na potwierdzenie."}</p>{confirmationDelayed && <button className="primary-button" onClick={() => { setConfirmationDelayed(false); setPollAttempt((n) => n + 1); setLoadAttempt((n) => n + 1); }}>Sprawdź ponownie</button>}</div> : <button className="primary-button" disabled={busy || seconds === 0 || !pointsValid} onClick={buy}>{busy ? "Przechodzimy do płatności…" : `Zapłać ${money(cardAmount)}`}</button>}<p className="privacy-note">Płatność kartą przez Stripe · tryb testowy</p>
          </div>}
        </aside>
      </div>}
    </main>
  </div>;
}
