import { WaitlistPanel } from "@/components/waitlist";
import { notFound } from "next/navigation";
import { reservationId } from "@/server/validation";
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!reservationId.safeParse(id).success) notFound();
  return <main className="standalone-error"><a href="/" className="brand">Kino KADR</a><h1>Twoja lista oczekujących</h1><WaitlistPanel initialId={id}/><a className="text-button" href="/">Wróć do repertuaru</a></main>;
}
