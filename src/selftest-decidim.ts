// Tests du lien avec Decidim, sans réseau : adresses, texte, fichier d'import, contrôle des liens relus,
// requêtes adaptées à une plateforme qui refuse certains champs, section du rapport.
import assert from "node:assert/strict";
import {
  analyserAdresse,
  communeDepuisNom,
  couper,
  ErreurDecidim,
  fichierPropositions,
  joindreTitre,
  lireDemarche,
  lireParticipation,
  quartierDepuisPerimetre,
  sectionDecidim,
  texteSimple,
  titreProposition,
  validerLienDecidim,
  type LienDecidim,
} from "./decidim.js";

// Adresses
const p = analyserAdresse("https://participer.lausanne.ch/processes/contre-le-racisme?locale=fr");
assert.deepEqual(p, { instance: "https://participer.lausanne.ch", espace: "processes", slug: "contre-le-racisme", adresse: "https://participer.lausanne.ch/processes/contre-le-racisme" });
const pr = analyserAdresse(" https://participer.lausanne.ch/processes/budget-participatif-2023/f/173/proposals/458#commentaires ");
assert.equal(pr.composant, "173");
assert.equal(pr.proposition, "458");
assert.equal(pr.adresse, "https://participer.lausanne.ch/processes/budget-participatif-2023/f/173/proposals/458");
assert.equal(analyserAdresse("https://participer.lausanne.ch/processes/climat/f/12/").adresse, "https://participer.lausanne.ch/processes/climat");
assert.equal(analyserAdresse("https://exemple.ch/assemblies/conseil-des-jeunes").espace, "assemblies");
assert.equal(analyserAdresse("http://localhost:3000/processes/essai").instance, "http://localhost:3000");
for (const mauvaise of ["http://participer.lausanne.ch/processes/climat", "https://participer.lausanne.ch/", "javascript:alert(1)", "https://a:b@exemple.ch/processes/x", "pas une adresse", "https://exemple.ch/processesx/y"]) {
  assert.throws(() => analyserAdresse(mauvaise), (e: unknown) => e instanceof ErreurDecidim && e.code === "adresse", mauvaise);
}

// Contrat du lien profond utilisé par le module decidim-regenvox : ?decidim=<adresse encodée comme encodeURIComponent>.
const profond = new URL(`https://regenvox.xyz/nouveau?decidim=${encodeURIComponent("https://participer.lausanne.ch/processes/contre-le-racisme")}`);
assert.equal(analyserAdresse(profond.searchParams.get("decidim")!).slug, "contre-le-racisme");
// Liens exacts produits par le module decidim-regenvox (spec/lib/decidim/regenvox/deep_link_spec.rb), processus et proposition.
for (const [lienModule, attendu] of [
  ["https://regenvox.xyz/nouveau?decidim=https%3A%2F%2Fparticiper.lausanne.ch%2Fprocesses%2Fbudget-participatif-2026", "https://participer.lausanne.ch/processes/budget-participatif-2026"],
  ["https://regenvox.xyz/nouveau?decidim=https%3A%2F%2Fparticiper.lausanne.ch%2Fprocesses%2Fbudget-participatif-2026%2Ff%2F12%2Fproposals%2F345", "https://participer.lausanne.ch/processes/budget-participatif-2026/f/12/proposals/345"],
]) {
  const recu = new URL(lienModule).searchParams.get("decidim")!;
  assert.equal(recu, attendu);
  assert.equal(analyserAdresse(recu).adresse, attendu);
}
// Même adresse encodée par Ruby (ERB::Util.url_encode) : identique à encodeURIComponent pour une adresse.
assert.equal(new URL("https://regenvox.xyz/nouveau?decidim=https%3A%2F%2Fparticiper.lausanne.ch%2Fprocesses%2Fcontre-le-racisme").searchParams.get("decidim"), "https://participer.lausanne.ch/processes/contre-le-racisme");

// Texte
assert.equal(texteSimple("<p>Bonjour&nbsp;<b>Lausanne</b></p><p>Culture &amp;amp; loisirs &#8217;ici&#x2019;</p>"), "Bonjour Lausanne\nCulture & loisirs ’ici’");
assert.equal(texteSimple('<script>alert("x")</script>Texte'), "Texte");
assert.equal(texteSimple(null), "");
const long = "Première phrase assez longue pour compter. ".repeat(60);
const coupe = couper(long, 2000);
assert.ok(coupe.length <= 2000 && coupe.endsWith("."), "coupure à une fin de phrase");
assert.equal(joindreTitre("Quelles actions contre le racisme à Lausanne?", "Réinventons ensemble!"), "Quelles actions contre le racisme à Lausanne? Réinventons ensemble!");
assert.equal(joindreTitre("Espaces Frais", "Proposez vos bons plans fraicheur !"), "Espaces Frais : Proposez vos bons plans fraicheur !");
assert.equal(joindreTitre("Plan lumière", ""), "Plan lumière");

// Fichier d'import de propositions (colonnes title/<langue> et body/<langue> de decidim-proposals 0.27 à 0.30)
const formulations = [
  { id: 1, formulation: 'Comment rendre la place "plus fraîche" ; ensemble ?' },
  { id: 2, formulation: "Lausanne veut réduire de moitié les îlots de chaleur dans les quartiers d'ici 2030 : quels lieux, quels gestes et quelles règles proposez-vous pour y arriver, et qui devrait s'en charger avec vous dans votre rue ?" },
];
const csv = fichierPropositions(formulations, "fr", "csv");
const lignes = csv.trimEnd().split("\n");
assert.equal(lignes[0], "title/fr;body/fr");
assert.equal(lignes[1], '"Comment rendre la place ""plus fraîche"" ; ensemble ?";"Comment rendre la place ""plus fraîche"" ; ensemble ?"');
assert.equal(lignes.length, 3);
assert.ok(!csv.startsWith("﻿"), "pas de BOM (0.27 ne le retire pas)");
const titre2 = titreProposition(formulations[1].formulation);
assert.ok(titre2.length <= 150 && titre2.endsWith("…"), titre2);
const json = JSON.parse(fichierPropositions(formulations, "de", "json"));
// Le lecteur JSON de Decidim aplatit les clés imbriquées : { title: { de } } devient title/de.
const aplati = (o: Record<string, any>) => Object.fromEntries(Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? Object.entries(v).map(([s, x]) => [`${k}/${s}`, x]) : [[k, v]])));
assert.deepEqual(Object.keys(aplati(json[0])), ["title/de", "body/de"]);
assert.equal(json[1]["body"]["de"], formulations[1].formulation);
assert.throws(() => fichierPropositions(formulations, "fr;x", "csv"));

// Lien relu depuis un fichier : champs connus seulement, adresse contrôlée.
const lien: LienDecidim = {
  adresse: "https://participer.lausanne.ch/processes/contre-le-racisme",
  instance: "https://participer.lausanne.ch",
  espace: { type: "ParticipatoryProcess", id: "14", slug: "contre-le-racisme", titre: "Quelles actions contre le racisme à Lausanne?" },
  langues: ["fr", "de"],
  releve: { lu_le: "2026-12-01T10:00:00.000Z", calcule_le: "2023-03-22", debut: "2022-03-25", fin: "2023-03-31", mesures: { participants: 273, proposals: 4 }, source: "metrics" },
};
assert.deepEqual(validerLienDecidim(JSON.parse(JSON.stringify({ ...lien, intrus: "x" }))), lien);
assert.equal(validerLienDecidim({ ...lien, adresse: "javascript:alert(1)" }), undefined);
assert.equal(validerLienDecidim({ ...lien, espace: { ...lien.espace, id: "14 OR 1=1" } }), undefined);
assert.deepEqual(validerLienDecidim({ ...lien, releve: { ...lien.releve, mesures: { participants: -3, comments: "12", proposals: 4 } } })?.releve?.mesures, { proposals: 4 });

// Commune déduite du nom de la plateforme
const index = [
  { num: 5586, nom: "Lausanne", canton: "VD" },
  { num: 6621, nom: "Genève", canton: "GE" },
  { num: 5591, nom: "Renens (VD)", canton: "VD" },
  { num: 1, nom: "Bure", canton: "JU" },
];
assert.equal(communeDepuisNom("Lausanne participe : plateforme de la Ville de Lausanne", index)?.num, 5586);
assert.equal(communeDepuisNom("Ville de Genève", index)?.num, 6621);
assert.equal(communeDepuisNom("Renens participe", index)?.num, 5591);
assert.equal(communeDepuisNom("Genève et Lausanne ensemble", index), null);
assert.equal(communeDepuisNom("Canton de Vaud", index), null);

// Périmètre Decidim et quartiers statistiques
const quartiersLausanne = [{ id: "1", nom: "Centre" }, { id: "6", nom: "Sous-Gare / Ouchy" }, { id: "16", nom: "Bossons / Blécherette" }];
assert.equal(quartierDepuisPerimetre("Sous-Gare/Ouchy", quartiersLausanne)?.id, "6");
assert.equal(quartierDepuisPerimetre("Bossons/Blecherette", quartiersLausanne)?.id, "16");
assert.equal(quartierDepuisPerimetre("Ville entière", quartiersLausanne), null);
assert.equal(quartierDepuisPerimetre(null, quartiersLausanne), null);

// Requêtes adaptées : une plateforme sans introspection, sans « metrics », avec des noms traduits (comme Zurich).
const appels: string[] = [];
const faux = async (_url: string, init: RequestInit): Promise<Response> => {
  const { query } = JSON.parse(String(init.body));
  appels.push(query);
  const repondre = (corps: unknown) => new Response(JSON.stringify(corps), { status: 200, headers: { "Content-Type": "application/json" } });
  if (/\bmetrics\(/.test(query)) return repondre({ errors: [{ message: "Field 'metrics' doesn't exist on type 'Query'", extensions: { code: "undefinedField", fieldName: "metrics" } }] });
  if (/participatoryScope|purposeOfAction|target/.test(query)) {
    const champ = query.match(/participatoryScope|purposeOfAction|target/)![0];
    return repondre({ errors: [{ message: `Field '${champ}' doesn't exist on type 'ParticipatoryProcess'`, extensions: { code: "undefinedField", fieldName: champ } }] });
  }
  if (/organization \{ name \}/.test(query)) return repondre({ errors: [{ message: "Field must have selections (field 'name' returns TranslatedField but has no selections. Did you mean 'name { ... }'?)" }] });
  if (/organization/.test(query)) return repondre({ data: { organization: { name: { translations: [{ locale: "de", text: "«Mitwirken an Zürichs Zukunft»" }] } } } });
  if (/stats \{ key value \}/.test(query)) return repondre({ data: { e: { id: "5", startDate: "2024-03-02", endDate: "2027-12-31", stats: [{ key: "participants_count", value: 3 }, { key: "participatory_space_meetings_count", value: 2 }] } } });
  if (/participatoryProcess\(slug/.test(query))
    return repondre({ data: { e: { id: "5", slug: "klimaforumzuerich", title: { translations: [{ locale: "de", text: "Klimaforum Zürich" }] }, subtitle: { translations: [{ locale: "de", text: "Gemeinsam Netto Null 2040!" }] }, shortDescription: { translations: [{ locale: "de", text: "Die Stadt Zürich will bis 2040 klimaneutral werden." }] }, description: { translations: [{ locale: "de", text: "<p>Das Klimaforum ist eine Plattform.</p>" }] }, startDate: "2024-03-02", endDate: "2027-12-31" } } });
  return new Response("{}", { status: 500 });
};
const zh = await lireDemarche("https://mitwirken.stadt-zuerich.ch/processes/klimaforumzuerich", "fr", faux);
assert.equal(zh.commune_num, 261);
assert.equal(zh.organisation, "Stadt Zürich");
assert.deepEqual(zh.champs, { enjeu: "Das Klimaforum ist eine Plattform.", objectif: "Die Stadt Zürich will bis 2040 klimaneutral werden.", formulation: "Klimaforum Zürich : Gemeinsam Netto Null 2040!" });
assert.deepEqual(zh.lien.espace, { type: "ParticipatoryProcess", id: "5", slug: "klimaforumzuerich", titre: "Klimaforum Zürich" });
assert.equal(zh.perimetre, null);
const rz = await lireParticipation(zh.lien, faux);
assert.deepEqual(rz.mesures, { participants: 3, meetings: 2 });
assert.equal(rz.source, "stats");
assert.ok(appels.length <= 12, `requêtes : ${appels.length}`);

// Refus du navigateur (CORS) et plateforme injoignable, distingués par une requête « no-cors ».
const corsRefuse = async (_u: string, init: RequestInit) => {
  if (init.mode === "no-cors") return new Response(null, { status: 200 });
  throw new TypeError("Failed to fetch");
};
await assert.rejects(lireDemarche("https://exemple.ch/processes/x", "fr", corsRefuse), (e: unknown) => e instanceof ErreurDecidim && e.code === "cors");
const injoignable = async () => {
  throw new TypeError("Failed to fetch");
};
await assert.rejects(lireDemarche("https://exemple.ch/processes/x", "fr", injoignable), (e: unknown) => e instanceof ErreurDecidim && e.code === "reseau");
await assert.rejects(lireDemarche("https://exemple.ch/processes/x", "fr", async () => new Response("trop", { status: 429 })), (e: unknown) => e instanceof ErreurDecidim && e.code === "limite");

// Section du rapport : mesuré et simulé côte à côte, sans verdict.
const html = sectionDecidim(lien, { formats: [{ format: "avis_en_ligne", participants: 300, bas: 150, haut: 600 }, { format: "atelier_presentiel", participants: 40, bas: 20, haut: 80 }] }, "2022-01-10T09:00:00.000Z", new Date("2026-12-01"));
for (const attendu of ["Mesuré par Decidim", "Simulé par RegenVox avant la démarche", "estimé avant la démarche", "calcul quotidien", "273", "300", "150 à 600", "22.03.2023", "close le 31.03.2023", "Ce qui est mesuré", "Ce qui est simulé"]) assert.ok(html.includes(attendu), attendu);
assert.ok(!/sondage|\stest\s| [–—-] /i.test(html.replace(/<[^>]+>/g, " ")), "vocabulaire et tirets");
assert.ok(!html.includes("provisoires"), "démarche terminée");
assert.ok(!html.includes("réponses anonymes"), "pas de questionnaire dans ce relevé");
assert.ok(sectionDecidim({ ...lien, releve: { ...lien.releve!, mesures: { participants: 1, survey_answers: 570 } } }, null).includes("réponses anonymes comme une seule personne"));
const sansAvis = sectionDecidim({ ...lien, releve: { ...lien.releve!, fin: "2027-01-01", source: "stats" } }, { formats: [{ format: "atelier_presentiel", participants: 40, bas: 20, haut: 80 }] }, "2026-12-01T12:00:00.000Z", new Date("2026-12-01"));
assert.ok(sansAvis.includes("n'a pas estimé l'avis en ligne") && sansAvis.includes("provisoires"));
// Simulation faite après l'ouverture de la démarche : jamais « avant la démarche ».
assert.ok(!sansAvis.includes("avant la démarche") && sansAvis.includes("Simulé par RegenVox le 01.12.2026") && sansAvis.includes("après l'ouverture de la démarche"));
assert.ok(sansAvis.includes("statistiques affichées par la plateforme") && !sansAvis.includes("calcul quotidien"));
assert.equal(sectionDecidim({ ...lien, releve: undefined }, null), "");
assert.ok(sectionDecidim({ ...lien, espace: { ...lien.espace, titre: '<img src=x onerror="alert(1)">' } }, null).includes("&lt;img"), "titre échappé");

console.log("selftest decidim OK", { requetes_zurich: appels.length });
