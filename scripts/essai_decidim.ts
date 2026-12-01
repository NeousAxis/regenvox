// Essai du lien avec Decidim sans appel payant : rejoue une simulation déjà validée (run-002, comme essai_pipeline),
// la lie à une vraie démarche de participer.lausanne.ch, lit sa participation réelle sur l'API publique, vérifie la
// section « Comparer au réel » du rapport et le fichier d'import des formulations, puis écrit la simulation dans un
// fichier RegenVox (.regenvox.json) qu'on ouvre sur la page « Vos prospectives simulées » pour vérifier l'interface.
// Usage : npx tsx scripts/essai_decidim.ts [dossier de sortie] [adresse Decidim]
import fs from "node:fs";
import path from "node:path";
import { executerTest, ETAPES } from "../src/pipeline.js";
import { renderRapportPlateforme, donneesSimulation } from "../src/rapport.js";
import { ROOT, runDir, okPath, readJson } from "../src/store.js";
import type { StepName } from "../src/schemas.js";
import { fichierPropositions, lireDemarche, lireParticipation } from "../src/decidim.js";

const SOURCE = "run-002";
const ID = "ville-de-lausanne-essai-decidim";
const sortie = process.argv[2] ?? path.join(ROOT, "runs");
const adresse = process.argv[3] ?? "https://participer.lausanne.ch/processes/contre-le-racisme";
const dossierCas = path.join(ROOT, "cases", ID);
const NIVEAU = { formats: [{ format: "avis_en_ligne", participants: 180, raisonnement: "Questionnaire court, invitation à tous les ménages : quelques pour cent des adultes." }, { format: "atelier_presentiel", participants: 35, raisonnement: "Un samedi matin mobilise surtout les personnes déjà engagées." }, { format: "parcours_distance", participants: 60, raisonnement: "Trois séquences en ligne : moins que l'avis, plus que l'atelier." }] };

const nettoyer = () => {
  fs.rmSync(runDir(ID), { recursive: true, force: true });
  fs.rmSync(dossierCas, { recursive: true, force: true });
};
nettoyer();
fs.cpSync(path.join(ROOT, "cases", "vuadens-bio"), dossierCas, { recursive: true });
const cas = readJson<any>(path.join(dossierCas, "case.json"));
fs.writeFileSync(path.join(dossierCas, "case.json"), JSON.stringify({ ...cas, id: ID, plateforme: true, organisation: { type: "commune", nom: "Ville de Lausanne (essai)" } }, null, 2));
try {
  await executerTest(ID, ID, async (r) => {
    const texte = r.step === "niveau" ? JSON.stringify(NIVEAU) : JSON.stringify(readJson(okPath(SOURCE, r.step as StepName, r.item)));
    return { texte, tokens_entree: 0, tokens_sortie: 0, modele: "rejeu" };
  }, { parallele: 8 });

  // Lien et participation réelle : lecture de la vraie plateforme.
  const demarche = await lireDemarche(adresse, "fr");
  const releve = await lireParticipation(demarche.lien);
  const lien = { ...demarche.lien, releve };
  const html = renderRapportPlateforme(ID, { organisation: "Ville de Lausanne (essai)", date: "01.12.2026", decidim: lien, simule_le: "2026-12-01T12:00:00.000Z" });
  const donnees = donneesSimulation(ID);
  const csv = fichierPropositions(donnees.formulations, "fr", "csv");

  // Fichiers gardés comme le fait le moteur du navigateur : tout sauf les requêtes et réponses brutes.
  const fichiers: Record<string, string> = {};
  for (const base of [`runs/${ID}`, `cases/${ID}`]) {
    for (const f of fs.readdirSync(path.join(ROOT, base), { recursive: true }) as string[]) {
      const complet = path.join(ROOT, base, f);
      if (fs.statSync(complet).isFile() && !/(^|\/)(requests|responses)\//.test(f)) fichiers[`${base}/${f}`] = fs.readFileSync(complet, "utf8");
    }
  }
  const projet = {
    version: 1,
    id: ID,
    cree_le: "2026-12-01T12:00:00.000Z",
    parametres: {
      langue: "fr",
      organisation: { type: "commune", nom: "Ville de Lausanne (essai)" },
      territoire: { niveau: "commune", commune_num: 5586 },
      demarche: { enjeu: demarche.champs.enjeu, objectif: demarche.champs.objectif, formulation: demarche.champs.formulation, formats: ["avis_en_ligne", "atelier_presentiel", "parcours_distance"], horizon_mois: 12 },
    },
    etat: "termine",
    etapes: ETAPES.map((e) => ({ cle: e.cle, libelle: e.libelle, etat: "fait" })),
    fichiers,
    rapport_html: html,
    decidim: demarche.lien, // sans relevé : la page du rapport le lit elle-même à l'ouverture
  };
  fs.mkdirSync(sortie, { recursive: true });
  const fichierProjet = path.join(sortie, `${ID}.regenvox.json`);
  fs.writeFileSync(fichierProjet, JSON.stringify(projet));
  fs.writeFileSync(path.join(sortie, `${ID}_formulations_decidim.csv`), csv);
  fs.writeFileSync(path.join(sortie, `${ID}_rapport.html`), html);
  console.log(JSON.stringify({
    demarche: lien.espace,
    releve,
    section_comparaison: html.includes("Comparer au réel : la démarche sur Decidim"),
    participants_mesures_dans_rapport: html.includes(`<b>${(releve.mesures.participants ?? 0).toLocaleString("fr-CH")}</b>`),
    formulations: donnees.formulations.length,
    estimation_avis_en_ligne: donnees.estimation?.formats.find((x) => x.format === "avis_en_ligne")?.participants,
    csv_premiere_ligne: csv.split("\n")[0],
    projet: fichierProjet,
    taille_projet: fs.statSync(fichierProjet).size,
  }, null, 1));
} finally {
  nettoyer();
}
