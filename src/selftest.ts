// Tests des briques déterministes (sans LLM) : panel, propagation, métriques, backtest, et pièges pour l'Administrateur.
import assert from "node:assert/strict";
import { generatePanel, type PanelSpec } from "./demographe.js";
import { buildNetwork, simulateAngle, DEFAULT_PARAMS } from "./diffusion.js";
import { angleMetrics, backtest, mobilisationMetrics } from "./scoring.js";
import { makeRng } from "./rng.js";
import * as A from "./admin.js";
import { POSITIONS, type PersonaOut } from "./schemas.js";
import fs from "node:fs";
import path from "node:path";
import { construireCas, type SourceTerritoire } from "./plateforme.js";
import { userFormulateur, userPersona, userNiveau } from "./requests.js";
import { AVERTISSEMENT_FIABILITE } from "./ciblage.js";
import { SYSTEM_OF, MAX_TOKENS_APPROFONDI, MAX_TOKENS_ANALYSE } from "./cli.js";
import { adapter } from "./vocabulaire.js";
import { vocabulaireClient } from "./rapport.js";
import { ROOT } from "./store.js";

const spec: PanelSpec = {
  univers: "test",
  population_16_plus: { valeur: 2000, source: "test" },
  tranches_age: [
    { tranche: "16-29", min: 16, max: 29, part: 0.2 },
    { tranche: "30-49", min: 30, max: 49, part: 0.35 },
    { tranche: "50-64", min: 50, max: 64, part: 0.25 },
    { tranche: "65+", min: 65, max: 90, part: 0.2 },
  ],
  source_age: "test",
  part_etrangers: { valeur: 0.15, source: "test" },
  part_femmes: { valeur: 0.5, source: "test" },
  agriculteurs: { part_16_plus: 0.04, source: "test", surechantillon: 8, age_min: 25, age_max: 70, part_bio: 0.1, orientation: "laitière", part_hommes: 0.7, part_suisses: 0.97 },
  activites_actifs: [{ activite: "employé·e du tertiaire", part: 0.6 }, { activite: "artisan·e ou ouvrier·ère", part: 0.4 }],
  source_activites: "test",
  partis: [{ parti: "PDC", part: 0.5 }, { parti: "UDC", part: 0.5 }],
  source_partis: "test",
  lieux_de_vie: [{ lieu: "centre du village", part: 0.5 }, { lieu: "quartier résidentiel récent", part: 0.5 }],
  hypotheses: [],
};

const { skeletons } = generatePanel(spec, 48, 42);
assert.equal(skeletons.length, 48);
assert.equal(skeletons.filter((s) => /agricult/.test(s.activite)).length, 8);
const totalW = skeletons.reduce((s, x) => s + x.poids, 0);
assert.ok(Math.abs(totalW - 2000) < 1e-6, `poids total ${totalW} ≠ population`);
const agriW = skeletons.filter((s) => /agricult/.test(s.activite)).reduce((s, x) => s + x.poids, 0);
assert.ok(Math.abs(agriW / totalW - 0.04) < 1e-9, "repondération agriculteurs incorrecte");
assert.ok(skeletons.every((s) => s.electeur === (s.nationalite === "suisse" && s.age >= 18)), "règle électeur incorrecte");
assert.deepEqual(generatePanel(spec, 48, 42).skeletons, skeletons, "panel non reproductible à graine égale");

const rng = makeRng(1);
const personas: PersonaOut[] = skeletons.map((s) => ({
  id: s.id,
  portrait: "Je suis un habitant de test avec un portrait assez long pour passer.",
  reactions: [1, 2].map((id) => ({
    angle_id: id,
    position: POSITIONS[Math.floor(rng.next() * 5)],
    intensite: 3,
    citation: `citation ${s.id} angle ${id} assez longue`,
    engagement: Math.floor(rng.next() * 5),
    freins_participation: [],
    ce_qui_me_ferait_venir: "",
  })),
  influence: { taille_cercle: 10, role: "suiveur", cercle_type: "voisins et famille" },
  votes: s.electeur ? [{ vote_id: "v1", participe_proba: 0.5, oui_proba: 0.4, raison: "test" }] : [],
}));

const net = buildNetwork(skeletons, 3, 4, 0.1);
assert.ok(net.every((n) => n.length >= 1), "nœud isolé dans le réseau");
const d = simulateAngle(1, personas, skeletons, net, { ...DEFAULT_PARAMS, runs: 200 }, 9);
assert.ok(d.monthly.every((m) => m.A >= 0 && m.A <= 1), "part A hors bornes");
const noDecay = simulateAngle(1, personas, skeletons, net, { ...DEFAULT_PARAMS, decay: 0, runs: 200 }, 9);
assert.ok(noDecay.monthly.every((m, i) => i === 0 || m.A >= noDecay.monthly[i - 1].A - 1e-9), "sans usure, la part A doit être croissante");
assert.ok(d.finalA.mean <= noDecay.finalA.mean + 0.02, "l'usure doit réduire le soutien final");
assert.ok(d.monthly.every((m) => Math.abs(m.A + m.O + m.N - 1) < 0.002), "A + O + N ≠ 1");
const d2 = simulateAngle(1, personas, skeletons, net, { ...DEFAULT_PARAMS, runs: 200 }, 9);
assert.deepEqual(d, d2, "propagation non reproductible");
const met = angleMetrics(1, personas, skeletons, d, [0.1, 0.2], { groupe: "agriculteurs", match: /agricult/ });
assert.ok(met.resonance >= 0 && met.resonance <= 10);
assert.equal(met.acteurs_cles?.n, 8);
assert.ok(met.coporteurs <= met.soutien.moyenne + 1e-9, "les co-porteurs sont un sous-ensemble des soutiens");
const bt = backtest(personas, skeletons, [{ vote_id: "v1", date: "x", titre: "t", vuadens_oui: 40, vuadens_participation: 50, fribourg_oui: 45, suisse_oui: 39 }], 5);
assert.equal(bt.votes[0].simule_oui, 40);
assert.equal(bt.votes[0].simule_participation, 50);
assert.equal(bt.votes[0].ecart_oui, 0);

// Pièges : l'Administrateur doit les attraper.
const fBad = {
  enjeu: "un enjeu suffisamment long pour le schéma",
  objectif: "objectif long",
  angles: [
    { id: 1, formulation: "Comment rendre la conversion bio obligatoire pour tous les agriculteurs ?", origine: "formulateur" as const, acteurs_actives: [{ acteur: "agri", levier: "dignité" }], chemins_ouverts: ["a", "b", "c"], risque_de_verrouillage: "aucun risque particulier" },
    { id: 3, formulation: "Comment faire pour que chacun mange mieux à l'école chaque jour", origine: "formulateur" as const, acteurs_actives: [{ acteur: "parents", levier: "santé" }], chemins_ouverts: ["a", "b", "c"], risque_de_verrouillage: "aucun risque particulier" },
  ],
};
const ef = A.checkFormulateur(fBad as any, {});
assert.ok(ef.some((e) => e.includes("obligatoire")), "moyen imposé non détecté");
assert.ok(ef.some((e) => e.includes("question ouverte")), "absence de « ? » non détectée");
assert.ok(ef.some((e) => e.includes("numérotés")), "numérotation non détectée");

const socBad = {
  angle_recommande: { angle_id: 1, justification: "x".repeat(70) },
  segments: [{ nom: "segment test", persona_ids: [personas[0].id], position_dominante: "opposant", objection_citee: "phrase que personne n'a dite", persona_source: personas[0].id, racine: "economique", levier: "un levier assez long" }],
  freins_participation: [{ frein: "horaires", persona_ids: ["p99"], levier: "un levier assez long" }],
  ambassadeurs_potentiels: [],
  surprises: [],
};
const es = A.checkSociologue(socBad as any, { personas, angleIds: [1, 2] });
assert.ok(es.some((e) => e.includes("n'existe pas mot pour mot")), "citation inventée non détectée");
assert.ok(es.some((e) => e.includes("p99")), "persona inexistant non détecté");

const tBad = { titre: "Rapport de test", synthese: "La résonance atteint 7,4 sur 10 — un résultat solide, avec 83 % d'adhésion.", sections: [] };
const et = A.checkTraducteur(tBad as any, { allowedNumbers: [7.4, 0.42] });
assert.ok(et.some((e) => e.includes("Tiret")), "tiret séparateur non détecté");
assert.ok(et.some((e) => e.includes("83")), "chiffre inventé non détecté");
assert.ok(!et.some((e) => e.includes("7.4")), "chiffre légitime refusé à tort");

const eContra = A.checkContradicteur({
  attaques: [1, 2, 3].map(() => ({ posture: "journaliste", cible: "angle", critique: "c".repeat(90), element_verifiable: "Selon l'étude Agroscope de 2023 sur les conversions", source_element: "connaissance_generale_a_verifier", impact: "impact réel", angle_mort: "angle mort réel" })),
  verdict: "accept_with_notes",
  notes_pour_rapport: ["note de test"],
} as any);
assert.ok(eContra.some((e) => e.includes("trois cibles")), "manque de diversité des cibles non détecté");
assert.ok(eContra.some((e) => e.includes("référence nommée")), "référence inventée non détectée");

// Mobilisation : incohérences avec l'engagement déclaré et réponses paresseuses.
const pMob = { id: "p01", portrait: "x", reactions: [1, 2].map((id) => ({ angle_id: id, position: id === 1 ? "porteur" : "reticent", intensite: 3, citation: "c", engagement: id === 1 ? 3 : 0, freins_participation: [], ce_qui_me_ferait_venir: "x" })), influence: { taille_cercle: 1, role: "isole", cercle_type: "x" }, votes: [] } as any;
const skMob = { id: "p01", age: 40 } as any;
const mobRow = (id: number, en: number, at: number) => ({ angle_id: id, avis_en_ligne: en, atelier_presentiel: at, parcours_distance: 0.1, atelier_si_invite_par_un_proche: at, ce_qui_doublerait_ma_venue: "une garde d'enfants" });
const eMob = A.checkMobilisation({ id: "p01", angles: [mobRow(1, 0.1, 0.02), mobRow(2, 0.1, 0.02)], format_prefere: "aucun", raison_format: "pas le temps" } as any, { skeleton: skMob, angleIds: [1, 2], persona: pMob });
assert.ok(eMob.some((e) => e.includes("Angle 1") && e.includes("atelier")), "incohérence atelier non détectée");
assert.ok(eMob.some((e) => e.includes("identiques")), "probabilités paresseuses non détectées");
const okMob = A.checkMobilisation({ id: "p01", angles: [mobRow(1, 0.6, 0.4), mobRow(2, 0.05, 0.01)], format_prefere: "atelier_presentiel", raison_format: "j'aime le contact" } as any, { skeleton: skMob, angleIds: [1, 2], persona: pMob });
assert.deepEqual(okMob, [], "réponse cohérente refusée à tort : " + okMob.join(" | "));
const mm = mobilisationMetrics(1, [{ id: "a", angles: [mobRow(1, 0.5, 0.2)] }, { id: "b", angles: [mobRow(1, 0.1, 0)] }] as any, [{ id: "a", poids: 1, activite: "x" }, { id: "b", poids: 3, activite: "x" }] as any, 1000, 0.5, 1);
assert.equal(mm.formats.atelier_presentiel.part, 0.05, "moyenne pondérée de mobilisation fausse");
assert.equal(mm.formats.atelier_presentiel.habitants, 50);
assert.equal(mm.formats.atelier_presentiel.habitants_corriges, 25);

// Abonnement : le test standard garde exactement ses consignes, le test approfondi demande plus de formulations
// et un panel deux fois plus grand ; le relais (web/public/api/ia.php) appelle les mêmes modèles, avec les mêmes réglages.
{
  const terr: SourceTerritoire = { panel: spec, cible: { nom: "Testville", canton: "FR", pays: "CH", description: "Commune de test." }, contexte_factuel: ["Fait public de test."], sources: [] };
  const demarche = { enjeu: "Une alimentation plus locale à la cantine.", objectif: "Des repas plus locaux.", formulation: "Comment rendre les repas de la cantine plus locaux ensemble ?", formats: ["avis_en_ligne"], horizon_mois: 12 };
  const base = { organisation: { type: "commune" as const, nom: "Commune de Testville" }, territoire: { niveau: "commune" as const, commune_num: 1 }, demarche };
  const std = construireCas("t-std", base, terr, terr, 7).cas;
  assert.equal(std.panel.N, 48);
  assert.equal(std.angles_voulus, undefined);
  assert.ok(userFormulateur(std).endsWith("Produis 3 ou 4 angles au total."), "consigne standard du Formulateur modifiée");
  assert.ok(adapter(SYSTEM_OF.formulateur, std).includes("pour un total de 3 ou 4 angles."), "consigne système standard modifiée");
  const apf = construireCas("t-apf", { ...base, profondeur: "approfondi" }, terr, terr, 7).cas;
  assert.equal(apf.panel.N, 96);
  assert.ok(userFormulateur(apf).endsWith("Produis 5 ou 6 angles au total."));
  const sysApf = adapter(SYSTEM_OF.formulateur, apf);
  // Groupes déclarés (école, entreprise) : 96 membres simulés, répartis comme les groupes.
  const ecole = construireCas("t-grp", { organisation: { type: "ecole", nom: "École de Testville" }, groupes: [{ nom: "Élèves", effectif: 300, age_min: 16, age_max: 19 }, { nom: "Enseignants", effectif: 30, age_min: 25, age_max: 64 }], demarche, profondeur: "approfondi" }, null, terr, 7);
  assert.equal(ecole.cas.panel.N, 96);
  const sk = generatePanel(ecole.panel, ecole.cas.panel.N, 7).skeletons;
  assert.equal(sk.length, 96);
  assert.equal(new Set(sk.map((s) => s.id)).size, 96, "identifiants de membres en double");
  assert.ok(sk.filter((s) => s.age < 18).every((s) => s.menage === "vit chez ses parents ou l'un d'eux"), "élève mineur seul ou en couple");
  assert.ok(sysApf.includes("pour un total de 5 ou 6 angles.") && !sysApf.includes("3 ou 4"), "consigne système approfondie");
  const angle = (id: number) => ({ id, formulation: "Comment pourrions-nous ensemble rendre nos repas plus proches de nos fermes ?", origine: id === 1 ? "decideur" : "formulateur", acteurs_actives: [{ acteur: "parents", levier: "santé" }], chemins_ouverts: ["a", "b", "c"], risque_de_verrouillage: "Faible : la question reste ouverte." });
  const six = { enjeu: demarche.enjeu, objectif: demarche.objectif, angles: [1, 2, 3, 4, 5, 6].map(angle) } as any;
  assert.ok(!A.checkFormulateur(six, { angles: apf.angles_voulus }).some((e) => e.includes("angles (trouvé")), "6 angles refusés en approfondi");
  assert.ok(A.checkFormulateur(six, {}).some((e) => e.includes("Il faut 3 ou 4 angles (trouvé 6)")), "6 angles acceptés en standard");

  const php = fs.readFileSync(path.join(ROOT, "web", "public", "api", "ia.php"), "utf8");
  const fournisseurs = JSON.parse(fs.readFileSync(path.join(ROOT, "fournisseurs.json"), "utf8"));
  const modeles = php.match(/'modeles' => \['opus' => '([^']+)', 'sonnet' => '([^']+)', 'haiku' => '([^']+)'\]/);
  assert.ok(modeles, "modèles du relais introuvables");
  assert.deepEqual(modeles!.slice(1), [fournisseurs.anthropic.opus, fournisseurs.anthropic.sonnet, fournisseurs.anthropic.haiku], "le relais n'appelle pas les modèles de fournisseurs.json");
  const appels = fs.readFileSync(path.join(ROOT, "src", "appels.ts"), "utf8");
  const effortTs = appels.match(/const EFFORT[^=]*= \{ haiku: "(\w+)", sonnet: "(\w+)", opus: "(\w+)" \}/);
  const effortPhp = php.match(/const EFFORT = \['haiku' => '(\w+)', 'sonnet' => '(\w+)', 'opus' => '(\w+)'\]/);
  assert.ok(effortTs && effortPhp);
  assert.deepEqual(effortPhp!.slice(1), effortTs!.slice(1), "réflexion du relais différente de appelAnthropic");
  const apfTs = appels.match(/const EFFORT_APPROFONDI[^=]*= \{ haiku: "(\w+)", sonnet: "(\w+)", opus: "(\w+)" \}/);
  const apfPhp = php.match(/const EFFORT_APPROFONDI = \['haiku' => '(\w+)', 'sonnet' => '(\w+)', 'opus' => '(\w+)'\]/);
  assert.ok(apfTs && apfPhp);
  assert.deepEqual(apfPhp!.slice(1), apfTs!.slice(1), "réflexion approfondie du relais différente de appelAnthropic");
  assert.equal(apfTs![1], effortTs![1], "les habitants simulés (haiku) doivent garder leur réglage en approfondi");
  assert.ok(appels.includes("max_tokens: r.max_tokens ?? 16000") && php.includes("const MAX_TOKENS = 16000;"), "max_tokens du relais différent");
  assert.ok(php.includes(`const MAX_TOKENS_APPROFONDI = ${MAX_TOKENS_APPROFONDI};`), "limite approfondie du relais différente du moteur");
  assert.ok(php.includes(`const MAX_TOKENS_ANALYSE = ${MAX_TOKENS_ANALYSE};`), "limite des analyses du relais différente du moteur");
  const sdk = fs.readFileSync(path.join(ROOT, "node_modules", "@anthropic-ai", "sdk", "client.js"), "utf8").match(/'anthropic-version': '([0-9-]+)'/);
  assert.ok(sdk && php.includes(`'anthropic-version: ${sdk[1]}'`), "version d'API du relais différente du SDK");
}

// Panel ciblé : critères respectés, effectifs OFS, taille de communauté déclarée, mineurs sans vote ni vie d'adulte,
// provenance et limite de fiabilité dites. Sans ciblage (ou avec les valeurs par défaut), le cas reste identique.
{
  const tr = (tranche: string, min: number, max: number, s: [number, number], e: [number, number]) => ({ tranche, min, max, suisses: s, etrangers: e });
  const structure = { source: "test", tranches: [tr("12-15", 12, 15, [40, 40], [10, 10]), tr("16-17", 16, 17, [20, 20], [5, 5]), tr("18-24", 18, 24, [60, 60], [20, 20]), tr("25-34", 25, 34, [100, 100], [60, 60]), tr("35-44", 35, 44, [100, 100], [50, 50]), tr("45-54", 45, 54, [100, 100], [40, 40]), tr("55-64", 55, 64, [90, 90], [20, 20]), tr("65-74", 65, 74, [70, 80], [10, 10]), tr("75+", 75, 92, [50, 70], [5, 5])] };
  const p16 = structure.tranches.filter((t) => t.min >= 16).reduce((a, t) => a + t.suisses[0] + t.suisses[1] + t.etrangers[0] + t.etrangers[1], 0);
  const terr: SourceTerritoire = { panel: { ...spec, univers: "résidents de Testville âgés de 16 ans et plus (31.12.2025)", population_16_plus: { valeur: p16, source: "test" }, structure_ages: structure }, cible: { nom: "Testville", canton: "FR", pays: "CH", description: "Commune de test." }, contexte_factuel: ["Fait public de test."], sources: [] };
  const demarche = { enjeu: "Une alimentation plus locale à la cantine.", objectif: "Des repas plus locaux.", formulation: "Comment rendre les repas de la cantine plus locaux ensemble ?", formats: ["avis_en_ligne"], horizon_mois: 12 };
  const base = { organisation: { type: "commune" as const, nom: "Commune de Testville" }, territoire: { niveau: "commune" as const, commune_num: 1 }, demarche };
  const sans = construireCas("t", base, terr, terr, 7);
  assert.deepEqual(construireCas("t", { ...base, ciblage: { age_min: 16 } }, terr, terr, 7), sans, "un ciblage aux valeurs par défaut change le cas");
  assert.equal((sans.panel as any).structure_ages, undefined, "structure_ages copiée dans le panel par défaut");
  assert.equal(sans.cas.panel_cible, undefined);

  const jeunes = construireCas("t", { ...base, ciblage: { age_min: 12, age_max: 17 } }, terr, terr, 7);
  assert.equal(jeunes.panel.population_16_plus.valeur, 150, "effectif OFS des 12 à 17 ans");
  assert.equal(jeunes.cas.panel_cible?.libelle, "personnes de 12 à 17 ans");
  const skJ = generatePanel(jeunes.panel, 48, 7).skeletons;
  assert.ok(skJ.every((x) => x.age >= 12 && x.age <= 17 && x.mineur && !x.electeur && !x.parti_proche), "mineur hors tranche, électeur ou avec un parti");
  assert.ok(skJ.every((x) => x.menage === "vit chez ses parents ou l'un d'eux" && !/agricult|employé|cadre|retrait/.test(x.activite)), "mineur avec une vie d'adulte");
  assert.ok(skJ.filter((x) => x.age < 16).every((x) => x.activite === "élève de l'école obligatoire"));
  const profilJ = userPersona(jeunes.cas, skJ[0], { angles: [{ id: 1, formulation: "Comment ?" }] } as any);
  assert.ok(profilJ.includes("- moins de 18 ans :") && profilJ.includes("personnes de 12 à 17 ans"), "profil d'un mineur sans sa situation ni la population visée");
  assert.ok(userNiveau(jeunes.cas, { angles: [{ id: 1, origine: "decideur", formulation: "Comment ?" }] } as any, 150).includes("150 personnes (population ciblée : personnes de 12 à 17 ans)"));
  assert.ok(jeunes.cas.panel_cible?.avertissement === AVERTISSEMENT_FIABILITE && jeunes.panel.hypotheses.includes(AVERTISSEMENT_FIABILITE), "limite de fiabilité absente");
  assert.ok(!userPersona(sans.cas, generatePanel(sans.panel, 48, 7).skeletons[0], { angles: [] } as any).includes("moins de 18 ans :"), "profil par défaut modifié");

  const femmesEtr = construireCas("t", { ...base, ciblage: { sexe: "femmes", nationalite: "etrangers", age_min: 65 } }, terr, terr, 7);
  assert.equal(femmesEtr.panel.population_16_plus.valeur, 15);
  const skF = generatePanel(femmesEtr.panel, 48, 7).skeletons;
  assert.ok(skF.every((x) => x.sexe === "femme" && x.nationalite === "etrangere" && x.age >= 65), "critères de sexe, nationalité ou âge non respectés");
  assert.ok(femmesEtr.panel.hypotheses.some((h) => h.includes("15 personnes, moins que les 48")), "petite population non signalée");

  const com = construireCas("t", { ...base, ciblage: { communaute: { nom: "  Communauté   test ", taille: 120 } } }, terr, terr, 7);
  assert.equal(com.panel.population_16_plus.valeur, 120, "la taille déclarée doit être la population représentée");
  assert.ok(com.cas.panel_cible?.provenance[0].includes("estimation déclarée par Commune de Testville"), "provenance de la taille");
  assert.ok(com.cas.panel_cible?.provenance[1].includes("OFS, STATPOP 2025"), "provenance de la structure");
  assert.ok(Math.abs(generatePanel(com.panel, 48, 7).skeletons.reduce((a, x) => a + x.poids, 0) - 120) < 2, "poids d'une communauté");
  assert.ok(userPersona(com.cas, generatePanel(com.panel, 48, 7).skeletons[0], { angles: [] } as any).includes("communauté « Communauté test ». C'est une part de qui tu es, pas tout"), "appartenance absente ou réductrice");
  assert.throws(() => construireCas("t", { ...base, ciblage: { communaute: { nom: "x", taille: p16 + 1 } } }, terr, terr, 7), /dépasse/);
  assert.throws(() => construireCas("t", { ...base, ciblage: { age_min: 13 } } as any, terr, terr, 7), /non proposé/);
  assert.throws(() => construireCas("t", { ...base, ciblage: { age_min: 12 } } as any, { ...terr, panel: spec }, terr, 7), /pas disponible/);
  // Groupes déclarés : le ciblage ne s'applique pas.
  const grp = construireCas("g", { organisation: { type: "ecole", nom: "École" }, groupes: [{ nom: "Élèves", effectif: 30, age_min: 12, age_max: 15 }], demarche, ciblage: { sexe: "femmes" } }, null, terr, 7);
  assert.equal(grp.cas.panel_cible, undefined);
}

// Quartiers (data/quartiers_ch.json) : panels cohérents, agriculteurs de la ville, ciblage possible par l'organisation,
// et tournures du quartier dans les messages.
{
  const villes = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "quartiers_ch.json"), "utf8")).villes;
  const communes = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "communes_ch.json"), "utf8")).communes;
  assert.ok(villes["5586"] && Object.keys(villes["5586"].quartiers).length === 18, "quartiers de Lausanne manquants");
  // Villes dont la statistique publie les quartiers (02.12.2026) : Zurich, Genève et ses villes, Bâle, Berne, Saint-Gall,
  // Winterthur, Lucerne, Bienne, Lugano.
  for (const num of ["261", "6621", "6643", "2701", "351", "3203", "230", "1061", "371", "5192"]) assert.ok(Object.keys(villes[num]?.quartiers ?? {}).length >= 5, `quartiers manquants pour la commune ${num}`);
  for (const v of Object.values<any>(villes))
    for (const q of Object.values<any>(v.quartiers)) {
      const somme = q.panel.tranches_age.reduce((s: number, t: any) => s + t.part, 0);
      assert.ok(Math.abs(somme - 1) < 0.002, `${q.nom} : tranches d'âge qui ne somment pas à 1 (${somme})`);
      assert.ok(q.panel.tranches_age.every((t: any) => t.part_etrangers >= 0 && t.part_etrangers <= 1), `${q.nom} : part d'étrangers hors bornes`);
      assert.deepEqual(q.panel.agriculteurs.part_16_plus, communes[v.num].panel.agriculteurs.part_16_plus, `${q.nom} : agriculteurs autres que ceux de la ville`);
      assert.ok(q.sources.length > 0 && q.sources.every((s: any) => /^https:\/\//.test(s.url)), `${q.nom} : sources manquantes`);
      assert.ok(q.panel.hypotheses.some((h: string) => h.startsWith("Sensibilité politique")), `${q.nom} : vote de la ville non déclaré`);
      const st = q.panel.structure_ages;
      assert.ok(st?.citation && st.tranches.length === 9, `${q.nom} : effectifs du panel ciblé manquants`);
      const n16 = st.tranches.filter((t: any) => t.min >= 16).reduce((s: number, t: any) => s + t.suisses[0] + t.suisses[1] + t.etrangers[0] + t.etrangers[1], 0);
      assert.ok(Math.abs(n16 - q.panel.population_16_plus.valeur) <= 10, `${q.nom} : effectifs du ciblage (${n16}) loin de la population de 16 ans et plus (${q.panel.population_16_plus.valeur})`);
    }
  const q = villes["5586"].quartiers["11"];
  const src: SourceTerritoire = { panel: q.panel, cible: { nom: q.nom, canton: q.canton, pays: "CH", description: q.description, ville: q.ville }, contexte_factuel: q.contexte_factuel, sources: q.sources };
  const demarcheBio = { enjeu: "Développer l'agriculture bio et les vergers du quartier.", objectif: "Plus de vergers bio.", formulation: "Comment cultiver ensemble des vergers bio dans le quartier ?", formats: ["avis_en_ligne"], horizon_mois: 12 };
  const territoireQ = { niveau: "quartier" as const, commune_num: 5586, quartier: "11" };
  const { cas, panel } = construireCas("t-qrt", { organisation: { type: "commune", nom: "Ville de Lausanne" }, territoire: territoireQ, demarche: demarcheBio }, src, src, 7);
  assert.equal(cas.cible.type, "quartier");
  assert.equal(cas.cible.ville, "Lausanne");
  assert.equal(panel.agriculteurs.surechantillon, 8, "même règle agricole que pour la commune");
  const skq = generatePanel(panel, cas.panel.N, 7);
  assert.equal(skq.skeletons.length, 48);
  assert.ok(skq.hypotheses.some((h) => h.includes("dans toute la ville")) && skq.hypotheses.some((h) => h.startsWith("Composition des ménages et lieux de vie dans le quartier")), "hypothèses du quartier");
  assert.ok(generatePanel(spec, 48, 7).hypotheses.some((h) => h.startsWith("Composition des ménages et lieux de vie dans la commune")), "hypothèses des communes modifiées");
  const vit = adapter(`Tu vis à ${cas.cible.nom} (${cas.cible.canton}). ${cas.cible.description}`, cas);
  assert.ok(vit.startsWith("Tu vis dans le quartier Chailly / Rovéréaz, à Lausanne (VD)."), "tournure du quartier absente : " + vit.slice(0, 80));
  // L'organisation oriente le panel du quartier : mineurs, étrangères, communauté déclarée.
  const demarcheQ = { enjeu: "Les rues du quartier sont peu sûres pour les enfants qui vont à l'école à pied.", objectif: "Apaiser la circulation.", formulation: "Comment rendre ensemble le chemin de l'école plus sûr ?", formats: ["avis_en_ligne"], horizon_mois: 12 };
  const cibleQ = (ciblage: any) => construireCas("t-qrt-c", { organisation: { type: "commune", nom: "Ville de Lausanne" }, territoire: territoireQ, demarche: demarcheQ, ciblage }, src, src, 7);
  const jeunes = cibleQ({ age_min: 12, age_max: 17 });
  const skj = generatePanel(jeunes.panel, jeunes.cas.panel.N, 7).skeletons;
  assert.ok(skj.length === 48 && skj.every((s) => s.age >= 12 && s.age <= 17 && !s.electeur), "panel de mineurs du quartier");
  assert.ok(jeunes.cas.panel_cible?.provenance[0].includes("(statistique de la Ville de Lausanne à fin 2025, croisements estimés, résidents du quartier Chailly / Rovéréaz (Lausanne))"), "source du ciblage du quartier : " + jeunes.cas.panel_cible?.provenance[0]);
  const etrangeres = cibleQ({ nationalite: "etrangers", sexe: "femmes" });
  assert.ok(generatePanel(etrangeres.panel, 48, 7).skeletons.every((s) => s.sexe === "femme" && s.nationalite === "etrangere"), "panel de femmes étrangères du quartier");
  const lgbt = cibleQ({ communaute: { nom: "LGBT", taille: 400 } });
  assert.equal(lgbt.panel.population_16_plus.valeur, 400);
}

// Vocabulaire remis au client : jamais « persona » ni « sondage » dans le rapport, accords compris.
{
  assert.equal(vocabulaireClient("Le persona l'infère de son profil, comme 8 personas fictifs et aucun persona."), "L'habitant simulé l'infère de son profil, comme 8 habitants simulés fictifs et aucun habitant simulé.");
  assert.equal(vocabulaireClient("Chaque persona du panel, ce persona et du persona au persona.", "membres"), "Chaque membre simulé du panel, ce membre simulé et du membre simulé au membre simulé.");
  assert.equal(vocabulaireClient("Un taux plausible pour un sondage communal ; Sondages et personnalité."), "Un taux plausible pour un questionnaire communal ; Questionnaires et personnalité.");
}

// OpenAI (API Responses) : avec le format JSON, le mot « json » doit figurer dans les messages d'entrée, pas seulement
// dans les consignes (erreur 400 constatée le 02.12.2026). Chaque consigne système le contient et part en message « developer ».
{
  const { appelOpenAI } = await import("./appels.js");
  const vrai = globalThis.fetch;
  let corps: any = null;
  globalThis.fetch = (async (_url: string, init: any) => {
    corps = JSON.parse(init.body);
    return new Response(JSON.stringify({ status: "completed", model: "gpt-essai", output: [{ type: "message", content: [{ type: "output_text", text: "{}" }] }], usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200 });
  }) as any;
  try {
    await appelOpenAI("cle-essai", { opus: "gpt-essai", sonnet: "gpt-essai", haiku: "gpt-essai" }, "haiku", { step: "personas", item: "p01", model: "haiku", attempt: 1, system: SYSTEM_OF.personas, user: "Ton profil : 40 ans.", response_path: "" });
  } finally {
    globalThis.fetch = vrai;
  }
  assert.equal(corps.text.format.type, "json_object");
  assert.equal(corps.instructions, undefined);
  assert.ok(Array.isArray(corps.input) && corps.input.some((m: any) => /json/i.test(m.content)), "le mot json manque dans les messages envoyés à OpenAI");
  for (const [etape, sys] of Object.entries(SYSTEM_OF)) assert.ok(/json/i.test(sys), `consigne sans le mot JSON : ${etape}`);
}

// « En bref » : deux synthèses réelles du 02.12.2026 servent de références. Celle de Mistral (trois phrases génériques) est
// renvoyée au modèle ; celle de Claude (Genève, angle 3 à 87 %) passe ; la synthèse de secours passe toujours.
{
  const ctx = { reco: 3, formulation: "Comment pourrions-nous ensemble créer à Lausanne un lieu où chacun se sent en sécurité ?", soutien: 71, opposition: 9, decideur: { id: 1, soutien: 74, opposition: 8 }, frein: { frein: "Peur d'être exposé devant les autres.", levier: "Des formats discrets, sans prise de parole obligée." }, participation: { format: "avis en ligne", participants: 280, bas: 140, haut: 560 }, reserve: "Aucune votation passée ne sert de contrôle." };
  const mistral = "L'angle 3 est recommandé pour son potentiel à activer les co-porteurs sans imposer de décision. Les angles témoins confirment la non-complaisance du panel. La mobilisation dépendra des relais personnels.";
  const refus = A.checkEnBref(mistral, ctx);
  assert.equal(refus.length, 1, "« En bref » générique accepté");
  assert.ok(refus[0].startsWith(A.MESSAGE_EN_BREF) && refus[0].includes("71 %") && refus[0].includes("caractères"), refus[0]);
  const claude = "Le dossier recommande l'angle 3 (où les enfants et les jeunes aimeraient jouer et rester dehors quand il fait chaud), avec réserves. Soutien simulé de 87 %, opposition de 5 %. Mais les angles 1 à 4 ne se distinguent pas sur le soutien (83 % à 89 %, intervalles qui se chevauchent). Le choix repose donc sur le public visé et l'aspiration, pas sur les scores d'activation. Participation estimée pour l'angle 3 : 281 réponses en ligne, 36 en atelier, 78 en parcours à distance.";
  assert.deepEqual(A.checkEnBref(claude, { ...ctx, soutien: 87, opposition: 5 }), [], "bonne synthèse refusée");
  assert.ok(A.checkEnBref(claude, { ...ctx, reco: 2, soutien: 87 }).some((e) => e.includes("angle 2")), "angle recommandé non contrôlé");
  const secours = A.enBrefDeSecours(ctx);
  assert.deepEqual(A.checkEnBref(secours, ctx), [], "synthèse de secours refusée : " + secours);
  assert.ok(secours.length <= 900 && !/\s[—–]\s|\s-\s/.test(secours), "synthèse de secours trop longue ou avec tiret séparateur");
}

// Services compatibles (Kimi) : au premier 429, les appels passent un par un et sont retentés ; les autres erreurs remontent.
{
  const { limiteurCompatible } = await import("./appels.js");
  let enCours = 0;
  let refus = 0;
  const lim = limiteurCompatible(async (r) => {
    enCours++;
    try {
      if (enCours > 1) {
        refus++;
        throw Object.assign(new Error("Erreur 429 du service : Concurrency rate limit, limit: 1"), { status: 429 });
      }
      await new Promise((ok) => setTimeout(ok, 2));
      return { texte: r.item, tokens_entree: 0, tokens_sortie: 0, modele: "essai" };
    } finally {
      enCours--;
    }
  }, async () => {});
  const req = (item: string) => ({ step: "personas", item, model: "haiku", attempt: 1, system: "JSON", user: item, response_path: "" }) as any;
  const sorties = await Promise.all(["a", "b", "c", "d", "e", "f"].map((x) => lim(req(x))));
  assert.deepEqual(sorties.map((x) => x.texte), ["a", "b", "c", "d", "e", "f"], "appels perdus par le limiteur");
  assert.ok(refus > 0 && refus <= 5, "refus 429 inattendus");
  const lim2 = limiteurCompatible(async () => { throw Object.assign(new Error("Erreur 401"), { status: 401 }); }, async () => {});
  await assert.rejects(lim2(req("x")), /401/, "une erreur autre que 429 doit remonter");
}

// Kimi K3 réfléchit au maximum par défaut : RegenVox fixe la réflexion (courte pour les habitants, poussée pour les
// analyses), et seulement pour les modèles K3, les autres services ne connaissent pas ce réglage.
{
  const { reflexionKimi } = await import("./appels.js");
  assert.equal(reflexionKimi("kimi-k3", "haiku"), "low");
  assert.equal(reflexionKimi("kimi-k3.1-pro", "opus"), "high");
  assert.equal(reflexionKimi("kimi-k3.1-pro-highspeed", "sonnet"), "high");
  for (const m of ["deepseek-v4-pro", "qwen3-max", "kimi-k2.6", "glm-5"]) assert.equal(reflexionKimi(m, "haiku"), undefined, `réglage de réflexion envoyé à ${m}`);
}

console.log("selftest OK", { soutien: met.soutien, coporteurs: met.coporteurs, participation: met.participation });
