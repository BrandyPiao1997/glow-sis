// Server-only helpers for the AI chat: ground Gemini's answers in real
// clinic data so it never invents prices. The chat calls Gemini through
// /api/ai-chat; the key lives in GEMINI_API_KEY (Vercel env) and never
// reaches the browser.
import seed from "@/data/seed-clinics.json";
import type { ScoredChunk } from "@/lib/vector-search";

type SeedPrice = { treatment: string; price: string | number; unit: string; source_url: string };
type SeedClinic = {
  name: string;
  city: string;
  website?: string;
  services: string[];
  prices: SeedPrice[];
};

// Same treatment keywords as the chat's scripted replies (EN/ZH/KO).
const TREATMENT_KEYWORDS: { match: string[]; label: string }[] = [
  { match: ["masseter", "咬肌", "교근"], label: "Masseter" },
  { match: ["lip flip", "翻唇", "립 플립"], label: "Lip Flip" },
  { match: ["hair removal", "脱毛", "제모"], label: "Laser Hair Removal" },
  { match: ["botox", "肉毒素", "보톡스"], label: "Botox" },
  { match: ["filler", "填充", "필러"], label: "Filler" },
  { match: ["rejuran", "丽珠兰", "리쥬란"], label: "Rejuran" },
  { match: ["microneedling", "微针", "마이크로니들링"], label: "Microneedling" },
  { match: ["hydrafacial", "水飞梭", "하이드라페이셜"], label: "HydraFacial" },
  { match: ["chemical peel", "换肤", "필링"], label: "Chemical Peel" },
  { match: ["ultherapy", "超声刀", "울쎄라"], label: "Ultherapy" },
  { match: ["thermage", "热玛吉", "써마지"], label: "Thermage" },
  { match: ["hifu", "하이푸"], label: "HIFU" },
  { match: ["thread lift", "线雕", "실 리프팅"], label: "Thread Lift" },
  { match: ["morpheus8", "모피어스"], label: "Morpheus8" },
  { match: ["pico", "皮秒", "피코"], label: "Pico Laser" },
  { match: ["facial", "面部护理", "페이셜"], label: "Facial" },
  { match: ["lifting", "提拉", "리프팅"], label: "Lifting" },
  { match: ["laser", "激光", "레이저"], label: "Laser" },
  { match: ["prp"], label: "PRP" },
];

function parsePriceNum(price: string | number): number | null {
  const m = String(price)
    .replace(/,/g, "")
    .match(/\d+(\.\d+)?/);
  if (!m) return null;
  const n = parseFloat(m[0]);
  return Number.isFinite(n) ? n : null;
}

// Same comparability rule as the browse cards: only whole-treatment prices
// (per session/area/syringe, quantified amounts like per 300 shots) count —
// bare per-unit / per-cc / per-shot rates, memberships, consults, and
// member-only rates never ground an answer.
function isComparablePrice(p: SeedPrice): boolean {
  const u = p.unit.toLowerCase();
  const t = p.treatment.toLowerCase();
  if (t.includes("membership") || t.includes("consultation") || t.includes("visit fee"))
    return false;
  if (u.includes("per month") || u.includes("per consultation") || u.includes("per enhancement"))
    return false;
  if (u.includes("member") && !u.includes("non-member")) return false;
  if (/per 0\.5/.test(u)) return false;
  if (/\bper unit\b/.test(u) && !/\bper \d+ units?\b/.test(u)) return false;
  if (/\bper cc\b/.test(u) && !/\bper \d+cc/.test(u)) return false;
  if (/\bper shots?\b/.test(u) && !/\bper \d+ shots?\b/.test(u)) return false;
  if (/\bper lines?\b/.test(u) && !/\bper \d+ lines?\b/.test(u)) return false;
  return true;
}

// Cheapest real prices for the treatment the user is asking about, if any.
// Returns the matched treatment label plus up to 5 fact lines.
export function findTreatmentFacts(message: string): { label: string | null; facts: string[] } {
  const s = message.toLowerCase();
  const hit = TREATMENT_KEYWORDS.find((tk) => tk.match.some((m) => s.includes(m)));
  if (!hit) return { label: null, facts: [] };
  const needle = hit.label.toLowerCase();
  const rows: { num: number; line: string }[] = [];
  for (const c of seed.clinics as SeedClinic[]) {
    for (const p of c.prices) {
      if (!p.treatment.toLowerCase().includes(needle)) continue;
      if (!isComparablePrice(p)) continue;
      const n = parsePriceNum(p.price);
      if (n === null) continue;
      rows.push({
        num: n,
        line: `${c.name} (${c.city}): ${p.treatment} ${p.price}${p.unit ? ` ${p.unit}` : ""}`,
      });
    }
  }
  rows.sort((a, b) => a.num - b.num);
  return { label: hit.label, facts: rows.slice(0, 5).map((r) => r.line) };
}

export type TreatmentCard = {
  clinic: string;
  city: string;
  treatment: string;
  price: string;
  website: string | null;
};

// Recommendation intent: does the user ask for clinic/treatment
// recommendations (cards), rather than just information about a
// treatment or its price? Tight keyword sets in EN/ZH/KO so plain
// info questions ("what is microneedling?", "how much is it?",
// "where does it hurt?") do NOT trigger cards.
const REC_KEYWORDS = [
  "recommend",
  "recommendation",
  "suggest",
  "suggestion",
  "show me",
  "find a clinic",
  "find me",
  "where should i",
  "where can i get",
  "best",
  "cheapest",
  "options",
  "book",
  "near me",
  "which clinic",
  "which one should",
  "推荐",
  "建议",
  "哪家",
  "哪里做",
  "最便宜",
  "帮我找",
  "给我推荐",
  "预约",
  "附近",
  "추천",
  "어디서",
  "가장 싼",
  "예약",
  "찾아줘",
  "어느 클리닉",
  "어느 곳",
  "어느 병원",
];

// A bare "yes" only counts as rec intent right after the assistant
// offered recommendations — see hasRecIntent. Exact match only, so
// "要多少钱" (how much?) never counts as "要".
const AFFIRMATIVES = new Set([
  "yes",
  "yeah",
  "yep",
  "yup",
  "ok",
  "okay",
  "sure",
  "yes please",
  "yeah sure",
  "please do",
  "do it",
  "好的",
  "好",
  "可以",
  "要",
  "行",
  "好啊",
  "可以啊",
  "네",
  "응",
  "좋아요",
  "좋아",
  "그래",
  "해주세요",
]);

function matchTreatment(text: string): string | null {
  const s = text.toLowerCase();
  const hit = TREATMENT_KEYWORDS.find((tk) => tk.match.some((m) => s.includes(m)));
  return hit ? hit.label : null;
}

// Does this message ask for recommendations? Returns the treatment
// the rec is about, when one can be named — either from the message
// itself, or, for a bare affirmative, from the last user message in
// history (the turn the assistant's rec offer followed).
export function hasRecIntent(
  message: string,
  history: { role: "assistant" | "user"; text: string }[],
): { rec: boolean; treatment: string | null } {
  const s = message.toLowerCase().trim();
  const bare = s.replace(/[!?.~。！？]+$/u, "").trim();
  if (AFFIRMATIVES.has(bare) && history.length >= 2) {
    const last = history[history.length - 1];
    const prev = history[history.length - 2];
    if (last.role === "assistant" && prev.role === "user") {
      const treatment = matchTreatment(prev.text);
      if (treatment) return { rec: true, treatment };
    }
  }
  if (REC_KEYWORDS.some((k) => s.includes(k))) {
    return { rec: true, treatment: matchTreatment(message) };
  }
  return { rec: false, treatment: null };
}

// Same grounding as findTreatmentFacts, but structured so the chat UI can
// render real treatment cards (clinic, price, booking link) instead of
// burying the prices in prose. Cheapest first, top 3.
export function findTreatmentCards(message: string): {
  label: string | null;
  cards: TreatmentCard[];
} {
  const s = message.toLowerCase();
  const hit = TREATMENT_KEYWORDS.find((tk) => tk.match.some((m) => s.includes(m)));
  if (!hit) return { label: null, cards: [] };
  const needle = hit.label.toLowerCase();
  const rows: { num: number; card: TreatmentCard }[] = [];
  for (const c of seed.clinics as SeedClinic[]) {
    for (const p of c.prices) {
      if (!p.treatment.toLowerCase().includes(needle)) continue;
      if (!isComparablePrice(p)) continue;
      const n = parsePriceNum(p.price);
      if (n === null) continue;
      rows.push({
        num: n,
        card: {
          clinic: c.name,
          city: c.city,
          treatment: p.treatment,
          price: `${p.price}${p.unit ? ` ${p.unit}` : ""}`,
          website: typeof c.website === "string" ? c.website : null,
        },
      });
    }
  }
  rows.sort((a, b) => a.num - b.num);
  return { label: hit.label, cards: rows.slice(0, 3).map((r) => r.card) };
}

// Same card shape as findTreatmentCards, but from semantic vector
// hits (paraphrase rec requests no keyword covers). Price chunks
// only — clinic chunks have no price to show. The booking link comes
// from the seed data, looked up by clinic name + city.
export function chunksToCards(chunks: ScoredChunk[]): TreatmentCard[] {
  const seen = new Set<string>();
  const cards: TreatmentCard[] = [];
  for (const c of chunks) {
    if (c.kind !== "price") continue;
    const key = `${c.clinic}|${c.treatment}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const clinic = (seed.clinics as SeedClinic[]).find(
      (s) => s.name === c.clinic && s.city === c.city,
    );
    cards.push({
      clinic: c.clinic,
      city: c.city,
      treatment: c.treatment,
      price: `${c.price}${c.unit ? ` ${c.unit}` : ""}`,
      website: clinic && typeof clinic.website === "string" ? clinic.website : null,
    });
    if (cards.length >= 3) break;
  }
  return cards;
}

const LANG_NAME: Record<string, string> = { en: "English", zh: "Chinese", ko: "Korean" };

export function buildSystemPrompt(
  lang: string,
  facts: { label: string | null; facts: string[] },
  report: {
    overall: number;
    dimensions: Record<string, number>;
    concerns: string[];
    betterThanPct: number;
    isPlaceholder?: boolean;
  } | null,
): string {
  const lines = [
    "You are GlowSis's AI assistant, a beauty-treatment marketplace with 1,663 clinics across 30 US metros. " +
      `Answer in ${LANG_NAME[lang] ?? "English"}. Keep answers short: 2-4 sentences, plain language.`,
    "Rules:",
    "- Only quote prices or clinics from the FACTS below. Never invent a price, clinic, or treatment. If no facts match, say prices vary by clinic and suggest browsing the Home tab.",
    "- Never diagnose, never recommend a specific treatment for the user's condition, and never say a treatment is safe or right for them. General information only.",
    "- If asked about booking, say they can book a consultation from the clinic's page.",
    "- Do not repeat any disclaimer; the app already shows one.",
  ];
  if (facts.label) {
    lines.push(
      `FACTS — real prices for ${facts.label} from clinics' own websites (checked Nov 2026):`,
    );
    lines.push(...(facts.facts.length > 0 ? facts.facts.map((f) => `- ${f}`) : ["- (none published)"]));
  } else {
    lines.push("FACTS: no specific treatment matched, so no clinic prices to quote.");
  }
  if (report) {
    lines.push(
      `User's skin-test report${report.isPlaceholder ? " (SAMPLE — the real skin-analysis API is not connected yet, say so if you mention it)" : ""}: ` +
        `overall ${report.overall}/100, dimensions ${JSON.stringify(report.dimensions)}, ` +
        `top concerns: ${report.concerns.join(", ")}, better than ${report.betterThanPct}% of users. ` +
        "You may refer to their top concerns in general terms.",
    );
  }
  return lines.join("\n");
}
