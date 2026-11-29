import { Cinema } from "@/components/cinema";
import { notFound } from "next/navigation";
import { reservationId } from "@/server/validation";
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!reservationId.safeParse(id).success) notFound();
  return <Cinema initialReservationId={id}/>;
}
