import { notFound } from "next/navigation";
import { listarPlanosAdmin } from "@/lib/endurance/plan-admin";
import { situacaoDaVersao, versaoEditavel } from "@/lib/endurance/plan-rules";
import VersionForm from "./version-form";

export const dynamic = "force-dynamic";

/**
 * Criação de versão e edição de rascunho na mesma rota.
 *
 * `?editar=<id>` só é aceito se a versão for mesmo editável AGORA — a
 * verificação é refeita aqui, e de novo na action. Um link antigo para um
 * rascunho que já entrou em vigor cai no modo de criação em vez de abrir um
 * formulário que a action vai recusar no envio.
 */
export default async function VersaoPage({
  params,
  searchParams,
}: {
  params: Promise<{ planId: string }>;
  searchParams: Promise<{ editar?: string }>;
}) {
  const { planId } = await params;
  const { editar } = await searchParams;

  const plano = (await listarPlanosAdmin()).find((p) => p.id === planId);
  if (!plano) notFound();

  const agora = new Date();
  const vigente =
    plano.versoes.find((v) => situacaoDaVersao(v, agora) === "vigente") ?? null;

  const alvo = editar ? plano.versoes.find((v) => v.id === editar) : undefined;
  const rascunho =
    alvo && versaoEditavel(alvo, agora).editavel
      ? { id: alvo.id, version: alvo.version, dados: alvo.dados }
      : null;

  return (
    <VersionForm
      planId={plano.id}
      planName={plano.name}
      versaoAtual={vigente?.dados ?? null}
      rascunho={rascunho}
    />
  );
}
