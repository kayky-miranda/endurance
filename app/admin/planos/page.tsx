import { listarPlanosAdmin } from "@/lib/endurance/plan-admin";
import PlanList from "./plan-list";

export const dynamic = "force-dynamic";

export default async function PlanosPage() {
  const planos = await listarPlanosAdmin();
  return <PlanList planos={planos} />;
}
