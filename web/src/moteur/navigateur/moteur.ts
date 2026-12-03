// Moteur RegenVox exécuté entièrement dans le navigateur de l'utilisateur.
// Avec sa propre clé, les appels vont directement au fournisseur choisi (Anthropic, Mistral, OpenAI ou compatible),
// sans passer par Régénère Plus. Avec un abonnement, ils passent par le relais de Régénère Plus (api/ia.php),
// qui appelle Anthropic avec sa clé sans rien garder des textes. Les données publiques sont lues sur regenvox.xyz.
import Anthropic from "@anthropic-ai/sdk";
import * as memoire from "./fs";
import fournisseurs from "../../../../fournisseurs.json";
import { ETAPES, executerTest, type Appel } from "../../../../src/pipeline";
import { construireCas, type SourceTerritoire } from "../../../../src/plateforme";
import { effectifCible, normaliserCiblage } from "../../../../src/ciblage";
import { renderRapportPlateforme, donneesSimulation } from "../../../../src/rapport";
import { appelAnthropic, appelMistral, appelOpenAI, modelesOpenAI, appelCompatible, limiteurCompatible, listerModelesCompatibles, appelRelais, etatAbonnement, etatGratuit, ticketGratuit, type Requete, type ClientMistral } from "../../../../src/appels";
import type { Moteur, Projet, ParametresTest, CleApi, Etape, Territoire, Ciblage } from "../index";
import { NON_PROPOSES } from "../../liens";

const RACINE = "/moteur";
// Relais des abonnements : à côté du serveur de collecte, sauf adresse donnée à la construction.
const SERVEUR_IA: string = import.meta.env.VITE_API_IA || (import.meta.env.VITE_API_CONSULTATION || "/api/consultation.php").replace(/consultation\.php$/, "ia.php");
const base = import.meta.env.BASE_URL ?? "/";
// Données publiques compressées (un fichier par canton) : décompressées ici, sauf si le serveur l'a déjà fait.
const lire = async <T>(chemin: string): Promise<T> => {
  // no-cache : revérifiées auprès du serveur à chaque lecture, ces données gardent le même nom d'une publication à l'autre.
  const r = await fetch(`${base}${chemin}`, { cache: "no-cache" });
  if (!r.ok) throw new Error(`Données publiques introuvables (${chemin}).`);
  const octets = new Uint8Array(await r.arrayBuffer());
  const gz = octets[0] === 0x1f && octets[1] === 0x8b;
  const texte = gz ? await new Response(new Blob([octets]).stream().pipeThrough(new DecompressionStream("gzip"))).text() : new TextDecoder().decode(octets);
  return JSON.parse(texte) as T;
};
const cantonDe = async (num: number) => {
  const index = await lire<{ num: number; canton: string }[]>("communes_index.json");
  const c = index.find((x) => x.num === num);
  if (!c) throw new Error(`Commune ${num} inconnue.`);
  return c.canton;
};

const slug = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "test";
const etapesInitiales = (): Etape[] => ETAPES.map((e) => ({ cle: e.cle, libelle: e.libelle, etat: "a_faire" }));

// projet : identifiant du test, auquel le ticket gratuit est lié (une reprise garde son ticket et son budget).
async function clientAppel(cle: CleApi, projet?: string): Promise<Appel> {
  if (cle.fournisseur === "regenvox") return async (r: Requete) => appelRelais(SERVEUR_IA, { code: cle.cle }, r);
  if (cle.fournisseur === "gratuit") {
    if (!projet) throw new Error("La simulation gratuite sert à tester une démarche : pour cette action, utilisez un code d'abonnement ou votre propre clé API.");
    const ticket = await ticketGratuit(SERVEUR_IA, projet);
    return async (r: Requete) => {
      try {
        return await appelRelais(SERVEUR_IA, { ticket }, r);
      } catch (e: any) {
        // Le plafond atteint est celui du test gratuit, pas d'un abonnement.
        if (e?.relais === "plafond") e.relais = "plafond_gratuit";
        throw e;
      }
    };
  }
  if (cle.fournisseur === "autre") {
    if (!cle.adresse || !cle.modeles) throw new Error("Service ou modèles non choisis.");
    const { adresse, modeles } = cle;
    if (NON_PROPOSES.test(adresse) || NON_PROPOSES.test(modeles.rapide) || NON_PROPOSES.test(modeles.analyse)) throw new Error("Kimi (Moonshot AI) n'est pas proposé : une simulation y dure plus d'une heure. Choisissez un autre mode de lancement.");
    // Les habitants simulés (nombreux appels courts) prennent le modèle rapide, les analyses le plus capable. Au premier
    // refus 429 (compte limité à un appel à la fois, comme Kimi), les appels passent un par un (limiteurCompatible).
    return limiteurCompatible((r: Requete) => appelCompatible(adresse, cle.cle, r.model === "haiku" ? modeles.rapide : modeles.analyse, r));
  }
  if (cle.fournisseur === "openai") {
    const modeles = await modelesOpenAI(cle.cle);
    return async (r: Requete) => appelOpenAI(cle.cle, modeles, r.model, r);
  }
  if (cle.fournisseur === "anthropic") {
    const client = new Anthropic({ apiKey: cle.cle, dangerouslyAllowBrowser: true, maxRetries: 4, timeout: 10 * 60 * 1000 });
    return async (r: Requete) => appelAnthropic(client, r.model, r);
  }
  const client = clientMistral(cle.cle);
  return async (r: Requete) => appelMistral(client, r.model, r);
}

// Modèles par fournisseur (fournisseurs.json), lus par le moteur dans son système de fichiers en mémoire : à y poser avant
// toute vérification de clé, sinon une clé OpenAI est refusée dans un onglet neuf (« ENOENT … fournisseurs.json », 02.12.2026).
function assurerFournisseurs() {
  if (!memoire.existsSync(`${RACINE}/fournisseurs.json`)) memoire.writeFileSync(`${RACINE}/fournisseurs.json`, JSON.stringify(fournisseurs));
}

// Appel au modèle pour la synthèse d'une consultation réelle, avec la même clé et les mêmes fournisseurs que les tests.
export async function appelPourSynthese(cle: CleApi): Promise<Appel> {
  assurerFournisseurs();
  return clientAppel(cle);
}

// Client Mistral minimal (appel HTTP direct) : le SDK complet embarque des modules réservés à Node.
const MISTRAL = "https://api.mistral.ai/v1";
async function mistral(cle: string, chemin: string, corps?: unknown) {
  for (let essai = 0; ; essai++) {
    const r = await fetch(`${MISTRAL}${chemin}`, { method: corps ? "POST" : "GET", headers: { Authorization: `Bearer ${cle}`, "Content-Type": "application/json" }, body: corps ? JSON.stringify(corps) : undefined });
    if (r.ok) return r.json();
    if ((r.status === 429 || r.status >= 500) && essai < 4) {
      await new Promise((ok) => setTimeout(ok, 2000 * 2 ** essai));
      continue;
    }
    throw Object.assign(new Error(`Mistral : erreur ${r.status} ${(await r.text()).slice(0, 200)}`), { status: r.status });
  }
}
function clientMistral(cle: string): ClientMistral {
  return {
    chat: {
      complete: async (req: any) => {
        const res: any = await mistral(cle, "/chat/completions", { model: req.model, messages: req.messages, response_format: req.responseFormat });
        return {
          model: res.model,
          choices: res.choices.map((c: any) => ({ finishReason: c.finish_reason, message: c.message })),
          usage: { promptTokens: res.usage?.prompt_tokens ?? 0, completionTokens: res.usage?.completion_tokens ?? 0 },
        };
      },
    },
  };
}

// Seuls les fichiers utiles à la reprise et au rapport sont gardés : les requêtes et réponses brutes se régénèrent.
const garder = (k: string) => !/\/(requests|responses)\//.test(k);
// Un test tourne dans cet onglet : le système de fichiers en mémoire lui appartient.
let occupe = false;

function instantane(): Record<string, string> {
  const tout = memoire.exporter(RACINE);
  return Object.fromEntries(Object.entries(tout).filter(([k]) => garder(k) && k !== "fournisseurs.json"));
}

async function territoire(p: ParametresTest): Promise<SourceTerritoire | null> {
  if (!p.territoire) return null;
  const t = p.territoire;
  if (t.niveau === "suisse") return lire("donnees/suisse.json.gz");
  const sigle = t.niveau === "canton" ? t.canton! : t.canton ?? (await cantonDe(t.commune_num!));
  const fichier = await lire<{ canton: SourceTerritoire; communes: Record<string, SourceTerritoire>; quartiers?: Record<string, Record<string, SourceTerritoire>> }>(`donnees/${sigle}.json.gz`);
  if (t.niveau === "canton") return fichier.canton;
  if (t.niveau === "quartier") {
    const q = fichier.quartiers?.[String(t.commune_num)]?.[t.quartier ?? ""];
    if (!q) throw new Error(`Quartier ${t.quartier} de la commune ${t.commune_num} absent des données du canton ${sigle}.`);
    return q;
  }
  const c = fichier.communes[String(t.commune_num)];
  if (!c) throw new Error(`Commune ${t.commune_num} absente des données du canton ${sigle}.`);
  return c;
}

export const moteurNavigateur: Moteur = {
  creer(p: ParametresTest): Projet {
    const date = new Date().toISOString();
    const id = `${slug(p.organisation.nom)}-${date.slice(0, 10)}-${Math.random().toString(36).slice(2, 7)}`;
    return { version: 1, id, cree_le: date, parametres: p, etat: "en_cours", etapes: etapesInitiales(), fichiers: {}, usage: { tokens_entree: 0, tokens_sortie: 0 } };
  },

  async executer(projet: Projet, cle: CleApi, suivi: (p: Projet) => void, signal?: AbortSignal): Promise<Projet> {
    let pr: Projet = { ...projet, etat: "en_cours", erreur: undefined, etapes: projet.etapes.map((e) => (e.etat === "erreur" || e.etat === "en_cours" ? { ...e, etat: "a_faire" } : e)) };
    const maj = (x: Partial<Projet>) => {
      pr = { ...pr, ...x };
      suivi(pr);
    };
    occupe = true;
    memoire.vider();
    memoire.writeFileSync(`${RACINE}/fournisseurs.json`, JSON.stringify(fournisseurs));
    memoire.importer(RACINE, pr.fichiers);
    const caseId = pr.id;
    const runId = pr.id;
    try {
      // Simulation approfondie : abonnement RegenVox ou clé API personnelle, jamais la simulation gratuite.
      if (pr.parametres.profondeur === "approfondi" && cle.fournisseur === "gratuit") throw new Error("La simulation approfondie demande un abonnement RegenVox ou votre propre clé API.");
      if (!memoire.existsSync(`${RACINE}/cases/${caseId}/case.json`)) {
        const [src, ref] = await Promise.all([territoire(pr.parametres), lire<SourceTerritoire>("donnees/suisse.json.gz")]);
        const graine = 20261027 + Math.floor(Math.random() * 1e6);
        const { cas, panel } = construireCas(caseId, pr.parametres, src, ref, graine);
        memoire.writeFileSync(`${RACINE}/cases/${caseId}/case.json`, JSON.stringify(cas, null, 2));
        memoire.writeFileSync(`${RACINE}/cases/${caseId}/panel.json`, JSON.stringify(panel, null, 2));
        memoire.writeFileSync(`${RACINE}/cases/${caseId}/votes_reels.json`, "[]");
        maj({ fichiers: instantane() });
      }
      const usage = { ...(pr.usage ?? { tokens_entree: 0, tokens_sortie: 0 }) };
      await executerTest(caseId, runId, await clientAppel(cle, pr.id), {
        signal,
        parallele: cle.fournisseur === "anthropic" || cle.fournisseur === "regenvox" || cle.fournisseur === "gratuit" ? 6 : cle.fournisseur === "autre" ? 3 : 4,
        usage: (u) => {
          usage.tokens_entree += u.tokens_entree;
          usage.tokens_sortie += u.tokens_sortie;
        },
        etape: (k, etat) => {
          const e2: Etape["etat"] = etat === "saute" ? "fait" : etat;
          maj({
            etapes: pr.etapes.map((e) => {
              if (e.cle !== k) return e;
              const { faits: _f, total: _t, depuis: _d, ...reste } = e;
              return e2 === "en_cours" ? { ...reste, etat: e2, depuis: new Date().toISOString() } : { ...reste, etat: e2 };
            }),
            fichiers: instantane(),
            usage: { ...usage },
          });
        },
        // Avancement dans l'étape : sans lui, l'écran et la consommation restaient figés pendant toute une étape.
        progres: (k, faits, total) => {
          maj({ etapes: pr.etapes.map((e) => (e.cle === k ? { ...e, faits, total } : e)), usage: { ...usage } });
        },
      });
      const html = renderRapportPlateforme(runId, { organisation: pr.parametres.organisation.nom, date: new Date().toLocaleDateString("fr-CH"), decidim: pr.decidim, simule_le: pr.cree_le });
      maj({ etat: "termine", rapport_html: html, fichiers: instantane(), usage: { ...usage } });
    } catch (e: any) {
      const interrompu = signal?.aborted;
      maj({
        etat: interrompu ? "interrompu" : "erreur",
        erreur: interrompu ? "Simulation interrompue. Vous pouvez la reprendre." : messageErreur(e),
        etapes: pr.etapes.map(({ faits: _f, total: _t, depuis: _d, ...x }) => (x.etat === "en_cours" ? { ...x, etat: interrompu ? "a_faire" : "erreur" } : x)),
        fichiers: instantane(),
      });
    }
    occupe = false;
    return pr;
  },

  // Remet en page le rapport d'un test terminé à partir des fichiers gardés dans le projet : les corrections
  // de mise en page profitent aux anciens rapports, sans appel à l'IA. Les textes rédigés par l'IA ne changent pas.
  rendreRapport(projet: Projet): string | null {
    if (occupe || projet.etat !== "termine" || !projet.rapport_html) return null;
    try {
      memoire.vider();
      memoire.importer(RACINE, projet.fichiers);
      const date = projet.rapport_html.match(/(?:test|simulation) de démarche du ([0-9.]+)/)?.[1] ?? new Date(projet.cree_le).toLocaleDateString("fr-CH");
      return renderRapportPlateforme(projet.id, { organisation: projet.parametres.organisation.nom, date, decidim: projet.decidim, simule_le: projet.cree_le });
    } catch {
      return null;
    } finally {
      memoire.vider();
    }
  },

  // Formulations comparées et estimation d'une simulation terminée, relues dans ses fichiers.
  extraire(projet: Projet) {
    if (occupe || projet.etat !== "termine") return null;
    try {
      memoire.vider();
      memoire.importer(RACINE, projet.fichiers);
      return donneesSimulation(projet.id);
    } catch {
      return null;
    } finally {
      memoire.vider();
    }
  },

  // Panel ciblé : nombre de personnes qui correspondent aux critères selon l'OFS, montré dans le formulaire avant le lancement.
  async effectifCible(t: Territoire, c: Ciblage) {
    const src = await territoire({ territoire: t } as ParametresTest);
    const s = src?.panel.structure_ages;
    return s ? effectifCible(s, normaliserCiblage({ ...c, communaute: undefined }) ?? {}) : null;
  },

  async verifierCle(cle: CleApi) {
    try {
      assurerFournisseurs();
      if (cle.fournisseur === "gratuit") {
        const gratuit = await etatGratuit(SERVEUR_IA);
        if (!gratuit.budget_ok) return { ok: false, message: messageErreur({ relais: "gratuit_budget" }), gratuit };
        return { ok: true, gratuit };
      }
      if (cle.fournisseur === "regenvox") {
        const abonnement = await etatAbonnement(SERVEUR_IA, cle.cle);
        if (abonnement.restant_usd <= 0) return { ok: false, message: messageErreur({ relais: "plafond" }), abonnement };
        return { ok: true, abonnement };
      }
      if (cle.fournisseur === "anthropic") {
        const client = new Anthropic({ apiKey: cle.cle, dangerouslyAllowBrowser: true, maxRetries: 1 });
        // Comptage de jetons : gratuit, et accessible depuis une page web (la liste des modèles ne l'est pas).
        await client.messages.countTokens({ model: fournisseurs.anthropic.haiku, messages: [{ role: "user", content: "test" }] });
      } else if (cle.fournisseur === "autre") {
        if (!cle.adresse) return { ok: false, message: "Adresse du service manquante." };
        if (NON_PROPOSES.test(cle.adresse)) return { ok: false, message: "Kimi (Moonshot AI) n'est pas proposé : une simulation y dure plus d'une heure. Choisissez un autre service." };
        const modeles = (await listerModelesCompatibles(cle.adresse, cle.cle)).filter((m) => !NON_PROPOSES.test(m));
        if (!modeles.length) return { ok: false, message: "Le service n'a renvoyé aucun modèle." };
        return { ok: true, modeles };
      } else if (cle.fournisseur === "openai") {
        await modelesOpenAI(cle.cle);
      } else {
        await mistral(cle.cle, "/models");
      }
      return { ok: true };
    } catch (e: any) {
      return { ok: false, message: messageErreur(e) };
    }
  },
};

function messageErreur(e: any): string {
  // Abonnement : messages propres au relais, avant ceux des fournisseurs (un code refusé n'est pas une clé refusée).
  const relais: string | undefined = e?.relais;
  if (relais === "code") return "Code d'abonnement refusé : vérifiez-le (16 caractères, espaces facultatifs).";
  if (relais === "expire") return "Cet abonnement a expiré : renouvelez-le sur la page Abonnement de RegenVox, ou écrivez-nous.";
  if (relais === "plafond") return "Le crédit de votre abonnement est épuisé pour cette période : écrivez-nous pour l'augmenter, puis reprenez la simulation.";
  if (relais === "ferme") return "Les abonnements ne sont pas ouverts sur ce serveur pour le moment.";
  if (relais === "cle_serveur") return "Le service RegenVox est momentanément indisponible : réessayez plus tard, votre simulation reprendra où elle s'est arrêté.";
  // Test gratuit : chaque refus propose l'abonnement.
  if (relais === "gratuit_ferme") return "La simulation gratuite n'est pas proposée pour le moment : utilisez un code d'abonnement ou votre propre clé API.";
  if (relais === "gratuit_budget") return "Les simulations gratuites de ce mois sont épuisées : utilisez un code d'abonnement ou votre propre clé API.";
  if (relais === "gratuit_epuise") return "Les simulations gratuites du jour ont été utilisées depuis votre réseau : réessayez demain, ou utilisez un code d'abonnement ou votre propre clé API.";
  if (relais === "gratuit_occupe") return "Plusieurs simulations gratuites sont en cours en ce moment : réessayez dans quelques minutes, ou utilisez un code d'abonnement ou votre propre clé API.";
  if (relais === "plafond_gratuit") return "Cette simulation gratuite a atteint sa limite de coût : pour la terminer, reprenez-la avec un code d'abonnement ou votre propre clé API.";
  if (relais === "ticket") return "Cette simulation gratuite a expiré : reprenez-la pour en ouvrir une nouvelle.";
  const statut = e?.status ?? e?.statusCode;
  if (statut === 401 || statut === 403) return "Clé refusée par le fournisseur : vérifiez qu'elle est correcte et active.";
  if (statut === 402 || /credit|billing|balance/i.test(e?.message ?? "")) return "Crédit insuffisant chez le fournisseur : ajoutez du crédit sur votre compte puis reprenez la simulation.";
  if (statut === 429) return "Trop de demandes envoyées au fournisseur : attendez une minute puis reprenez la simulation.";
  if (e?.name === "TypeError" && /fetch/i.test(e?.message ?? "")) return "Connexion au fournisseur impossible : vérifiez votre connexion internet.";
  return String(e?.message ?? e);
}
