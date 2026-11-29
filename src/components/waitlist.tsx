"use client";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "@/lib/client-api";
import type { WaitlistView } from "@/lib/types";

export function WaitlistPanel({ eventId, soldOut = false, initialId }: { eventId?: string; soldOut?: boolean; initialId?: string }) {
  const [id, setId] = useState(initialId ?? "");
  const [view, setView] = useState<WaitlistView | null>(null);
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const key = `kadr.waitlist.${eventId}`;
  useEffect(() => {
    if (!initialId && eventId) try { setId(localStorage.getItem(key) ?? ""); } catch { /* storage optional */ }
    setReady(true);
  }, [initialId, eventId, key]);
  useEffect(() => {
    if (!id) return;
    let alive = true, pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const { data } = await api<WaitlistView>(`/api/waitlist/${encodeURIComponent(id)}`);
        if (alive) { setView(data); setError(""); }
      } catch (e) { if (alive) setError(e instanceof Error ? e.message : "Nie udało się sprawdzić listy."); }
      finally { pending = false; }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    window.addEventListener("focus", refresh);
    return () => { alive = false; clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [id]);
  async function join(event: FormEvent) {
    event.preventDefault();
    if (busy || !eventId) return;
    setBusy(true); setError("");
    try {
      const { data } = await api<{ waitlistId: string; position: number }>(`/api/events/${encodeURIComponent(eventId)}/waitlist`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, customerName: name }) });
      setId(data.waitlistId); setView({ status: "waiting", position: data.position }); setEmail(""); setName("");
      try { localStorage.setItem(key, data.waitlistId); } catch { /* direct link still works */ }
    } catch (e) { setError(e instanceof Error ? e.message : "Nie udało się zapisać na listę."); }
    finally { setBusy(false); }
  }
  async function leave() {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const { data } = await api<WaitlistView>(`/api/waitlist/${id}`, { method: "DELETE" });
      setView(data);
    } catch (e) { setError(e instanceof Error ? e.message : "Nie udało się wypisać z listy."); }
    finally { setBusy(false); }
  }
  function again() {
    try { localStorage.removeItem(key); } catch { /* optional */ }
    setId(""); setView(null); setOpen(false); setError("");
  }
  if (!ready || (!soldOut && !id)) return null;
  return <section className="waitlist-panel" aria-label="Lista oczekujących">
    <h3>Lista oczekujących</h3>
    {error && <p role="alert" className="points-error">{error}</p>}
    {id ? <>
      <div role="status" aria-live="polite">
        {!view ? <p>Sprawdzamy Twoje miejsce w kolejce…</p> : view.status === "waiting" ? <><p>Twoje miejsce w kolejce: <strong>{view.position}</strong></p><p>Gdy zwolni się fotel, dostaniesz mail z linkiem do płatności. Pozycja może się zmieniać, gdy kolejne osoby otrzymają ofertę.</p></> : view.status === "offered" ? <><p><strong>Mamy dla Ciebie fotel!</strong></p><p>Zapłać do <time dateTime={view.offerExpiresAt}>{new Date(view.offerExpiresAt!).toLocaleString("pl-PL", { timeZone: "Europe/Warsaw" })}</time>. Możesz użyć punktów.</p></> : view.status === "done" ? <p>Bilet został kupiony. Do zobaczenia w kinie!</p> : view.status === "left" ? <p>Wypisano Cię z listy oczekujących.</p> : <p>Oferta wygasła lub nie udało się doręczyć maila. Fotel trafił do kolejnej osoby.</p>}
      </div>
      {view?.reservationId && ["offered", "done"].includes(view.status) && <a className="primary-button" href={`/platnosc/${view.reservationId}`}>{view.status === "done" ? "Zobacz bilet" : "Przejdź do płatności"}</a>}
      {view && ["waiting", "offered"].includes(view.status) && <button className="text-button" disabled={busy} onClick={leave}>{busy ? "Wypisujemy…" : "Wypisz mnie"}</button>}
      <p className="privacy-note"><a href={`/lista/${id}`}>Twój link do listy</a> — zachowaj go i traktuj jak prywatny link do rezerwacji.</p>
      {eventId && view && ["left", "missed"].includes(view.status) && <button className="text-button" onClick={again}>Zamknij wpis</button>}
    </> : <>
      <p>Wszystkie miejsca są zajęte. Zapisz się, a powiadomimy Cię, gdy zwolni się fotel.</p>
      {!open ? <button className="primary-button" onClick={() => setOpen(true)}>Powiadom mnie</button> : <form onSubmit={join} aria-label="Zapis na listę oczekujących">
        <label htmlFor="waitlist-name">Twoje imię</label><input id="waitlist-name" autoComplete="given-name" value={name} onChange={e => setName(e.target.value)} required maxLength={100} disabled={busy}/>
        <label htmlFor="waitlist-email">Adres e-mail</label><input id="waitlist-email" type="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} required maxLength={254} disabled={busy}/>
        <button className="primary-button" type="submit" disabled={busy}>{busy ? "Zapisujemy…" : "Zapisz mnie"}</button>
        <p className="privacy-note">Użyjemy adresu do powiadomienia o rezerwacji. Możesz wypisać się w każdej chwili.</p>
      </form>}
    </>}
  </section>;
}
