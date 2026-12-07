import Link from "next/link";
import type { Metadata } from "next";
import { ShieldAlert } from "lucide-react";
import { requirePlatformAdminPage } from "@/lib/endurance/platform-admin";

export const metadata: Metadata = {
  title: "Administração",
  robots: { index: false, follow: false },
};

/**
 * Casca do painel de plataforma.
 *
 * A guarda mora no layout, que roda antes de qualquer página do segmento:
 * uma página nova dentro de `/admin` já nasce protegida, sem que alguém
 * precise lembrar de repetir a checagem. As server actions têm a sua própria
 * — layout não protege POST.
 */
export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await requirePlatformAdminPage();

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center gap-6 px-6 py-4">
          <span className="flex items-center gap-2 text-sm font-semibold">
            <ShieldAlert className="h-4 w-4 text-amber-600" />
            ENDURANCE · plataforma
          </span>
          <nav className="flex gap-4 text-sm">
            <Link href="/admin/planos" className="hover:underline">
              Planos
            </Link>
            <Link href="/admin/faturas" className="hover:underline">
              Faturas
            </Link>
            <Link href="/admin/auditoria" className="hover:underline">
              Auditoria
            </Link>
          </nav>
          <span className="ml-auto text-xs text-slate-500">
            {session.email}
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-8">{children}</main>

      <footer className="mx-auto max-w-6xl px-6 pb-10 text-xs text-slate-400">
        Preço editado aqui vale para contrato NOVO. Quem já assinou continua na
        versão que assinou.
      </footer>
    </div>
  );
}
