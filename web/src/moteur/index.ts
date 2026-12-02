// Interface du moteur RegenVox. Le moteur tourne dans le navigateur de l'utilisateur :
// la clé API part uniquement vers le fournisseur choisi, les projets restent sur l'appareil.
// Sans clé personnelle (« gratuit » : test standard offert ; « regenvox » : abonnement), les appels passent par le
// relais de Régénère Plus et sa clé Anthropic.

export type Fournisseur = "anthropic" | "mistral" | "openai" | "autre" | "regenvox" | "gratuit";
// adresse et modeles : seulement pour « autre » (service compatible OpenAI choisi par l'utilisateur).
// Pour « regenvox », cle est le code d'abonnement ; pour « gratuit », elle est vide.
export interface CleApi { fournisseur: Fournisseur; cle: string; adresse?: string; modeles?: { rapide: string; analyse: string } }
export interface Groupe { nom: string; effectif: number; age_min: number; age_max: number }
export type TypeOrganisation = "commune" | "administration" | "ecole" | "entreprise" | "ong";
export interface Territoire { niveau: "commune" | "canton" | "suisse" | "quartier"; commune_num?: number; canton?: string; quartier?: string } // canton = sigle, ex. "VD" ; quartier : identifiant dans data/quartiers_ch.json, avec commune_num de sa ville
// Panel ciblé (territoire seulement, voir src/ciblage.ts) : tranche d'âge (mineurs dès 12 ans), nationalité, sexe,
// communauté sans chiffre public dont l'organisation déclare la taille. Absent : 16 ans et plus, sans filtre.
export interface Ciblage { age_min?: number; age_max?: number; nationalite?: "suisses" | "etrangers"; sexe?: "femmes" | "hommes"; communaute?: { nom: string; taille: number } }
export interface ParametresTest {
  langue: "fr" | "en";
  organisation: { type: TypeOrganisation; nom: string };
  territoire?: Territoire;   // commune, administration, ong (si territoire)
  groupes?: Groupe[];        // ecole, entreprise, ong (si membres)
  demarche: { enjeu: string; objectif: string; formulation: string; formats: string[]; horizon_mois: number };
  profondeur?: "standard" | "approfondi"; // approfondi : abonnement seulement (panel de 96, 5 ou 6 formulations)
  ciblage?: Ciblage;         // territoire seulement
}
export interface Abonnement { nom: string; approfondi: boolean; periode: "mois" | "total"; plafond_usd: number; restant_usd: number; expire: string }
export interface OffreGratuite { restant_reseau: number; budget_ok: boolean }
export type EtatEtape = "a_faire" | "en_cours" | "fait" | "erreur";
// faits, total et depuis : avancement de l'étape en cours, pendant la simulation seulement (ni gardés à l'import ni affichés ensuite).
export interface Etape { cle: string; libelle: string; etat: EtatEtape; faits?: number; total?: number; depuis?: string }
export type { LienDecidim } from "../../../src/decidim";
import type { LienDecidim, FormulationExport } from "../../../src/decidim";
import type { EstimationParticipants } from "../../../src/niveau";
// Ce que la page du rapport relit d'une simulation terminée, sans appel à l'IA.
export interface DonneesSimulation { formulations: FormulationExport[]; recommandee: number | null; estimation: EstimationParticipants | null }
export interface Projet {
  version: 1;
  id: string;
  cree_le: string;
  parametres: ParametresTest;
  etat: "en_cours" | "termine" | "erreur" | "interrompu";
  etapes: Etape[];
  erreur?: string;
  rapport_html?: string;
  fichiers: Record<string, string>; // état interne du moteur, opaque pour l'interface, à sauvegarder tel quel
  usage?: { tokens_entree: number; tokens_sortie: number };
  decidim?: LienDecidim; // démarche Decidim liée (importée, ou liée depuis le rapport) et dernière participation réelle lue
}
export interface Moteur {
  creer(p: ParametresTest): Projet; // projet initial, étapes à faire, rien n'est lancé
  executer(projet: Projet, cle: CleApi, suivi: (p: Projet) => void, signal?: AbortSignal): Promise<Projet>; // lance ou reprend ; appelle suivi à chaque changement
  verifierCle(cle: CleApi): Promise<{ ok: boolean; message?: string; modeles?: string[]; abonnement?: Abonnement; gratuit?: OffreGratuite }>; // modeles : pour « autre » ; abonnement : pour « regenvox » ; gratuit : offre ouverte et tests restants
  rendreRapport?(projet: Projet): string | null; // rapport d'un test terminé remis en page avec la version actuelle, sans appel à l'IA
  extraire?(projet: Projet): DonneesSimulation | null; // formulations et estimation d'une simulation terminée, sans appel à l'IA
  effectifCible?(t: Territoire, c: Ciblage): Promise<number | null>; // personnes qui correspondent aux critères selon l'OFS (sans la communauté) ; null si le territoire n'a pas ces effectifs
}

import { moteurMaquette } from "./maquette";
import { moteurReel } from "./reel";

// La maquette n'est active qu'en développement ET avec VITE_MAQUETTE=1.
// Dans le build de production, import.meta.env.DEV vaut false : la maquette est retirée du paquet.
export const MAQUETTE: boolean = import.meta.env.DEV && import.meta.env.VITE_MAQUETTE === "1";

export const moteur: Moteur = MAQUETTE ? moteurMaquette : moteurReel;
