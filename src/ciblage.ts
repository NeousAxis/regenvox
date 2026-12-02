// Panel ciblé : une partie de la population d'un territoire (tranche d'âge, mineurs compris, nationalité, sexe),
// ou une communauté sans chiffre public dont l'organisation déclare la taille (demande de Cyril du 01.12.2026).
// Effectifs et structure par âge, nationalité et sexe : OFS STATPOP 2025 (champ structure_ages de data/communes_ch.json).
// Rien n'est inventé : ce qui n'est pas publié est déclaré par l'organisation ou annoncé comme hypothèse.
// Les mesures de la page Fiabilité portent sur des panels de 16 ans et plus non filtrés : un panel ciblé n'en relève pas.
import type { PanelSpec } from "./demographe.js";

export interface Ciblage {
  age_min?: number; // borne basse d'une tranche de structure_ages ; absente : 16 ans, comme le panel par défaut
  age_max?: number; // borne haute d'une tranche ; absente : sans limite
  nationalite?: "suisses" | "etrangers"; // absente : toutes
  sexe?: "femmes" | "hommes"; // absent : tous
  communaute?: { nom: string; taille: number }; // taille déclarée par l'organisation, dans la population ciblée
}

// Effectifs [hommes, femmes] d'une tranche d'âge, par nationalité.
export interface TrancheStructure { tranche: string; min: number; max: number; suisses: [number, number]; etrangers: [number, number] }
// citation : source courte à citer quand les effectifs ne viennent pas de l'OFS seul (quartier : statistique de la ville,
// croisements parfois estimés) ; absente, les textes citent « OFS, STATPOP 2025 ».
export interface StructureAges { source: string; citation?: string; tranches: TrancheStructure[] }

// Ce que le cas garde du ciblage, pour les messages des agents et le rapport.
export interface PanelCible {
  libelle: string; // « femmes de 12 à 17 ans, de nationalité étrangère »
  effectif: number; // population représentée par le panel
  effectif_ofs: number; // personnes qui correspondent aux critères selon l'OFS
  mineurs: boolean;
  communaute?: { nom: string; taille: number };
  provenance: string[]; // d'où vient chaque chiffre
  avertissement: string;
}

// Bornes proposées : celles des tranches de data/communes_ch.json (scripts/build_communes_ch.py, STRUCTURE).
export const AGES_MIN = [12, 16, 18, 25, 35, 45, 55, 65, 75];
export const AGES_MAX = [15, 17, 24, 34, 44, 54, 64, 74];
export const AGE_DEFAUT = 16;
export const TAILLE_NOM_COMMUNAUTE = 80;
const PLAFOND_AGRICOLE = 0.8;

export const AVERTISSEMENT_FIABILITE =
  "Panel ciblé : les mesures de fiabilité de RegenVox (page Fiabilité) ont été faites sur des panels de 16 ans et plus, sans filtre. Elles ne couvrent pas ce panel ciblé : lisez ses résultats avec plus de prudence.";

const nf = (x: number) => x.toLocaleString("fr-CH");
const nettoie = (s: string) => s.trim().replace(/\s+/g, " ");

// Garde seulement les critères qui filtrent vraiment ; null si le panel reste celui par défaut.
export function normaliserCiblage(c?: Ciblage | null): Ciblage | null {
  if (!c) return null;
  const n: Ciblage = {};
  if (c.age_min != null && c.age_min !== AGE_DEFAUT) n.age_min = c.age_min;
  if (c.age_max != null) n.age_max = c.age_max;
  if (n.age_max != null && n.age_min == null) n.age_min = AGE_DEFAUT;
  if (c.nationalite === "suisses" || c.nationalite === "etrangers") n.nationalite = c.nationalite;
  if (c.sexe === "femmes" || c.sexe === "hommes") n.sexe = c.sexe;
  if (c.communaute && nettoie(c.communaute.nom)) n.communaute = { nom: nettoie(c.communaute.nom).slice(0, TAILLE_NOM_COMMUNAUTE), taille: c.communaute.taille };
  return Object.keys(n).length ? n : null;
}

function bornes(c: Ciblage) {
  const min = c.age_min ?? AGE_DEFAUT;
  const max = c.age_max;
  if (!AGES_MIN.includes(min)) throw new Error(`Âge minimal non proposé : ${min} ans.`);
  if (max != null && (!AGES_MAX.includes(max) || max < min)) throw new Error(`Tranche d'âge invalide : ${min} à ${max} ans.`);
  return { min, max: max ?? Infinity };
}

function ages(c: Ciblage) {
  const { min, max } = bornes(c);
  return max === Infinity ? `${min} ans et plus` : `${min} à ${max} ans`;
}

// Libellé de la population ciblée, sans la communauté : « femmes de 12 à 17 ans, de nationalité étrangère ».
function libelleStructure(c: Ciblage) {
  const qui = c.sexe === "femmes" ? "femmes" : c.sexe === "hommes" ? "hommes" : "personnes";
  return `${qui} de ${ages(c)}${c.nationalite ? `, de nationalité ${c.nationalite === "suisses" ? "suisse" : "étrangère"}` : ""}`;
}

export function libelleCiblage(c: Ciblage): string {
  return c.communaute ? `membres de la communauté « ${nettoie(c.communaute.nom)} » (${libelleStructure(c)})` : libelleStructure(c);
}

// Effectifs OFS par tranche retenue : total, étrangers et femmes, selon les critères.
function decompte(s: StructureAges, c: Ciblage) {
  const { min, max } = bornes(c);
  const sexes = c.sexe === "femmes" ? [1] : c.sexe === "hommes" ? [0] : [0, 1];
  const somme = (x: [number, number], garder: boolean) => (garder ? sexes.reduce((a, i) => a + x[i], 0) : 0);
  return s.tranches
    .filter((t) => t.min >= min && t.max <= max)
    .map((t) => {
      const ch = somme(t.suisses, c.nationalite !== "etrangers");
      const et = somme(t.etrangers, c.nationalite !== "suisses");
      const femmes = (c.nationalite !== "etrangers" && sexes.includes(1) ? t.suisses[1] : 0) + (c.nationalite !== "suisses" && sexes.includes(1) ? t.etrangers[1] : 0);
      return { t, n: ch + et, et, femmes };
    });
}

// Nombre de personnes qui correspondent aux critères (sans la communauté), d'après l'OFS.
export function effectifCible(s: StructureAges, c: Ciblage): number {
  return decompte(s, c).reduce((a, x) => a + x.n, 0);
}

// « résidents de Echallens au 31.12.2025 », tiré de l'univers du panel par défaut.
const residents = (base: PanelSpec) => base.univers.replace(/ âgés de 16 ans et plus \((.+)\)$/, " au $1").replace(/ âgés de 16 ans et plus/, "");

export function panelCible(base: PanelSpec & { structure_ages?: StructureAges }, c: Ciblage, ctx: { N: number; organisation: string }): { panel: PanelSpec; info: PanelCible; contexte: string } {
  const s = base.structure_ages;
  if (!s?.tranches?.length) throw new Error("Le ciblage du panel n'est pas disponible pour ce territoire : les effectifs par âge, nationalité et sexe manquent.");
  const lignes = decompte(s, c);
  const total = lignes.reduce((a, x) => a + x.n, 0);
  const ou = residents(base);
  const libelle = libelleCiblage(c);
  const cite = s.citation ?? "OFS, STATPOP 2025";
  if (total === 0) throw new Error(`${s.citation ? "D'après la statistique du quartier" : "Selon l'OFS"}, aucune personne ne correspond à ce ciblage (${libelleStructure(c)}) parmi les ${ou} : élargissez les critères.`);
  const com = c.communaute;
  if (com && !(Number.isInteger(com.taille) && com.taille >= 1)) throw new Error("La taille de la communauté doit être un nombre entier d'au moins 1 personne.");
  if (com && com.taille > total)
    throw new Error(`La taille déclarée de la communauté (${nf(com.taille)} personnes) dépasse le nombre de ${libelleStructure(c)} parmi les ${ou} ${s.citation ? "d'après la statistique du quartier" : "selon l'OFS"} (${nf(total)}).`);
  const P = com ? com.taille : total;
  const amin = Math.min(...lignes.map((x) => x.t.min));
  const amax = Math.max(...lignes.map((x) => x.t.max));
  const mineurs = amin < 18;

  // Agriculteurs : emplois agricoles du territoire ramenés aux critères, sans donnée par âge (âges supposés répartis de 20
  // à 70 ans, comme dans le panel par défaut) ; parts d'hommes et de Suisses de ces emplois (OFS, relevé agricole).
  const ag = base.agriculteurs;
  const lo = Math.max(ag.age_min, amin);
  const hi = Math.min(ag.age_max, amax);
  const fAge = hi >= lo ? (hi - lo + 1) / (ag.age_max - ag.age_min + 1) : 0;
  const fSexe = c.sexe === "femmes" ? 1 - ag.part_hommes : c.sexe === "hommes" ? ag.part_hommes : 1;
  const fNat = c.nationalite === "suisses" ? ag.part_suisses : c.nationalite === "etrangers" ? 1 - ag.part_suisses : 1;
  // Les emplois agricoles comptent aussi des personnes qui habitent ailleurs : dans une très petite commune, ils peuvent
  // dépasser la population ciblée. Plafond : 80 % des personnes ciblées d'âge agricole (proche du maximum des panels par défaut).
  const nAgeAgri = lignes.reduce((a, { t, n }) => a + (n * Math.max(0, Math.min(t.max, hi) - Math.max(t.min, lo) + 1)) / (t.max - t.min + 1), 0);
  const brut = (ag.part_16_plus * base.population_16_plus.valeur * fAge * fSexe * fNat) / total;
  const plafond = (PLAFOND_AGRICOLE * nAgeAgri) / total;
  const partAgri = Math.min(brut, plafond);
  const agriculteurs = partAgri > 0
    ? { ...ag, part_16_plus: partAgri, surechantillon: Math.round(partAgri * ctx.N), age_min: lo, age_max: hi, part_hommes: c.sexe === "femmes" ? 0 : c.sexe === "hommes" ? 1 : ag.part_hommes, part_suisses: c.nationalite === "suisses" ? 1 : c.nationalite === "etrangers" ? 0 : ag.part_suisses, source: `${ag.source} ; ramenés à la population ciblée` }
    : { ...ag, part_16_plus: 0, surechantillon: 0 };

  const sansCom = libelleStructure(c);
  // Ce qui vient de tout le territoire : le vote (électeurs suisses de 18 ans et plus), les activités des 20 à 64 ans, les lieux de vie.
  const repris = [
    ...(amax >= 18 && c.nationalite !== "etrangers" ? ["sensibilité politique"] : []),
    ...(amax >= 25 && amin <= 64 ? ["activités professionnelles"] : []),
    "lieux de vie",
  ];
  const appliques = repris.length === 1 ? repris[0] : `${repris.slice(0, -1).join(", ")} et ${repris[repris.length - 1]}`;
  const provenance = [
    com
      ? `Taille de la population représentée : ${nf(P)} personnes, estimation déclarée par ${ctx.organisation} (aucune statistique publique sur cette communauté).`
      : `Effectif de la population ciblée : ${nf(total)} personnes (${cite}, ${ou}).`,
    com
      ? `Répartition par âge, nationalité et sexe : celle des ${sansCom} parmi les ${ou} (${cite}), faute de donnée propre à la communauté.`
      : `Répartition par âge, nationalité et sexe : ${cite}.`,
    `${appliques.charAt(0).toUpperCase()}${appliques.slice(1)} : ceux de l'ensemble du territoire, appliqués à cette population faute de donnée propre (hypothèse).`,
  ];
  const hypotheses = [
    `Panel ciblé : ${libelle}.`,
    ...provenance,
    ...(mineurs ? ["Habitants simulés de moins de 18 ans : élèves ou en formation, vivant chez leurs parents ou l'un d'eux, sans droit de vote ni sensibilité politique attribuée (règle du panel, pas une statistique)."] : []),
    ...(com ? [`Les habitants simulés appartiennent à la communauté « ${com.nom} » sans y être réduits : leur avis dépend aussi de leur âge, de leur activité, de leur famille et de leurs convictions.`] : []),
    ...(partAgri > 0 ? [`Agriculteurs : emplois agricoles du territoire ramenés à la population ciblée, en supposant leurs âges répartis de ${ag.age_min} à ${ag.age_max} ans et en appliquant les parts d'hommes et de Suisses de ces emplois (hypothèse).`] : []),
    ...(brut > plafond ? [`Les emplois agricoles du territoire dépassent ce que la population ciblée peut compter d'agriculteurs (une partie habite ailleurs) : leur part est plafonnée à ${PLAFOND_AGRICOLE * 100} % des personnes ciblées de ${lo} à ${hi} ans (règle du panel, pas une statistique).`] : []),
    ...(P < ctx.N ? [`La population représentée compte ${nf(P)} personnes, moins que les ${ctx.N} habitants simulés : chaque personne réelle compte pour plusieurs habitants simulés, ce qui n'ajoute aucune diversité réelle.`] : []),
    AVERTISSEMENT_FIABILITE,
  ];
  const { structure_ages: _s, ...reste } = base;
  const panel: PanelSpec = {
    ...reste,
    univers: `${ou}, population ciblée : ${libelle}`,
    population_16_plus: { valeur: P, source: com ? `estimation déclarée par ${ctx.organisation}` : `${s.source}, population ciblée` },
    tranches_age: lignes.map(({ t, n, et, femmes }) => ({ tranche: t.tranche, min: t.min, max: t.max, part: n / total, part_etrangers: n ? et / n : 0, part_femmes: n ? femmes / n : 0 })),
    source_age: s.source,
    part_etrangers: { valeur: lignes.reduce((a, x) => a + x.et, 0) / total, source: `${s.citation ?? "OFS STATPOP 2025"}, population ciblée` },
    part_femmes: { valeur: lignes.reduce((a, x) => a + x.femmes, 0) / total, source: `${s.citation ?? "OFS STATPOP 2025"}, population ciblée` },
    agriculteurs,
    hypotheses: [...base.hypotheses, ...hypotheses],
    ciblage: { libelle, population_territoire_16_plus: base.population_16_plus.valeur, mineurs },
  };
  const contexte = com
    ? `Population visée par la démarche parmi les ${ou} : ${libelle}, environ ${nf(P)} personnes selon l'estimation de ${ctx.organisation} (aucun chiffre public).`
    : `Population visée par la démarche parmi les ${ou} : ${libelle}, soit ${nf(total)} personnes (${cite}).`;
  return { panel, info: { libelle, effectif: P, effectif_ofs: total, mineurs, ...(com ? { communaute: com } : {}), provenance, avertissement: AVERTISSEMENT_FIABILITE }, contexte };
}
