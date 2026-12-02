// Appels aux fournisseurs d'IA, partagés par l'exécuteur en ligne de commande et par la plateforme (navigateur).
// N'importe pas le SDK Mistral : le client est typé par sa seule méthode utile, ce qui permet au navigateur
// d'en fournir un minimal (le SDK complet embarque des modules propres à Node).
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { ROOT, readJson } from "./store.js";

export type Tier = "opus" | "sonnet" | "haiku";
export type Fournisseur = "anthropic" | "mistral" | "openai" | "autre" | "regenvox" | "gratuit";
// max_tokens et approfondi : seulement pour les analyses d'un test approfondi (plus d'habitants et de formulations à lire,
// raisonnement plus poussé) ; sinon 16000 jetons et la réflexion ordinaire.
export interface Requete { step: string; item: string; model: Tier; attempt: number; system: string; user: string; response_path: string; max_tokens?: number; approfondi?: boolean }
export interface Resultat { texte: string; tokens_entree: number; tokens_sortie: number; modele: string; repli?: string }

// Lu au premier appel : dans le navigateur, le fichier n'existe qu'une fois le système de fichiers en mémoire rempli.
// OpenAI : une liste de modèles par ordre de préférence, le premier accessible avec la clé de l'utilisateur est retenu.
interface Config { anthropic: Record<Tier, string>; mistral: Record<Tier, string>; openai: Record<Tier, string[]> }
let config: Config | undefined;
const CONFIG_DE = () => (config ??= readJson<Config>(path.join(ROOT, "fournisseurs.json")));
// Profondeur de réflexion par niveau d'agent : les personas répondent vite, les analystes réfléchissent.
const EFFORT: Record<Tier, "low" | "medium" | "high"> = { haiku: "low", sonnet: "medium", opus: "high" };
// Test approfondi (abonnement) : Sonnet (relectures, synthèses) raisonne un cran plus loin. Opus reste à « high » :
// en « xhigh », le Sociologue dépassait 48000 jetons (mesuré le 01.12.2026, 200000 jetons lus) et le coût doublait.
// Les habitants simulés (haiku) gardent leur réglage, pour que les mesures de fiabilité décrivent toujours le même panel.
const EFFORT_APPROFONDI: Record<Tier, "low" | "high"> = { haiku: "low", sonnet: "high", opus: "high" };
const effortDe = (tier: Tier, r: Requete) => (r.approfondi ? EFFORT_APPROFONDI : EFFORT)[tier];

export async function appelAnthropic(client: Anthropic, tier: Tier, r: Requete): Promise<Resultat> {
  const model = CONFIG_DE().anthropic[tier];
  // Repli automatique sur refus de sécurité pour Opus et Sonnet (non disponible pour Haiku).
  const repli = tier === "haiku" ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const };
  const res = await client.beta.messages.create({
    model,
    max_tokens: r.max_tokens ?? 16000,
    output_config: { effort: effortDe(tier, r) },
    system: r.system,
    messages: [{ role: "user", content: r.user }],
    ...repli,
    // Analyse approfondie (jusqu'à 96000 jetons) : le SDK refuse sans délai explicite une demande non diffusée de plus de
    // 10 minutes ; on lui donne le même délai que le relais.
  }, r.max_tokens && r.max_tokens > 16000 ? { timeout: 2400 * 1000 } : undefined);
  if (res.stop_reason === "refusal") throw new Error(`refus du modèle (${res.stop_details?.category ?? "sans catégorie"})`);
  if (res.stop_reason === "max_tokens") throw new Error("réponse tronquée (max_tokens atteint)");
  const texte = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  const repliUtilise = (res.usage.iterations ?? []).some((e) => e.type === "fallback_message");
  return { texte, tokens_entree: res.usage.input_tokens, tokens_sortie: res.usage.output_tokens, modele: res.model, repli: repliUtilise ? res.model : undefined };
}

export interface ClientMistral { chat: { complete(req: any): Promise<any> } }

export async function appelMistral(client: ClientMistral, tier: Tier, r: Requete): Promise<Resultat> {
  const model = CONFIG_DE().mistral[tier];
  const res = await client.chat.complete({
    model,
    responseFormat: { type: "json_object" },
    messages: [
      { role: "system", content: r.system },
      { role: "user", content: r.user },
    ],
  });
  const choix = res.choices?.[0];
  if (choix?.finishReason === "length") throw new Error("réponse tronquée (longueur maximale atteinte)");
  const contenu = choix?.message?.content;
  const texte = typeof contenu === "string" ? contenu : (contenu ?? []).map((c: any) => c.text ?? "").join("");
  return { texte, tokens_entree: res.usage?.promptTokens ?? 0, tokens_sortie: res.usage?.completionTokens ?? 0, modele: res.model ?? model };
}

// OpenAI, par appel HTTP direct (API Responses), utilisable en ligne de commande comme dans le navigateur.
const OPENAI = "https://api.openai.com/v1";

async function openai(cle: string, chemin: string, corps?: unknown): Promise<any> {
  for (let essai = 0; ; essai++) {
    const r = await fetch(`${OPENAI}${chemin}`, { method: corps ? "POST" : "GET", headers: { Authorization: `Bearer ${cle}`, "Content-Type": "application/json" }, body: corps ? JSON.stringify(corps) : undefined });
    if (r.ok) return r.json();
    if ((r.status === 429 || r.status >= 500) && essai < 4) {
      await new Promise((ok) => setTimeout(ok, 2000 * 2 ** essai));
      continue;
    }
    const texte = await r.text();
    throw Object.assign(new Error(`OpenAI : erreur ${r.status} ${texte.slice(0, 300)}`), { status: r.status, corps: texte });
  }
}

// Modèles retenus pour cette clé, un par niveau d'agent, parmi ceux que la clé donne le droit d'utiliser.
// Les listes de fournisseurs.json s'arrêtent au minimum de qualité (GPT-5.4, GPT-5.4 mini pour les habitants simulés) :
// une clé limitée à des modèles plus anciens est refusée.
const MINIMUM_OPENAI: Record<Tier, string> = { opus: "GPT-5.4", sonnet: "GPT-5.4", haiku: "GPT-5.4 mini" };
export async function modelesOpenAI(cle: string): Promise<Record<Tier, string>> {
  const liste = await openai(cle, "/models");
  const dispo = new Set<string>((liste.data ?? []).map((m: any) => m.id));
  const choix = {} as Record<Tier, string>;
  for (const tier of ["opus", "sonnet", "haiku"] as Tier[]) {
    const m = CONFIG_DE().openai[tier].find((x) => dispo.has(x));
    if (!m) throw new Error(`Cette clé OpenAI n'a accès à aucun modèle assez récent : RegenVox demande au minimum ${MINIMUM_OPENAI[tier]}.`);
    choix[tier] = m;
  }
  return choix;
}

export async function appelOpenAI(cle: string, modeles: Record<Tier, string>, tier: Tier, r: Requete): Promise<Resultat> {
  const model = modeles[tier];
  // Le format JSON exige le mot « json » dans les messages d'entrée, pas seulement dans `instructions` (erreur 400 d'OpenAI
  // du 02.12.2026) : la consigne système, qui le contient toujours, part comme message « developer ».
  const corps: any = { model, input: [{ role: "developer", content: r.system }, { role: "user", content: r.user }], text: { format: { type: "json_object" } }, reasoning: { effort: EFFORT[tier] }, max_output_tokens: r.max_tokens ?? 16000 };
  let res: any;
  try {
    res = await openai(cle, "/responses", corps);
  } catch (e: any) {
    // Modèle sans réglage de réflexion : on renvoie la même demande sans ce réglage.
    if (e.status !== 400 || !/reasoning/i.test(e.corps ?? "")) throw e;
    delete corps.reasoning;
    res = await openai(cle, "/responses", corps);
  }
  if (res.status === "incomplete") throw new Error(`réponse incomplète (${res.incomplete_details?.reason ?? "raison inconnue"})`);
  const texte = (res.output ?? []).flatMap((o: any) => (o.type === "message" ? o.content ?? [] : [])).map((c: any) => (c.type === "output_text" ? c.text : c.type === "refusal" ? "" : "")).join("");
  if (!texte) throw new Error("réponse vide ou refus du modèle");
  return { texte, tokens_entree: res.usage?.input_tokens ?? 0, tokens_sortie: res.usage?.output_tokens ?? 0, modele: res.model ?? model };
}

// Autres modèles (DeepSeek, Kimi, Qwen, Meta, OpenRouter...) : toute API compatible avec celle d'OpenAI
// (Chat Completions). L'adresse et les modèles sont choisis par l'utilisateur.
async function compatible(adresse: string, cle: string, chemin: string, corps?: unknown): Promise<any> {
  const base = adresse.replace(/\/+$/, "");
  for (let essai = 0; ; essai++) {
    const r = await fetch(`${base}${chemin}`, { method: corps ? "POST" : "GET", headers: { Authorization: `Bearer ${cle}`, "Content-Type": "application/json" }, body: corps ? JSON.stringify(corps) : undefined });
    if (r.ok) return r.json();
    // Un 429 sur un appel au modèle remonte tout de suite à limiteurCompatible, qui passe alors les appels un par un.
    if ((r.status >= 500 || (r.status === 429 && !corps)) && essai < 4) {
      await new Promise((ok) => setTimeout(ok, 2000 * 2 ** essai));
      continue;
    }
    const texte = await r.text();
    throw Object.assign(new Error(`Erreur ${r.status} du service : ${texte.slice(0, 300)}`), { status: r.status, corps: texte });
  }
}

export async function listerModelesCompatibles(adresse: string, cle: string): Promise<string[]> {
  // OpenRouter publie sa liste sans clé : on vérifie d'abord la clé elle-même.
  if (/openrouter\.ai/.test(adresse)) await compatible(adresse, cle, "/key");
  const liste = await compatible(adresse, cle, "/models");
  // Ordre du service conservé (souvent du plus récent au plus ancien) : il guide les choix par défaut.
  return [...new Set<string>((liste.data ?? liste.models ?? []).map((m: any) => m.id ?? m.name).filter(Boolean))];
}

// Un compte d'un service compatible peut n'accepter qu'un appel à la fois (Moonshot pour Kimi : 429 « Concurrency rate limit,
// limit: 1 », compte de Cyril le 02.12.2026). Au premier refus 429, les appels passent un par un pour le reste de la
// simulation, et un appel refusé est retenté patiemment (environ 4 min 30 au total) au lieu d'arrêter la simulation.
export const ATTENTES_429 = [5000, 10000, 20000, 30000, 30000, 30000, 30000, 30000, 30000, 30000];
export function limiteurCompatible(appel: (r: Requete) => Promise<Resultat>, attendre: (ms: number) => Promise<void> = (ms) => new Promise((ok) => setTimeout(ok, ms))) {
  let max = Infinity;
  let actifs = 0;
  const file: (() => void)[] = [];
  const prendre = () => new Promise<void>((ok) => {
    if (actifs < max) {
      actifs++;
      ok();
    } else file.push(() => {
      actifs++;
      ok();
    });
  });
  const rendre = () => {
    actifs--;
    while (actifs < max && file.length) file.shift()!();
  };
  return async (r: Requete): Promise<Resultat> => {
    for (let essai = 0; ; essai++) {
      await prendre();
      try {
        return await appel(r);
      } catch (e: any) {
        if (e?.status !== 429 || essai >= ATTENTES_429.length) throw e;
        max = 1;
      } finally {
        rendre();
      }
      await attendre(ATTENTES_429[essai]);
    }
  };
}

// Kimi K3 (kimi-k3, kimi-k3.1-pro...) réfléchit toujours avant de répondre, et au maximum (« max ») si la demande ne
// précise rien (documentation Moonshot, « Model Parameter Reference »). Sans réglage, chaque réaction d'habitant prenait
// près d'une minute et l'essentiel des jetons facturés était de la réflexion cachée (02.12.2026). Même logique que EFFORT :
// réflexion courte pour les habitants simulés, poussée pour les analyses.
export const EFFORT_KIMI: Record<Tier, "low" | "high"> = { haiku: "low", sonnet: "high", opus: "high" };
export const reflexionKimi = (modele: string, tier: Tier): "low" | "high" | undefined => (/^kimi-k3/i.test(modele) ? EFFORT_KIMI[tier] ?? "high" : undefined);

export async function appelCompatible(adresse: string, cle: string, modele: string, r: Requete): Promise<Resultat> {
  const corps: any = { model: modele, messages: [{ role: "system", content: r.system }, { role: "user", content: r.user }], response_format: { type: "json_object" } };
  const effort = reflexionKimi(modele, r.model);
  if (effort) corps.reasoning_effort = effort;
  let res: any;
  try {
    res = await compatible(adresse, cle, "/chat/completions", corps);
  } catch (e: any) {
    // Service ou modèle sans mode JSON : même demande sans ce réglage, la réponse est nettoyée à la lecture.
    if (e.status !== 400 && e.status !== 422) throw e;
    delete corps.response_format;
    delete corps.reasoning_effort;
    res = await compatible(adresse, cle, "/chat/completions", corps);
  }
  const choix = res.choices?.[0];
  if (choix?.finish_reason === "length") throw new Error("réponse tronquée (longueur maximale atteinte)");
  const contenu = choix?.message?.content;
  const texte = typeof contenu === "string" ? contenu : (contenu ?? []).map((c: any) => c.text ?? "").join("");
  if (!texte) throw new Error("réponse vide ou refus du modèle");
  return { texte, tokens_entree: res.usage?.prompt_tokens ?? 0, tokens_sortie: res.usage?.completion_tokens ?? 0, modele: res.model ?? modele };
}

// Relais RegenVox (web/public/api/ia.php) : sans clé personnelle, les appels passent par le relais de Régénère Plus,
// avec sa clé Anthropic, au titre d'un abonnement (code) ou d'un test gratuit (ticket lié au projet).
// Le navigateur n'envoie que le niveau de l'agent et les deux textes ; le relais choisit le modèle et les réglages,
// les mêmes que appelAnthropic, et décompte le coût sur le plafond du code ou du ticket.
export type ErreurRelais = "code" | "expire" | "plafond" | "ferme" | "cle_serveur" | "requete" | "format" | "niveau" | "trop_gros" | "max_tokens" | "ticket" | "gratuit_ferme" | "gratuit_budget" | "gratuit_occupe" | "gratuit_epuise";
export interface EtatAbonnement { nom: string; approfondi: boolean; periode: "mois" | "total"; plafond_usd: number; restant_usd: number; expire: string }
export interface EtatGratuit { restant_reseau: number; budget_ok: boolean }
export type AccesRelais = { code: string } | { ticket: string };

async function relais(url: string, action: "etat" | "appel" | "gratuit" | "essai", corps: unknown): Promise<any> {
  for (let essai = 0; ; essai++) {
    let r: Response;
    try {
      r = await fetch(`${url}?action=${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corps) });
    } catch (e) {
      // Coupure réseau : on réessaie, comme le SDK Anthropic.
      if (essai < 4) {
        await new Promise((ok) => setTimeout(ok, 2000 * 2 ** essai));
        continue;
      }
      throw e;
    }
    const json: any = await r.json().catch(() => null);
    if (r.ok && json) return json;
    const erreur: string = json?.erreur ?? "";
    // Seules la surcharge et la panne passagère du fournisseur se réessaient. Code refusé, plafond, relais fermé,
    // limites du test gratuit : jamais.
    const passager = erreur === "surcharge" || erreur === "fournisseur" || (!json && r.status >= 500);
    if (passager && essai < 4) {
      await new Promise((ok) => setTimeout(ok, 2000 * 2 ** essai));
      continue;
    }
    throw Object.assign(new Error(`Relais RegenVox : erreur ${r.status} ${erreur}${json?.detail ? ` (${json.detail})` : ""}`), { status: r.status, relais: erreur || undefined });
  }
}

export async function etatAbonnement(url: string, code: string): Promise<EtatAbonnement> {
  const res = await relais(url, "etat", { code });
  return { nom: res.nom, approfondi: !!res.approfondi, periode: res.periode, plafond_usd: res.plafond_usd, restant_usd: res.restant_usd, expire: res.expire ?? "" };
}

// Test gratuit : l'offre est-elle ouverte, et que reste-t-il pour ce réseau aujourd'hui.
export async function etatGratuit(url: string): Promise<EtatGratuit> {
  const res = await relais(url, "gratuit", {});
  return { restant_reseau: res.restant_reseau, budget_ok: !!res.budget_ok };
}

// Ticket du test gratuit, lié au projet : une reprise du même test retrouve le même ticket et son budget.
export async function ticketGratuit(url: string, projet: string): Promise<string> {
  return (await relais(url, "essai", { projet })).ticket;
}

export async function appelRelais(url: string, acces: AccesRelais, r: Requete): Promise<Resultat> {
  const res = await relais(url, "appel", { ...acces, niveau: r.model, system: r.system, user: r.user, ...(r.max_tokens ? { max_tokens: r.max_tokens } : {}), ...(r.approfondi ? { approfondi: true } : {}) });
  if (!res.ok) {
    if (res.erreur === "refus") throw new Error(`refus du modèle (${res.detail || "sans catégorie"})`);
    if (res.erreur === "tronque") throw new Error("réponse tronquée (max_tokens atteint)");
    throw new Error(`Relais RegenVox : ${res.erreur}`);
  }
  return { texte: res.texte, tokens_entree: res.tokens_entree, tokens_sortie: res.tokens_sortie, modele: res.modele, repli: res.repli ?? undefined };
}
