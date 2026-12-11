import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

type State = ApiResponse<typeof api, "getState">;
type Order = State["orders"][number];
type TableRow = State["tables"][number];
type MenuItem = State["menu"][number];
type Status = Order["status"];
type Role = "counter" | "kitchen";
type Session = { token: string; role: Role };

const SESSION_KEY = "rqr-session";

function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Session;
    if (parsed && typeof parsed.token === "string" && (parsed.role === "counter" || parsed.role === "kitchen")) {
      return parsed;
    }
  } catch {
    /* ignore */
  }
  return null;
}

const STATUS_META: Record<Status, { label: string; hint: string }> = {
  placed: { label: "New order", hint: "Counter approval ka wait ho raha hai" },
  approved: { label: "Approved", hint: "Kitchen me bheja gaya — cook ke accept ka wait" },
  cooking: { label: "Pending · Cooking", hint: "Khana ban raha hai" },
  ready: { label: "Ready", hint: "Khana ready hai — counter table par serve karega" },
  served: { label: "Served", hint: "Table par serve ho gaya" },
  rejected: { label: "Rejected", hint: "Counter ne reject kiya" },
  cancelled: { label: "Cancelled", hint: "Order cancel ho gaya" },
};

const FLOW_STEPS: { key: Status; label: string }[] = [
  { key: "placed", label: "Order placed" },
  { key: "approved", label: "Counter approved" },
  { key: "cooking", label: "Cooking" },
  { key: "ready", label: "Ready" },
  { key: "served", label: "Served" },
];

function money(currency: string, amount: number): string {
  return `${currency}${amount.toLocaleString("en-IN")}`;
}

function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function minutesAgo(iso: string): number {
  return Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
}

// The QR on a table encodes the full app link with that table's token, so a
// phone camera opens the app straight on that table's menu — no plain text.
function qrPayload(token: string): string {
  try {
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    url.searchParams.set("table", token);
    return url.toString();
  } catch {
    return `?table=${token}`;
  }
}

// Reads the table token the app was opened with: "?table=<token>" from a QR
// scan. Also accepts the older "TABLE:<token>" text form if a QR reader
// passes that through instead of the link.
function tableTokenFromUrl(): string {
  try {
    const url = new URL(window.location.href);
    const raw = url.searchParams.get("table") ?? "";
    const cleaned = raw.replace(/^TABLE:/i, "").trim();
    if (cleaned) return cleaned;
    const fromSearch = url.search.match(/TABLE:([A-Za-z0-9]+)/i);
    if (fromSearch?.[1]) return fromSearch[1];
    const fromHash = url.hash.match(/TABLE:([A-Za-z0-9]+)/i) ?? url.hash.match(/table=([A-Za-z0-9]+)/i);
    if (fromHash?.[1]) return fromHash[1];
    return "";
  } catch {
    return "";
  }
}

/* ------------------------------ Sound alerts ------------------------------ */
// Browsers block audio/speech until the user taps something, so sound stays
// OFF until the staff member taps "Sound On" on their screen (that tap also
// unlocks the AudioContext and speech synthesis).

let audioCtx: AudioContext | null = null;

function playChime(): void {
  try {
    audioCtx ??= new AudioContext();
    const ctx = audioCtx;
    if (ctx.state === "suspended") void ctx.resume();
    const now = ctx.currentTime;
    [880, 1174.66].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const start = now + i * 0.18;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.25, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.4);
    });
  } catch {
    /* audio unavailable — banner still shows */
  }
}

function speakHindi(text: string): void {
  try {
    if (!("speechSynthesis" in window)) return;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "hi-IN";
    utterance.rate = 0.95;
    window.speechSynthesis.speak(utterance);
  } catch {
    /* speech unavailable — chime + banner still fire */
  }
}

function SoundControl({ soundOn, onToggle }: { soundOn: boolean; onToggle: () => void }) {
  return (
    <div
      className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius)] p-3"
      style={{ background: soundOn ? "var(--ok-bg)" : "var(--bad-bg)" }}
    >
      <p className="min-w-52 flex-1 text-sm font-bold">
        {soundOn
          ? "Sound ON hai — naya order aate hi chime bajegi aur awaaz mein announcement hogi."
          : "Sound OFF hai — naya order aane par awaaz nahi aayegi. Browser bina tap ke sound block karta hai, isliye pehle Sound On dabayein."}
      </p>
      <button
        type="button"
        onClick={onToggle}
        aria-pressed={soundOn}
        className="rounded-full px-5 py-2.5 font-display font-black"
        style={
          soundOn
            ? { background: "transparent", border: "1px solid var(--text)", color: "var(--text)" }
            : { background: "var(--accent)", color: "var(--on-accent)" }
        }
      >
        {soundOn ? "Sound Band karein" : "Sound On karein"}
      </button>
    </div>
  );
}

function useQrImage(payload: string): string | null {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(payload, {
      width: 360,
      margin: 1,
      color: { dark: "#1c1917", light: "#ffffff" },
    })
      .then((url) => {
        if (live) setSrc(url);
      })
      .catch(() => {
        if (live) setSrc(null);
      });
    return () => {
      live = false;
    };
  }, [payload]);
  return src;
}

function VegMark({ veg }: { veg: boolean }) {
  return (
    <span
      aria-label={veg ? "Veg" : "Non-veg"}
      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] border-2"
      style={{ borderColor: veg ? "#2f7d3c" : "#a33b2e" }}
    >
      <span
        className="h-1.5 w-1.5 rounded-full"
        style={{ backgroundColor: veg ? "#2f7d3c" : "#a33b2e" }}
      />
    </span>
  );
}

function StatusChip({ status }: { status: Status }) {
  const tone =
    status === "ready" || status === "served"
      ? { background: "var(--ok-bg)", color: "var(--ok)" }
      : status === "rejected" || status === "cancelled"
        ? { background: "var(--bad-bg)", color: "var(--bad)" }
        : { background: "var(--surface-alt)", color: "var(--accent-deep)" };
  return (
    <span
      className="inline-block rounded-full px-2.5 py-1 text-xs font-bold whitespace-nowrap"
      style={tone}
    >
      {STATUS_META[status].label}
    </span>
  );
}

function OrderItemsList({ order, currency }: { order: Order; currency: string }) {
  return (
    <ul className="mt-2 space-y-1 text-sm">
      {order.items.map((item, i) => (
        <li key={i} className="flex justify-between gap-3">
          <span>
            <span className="font-bold">{item.qty} ×</span> {item.itemName}
          </span>
          <span className="text-[var(--dim)]">{money(currency, item.unitPrice * item.qty)}</span>
        </li>
      ))}
    </ul>
  );
}

function useStatusAction(token: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (args: { orderId: number; next: Status }) =>
      await api.setOrderStatus({ token, ...args }),
    onError: () => {},
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["state"] }),
  });
}

type View = "customer" | "counter" | "kitchen" | "dashboard" | "login";
type PrintJob = { kind: "one"; table: TableRow } | { kind: "all" } | null;

export function App() {
  const queryClient = useQueryClient();
  const [session, setSession] = useState<Session | null>(() => loadSession());
  const [view, setView] = useState<View>("customer");
  // Table token from the scanned QR link (?table=...), read once on load so
  // the customer lands directly on that table's menu.
  const [initialTableToken] = useState<string>(() => tableTokenFromUrl());
  const [printJob, setPrintJob] = useState<PrintJob>(null);
  const [soundOn, setSoundOn] = useState<boolean>(() => {
    try {
      return localStorage.getItem("rqr-sound") === "on";
    } catch {
      return false;
    }
  });
  const [banner, setBanner] = useState<{ orderId: number; text: string } | null>(null);

  const state = useQuery({
    queryKey: ["state", session?.token ?? ""],
    queryFn: () => api.getState({ token: session?.token ?? "" }),
    refetchInterval: 4000,
  });
  const data = state.data;
  const role: Role | null = data?.role ?? null;

  // Server says the stored session is gone/invalid -> drop it locally.
  useEffect(() => {
    if (data && session && data.role === null) {
      localStorage.removeItem(SESSION_KEY);
      setSession(null);
      setView("customer");
    }
  }, [data, session]);

  useEffect(() => {
    const clear = () => setPrintJob(null);
    window.addEventListener("afterprint", clear);
    return () => window.removeEventListener("afterprint", clear);
  }, []);

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    try {
      localStorage.setItem("rqr-sound", next ? "on" : "off");
    } catch {
      /* ignore */
    }
    if (next) {
      playChime();
      speakHindi("Sound on ho gaya hai");
    } else {
      try {
        window.speechSynthesis?.cancel();
      } catch {
        /* ignore */
      }
    }
  };

  // New-order alerts: the first load only memorises existing orders (no
  // flood of announcements for old orders); later polls announce fresh ones.
  const seenRef = useRef<{ role: Role; placed: Set<number>; approved: Set<number> } | null>(null);
  useEffect(() => {
    if (!data || !role) return;
    const placed = data.orders.filter((o) => o.status === "placed");
    const approved = data.orders.filter((o) => o.status === "approved");
    if (!seenRef.current || seenRef.current.role !== role) {
      seenRef.current = {
        role,
        placed: new Set(placed.map((o) => o.id)),
        approved: new Set(approved.map((o) => o.id)),
      };
      return;
    }
    const seen = seenRef.current;
    const freshPlaced = placed.filter((o) => !seen.placed.has(o.id));
    const freshApproved = approved.filter((o) => !seen.approved.has(o.id));
    freshPlaced.forEach((o) => seen.placed.add(o.id));
    freshApproved.forEach((o) => seen.approved.add(o.id));
    if (role === "counter" && freshPlaced.length > 0) {
      const newest = freshPlaced[0];
      if (newest) {
        setBanner({ orderId: newest.id, text: `Naya order — ${newest.tableLabel} se order aaya hai` });
        if (soundOn) {
          playChime();
          freshPlaced.forEach((o) => speakHindi(`${o.tableLabel} se order aaya hai`));
        }
      }
    }
    if (role === "kitchen" && freshApproved.length > 0) {
      const newest = freshApproved[0];
      if (newest) {
        setBanner({
          orderId: newest.id,
          text: `Naya order — ${newest.tableLabel} ka order kitchen mein aaya hai`,
        });
        if (soundOn) {
          playChime();
          freshApproved.forEach((o) =>
            speakHindi(`${o.tableLabel} ka order kitchen mein aaya hai, please accept karein`),
          );
        }
      }
    }
  }, [data, role, soundOn]);

  // Banner auto-dismiss.
  useEffect(() => {
    if (!banner) return;
    const t = setTimeout(() => setBanner(null), 8000);
    return () => clearTimeout(t);
  }, [banner]);

  const logout = useMutation({
    mutationFn: async () => (session ? await api.logout({ token: session.token }) : { ok: true as const }),
    onError: () => {},
    onSettled: () => {
      localStorage.removeItem(SESSION_KEY);
      setSession(null);
      setView("customer");
      queryClient.invalidateQueries({ queryKey: ["state"] });
    },
  });

  const counts = useMemo(() => {
    const orders = data?.orders ?? [];
    return {
      placed: orders.filter((o) => o.status === "placed").length,
      approved: orders.filter((o) => o.status === "approved").length,
      ready: orders.filter((o) => o.status === "ready").length,
    };
  }, [data]);

  const tabs: { key: View; label: string; badge?: number }[] = [{ key: "customer", label: "Customer Menu" }];
  if (role === "counter") {
    tabs.push({ key: "counter", label: "Counter", badge: counts.placed + counts.ready });
    tabs.push({ key: "dashboard", label: "Dashboard" });
  }
  if (role === "kitchen") {
    tabs.push({ key: "kitchen", label: "Kitchen", badge: counts.approved });
  }

  const effectiveView: View =
    view === "counter" || view === "dashboard"
      ? role === "counter"
        ? view
        : "customer"
      : view === "kitchen"
        ? role === "kitchen"
          ? view
          : "customer"
        : view;

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <header
        className="px-4 pt-6 pb-5"
        style={{
          background: "linear-gradient(135deg, #173d27 0%, #1e5c3a 55%, #2c2a26 130%)",
          color: "#faf3e3",
        }}
      >
        <div className="mx-auto flex w-full max-w-5xl items-start justify-between gap-3">
          <div>
            <h1 className="font-display text-3xl font-black tracking-tight sm:text-4xl">
              {data?.settings.name ?? "Restaurant"}
            </h1>
            <p className="mt-1 text-sm font-semibold" style={{ color: "#e8d9b8" }}>
              {data?.settings.tagline ?? "QR Ordering System"}
            </p>
          </div>
          {role ? (
            <div className="flex shrink-0 flex-col items-end gap-1">
              <span
                className="rounded-full px-3 py-1 text-xs font-black"
                style={{ background: "rgb(255 255 255 / 0.16)", color: "#ffe9bd" }}
              >
                {role === "counter" ? "Counter / Owner" : "Kitchen"} login
              </span>
              <button
                type="button"
                onClick={() => logout.mutate()}
                className="px-2 text-sm font-bold underline"
                style={{ color: "#e8d9b8" }}
              >
                Logout
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setView("login")}
              className="shrink-0 rounded-full px-4 py-2 text-sm font-black shadow-lg"
              style={{ background: "var(--accent)", color: "#211a13" }}
            >
              Staff Login
            </button>
          )}
        </div>
      </header>

      <nav
        aria-label="System views"
        className="sticky top-0 z-10 flex gap-2 overflow-x-auto border-b border-[var(--border)] bg-[var(--bg)] px-4 py-2"
      >
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setView(tab.key)}
            aria-pressed={effectiveView === tab.key}
            className="relative shrink-0 rounded-full px-4 py-2 text-sm font-bold whitespace-nowrap"
            style={
              effectiveView === tab.key
                ? { background: "var(--accent)", color: "var(--on-accent)" }
                : {
                    background: "var(--surface)",
                    color: "var(--text)",
                    border: "1px solid var(--border)",
                  }
            }
          >
            {tab.label}
            {tab.badge ? (
              <span
                className="ml-2 inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-xs font-black"
                style={{ background: "var(--bad)", color: "#fff" }}
              >
                {tab.badge}
              </span>
            ) : null}
          </button>
        ))}
      </nav>

      {banner && role && (
        <div
          role="alert"
          className="alert-flash sticky top-14 z-20 mx-4 mt-3 flex items-center justify-between gap-3 rounded-[var(--radius)] px-4 py-3 text-white shadow-lg"
        >
          <p className="font-display text-lg font-black sm:text-xl">{banner.text}</p>
          <button
            type="button"
            onClick={() => setBanner(null)}
            aria-label="Alert band karein"
            className="shrink-0 rounded-full bg-white/25 px-3 py-1.5 text-sm font-black"
          >
            OK
          </button>
        </div>
      )}

      <main className="mx-auto w-full max-w-5xl px-4 pt-4 pb-28">
        {state.isPending && <p className="py-10 text-center text-[var(--dim)]">Loading…</p>}
        {state.error && (
          <p className="py-10 text-center" style={{ color: "var(--bad)" }}>
            System load nahi hua.{" "}
            <button type="button" className="underline" onClick={() => state.refetch()}>
              Dobara try karein
            </button>
          </p>
        )}
        {effectiveView === "login" && (
          <LoginView
            onLogin={(s) => {
              localStorage.setItem(SESSION_KEY, JSON.stringify(s));
              setSession(s);
              setView(s.role === "counter" ? "counter" : "kitchen");
            }}
          />
        )}
        {data && effectiveView === "customer" && (
          <CustomerView data={data} initialToken={initialTableToken} />
        )}
        {data && effectiveView === "counter" && session && (
          <CounterView data={data} token={session.token} soundOn={soundOn} onToggleSound={toggleSound} />
        )}
        {data && effectiveView === "kitchen" && session && (
          <KitchenView data={data} token={session.token} soundOn={soundOn} onToggleSound={toggleSound} />
        )}
        {data && effectiveView === "dashboard" && session && (
          <DashboardView data={data} token={session.token} onPrint={setPrintJob} soundOn={soundOn} onToggleSound={toggleSound} />
        )}
      </main>

      <footer className="px-4 pb-8 text-center text-xs text-[var(--dim)]">
        Flow: Table QR scan → Menu order → Counter approval → Kitchen cooking → Ready → Table par
        serve
      </footer>

      {printJob && data && (
        <PrintSheet job={printJob} tables={data.tables} settings={data.settings} onDone={() => setPrintJob(null)} />
      )}
    </div>
  );
}

/* ------------------------------------ Login ----------------------------------- */

function LoginView({ onLogin }: { onLogin: (s: Session) => void }) {
  const [role, setRole] = useState<Role>("counter");
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const login = useMutation({
    mutationFn: async () => await api.login({ role, pin: pin.trim() }),
    onSuccess: (res) => onLogin({ token: res.token, role: res.role }),
    onError: (e) => setError(e.message),
  });

  return (
    <section aria-label="Staff login" className="mx-auto max-w-md rounded-[var(--radius)] bg-[var(--surface)] p-5 shadow-sm">
      <h2 className="font-display text-2xl font-black">Staff Login</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Apni screen chunein — Counter (owner) ya Kitchen. Customer ko login ki zaroorat nahi, wo
        table ka QR scan karke seedha menu khol sakta hai.
      </p>

      <div className="mt-4 grid grid-cols-2 gap-2" role="group" aria-label="Role chunein">
        {(
          [
            { key: "counter", title: "Counter", sub: "Owner / Dashboard" },
            { key: "kitchen", title: "Kitchen", sub: "Cook screen" },
          ] as const
        ).map((r) => (
          <button
            key={r.key}
            type="button"
            onClick={() => {
              setRole(r.key);
              setError("");
            }}
            aria-pressed={role === r.key}
            className="rounded-[var(--radius)] px-4 py-3 text-left"
            style={
              role === r.key
                ? { background: "var(--accent)", color: "var(--on-accent)" }
                : { background: "var(--surface-alt)", color: "var(--text)" }
            }
          >
            <span className="font-display block text-lg font-black">{r.title}</span>
            <span className="text-xs font-bold opacity-80">{r.sub}</span>
          </button>
        ))}
      </div>

      <form
        className="mt-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (pin.trim()) login.mutate();
        }}
      >
        <label className="block text-xs font-bold tracking-wide text-[var(--dim)] uppercase" htmlFor="login-pin">
          {role === "counter" ? "Counter PIN" : "Kitchen PIN"}
        </label>
        <input
          id="login-pin"
          {...FIELDS.login.pin}
          type="password"
          inputMode="numeric"
          autoComplete="off"
          placeholder="PIN likhein"
          value={pin}
          onChange={(e) => setPin(e.target.value)}
          className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-3 text-center font-display text-2xl font-black tracking-[0.3em]"
        />
        {error && (
          <p role="alert" className="mt-2 text-sm font-bold" style={{ color: "var(--bad)" }}>
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={login.isPending || !pin.trim()}
          className="mt-3 w-full rounded-full py-3 font-display text-lg font-black disabled:opacity-50"
          style={{ background: "var(--accent)", color: "var(--on-accent)" }}
        >
          {login.isPending ? "Login ho raha hai…" : `${role === "counter" ? "Counter" : "Kitchen"} kholein`}
        </button>
      </form>

      <div className="mt-4 rounded-lg bg-[var(--surface-alt)] px-3 py-2 text-sm">
        <p className="font-bold">Demo PIN (test ke liye):</p>
        <p>
          Counter: <span className="font-display font-black">1234</span> · Kitchen:{" "}
          <span className="font-display font-black">0000</span>
        </p>
        <p className="mt-1 text-xs text-[var(--dim)]">
          Owner in PINs ko Dashboard se kabhi bhi badal sakta hai — badalne ke baad wahi naya PIN
          lagega.
        </p>
      </div>
    </section>
  );
}

/* ---------------------------------- Customer ---------------------------------- */

function CustomerView({ data, initialToken }: { data: State; initialToken: string }) {
  const queryClient = useQueryClient();
  // Opened via a table QR link -> that table is pre-selected, menu shows
  // immediately. Without a link token this stays empty and the picker shows.
  const [tableToken, setTableToken] = useState<string>(initialToken);
  const [cart, setCart] = useState<Record<number, number>>({});
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [notice, setNotice] = useState("");
  const [placedOrderId, setPlacedOrderId] = useState<number | null>(null);

  const table = data.tables.find((t) => t.token === tableToken) ?? null;
  const availableMenu = data.menu.filter((m) => m.available);
  const categories = useMemo(() => [...new Set(availableMenu.map((m) => m.category))], [availableMenu]);
  const cartCount = Object.values(cart).reduce((a, b) => a + b, 0);
  const cartTotal = Object.entries(cart).reduce((sum, [id, qty]) => {
    const dish = data.menu.find((m) => m.id === Number(id));
    return sum + (dish ? dish.price * qty : 0);
  }, 0);

  const tableOrders = useQuery({
    queryKey: ["tableOrders", tableToken],
    queryFn: () => api.getTableOrders({ tableToken }),
    enabled: tableToken !== "",
    refetchInterval: 4000,
  });
  const myOrders = tableOrders.data?.orders ?? [];
  const tracked = placedOrderId ? (myOrders.find((o) => o.id === placedOrderId) ?? null) : null;

  const place = useMutation({
    mutationFn: async () =>
      await api.placeOrder({
        tableToken,
        customerName: name.trim(),
        note: note.trim(),
        items: Object.entries(cart).map(([id, qty]) => ({ menuItemId: Number(id), qty })),
      }),
    onSuccess: (res) => {
      setPlacedOrderId(res.orderId);
      setCart({});
      setNote("");
      setNotice("");
      queryClient.invalidateQueries({ queryKey: ["tableOrders", tableToken] });
    },
    onError: (error) => setNotice(error.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["state"] }),
  });

  const setQty = (id: number, qty: number) => {
    setCart((prev) => {
      const next = { ...prev };
      if (qty <= 0) delete next[id];
      else next[id] = Math.min(qty, 50);
      return next;
    });
  };

  return (
    <div>
      <section aria-label="Table select" className="rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-sm">
        <h2 className="font-display text-lg font-bold">Aapki table</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Koi login nahi chahiye — असली restaurant me customer table par laga QR scan karta hai aur
          usi table ka menu khul jata hai. Yahan demo ke liye apni table chunein:
        </p>
        {data.tables.length === 0 ? (
          <p className="mt-3 text-sm" style={{ color: "var(--bad)" }}>
            Abhi koi table nahi hai. Pehle Staff Login (Counter) karke Dashboard se table add
            karein — uska QR apne aap ban jayega.
          </p>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2">
            {data.tables.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setTableToken(t.token);
                  setPlacedOrderId(null);
                }}
                aria-pressed={tableToken === t.token}
                className="rounded-full px-4 py-2 text-sm font-bold"
                style={
                  tableToken === t.token
                    ? { background: "var(--accent)", color: "var(--on-accent)" }
                    : {
                        background: "var(--surface-alt)",
                        color: "var(--text)",
                        border: "1px solid var(--border)",
                      }
                }
              >
                {t.label}
              </button>
            ))}
          </div>
        )}
      </section>

      {tracked && (
        <section
          aria-label="Order tracking"
          className="mt-4 rounded-[var(--radius)] p-4 shadow-sm"
          style={{ background: "var(--surface)", border: "2px solid var(--accent)" }}
        >
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-display text-lg font-bold">
              Order #{tracked.id} · {tracked.tableLabel}
            </h2>
            <StatusChip status={tracked.status} />
          </div>
          <p className="mt-1 text-sm text-[var(--dim)]">{STATUS_META[tracked.status].hint}</p>
          {!["rejected", "cancelled"].includes(tracked.status) && (
            <ol className="mt-3 flex flex-wrap gap-x-2 gap-y-1">
              {FLOW_STEPS.map((step, i) => {
                const currentIndex = FLOW_STEPS.findIndex((s) => s.key === tracked.status);
                const done = i <= currentIndex;
                return (
                  <li
                    key={step.key}
                    className="rounded-full px-2.5 py-1 text-xs font-bold"
                    style={
                      done
                        ? { background: "var(--accent)", color: "var(--on-accent)" }
                        : { background: "var(--surface-alt)", color: "var(--dim)" }
                    }
                  >
                    {step.label}
                  </li>
                );
              })}
            </ol>
          )}
          <OrderItemsList order={tracked} currency={data.settings.currency} />
        </section>
      )}

      {table && (
        <section aria-label="Menu" className="mt-5">
          <h2 className="font-display text-2xl font-black">
            Menu <span className="text-base font-bold text-[var(--dim)]">· {table.label}</span>
          </h2>
          {availableMenu.length === 0 && (
            <p className="mt-3 text-sm text-[var(--dim)]">
              Menu abhi khaali hai. Owner Dashboard se dishes add karega.
            </p>
          )}
          {categories.map((category) => (
            <div key={category} className="mt-5">
              <h3 className="text-sm font-black tracking-wide text-[var(--accent-deep)] uppercase">
                {category}
              </h3>
              <ul className="mt-2 grid gap-3 sm:grid-cols-2">
                {availableMenu
                  .filter((m) => m.category === category)
                  .map((dish) => {
                    const qty = cart[dish.id] ?? 0;
                    return (
                      <li key={dish.id} className="rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-sm">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-start gap-2">
                            <VegMark veg={dish.veg} />
                            <div>
                              <p className="font-bold">{dish.name}</p>
                              {dish.description && (
                                <p className="mt-0.5 text-sm text-[var(--dim)]">{dish.description}</p>
                              )}
                            </div>
                          </div>
                          <p className="font-display font-black whitespace-nowrap">
                            {money(data.settings.currency, dish.price)}
                          </p>
                        </div>
                        <div className="mt-3 flex items-center justify-end gap-2">
                          {qty > 0 ? (
                            <>
                              <button
                                type="button"
                                aria-label={`${dish.name} ek kam karein`}
                                onClick={() => setQty(dish.id, qty - 1)}
                                className="h-10 w-10 rounded-full text-lg font-black"
                                style={{ background: "var(--surface-alt)" }}
                              >
                                −
                              </button>
                              <span className="min-w-6 text-center font-black" aria-label={`${dish.name} quantity`}>
                                {qty}
                              </span>
                              <button
                                type="button"
                                aria-label={`${dish.name} ek aur add karein`}
                                onClick={() => setQty(dish.id, qty + 1)}
                                className="h-10 w-10 rounded-full text-lg font-black"
                                style={{ background: "var(--accent)", color: "var(--on-accent)" }}
                              >
                                +
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setQty(dish.id, 1)}
                              className="rounded-full px-5 py-2 text-sm font-black"
                              style={{ background: "var(--accent)", color: "var(--on-accent)" }}
                            >
                              Add +
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
              </ul>
            </div>
          ))}
        </section>
      )}

      {table && cartCount > 0 && (
        <section
          aria-label="Cart"
          className="sticky bottom-3 mt-6 rounded-[var(--radius)] p-4 shadow-lg"
          style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
        >
          <div className="flex items-center justify-between">
            <p className="font-display text-lg font-black">
              {cartCount} item · {money(data.settings.currency, cartTotal)}
            </p>
            <p className="text-sm text-[var(--dim)]">{table.label}</p>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <input
              {...FIELDS.placeOrder.customerName}
              aria-label="Aapka naam (optional)"
              placeholder="Aapka naam (optional)"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2"
            />
            <input
              {...FIELDS.placeOrder.note}
              aria-label="Note (optional)"
              placeholder="Note — kam teekha, bina pyaaz… (optional)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2"
            />
          </div>
          {notice && (
            <p role="alert" className="mt-2 text-sm" style={{ color: "var(--bad)" }}>
              {notice}
            </p>
          )}
          <button
            type="button"
            disabled={place.isPending}
            onClick={() => place.mutate()}
            className="mt-3 w-full rounded-full py-3 font-display text-lg font-black disabled:opacity-50"
            style={{ background: "var(--accent)", color: "var(--on-accent)" }}
          >
            {place.isPending ? "Order ja raha hai…" : "Order karein — Counter par jayega"}
          </button>
        </section>
      )}

      {table && myOrders.length > 0 && !tracked && (
        <section aria-label="Is table ke orders" className="mt-6">
          <h3 className="font-display text-lg font-bold">Is table ke recent orders</h3>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            {myOrders.map((o) => (
              <OrderTicket key={o.id} order={o} currency={data.settings.currency} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/* ----------------------------------- Counter ---------------------------------- */

function OrderTicket({
  order,
  currency,
  children,
}: {
  order: Order;
  currency: string;
  children?: React.ReactNode;
}) {
  return (
    <article className="rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-display text-lg font-black">
            #{order.id} · {order.tableLabel}
          </p>
          <p className="text-xs text-[var(--dim)]">
            {timeOf(order.createdAt)} · {minutesAgo(order.createdAt)} min pehle
            {order.customerName ? ` · ${order.customerName}` : ""}
          </p>
        </div>
        <StatusChip status={order.status} />
      </div>
      <OrderItemsList order={order} currency={currency} />
      {order.note && (
        <p className="mt-2 rounded-lg bg-[var(--surface-alt)] px-3 py-2 text-sm">Note: {order.note}</p>
      )}
      <div className="mt-2 flex items-center justify-between">
        <span className="text-sm text-[var(--dim)]">Total</span>
        <span className="font-display font-black">{money(currency, order.total)}</span>
      </div>
      {children}
    </article>
  );
}

function ActionRow({ children }: { children: React.ReactNode }) {
  return <div className="mt-3 flex flex-wrap gap-2">{children}</div>;
}

function PrimaryButton({
  children,
  onClick,
  disabled,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex-1 rounded-full px-4 py-2.5 font-display font-black disabled:opacity-50"
      style={{ background: "var(--accent)", color: "var(--on-accent)" }}
    >
      {children}
    </button>
  );
}

function GhostButton({
  children,
  onClick,
  danger,
}: {
  children: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-full px-4 py-2.5 font-bold"
      style={{
        border: `1px solid ${danger ? "var(--bad)" : "var(--border)"}`,
        color: danger ? "var(--bad)" : "var(--text)",
        background: "transparent",
      }}
    >
      {children}
    </button>
  );
}

function CounterView({
  data,
  token,
  soundOn,
  onToggleSound,
}: {
  data: State;
  token: string;
  soundOn: boolean;
  onToggleSound: () => void;
}) {
  const act = useStatusAction(token);
  const currency = data.settings.currency;
  const placed = data.orders.filter((o) => o.status === "placed");
  const inKitchen = data.orders.filter((o) => o.status === "approved" || o.status === "cooking");
  const ready = data.orders.filter((o) => o.status === "ready");
  const done = data.orders
    .filter((o) => ["served", "rejected", "cancelled"].includes(o.status))
    .slice(0, 8);

  return (
    <div className="space-y-8">
      <SoundControl soundOn={soundOn} onToggle={onToggleSound} />
      <section aria-label="Naye orders">
        <h2 className="font-display text-2xl font-black">
          Naye orders <span className="text-[var(--dim)]">— approval dein</span>
        </h2>
        {placed.length === 0 && (
          <p className="mt-2 text-sm text-[var(--dim)]">
            Koi naya order nahi. Customer table QR scan karke order karega to order seedha yahan
            aayega.
          </p>
        )}
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          {placed.map((o) => (
            <OrderTicket key={o.id} order={o} currency={currency}>
              <ActionRow>
                <PrimaryButton disabled={act.isPending} onClick={() => act.mutate({ orderId: o.id, next: "approved" })}>
                  Approve — Kitchen bhejein
                </PrimaryButton>
                <GhostButton danger onClick={() => act.mutate({ orderId: o.id, next: "rejected" })}>
                  Reject
                </GhostButton>
              </ActionRow>
            </OrderTicket>
          ))}
        </div>
      </section>

      <section aria-label="Ready orders">
        <h2 className="font-display text-2xl font-black">
          Ready <span className="text-[var(--dim)]">— table par serve karein</span>
        </h2>
        {ready.length === 0 && <p className="mt-2 text-sm text-[var(--dim)]">Abhi koi order ready nahi hai.</p>}
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          {ready.map((o) => (
            <OrderTicket key={o.id} order={o} currency={currency}>
              <ActionRow>
                <PrimaryButton disabled={act.isPending} onClick={() => act.mutate({ orderId: o.id, next: "served" })}>
                  {o.tableLabel} par serve ho gaya
                </PrimaryButton>
              </ActionRow>
            </OrderTicket>
          ))}
        </div>
      </section>

      <section aria-label="Kitchen me chal rahe orders">
        <h2 className="font-display text-2xl font-black">
          Kitchen me <span className="text-[var(--dim)]">— status yahan bhi live dikhta hai</span>
        </h2>
        {inKitchen.length === 0 && (
          <p className="mt-2 text-sm text-[var(--dim)]">Kitchen me abhi koi order nahi hai.</p>
        )}
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          {inKitchen.map((o) => (
            <OrderTicket key={o.id} order={o} currency={currency} />
          ))}
        </div>
      </section>

      {done.length > 0 && (
        <section aria-label="Poore hue orders">
          <h2 className="font-display text-xl font-black text-[var(--dim)]">Poore hue</h2>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            {done.map((o) => (
              <OrderTicket key={o.id} order={o} currency={currency} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/* ----------------------------------- Kitchen ---------------------------------- */

function KitchenView({
  data,
  token,
  soundOn,
  onToggleSound,
}: {
  data: State;
  token: string;
  soundOn: boolean;
  onToggleSound: () => void;
}) {
  const act = useStatusAction(token);
  const currency = data.settings.currency;
  const incoming = data.orders.filter((o) => o.status === "approved");
  const cooking = data.orders.filter((o) => o.status === "cooking");
  const ready = data.orders.filter((o) => o.status === "ready");

  return (
    <div className="space-y-8">
      <SoundControl soundOn={soundOn} onToggle={onToggleSound} />
      <p className="rounded-lg bg-[var(--surface-alt)] px-3 py-2 text-sm font-bold">
        Kitchen screen par sirf orders dikhte hain — menu ya counter controls yahan nahi hain.
      </p>
      <section aria-label="Kitchen ke naye orders">
        <h2 className="font-display text-2xl font-black">
          Naye orders <span className="text-[var(--dim)]">— counter se approved</span>
        </h2>
        {incoming.length === 0 && (
          <p className="mt-2 text-sm text-[var(--dim)]">
            Koi naya order nahi. Counter approve karega tab order yahan aayega.
          </p>
        )}
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          {incoming.map((o) => (
            <OrderTicket key={o.id} order={o} currency={currency}>
              <ActionRow>
                <PrimaryButton disabled={act.isPending} onClick={() => act.mutate({ orderId: o.id, next: "cooking" })}>
                  Accept — banana shuru
                </PrimaryButton>
              </ActionRow>
              <p className="mt-2 text-xs text-[var(--dim)]">
                Accept karte hi Counter aur Kitchen dono par "Pending · Cooking" dikhega.
              </p>
            </OrderTicket>
          ))}
        </div>
      </section>

      <section aria-label="Ban rahe orders">
        <h2 className="font-display text-2xl font-black">Pending · Khana ban raha hai</h2>
        {cooking.length === 0 && <p className="mt-2 text-sm text-[var(--dim)]">Abhi kuch nahi ban raha.</p>}
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          {cooking.map((o) => (
            <OrderTicket key={o.id} order={o} currency={currency}>
              <ActionRow>
                <PrimaryButton disabled={act.isPending} onClick={() => act.mutate({ orderId: o.id, next: "ready" })}>
                  Khana Ready hai
                </PrimaryButton>
              </ActionRow>
              <p className="mt-2 text-xs text-[var(--dim)]">
                Ready dabate hi dono systems par "Ready" dikhega — counter table par serve karega.
              </p>
            </OrderTicket>
          ))}
        </div>
      </section>

      <section aria-label="Ready orders kitchen">
        <h2 className="font-display text-2xl font-black">
          Ready <span className="text-[var(--dim)]">— counter ke serve ka wait</span>
        </h2>
        {ready.length === 0 && (
          <p className="mt-2 text-sm text-[var(--dim)]">Koi ready order wait nahi kar raha.</p>
        )}
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          {ready.map((o) => (
            <OrderTicket key={o.id} order={o} currency={currency} />
          ))}
        </div>
      </section>
    </div>
  );
}

/* ---------------------------------- Dashboard --------------------------------- */

function DashboardView({
  data,
  token,
  onPrint,
  soundOn,
  onToggleSound,
}: {
  data: State;
  token: string;
  onPrint: (job: PrintJob) => void;
  soundOn: boolean;
  onToggleSound: () => void;
}) {
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["state"] });
  const [notice, setNotice] = useState("");

  const [rName, setRName] = useState(data.settings.name);
  const [rTagline, setRTagline] = useState(data.settings.tagline);
  const [rCurrency, setRCurrency] = useState(data.settings.currency);
  const saveSettings = useMutation({
    mutationFn: async () =>
      await api.updateSettings({ token, name: rName.trim(), tagline: rTagline.trim(), currency: rCurrency.trim() }),
    onSuccess: () => setNotice("Restaurant details save ho gayi."),
    onError: (e) => setNotice(e.message),
    onSettled: invalidate,
  });

  const [tLabel, setTLabel] = useState("");
  const [tSeats, setTSeats] = useState("4");
  const addTable = useMutation({
    mutationFn: async () => await api.addTable({ token, label: tLabel.trim(), seats: Number(tSeats) || 4 }),
    onSuccess: () => {
      setTLabel("");
      setTSeats("4");
      setNotice("Table add ho gayi — uska QR code neeche ban gaya hai.");
    },
    onError: (e) => setNotice(e.message),
    onSettled: invalidate,
  });

  const [dName, setDName] = useState("");
  const [dDesc, setDDesc] = useState("");
  const [dPrice, setDPrice] = useState("");
  const [dCategory, setDCategory] = useState("");
  const [dVeg, setDVeg] = useState(true);
  const addDish = useMutation({
    mutationFn: async () =>
      await api.addMenuItem({
        token,
        name: dName.trim(),
        description: dDesc.trim(),
        price: Number(dPrice) || 0,
        category: dCategory.trim() || "Main",
        veg: dVeg,
      }),
    onSuccess: () => {
      setDName("");
      setDDesc("");
      setDPrice("");
      setNotice("Dish menu me add ho gayi.");
    },
    onError: (e) => setNotice(e.message),
    onSettled: invalidate,
  });

  const [newCounterPin, setNewCounterPin] = useState("");
  const [newKitchenPin, setNewKitchenPin] = useState("");
  const changePin = useMutation({
    mutationFn: async (args: { target: Role; newPin: string }) =>
      await api.changePin({ token, target: args.target, newPin: args.newPin }),
    onSuccess: (_res, args) => {
      if (args.target === "counter") setNewCounterPin("");
      else setNewKitchenPin("");
      setNotice(`${args.target === "counter" ? "Counter" : "Kitchen"} PIN badal gaya hai.`);
    },
    onError: (e) => setNotice(e.message),
    onSettled: invalidate,
  });

  const inputCls = "w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm";
  const labelCls = "block text-xs font-bold tracking-wide text-[var(--dim)] uppercase";

  return (
    <div className="space-y-8">
      <SoundControl soundOn={soundOn} onToggle={onToggleSound} />
      {notice && (
        <p role="status" className="rounded-lg bg-[var(--surface-alt)] px-3 py-2 text-sm font-bold">
          {notice}
        </p>
      )}

      <section aria-label="Restaurant details" className="rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-sm">
        <h2 className="font-display text-xl font-black">Restaurant details</h2>
        <form
          className="mt-3 grid gap-3 sm:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!rName.trim()) {
              setNotice("Restaurant ka naam khaali nahi ho sakta.");
              return;
            }
            saveSettings.mutate();
          }}
        >
          <div>
            <label className={labelCls} htmlFor="r-name">Restaurant ka naam</label>
            <input id="r-name" aria-label="Restaurant ka naam" {...FIELDS.updateSettings.name} value={rName} onChange={(e) => setRName(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className={labelCls} htmlFor="r-tagline">Tagline</label>
            <input id="r-tagline" aria-label="Tagline" {...FIELDS.updateSettings.tagline} value={rTagline} onChange={(e) => setRTagline(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className={labelCls} htmlFor="r-currency">Currency symbol</label>
            <input id="r-currency" aria-label="Currency symbol" {...FIELDS.updateSettings.currency} value={rCurrency} onChange={(e) => setRCurrency(e.target.value)} className={inputCls} />
          </div>
          <div className="sm:col-span-3">
            <button
              type="submit"
              disabled={saveSettings.isPending}
              className="rounded-full px-5 py-2 font-display font-black disabled:opacity-50"
              style={{ background: "var(--accent)", color: "var(--on-accent)" }}
            >
              Save karein
            </button>
          </div>
        </form>
      </section>

      <section aria-label="Tables aur QR codes">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-2xl font-black">Tables & QR codes</h2>
          {data.tables.length > 0 && (
            <button
              type="button"
              onClick={() => onPrint({ kind: "all" })}
              className="rounded-full px-4 py-2 text-sm font-black"
              style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
            >
              Sab QR print karein
            </button>
          )}
        </div>
        <form
          className="mt-3 flex flex-wrap items-end gap-2 rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-sm"
          onSubmit={(e) => {
            e.preventDefault();
            if (!tLabel.trim()) {
              setNotice("Table ka naam likhein — jaise Table 5 ya Family Table.");
              return;
            }
            addTable.mutate();
          }}
        >
          <div className="min-w-44 flex-1">
            <label className={labelCls} htmlFor="t-label">Nayi table ka naam</label>
            <input id="t-label" aria-label="Nayi table ka naam" {...FIELDS.addTable.label} placeholder="Table 5" value={tLabel} onChange={(e) => setTLabel(e.target.value)} className={inputCls} />
          </div>
          <div className="w-28">
            <label className={labelCls} htmlFor="t-seats">Seats</label>
            <input id="t-seats" aria-label="Seats" {...FIELDS.addTable.seats} value={tSeats} onChange={(e) => setTSeats(e.target.value)} className={inputCls} />
          </div>
          <button
            type="submit"
            disabled={addTable.isPending}
            className="rounded-full px-6 py-2.5 font-display text-lg font-black disabled:opacity-50"
            style={{ background: "var(--accent)", color: "var(--on-accent)" }}
          >
            + Table add karein
          </button>
          <p className="w-full text-xs text-[var(--dim)]">
            Table add karte hi uska QR code apne aap generate ho jata hai — print karke table par
            laga dein.
          </p>
        </form>

        {data.tables.length === 0 && (
          <p className="mt-3 text-sm text-[var(--dim)]">Abhi koi table nahi hai. Upar se pehli table add karein.</p>
        )}
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {data.tables.map((t) => (
            <TableCard key={t.id} table={t} settings={data.settings} token={token} onPrint={onPrint} setNotice={setNotice} invalidate={invalidate} />
          ))}
        </div>
      </section>

      <section aria-label="Menu manager">
        <h2 className="font-display text-2xl font-black">Menu manager</h2>
        <form
          className="mt-3 grid gap-3 rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-sm sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!dName.trim()) {
              setNotice("Dish ka naam likhein.");
              return;
            }
            if (!dPrice || Number(dPrice) < 0) {
              setNotice("Dish ki sahi price likhein.");
              return;
            }
            addDish.mutate();
          }}
        >
          <div>
            <label className={labelCls} htmlFor="d-name">Dish ka naam</label>
            <input id="d-name" aria-label="Dish ka naam" {...FIELDS.addMenuItem.name} placeholder="Paneer Butter Masala" value={dName} onChange={(e) => setDName(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className={labelCls} htmlFor="d-price">Price ({data.settings.currency})</label>
            <input id="d-price" aria-label="Price" {...FIELDS.addMenuItem.price} placeholder="240" value={dPrice} onChange={(e) => setDPrice(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className={labelCls} htmlFor="d-category">Category</label>
            <input id="d-category" aria-label="Category" {...FIELDS.addMenuItem.category} placeholder="Main Course" value={dCategory} onChange={(e) => setDCategory(e.target.value)} className={inputCls} list="category-list" />
            <datalist id="category-list">
              {[...new Set(data.menu.map((m) => m.category))].map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </div>
          <div>
            <label className={labelCls} htmlFor="d-desc">Description</label>
            <input id="d-desc" aria-label="Description" {...FIELDS.addMenuItem.description} placeholder="Cottage cheese, makhani gravy…" value={dDesc} onChange={(e) => setDDesc(e.target.value)} className={inputCls} />
          </div>
          <label className="flex items-center gap-2 text-sm font-bold">
            <input type="checkbox" checked={dVeg} onChange={(e) => setDVeg(e.target.checked)} className="h-5 w-5" aria-label="Dish veg hai" />
            Veg dish
          </label>
          <div>
            <button
              type="submit"
              disabled={addDish.isPending}
              className="rounded-full px-5 py-2 font-display font-black disabled:opacity-50"
              style={{ background: "var(--accent)", color: "var(--on-accent)" }}
            >
              + Dish add karein
            </button>
          </div>
        </form>

        {data.menu.length === 0 && (
          <p className="mt-3 text-sm text-[var(--dim)]">Menu khaali hai — pehli dish add karein.</p>
        )}
        <ul className="mt-4 grid gap-3 lg:grid-cols-2">
          {data.menu.map((dish) => (
            <MenuRow key={dish.id} dish={dish} currency={data.settings.currency} token={token} setNotice={setNotice} invalidate={invalidate} />
          ))}
        </ul>
      </section>

      <section aria-label="Staff PINs" className="rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-sm">
        <h2 className="font-display text-xl font-black">Staff PINs</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Counter aur Kitchen ke login PIN yahan se badlein. Demo default: Counter 1234 · Kitchen
          0000. Kitchen staff ko sirf Kitchen PIN dein — use Counter ya Dashboard nahi khulega.
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (newCounterPin.trim().length >= 4) changePin.mutate({ target: "counter", newPin: newCounterPin.trim() });
              else setNotice("PIN kam se kam 4 characters ka rakhein.");
            }}
          >
            <div className="flex-1">
              <label className={labelCls} htmlFor="pin-counter">Naya Counter PIN</label>
              <input id="pin-counter" aria-label="Naya Counter PIN" {...FIELDS.changePin.newPin} type="password" inputMode="numeric" autoComplete="off" value={newCounterPin} onChange={(e) => setNewCounterPin(e.target.value)} className={inputCls} />
            </div>
            <button type="submit" disabled={changePin.isPending} className="rounded-full px-4 py-2 font-display font-black disabled:opacity-50" style={{ background: "var(--accent)", color: "var(--on-accent)" }}>
              Badlein
            </button>
          </form>
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (newKitchenPin.trim().length >= 4) changePin.mutate({ target: "kitchen", newPin: newKitchenPin.trim() });
              else setNotice("PIN kam se kam 4 characters ka rakhein.");
            }}
          >
            <div className="flex-1">
              <label className={labelCls} htmlFor="pin-kitchen">Naya Kitchen PIN</label>
              <input id="pin-kitchen" aria-label="Naya Kitchen PIN" {...FIELDS.changePin.newPin} type="password" inputMode="numeric" autoComplete="off" value={newKitchenPin} onChange={(e) => setNewKitchenPin(e.target.value)} className={inputCls} />
            </div>
            <button type="submit" disabled={changePin.isPending} className="rounded-full px-4 py-2 font-display font-black disabled:opacity-50" style={{ background: "var(--accent)", color: "var(--on-accent)" }}>
              Badlein
            </button>
          </form>
        </div>
      </section>
    </div>
  );
}

function TableCard({
  table,
  settings,
  token,
  onPrint,
  setNotice,
  invalidate,
}: {
  table: TableRow;
  settings: State["settings"];
  token: string;
  onPrint: (job: PrintJob) => void;
  setNotice: (s: string) => void;
  invalidate: () => void;
}) {
  const qr = useQrImage(qrPayload(table.token));
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState(table.label);
  const [seats, setSeats] = useState(String(table.seats));
  const [confirmDelete, setConfirmDelete] = useState(false);

  const update = useMutation({
    mutationFn: async () =>
      await api.updateTable({ token, id: table.id, label: label.trim(), seats: Number(seats) || table.seats }),
    onSuccess: () => {
      setEditing(false);
      setNotice("Table update ho gayi.");
    },
    onError: (e) => setNotice(e.message),
    onSettled: invalidate,
  });
  const remove = useMutation({
    mutationFn: async () => await api.deleteTable({ token, id: table.id }),
    onSuccess: () => setNotice("Table delete ho gayi."),
    onError: (e) => setNotice(e.message),
    onSettled: invalidate,
  });

  return (
    <article className="rounded-[var(--radius)] bg-[var(--surface)] p-4 text-center shadow-sm">
      <p className="text-xs font-bold tracking-wide text-[var(--dim)] uppercase">{settings.name}</p>
      {qr ? (
        <img src={qr} alt={`${table.label} ka QR code`} className="mx-auto mt-2 h-40 w-40 rounded-lg" />
      ) : (
        <div className="mx-auto mt-2 flex h-40 w-40 items-center justify-center rounded-lg bg-[var(--surface-alt)] text-sm text-[var(--dim)]">
          QR ban raha hai…
        </div>
      )}
      <p className="font-display mt-2 text-xl font-black">{table.label}</p>
      <p className="text-xs text-[var(--dim)]">{table.seats} seats · Scan karke menu dekhein aur order karein</p>
      <p className="mt-1 text-[11px] break-all text-[var(--dim)]">
        Link:{" "}
        <a href={qrPayload(table.token)} className="underline">
          {qrPayload(table.token)}
        </a>
      </p>

      {editing ? (
        <form
          className="mt-3 space-y-2 text-left"
          onSubmit={(e) => {
            e.preventDefault();
            if (!label.trim()) {
              setNotice("Table ka naam khaali nahi ho sakta.");
              return;
            }
            update.mutate();
          }}
        >
          <input aria-label="Table ka naam" {...FIELDS.updateTable.label} value={label} onChange={(e) => setLabel(e.target.value)} className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm" />
          <input aria-label="Seats" {...FIELDS.updateTable.seats} value={seats} onChange={(e) => setSeats(e.target.value)} className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm" />
          <div className="flex gap-2">
            <button type="submit" disabled={update.isPending} className="flex-1 rounded-full py-2 font-display font-black disabled:opacity-50" style={{ background: "var(--accent)", color: "var(--on-accent)" }}>
              Save
            </button>
            <GhostButton onClick={() => setEditing(false)}>Cancel</GhostButton>
          </div>
        </form>
      ) : (
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          <button
            type="button"
            onClick={() => onPrint({ kind: "one", table })}
            className="rounded-full px-4 py-2 text-sm font-black"
            style={{ background: "var(--accent)", color: "var(--on-accent)" }}
          >
            Print QR
          </button>
          <GhostButton
            onClick={() => {
              setLabel(table.label);
              setSeats(String(table.seats));
              setEditing(true);
            }}
          >
            Edit
          </GhostButton>
          {confirmDelete ? (
            <>
              <GhostButton danger onClick={() => remove.mutate()}>
                Pakka delete?
              </GhostButton>
              <GhostButton onClick={() => setConfirmDelete(false)}>Nahi</GhostButton>
            </>
          ) : (
            <GhostButton danger onClick={() => setConfirmDelete(true)}>
              Delete
            </GhostButton>
          )}
        </div>
      )}
    </article>
  );
}

function MenuRow({
  dish,
  currency,
  token,
  setNotice,
  invalidate,
}: {
  dish: MenuItem;
  currency: string;
  token: string;
  setNotice: (s: string) => void;
  invalidate: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(dish.name);
  const [desc, setDesc] = useState(dish.description);
  const [price, setPrice] = useState(String(dish.price));
  const [category, setCategory] = useState(dish.category);
  const [veg, setVeg] = useState(dish.veg);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const save = useMutation({
    mutationFn: async () =>
      await api.updateMenuItem({
        token,
        id: dish.id,
        name: name.trim(),
        description: desc.trim(),
        price: Number(price) || 0,
        category: category.trim() || "Main",
        veg,
        available: dish.available,
      }),
    onSuccess: () => {
      setEditing(false);
      setNotice("Dish update ho gayi.");
    },
    onError: (e) => setNotice(e.message),
    onSettled: invalidate,
  });
  const toggleAvailable = useMutation({
    mutationFn: async () =>
      await api.updateMenuItem({
        token,
        id: dish.id,
        name: dish.name,
        description: dish.description,
        price: dish.price,
        category: dish.category,
        veg: dish.veg,
        available: !dish.available,
      }),
    onError: (e) => setNotice(e.message),
    onSettled: invalidate,
  });
  const remove = useMutation({
    mutationFn: async () => await api.deleteMenuItem({ token, id: dish.id }),
    onSuccess: () => setNotice("Dish delete ho gayi."),
    onError: (e) => setNotice(e.message),
    onSettled: invalidate,
  });

  const inputCls = "w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm";

  if (editing) {
    return (
      <li className="rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-sm">
        <form
          className="grid gap-2 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) {
              setNotice("Dish ka naam khaali nahi ho sakta.");
              return;
            }
            save.mutate();
          }}
        >
          <input aria-label="Dish ka naam" {...FIELDS.updateMenuItem.name} value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
          <input aria-label="Price" {...FIELDS.updateMenuItem.price} value={price} onChange={(e) => setPrice(e.target.value)} className={inputCls} />
          <input aria-label="Category" {...FIELDS.updateMenuItem.category} value={category} onChange={(e) => setCategory(e.target.value)} className={inputCls} />
          <input aria-label="Description" {...FIELDS.updateMenuItem.description} value={desc} onChange={(e) => setDesc(e.target.value)} className={inputCls} />
          <label className="flex items-center gap-2 text-sm font-bold">
            <input type="checkbox" checked={veg} onChange={(e) => setVeg(e.target.checked)} className="h-5 w-5" aria-label="Veg dish" />
            Veg
          </label>
          <div className="flex gap-2">
            <button type="submit" disabled={save.isPending} className="flex-1 rounded-full py-2 font-display font-black disabled:opacity-50" style={{ background: "var(--accent)", color: "var(--on-accent)" }}>
              Save
            </button>
            <GhostButton onClick={() => setEditing(false)}>Cancel</GhostButton>
          </div>
        </form>
      </li>
    );
  }

  return (
    <li className="rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2">
          <VegMark veg={dish.veg} />
          <div>
            <p className="font-bold">
              {dish.name} <span className="text-xs font-bold text-[var(--dim)]">· {dish.category}</span>
            </p>
            {dish.description && <p className="text-sm text-[var(--dim)]">{dish.description}</p>}
            {!dish.available && (
              <p className="text-xs font-bold" style={{ color: "var(--bad)" }}>
                Abhi available nahi — customer ko nahi dikhega
              </p>
            )}
          </div>
        </div>
        <p className="font-display font-black whitespace-nowrap">{money(currency, dish.price)}</p>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <GhostButton
          onClick={() => {
            setName(dish.name);
            setDesc(dish.description);
            setPrice(String(dish.price));
            setCategory(dish.category);
            setVeg(dish.veg);
            setEditing(true);
          }}
        >
          Edit
        </GhostButton>
        <GhostButton onClick={() => toggleAvailable.mutate()}>
          {dish.available ? "Unavailable karein" : "Available karein"}
        </GhostButton>
        {confirmDelete ? (
          <>
            <GhostButton danger onClick={() => remove.mutate()}>
              Pakka delete?
            </GhostButton>
            <GhostButton onClick={() => setConfirmDelete(false)}>Nahi</GhostButton>
          </>
        ) : (
          <GhostButton danger onClick={() => setConfirmDelete(true)}>
            Delete
          </GhostButton>
        )}
      </div>
    </li>
  );
}

/* --------------------------------- Print sheet -------------------------------- */

function PrintCard({ table, settings }: { table: TableRow; settings: State["settings"] }) {
  const qr = useQrImage(qrPayload(table.token));
  return (
    <div
      className="flex w-64 flex-col items-center rounded-2xl border-2 p-5 text-center"
      style={{ borderColor: "#1c1917", color: "#1c1917", background: "#ffffff" }}
    >
      <p className="font-display text-xl font-black">{settings.name}</p>
      <p className="text-xs">{settings.tagline}</p>
      {qr ? <img src={qr} alt={`${table.label} QR`} className="mt-3 h-48 w-48" /> : <div className="mt-3 h-48 w-48" />}
      <p className="font-display mt-3 text-2xl font-black">{table.label}</p>
      <p className="text-sm font-bold">Scan karein · Menu dekhein · Order karein</p>
    </div>
  );
}

function PrintSheet({
  job,
  tables,
  settings,
  onDone,
}: {
  job: NonNullable<PrintJob>;
  tables: TableRow[];
  settings: State["settings"];
  onDone: () => void;
}) {
  const list = job.kind === "one" ? [job.table] : tables;
  useEffect(() => {
    const t = setTimeout(() => window.print(), 500);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="print-area fixed inset-0 z-50 overflow-auto bg-white p-6">
      <div className="mb-4 flex items-center justify-between print:hidden">
        <p className="font-bold text-black">Print preview — {list.length} QR card</p>
        <div className="flex gap-2">
          <button type="button" onClick={() => window.print()} className="rounded-full bg-black px-4 py-2 font-bold text-white">
            Print karein
          </button>
          <button type="button" onClick={onDone} className="rounded-full border border-black px-4 py-2 font-bold text-black">
            Band karein
          </button>
        </div>
      </div>
      <div className="flex flex-wrap gap-4">
        {list.map((t) => (
          <PrintCard key={t.id} table={t} settings={settings} />
        ))}
      </div>
    </div>
  );
}
