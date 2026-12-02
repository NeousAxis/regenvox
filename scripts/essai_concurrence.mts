// Essai sans appel payant du client « autres modèles » face à un compte qui n'accepte qu'un appel à la fois (Kimi chez
// Moonshot, 02.12.2026) : un faux service compatible OpenAI répond 429 « Concurrency rate limit, limit: 1 » dès qu'un
// deuxième appel arrive pendant qu'un autre est en cours. Une simulation complète (rejeu du run-002, comme
// essai_pipeline.ts), lancée avec trois appels en parallèle comme dans le navigateur, doit aller au bout.
// Usage : npx tsx scripts/essai_concurrence.ts
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { executerTest, ETAPES } from "../src/pipeline.js";
import { appelCompatible, limiteurCompatible } from "../src/appels.js";
import { ROOT, runDir, okPath, readJson } from "../src/store.js";
import type { StepName } from "../src/schemas.js";

const SOURCE = "run-002";
const RUN = "essai-concurrence";
const CAS = "_essai-concurrence";
const dossierCas = path.join(ROOT, "cases", CAS);
fs.rmSync(runDir(RUN), { recursive: true, force: true });
fs.rmSync(dossierCas, { recursive: true, force: true });
fs.cpSync(path.join(ROOT, "cases", "vuadens-bio"), dossierCas, { recursive: true });
const cas = readJson<any>(path.join(dossierCas, "case.json"));
fs.writeFileSync(path.join(dossierCas, "case.json"), JSON.stringify({ ...cas, id: CAS, plateforme: true, organisation: { type: "commune", nom: "Commune de Vuadens (essai)" } }, null, 2));
const NIVEAU = { formats: [{ format: "avis_en_ligne", participants: 180, raisonnement: "Questionnaire court, invitation à tous les ménages : quelques pour cent des adultes." }, { format: "atelier_presentiel", participants: 35, raisonnement: "Un samedi matin mobilise surtout les personnes déjà engagées." }, { format: "parcours_distance", participants: 60, raisonnement: "Trois séquences en ligne : moins que l'avis, plus que l'atelier." }] };

// Faux service : réponse rejouée retrouvée par l'empreinte des messages, refus 429 dès qu'un autre appel est en cours.
const empreinte = (system: string, user: string) => crypto.createHash("sha256").update(system + "\u0000" + user).digest("hex");
const reponses = new Map<string, string>();
let enCours = 0;
let refus = 0;
let reussis = 0;
// Réglage de réflexion reçu par modèle (Kimi K3 : « low » pour les habitants, « high » pour les analyses).
const efforts = new Map<string, Set<string>>();
const serveur = http.createServer((req, res) => {
  let corps = "";
  req.on("data", (x) => (corps += x));
  req.on("end", () => {
    const c = JSON.parse(corps || "{}");
    if (!efforts.has(c.model)) efforts.set(c.model, new Set());
    efforts.get(c.model)!.add(String(c.reasoning_effort));
    enCours++;
    if (enCours > 1) {
      enCours--;
      refus++;
      res.writeHead(429, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Your account org-essai request reached organization (kimi-k3) Concurrency rate limit, limit: 1", type: "rate_limit_reached_error" } }));
      return;
    }
    setTimeout(() => {
      const texte = reponses.get(empreinte(c.messages?.[0]?.content ?? "", c.messages?.[1]?.content ?? ""));
      enCours--;
      if (!texte) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "requête inconnue" } }));
        return;
      }
      reussis++;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ model: c.model, choices: [{ message: { role: "assistant", content: texte }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    }, 5 + Math.random() * 20);
  });
});
await new Promise<void>((ok) => serveur.listen(0, "127.0.0.1", ok));
const adresse = `http://127.0.0.1:${(serveur.address() as AddressInfo).port}/v1`;

const etapes: string[] = [];
const progres: { cle: string; faits: number; total: number }[] = [];
try {
  // Attentes du limiteur divisées par 1000 : le comportement est le même, l'essai dure quelques secondes.
  const appel = limiteurCompatible(async (r) => {
    const texte = r.step === "niveau" ? JSON.stringify(NIVEAU) : JSON.stringify(readJson(okPath(SOURCE, r.step as StepName, r.item)));
    reponses.set(empreinte(r.system, r.user), texte);
    return appelCompatible(adresse, "cle-essai", r.model === "haiku" ? "kimi-k3" : "kimi-k3.1-pro", r);
  }, (ms) => new Promise((ok) => setTimeout(ok, ms / 1000)));
  await executerTest(CAS, RUN, appel, { etape: (cle, etat) => etapes.push(`${cle}:${etat}`), progres: (cle, faits, total) => progres.push({ cle, faits, total }), parallele: 3 });
  const faites = etapes.filter((e) => e.endsWith(":fait")).length;
  // Seul le premier lot (trois appels lancés ensemble) peut être refusé : ensuite le client passe les appels un par un.
  const bilan = { etapes_faites: faites, etapes_total: ETAPES.length, appels_reussis: reussis, refus_429: refus, refus_permis_au_plus: 2 };
  console.log(JSON.stringify(bilan, null, 1));
  if (faites !== ETAPES.length || refus === 0 || refus > 2) throw new Error("essai concurrence : échec");
  const reglages = Object.fromEntries([...efforts].map(([m, e]) => [m, [...e]]));
  console.log("réflexion envoyée :", JSON.stringify(reglages));
  if (JSON.stringify(reglages["kimi-k3"]) !== '["low"]' || JSON.stringify(reglages["kimi-k3.1-pro"]) !== '["high"]') throw new Error("essai concurrence : réglage de réflexion Kimi faux");
  // Avancement : chaque étape confiée au modèle le signale, et finit avec toutes ses réponses reçues.
  const personas = progres.filter((x) => x.cle === "personas");
  const dernier = personas.at(-1);
  const etapesModele = ETAPES.filter((e) => e.modele).map((e) => e.cle);
  const sansAvancement = etapesModele.filter((c) => !progres.some((x) => x.cle === c));
  console.log("avancement :", { signalements: progres.length, personas: personas.length, dernier, sansAvancement });
  if (!dernier || dernier.faits !== dernier.total || dernier.total < 2 || sansAvancement.length) throw new Error("essai concurrence : avancement faux");
  console.log("essai concurrence OK");
} finally {
  serveur.close();
  fs.rmSync(runDir(RUN), { recursive: true, force: true });
  fs.rmSync(dossierCas, { recursive: true, force: true });
}
