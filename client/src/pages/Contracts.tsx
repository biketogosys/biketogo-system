import { trpc } from "@/lib/trpc";
import { NewContractModal, PAYMENT_METHODS } from "@/components/NewContractModal";
import { ClientDataDialog } from "@/components/ClientData";
import { usePageParam } from "@/hooks/usePageParam";
import { useDebounced } from "@/hooks/useDebounced";
import { useState, useMemo, useEffect } from "react";
import { toast } from "sonner";
import {
  FileText,
  Loader2,
  ChevronLeft,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Clock,
  RefreshCw,
  Bike,
  Package,
  Camera,
  Download,
  CreditCard,
  Plus,
  Search,
  X,
  Check,
  Trash2,
  Copy,
  Link as LinkIcon,
  Mail,
  NotebookPen,
  CalendarDays,
} from "lucide-react";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { DataTable } from "@/components/ui/data-table";
import type { ColumnDef } from "@tanstack/react-table";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { EmptyState } from "@/components/EmptyState";
import { EarlyReturnNotice } from "@/components/EarlyReturnNotice";
import { useConfirm } from "@/components/ConfirmDialog";
import { friendlyError } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { languages, type Language } from "@/lib/i18n";
import { MAX_PARCELAS } from "@shared/pagamento";

/** Nome do idioma na frase do aviso ("enviado em inglês"). */
const NOME_IDIOMA: Record<Language, string> = { pt: "português", en: "inglês", es: "espanhol" };

const fmtBRL = (v: string | number) =>
  (typeof v === "string" ? parseFloat(v) : v).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });

// ─── Types ────────────────────────────────────────────────────────────────────
type ContractStatus = "pendente" | "ativo" | "parcialmente_devolvido" | "encerrado" | "cancelado";
type AccessoryReturnStatus = "ok" | "danificado" | "perdido" | "roubado";

const contractStatusConfig: Record<
  ContractStatus,
  { label: string; variant: "default" | "secondary" | "destructive" | "outline"; cls: string }
> = {
  pendente: { label: "Pendente", variant: "secondary", cls: "bg-amber-500/20 text-amber-600 border-amber-500/30 dark:text-amber-400" },
  ativo: { label: "Ativo", variant: "default", cls: "bg-emerald-500/20 text-emerald-600 border-emerald-500/30 dark:text-emerald-400" },
  parcialmente_devolvido: {
    label: "Parcialmente Devolvido",
    variant: "secondary",
    cls: "bg-orange-500/20 text-orange-600 border-orange-500/30 dark:text-orange-400",
  },
  encerrado: { label: "Encerrado", variant: "outline", cls: "bg-slate-500/20 text-slate-500 border-slate-500/30 dark:text-slate-400" },
  cancelado: { label: "Cancelado", variant: "destructive", cls: "bg-red-500/20 text-red-600 border-red-500/30 dark:text-red-400" },
};

const accessoryStatusConfig: Record<
  AccessoryReturnStatus,
  { label: string; icon: React.ReactNode; cls: string }
> = {
  ok: { label: "OK", icon: <CheckCircle2 className="h-4 w-4 text-emerald-500" />, cls: "text-emerald-600 dark:text-emerald-400" },
  danificado: {
    label: "Danificado",
    icon: <AlertTriangle className="h-4 w-4 text-amber-500" />,
    cls: "text-amber-600 dark:text-amber-400",
  },
  perdido: { label: "Perdido", icon: <XCircle className="h-4 w-4 text-slate-500" />, cls: "text-slate-500 dark:text-slate-400" },
  roubado: { label: "Roubado", icon: <XCircle className="h-4 w-4 text-red-500" />, cls: "text-red-600 dark:text-red-400" },
};

const rentalStatusLabels: Record<string, string> = {
  pending: "Pendente",
  active: "Ativo",
  returned: "Devolvido",
  overdue: "Atrasado",
  cancelled: "Cancelado",
};

// ─── Status Badge ─────────────────────────────────────────────────────────────
/**
 * Nº da unidade física da bike ("RD-BSC-253"), o mesmo que aparece no Novo
 * Contrato. Pedido da Cassiana (2026-09-14): *"da pra colocar o nº da bike ali?
 * junto do nome dela"*.
 *
 * ⚠️ NÃO usar `bikeSerialNumber`: é o `bikes.serialNumber`, inerte desde
 * 2026-07-24 (auto-preenchido e nunca exibido). Era ele que aparecia na coluna
 * "Nº Série" com textos como "Road Sport - Trek".
 */
function numeroDaBike(r: { bikeUnitNumeros?: string[] | null }): string | null {
  const nums = (r.bikeUnitNumeros ?? []).filter(Boolean);
  return nums.length ? `Nº ${nums.join(", ")}` : null;
}

function ContractStatusBadge({ status }: { status: ContractStatus }) {
  const cfg = contractStatusConfig[status] ?? contractStatusConfig.ativo;
  return (
    <span
      className={`inline-flex items-center rounded-md border px-2.5 py-0.5 text-xs font-semibold ${cfg.cls}`}
    >
      {cfg.label}
    </span>
  );
}

// ─── Close Contract Dialog ────────────────────────────────────────────────────
function CloseContractDialog({
  contractId,
  open,
  onClose,
}: {
  contractId: number;
  open: boolean;
  onClose: () => void;
}) {
  const utils = trpc.useUtils();
  const { data: detail, isLoading } = trpc.contracts.getById.useQuery(
    { id: contractId },
    { enabled: open }
  );

  const [accChecklist, setAccChecklist] = useState<
    Record<number, { status: AccessoryReturnStatus; observacao: string; fotoUrl?: string; uploading?: boolean }>
  >({});

  // Condição de cada bike que ainda está na rua (pedido da dona, 2026-11-29:
  // "tem a opção de descrever o estado dos acessórios, mas não tem da bike").
  // A regra é a mesma do "Devolver" de cada bike: danificada vai para manutenção.
  const [bikeChecklist, setBikeChecklist] = useState<
    Record<number, { condicao: "ok" | "damaged"; observacao: string }>
  >({});
  const bikesNaRua = (detail?.rentals ?? []).filter((r) => r.status === "active" || r.status === "overdue");
  const faltaDescreverBike = bikesNaRua.some(
    (r) => bikeChecklist[r.id]?.condicao === "damaged" && !bikeChecklist[r.id]?.observacao.trim(),
  );
  function marcarBike(rentalId: number, mudanca: Partial<{ condicao: "ok" | "damaged"; observacao: string }>) {
    setBikeChecklist((prev) => ({
      ...prev,
      [rentalId]: {
        condicao: prev[rentalId]?.condicao ?? "ok",
        observacao: prev[rentalId]?.observacao ?? "",
        ...mudanca,
      },
    }));
  }

  async function handleFotoUpload(accId: number, file: File) {
    setAccChecklist((prev) => ({
      ...prev,
      [accId]: { ...prev[accId], status: prev[accId]?.status ?? "ok", observacao: prev[accId]?.observacao ?? "", uploading: true },
    }));
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("bucket", "manutencao");
      const res = await fetch("/api/upload-document", { method: "POST", body: formData });
      if (!res.ok) throw new Error("Upload falhou");
      const { url } = await res.json();
      setAccChecklist((prev) => ({
        ...prev,
        [accId]: { ...prev[accId], fotoUrl: url, uploading: false },
      }));
      toast.success("Foto enviada");
    } catch {
      toast.error("Erro ao enviar foto.");
      setAccChecklist((prev) => ({
        ...prev,
        [accId]: { ...prev[accId], uploading: false },
      }));
    }
  }

  // F10 — encerrando antes do combinado: prévia do recálculo de TODOS os
  // aluguéis ainda abertos do contrato (o encerramento devolve todos de uma vez).
  const [recalcEarly, setRecalcEarly] = useState(true);
  const { data: earlyPreview, isLoading: earlyLoading } =
    trpc.rentals.earlyReturnPreview.useQuery({ contractId }, { enabled: open });

  const closeMutation = trpc.contracts.close.useMutation({
    onSuccess: (res) => {
      const credito = parseFloat(res?.creditAmount ?? "0");
      toast.success(
        credito > 0
          ? `Contrato encerrado. Valor recalculado pelos dias usados (−${fmtBRL(credito)}).`
          : "Contrato encerrado",
      );
      utils.contracts.list.invalidate();
      utils.contracts.getById.invalidate({ id: contractId });
      utils.rentals.earlyReturnPreview.invalidate();
      if (credito > 0) utils.financial.invalidate();
      onClose();
    },
    onError: (e) => toast.error(friendlyError(e, "Erro ao encerrar contrato.")),
  });

  const handleClose = () => {
    const accessories = detail?.accessories?.map((acc) => ({
      id: acc.id,
      status: accChecklist[acc.id]?.status ?? "ok",
      observacao: accChecklist[acc.id]?.observacao ?? "",
      fotoUrl: accChecklist[acc.id]?.fotoUrl,
    }));
    const bikes = bikesNaRua.map((r) => ({
      rentalId: r.id,
      condicao: bikeChecklist[r.id]?.condicao ?? "ok",
      observacao: bikeChecklist[r.id]?.observacao.trim() || undefined,
    }));
    closeMutation.mutate({ id: contractId, accessories, bikes, recalculate: recalcEarly });
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="dialog-mobile sm:max-w-2xl max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 text-emerald-500" />
            Encerrar Contrato #{contractId}
          </DialogTitle>
        </DialogHeader>

        {isLoading ? (
          <div className="space-y-3 py-2">
            {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-11 w-full" />)}
          </div>
        ) : (
          <div className="space-y-6">
            {/* Bikes checklist */}
            <div>
              <h3 className="font-semibold text-sm mb-3 flex items-center gap-2">
                <Bike className="h-4 w-4" /> Bikes vinculadas
              </h3>
              <div className="space-y-3">
                {detail?.rentals?.map((rental) => {
                  const naRua = rental.status === "active" || rental.status === "overdue";
                  const marcada = bikeChecklist[rental.id];
                  const danificada = marcada?.condicao === "damaged";
                  return (
                    <div key={rental.id} className="rounded-md border p-4 space-y-3">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-medium text-sm">
                            {rental.bikeBrand} {rental.bikeModel}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {numeroDaBike(rental) ? `${numeroDaBike(rental)} · ` : ""}{rental.startDate} → {rental.endDate ?? "—"}
                          </p>
                        </div>
                        {naRua ? (
                          <Select
                            value={marcada?.condicao ?? "ok"}
                            onValueChange={(v) => marcarBike(rental.id, { condicao: v as "ok" | "damaged" })}
                          >
                            <SelectTrigger className="w-36 h-8 text-xs shrink-0" aria-label="Condição da bike">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="ok" className="text-xs">
                                <span className="flex items-center gap-1.5">
                                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" /> OK
                                </span>
                              </SelectItem>
                              <SelectItem value="damaged" className="text-xs">
                                <span className="flex items-center gap-1.5">
                                  <AlertTriangle className="h-3.5 w-3.5 text-amber-500" /> Danificada
                                </span>
                              </SelectItem>
                            </SelectContent>
                          </Select>
                        ) : (
                          <span
                            className={`text-xs font-medium px-2 py-1 rounded-md shrink-0 ${
                              rental.status === "returned"
                                ? "bg-emerald-500/20 text-emerald-600 dark:text-emerald-400"
                                : "bg-slate-500/20 text-slate-500 dark:text-slate-400"
                            }`}
                          >
                            {rentalStatusLabels[rental.status] ?? rental.status}
                            {rental.status === "returned" && rental.returnCondition === "damaged" ? " · danificada" : ""}
                          </span>
                        )}
                      </div>
                      {naRua && (
                        <div>
                          <Label className="text-xs text-muted-foreground">
                            {danificada ? "O que aconteceu? A bike vai para manutenção." : "Observação"}
                          </Label>
                          <Textarea
                            className="mt-1 text-sm resize-none"
                            rows={2}
                            placeholder="Descreva o estado da bike..."
                            value={marcada?.observacao ?? ""}
                            onChange={(e) => marcarBike(rental.id, { observacao: e.target.value })}
                            aria-invalid={danificada && !marcada?.observacao.trim()}
                          />
                          {danificada && !marcada?.observacao.trim() && (
                            <p className="text-xs text-destructive mt-1">Descreva o problema para encerrar.</p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
                {(!detail?.rentals || detail.rentals.length === 0) && (
                  <p className="text-sm text-muted-foreground rounded-md border px-4 py-3">Nenhuma bike vinculada.</p>
                )}
              </div>
              {/* F10 — encerrando antes do combinado: recalcular pelos dias usados */}
              <div className="mt-3">
                <EarlyReturnNotice
                  data={earlyPreview}
                  loading={earlyLoading}
                  recalculate={recalcEarly}
                  onRecalculateChange={setRecalcEarly}
                />
              </div>
            </div>

            {/* Accessories checklist */}
            {detail?.accessories && detail.accessories.length > 0 && (
              <div>
                <h3 className="font-semibold text-sm mb-3 flex items-center gap-2">
                  <Package className="h-4 w-4" /> Checklist de Acessórios
                </h3>
                <div className="space-y-3">
                  {detail.accessories.map((acc) => (
                    <div key={acc.id} className="rounded-md border p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="font-medium text-sm">
                            {acc.accessoryName ?? `Acessório #${acc.accessoryId}`}{" "}
                            <span className="text-muted-foreground font-normal">× {acc.qty}</span>
                          </p>
                          {(acc as any).serialNumber && (
                            <p className="text-xs text-muted-foreground mt-0.5">
                              Nº Série: <span className="font-mono">{(acc as any).serialNumber}</span>
                            </p>
                          )}
                        </div>
                        <Select
                          value={accChecklist[acc.id]?.status ?? acc.status ?? "ok"}
                          onValueChange={(v) =>
                            setAccChecklist((prev) => ({
                              ...prev,
                              [acc.id]: {
                                ...prev[acc.id],
                                status: v as AccessoryReturnStatus,
                                observacao: prev[acc.id]?.observacao ?? "",
                              },
                            }))
                          }
                        >
                          <SelectTrigger className="w-36 h-8 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {(["ok", "danificado", "perdido", "roubado"] as AccessoryReturnStatus[]).map(
                              (s) => (
                                <SelectItem key={s} value={s} className="text-xs">
                                  <span className="flex items-center gap-1.5">
                                    {accessoryStatusConfig[s].icon}
                                    {accessoryStatusConfig[s].label}
                                  </span>
                                </SelectItem>
                              )
                            )}
                          </SelectContent>
                        </Select>
                      </div>
                      <div>
                        <Label className="text-xs text-muted-foreground">Observação</Label>
                        <Textarea
                          className="mt-1 text-sm resize-none"
                          rows={2}
                          placeholder="Descreva o estado do acessório..."
                          value={accChecklist[acc.id]?.observacao ?? ""}
                          onChange={(e) =>
                            setAccChecklist((prev) => ({
                              ...prev,
                              [acc.id]: {
                                ...prev[acc.id],
                                status: prev[acc.id]?.status ?? "ok",
                                observacao: e.target.value,
                              },
                            }))
                          }
                        />
                      </div>
                      {/* Foto do dano — só aparece se status ≠ ok */}
                      {(accChecklist[acc.id]?.status ?? acc.status ?? "ok") !== "ok" && (
                        <div>
                          <Label className="text-xs text-muted-foreground">Foto do dano (opcional)</Label>
                          <div className="mt-1 flex items-center gap-2">
                            <label className="cursor-pointer">
                              <input
                                type="file"
                                accept="image/*"
                                className="hidden"
                                onChange={(e) => {
                                  const file = e.target.files?.[0];
                                  if (file) handleFotoUpload(acc.id, file);
                                }}
                              />
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="pointer-events-none"
                                disabled={accChecklist[acc.id]?.uploading}
                              >
                                {accChecklist[acc.id]?.uploading ? (
                                  <Loader2 className="h-3 w-3 animate-spin mr-1" />
                                ) : (
                                  <Camera className="h-3 w-3 mr-1" />
                                )}
                                {accChecklist[acc.id]?.fotoUrl ? "Trocar foto" : "Enviar foto"}
                              </Button>
                            </label>
                            {accChecklist[acc.id]?.fotoUrl && (
                              <a
                                href={accChecklist[acc.id]!.fotoUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-xs text-primary underline underline-offset-2 truncate max-w-[180px] hover:text-primary/80 transition-colors"
                              >
                                Ver foto
                              </a>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            onClick={handleClose}
            disabled={closeMutation.isPending || faltaDescreverBike}
          >
            {closeMutation.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin mr-2" />
            ) : (
              <CheckCircle2 className="h-4 w-4 mr-2" />
            )}
            Confirmar Encerramento
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Observações internas do contrato ────────────────────────────────────────
/**
 * Caixa de anotação da loja no detalhe do contrato (2026-08-18).
 *
 * ⚠️ **Interno de verdade:** este texto NÃO entra no PDF, nos e-mails nem na
 * página que o cliente abre pelo link. O aviso na tela existe para ela poder
 * escrever à vontade sem medo de o cliente ler.
 *
 * Funciona em QUALQUER status, inclusive encerrado: o `contracts.update` (que
 * exige pendente/ativo) não serve, e por isso há uma procedure própria.
 */
function ObservacoesInternas({
  contractId,
  valor,
}: {
  contractId: number;
  valor: string;
}) {
  const utils = trpc.useUtils();
  // `null` = não editado nesta visita. Distinguir de "" importa: string vazia é
  // uma edição legítima (apagar a observação).
  const [rascunho, setRascunho] = useState<string | null>(null);

  const salvar = trpc.contracts.salvarObservacoes.useMutation({
    onSuccess: () => {
      toast.success("Observações salvas.");
      utils.contracts.getById.invalidate({ id: contractId });
      setRascunho(null);
    },
    onError: (e) => toast.error(friendlyError(e)),
  });

  const texto = rascunho ?? valor;
  const mudou = rascunho !== null && rascunho !== valor;

  return (
    <div>
      <h3 className="font-semibold mb-3 flex items-center gap-2">
        <NotebookPen className="h-4 w-4" /> Observações internas
      </h3>
      <div className="rounded-md border p-4 space-y-2">
        <p className="text-xs text-muted-foreground">
          Só a equipe vê. Não aparece no contrato, no e-mail nem na página do cliente.
        </p>
        <Textarea
          value={texto}
          rows={4}
          className="text-sm resize-none"
          placeholder="Ex.: cliente pediu para entregar na portaria; combinamos devolução às 18h."
          onChange={(e) => setRascunho(e.target.value)}
        />
        <div className="flex justify-end gap-2">
          {mudou && (
            <Button variant="ghost" size="sm" onClick={() => setRascunho(null)}>
              Cancelar
            </Button>
          )}
          <Button
            size="sm"
            disabled={!mudou || salvar.isPending}
            onClick={() => salvar.mutate({ id: contractId, observacoes: rascunho ?? "" })}
          >
            {salvar.isPending ? "Salvando..." : "Salvar"}
          </Button>
        </div>
      </div>
    </div>
  );
}

// // ─── Contract Detail Panel ────────────────────────────────────────────────
// Exportado para a Agenda abrir o contrato sem sair de lá (2026-11-09).
export function ContractDetail({
  contractId,
  onBack,
}: {
  contractId: number;
  onBack: () => void;
}) {
  const confirmDialog = useConfirm();
  const utils = trpc.useUtils();
  const { data, isLoading } = trpc.contracts.getById.useQuery({ id: contractId });
  const [closeOpen, setCloseOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [dadosClienteAberto, setDadosClienteAberto] = useState(false);
  // Q8 — duplicar: um modal só (o período é o passo 1 dele)
  const [dupPayload, setDupPayload] = useState<any>(null);
  const [returnDialogOpen, setReturnDialogOpen] = useState(false);
  const [returnRentalId, setReturnRentalId] = useState<number | null>(null);
  const [returnBikeLabel, setReturnBikeLabel] = useState("");
  const [returnCondition, setReturnCondition] = useState<"ok" | "damaged">("ok");
  const [returnNotes, setReturnNotes] = useState("");
  // F10 — devolução antecipada: prévia do recálculo (servidor é a autoridade)
  const [returnRecalc, setReturnRecalc] = useState(true);
  const { data: returnPreview, isLoading: returnPreviewLoading } =
    trpc.rentals.earlyReturnPreview.useQuery(
      { rentalId: returnRentalId ?? 0 },
      { enabled: returnDialogOpen && returnRentalId != null },
    );

  const recalcMutation = trpc.contracts.updateStatus.useMutation({
    onSuccess: () => {
      toast.success("Status recalculado.");
      utils.contracts.getById.invalidate({ id: contractId });
    },
    onError: (e) => toast.error("Erro: " + e.message),
  });

  // Reenvio manual dos e-mails do contrato. Os disparos automáticos são
  // não-fatais e engolem a falha, então sem este botão um e-mail que o Resend
  // recusou simplesmente nunca chegava e ninguém ficava sabendo.
  // Idioma do reenvio (2026-10-15). `null` = o do cadastro do cliente, que é o
  // que vale quando ela não escolhe nada.
  const [idiomaEmail, setIdiomaEmail] = useState<Language | null>(null);
  const resendEmailMutation = trpc.contracts.resendEmail.useMutation({
    onSuccess: (res, vars) => {
      const lingua = NOME_IDIOMA[(vars.idioma ?? "pt") as Language];
      toast.success(
        `E-mail de ${vars.tipo} enviado em ${lingua}${res.destinatario ? ` para ${res.destinatario}` : ""}.`,
      );
    },
    // O servidor devolve o motivo real (sem e-mail no cadastro, contrato não
    // pago, recusa do Resend): mostrar isso é o ponto do botão.
    onError: (e) => toast.error(friendlyError(e, "Não foi possível enviar o e-mail.")),
  });

  const confirmAllMutation = trpc.rentals.confirmAll.useMutation({
    onSuccess: (res) => {
      toast.success(`${res.confirmed} aluguéis confirmados`);
      utils.contracts.getById.invalidate({ id: contractId });
      utils.contracts.list.invalidate();
    },
    onError: (e) => toast.error(friendlyError(e, "Erro ao confirmar.")),
  });

  const rejectAllMutation = trpc.rentals.rejectAll.useMutation({
    onSuccess: (res) => {
      toast.success(`${res.rejected} aluguéis recusados.`);
      utils.contracts.getById.invalidate({ id: contractId });
      utils.contracts.list.invalidate();
    },
    onError: (e) => toast.error(friendlyError(e, "Erro ao recusar.")),
  });

  const returnRentalMutation = trpc.rentals.returnRental.useMutation({
    onSuccess: (res) => {
      const pv = res?.recalculated;
      const credito = pv ? parseFloat(pv.creditAmount) : 0;
      toast.success(
        pv && credito > 0
          ? `Devolução registrada. Valor recalculado para ${fmtBRL(pv.newTotal)} (−${fmtBRL(pv.creditAmount)}).`
          : "Devolução registrada",
      );
      utils.contracts.getById.invalidate({ id: contractId });
      utils.contracts.list.invalidate();
      utils.rentals.earlyReturnPreview.invalidate();
      if (pv) utils.financial.invalidate();
    },
    onError: (e) => toast.error(friendlyError(e, "Erro ao devolver.")),
  });

  // Forma de pagamento escolhida na hora de RECEBER (devolução) — Cassiana 2026-07-22
  const [payOpen, setPayOpen] = useState(false);
  // Pagamento pode ser DIVIDIDO em várias formas com valor em cada (ex: parte
  // Pix, parte dinheiro) — pedido Cassiana 2026-07-24. Cada linha vira 1 receita.
  // `parcelas` só no crédito (dona, 2026-11-06): quem parcela é a maquininha,
  // aqui só se registra. 1 = à vista.
  const [payLines, setPayLines] = useState<Array<{ method: string; amount: string; parcelas?: number }>>([{ method: "", amount: "" }]);
  const resetPay = () => { setPayOpen(false); setPayLines([{ method: "", amount: "" }]); };
  const confirmPaymentMutation = trpc.contracts.confirmPayment.useMutation({
    onSuccess: (res) => {
      toast.success(`Pagamento confirmado para ${res.paid} aluguel(is). Receita registrada.`);
      resetPay();
      utils.contracts.getById.invalidate({ id: contractId });
      utils.contracts.list.invalidate();
    },
    onError: (e) => toast.error(friendlyError(e, "Erro ao confirmar pagamento.")),
  });

  // Link público de acompanhamento (o mesmo que vai nos e-mails). Buscado só
  // quando ela clica: não precisa pesar o detalhe de todo contrato.
  const [linkAberto, setLinkAberto] = useState(false);
  const { data: tracking } = trpc.contracts.trackingLink.useQuery(
    { id: contractId },
    { enabled: linkAberto },
  );

  const generatePdfMutation = trpc.contracts.generatePdf.useMutation({
    onSuccess: (res) => {
      window.open(res.pdfUrl, "_blank");
      utils.contracts.getById.invalidate({ id: contractId });
      // Outro idioma é cópia avulsa: o PDF que o cliente baixa continua no
      // idioma dele. Sem o aviso ela acharia que trocou o documento do cliente.
      if (!res.oficial) {
        toast.info(`PDF em ${NOME_IDIOMA[res.idioma as Language]} aberto só para consulta. O do cliente continua no idioma do cadastro.`);
      }
    },
    onError: (e) => toast.error(friendlyError(e, "Erro ao gerar PDF.")),
  });

  if (isLoading) {
    return (
      <div className="p-6 space-y-4">
        <Skeleton className="h-7 w-56" />
        <div className="bg-card border border-border rounded-xl p-5 space-y-3">
          {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-5 w-full" />)}
        </div>
        <div className="bg-card border border-border rounded-xl p-5 space-y-3">
          {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="text-center py-16 text-muted-foreground space-y-3">
        <p>Contrato não encontrado.</p>
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ChevronLeft className="h-4 w-4 mr-1" /> Voltar
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {dadosClienteAberto && (
        <ClientDataDialog clientId={data.clientId} onClose={() => setDadosClienteAberto(false)} />
      )}
      {/* Header — empilha no mobile (senão os botões colidem com o título) */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ChevronLeft className="h-4 w-4 mr-1" /> Voltar
          </Button>
          <div>
            <h2 className="text-xl font-bold flex items-center gap-2">
              <FileText className="h-5 w-5 text-primary" />
              Contrato #{data.id}
            </h2>
            <p className="text-sm text-muted-foreground">
              Cliente:{" "}
              {data.clientName ? (
                <button
                  type="button"
                  onClick={() => setDadosClienteAberto(true)}
                  title="Ver dados do cliente"
                  className="-my-1 rounded-sm py-1 text-left font-medium text-foreground underline decoration-dotted underline-offset-4 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {data.clientName}
                </button>
              ) : (
                <span className="font-medium text-foreground">#{data.clientId}</span>
              )}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <ContractStatusBadge status={data.status as ContractStatus} />
          {["pendente", "ativo", "parcialmente_devolvido"].includes(data.status) && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setEditOpen(true)}
            >
              <FileText className="h-4 w-4 mr-1" /> Editar contrato
            </Button>
          )}
          {/* Q8 — duplicar: vale em QUALQUER status (o caso clássico é repetir
              um contrato já encerrado pro mesmo cliente que voltou). */}
          {(data.rentals ?? []).length > 0 && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                // Agrupa por bike+tamanho: várias unidades da mesma bike viram
                // UMA entrada com quantity somada (as unidades são reatribuídas).
                const byKey = new Map<string, any>();
                for (const r of (data.rentals ?? []) as any[]) {
                  const k = `${r.bikeId}::${r.bikeSizeId ?? "null"}`;
                  const cur = byKey.get(k);
                  if (cur) { cur.quantity += r.quantity ?? 1; continue; }
                  byKey.set(k, {
                    bikeId: r.bikeId,
                    bikeModel: r.bikeModel ?? "",
                    bikeBrand: r.bikeBrand ?? "",
                    bikeSizeId: r.bikeSizeId ?? null,
                    tamanho: r.tamanho ?? "",
                    quantity: r.quantity ?? 1,
                    dailyRate: r.dailyRate ?? "0",
                    startTime: r.startTime ?? null,
                    endTime: r.endTime ?? null,
                  });
                }
                setDupPayload({
                  contractId: data.id,
                  clientId: data.clientId,
                  clientName: data.clientName ?? `Cliente #${data.clientId}`,
                  bikes: Array.from(byKey.values()),
                  accessories: Object.values(
                    (data.accessories ?? []).reduce((acc: any, a: any) => {
                      const variante = a.variante ?? null;
                      const k = `${a.accessoryId}::${variante ?? "__null__"}`;
                      if (!acc[k]) acc[k] = { accessoryId: a.accessoryId, variante, qty: 0 };
                      acc[k].qty += (a.qty ?? 1);
                      return acc;
                    }, {})
                  ),
                });
              }}
            >
              <Copy className="h-4 w-4 mr-1" /> Duplicar
            </Button>
          )}
          {(data.status === "pendente" || data.rentals?.some((r: any) => r.status === "pending")) && (
            <>
              {data.clientStatus && data.clientStatus !== "verified" && (
                <div className="flex items-center gap-1.5 text-xs text-amber-600 bg-amber-50 dark:bg-amber-950/30 dark:text-amber-400 border border-amber-200 dark:border-amber-800 rounded-md px-2.5 py-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0" />
                  <span>Cliente não verificado, verifique antes de confirmar</span>
                </div>
              )}
              <Button
                size="sm"
                onClick={() => confirmAllMutation.mutate({ contractId })}
                disabled={confirmAllMutation.isPending || (data.clientStatus != null && data.clientStatus !== "verified")}
                title={data.clientStatus !== "verified" ? "Cliente precisa ser verificado antes de confirmar" : undefined}
              >
                <CheckCircle2 className="h-4 w-4 mr-1" />
                {confirmAllMutation.isPending ? "Confirmando..." : "Confirmar Reserva"}
              </Button>
              <Button
                size="sm"
                variant="destructive"
                onClick={async () => {
                  if (await confirmDialog({ title: "Recusar reserva?", description: "Todos os aluguéis pendentes serão cancelados.", confirmText: "Recusar", destructive: true }))
                    rejectAllMutation.mutate({ contractId });
                }}
                disabled={rejectAllMutation.isPending}
              >
                <XCircle className="h-4 w-4 mr-1" />
                {rejectAllMutation.isPending ? "Recusando..." : "Recusar Reserva"}
              </Button>
            </>
          )}
          <Button
            variant="outline"
            size="sm"
            // O nome "Recalcular" fazia a Cassiana esperar recálculo de VALOR
            // (2026-07-28). Ele só reavalia ativo/parcial/encerrado — valor se
            // recalcula na devolução (F10).
            title="Reavalia se o contrato está ativo, parcialmente devolvido ou encerrado. Não altera valores."
            onClick={() => recalcMutation.mutate({ id: contractId })}
            disabled={recalcMutation.isPending}
          >
            <RefreshCw className={`h-4 w-4 mr-1 ${recalcMutation.isPending ? "animate-spin" : ""}`} />
            Recalcular status
          </Button>
          <Button
            variant="outline"
            size="sm"
            title="Link para o cliente acompanhar o contrato (sem login)"
            onClick={async () => {
              setLinkAberto(true);
              // O link já pode estar em cache; se não, busca e copia.
              const res = tracking ?? (await utils.contracts.trackingLink.fetch({ id: contractId }));
              try {
                await navigator.clipboard.writeText(res.url || res.path);
                toast.success("Link do cliente copiado.");
              } catch {
                toast.info(res.url || res.path);
              }
            }}
          >
            <LinkIcon className="h-4 w-4 mr-1" /> Link do cliente
          </Button>
          {(() => {
            const semEmail = !data.clientEmail;
            const rentaisPagos = (data.rentals ?? []) as any[];
            const pago = rentaisPagos.length > 0 && rentaisPagos.every((r) => r.paymentStatus === "paid");
            const podeRecibo = data.status === "encerrado" && pago;
            const idiomaCliente = (data.clientIdioma ?? "pt") as Language;
            const idioma = idiomaEmail ?? idiomaCliente;
            return (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={semEmail || resendEmailMutation.isPending}
                    title={semEmail
                      ? "O cliente não tem e-mail no cadastro"
                      : "Reenviar um dos e-mails do contrato para o cliente"}
                  >
                    <Mail className="h-4 w-4 mr-1" />
                    {resendEmailMutation.isPending ? "Enviando..." : "Reenviar e-mail"}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60">
                  {/* Escolher o idioma NÃO fecha o menu: é o primeiro passo,
                      o envio é o item lá embaixo. */}
                  <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                    Idioma do e-mail
                  </DropdownMenuLabel>
                  <DropdownMenuRadioGroup value={idioma} onValueChange={(v) => setIdiomaEmail(v as Language)}>
                    {languages.map((l) => (
                      <DropdownMenuRadioItem key={l.code} value={l.code} onSelect={(e) => e.preventDefault()}>
                        {l.label}
                        {l.code === idiomaCliente && (
                          <span className="ml-auto pl-2 text-[11px] text-muted-foreground">do cliente</span>
                        )}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => resendEmailMutation.mutate({ id: contractId, tipo: "reserva", idioma })}
                  >
                    Reserva (com os termos)
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!podeRecibo}
                    onClick={() => resendEmailMutation.mutate({ id: contractId, tipo: "recibo", idioma })}
                    title={podeRecibo ? undefined : "O recibo só existe com o contrato encerrado e pago"}
                  >
                    Recibo de pagamento
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            );
          })()}
          {data.status !== "encerrado" && data.status !== "cancelado" && data.status !== "pendente" && (
            <Button
              size="sm"
              onClick={() => setCloseOpen(true)}
            >
              <CheckCircle2 className="h-4 w-4 mr-1" /> Encerrar
            </Button>
          )}

        </div>
      </div>

      {/* Pagamento: aparece DEPOIS de ativar (ativo/parcial/encerrado) e enquanto
          não foi pago — a Cassiana recebe na devolução. */}
      {(() => {
        const rentals = (data.rentals ?? []) as any[];
        const jaPago = rentals.length > 0 && rentals.every((r) => r.paymentStatus === "paid");
        const podePagar = ["ativo", "parcialmente_devolvido", "encerrado"].includes(data.status);
        if (!podePagar) return null;
        if (jaPago) {
          return (
            <div className="flex items-center gap-2 p-3 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30">
              <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 flex-shrink-0" />
              <span className="text-sm text-emerald-700 dark:text-emerald-300">Pagamento confirmado.</span>
            </div>
          );
        }
        return (
          <div className="flex items-center gap-2 p-3 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30">
            <CreditCard className="h-4 w-4 text-amber-600 dark:text-amber-400 flex-shrink-0" />
            <span className="text-sm text-amber-700 dark:text-amber-300 flex-1">
              A receber: confirme o pagamento ao recolher a bike.
            </span>
            <Button
              size="sm"
              className="bg-amber-600 hover:bg-amber-700 text-white"
              onClick={() => {
                // pré-preenche 1 linha com o total do contrato (caso comum: 1 forma)
                setPayLines([{ method: "", amount: data.valorTotal ? String(data.valorTotal) : "" }]);
                setPayOpen(true);
              }}
              disabled={confirmPaymentMutation.isPending}
            >
              <CreditCard className="h-4 w-4 mr-1" />
              {confirmPaymentMutation.isPending ? "Confirmando..." : "Confirmar Pagamento"}
            </Button>
          </div>
        );
      })()}

      {/* Dialog de confirmação de pagamento — a forma é escolhida AQUI (na
          devolução/recebimento). Pode DIVIDIR em várias formas com valor em cada
          (ex: parte Pix, parte dinheiro) — cada linha vira 1 receita. */}
      {(() => {
        const total = parseFloat(String(data.valorTotal ?? "0")) || 0;
        const soma = payLines.reduce((s, l) => s + (parseFloat(l.amount) || 0), 0);
        const diff = +(total - soma).toFixed(2);
        const linhasValidas = payLines.filter((l) => l.method && (parseFloat(l.amount) || 0) > 0);
        // Uma forma só: não exige valor (usa o total). Várias: exige valor em cada.
        const single = payLines.length === 1;
        const podeConfirmar = single
          ? !!payLines[0].method || payLines[0].amount === "" // 1 forma: método opcional (mantém comportamento antigo)
          : linhasValidas.length === payLines.length && Math.abs(diff) < 0.01;
        const fmt = (n: number) => n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        return (
      <Dialog open={payOpen} onOpenChange={(o) => { if (!o) resetPay(); }}>
        <DialogContent className="dialog-mobile sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CreditCard className="h-5 w-5 text-primary" /> Confirmar Pagamento
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Total do contrato: <span className="font-semibold text-foreground tabular-nums">R$ {fmt(total)}</span>.
              A receita será registrada automaticamente (uma por forma).
            </p>

            <div className="space-y-2">
              <Label className="block text-xs">Formas de pagamento</Label>
              {payLines.map((line, i) => (
                <div key={i} className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <Select
                    value={line.method}
                    // Trocar de crédito para outra forma descarta as parcelas.
                    onValueChange={(v) => setPayLines((prev) => prev.map((l, j) => j === i
                      ? { ...l, method: v, parcelas: v === "credit_card" ? l.parcelas : undefined }
                      : l))}
                  >
                    <SelectTrigger className="text-sm flex-1 min-w-0"><SelectValue placeholder="Forma" /></SelectTrigger>
                    <SelectContent>
                      {PAYMENT_METHODS.filter((p) => p.value === line.method || !payLines.some((l) => l.method === p.value))
                        .map((p) => (<SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>))}
                    </SelectContent>
                  </Select>
                  <div className="relative w-28 shrink-0">
                    <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">R$</span>
                    <Input
                      type="number" min={0} step="0.01" inputMode="decimal"
                      value={line.amount}
                      onChange={(e) => setPayLines((prev) => prev.map((l, j) => j === i ? { ...l, amount: e.target.value } : l))}
                      className="text-sm pl-7 tabular-nums"
                      placeholder="0,00"
                    />
                  </div>
                  {payLines.length > 1 && (
                    <button type="button" onClick={() => setPayLines((prev) => prev.filter((_, j) => j !== i))}
                      className="text-muted-foreground hover:text-destructive p-1 shrink-0" title="Remover forma">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                {line.method === "credit_card" && (
                  <div className="flex items-center gap-2 pl-1">
                    <Label className="text-xs text-muted-foreground shrink-0">Parcelas</Label>
                    <Select
                      value={String(line.parcelas ?? 1)}
                      onValueChange={(v) => setPayLines((prev) => prev.map((l, j) => j === i ? { ...l, parcelas: Number(v) } : l))}
                    >
                      <SelectTrigger className="text-sm h-8 w-28" aria-label="Parcelas"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {Array.from({ length: MAX_PARCELAS }, (_, k) => k + 1).map((n) => (
                          <SelectItem key={n} value={String(n)}>{n === 1 ? "À vista" : `${n}x`}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
                </div>
              ))}
              {payLines.length < PAYMENT_METHODS.length && (
                <button
                  type="button"
                  onClick={() => {
                    // ao dividir, joga o restante no novo campo
                    setPayLines((prev) => [...prev, { method: "", amount: diff > 0 ? String(diff.toFixed(2)) : "" }]);
                  }}
                  className="text-xs text-primary hover:underline flex items-center gap-1"
                >
                  <Plus className="h-3 w-3" /> Dividir em outra forma
                </button>
              )}
            </div>

            {payLines.length > 1 && (
              <div className={`flex items-center justify-between text-xs rounded-md border px-2.5 py-1.5 ${
                Math.abs(diff) < 0.01
                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400"
                  : "bg-amber-500/10 border-amber-500/30 text-amber-600 dark:text-amber-400"
              }`}>
                <span className="tabular-nums">Somado: R$ {fmt(soma)} / R$ {fmt(total)}</span>
                <span className="tabular-nums font-medium">
                  {Math.abs(diff) < 0.01 ? "confere ✓" : diff > 0 ? `falta R$ ${fmt(diff)}` : `excede R$ ${fmt(-diff)}`}
                </span>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={resetPay}>Cancelar</Button>
            <Button
              size="sm"
              onClick={() => confirmPaymentMutation.mutate({
                contractId,
                // 1 forma sem valor → back-compat (usa o total no servidor).
                // Várias formas → manda a divisão com valor em cada.
                payments: (single && !payLines[0].amount)
                  ? (payLines[0].method ? [{ method: payLines[0].method as any, parcelas: payLines[0].parcelas }] : undefined)
                  : payLines
                      .filter((l) => l.method)
                      .map((l) => ({
                        method: l.method as any, amount: (parseFloat(l.amount) || 0).toFixed(2), parcelas: l.parcelas,
                      })),
              })}
              disabled={confirmPaymentMutation.isPending || !podeConfirmar}
            >
              {confirmPaymentMutation.isPending ? "Confirmando..." : "Confirmar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
        );
      })()}

      {/* PDF download */}
      <div className="flex items-center gap-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="gap-1.5" disabled={generatePdfMutation.isPending}>
              {generatePdfMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FileText className="h-4 w-4" />
              )}
              Gerar PDF
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56">
            {/* Só o idioma do cliente vira o PDF dele; os outros abrem como
                cópia para consulta (generatePdf, 2026-10-15). */}
            {languages.map((l) => {
              const doCliente = l.code === ((data.clientIdioma ?? "pt") as Language);
              return (
                <DropdownMenuItem
                  key={l.code}
                  onClick={() => generatePdfMutation.mutate({ contractId: data.id, language: l.code })}
                >
                  {l.label}
                  {doCliente && (
                    <span className="ml-auto pl-2 text-[11px] text-muted-foreground">do cliente</span>
                  )}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
        {data.pdfUrl && (
          <a href={data.pdfUrl} target="_blank" rel="noopener noreferrer">
            <Button variant="ghost" size="sm" className="gap-1.5">
              <Download className="h-4 w-4" />
              Baixar
            </Button>
          </a>
        )}
      </div>

      {/* Info cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="rounded-lg border p-4">
          <p className="text-xs text-muted-foreground">Valor Total</p>
          <p className="text-lg font-bold">
            {data.valorTotal ? `R$ ${Number(data.valorTotal).toFixed(2)}` : "—"}
          </p>
        </div>
        <div className="rounded-lg border p-4">
          <p className="text-xs text-muted-foreground">Criado em</p>
          <p className="text-sm font-medium">
            {data.criadoEm ? new Date(data.criadoEm).toLocaleDateString("pt-BR") : "—"}
          </p>
        </div>
        <div className="rounded-lg border p-4">
          <p className="text-xs text-muted-foreground">Encerrado em</p>
          <p className="text-sm font-medium">
            {data.encerradoEm ? new Date(data.encerradoEm).toLocaleDateString("pt-BR") : "—"}
          </p>
        </div>
        <div className="rounded-lg border p-4">
          <p className="text-xs text-muted-foreground">Bikes</p>
          <p className="text-lg font-bold">{data.rentals?.length ?? 0}</p>
        </div>
      </div>

      {/* Bikes table */}
      <div>
        <h3 className="font-semibold mb-3 flex items-center gap-2">
          <Bike className="h-4 w-4" /> Bikes Vinculadas
        </h3>
        <div className="rounded-md border overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Bike</TableHead>
                <TableHead>Período</TableHead>
                <TableHead>Valor</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Condição</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.rentals?.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="font-medium">
                    {r.bikeBrand} {r.bikeModel}
                    {numeroDaBike(r) && (
                      <span className="ml-1.5 font-normal text-xs text-muted-foreground whitespace-nowrap">
                        · {numeroDaBike(r)}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-xs">
                    {r.startDate} → {r.endDate ?? "—"}
                  </TableCell>
                  <TableCell>
                    {r.totalAmount ? `R$ ${Number(r.totalAmount).toFixed(2)}` : "—"}
                  </TableCell>
                  <TableCell>
                    <span
                      className={`text-xs font-medium px-2 py-0.5 rounded-md ${
                        r.status === "returned"
                          ? "bg-emerald-500/20 text-emerald-600 dark:text-emerald-400"
                          : r.status === "active"
                          ? "bg-sky-500/20 text-sky-600 dark:text-sky-400"
                          : r.status === "overdue"
                          ? "bg-red-500/20 text-red-600 dark:text-red-400"
                          : "bg-slate-500/20 text-slate-500 dark:text-slate-400"
                      }`}
                    >
                      {rentalStatusLabels[r.status] ?? r.status}
                    </span>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {/* Mostrava o valor cru ("damaged"). Com o "Encerrar" passando a
                        registrar a condição (2026-11-29), ele apareceria em todo contrato. */}
                    {r.returnCondition === "damaged" ? (
                      <span className="text-amber-600 dark:text-amber-400 font-medium">Danificada</span>
                    ) : r.returnCondition === "ok" ? "OK" : "—"}
                    {/* O texto da devolução (pergunta da dona, 2026-12-08). Em
                        aluguel antigo o mesmo campo guardava a observação da
                        criação: no "OK", a que repete a do contrato fica de fora. */}
                    {r.returnCondition && r.notes?.trim()
                      && (r.returnCondition === "damaged"
                        || r.notes.trim() !== ((data as any).observacoesInternas ?? "").trim()) && (
                      <p className="mt-0.5 w-48 whitespace-pre-wrap break-words font-normal">{r.notes}</p>
                    )}
                  </TableCell>
                  <TableCell>
                    {r.status === "active" && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs gap-1 border-amber-500/40 text-amber-600 hover:bg-amber-50"
                        disabled={returnRentalMutation.isPending}
                        onClick={() => {
                          setReturnRentalId(r.id);
                          setReturnBikeLabel(`${r.bikeBrand ?? ""} ${r.bikeModel ?? ""}`.trim() || "bike");
                          setReturnCondition("ok");
                          setReturnNotes("");
                          setReturnRecalc(true);
                          setReturnDialogOpen(true);
                        }}
                      >
                        Devolver
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {(!data.rentals || data.rentals.length === 0) && (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-muted-foreground py-6">
                    Nenhuma bike vinculada.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </div>

      {/* Accessories checklist */}
      {data.accessories && data.accessories.length > 0 && (
        <div>
          <h3 className="font-semibold mb-3 flex items-center gap-2">
            <Package className="h-4 w-4" /> Acessórios do Contrato
          </h3>
          <div className="rounded-md border overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Acessório</TableHead>
                  {/* O mesmo nº do PDF (pedido da dona, 2026-11-26: "tem como eles
                      aparecerem no sistema pra mim?"). Já vinha da API e não era mostrado.
                      No celular vai embaixo do nome: na coluna, ficava cortado na
                      borda da tabela, que rola para o lado. */}
                  <TableHead className="hidden sm:table-cell">Nº sistema</TableHead>
                  <TableHead>Qtd</TableHead>
                  <TableHead>Valor de Reposição</TableHead>
                  <TableHead>Condição</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.accessories.map((acc) => {
                  const statusCfg =
                    accessoryStatusConfig[acc.status as AccessoryReturnStatus] ??
                    accessoryStatusConfig.ok;
                  return (
                    <TableRow key={acc.id}>
                      <TableCell className="font-medium text-sm">
                        {acc.accessoryName ?? `Acessório #${acc.accessoryId}`}
                        {acc.serialNumber && (
                          <p className="sm:hidden font-mono text-xs font-normal text-muted-foreground mt-0.5">
                            Nº {acc.serialNumber}
                          </p>
                        )}
                        {acc.observacao && (
                          <p className="text-xs text-muted-foreground mt-0.5">{acc.observacao}</p>
                        )}
                      </TableCell>
                      <TableCell className="hidden sm:table-cell font-mono text-xs text-muted-foreground whitespace-nowrap">
                        {acc.serialNumber ?? "—"}
                      </TableCell>
                      <TableCell>{acc.qty}</TableCell>
                      <TableCell className="text-sm">
                        {(acc as any).replacementValue
                          ? `R$ ${Number((acc as any).replacementValue).toFixed(2)}`
                          : <span className="text-muted-foreground">—</span>}
                      </TableCell>
                      <TableCell>
                        <span className={`flex items-center gap-1 text-xs font-medium ${statusCfg.cls}`}>
                          {statusCfg.icon}
                          {statusCfg.label}
                        </span>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </div>
      )}

      {/* Observações internas — pedido da Cassiana (2026-08-18). Fica no fim
          porque é consulta, não passo do fluxo; e vale em QUALQUER status,
          inclusive encerrado (é onde ela registra o que aconteceu depois). */}
      <ObservacoesInternas
        contractId={contractId}
        valor={(data as any).observacoesInternas ?? ""}
      />

      {/* Close dialog */}
      <CloseContractDialog
        contractId={contractId}
        open={closeOpen}
        onClose={() => setCloseOpen(false)}
      />

      {/* Edit modal (pendente, ativo, parcialmente_devolvido) */}
      {["pendente", "ativo", "parcialmente_devolvido"].includes(data.status) && (
        <NewContractModal
          open={editOpen}
          onClose={() => setEditOpen(false)}
          editPrefill={{
            contractId: data.id,
            contractStatus: data.status,
            clientId: data.clientId,
            clientName: data.clientName ?? `Cliente #${data.clientId}`,
            descontoPercent: (data as any).descontoPercent ?? null,
            descontoMotivo: (data as any).descontoMotivo ?? null,
            bikes: (data.rentals ?? []).map((r: any) => ({
              rentalId: r.id,
              locked: r.status === "returned",
              bikeId: r.bikeId,
              bikeModel: r.bikeModel ?? "",
              bikeBrand: r.bikeBrand ?? "",
              bikeSizeId: r.bikeSizeId ?? null,
              tamanho: r.tamanho ?? "",
              startDate: r.startDate ?? "",
              endDate: r.endDate ?? "",
              startTime: r.startTime ?? "",
              endTime: r.endTime ?? "",
              quantity: r.quantity ?? 1,
              dailyRate: r.dailyRate ?? "0",
              // Só exibição no carrinho; o valor real vem de `totalAmount`, que
              // o servidor já gravou com a régua vigente na criação.
              numDays: r.startDate && r.endDate
                ? Math.max(1, Math.ceil((new Date(r.endDate).getTime() - new Date(r.startDate).getTime()) / 86400000))
                : 1,
              totalAmount: r.totalAmount ?? "0.00",
              discountPercent: r.discountPercent != null ? parseFloat(r.discountPercent) : undefined,
              unitIds: r.bikeUnitIds ?? [], // BU-PICK-FRONT
              unitNumeros: r.bikeUnitNumeros ?? [], // exibição no carrinho da edição
            })),
            accessories: Object.values(
              (data.accessories ?? []).reduce((acc: any, a: any) => {
                const variante = a.variante ?? null;
                const k = `${a.accessoryId}::${variante ?? "__null__"}`;
                if (!acc[k]) acc[k] = { accessoryId: a.accessoryId, variante, qty: 0 };
                acc[k].qty += (a.qty ?? 1);
                return acc;
              }, {})
            ) as Array<{ accessoryId: number; variante: string | null; qty: number }>,
          }}
        />
      )}
      {/* Q8 — formulário da cópia (montado só com payload pronto: o prefill
          roda no mount). Fecha limpando o payload. */}
      {dupPayload && (
        <NewContractModal
          open
          onClose={() => setDupPayload(null)}
          duplicateFrom={dupPayload}
        />
      )}

      {/* Return rental dialog */}
      <Dialog open={returnDialogOpen} onOpenChange={(v) => { if (!v) setReturnDialogOpen(false); }}>
        <DialogContent className="dialog-mobile sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Devolver bike: {returnBikeLabel}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>Estado da bike</Label>
              <div className="flex gap-4">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="returnCondition"
                    value="ok"
                    checked={returnCondition === "ok"}
                    onChange={() => setReturnCondition("ok")}
                    className="accent-primary"
                  />
                  <span className="text-sm">OK, devolver disponível</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="returnCondition"
                    value="damaged"
                    checked={returnCondition === "damaged"}
                    onChange={() => setReturnCondition("damaged")}
                    className="accent-destructive"
                  />
                  <span className="text-sm text-destructive">Danificada</span>
                </label>
              </div>
            </div>
            {returnCondition === "damaged" && (
              <div className="space-y-1">
                <Label htmlFor="returnNotes">Descrição do dano <span className="text-destructive">*</span></Label>
                <Textarea
                  id="returnNotes"
                  placeholder="Descreva o dano encontrado..."
                  value={returnNotes}
                  onChange={(e) => setReturnNotes(e.target.value)}
                  rows={3}
                />
              </div>
            )}
            {/* F10 — devolveu antes do combinado: recalcula pelos dias usados */}
            <EarlyReturnNotice
              data={returnPreview}
              loading={returnPreviewLoading}
              recalculate={returnRecalc}
              onRecalculateChange={setReturnRecalc}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReturnDialogOpen(false)}>Cancelar</Button>
            <Button
              variant={returnCondition === "damaged" ? "destructive" : "default"}
              disabled={returnRentalMutation.isPending || (returnCondition === "damaged" && !returnNotes.trim())}
              onClick={() => {
                if (!returnRentalId) return;
                returnRentalMutation.mutate(
                  {
                    id: returnRentalId,
                    bikeCondition: returnCondition,
                    returnNotes: returnNotes || undefined,
                    recalculate: returnRecalc,
                  },
                  { onSuccess: () => setReturnDialogOpen(false) }
                );
              }}
            >
              {returnRentalMutation.isPending ? "Registrando..." : "Confirmar devolução"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

    </div>
  );
}

// ─── Contracts List ───────────────────────────────────────────────────────────
export default function Contracts() {
  const confirmDialog = useConfirm();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [page, setPage] = usePageParam();
  const [view, setView] = useState<"ativos" | "arquivados" | "excluidos">("ativos");
  const [newContractOpen, setNewContractOpen] = useState(false);
  const limit = 20;
  // Busca pelo nome do cliente, só em Arquivados (pedido da dona, 2026-11-10).
  const [busca, setBusca] = useState("");
  const buscaDigitada = useDebounced(busca, 250);
  const buscaEnviada = view === "arquivados" ? buscaDigitada.trim() : "";

  // Deep-link: open contract from ?contractId=N
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const cid = params.get("contractId");
    if (cid) {
      setSelectedId(Number(cid));
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, []);

  const utils = trpc.useUtils();

  const { data, isLoading, refetch } = trpc.contracts.list.useQuery(
    { limit, page, view: view as "ativos" | "arquivados", search: buscaEnviada || undefined },
    {
      enabled: view !== "excluidos",
      // Durante a busca, as linhas ficam até o resultado chegar: sem isto a
      // tabela piscaria a cada letra. Só na busca: na troca de aba mostraria as
      // linhas da outra aba.
      placeholderData: buscaEnviada ? (anterior) => anterior : undefined,
    }
  );

  function mudarBusca(texto: string) {
    setBusca(texto);
    // setPage empilha no histórico: chamar a cada letra encheria o botão Voltar.
    if (page !== 1) setPage(1);
  }

  const { data: deletedData, isLoading: deletedLoading } = trpc.contracts.listDeleted.useQuery(
    { page, limit },
    { enabled: view === "excluidos" }
  );

  const deleteMutation = trpc.contracts.delete.useMutation({
    onSuccess: () => {
      toast.success("Contrato excluído");
      utils.contracts.list.invalidate();
      utils.contracts.listDeleted.invalidate();
    },
    onError: (err) => toast.error(friendlyError(err)),
  });

  const restoreMutation = trpc.contracts.restore.useMutation({
    onSuccess: () => {
      toast.success("Contrato restaurado");
      utils.contracts.list.invalidate();
      utils.contracts.listDeleted.invalidate();
    },
    onError: (err) => toast.error(friendlyError(err)),
  });

  const activeItems = data?.items ?? [];
  const activeTotal = data?.total ?? 0;
  const activeTotalPages = data?.totalPages ?? 1;

  const deletedItems = deletedData?.items ?? [];
  const deletedTotal = deletedData?.total ?? 0;
  const deletedTotalPages = deletedData?.totalPages ?? 1;

  const items = view === "excluidos" ? deletedItems : activeItems;
  const total = view === "excluidos" ? deletedTotal : activeTotal;
  const totalPages = view === "excluidos" ? deletedTotalPages : activeTotalPages;
  const isLoadingCurrent = view === "excluidos" ? deletedLoading : isLoading;

  // Q13: corrige ?page fora do intervalo. Usa o totalPages CRU da query (undefined
  // durante o load) — nunca o default 1, senão o clamp resetaria a cada refetch.
  const loadedTotalPages = view === "excluidos" ? deletedData?.totalPages : data?.totalPages;
  useEffect(() => {
    if (loadedTotalPages && page > loadedTotalPages) setPage(loadedTotalPages);
  }, [loadedTotalPages, page, setPage]);

  // ─── Column definitions ──────────────────────────────────────────────────────
  type ContractRow = (typeof items)[number];

  const activeColumns = useMemo<ColumnDef<ContractRow, unknown>[]>(() => [
    {
      id: "id",
      header: "#",
      accessorKey: "id",
      enableSorting: false,
      cell: ({ row }) => (
        <span className="font-mono text-muted-foreground text-xs">#{row.original.id}</span>
      ),
    },
    {
      id: "cliente",
      header: "Cliente",
      accessorFn: (r) => r.clientName ?? `Cliente #${r.clientId}`,
      cell: ({ getValue }) => (
        <span className="font-medium">{getValue() as string}</span>
      ),
    },
    {
      id: "status",
      header: "Status",
      accessorKey: "status",
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <ContractStatusBadge status={row.original.status as ContractStatus} />
          {/* Encerrado e não pago continua em Ativos de propósito (é dinheiro a
              receber): o selo explica por que ele não foi para Arquivados. */}
          {row.original.status === "encerrado" && (row.original as any).pago === false && (
            <span className="inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold bg-amber-500/20 text-amber-600 border-amber-500/30 dark:text-amber-400">
              Aguardando pagamento
            </span>
          )}
        </div>
      ),
    },
    {
      id: "valorTotal",
      header: "Valor Total",
      accessorKey: "valorTotal",
      cell: ({ row }) => (
        <span className="tabular-nums">
          {row.original.valorTotal ? `R$ ${Number(row.original.valorTotal).toFixed(2)}` : "—"}
        </span>
      ),
    },
    {
      id: "criadoEm",
      header: "Criado em",
      accessorKey: "criadoEm",
      cell: ({ row }) => (
        <span className="text-sm text-muted-foreground">
          {row.original.criadoEm ? new Date(row.original.criadoEm).toLocaleDateString("pt-BR") : "—"}
        </span>
      ),
    },
    {
      id: "encerradoEm",
      header: "Encerrado em",
      accessorKey: "encerradoEm",
      cell: ({ row }) => (
        <span className="text-sm text-muted-foreground">
          {(row.original as any).encerradoEm
            ? new Date((row.original as any).encerradoEm).toLocaleDateString("pt-BR")
            : "—"}
        </span>
      ),
    },
    {
      /**
       * Quando a bike é entregue (pedido da Cassiana, 2026-08-19). Vem DEPOIS
       * de "Criado em"/"Encerrado em" porque foi onde ela pediu, e com destaque
       * porque é a data que ela usa para se organizar — as outras duas são
       * registro, esta é agenda.
       */
      id: "reservadoPara",
      header: "Reservado para",
      accessorKey: "reservadoPara",
      cell: ({ row }) => {
        const iso = (row.original as any).reservadoPara as string | null;
        if (!iso) return <span className="text-sm text-muted-foreground">—</span>;
        // ⚠️ Formatado como STRING: `new Date("2026-09-10")` é meia-noite UTC e
        // volta um dia no fuso BR (armadilha registrada no CLAUDE.md).
        const [ano, mes, dia] = iso.split("-");
        return (
          <span className="inline-flex items-center gap-1.5 rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 text-sm font-medium text-primary tabular-nums whitespace-nowrap">
            <CalendarDays className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {`${dia}/${mes}/${ano}`}
          </span>
        );
      },
    },
    {
      id: "acoes",
      header: "",
      enableSorting: false,
      enableHiding: false,
      cell: ({ row }) => {
        const c = row.original;
        return (
          <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
            <Button variant="ghost" size="sm" onClick={() => setSelectedId(c.id)}>
              Ver detalhes
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-destructive hover:text-destructive hover:bg-destructive/10"
              disabled={deleteMutation.isPending}
              onClick={async () => {
                const ok = await confirmDialog({
                  title: `Excluir contrato de ${c.clientName ?? `#${c.clientId}`}?`,
                  description:
                    "Os aluguéis serão removidos das listas e as bicicletas liberadas para outras reservas. Dá para restaurar depois na aba Excluídos.",
                  confirmText: "Excluir",
                  destructive: true,
                });
                if (ok) deleteMutation.mutate({ id: c.id });
              }}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        );
      },
    },
  ], [deleteMutation.isPending, confirmDialog]);

  const deletedColumns = useMemo<ColumnDef<ContractRow, unknown>[]>(() => [
    {
      id: "id",
      header: "#",
      accessorKey: "id",
      enableSorting: false,
      cell: ({ row }) => (
        <span className="font-mono text-muted-foreground text-xs">#{row.original.id}</span>
      ),
    },
    {
      id: "cliente",
      header: "Cliente",
      accessorFn: (r) => r.clientName ?? `Cliente #${r.clientId}`,
      cell: ({ getValue }) => (
        <span className="font-medium">{getValue() as string}</span>
      ),
    },
    {
      id: "status",
      header: "Status",
      accessorKey: "status",
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <ContractStatusBadge status={row.original.status as ContractStatus} />
          {/* Encerrado e não pago continua em Ativos de propósito (é dinheiro a
              receber): o selo explica por que ele não foi para Arquivados. */}
          {row.original.status === "encerrado" && (row.original as any).pago === false && (
            <span className="inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold bg-amber-500/20 text-amber-600 border-amber-500/30 dark:text-amber-400">
              Aguardando pagamento
            </span>
          )}
        </div>
      ),
    },
    {
      id: "valorTotal",
      header: "Valor Total",
      accessorKey: "valorTotal",
      cell: ({ row }) => (
        <span className="tabular-nums">
          {row.original.valorTotal ? `R$ ${Number(row.original.valorTotal).toFixed(2)}` : "—"}
        </span>
      ),
    },
    {
      id: "criadoEm",
      header: "Criado em",
      accessorKey: "criadoEm",
      cell: ({ row }) => (
        <span className="text-sm text-muted-foreground">
          {row.original.criadoEm ? new Date(row.original.criadoEm).toLocaleDateString("pt-BR") : "—"}
        </span>
      ),
    },
    {
      id: "deletedAt",
      header: "Excluído em",
      accessorKey: "deletedAt",
      cell: ({ row }) => (
        <span className="text-sm text-muted-foreground">
          {(row.original as any).deletedAt
            ? new Date((row.original as any).deletedAt).toLocaleString("pt-BR", {
                day: "2-digit", month: "2-digit", year: "numeric",
                hour: "2-digit", minute: "2-digit",
              })
            : "—"}
        </span>
      ),
    },
    {
      id: "acoes",
      header: "",
      enableSorting: false,
      enableHiding: false,
      cell: ({ row }) => {
        const c = row.original;
        return (
          <Button
            variant="outline"
            size="sm"
            disabled={restoreMutation.isPending}
            onClick={async () => {
              const ok = await confirmDialog({
                title: `Restaurar contrato de ${c.clientName ?? `#${c.clientId}`}?`,
                description:
                  "O contrato e seus aluguéis voltam para as listas ativas; as unidades serão re-atribuídas quando disponíveis.",
                confirmText: "Restaurar",
                destructive: false,
              });
              if (ok) restoreMutation.mutate({ id: c.id });
            }}
          >
            <RefreshCw className="h-3.5 w-3.5 mr-1" /> Restaurar
          </Button>
        );
      },
    },
  ], [restoreMutation.isPending, confirmDialog]);

  // ─── Tab options ─────────────────────────────────────────────────────────────
  const tabOptions = useMemo(() => [
    { value: "ativos", label: "Ativos", count: view === "ativos" ? activeTotal : undefined },
    { value: "arquivados", label: "Arquivados", count: view === "arquivados" ? activeTotal : undefined },
    { value: "excluidos", label: "Excluídos", count: view === "excluidos" ? deletedTotal : undefined },
  ], [view, activeTotal, deletedTotal]);

  if (selectedId !== null) {
    return (
      <div className="p-6">
        <ContractDetail contractId={selectedId} onBack={() => setSelectedId(null)} />
      </div>
    );
  }

  return (
    <div className="p-6 space-y-6">
      {/* Page header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <FileText className="h-6 w-6 text-primary" />
            Contratos
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Gestão de contratos multi-bike
          </p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" onClick={() => setNewContractOpen(true)}>
            <Plus className="h-4 w-4 mr-1" /> Novo Contrato
          </Button>
          <Button variant="outline" size="sm" onClick={() => refetch()}>
            <RefreshCw className="h-4 w-4" />
            <span className="sr-only">Atualizar</span>
          </Button>
        </div>
      </div>

      {/* Abas Ativos / Arquivados / Excluídos — SegmentedTabs */}
      <SegmentedTabs
        value={view}
        onValueChange={(v) => { setView(v as typeof view); setPage(1); setBusca(""); }}
        options={tabOptions}
      />

      {view === "arquivados" && (
        <div className="flex items-center gap-2">
          <div className="relative flex-1 max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input
              placeholder="Buscar pelo nome do cliente..."
              aria-label="Buscar contrato arquivado pelo nome do cliente"
              value={busca}
              onChange={(e) => mudarBusca(e.target.value)}
              className="pl-9 h-9 text-sm"
            />
          </div>
          {busca && (
            <Button variant="ghost" size="sm" className="h-9 text-xs" onClick={() => mudarBusca("")}>
              Limpar
            </Button>
          )}
        </div>
      )}

      {/* DataTable */}
      <DataTable
        columns={view === "excluidos" ? deletedColumns : activeColumns}
        data={items as ContractRow[]}
        loading={isLoadingCurrent}
        pagination={{ page, totalPages, onPageChange: setPage }}
        empty={
          view === "excluidos" ? (
            <EmptyState
              icon={Trash2}
              title="Nenhum contrato excluído"
              description="Contratos excluídos ficam aqui e podem ser restaurados."
            />
          ) : buscaEnviada ? (
            <EmptyState
              icon={Search}
              title="Nenhum contrato encontrado"
              description={`Nenhum contrato arquivado tem "${buscaEnviada}" no nome do cliente.`}
            />
          ) : view === "arquivados" ? (
            <EmptyState
              icon={FileText}
              title="Nenhum contrato arquivado"
              description="Contratos encerrados podem ser arquivados para sair da lista principal."
            />
          ) : (
            <EmptyState
              icon={FileText}
              title="Nenhum contrato ainda"
              /* A copy antiga falava em "vincular múltiplos aluguéis" — herança
                 da /alugueis, aposentada. Hoje o contrato é criado direto. */
              description="O contrato reúne cliente, bikes, acessórios e período, e gera o PDF para assinatura."
              actionLabel="Criar primeiro contrato"
              actionIcon={Plus}
              onAction={() => setNewContractOpen(true)}
            />
          )
        }
      />

      <NewContractModal open={newContractOpen} onClose={() => setNewContractOpen(false)} />
    </div>
  );
}
