/**
 * PublicReservation.tsx — Formulário público de pré-cadastro
 * Fluxo: Identificação → Contato → Endereço → Documentos + LGPD
 * O cliente preenche apenas seus dados; o admin cria o aluguel manualmente.
 * Suporte a idiomas: PT-BR 🇧🇷 | EN 🇺🇸 | ES 🇪🇸
 */
import { useState, useRef, useCallback, useEffect } from "react";
import { trpc } from "@/lib/trpc";
import {
  Loader2, ChevronRight, ChevronLeft, Check, X, Sun, Moon, Bike,
  HelpCircle, Smartphone, Download, Upload, FileText, Image as ImageIcon, Info,
  IdCard, Phone as PhoneIcon, Home as HomeIcon, ShieldCheck,
  CheckCircle2, AlertCircle, ChevronDown,
} from "lucide-react";
import { translations, languages, type Language } from "@/lib/i18n";
import { maskCPF, maskRG, maskCEP, maskPhone, maskDate, isValidCPF } from "@/hooks/useMask";
import { COUNTRIES, countryOptionValue, DDI_OPTIONS } from "@/lib/countries";
import { ehBrasil, formatoEndereco, paisDaOrigem } from "@shared/enderecos";
import { bytesDoDataUrl, enviarComRetentativa, prepararFoto } from "@/lib/foto-documento";
import { limparRG, rgValido } from "@shared/rg";

// ─── Logo URL via env ─────────────────────────────────────────────────────────
const LOGO_URL = (import.meta as any).env?.VITE_LOGO_URL as string | undefined;

// ─── Máscara auxiliar ─────────────────────────────────────────────────────────
function maskHeight(v: string) {
  const d = v.replace(/\D/g, "").slice(0, 3);
  if (d.length >= 2) return d[0] + "." + d.slice(1);
  return d;
}

function validateCPF(cpf: string) {
  return isValidCPF(cpf);
}

const STATES = ["AC","AL","AP","AM","BA","CE","DF","ES","GO","MA","MT","MS","MG","PA","PB","PR","PE","PI","RJ","RN","RS","RO","RR","SC","SP","SE","TO"];

// ─── Field component ───────────────────────────────────────────────────────────
// Validação on-blur: ao sair do campo, mostra erro (se inválido preenchido) ou
// um check verde de "tudo certo". `valid`/`onBlurField`/`validLabel` chegam via
// o helper fieldProps() do componente-pai. Borda vermelha já vem da className do
// input (inputError); aqui só acrescentamos a verde no estado válido.
function Field({ label, required, error, hint, valid, onBlurField, validLabel, children }: {
  label: string; required?: boolean; error?: string; hint?: string;
  valid?: boolean; onBlurField?: () => void; validLabel?: string;
  children: React.ReactNode;
}) {
  const greenBorder = !error && valid
    ? "[&_input]:border-emerald-500/60 [&_select]:border-emerald-500/60 [&_textarea]:border-emerald-500/60"
    : "";
  return (
    <div className={`flex flex-col gap-1.5 ${greenBorder}`} onBlur={onBlurField}>
      <label className="text-xs font-semibold text-muted-foreground">
        {label}{required && <span className="text-destructive ml-0.5">*</span>}
      </label>
      {children}
      {hint && !error && !valid && <span className="text-[11px] text-muted-foreground/80">{hint}</span>}
      {error && (
        <span className="text-[11px] text-destructive flex items-center gap-1">
          <AlertCircle className="w-3 h-3 shrink-0" />{error}
        </span>
      )}
      {!error && valid && (
        <span className="text-[11px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
          <CheckCircle2 className="w-3 h-3 shrink-0" />{validLabel ?? "OK"}
        </span>
      )}
    </div>
  );
}

// ─── Main component ────────────────────────────────────────────────────────────
export default function PublicReservation() {
  // ─── Language & Theme ─────────────────────────────────────────────────────────
  const [lang, setLang] = useState<Language>(() => {
    const saved = localStorage.getItem("btg_lang") as Language | null;
    if (saved && ["pt","en","es"].includes(saved)) return saved;
    const browser = navigator.language.toLowerCase();
    if (browser.startsWith("es")) return "es";
    if (browser.startsWith("en")) return "en";
    return "pt";
  });
  // Dark-first (padrão da casa): só sai do dark se o visitante escolheu light
  const [isDark, setIsDark] = useState(() => {
    return localStorage.getItem("btg_form_theme") !== "light";
  });

  // O tema desta página vive na classe .dark do <html> (mesmos tokens do app).
  // Ao desmontar, restaura o tema do painel admin (localStorage "theme").
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", isDark);
    return () => {
      root.classList.toggle("dark", localStorage.getItem("theme") === "dark");
    };
  }, [isDark]);

  // ─── Lightbox ────────────────────────────────────────────────────────────────
  const [lbSrc, setLbSrc] = useState<string | null>(null);
  const [lbAlt, setLbAlt] = useState("");
  const openLb = (src: string, alt: string) => { setLbSrc(src); setLbAlt(alt); };
  const closeLb = () => setLbSrc(null);

  const t = translations[lang];

  const changeLang = (l: Language) => {
    setLang(l);
    localStorage.setItem("btg_lang", l);
  };
  const toggleTheme = () => {
    setIsDark(prev => {
      const next = !prev;
      localStorage.setItem("btg_form_theme", next ? "dark" : "light");
      return next;
    });
  };

  // ─── Theme classes ────────────────────────────────────────────────────────────
  // Tokens semânticos da casa — o dark/light vem da classe .dark no <html>
  // (efeito acima), nunca de paleta hex própria.
  const bg = "bg-background";
  const cardBg = "bg-card border-border";
  const headerBg = "bg-background/95 border-border";
  const progressBg = "bg-card border-border";
  const textPrimary = "text-foreground";
  const textSecondary = "text-muted-foreground";
  const textMuted = "text-muted-foreground/70";
  const sectionBorder = "border-border";
  const inputBase = "w-full border rounded-lg px-4 py-3 text-sm bg-background dark:bg-input/30 text-foreground placeholder:text-muted-foreground/50 focus:outline-none transition-colors";
  const inputNormal = `${inputBase} border-input focus:border-primary focus:ring-2 focus:ring-primary/20`;
  const inputError = `${inputBase} border-destructive/60 focus:border-destructive focus:ring-2 focus:ring-destructive/20`;
  const selectBase = inputNormal;
  // Subtítulo de grupo dentro de um passo (organização do form em blocos).
  // Definição em index.css — o admin (cadastro manual) usa as mesmas classes.
  const groupTitle = "form-group-title";
  const groupDivider = "form-group-divider";
  const navBtnSecondary = "flex items-center gap-2 px-5 py-3 rounded-xl text-sm border border-border text-muted-foreground hover:text-foreground hover:border-muted-foreground/40 transition-[color,background-color,border-color,transform] duration-150 ease-out active:scale-[0.97]";
  const langBtnBase = "border-border bg-muted";
  const langBtnInactive = "text-muted-foreground hover:text-foreground";
  const themeBtnClass = "p-2 rounded-lg border border-border bg-muted text-muted-foreground hover:text-foreground transition-[color,background-color,transform] duration-150 ease-out active:scale-95";
  const uploadZoneBase = "relative border-2 border-dashed rounded-xl p-5 flex flex-col items-center justify-center gap-2 cursor-pointer min-h-[140px] transition-[border-color,background-color] duration-150 ease-out";
  const uploadZoneEmpty = "border-input bg-muted/30 hover:border-primary/50";
  const lgpdBoxBg = "bg-muted/40 border-border";

  // ─── Steps (4 steps: Identificação, Contato, Endereço, Documentos+LGPD) ──────
  const STEPS = [
    t.sectionIdentification,
    t.sectionContact,
    t.sectionAddress,
    t.sectionDocumentPhotos,
  ];

  const [step, setStep] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  // Step 0 — Identificação
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [cpf, setCpf] = useState("");
  const [rg, setRg] = useState("");
  const [passport, setPassport] = useState("");
  const [docOrigin, setDocOrigin] = useState("");
  // Sem país marcado de saída (2026-12-07): com o Brasil já escolhido, o
  // estrangeiro que não trocava caía no CPF e no CEP brasileiro.
  const isBrazilian = docOrigin === "Brasil (+55)";
  const [birthDate, setBirthDate] = useState("");
  const [gender, setGender] = useState("");
  const [height, setHeight] = useState("");
  const [weight, setWeight] = useState("");
  const [pedalFreq, setPedalFreq] = useState("");
  const [origin, setOrigin] = useState("");

  // Step 1 — Contato
  // DDI separado do número (turista estrangeiro): o telefone é salvo como
  // "+DDI número", o mesmo formato do cadastro do admin. Só o +55 recebe
  // máscara brasileira; o resto o próprio turista digita como usa.
  // ⚠️ O select guarda o PAÍS, não o código (2026-10-27): +1 é EUA e Canadá,
  // e com o código como valor o navegador mostrava a primeira opção dele. O
  // turista americano escolhia Estados Unidos e via "Canadá".
  const [phoneDdiPais, setPhoneDdiPais] = useState("Brasil");
  const phoneDdi = DDI_OPTIONS.find((o) => o.name === phoneDdiPais)?.code ?? "+55";
  const [phone, setPhone] = useState("");
  const isBrPhone = phoneDdi === "+55";
  const [email, setEmail] = useState("");
  const [instagram, setInstagram] = useState("");
  // ⚠️ "Onde está hospedado?" SAIU do formulário (dona, 2026-10-26: "o
  // endereço da hospedagem não precisa ter, eles fazem muita bagunça com isso").

  // Step 2 — Endereço (de CASA, conforme o país — `shared/enderecos.ts`)
  const [zipCode, setZipCode] = useState("");
  const [street, setStreet] = useState("");
  const [number, setNumber] = useState("");
  const [complement, setComplement] = useState("");
  const [neighborhood, setNeighborhood] = useState("");
  const [city, setCity] = useState("");
  const [stateUF, setStateUF] = useState("");
  // País do endereço: até ele escolher, vale o país do documento. Era "Brasil"
  // fixo no código, e o estrangeiro não tinha como informar o endereço de casa.
  const [paisEscolhido, setPaisEscolhido] = useState<string | null>(null);
  const [outroPais, setOutroPais] = useState("");
  const paisSelect = paisEscolhido
    ?? (docOrigin === "Outro" ? "Outro" : (paisDaOrigem(docOrigin) || "Brasil"));
  const country = paisSelect === "Outro" ? outroPais.trim() : paisSelect;
  const enderecoBr = paisSelect !== "Outro" && ehBrasil(country);
  const formato = formatoEndereco(enderecoBr ? "Brasil" : (country || "Outro"));
  const escolherPais = (v: string) => {
    // Trocar entre Brasil e exterior muda o formato do CEP e do estado: o que
    // estava digitado no formato antigo não serve no novo.
    const vaiSerBr = v !== "Outro" && ehBrasil(v);
    if (vaiSerBr !== enderecoBr) { setZipCode(""); setStateUF(""); }
    setPaisEscolhido(v);
  };
  const [cepLoading, setCepLoading] = useState(false);

  // Step 3 — Documentos + LGPD
  const [docFrontPreview, setDocFrontPreview] = useState<string | null>(null);
  const [docFrontBase64, setDocFrontBase64] = useState<string | null>(null);
  const [docFrontMime, setDocFrontMime] = useState<string>("image/jpeg");
  const [docFrontIsPdf, setDocFrontIsPdf] = useState(false);
  const [docFrontName, setDocFrontName] = useState("");
  const [docBackPreview, setDocBackPreview] = useState<string | null>(null);
  const [docBackBase64, setDocBackBase64] = useState<string | null>(null);
  const [docBackMime, setDocBackMime] = useState<string>("image/jpeg");
  const [showVerso, setShowVerso] = useState(false);
  const [docFrontUploading, setDocFrontUploading] = useState(false);
  const [docBackUploading, setDocBackUploading] = useState(false);
  const frontRef = useRef<HTMLInputElement>(null);
  const backRef = useRef<HTMLInputElement>(null);
  // Lados que não chegaram depois do cadastro gravado, e o token para reenviar
  // da tela final (vale 2h). Antes a falha era só um console.warn (2026-10-29).
  const [uploadToken, setUploadToken] = useState<string | null>(null);
  const [docsPendentes, setDocsPendentes] = useState<Array<"front" | "back">>([]);
  const [reenvio, setReenvio] = useState<"nenhum" | "enviando" | "ok" | "falhou">("nenhum");
  const [lgpdConsent, setLgpdConsent] = useState(false);
  const [marketingConsent, setMarketingConsent] = useState(false);

  // ─── Mutations & Queries ──────────────────────────────────────────────────────
  const submitMutation = trpc.publicApi.submitPreRegistration.useMutation();
  const uploadDocMutation = trpc.publicApi.uploadDocument.useMutation();
  const { data: waData } = trpc.publicApi.getReservationWhatsApp.useQuery();
  const { data: siteUrl } = trpc.publicApi.getSiteUrl.useQuery();
  const { data: logoData } = trpc.publicApi.getCompanyLogo.useQuery();
  const logoSrc = LOGO_URL || logoData?.url || undefined;

  // ─── CEP autocomplete ─────────────────────────────────────────────────────────
  const fetchCEP = useCallback(async (cep: string) => {
    const clean = cep.replace(/\D/g, "");
    if (clean.length !== 8) return;
    setCepLoading(true);
    try {
      const r = await fetch(`https://viacep.com.br/ws/${clean}/json/`);
      const d = await r.json();
      if (!d.erro) {
        setStreet(d.logradouro || "");
        setNeighborhood(d.bairro || "");
        setCity(d.localidade || "");
        setStateUF(d.uf || "");
      }
    } catch {}
    finally { setCepLoading(false); }
  }, []);

  // ─── Document photo ───────────────────────────────────────────────────────────
  const handleDocPhoto = async (side: "front" | "back", file: File) => {
    const LIMITE = 10 * 1024 * 1024;
    const recusar = () =>
      setErrors(e => ({ ...e, [side === "front" ? "docFront" : "docBack"]: t.docUploadError }));
    // PDF vai como veio, então o limite vale antes de ler. Foto é reduzida
    // primeiro (`prepararFoto`): a de 12 MB do celular vira algumas centenas
    // de KB e passa.
    if (!file.type.startsWith("image/") && file.size > LIMITE) return recusar();
    let foto: { base64: string; mime: string };
    try { foto = await prepararFoto(file); } catch { return recusar(); }
    if (bytesDoDataUrl(foto.base64) > LIMITE) return recusar();
    const { base64: b64, mime } = foto;
    const isPdf = mime === "application/pdf";
    if (side === "front") {
      setDocFrontBase64(b64);
      setDocFrontMime(mime);
      setDocFrontName(file.name);
      if (isPdf) {
        setDocFrontIsPdf(true);
        setDocFrontPreview(null);
        setShowVerso(false);
      } else {
        setDocFrontIsPdf(false);
        setDocFrontPreview(b64);
      }
    } else {
      setDocBackBase64(b64);
      setDocBackMime(mime);
      setDocBackPreview(b64);
    }
    setErrors(e => { const n = { ...e }; delete n[side === "front" ? "docFront" : "docBack"]; return n; });
  };

  // Envia os lados pedidos e devolve os que NÃO chegaram. Usado no envio do
  // formulário e no botão de reenviar da tela final.
  const enviarLados = async (token: string, lados: Array<"front" | "back">) => {
    const falharam: Array<"front" | "back"> = [];
    for (const side of lados) {
      const base64 = side === "front" ? docFrontBase64 : docBackBase64;
      if (!base64) continue;
      const mimeType = side === "front" ? docFrontMime : docBackMime;
      const setUploading = side === "front" ? setDocFrontUploading : setDocBackUploading;
      setUploading(true);
      const r = await enviarComRetentativa(() => uploadDocMutation.mutateAsync({ token, base64, side, mimeType }));
      setUploading(false);
      if (r === "falhou") {
        console.warn(`[reservar] o documento (${side}) não chegou depois das tentativas`);
        falharam.push(side);
      }
    }
    return falharam;
  };

  const reenviarDocumentos = async () => {
    if (!uploadToken) return;
    setReenvio("enviando");
    const falharam = await enviarLados(uploadToken, docsPendentes);
    setDocsPendentes(falharam);
    setReenvio(falharam.length ? "falhou" : "ok");
  };

  // ─── Validation ───────────────────────────────────────────────────────────────
  // Rótulo do check verde e valores atuais por campo (para o feedback on-blur)
  const validLabel = lang === "pt" ? "Tudo certo" : lang === "en" ? "Looks good" : "Todo bien";
  const fieldValues: Record<string, string> = {
    firstName, lastName, docOrigin, cpf, rg, passport, birthDate, height, weight,
    phone, email, zipCode, state: stateUF, city, street, number, neighborhood,
    country: paisSelect === "Outro" ? outroPais : paisSelect,
  };

  // ─── Fonte ÚNICA de validação: erro (ou undefined) de UM campo ──────────────
  const fieldError = (name: string): string | undefined => {
    switch (name) {
      case "firstName": return (!firstName.trim() || firstName.trim().length < 2) ? t.required : undefined;
      case "lastName": return (!lastName.trim() || lastName.trim().length < 2) ? t.required : undefined;
      case "docOrigin": return !docOrigin ? t.required : undefined;
      case "cpf":
        if (!isBrazilian) return undefined;
        if (!cpf || cpf.replace(/\D/g, "").length < 11) return lang === "pt" ? "CPF obrigatório (11 dígitos)" : lang === "en" ? "CPF required (11 digits)" : "CPF obligatorio (11 dígitos)";
        if (!validateCPF(cpf)) return lang === "pt" ? "CPF inválido, verifique os dígitos" : lang === "en" ? "Invalid CPF, check the digits" : "CPF inválido, verifique los dígitos";
        return undefined;
      case "rg": {
        // RG é OPCIONAL (Cassiana, 2026-07-17) — valida só se preenchido
        if (!isBrazilian) return undefined;
        // Letra e mais de 9 dígitos valem (RG de MG e do RS, 2026-11-06).
        return (limparRG(rg) && !rgValido(rg))
          ? (lang === "pt" ? "RG inválido: de 7 a 14 letras e números" : lang === "en" ? "Invalid RG: 7 to 14 letters and digits" : "RG inválido: de 7 a 14 letras y números")
          : undefined;
      }
      case "passport": return (docOrigin && !isBrazilian && (!passport.trim() || passport.trim().length < 5)) ? (lang === "pt" ? "Passaporte obrigatório (mínimo 5 caracteres)" : lang === "en" ? "Passport required (min. 5 characters)" : "Pasaporte obligatorio (mín. 5 caracteres)") : undefined;
      case "birthDate": return (!birthDate || birthDate.length < 10) ? t.invalidDate : undefined;
      case "height": return (!height || !height.trim()) ? (lang === "pt" ? "Altura obrigatória" : lang === "en" ? "Height required" : "Altura obligatoria") : undefined;
      case "weight": return (!weight || !weight.trim()) ? (lang === "pt" ? "Peso obrigatório" : lang === "en" ? "Weight required" : "Peso obligatorio") : undefined;
      // Número BR tem DDD + 8/9 dígitos; fora do Brasil o tamanho varia demais
      // (Portugal 9, França 9, EUA 10), então exige só um mínimo plausível.
      case "phone": {
        const digitos = phone.replace(/\D/g, "").length;
        return digitos < (isBrPhone ? 10 : 6) ? t.invalidPhone : undefined;
      }
      case "email":
        if (!email || !email.trim()) return lang === "pt" ? "E-mail obrigatório" : lang === "en" ? "Email required" : "Correo obligatorio";
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return t.invalidEmail;
        return undefined;
      // Endereço conforme o país (2026-10-26). Brasil: as regras de sempre.
      // Exterior: só presença, NUNCA o formato do código (recusar um código
      // válido por engano trava o cadastro do turista).
      case "country": return paisSelect === "Outro" && !outroPais.trim() ? t.required : undefined;
      case "zipCode":
        if (enderecoBr) return (!zipCode || zipCode.replace(/\D/g, "").length < 8) ? t.required : undefined;
        return formato.codigoObrigatorio && !zipCode.trim() ? t.required : undefined;
      case "street": return !street.trim() ? t.required : undefined;
      case "number": return enderecoBr && !number.trim() ? t.required : undefined;
      case "neighborhood": return enderecoBr && !neighborhood.trim() ? t.required : undefined;
      case "city": return !city.trim() ? t.required : undefined;
      case "state":
        if (enderecoBr) return !stateUF ? t.required : undefined;
        return formato.regiao && formato.regiaoObrigatoria && !stateUF.trim() ? t.required : undefined;
      default: return undefined;
    }
  };

  const STEP_FIELDS: Record<number, string[]> = {
    0: ["firstName", "lastName", "docOrigin", "cpf", "rg", "passport", "birthDate", "height", "weight"],
    1: ["phone", "email"],
    2: ["country", "zipCode", "state", "city", "street", "number", "neighborhood"],
  };

  // Ao SAIR do campo: marca visitado e valida. "Premiar cedo, punir tarde":
  // campo obrigatório VAZIO não vira erro no blur (só no submit) — evita
  // repreender quem só tabulou; campo com conteúdo inválido erra na hora.
  const handleBlur = (name: string) => {
    setTouched((prev) => ({ ...prev, [name]: true }));
    const hasContent = (fieldValues[name]?.trim().length ?? 0) > 0;
    setErrors((prev) => {
      const next = { ...prev };
      const msg = fieldError(name);
      if (msg && hasContent) next[name] = msg;
      else delete next[name];
      return next;
    });
  };

  // Props de feedback para um Field (erro + check verde + handler de blur)
  const fieldProps = (name: string) => ({
    error: errors[name],
    valid: !!touched[name] && !errors[name] && (fieldValues[name]?.trim().length ?? 0) > 0,
    onBlurField: () => handleBlur(name),
    validLabel,
  });

  const validate = (s: number): boolean => {
    if (s === 3) {
      const errs: Record<string, string> = {};
      if (!docFrontBase64) errs.docFront = t.required;
      if (!lgpdConsent) errs.lgpdConsent = t.mustAcceptLgpd;
      setErrors(errs);
      setTouched((prev) => ({ ...prev, docFront: true, lgpdConsent: true }));
      return Object.keys(errs).length === 0;
    }
    const fields = STEP_FIELDS[s] ?? [];
    const errs: Record<string, string> = {};
    for (const f of fields) { const m = fieldError(f); if (m) errs[f] = m; }
    setErrors(errs);
    setTouched((prev) => { const n = { ...prev }; for (const f of fields) n[f] = true; return n; });
    return Object.keys(errs).length === 0;
  };

  const nextStep = () => {
    if (validate(step)) setStep(s => s + 1);
  };
  const prevStep = () => setStep(s => s - 1);

  // ─── Submit ───────────────────────────────────────────────────────────────────
  const handleSubmit = async () => {
    if (!validate(3)) return;
    setSubmitting(true);
    const fullName = `${firstName.trim()} ${lastName.trim()}`;
    try {
      const result = await submitMutation.mutateAsync({
        name: fullName,
        // A nacionalidade não era enviada (2026-10-20): todo cadastro do link
        // ficava sem ela, o perfil mostrava "Brasileiro" e a edição exigia CPF
        // de estrangeiro.
        nacionalidade: isBrazilian ? "brasileiro" : "estrangeiro",
        cpf: isBrazilian ? cpf : undefined,
        rg: isBrazilian && rg.trim() ? rg : undefined,
        passport: !isBrazilian ? passport : undefined,
        docOrigin,
        birthDate,
        gender,
        height: height ? String(parseFloat(height) || 0) : "0",
        weight: weight ? String(parseFloat(weight) || 0) : "0",
        pedalFreq,
        howFound: origin,
        // Mesmo formato do cadastro do admin ("+DDI número"), pra o telefone do
        // lead virar link de WhatsApp sem adivinhação de país.
        phone: `${phoneDdi} ${phone}`.trim(),
        email,
        instagram,
        // Endereço de casa conforme o país. Número e bairro só existem no
        // formato brasileiro; no exterior o número vai na linha 1.
        zipCode: zipCode.trim(),
        street: street.trim(),
        number: enderecoBr ? number : undefined,
        complement,
        neighborhood: enderecoBr ? neighborhood : undefined,
        city: city.trim(),
        state: stateUF.trim(),
        country,
        lgpdConsent,
        // Idioma em que ele preencheu: decide a língua dos e-mails, do PDF e
        // da página do contrato. Não a nacionalidade (2026-10-15).
        idioma: lang,
      });

      // Upload documents after client is created (SEC-1: use HMAC token, never raw clientId)
      // NÃO-FATAL: o lead já foi criado acima. Se o upload falhar, ainda mostramos
      // a tela de sucesso, assim o usuário não reenvia o formulário e duplica o
      // lead. Mas ela AVISA e oferece reenviar (2026-10-29): em silêncio, os
      // clientes 100 e 104 ficaram sem documento e a loja só viu no perfil.
      const token: string | undefined = (result as any).uploadToken;
      const lados: Array<"front" | "back"> = docBackBase64 ? ["front", "back"] : ["front"];
      setUploadToken(token ?? null);
      setDocsPendentes(token ? await enviarLados(token, lados) : lados);

      setSubmitted(true);
    } catch (err: any) {
      // Cadastro repetido tem texto próprio NO IDIOMA DA PÁGINA: a mensagem do
      // servidor é só em português e esta tela atende turista em EN e ES.
      const duplicado = err?.data?.code === "CONFLICT";
      setErrors({ submit: duplicado ? t.duplicateMessage : (err?.message || t.errorMessage) });
    } finally { setSubmitting(false); }
  };

  // ─── Success screen ───────────────────────────────────────────────────────────
  if (submitted) {
    const waNumber = waData?.number;
    const semDocumento = docsPendentes.length > 0;
    const waMsg = encodeURIComponent(
      (lang === "pt"
        ? "Olá! Acabei de me cadastrar no site da Bike To Go e gostaria de solicitar uma reserva."
        : lang === "en"
        ? "Hi! I just registered on the Bike To Go website and would like to request a reservation."
        : "¡Hola! Acabo de registrarme en el sitio de Bike To Go y me gustaría solicitar una reserva.")
      // Quem chega pelo WhatsApp sem documento já avisa a loja na primeira mensagem.
      + (!semDocumento ? "" : lang === "pt"
        ? " A foto do meu documento não foi enviada pelo site, vou mandar por aqui."
        : lang === "en"
        ? " My document photo didn't go through on the website, I'll send it here."
        : " La foto de mi documento no se envió por el sitio, la mando por aquí.")
    );
    return (
      <div className={`min-h-screen ${bg} flex items-center justify-center p-4`}>
        <div className="max-w-md w-full text-center">
          <div className="motion-enter-spring w-20 h-20 rounded-full bg-primary/20 flex items-center justify-center mx-auto mb-6">
            <Check className="w-10 h-10 text-primary" />
          </div>
          <h1 className={`text-2xl font-bold ${textPrimary} mb-3`}>
            {lang === "pt" ? "Cadastro enviado com sucesso" : lang === "en" ? "Registration submitted successfully" : "Registro enviado con éxito"}
          </h1>
          <p className={`${textSecondary} text-sm leading-relaxed mb-6`}>
            {lang === "pt"
              ? "Seu cadastro foi concluído. Agora você já pode solicitar sua reserva."
              : lang === "en"
              ? "Your registration is complete. You can now request your reservation."
              : "Tu registro fue completado. Ahora puedes solicitar tu reserva."}
          </p>
          {semDocumento && (
            <div role="alert" className="border border-destructive/40 bg-destructive/10 rounded-xl p-5 text-left mb-6">
              <p className={`flex items-center gap-2 text-sm font-semibold ${textPrimary} mb-1.5`}>
                <AlertCircle className="w-4 h-4 text-destructive shrink-0" />
                {lang === "pt" ? "A foto do seu documento não chegou" : lang === "en" ? "Your document photo didn't reach us" : "La foto de tu documento no llegó"}
              </p>
              <p className={`text-sm ${textSecondary} leading-relaxed mb-4`}>
                {reenvio === "falhou"
                  ? (lang === "pt"
                    ? `Não deu de novo. Mande a foto pelo WhatsApp da loja${waNumber ? ", no botão abaixo" : ""}.`
                    : lang === "en"
                    ? `It failed again. Please send the photo through the store's WhatsApp${waNumber ? ", using the button below" : ""}.`
                    : `No funcionó de nuevo. Envía la foto por el WhatsApp de la tienda${waNumber ? ", con el botón de abajo" : ""}.`)
                  : (lang === "pt"
                    ? "Seu cadastro foi feito, mas a foto do documento não foi enviada. Tente de novo."
                    : lang === "en"
                    ? "Your registration was saved, but the document photo wasn't sent. Please try again."
                    : "Tu registro fue guardado, pero la foto del documento no se envió. Inténtalo de nuevo.")}
              </p>
              <button
                type="button"
                onClick={reenviarDocumentos}
                disabled={reenvio === "enviando" || !uploadToken}
                className="inline-flex items-center justify-center gap-2 w-full px-5 py-3 rounded-xl text-sm font-semibold border border-destructive/50 text-destructive hover:bg-destructive/10 transition-colors disabled:opacity-60"
              >
                {reenvio === "enviando"
                  ? <><Loader2 className="w-4 h-4 animate-spin" />{lang === "en" ? "Sending..." : "Enviando..."}</>
                  : <><Upload className="w-4 h-4" />{lang === "pt" ? "Enviar a foto de novo" : lang === "en" ? "Send the photo again" : "Enviar la foto de nuevo"}</>}
              </button>
            </div>
          )}
          {reenvio === "ok" && (
            <div role="status" className="flex items-center gap-2 border border-primary/40 bg-primary/10 rounded-xl p-4 text-left text-sm font-semibold mb-6">
              <CheckCircle2 className="w-4 h-4 text-primary shrink-0" />
              <span className={textPrimary}>
                {lang === "pt" ? "Documento recebido. Obrigado!" : lang === "en" ? "Document received. Thank you!" : "Documento recibido. ¡Gracias!"}
              </span>
            </div>
          )}
          <div className={`${cardBg} border rounded-xl p-5 text-left mb-6`}>
            <p className={`text-sm font-semibold ${textPrimary} mb-2`}>
              {lang === "pt" ? "Próximos passos:" : lang === "en" ? "Next steps:" : "Próximos pasos:"}
            </p>
            <ul className={`text-sm ${textSecondary} space-y-1.5 list-disc list-inside`}>
              <li>{lang === "pt" ? "Escolha a bicicleta desejada." : lang === "en" ? "Choose the desired bicycle." : "Elige la bicicleta deseada."}</li>
              <li>{lang === "pt" ? "Solicite sua reserva pelo WhatsApp." : lang === "en" ? "Request your reservation via WhatsApp." : "Solicita tu reserva por WhatsApp."}</li>
              <li>{lang === "pt" ? "Confirme a disponibilidade." : lang === "en" ? "Confirm availability." : "Confirma la disponibilidad."}</li>
            </ul>
          </div>
          {waNumber && (
            <a
              href={`https://wa.me/55${waNumber}?text=${waMsg}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-2 w-full px-6 py-4 rounded-xl font-semibold text-base shadow-sm transition-[transform,background-color,box-shadow] duration-150 ease-out active:scale-[0.98] bg-primary text-primary-foreground hover:bg-primary/90"
            >
              <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor">
                <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/>
              </svg>
              {lang === "pt" ? "Solicitar reserva pelo WhatsApp" : lang === "en" ? "Request reservation via WhatsApp" : "Solicitar reserva por WhatsApp"}
            </a>
          )}
          {/* Saída do beco sem saída: a tela manda "escolha a bicicleta" e não
              dava como voltar. Link de TEXTO sublinhado de propósito (pedido da
              dona) — dois botões cheios competiriam com o do WhatsApp, que é a
              ação principal. */}
          <a
            href={siteUrl?.url ?? "https://biketogofloripa.com.br/"}
            // py-2: alvo de toque decente no celular (o texto sozinho dava 20px
            // de altura). Sem fundo e sem borda, então continua sendo link, não
            // um segundo botão competindo com o do WhatsApp.
            className={`mt-3 inline-block px-2 py-2 text-sm italic underline underline-offset-4 ${textSecondary} hover:${textPrimary} transition-colors`}
          >
            {lang === "pt" ? "retornar ao site" : lang === "en" ? "return to the website" : "volver al sitio"}
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className={`min-h-screen ${bg} ${textPrimary}`}>
      {/* ─── Lightbox overlay ──────────────────────────────────────────────────── */}
      {lbSrc && (
        <div
          role="dialog"
          aria-modal
          tabIndex={0}
          onClick={closeLb}
          onKeyDown={e => e.key === "Escape" && closeLb()}
          className="fixed inset-0 z-[200] flex items-center justify-center bg-black/80 backdrop-blur-sm"
          style={{ outline: "none" }}
          ref={el => el?.focus()}
        >
          <button
            onClick={closeLb}
            className="absolute top-4 right-4 w-9 h-9 flex items-center justify-center rounded-full bg-white/10 hover:bg-white/20 text-white transition-colors"
            aria-label="Fechar"
          >
            <span className="text-xl leading-none">×</span>
          </button>
          <img
            src={lbSrc}
            alt={lbAlt}
            onClick={e => e.stopPropagation()}
            className="max-w-[90vw] max-h-[90vh] rounded-lg shadow-2xl"
            style={{ objectFit: "contain" }}
          />
        </div>
      )}

      {/* ─── Header ───────────────────────────────────────────────────────────── */}
      <header className={`border-b ${headerBg} backdrop-blur sticky top-0 z-50`}>
        <div className="max-w-2xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {logoSrc ? (
              <img src={logoSrc} alt="Bike To Go" className="h-9 w-auto object-contain" />
            ) : (
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-primary/20 flex items-center justify-center">
                  <Bike className="w-5 h-5 text-primary" />
                </div>
                <div>
                  <h1 className="text-base font-bold text-primary leading-tight">
                    Bike To Go
                  </h1>
                  <p className={`text-[10px] ${textMuted} leading-tight`}>Floripa</p>
                </div>
              </div>
            )}
          </div>
          <div className="flex items-center gap-2">
            <div className={`flex items-center gap-0.5 border rounded-lg p-0.5 ${langBtnBase}`}>
              {languages.map(l => (
                <button key={l.code} onClick={() => changeLang(l.code)} title={l.label}
                  className={`px-2 py-1 rounded-md text-xs font-semibold uppercase transition-[color,background-color,transform] duration-150 ease-out active:scale-95 ${
                    lang === l.code ? "bg-primary text-primary-foreground shadow-sm" : langBtnInactive
                  }`}>
                  {l.code}
                </button>
              ))}
            </div>
            <button onClick={toggleTheme} title={isDark ? "Light mode" : "Dark mode"} className={themeBtnClass}>
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* ─── Progress bar ─────────────────────────────────────────────────────── */}
      <div className={`${progressBg} border-b`}>
        <div className="max-w-2xl mx-auto px-4 py-3">
          <div className="grid gap-1 mb-2" style={{ gridTemplateColumns: `repeat(${STEPS.length}, 1fr)` }}>
            {STEPS.map((_, i) => (
              <button
                key={i}
                onClick={() => { if (i < step) setStep(i); }}
                className={`h-1.5 rounded-full transition-colors duration-300 ease-out ${i <= step ? "bg-primary" : "bg-border"} ${i < step ? "cursor-pointer" : "cursor-default"}`}
                title={i < step ? STEPS[i] : undefined}
              />
            ))}
          </div>
          <div className="hidden sm:grid gap-1" style={{ gridTemplateColumns: `repeat(${STEPS.length}, 1fr)` }}>
            {STEPS.map((s, i) => (
              <button
                key={i}
                onClick={() => { if (i < step) setStep(i); }}
                className={`text-[10px] text-left transition-colors truncate ${
                  i === step ? "text-primary font-semibold" : i < step ? "text-primary/60 cursor-pointer hover:text-primary" : "text-muted-foreground/60 cursor-default"
                }`}
                title={i < step ? s : undefined}
              >
                {s}
              </button>
            ))}
          </div>
          <span className={`text-[11px] sm:hidden ${textSecondary}`}>{step + 1}/{STEPS.length} · {STEPS[step]}</span>
        </div>
      </div>

      <main className="max-w-2xl mx-auto px-4 py-8 pb-32 sm:pb-8">
        {/* Title */}
        <div className="text-center mb-8">
          <span className="inline-block bg-primary text-primary-foreground text-[11px] font-bold px-3 py-1 rounded-full uppercase tracking-widest mb-3">
            {lang === "pt" ? "Pré-Cadastro" : lang === "en" ? "Pre-Registration" : "Pre-Registro"}
          </span>
          <h2 className={`text-3xl font-extrabold ${textPrimary} mb-2`}>
            {lang === "pt" ? (<>Cadastre-se para <span className="text-primary">alugar</span></>)
              : lang === "en" ? (<>Register to <span className="text-primary">rent</span></>)
              : (<>Regístrate para <span className="text-primary">alquilar</span></>)}
          </h2>
          <p className={`${textSecondary} text-sm max-w-md mx-auto leading-relaxed`}>
            {lang === "pt"
              ? "Preencha seus dados e nossa equipe entrará em contato para combinar a bike e os acessórios ideais."
              : lang === "en"
              ? "Fill in your details and our team will contact you to arrange the ideal bike and accessories."
              : "Completa tus datos y nuestro equipo se pondrá en contacto para combinar la bici y los accesorios ideales."}
          </p>
        </div>

        {/* ─── STEP 0: Identificação ────────────────────────────────────────── */}
        {step === 0 && (
          <div className={`motion-enter ${cardBg} border rounded-2xl p-6 space-y-5`}>
            <div className={`flex items-center gap-2 pb-3 border-b ${sectionBorder}`}>
              <span className="text-primary text-sm font-bold uppercase tracking-widest flex items-center gap-2"><IdCard className="w-4 h-4 shrink-0" />{t.sectionIdentification}</span>
            </div>

            {/* ── Grupo 1: Dados pessoais ── */}
            <div className="space-y-4">
              <p className={groupTitle}>
                {lang === "pt" ? "Dados pessoais" : lang === "en" ? "Personal details" : "Datos personales"}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field
                  label={lang === "pt" ? "Nome" : lang === "en" ? "First Name" : "Nombre"}
                  required
                  {...fieldProps("firstName")}
                >
                  <input
                    className={errors.firstName ? inputError : inputNormal}
                    placeholder={lang === "pt" ? "Ex: Maria" : lang === "en" ? "e.g. Maria" : "Ej: María"}
                    value={firstName}
                    onChange={e => setFirstName(e.target.value)}
                    maxLength={60}
                  />
                </Field>
                <Field
                  label={lang === "pt" ? "Sobrenome" : lang === "en" ? "Last Name" : "Apellido"}
                  required
                  {...fieldProps("lastName")}
                >
                  <input
                    className={errors.lastName ? inputError : inputNormal}
                    placeholder={lang === "pt" ? "Ex: Silva" : lang === "en" ? "e.g. Silva" : "Ej: García"}
                    value={lastName}
                    onChange={e => setLastName(e.target.value)}
                    maxLength={60}
                  />
                </Field>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label={t.birthDate} required {...fieldProps("birthDate")}>
                  <input className={errors.birthDate ? inputError : inputNormal} placeholder="DD/MM/AAAA"
                    value={birthDate} onChange={e => setBirthDate(maskDate(e.target.value))} maxLength={10} />
                </Field>
                <Field label={t.gender}>
                  <select className={selectBase} value={gender} onChange={e => setGender(e.target.value)}>
                    <option value="">—</option>
                    <option value="Masculino">{t.genderMale}</option>
                    <option value="Feminino">{t.genderFemale}</option>
                    <option value="Outro">{t.genderOther}</option>
                    <option value="Prefiro não informar">{t.genderPreferNotToSay}</option>
                  </select>
                </Field>
              </div>
            </div>

            {/* ── Grupo 2: Documento ── */}
            <div className={`space-y-4 ${groupDivider}`}>
              <p className={groupTitle}>
                {lang === "pt" ? "Documento" : lang === "en" ? "ID document" : "Documento"}
              </p>
              <Field label={lang === "pt" ? "Nacionalidade" : lang === "en" ? "Nationality" : "Nacionalidad"} required {...fieldProps("docOrigin")}>
                <select className={errors.docOrigin ? `${inputError} appearance-none` : selectBase} value={docOrigin} onChange={e => { setDocOrigin(e.target.value); }}>
                  <option value="">{lang === "pt" ? "Selecione o país" : lang === "en" ? "Select your country" : "Seleccione su país"}</option>
                  {COUNTRIES.map(c => {
                    const v = countryOptionValue(c);
                    return <option key={v} value={v}>{c.flag} {c.name}</option>;
                  })}
                  <option value="Outro">🌍 {lang === "pt" ? "Outro país" : lang === "en" ? "Other country" : "Otro país"}</option>
                </select>
              </Field>
              {isBrazilian && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field label="CPF" required {...fieldProps("cpf")}>
                    <input className={errors.cpf ? inputError : inputNormal} placeholder="000.000.000-00"
                      value={cpf} onChange={e => setCpf(maskCPF(e.target.value))} maxLength={14} />
                  </Field>
                  <Field label={lang === "en" ? "RG (optional)" : "RG (opcional)"} {...fieldProps("rg")}>
                    <input className={errors.rg ? inputError : inputNormal} placeholder="00.000.000-0"
                      value={rg} onChange={e => setRg(maskRG(e.target.value))} maxLength={20} />
                  </Field>
                </div>
              )}
              {docOrigin && !isBrazilian && (
                <Field
                  label={lang === "pt" ? "Passaporte" : lang === "en" ? "Passport" : "Pasaporte"}
                  required
                  {...fieldProps("passport")}
                >
                  <input
                    className={errors.passport ? inputError : inputNormal}
                    placeholder={lang === "pt" ? "Ex: AB123456" : lang === "en" ? "e.g. AB123456" : "Ej: AB123456"}
                    value={passport}
                    onChange={e => setPassport(e.target.value.toUpperCase())}
                    maxLength={20}
                  />
                </Field>
              )}
            </div>

            {/* ── Grupo 3: Pra escolhermos a bike ── */}
            <div className={`space-y-4 ${groupDivider}`}>
              <p className={groupTitle}>
                {lang === "pt"
                  ? "Para escolhermos sua bike ideal"
                  : lang === "en" ? "So we can pick your ideal bike" : "Para elegir tu bici ideal"}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label={t.height} required {...fieldProps("height")}>
                  <input
                    className={errors.height ? inputError : inputNormal}
                    placeholder={t.heightPlaceholder}
                    value={height}
                    onChange={e => setHeight(maskHeight(e.target.value))}
                  />
                </Field>
                <Field
                  label={lang === "pt" ? "Peso (kg)" : lang === "en" ? "Weight (kg)" : "Peso (kg)"}
                  required
                  {...fieldProps("weight")}
                >
                  <input
                    className={errors.weight ? inputError : inputNormal}
                    type="number" min="20" max="300" step="0.1"
                    placeholder={lang === "pt" ? "Ex: 75.5" : "e.g. 75.5"}
                    value={weight}
                    onChange={e => setWeight(e.target.value)}
                  />
                </Field>
              </div>
              <Field label={t.pedalFrequency}>
                <select className={selectBase} value={pedalFreq} onChange={e => setPedalFreq(e.target.value)}>
                  <option value="">—</option>
                  <option value="Raramente">{t.pedalFreqRarely}</option>
                  <option value="1x por semana">{lang === "pt" ? "1x por semana" : lang === "en" ? "1x per week" : "1x por semana"}</option>
                  <option value="2-3x por semana">{lang === "pt" ? "2-3x por semana" : lang === "en" ? "2-3x per week" : "2-3x por semana"}</option>
                  <option value="4-5x por semana">{lang === "pt" ? "4-5x por semana" : lang === "en" ? "4-5x per week" : "4-5x por semana"}</option>
                  <option value="Diariamente">{t.pedalFreqDaily}</option>
                </select>
              </Field>
            </div>
          </div>
        )}

        {/* ─── STEP 1: Contato ──────────────────────────────────────────────── */}
        {step === 1 && (
          <div className={`motion-enter ${cardBg} border rounded-2xl p-6 space-y-5`}>
            <div className={`flex items-center gap-2 pb-3 border-b ${sectionBorder}`}>
              <span className="text-primary text-sm font-bold uppercase tracking-widest flex items-center gap-2"><PhoneIcon className="w-4 h-4 shrink-0" />{t.sectionContact}</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label={t.whatsapp} required {...fieldProps("phone")}>
                {/* Larguras nos WRAPPERS: o `inputBase` já traz `w-full`, que
                    vence um `w-28` solto no próprio campo (mesma classe, ordem
                    do CSS decide) e espremia o número a 34px no celular. */}
                <div className="flex gap-2">
                  <div className="w-28 shrink-0">
                    <select
                      className={selectBase}
                      value={phoneDdiPais}
                      onChange={e => setPhoneDdiPais(e.target.value)}
                      aria-label="DDI"
                    >
                      {DDI_OPTIONS.map(o => (
                        <option key={`${o.name}-${o.code}`} value={o.name}>
                          {o.flag} {o.code} {o.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex-1 min-w-0">
                    <input className={errors.phone ? inputError : inputNormal}
                      placeholder={isBrPhone ? t.whatsappPlaceholder : "912 345 678"}
                      inputMode="tel"
                      value={phone}
                      onChange={e => setPhone(isBrPhone ? maskPhone(e.target.value) : e.target.value)} />
                  </div>
                </div>
              </Field>
              <Field label={t.email} required {...fieldProps("email")}>
                <input className={errors.email ? inputError : inputNormal} placeholder={t.emailPlaceholder}
                  type="email" value={email} onChange={e => setEmail(e.target.value)} />
              </Field>
            </div>
            <Field label={t.instagram}>
              <input className={inputNormal} placeholder={t.instagramPlaceholder}
                value={instagram} onChange={e => setInstagram(e.target.value)} />
            </Field>

            {/* Como nos encontrou — movido da Identificação (é marketing, casa
                com Instagram e alivia o passo 1) */}
            <Field label={t.howFoundUs}>
              <select className={selectBase} value={origin} onChange={e => setOrigin(e.target.value)}>
                <option value="">—</option>
                <option value="Pela internet">{t.howFoundInternet}</option>
                <option value="Instagram">{t.howFoundInstagram}</option>
                <option value="Indicação de amigo">{t.howFoundFriend}</option>
                <option value="Shopify">{t.howFoundShopify}</option>
                <option value="Outro">{t.howFoundOther}</option>
              </select>
            </Field>
          </div>
        )}

        {/* ─── STEP 2: Endereço ─────────────────────────────────────────────── */}
        {step === 2 && (
          <div className={`motion-enter ${cardBg} border rounded-2xl p-6 space-y-5`}>
            <div className={`flex items-center gap-2 pb-3 border-b ${sectionBorder}`}>
              <span className="text-primary text-sm font-bold uppercase tracking-widest flex items-center gap-2"><HomeIcon className="w-4 h-4 shrink-0" />{t.sectionAddress}</span>
            </div>

            {/* País do endereço de CASA. Começa no país do documento; mudar
                aqui troca o formato (Brasil: CEP e UF; exterior: internacional). */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label={lang === "en" ? "Country" : "País"} required {...(paisSelect === "Outro" ? {} : fieldProps("country"))}>
                <select className={selectBase} value={paisSelect} onChange={e => escolherPais(e.target.value)}>
                  {COUNTRIES.map(c => <option key={c.name} value={c.name}>{c.flag} {c.name}</option>)}
                  <option value="Outro">🌍 {lang === "pt" ? "Outro país" : lang === "en" ? "Other country" : "Otro país"}</option>
                </select>
              </Field>
              {paisSelect === "Outro" && (
                <Field label={lang === "pt" ? "Qual país?" : lang === "en" ? "Which country?" : "¿Qué país?"} required {...fieldProps("country")}>
                  <input className={errors.country ? inputError : inputNormal} maxLength={50}
                    value={outroPais} onChange={e => setOutroPais(e.target.value)} />
                </Field>
              )}
            </div>

            {enderecoBr ? (<>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
              <Field label={t.zipCode} required {...fieldProps("zipCode")}>
                <div className="relative">
                  <input className={errors.zipCode ? inputError : inputNormal} placeholder={t.zipCodePlaceholder}
                    value={zipCode} onChange={e => {
                      const v = maskCEP(e.target.value);
                      setZipCode(v);
                      if (v.replace(/\D/g,"").length === 8) fetchCEP(v);
                    }} />
                  {cepLoading && <Loader2 className="absolute right-3 top-3.5 w-4 h-4 animate-spin text-primary" />}
                </div>
              </Field>
              <Field label={t.state} required {...fieldProps("state")}>
                <select className={errors.state ? `${inputError} appearance-none` : selectBase} value={stateUF} onChange={e => setStateUF(e.target.value)}>
                  <option value="">{t.statePlaceholder}</option>
                  {STATES.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              </Field>
              <Field label={t.city} required {...fieldProps("city")}>
                <input className={errors.city ? inputError : inputNormal} placeholder={t.cityPlaceholder}
                  value={city} onChange={e => setCity(e.target.value)} />
              </Field>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="sm:col-span-2">
                <Field label={t.street} required {...fieldProps("street")}>
                  <input className={errors.street ? inputError : inputNormal} placeholder={t.streetPlaceholder}
                    value={street} onChange={e => setStreet(e.target.value)} />
                </Field>
              </div>
              <Field label={t.number} required {...fieldProps("number")}>
                <input className={errors.number ? inputError : inputNormal} placeholder={t.numberPlaceholder}
                  value={number} onChange={e => setNumber(e.target.value)} />
              </Field>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label={t.complement}>
                <input className={inputNormal} placeholder={t.complementPlaceholder}
                  value={complement} onChange={e => setComplement(e.target.value)} />
              </Field>
              <Field label={t.neighborhood} required {...fieldProps("neighborhood")}>
                <input className={errors.neighborhood ? inputError : inputNormal} placeholder={t.neighborhoodPlaceholder}
                  value={neighborhood} onChange={e => setNeighborhood(e.target.value)} />
              </Field>
            </div>
            </>) : (<>
            {/* Endereço internacional: rua e número na linha 1, sem bairro, e o
                código postal com o nome e o exemplo do país (sem validar formato). */}
            <Field
              label={lang === "pt" ? "Endereço" : lang === "en" ? "Address line 1" : "Dirección"}
              required {...fieldProps("street")}
            >
              <input className={errors.street ? inputError : inputNormal} maxLength={255}
                placeholder={lang === "pt" ? "Rua e número" : lang === "en" ? "Street and number" : "Calle y número"}
                value={street} onChange={e => setStreet(e.target.value)} />
            </Field>
            <Field label={lang === "pt" ? "Complemento" : lang === "en" ? "Address line 2" : "Dirección (línea 2)"}>
              <input className={inputNormal} maxLength={100}
                placeholder={lang === "pt" ? "Apto, bloco, casa..." : lang === "en" ? "Apartment, suite, unit..." : "Depto, piso..."}
                value={complement} onChange={e => setComplement(e.target.value)} />
            </Field>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label={t.city} required {...fieldProps("city")}>
                <input className={errors.city ? inputError : inputNormal} maxLength={100}
                  value={city} onChange={e => setCity(e.target.value)} />
              </Field>
              {formato.regiao && (
                <Field label={formato.regiao[lang]} required={formato.regiaoObrigatoria} {...fieldProps("state")}>
                  <input className={errors.state ? inputError : inputNormal} maxLength={50}
                    placeholder={formato.exemploRegiao ? `${lang === "en" ? "e.g." : lang === "es" ? "Ej:" : "Ex:"} ${formato.exemploRegiao}` : undefined}
                    value={stateUF} onChange={e => setStateUF(e.target.value)} />
                </Field>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label={formato.codigo[lang]} required={formato.codigoObrigatorio} {...fieldProps("zipCode")}>
                <input className={errors.zipCode ? inputError : inputNormal} maxLength={10} autoCapitalize="characters"
                  placeholder={formato.exemploCodigo ? `${lang === "en" ? "e.g." : lang === "es" ? "Ej:" : "Ex:"} ${formato.exemploCodigo}` : undefined}
                  value={zipCode} onChange={e => setZipCode(e.target.value.toUpperCase())} />
              </Field>
            </div>
            </>)}
          </div>
        )}

        {/* ─── STEP 3: Documentos + LGPD ────────────────────────────────────── */}
        {step === 3 && (
          <div className="space-y-5">
            {/* Documentos */}
            <div className={`motion-enter ${cardBg} border rounded-2xl p-6 space-y-5`}>
              <div className={`flex items-center gap-2 pb-3 border-b ${sectionBorder}`}>
                <span className="text-primary text-sm font-bold uppercase tracking-widest">{t.sectionDocumentPhotos}</span>
              </div>



              {/* Título da seção de documento — copy da Cassiana (2026-07-17) */}
              <div>
                <p className={`text-xs font-semibold mb-2 ${textSecondary}`}>
                  {lang === "pt"
                    ? "Documento de identificação oficial com foto"
                    : lang === "en" ? "Official photo ID document" : "Documento de identificación oficial con foto"}
                </p>
                <p className={`text-xs font-medium ${textSecondary} mb-1`}>
                  {lang === "pt" ? "Documentos válidos:" : lang === "en" ? "Valid documents:" : "Documentos válidos:"}
                </p>
                <ul className={`text-xs ${textSecondary} mb-3 leading-relaxed list-disc pl-4 space-y-0.5`}>
                  {(lang === "pt"
                    ? ["CNH", "RG", "CIN", "Passaporte"]
                    : lang === "en"
                    ? ["Driver's license (CNH)", "ID card (RG)", "National ID (CIN)", "Passport"]
                    : ["Licencia de conducir (CNH)", "Documento de identidad (RG)", "Cédula nacional (CIN)", "Pasaporte"]
                  ).map((d) => (
                    <li key={d}>{d}</li>
                  ))}
                </ul>
                <p className={`text-xs ${textSecondary} mb-4 leading-relaxed`}>
                  {lang === "pt"
                    ? "Envie o PDF (frente, verso e QR num arquivo só) ou uma foto do documento."
                    : lang === "en"
                    ? "Send a PDF (front, back and QR in one file) or a photo of the document."
                    : "Envía el PDF (frente, dorso y QR en un solo archivo) o una foto del documento."}
                </p>
              </div>

              {/* Zona de upload única */}
              <div>
                <p className={`text-xs font-semibold mb-2 ${textSecondary}`}>
                  {docFrontBase64 && showVerso
                    ? (lang === "pt" ? "Frente" : lang === "en" ? "Front" : "Frente")
                    : docFrontIsPdf
                    ? (lang === "pt" ? "Documento (PDF)" : lang === "en" ? "Document (PDF)" : "Documento (PDF)")
                    : (lang === "pt" ? "Documento" : lang === "en" ? "Document" : "Documento")}
                  <span className="text-destructive ml-0.5">*</span>
                </p>

                {/* Input file oculto */}
                <input
                  ref={frontRef}
                  type="file"
                  accept="image/*,application/pdf"
                  className="hidden"
                  onChange={e => { const f = e.target.files?.[0]; if (f) handleDocPhoto("front", f); }}
                />

                {/* Prévia: PDF */}
                {docFrontBase64 && docFrontIsPdf ? (
                  <div className="relative flex items-center gap-3 rounded-xl border border-primary/30 bg-primary/5 p-4">
                    <div className="w-10 h-10 rounded-lg bg-primary/20 flex items-center justify-center shrink-0">
                      <FileText className="w-5 h-5 text-primary" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className={`text-sm font-medium truncate ${textPrimary}`}>{docFrontName || "documento.pdf"}</p>
                      <p className={`text-xs ${textSecondary}`}>PDF</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => { setDocFrontBase64(null); setDocFrontPreview(null); setDocFrontIsPdf(false); setDocFrontName(""); setShowVerso(false); }}
                      className="w-7 h-7 rounded-full bg-black/20 flex items-center justify-center text-white hover:bg-black/40 transition-[background-color,transform] duration-150 ease-out active:scale-90 shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                    {docFrontUploading && (
                      <div className="absolute inset-0 flex items-center justify-center bg-black/40 rounded-xl">
                        <Loader2 className="w-6 h-6 animate-spin text-primary" />
                      </div>
                    )}
                  </div>
                ) : docFrontPreview ? (
                  /* Prévia: imagem */
                  <div className="relative">
                    <img
                      src={docFrontPreview}
                      alt="Frente"
                      className="w-full h-36 object-cover rounded-xl border border-primary/30 cursor-pointer"
                      onClick={() => openLb(docFrontPreview, lang === "pt" ? "Frente" : "Front")}
                    />
                    <button
                      type="button"
                      onClick={() => { setDocFrontBase64(null); setDocFrontPreview(null); setDocFrontIsPdf(false); setDocFrontName(""); setShowVerso(false); }}
                      className="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/60 flex items-center justify-center text-white hover:bg-black/80 transition-[background-color,transform] duration-150 ease-out active:scale-90"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                    {docFrontUploading && (
                      <div className="absolute inset-0 flex items-center justify-center bg-black/40 rounded-xl">
                        <Loader2 className="w-6 h-6 animate-spin text-primary" />
                      </div>
                    )}
                  </div>
                ) : (
                  /* Drop zone vazia */
                  <div
                    className={`${uploadZoneBase} ${errors.docFront ? "border-destructive/60" : uploadZoneEmpty}`}
                    onClick={() => frontRef.current?.click()}
                    onDragOver={e => e.preventDefault()}
                    onDrop={e => {
                      e.preventDefault();
                      const f = e.dataTransfer.files?.[0];
                      if (f) handleDocPhoto("front", f);
                    }}
                  >
                    <div className="flex justify-center gap-2.5 mb-1">
                      <span className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
                        <FileText className="w-5 h-5 text-primary" />
                      </span>
                      <span className="w-10 h-10 rounded-full bg-muted flex items-center justify-center">
                        <ImageIcon className="w-5 h-5 text-muted-foreground" />
                      </span>
                    </div>
                    <p className={`text-sm font-medium text-center ${errors.docFront ? "text-destructive" : textPrimary}`}>
                      {lang === "pt" ? "Arraste aqui ou clique para selecionar" : lang === "en" ? "Drag here or click to select" : "Arrastra aquí o haz clic para seleccionar"}
                    </p>
                    <p className={`text-xs ${errors.docFront ? "text-destructive" : textMuted}`}>
                      {lang === "pt" ? "PDF ou imagem · até 10 MB" : lang === "en" ? "PDF or image · up to 10 MB" : "PDF o imagen · hasta 10 MB"}
                    </p>
                  </div>
                )}
                {errors.docFront && <p className="text-[11px] text-destructive mt-1">{errors.docFront}</p>}
              </div>

              {/* Botão "Adicionar verso" — só aparece quando: imagem selecionada + não é PDF + verso ainda não visível */}
              {docFrontBase64 && !docFrontIsPdf && !showVerso && (
                <button
                  type="button"
                  onClick={() => setShowVerso(true)}
                  className="text-xs font-medium transition-colors text-muted-foreground hover:text-primary"
                >
                  + {lang === "pt" ? "Adicionar verso (opcional)" : lang === "en" ? "Add back side (optional)" : "Agregar dorso (opcional)"}
                </button>
              )}

              {/* Slot de verso — só quando showVerso e não é PDF */}
              {showVerso && !docFrontIsPdf && (
                <div>
                  <p className={`text-xs font-semibold mb-2 ${textSecondary}`}>
                    {lang === "pt" ? "Verso (opcional)" : lang === "en" ? "Back (optional)" : "Dorso (opcional)"}
                  </p>
                  <input
                    ref={backRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={e => { const f = e.target.files?.[0]; if (f) handleDocPhoto("back", f); }}
                  />
                  {docBackPreview ? (
                    <div className="relative">
                      <img
                        src={docBackPreview}
                        alt="Verso"
                        className="w-full h-36 object-cover rounded-xl border border-primary/30 cursor-pointer"
                        onClick={() => openLb(docBackPreview, lang === "pt" ? "Verso" : "Back")}
                      />
                      <button
                        type="button"
                        onClick={() => { setDocBackBase64(null); setDocBackPreview(null); }}
                        className="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/60 flex items-center justify-center text-white hover:bg-black/80 transition-[background-color,transform] duration-150 ease-out active:scale-90"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                      {docBackUploading && (
                        <div className="absolute inset-0 flex items-center justify-center bg-black/40 rounded-xl">
                          <Loader2 className="w-6 h-6 animate-spin text-primary" />
                        </div>
                      )}
                    </div>
                  ) : (
                    <div
                      className={`${uploadZoneBase} ${uploadZoneEmpty}`}
                      onClick={() => backRef.current?.click()}
                      onDragOver={e => e.preventDefault()}
                      onDrop={e => {
                        e.preventDefault();
                        const f = e.dataTransfer.files?.[0];
                        if (f) handleDocPhoto("back", f);
                      }}
                    >
                      <Upload className="w-6 h-6 text-primary/60" />
                      <p className={`text-xs text-center ${textMuted}`}>
                        {lang === "pt" ? "Clique ou arraste a foto aqui" : lang === "en" ? "Click or drag photo here" : "Haz clic o arrastra la foto aquí"}
                      </p>
                      <p className={`text-[10px] ${textMuted}`}>JPG, PNG, máx. 10 MB</p>
                    </div>
                  )}
                </div>
              )}

              {/* Tutorial CNH digital (ícones lucide, sem emoji) */}
              <div className={`border-t ${sectionBorder} pt-4`}>
                <p className={`text-[13px] font-medium mb-3 flex items-center gap-1.5 ${textSecondary}`}>
                  <HelpCircle className="w-4 h-4 text-muted-foreground shrink-0" />
                  {lang === "pt" ? "Como baixar o PDF da sua CNH digital"
                    : lang === "en" ? "How to download your digital driver's license PDF"
                    : "Cómo descargar el PDF de tu licencia digital"}
                </p>
                <ol className="flex flex-col gap-2.5">
                  {[
                    {
                      icon: Smartphone,
                      pt: "Abra a Carteira Digital de Trânsito ou o gov.br e acesse sua CNH",
                      en: "Open Carteira Digital de Trânsito or gov.br and access your license",
                      es: "Abre Carteira Digital de Trânsito o gov.br y accede a tu licencia",
                    },
                    {
                      icon: Download,
                      pt: "Toque em Exportar / Baixar PDF e salve o arquivo",
                      en: "Tap Export / Download PDF and save the file",
                      es: "Toca Exportar / Descargar PDF y guarda el archivo",
                    },
                    {
                      icon: Upload,
                      pt: "Volte aqui e envie o PDF na área acima",
                      en: "Come back and upload the PDF above",
                      es: "Vuelve y sube el PDF arriba",
                    },
                  ].map((s, i) => {
                    const Icon = s.icon;
                    const last = i === 2;
                    return (
                      <li key={i} className="flex items-center gap-3">
                        <span className={`shrink-0 w-[26px] h-[26px] rounded-full flex items-center justify-center text-[13px] font-medium ${last ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"}`}>{i + 1}</span>
                        <Icon className={`w-[19px] h-[19px] shrink-0 ${last ? "text-primary" : "text-muted-foreground"}`} />
                        <span className={`text-[13px] leading-relaxed ${textSecondary}`}>{lang === "pt" ? s.pt : lang === "en" ? s.en : s.es}</span>
                      </li>
                    );
                  })}
                </ol>
              </div>

              {/* Nota: estrangeiro / foto */}
              <div className="rounded-lg px-3 py-2.5 flex items-start gap-2 bg-muted/40">
                <Info className="w-4 h-4 text-muted-foreground mt-0.5 shrink-0" />
                <span className={`text-xs leading-relaxed ${textSecondary}`}>
                  {lang === "pt"
                    ? "Estrangeiro ou sem CNH digital? Envie uma foto do documento (RG, CIN ou passaporte)."
                    : lang === "en"
                    ? "Foreigner or no digital license? Send a photo of your document (ID card, national ID or passport)."
                    : "¿Extranjero o sin licencia digital? Envía una foto del documento (RG, CIN o pasaporte)."}
                </span>
              </div>
            </div>

            {/* LGPD */}
            <div className={`motion-enter ${cardBg} border rounded-2xl p-6 space-y-4`}>
              <div className={`flex items-center gap-2 pb-3 border-b ${sectionBorder}`}>
                <span className="text-primary text-sm font-bold uppercase tracking-widest flex items-center gap-2"><ShieldCheck className="w-4 h-4 shrink-0" />{t.sectionPrivacy}</span>
              </div>
              <div className={`${lgpdBoxBg} border rounded-lg p-4 text-xs ${textSecondary} leading-relaxed`}>
                <strong className={`${textPrimary} block mb-1`}>{t.lgpdTitle}</strong>
                {t.lgpdText}

                {/* Política completa aberta AQUI, não por link para outro site:
                    o consentimento é dado nesta tela, então o texto que o
                    titular aceita precisa estar ao alcance sem sair do
                    formulário (e sem perder o que já foi preenchido).
                    `<details>` nativo: abre sem JS e é acessível por teclado. */}
                <details className="group mt-3">
                  <summary
                    className={`cursor-pointer list-none font-semibold ${textPrimary} inline-flex items-center gap-1.5 hover:text-primary transition-colors`}
                  >
                    <ChevronDown className="w-3.5 h-3.5 shrink-0 transition-transform group-open:rotate-180" />
                    <span className="underline underline-offset-2">{t.lgpdVerPolitica}</span>
                  </summary>
                  <div className={`mt-3 pt-3 border-t ${sectionBorder} space-y-3 max-h-72 overflow-y-auto pr-1`}>
                    {t.lgpdPolitica.map((secao) => (
                      <div key={secao.titulo}>
                        <strong className={`${textPrimary} block mb-0.5`}>{secao.titulo}</strong>
                        <p className="leading-relaxed">{secao.corpo}</p>
                      </div>
                    ))}
                  </div>
                </details>
              </div>
              <label className="flex items-start gap-3 cursor-pointer">
                <input type="checkbox" checked={lgpdConsent} onChange={e => setLgpdConsent(e.target.checked)}
                  className="mt-0.5 w-4 h-4 accent-primary flex-shrink-0" />
                <span className={`text-sm ${textSecondary} leading-relaxed`}>{t.lgpdConsent}</span>
              </label>
              {errors.lgpdConsent && <p className="text-destructive text-xs">{errors.lgpdConsent}</p>}
              <label className="flex items-start gap-3 cursor-pointer">
                <input type="checkbox" checked={marketingConsent} onChange={e => setMarketingConsent(e.target.checked)}
                  className="mt-0.5 w-4 h-4 accent-primary flex-shrink-0" />
                <span className={`text-sm ${textSecondary} leading-relaxed`}>
                  {lang === "pt" ? "Aceito receber comunicações de marketing e promoções da Bike To Go." : lang === "en" ? "I agree to receive marketing communications and promotions from Bike To Go." : "Acepto recibir comunicaciones de marketing y promociones de Bike To Go."}
                </span>
              </label>

              {errors.submit && (
                <div className="bg-destructive/10 border border-destructive/30 rounded-lg p-4 text-sm text-destructive">
                  {errors.submit}
                </div>
              )}

              <button onClick={handleSubmit} disabled={submitting}
                className="w-full flex items-center justify-center gap-2 px-8 py-4 rounded-xl font-semibold text-base shadow-sm transition-[transform,background-color,box-shadow] duration-150 ease-out active:scale-[0.98] disabled:opacity-50 disabled:active:scale-100 bg-primary text-primary-foreground hover:bg-primary/90">
                {submitting ? (
                  <><Loader2 className="w-5 h-5 animate-spin" />
                    {lang === "pt" ? "Enviando..." : lang === "en" ? "Sending..." : "Enviando..."}
                  </>
                ) : (
                  <><Check className="w-5 h-5" />
                    {lang === "pt" ? "Enviar Pré-Cadastro" : lang === "en" ? "Submit Pre-Registration" : "Enviar Pre-Registro"}
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* ─── Navigation — sticky no mobile ───────────────────────────────── */}
        {step < 3 && (
          <div className="fixed bottom-0 left-0 right-0 sm:static sm:mt-6 px-4 py-3 sm:px-0 sm:py-0 safe-area-bottom bg-background/95 border-t border-border sm:bg-transparent sm:border-0 backdrop-blur sm:backdrop-blur-none z-40">
            <div className={`flex gap-3 max-w-2xl mx-auto ${step === 0 ? "justify-end" : "justify-between"}`}>
              {step > 0 && (
                <button onClick={prevStep} className={navBtnSecondary}>
                  <ChevronLeft className="w-4 h-4" />
                  {lang === "pt" ? "Voltar" : lang === "en" ? "Back" : "Volver"}
                </button>
              )}
              <button onClick={nextStep}
                className="flex items-center gap-2 px-6 py-3 rounded-xl font-semibold text-sm shadow-sm transition-[transform,background-color,box-shadow] duration-150 ease-out active:scale-[0.98] bg-primary text-primary-foreground hover:bg-primary/90">
                {lang === "pt" ? "Continuar" : lang === "en" ? "Continue" : "Continuar"}
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
        {step === 3 && step > 0 && (
          <div className="fixed bottom-0 left-0 right-0 sm:hidden px-4 py-3 safe-area-bottom bg-background/95 border-t border-border backdrop-blur z-40">
            <button onClick={prevStep} className={`${navBtnSecondary} w-full justify-center`}>
              <ChevronLeft className="w-4 h-4" />
              {lang === "pt" ? "Voltar" : lang === "en" ? "Back" : "Volver"}
            </button>
          </div>
        )}
      </main>

      <footer className="border-t border-border py-6 text-center">
        <p className={`text-xs ${textMuted}`}>
          Bike To Go Floripa · {lang === "pt" ? "Aluguel de bicicletas" : lang === "en" ? "Bike rentals" : "Alquiler de bicicletas"}
        </p>
      </footer>
    </div>
  );
}
