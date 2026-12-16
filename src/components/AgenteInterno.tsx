import { useState, useRef, useEffect } from "react";
import { Sparkles, Send, X, Loader2 } from "lucide-react";
import { api } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";

// Manter em sincronia com AGENTE_NOME no backend (api/_lib/agente_interno.js).
const NOME = "Mia";

type Msg = { papel: "usuario" | "assistente"; texto: string };

export function AgenteInterno() {
  const { perfil, pode } = useAuth();
  const [aberto, setAberto] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [carregando, setCarregando] = useState(false);
  const fimRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fimRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [msgs, carregando, aberto]);

  // Mesma permissão do backend (lança ocorrência pedagógica).
  if (!pode("pedagogico")) return null;

  const saudacao: Msg = {
    papel: "assistente",
    texto: `Oi! Sou a ${NOME}. Me passe os alunos (código ou CPF) e o texto do informativo que eu lanço nas ocorrências. Sempre te mostro a lista e confirmo com você antes de gravar.`,
  };

  async function enviar() {
    const texto = input.trim();
    if (!texto || carregando) return;
    const novo: Msg[] = [...msgs, { papel: "usuario", texto }];
    setMsgs(novo);
    setInput("");
    setCarregando(true);
    try {
      const r = await api<{ texto: string }>("crm", {
        acao: "agente_interno",
        unidade: perfil?.unit_id,
        mensagens: novo,
      });
      setMsgs([...novo, { papel: "assistente", texto: r.texto || "(sem resposta)" }]);
    } catch (e: any) {
      setMsgs([...novo, { papel: "assistente", texto: `⚠️ ${e?.message || "Erro ao falar com o servidor."}` }]);
    } finally {
      setCarregando(false);
    }
  }

  const lista = msgs.length ? msgs : [saudacao];

  return (
    <>
      {!aberto && (
        <button
          onClick={() => setAberto(true)}
          aria-label={`Abrir assistente ${NOME}`}
          className="fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-full bg-sidebar-primary px-4 py-3 text-sidebar-primary-foreground shadow-lg transition-transform hover:scale-105 focus:outline-none focus:ring-2 focus:ring-sidebar-primary"
        >
          <Sparkles className="h-5 w-5" />
          <span className="hidden text-sm font-medium sm:inline">{NOME}</span>
        </button>
      )}

      {aberto && (
        <div className="fixed inset-x-0 bottom-0 z-50 flex h-[85vh] flex-col overflow-hidden rounded-t-2xl border bg-card shadow-2xl sm:inset-x-auto sm:bottom-5 sm:right-5 sm:h-[32rem] sm:w-96 sm:rounded-2xl">
          <div className="flex items-center justify-between border-b bg-sidebar-primary px-4 py-3 text-sidebar-primary-foreground">
            <div className="flex items-center gap-2">
              <Sparkles className="h-5 w-5" />
              <div>
                <p className="text-sm font-semibold leading-none">{NOME}</p>
                <p className="mt-0.5 text-[11px] opacity-80">Assistente interna · informativos</p>
              </div>
            </div>
            <button onClick={() => setAberto(false)} aria-label="Fechar" className="rounded-md p-1 hover:bg-black/10">
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto p-3">
            {lista.map((m, i) => (
              <div key={i} className={cn("flex", m.papel === "usuario" ? "justify-end" : "justify-start")}>
                <div
                  className={cn(
                    "max-w-[85%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm",
                    m.papel === "usuario" ? "bg-sidebar-primary text-sidebar-primary-foreground" : "border bg-background"
                  )}
                >
                  {m.texto}
                </div>
              </div>
            ))}
            {carregando && (
              <div className="flex justify-start">
                <div className="flex items-center gap-2 rounded-2xl border bg-background px-3 py-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> {NOME} está pensando…
                </div>
              </div>
            )}
            <div ref={fimRef} />
          </div>

          <div className="border-t p-2">
            <div className="flex items-end gap-2">
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    enviar();
                  }
                }}
                rows={1}
                placeholder="Ex.: lança um informativo nos alunos 14017 e 14122: ..."
                className="max-h-28 min-h-[2.5rem] flex-1 resize-none rounded-lg border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-sidebar-primary"
              />
              <button
                onClick={enviar}
                disabled={carregando || !input.trim()}
                aria-label="Enviar"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
