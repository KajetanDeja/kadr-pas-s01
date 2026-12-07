import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Dokumentacja API i MCP | Kino KADR" };

const endpoints = [
  ["GET /events", "200", "Tablica wydarzeń w kolejności od najwcześniejszego seansu. Format jak w publicznym API."],
  ["GET /events/:id", "200", "{ event, takenSeats, seats, soldOut }, zgodnie z publicznym API. Wolne fotele to seats pomniejszone o takenSeats."],
  ["POST /reservations", "201", "Przyjmuje { eventId, seatId, customerName, email }. Zwraca { reservationId, expiresAt }."],
  ["POST /reservations/:id/confirm", "200", "Zwraca { code }. Ten sam kod przy ponowieniu także po upływie TTL. Wygasła rezerwacja zwraca 410. Sprzedaż trafia do rozliczenia z partnerem."],
  ["GET /reservations/:id", "200", "Zwraca { status, expiresAt, code? }. Statusy to held, paid i expired. Kod pojawia się po zakupie."],
  ["POST /webhooks", "201", "Przyjmuje { url }. Zwraca { webhookId, secret }. Zapisz sekret po rejestracji."],
  ["DELETE /webhooks/:id", "204", "Wyłącza kolejne wysyłki i ponowienia na ten adres."]
];

const tools = [
  ["search_events", "{ query?, date? }", "Zwraca { events }. query szuka w tytule i gatunku, date to RRRR-MM-DD w strefie Europe/Warsaw."],
  ["get_seats", "{ eventId }", "Zwraca dane seansu, listy foteli i availableSeats."],
  ["reserve_seat", "{ eventId, seatId, customerName, email }", "Zwraca { reservationId, expiresAt, paymentUrl }. Użytkownik otwiera link i sam rozpoczyna płatność w Stripe."],
  ["get_reservation", "{ reservationId }", "Zwraca { status, expiresAt, code? } dla rezerwacji należącej do klucza."]
];

const purchaseEvent = {
  id: "5ade14b0-40be-46ad-be64-c727f33e8e34",
  type: "ticket.purchased",
  createdAt: "2026-12-06T14:01:05.000Z",
  data: {
    reservationId: "abe18312-574a-4cc9-9fc9-ced27561bbca",
    eventId: "orbita",
    seatId: "A1",
    expiresAt: "2026-12-06T14:15:00.000Z",
    code: "KADR-..."
  }
};

const signatureExample = `import { createHmac, timingSafeEqual } from "node:crypto"

export function verify(secret, timestamp, signature, rawBody) {
  if (!/^\\d+$/.test(timestamp ?? "") || !/^[a-f0-9]{64}$/.test(signature ?? "")) return false
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) return false
  const expected = createHmac("sha256", secret)
    .update(timestamp + ".")
    .update(rawBody)
    .digest()
  return timingSafeEqual(expected, Buffer.from(signature, "hex"))
}`;

const block = "overflow-x-auto rounded-md border border-[var(--line)] bg-[var(--paper)] p-4 text-sm";

export default function Docs() {
  return (
    <main className="mx-auto max-w-5xl space-y-10 px-5 py-10 sm:px-10">
      <header className="space-y-4 border-b-2 border-burgundy pb-6">
        <Link href="/" className="text-sm font-bold text-burgundy underline">Kino KADR</Link>
        <h1>Dokumentacja integracji partnerskiej</h1>
        <p>Dodaj repertuar do swojego serwisu, sprzedawaj bilety lub podłącz asystenta rezerwacji.</p>
        <nav aria-label="Spis treści" className="flex flex-wrap gap-x-6 gap-y-2 font-semibold text-burgundy">
          <a href="#api" className="underline">API</a>
          <a href="#webhooki" className="underline">Webhooki</a>
          <a href="#mcp" className="underline">MCP</a>
        </nav>
      </header>

      <section id="api" className="space-y-4">
        <h2>API partnera</h2>
        <p>Ścieżka bazowa to <code>/api/partner/v1</code>. Każde żądanie REST i MCP wymaga <code>Authorization: Bearer &lt;klucz&gt;</code>. Na klucz przypada 60 żądań w 60-sekundowym oknie, łącznie dla obu interfejsów. Po wyczerpaniu limitu otrzymasz <code>429</code> i <code>Retry-After</code> w sekundach.</p>
        <dl className="space-y-3">
          {endpoints.map(([path, status, description]) => (
            <div key={path} className="space-y-1 border-b border-[var(--line)] pb-3">
              <dt className="break-all font-semibold text-burgundy"><code>{path}</code> · {status}</dt>
              <dd>{description}</dd>
            </div>
          ))}
        </dl>
        <p>Żądania z ciałem przyjmują <code>Content-Type: application/json</code>. Czas zwracamy w ISO 8601 (UTC), a ceny w groszach. Identyfikatory seansów i foteli pobierz z repertuaru. Do tworzenia rezerwacji możesz dodać <code>Idempotency-Key</code> (od 1 do 255 znaków ASCII bez spacji). Przez 24 godziny ponowienie tych samych danych z tym samym kluczem zwraca pierwotny identyfikator i termin. Inne dane zwracają <code>409 IDEMPOTENCY_CONFLICT</code>. Klucz utrwalamy przy udanej rezerwacji, więc po odmowie można ponowić próbę.</p>
        <p>Błędy HTTP mają format <code>{'{ "error": { "code": "...", "message": "..." } }'}</code>. Typowe odmowy to <code>401</code> dla nieprawidłowego klucza, <code>404</code> dla nieznanego lub cudzego zasobu, <code>409</code> dla zajętego fotela lub pierwszeństwa listy oczekujących i <code>410</code> dla wygasłej rezerwacji. Status <code>5xx</code> oznacza błąd serwera.</p>
        <pre className={block}><code>{`curl "$BASE/api/partner/v1/reservations" \\
  -H "Authorization: Bearer $PARTNER_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: booking-123" \\
  --data '{"eventId":"orbita","seatId":"A1","customerName":"Anna Kowalska","email":"anna@example.com"}'`}</code></pre>
      </section>

      <section id="webhooki" className="space-y-4">
        <h2>Webhooki</h2>
        <p>Zarejestruj publiczny adres HTTPS z rekordem IPv4. Każdy aktywny adres otrzymuje zdarzenia rezerwacji założonych jego kluczem przez REST i MCP. <code>ticket.purchased</code> oznacza sprzedaż potwierdzoną przez partnera albo opłaconą przez klienta. <code>reservation.expired</code> oznacza upływ terminu bez zakupu i zawiera te same pola w <code>data</code> poza <code>code</code>.</p>
        <pre className={block}><code>{JSON.stringify(purchaseEvent, null, 2)}</code></pre>
        <p><code>X-Timestamp</code> zawiera czas próby wysyłki w sekundach Unix. <code>X-Signature</code> zawiera HMAC-SHA256 w zapisie szesnastkowym. Podpis obejmuje znacznik czasu, kropkę i dokładne bajty odebranego ciała. Sprawdź podpis przed parsowaniem JSON. Przykład odrzuca znaczniki starsze lub nowsze o ponad pięć minut.</p>
        <pre className={block}><code>{signatureExample}</code></pre>
        <p>Zwróć <code>2xx</code> po przyjęciu. Przy błędzie system ponawia wysyłkę z rosnącą przerwą do godziny. Powtórzenie zachowuje identyfikator zdarzenia i dostaje aktualny podpis. Użyj <code>id</code> do deduplikacji. Przekierowania są traktowane jako nieudana dostawa.</p>
      </section>

      <section id="mcp" className="space-y-4">
        <h2>Asystent MCP</h2>
        <p>Połącz klienta przez Streamable HTTP z <code>/api/mcp</code> przy użyciu tego samego nagłówka Bearer. Wynik narzędzia zawiera JSON w polu tekstowym MCP. Odmowy narzędzia zawierają <code>isError: true</code>, szczegóły w <code>error</code> i używają formatu odpowiedzi MCP.</p>
        <dl className="space-y-3">
          {tools.map(([name, args, description]) => (
            <div key={name} className="space-y-1 border-b border-[var(--line)] pb-3">
              <dt className="break-words font-semibold text-burgundy"><code>{name}</code> <code>{args}</code></dt>
              <dd>{description}</dd>
            </div>
          ))}
        </dl>
        <p>Przekaż <code>paymentUrl</code> wyłącznie klientowi. Numer <code>reservationId</code> służy do sprawdzania stanu przez API lub MCP. Płatność za rezerwację MCP odbywa się na stronie KADR i w Stripe. Potwierdzenie przez REST zwróci dla niej <code>409 PAYMENT_REQUIRED</code>. Klient MCP może użyć <code>Idempotency-Key</code> w żądaniu <code>reserve_seat</code>. Próba użycia tego samego klucza do sprzedaży w drugim kanale powoduje konflikt.</p>
        <pre className={block}><code>{`npx @modelcontextprotocol/inspector --cli "$BASE/api/mcp" \\
  --transport http --method tools/list --header "Authorization: Bearer $PARTNER_KEY"`}</code></pre>
      </section>
    </main>
  );
}
