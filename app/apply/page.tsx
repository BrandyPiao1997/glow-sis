"use client";

import { useEffect, useState } from "react";
import { dicts, type Dict, LANGS, WECHAT_ID, CONTACT_EMAIL, WHATSAPP_DISPLAY, WHATSAPP_LINK } from "@/lib/i18n";
import type { ContactMethod, Lang, Status } from "@/lib/types";
import { CONTACT_METHODS, SIMPLE_SERVICES } from "@/lib/types";

// A value pill with a Copy button — used for the clinic contact rows
// (email is also a mailto link, WhatsApp a wa.me link).
function CopyPill({
  value,
  href,
  label,
  copiedLabel,
}: {
  value: string;
  href?: string;
  label: string;
  copiedLabel: string;
}) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = value;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  }
  return (
    <span className="inline-flex items-center gap-2 rounded-full bg-white border border-line px-3 py-1.5 text-sm font-medium">
      {href ? (
        <a href={href} className="font-semibold text-brand hover:underline">
          {value}
        </a>
      ) : (
        <span className="font-semibold text-brand">{value}</span>
      )}
      <button
        type="button"
        onClick={copy}
        className="rounded-full bg-brand px-3 py-1 text-xs font-semibold text-white hover:bg-brand-dark"
      >
        {copied ? copiedLabel : label}
      </button>
    </span>
  );
}

// Email + WeChat + WhatsApp, shared by the pitch and the footer.
function ContactList({ t }: { t: Dict }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <span className="w-20 shrink-0 text-sm text-muted">{t.contactEmail}</span>
        <CopyPill value={CONTACT_EMAIL} href={`mailto:${CONTACT_EMAIL}`} label={t.copy} copiedLabel={t.copied} />
      </div>
      <div className="flex items-center gap-2">
        <span className="w-20 shrink-0 text-sm text-muted">{t.footerWechat}</span>
        <CopyPill value={WECHAT_ID} label={t.copy} copiedLabel={t.copied} />
      </div>
      <div className="flex items-center gap-2">
        <span className="w-20 shrink-0 text-sm text-muted">{t.contactWhatsapp}</span>
        <CopyPill value={WHATSAPP_DISPLAY} href={WHATSAPP_LINK} label={t.copy} copiedLabel={t.copied} />
      </div>
    </div>
  );
}

function CheckBox({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border-2 text-xs font-extrabold ${
        checked ? "border-brand bg-brand text-white" : "border-line bg-white text-transparent"
      }`}
    >
      ✓
    </span>
  );
}

function Logo({ className = "text-xl" }: { className?: string }) {
  return (
    <span className={`${className} font-extrabold tracking-tight`}>
      <span className="text-ink">Glow</span>
      <span className="text-brand">Sis</span>
    </span>
  );
}

const LANGUAGE_OPTIONS = ["English", "Chinese", "Korean"] as const;

// Launch cities only (Nov 25, 2026): New York and Los Angeles.
const LAUNCH_STATES = ["NY", "CA"] as const;
const STATE_CITY: Record<string, string> = { NY: "New York", CA: "Los Angeles" };
const CITY_STATE: Record<string, string> = { "New York": "NY", "Los Angeles": "CA" };

export default function Home() {
  const [lang, setLang] = useState<Lang>("zh");
  useEffect(() => {
    const saved = window.localStorage.getItem("glow-nyc-lang");
    if (saved === "en" || saved === "zh" || saved === "ko") setLang(saved);
  }, []);
  function chooseLang(next: Lang) {
    setLang(next);
    window.localStorage.setItem("glow-nyc-lang", next);
  }

  const t = dicts[lang];
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  // 1. Business name
  const [businessName, setBusinessName] = useState("");
  // 2. City, State, ZIP — launch cities only: New York (NY) and Los Angeles (CA).
  // No default state; picking a state sets its city, and vice versa.
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [zip, setZip] = useState("");
  // Website (optional): a URL; bare domains get https:// so admin links work.
  const [website, setWebsite] = useState("");
  // 3. Services (pick any, one level only)
  const [services, setServices] = useState<string[]>([]);
  // 4. Your name
  const [contactName, setContactName] = useState("");
  // 5. Best way to reach you
  const [contactMethod, setContactMethod] = useState<ContactMethod>("phone");
  const [contactValue, setContactValue] = useState("");
  // 6. Languages (optional, none selected by default)
  const [languages, setLanguages] = useState<string[]>([]);
  // 7. Price-list checkbox (optional)
  const [priceList, setPriceList] = useState(false);
  // Single required consent checkbox
  const [consent, setConsent] = useState(false);

  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState<{ id: string; status: Status } | null>(null);

  function toggleLanguage(l: string) {
    setLanguages((prev) => (prev.includes(l) ? prev.filter((x) => x !== l) : [...prev, l]));
  }
  function toggleService(s: string) {
    setServices((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));
  }

  // Normalize a website/social value: bare domains get https:// so admin links work;
  // handles and IDs (e.g. @name, WeChat ID) are left as typed.
  function normalizeWebsite(value: string) {
    const v = value.trim();
    if (!v) return "";
    if (/^(https?:\/\/|@)/i.test(v)) return v;
    if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(v)) return `https://${v}`;
    return v;
  }

  // Look up city and state from a 5-digit US ZIP code (free, no key).
  // Only NY/CA ZIPs apply — we only onboard in New York and Los Angeles.
  async function lookupZip(value: string) {
    const cleaned = value.replace(/\D/g, "").slice(0, 5);
    if (cleaned.length !== 5) return;
    try {
      const res = await fetch(`https://api.zippopotam.us/us/${cleaned}`);
      if (!res.ok) return;
      const data = await res.json();
      const place = data.places?.[0];
      if (!place) return;
      const abbr = place["state abbreviation"] as string | undefined;
      if (abbr && STATE_CITY[abbr]) {
        setState(abbr);
        setCity(STATE_CITY[abbr]);
      }
    } catch {
      // Lookup is a convenience only; the user can pick city/state by hand.
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (
      !businessName.trim() ||
      !city.trim() ||
      !state.trim() ||
      !zip.trim() ||
      services.length === 0 ||
      !contactName.trim()
    ) {
      return setError(t.formRequired);
    }
    if (!contactValue.trim()) return setError(t.formContactRequired);
    if (contactMethod === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactValue.trim())) {
      return setError(t.formEmailInvalid);
    }
    if (!consent) return setError(t.formConsentRequired);
    setSubmitting(true);
    try {
      const res = await fetch("/api/applications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clinic_name: businessName.trim(),
          address: `${city.trim()}, ${state.trim()} ${zip.trim()}`,
          neighborhood: "",
          contact_name: contactName.trim(),
          email: contactMethod === "email" ? contactValue.trim() : "",
          phone:
            contactMethod === "phone"
              ? contactValue.trim()
              : contactMethod === "wechat"
                ? `WeChat: ${contactValue.trim()}`
                : "",
          consultation_contact: "",
          languages,
          licensed: true,
          about: "",
          treatments: services.join(", "),
          hours: "",
          cases_opt_in: false,
          price_rows: [],
          price_note: priceList,
          terms: true,
          services,
          services_other: "",
          doctors_count: "",
          applicant_affiliation: "",
          applicant_position: "",
          entry_type: "",
          referral_source: "",
          event_support: "",
          business_type: "", // Field omitted Nov 25, 2026; kept in DB for old records.
          website: normalizeWebsite(website),
          contact_method: contactMethod,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return setError(data.error || t.formError);
      setSubmitted({ id: data.application.id, status: data.application.status });
      // Jump to the confirmation: the form is replaced by it, so scroll to #apply.
      requestAnimationFrame(() => {
        document.getElementById("apply")?.scrollIntoView({ behavior: "smooth" });
      });
    } catch {
      setError(t.formError);
    } finally {
      setSubmitting(false);
    }
  }

  const faqs = [
    { q: t.faq1Q, a: t.faq1A },
    { q: t.faq2Q, a: t.faq2A },
    { q: t.faq3Q, a: t.faq3A },
    { q: t.faq4Q, a: t.faq4A },
  ];
  const steps = [
    { n: "01", title: t.step1Title, body: t.step1Body },
    { n: "02", title: t.step2Title, body: t.step2Body },
    { n: "03", title: t.step3Title, body: t.step3Body },
  ];
  const tracker: { key: Status; label: string }[] = [
    { key: "submitted", label: t.statuses.submitted },
    { key: "in_review", label: t.statuses.in_review },
    { key: "live", label: t.statuses.live },
  ];

  const inputCls =
    "w-full rounded-xl border border-line bg-white px-3 py-2.5 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand-soft";
  const labelCls = "block text-sm font-semibold mb-1.5";
  const pill = (selected: boolean) =>
    `cursor-pointer rounded-full border px-4 py-2 text-sm font-medium ${
      selected ? "border-brand bg-brand-soft text-brand-dark" : "border-line bg-white hover:border-brand"
    }`;

  return (
    <div className="flex-1">
      <header className="sticky top-0 z-10 border-b border-line bg-cream/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3">
          <a href="/" aria-label="GlowSis">
            <Logo />
          </a>
          <nav className="hidden items-center gap-5 text-sm font-medium text-muted md:flex">
            <a href="/" className="hover:text-ink">{t.navBrowse}</a>
            <a href="/apply" className="font-semibold text-ink">{t.navForClinics}</a>
          </nav>
          <div className="flex items-center gap-2">
            <div className="flex rounded-full border border-line bg-white p-0.5" role="group" aria-label="Language">
              {LANGS.map((l) => (
                <button
                  key={l.code}
                  type="button"
                  onClick={() => chooseLang(l.code)}
                  aria-pressed={lang === l.code}
                  className={`rounded-full px-3 py-1 text-xs font-semibold ${
                    lang === l.code ? "bg-ink text-white" : "text-muted hover:text-ink"
                  }`}
                >
                  {l.label}
                </button>
              ))}
            </div>
            <a
              href="#apply"
              className="hidden rounded-full bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-dark sm:block"
            >
              {t.navApply}
            </a>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4">
        {/* Direction A (switched Nov 28, 2026 — B's centered form felt
            skinny on web): pitch left, form right, using the full
            width. The pitch is the three benefits as checkmarks; the
            form's City/State/ZIP row is full-width with a wider State
            column so "Select state" isn't truncated. "How it works"
            stays as cards below the form. The page container is
            max-w-7xl (not the site's usual max-w-5xl) so the split
            actually uses the desktop width instead of sitting in a
            narrow centered column. */}
        <section className="grid gap-10 py-8 md:grid-cols-[1fr_1.1fr] md:py-12">
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-brand">{t.heroEyebrow}</p>
            <h1 className="mt-3 text-3xl font-extrabold leading-tight tracking-tight md:text-4xl">
              {t.heroTitle}
            </h1>
            <ul className="mt-5 space-y-2.5">
              {t.heroPitch.split(" · ").map((b) => (
                <li key={b} className="flex items-start gap-2 text-sm font-semibold leading-relaxed">
                  <span className="font-extrabold text-brand">✓</span>
                  {b}
                </li>
              ))}
            </ul>
            <div className="mt-6">
              <p className="text-sm text-muted">{t.heroContactLabel}</p>
              <div className="mt-3">
                <ContactList t={t} />
              </div>
            </div>
          </div>
          <div id="apply" className="scroll-mt-20">
            <h2 className="text-2xl font-extrabold tracking-tight">{t.applyTitle}</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">{t.applySub}</p>
            <p className="mt-1 text-xs text-muted">{t.applyNote}</p>

          {submitted ? (
            <div id="submitted" className="mt-6 rounded-3xl border-2 border-brand bg-brand-soft p-6">
              <h2 className="text-xl font-extrabold text-brand-dark">{t.successTitle}</h2>
              <p className="mt-2 text-sm leading-relaxed">{t.successBody}</p>
              <p className="mt-3 text-sm">
                {t.successId}: <span className="font-mono font-bold">{submitted.id}</span>
              </p>
              <h3 className="mt-5 font-bold">{t.trackerTitle}</h3>
              <ol className="mt-3 flex flex-col gap-2 sm:flex-row">
                {tracker.map((s, i) => {
                  const active = tracker.findIndex((x) => x.key === submitted.status) >= i;
                  return (
                    <li
                      key={s.key}
                      className={`flex-1 rounded-xl border px-3 py-2 text-sm font-semibold ${
                        active ? "border-brand bg-white text-brand-dark" : "border-line bg-white/60 text-muted"
                      }`}
                    >
                      {i + 1}. {s.label}
                    </li>
                  );
                })}
              </ol>
              <p className="mt-3 text-xs text-muted">{t.trackerNote}</p>
            </div>
          ) : (
          <form onSubmit={submit} className="mt-6 space-y-6 rounded-3xl border border-line bg-white p-5 md:p-8">
            <div>
              <label className={labelCls} htmlFor="business_name">{t.formBusinessName}</label>
              <input
                id="business_name"
                className={inputCls}
                placeholder={t.formBusinessNamePh}
                value={businessName}
                onChange={(e) => setBusinessName(e.target.value)}
              />
            </div>
            <div className="grid gap-3 md:grid-cols-[2.5fr_2fr_1.5fr]">
              <div>
                <label className={labelCls} htmlFor="city">{t.formCity}</label>
                <select
                  id="city"
                  className={inputCls}
                  autoComplete="address-level2"
                  value={city}
                  onChange={(e) => {
                    const v = e.target.value;
                    setCity(v);
                    setState(v ? CITY_STATE[v] : "");
                  }}
                >
                  <option value="">{t.formCityPh}</option>
                  {(state ? [STATE_CITY[state]] : ["New York", "Los Angeles"]).map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls} htmlFor="state">{t.formState}</label>
                <select
                  id="state"
                  className={inputCls}
                  autoComplete="address-level1"
                  value={state}
                  onChange={(e) => {
                    const v = e.target.value;
                    setState(v);
                    setCity(v ? STATE_CITY[v] : "");
                  }}
                >
                  <option value="">{t.formStatePh}</option>
                  {LAUNCH_STATES.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls} htmlFor="zip">{t.formZip}</label>
                <input
                  id="zip"
                  className={inputCls}
                  autoComplete="postal-code"
                  inputMode="numeric"
                  maxLength={5}
                  placeholder={t.formZipPh}
                  value={zip}
                  onChange={(e) => {
                    const v = e.target.value.replace(/\D/g, "").slice(0, 5);
                    setZip(v);
                    if (v.length === 5) void lookupZip(v);
                  }}
                />
              </div>
            </div>
            <p className="-mt-3 text-xs text-muted">{t.formZipHint}</p>

            <div>
              <label className={labelCls} htmlFor="website">{t.formWebsite}</label>
              <input
                id="website"
                className={inputCls}
                autoComplete="url"
                placeholder={t.formWebsitePh}
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
              />
              <p className="mt-1 text-xs text-muted">{t.formWebsiteHint}</p>
            </div>

            <div>
              <span className={labelCls}>{t.formServices}</span>
              <div className="flex flex-wrap gap-2">
                {SIMPLE_SERVICES.map((s) => {
                  const on = services.includes(s);
                  return (
                    <button
                      key={s}
                      type="button"
                      onClick={() => toggleService(s)}
                      aria-pressed={on}
                      className={`inline-flex cursor-pointer items-center gap-2 rounded-xl border px-3.5 py-2.5 text-sm font-semibold ${
                        on ? "border-brand bg-brand-soft text-brand-dark" : "border-line bg-white hover:border-brand"
                      }`}
                    >
                      <CheckBox checked={on} />
                      {s}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className={labelCls} htmlFor="contact_name">{t.formContactName}</label>
              <input
                id="contact_name"
                className={inputCls}
                value={contactName}
                onChange={(e) => setContactName(e.target.value)}
              />
            </div>

            <div>
              <span className={labelCls}>{t.formContactMethod}</span>
              <div className="grid gap-2 sm:grid-cols-[180px_1fr]">
                <select
                  className={inputCls}
                  value={contactMethod}
                  onChange={(e) => setContactMethod(e.target.value as ContactMethod)}
                  aria-label={t.formContactMethod}
                >
                  {CONTACT_METHODS.map((m) => (
                    <option key={m} value={m}>{t.contactMethods[m]}</option>
                  ))}
                </select>
                <input
                  className={inputCls}
                  type={contactMethod === "email" ? "email" : contactMethod === "phone" ? "tel" : "text"}
                  placeholder={t.contactPh[contactMethod]}
                  value={contactValue}
                  onChange={(e) => setContactValue(e.target.value)}
                />
              </div>
            </div>

            <div>
              <span className={labelCls}>{t.formLanguages}</span>
              <div className="flex flex-wrap gap-2">
                {LANGUAGE_OPTIONS.map((l) => (
                  <label key={l} className={pill(languages.includes(l))}>
                    <input type="checkbox" className="sr-only" checked={languages.includes(l)} onChange={() => toggleLanguage(l)} />
                    {t.languages[l]}
                  </label>
                ))}
              </div>
            </div>

            <label className="flex cursor-pointer items-start gap-3 text-sm leading-relaxed">
              <input
                type="checkbox"
                className="mt-1 h-4 w-4 accent-[#d6336c]"
                checked={priceList}
                onChange={(e) => setPriceList(e.target.checked)}
              />
              <span>{t.formPriceList}</span>
            </label>

            <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-line bg-cream p-4 text-sm leading-relaxed">
              <input
                type="checkbox"
                className="mt-1 h-4 w-4 accent-[#d6336c]"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
              />
              <span>{t.formConsent}</span>
            </label>

            {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{error}</p>}
            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-full bg-brand px-6 py-3.5 text-sm font-bold text-white hover:bg-brand-dark disabled:opacity-50 md:w-auto"
            >
              {submitting ? t.formSubmitting : t.formSubmit}
            </button>
          </form>
          )}
          </div>
        </section>

        <section id="how" className="scroll-mt-20 py-8">
          <h2 className="text-2xl font-extrabold tracking-tight">{t.howTitle}</h2>
          <div className="mt-5 grid gap-3 md:grid-cols-3">
            {steps.map((s) => (
              <div key={s.n} className="rounded-2xl border border-line bg-white p-5">
                <p className="text-sm font-extrabold text-brand">{s.n}</p>
                <p className="mt-1 font-bold">{s.title}</p>
                <p className="mt-1 text-sm leading-relaxed text-muted">{s.body}</p>
              </div>
            ))}
          </div>
        </section>

        <section id="faq" className="scroll-mt-20 py-10">
          <h2 className="text-2xl font-extrabold tracking-tight">{t.faqTitle}</h2>
          <div className="mt-5 space-y-3">
            {faqs.map((f, i) => (
              <div key={i} className="overflow-hidden rounded-2xl border border-line bg-white">
                <button type="button" onClick={() => setOpenFaq(openFaq === i ? null : i)} className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left font-bold" aria-expanded={openFaq === i}>
                  <span>{f.q}</span>
                  <span className="text-brand">{openFaq === i ? "−" : "+"}</span>
                </button>
                {openFaq === i && <p className="border-t border-line px-5 py-4 text-sm leading-relaxed text-muted">{f.a}</p>}
              </div>
            ))}
          </div>
        </section>
      </main>

      <footer className="border-t border-line bg-white">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-8 text-sm text-muted md:flex-row md:items-center md:justify-between">
          <div>
            <Logo className="text-base" />
            <p className="mt-1">{t.footerTag}</p>
            <p className="mt-2 max-w-xl text-xs leading-relaxed">{t.footerNote}</p>
          </div>
          <div className="shrink-0">
            <ContactList t={t} />
          </div>
        </div>
      </footer>
    </div>
  );
}
