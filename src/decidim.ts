// Lien avec Decidim : lire une démarche publiée sur une plateforme Decidim, relever la participation qu'elle mesure,
// et préparer les formulations comparées dans un fichier que l'administration importe comme propositions.
// Tout se passe dans le navigateur de la personne : la plateforme Decidim est lue directement par son API GraphQL
// publique, sans serveur de Régénère Plus entre les deux. Chaque plateforme a sa version et ses réglages : on lit
// son schéma au lieu de le supposer. Ce fichier n'utilise ni le DOM ni le disque, il est vérifié par selftest-decidim.

export type TypeEspace = "ParticipatoryProcess" | "Assembly";

// Démarche Decidim liée à une simulation. Gardée avec la simulation, sur l'appareil de la personne.
export interface LienDecidim {
  adresse: string; // adresse publique de la démarche (ou de la proposition) sur la plateforme
  instance: string; // origine de la plateforme, par exemple https://participer.lausanne.ch
  espace: { type: TypeEspace; id: string; slug: string; titre: string };
  proposition?: { id: string; titre: string };
  langues?: string[]; // langues présentes sur la plateforme, la première en principe celle par défaut
  releve?: ReleveDecidim; // dernière participation réelle lue
}

// Chiffres que Decidim calcule chaque jour pour un espace de participation (requête « metrics »).
export const MESURES = ["participants", "proposals", "accepted_proposals", "votes", "endorsements", "comments", "survey_answers", "debates", "meetings", "followers"] as const;
export type Mesure = (typeof MESURES)[number];

export interface ReleveDecidim {
  lu_le: string; // moment de la lecture (ISO)
  calcule_le: string | null; // jour du dernier calcul par Decidim (AAAA-MM-JJ)
  debut: string | null; // dates de la démarche (AAAA-MM-JJ)
  fin: string | null;
  mesures: Partial<Record<Mesure, number>>;
  source?: "metrics" | "stats" | "aucune"; // calcul quotidien de Decidim, statistiques affichées sur la page, ou rien
}

export type CodeErreur = "adresse" | "cors" | "reseau" | "limite" | "http" | "pas_decidim" | "introuvable";
export class ErreurDecidim extends Error {
  code: CodeErreur;
  constructor(code: CodeErreur, detail?: string) {
    super(detail ? `${code} : ${detail}` : code);
    this.name = "ErreurDecidim";
    this.code = code;
  }
}

// Plateformes vérifiées : la commune qu'elles servent (numéro OFS) et le nom de l'organisation à proposer.
export const INSTANCES_CONNUES: Record<string, { commune_num: number; organisation: string }> = {
  "participer.lausanne.ch": { commune_num: 5586, organisation: "Ville de Lausanne" }, // Decidim 0.29.7, vérifié le 01.12.2026
  "mitwirken.stadt-zuerich.ch": { commune_num: 261, organisation: "Stadt Zürich" }, // vérifié le 01.12.2026
};

const LONGUEUR_MAX = 2000;

// ---------- Adresse ----------

export interface AdresseDecidim {
  instance: string;
  espace: "processes" | "assemblies";
  slug: string;
  composant?: string;
  proposition?: string;
  adresse: string; // adresse nettoyée : espace, ou proposition
}

const hoteLocal = (h: string) => h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h.endsWith(".localhost");

// Adresse publique d'un processus participatif ou d'une assemblée, ou d'une proposition de l'un d'eux.
// https seulement (http accepté pour une plateforme de développement sur cet ordinateur).
export function analyserAdresse(texte: string): AdresseDecidim {
  let u: URL;
  try {
    u = new URL(texte.trim());
  } catch {
    throw new ErreurDecidim("adresse");
  }
  const sur = u.protocol === "https:" || (u.protocol === "http:" && hoteLocal(u.hostname));
  if (!sur || u.username || u.password) throw new ErreurDecidim("adresse");
  const m = u.pathname.match(/\/(processes|assemblies)\/([A-Za-z0-9][A-Za-z0-9_-]*)(?:\/f\/(\d+)(?:\/proposals\/(\d+))?)?(?:[/?#]|$)/);
  if (!m) throw new ErreurDecidim("adresse");
  const [, espace, slug, composant, proposition] = m;
  const base = `${u.origin}/${espace}/${slug}`;
  return {
    instance: u.origin,
    espace: espace as AdresseDecidim["espace"],
    slug,
    ...(proposition ? { composant, proposition } : {}),
    adresse: proposition ? `${base}/f/${composant}/proposals/${proposition}` : base,
  };
}

// ---------- Texte ----------

const ENTITES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", laquo: "«", raquo: "»", hellip: "…", ndash: "–", mdash: "—", eacute: "é", egrave: "è", agrave: "à", ccedil: "ç" };

const decoder = (t: string) =>
  t.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (tout, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : " ";
    }
    return ENTITES[e.toLowerCase()] ?? tout;
  });

// Texte brut d'un champ Decidim (souvent du HTML). Le résultat n'est jamais réinjecté comme HTML : il remplit des champs.
export function texteSimple(html: string | null | undefined): string {
  if (!html) return "";
  const sansBalises = html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]*>/g, " ");
  // Deux passes : certains textes de Decidim arrivent échappés deux fois (« &amp;amp; »).
  return decoder(decoder(sansBalises))
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n[\s]*/g, "\n")
    .trim();
}

// Coupe à la dernière fin de phrase avant la limite (ou au dernier espace), pour tenir dans un champ du formulaire.
export function couper(texte: string, max = LONGUEUR_MAX): string {
  if (texte.length <= max) return texte;
  const debut = texte.slice(0, max);
  const phrase = Math.max(debut.lastIndexOf(". "), debut.lastIndexOf("! "), debut.lastIndexOf("? "), debut.lastIndexOf("\n"));
  if (phrase > max * 0.5) return debut.slice(0, phrase + 1).trim();
  const espace = debut.lastIndexOf(" ");
  return (espace > max * 0.5 ? debut.slice(0, espace) : debut.slice(0, max - 1)).trim() + "…";
}

// ---------- API GraphQL ----------

type Traduction = { translations?: { locale: string; text: string | null }[] | null } | null | undefined;
const T = "{ translations { locale text } }";

// Texte dans la langue voulue, sinon dans la première langue où il existe.
export function traduire(champ: Traduction, langue: string): string {
  const liste = (champ?.translations ?? []).filter((x) => x && typeof x.text === "string" && x.text.trim());
  return (liste.find((x) => x.locale === langue) ?? liste[0])?.text ?? "";
}

type Requeteur = (url: string, init: RequestInit) => Promise<Response>;

interface ErreurGraphQL {
  message?: string;
  extensions?: { code?: string; fieldName?: string; argumentName?: string; name?: string };
}

async function graphql<D>(instance: string, query: string, variables: Record<string, unknown>, f: Requeteur): Promise<D> {
  let r: Response;
  try {
    r = await f(`${instance}/api`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables }),
      credentials: "omit",
      mode: "cors",
    });
  } catch {
    // Le navigateur ne dit pas pourquoi une lecture échoue. Une requête « no-cors » aboutit si la plateforme répond :
    // dans ce cas, c'est elle qui refuse d'être lue depuis un autre site (réglage CORS), pas le réseau.
    let joignable = false;
    try {
      await f(`${instance}/api`, { method: "GET", mode: "no-cors", credentials: "omit" });
      joignable = true;
    } catch {
      // Plateforme injoignable.
    }
    throw new ErreurDecidim(joignable ? "cors" : "reseau");
  }
  if (r.status === 429) throw new ErreurDecidim("limite");
  if (r.status === 404) throw new ErreurDecidim("pas_decidim");
  let d: any;
  try {
    d = await r.json();
  } catch {
    throw new ErreurDecidim(r.ok ? "pas_decidim" : "http", String(r.status));
  }
  if (!d || typeof d !== "object" || (!("data" in d) && !("errors" in d))) throw new ErreurDecidim("pas_decidim");
  if (!d.data) {
    const e = new ErreurDecidim("http", String(d.errors?.[0]?.message ?? r.status)) as ErreurDecidim & { erreurs?: ErreurGraphQL[] };
    e.erreurs = Array.isArray(d.errors) ? d.errors : [];
    throw e;
  }
  return d.data as D;
}

// Ce qu'une plateforme a refusé dans une requête : champ inconnu (version ou personnalisation), argument refusé,
// ou champ qui demande (ou refuse) un détail, comme un nom traduit ici et simple texte ailleurs.
function refus(e: unknown): string[] {
  const erreurs: ErreurGraphQL[] = (e as { erreurs?: ErreurGraphQL[] })?.erreurs ?? [];
  const cles: string[] = [];
  for (const x of erreurs) {
    const m = x.message ?? "";
    const champ = x.extensions?.fieldName ?? m.match(/Field '(\w+)' doesn't exist/)?.[1];
    if (champ) cles.push(champ);
    const argument = x.extensions?.argumentName ?? x.extensions?.name ?? m.match(/argument '(\w+)'/)?.[1];
    if (/argument/i.test(m) && argument) cles.push(`arg:${argument}`);
    const objet = m.match(/field '(\w+)' returns \w+ but has no selections/)?.[1];
    if (objet) cles.push(`objet:${objet}`);
  }
  return cles;
}

// Rejoue une requête en retirant ce que la plateforme refuse, jusqu'à ce qu'elle réponde (versions et réglages varient).
async function adaptative<D>(instance: string, construire: (sans: Set<string>) => [string, Record<string, unknown>], f: Requeteur): Promise<D> {
  const sans = new Set<string>();
  for (let essai = 0; essai < 8; essai++) {
    const [q, v] = construire(sans);
    try {
      return await graphql<D>(instance, q, v, f);
    } catch (e) {
      const nouveaux = refus(e).filter((c) => !sans.has(c));
      if (!nouveaux.length) throw e;
      nouveaux.forEach((c) => sans.add(c));
    }
  }
  throw new ErreurDecidim("pas_decidim");
}

const nomSimpleOuTraduit = (champ: string, sans: Set<string>) => (sans.has(`objet:${champ}`) ? `${champ} ${T}` : champ);
const texteDe = (v: unknown, langue: string) => texteSimple(typeof v === "string" ? v : traduire(v as Traduction, langue));

// Champs d'un espace (processus ou assemblée), sans ceux que la plateforme refuse.
const TEXTES_ESPACE = ["subtitle", "shortDescription", "description", "participatoryScope", "target", "purposeOfAction"];
const champsEspace = (sans: Set<string>, dates: boolean) =>
  ["id", "slug", `title ${T}`, ...TEXTES_ESPACE.filter((c) => !sans.has(c)).map((c) => `${c} ${T}`), ...(dates ? ["startDate", "endDate"].filter((c) => !sans.has(c)) : []), ...(sans.has("scope") ? [] : [`scope { name ${T} }`])].join(" ");

export interface DemarcheDecidim {
  lien: LienDecidim;
  organisation: string | null; // nom proposé pour l'organisation
  commune_num: number | null; // commune servie par la plateforme, si elle est connue
  perimetre: string | null; // périmètre (« scope ») de la démarche sur Decidim, souvent un quartier
  champs: { enjeu: string; objectif: string; formulation: string };
}

const TYPES_ESPACE: Record<string, TypeEspace> = { "Decidim::ParticipatoryProcess": "ParticipatoryProcess", ParticipatoryProcess: "ParticipatoryProcess", "Decidim::Assembly": "Assembly", Assembly: "Assembly" };

async function lireEspace(instance: string, type: TypeEspace, id: string | undefined, slug: string, f: Requeteur): Promise<any> {
  const proc = type === "ParticipatoryProcess";
  if (id) {
    const d = await adaptative<any>(instance, (sans) => [`query($id: ID) { e: ${proc ? "participatoryProcess" : "assembly"}(id: $id) { ${champsEspace(sans, proc)} } }`, { id }], f);
    return d.e;
  }
  if (proc) {
    // La recherche par slug existe dans les versions récentes ; sinon, on parcourt la liste des processus.
    try {
      const d = await adaptative<any>(instance, (sans) => {
        if (sans.has("arg:slug")) throw Object.assign(new ErreurDecidim("http", "slug"), { erreurs: [] });
        return [`query($s: String) { e: participatoryProcess(slug: $s) { ${champsEspace(sans, true)} } }`, { s: slug }];
      }, f);
      if (d.e) return d.e;
    } catch (e) {
      if (!(e instanceof ErreurDecidim) || e.code !== "http") throw e;
    }
  }
  const liste = await adaptative<any>(instance, () => [`{ l: ${proc ? "participatoryProcesses" : "assemblies"} { id slug } }`, {}], f);
  const trouve = (liste.l ?? []).find((x: any) => x?.slug === slug);
  return trouve ? lireEspace(instance, type, String(trouve.id), slug, f) : null;
}

// Lit une démarche (ou une proposition) sur sa plateforme et prépare l'enjeu, l'objectif et la formulation.
export async function lireDemarche(texte: string, langue: string, f: Requeteur = (u, i) => fetch(u, i)): Promise<DemarcheDecidim> {
  const a = analyserAdresse(texte);
  let proposition: { id: string; titre: string; corps: string } | undefined;
  let typeEspace: TypeEspace = a.espace === "processes" ? "ParticipatoryProcess" : "Assembly";
  let idEspace: string | undefined;
  if (a.proposition) {
    const d = await graphql<any>(
      a.instance,
      `query($c: ID!, $p: ID!) { component(id: $c) { participatorySpace { id type } ... on Proposals { proposal(id: $p) { id title ${T} body ${T} } } } }`,
      { c: a.composant, p: a.proposition },
      f,
    );
    const p = d.component?.proposal;
    if (!p) throw new ErreurDecidim("introuvable");
    proposition = { id: String(p.id), titre: texteDe(p.title, langue), corps: texteDe(p.body, langue) };
    idEspace = d.component.participatorySpace?.id ? String(d.component.participatorySpace.id) : undefined;
    typeEspace = TYPES_ESPACE[d.component.participatorySpace?.type] ?? typeEspace;
  }
  const espace = await lireEspace(a.instance, typeEspace, idEspace, a.slug, f);
  if (!espace?.id) throw new ErreurDecidim("introuvable");

  // Le nom de l'organisation est un simple texte jusqu'à 0.27, un texte traduit ensuite.
  const org = await adaptative<any>(a.instance, (sans) => [`{ organization { ${nomSimpleOuTraduit("name", sans)} } }`, {}], f).catch(() => null);
  const nomPlateforme = texteDe(org?.organization?.name, langue);

  const tr = (c: string) => texteDe(espace[c], langue);
  const titre = tr("title");
  const sousTitre = tr("subtitle");
  const resume = tr("shortDescription");
  const description = tr("description");
  const langues = (espace.title?.translations ?? []).filter((x: any) => x?.text?.trim()).map((x: any) => String(x.locale));
  const connue = INSTANCES_CONNUES[new URL(a.instance).hostname];

  // Decidim n'a pas de champ « objectif » : on reprend ce qui est décidé, le public visé ou le résumé de la page.
  const objectif = [tr("participatoryScope"), tr("purposeOfAction"), tr("target"), resume, sousTitre].find((x) => x.length >= 10 && x !== titre) ?? "";
  const champs = proposition
    ? { enjeu: couper(proposition.corps || description || resume), objectif: couper(objectif), formulation: couper(proposition.titre) }
    : { enjeu: couper(description || resume), objectif: couper(objectif), formulation: couper(joindreTitre(titre, sousTitre)) };

  return {
    lien: {
      adresse: a.adresse,
      instance: a.instance,
      espace: { type: typeEspace, id: String(espace.id), slug: String(espace.slug ?? a.slug), titre: titre.slice(0, 500) },
      ...(proposition ? { proposition: { id: proposition.id, titre: proposition.titre.slice(0, 500) } } : {}),
      ...(langues.length ? { langues: langues.slice(0, 30) } : {}),
    },
    organisation: connue?.organisation ?? (nomPlateforme || null),
    commune_num: connue?.commune_num ?? null,
    perimetre: texteDe(espace.scope?.name, langue) || null,
    champs,
  };
}

// « Quelles actions contre le racisme à Lausanne? » et « Réinventons ensemble! » donnent une seule phrase d'appel.
export function joindreTitre(titre: string, sousTitre: string): string {
  if (!sousTitre || sousTitre === titre || titre.includes(sousTitre)) return titre;
  return /[?!.:…]$/.test(titre.trim()) ? `${titre.trim()} ${sousTitre}` : `${titre.trim()} : ${sousTitre}`;
}

// Participation mesurée par Decidim pour l'espace lié : chiffres du calcul quotidien de la plateforme (« metrics »),
// ou, si la plateforme ne les expose pas, les statistiques de l'espace.
export async function lireParticipation(lien: LienDecidim, f: Requeteur = (u, i) => fetch(u, i)): Promise<ReleveDecidim> {
  const proc = lien.espace.type === "ParticipatoryProcess";
  const d = await adaptative<any>(lien.instance, (sans) => {
    const metrics = !sans.has("metrics") && !sans.has("arg:space_type") && !sans.has("arg:space_id");
    const dates = proc ? ["startDate", "endDate"].filter((c) => !sans.has(c)).join(" ") : "";
    // Statistiques : une clé (« participants_count ») dans les versions récentes, un nom ailleurs.
    const stats = metrics || sans.has("stats") ? "" : `stats { ${sans.has("key") ? nomSimpleOuTraduit("name", sans) : "key"} value }`;
    const e = `e: ${proc ? "participatoryProcess" : "assembly"}(id: $id) { id ${dates} ${stats} }`;
    if (!metrics) return [`query($id: ID) { ${e} }`, { id: lien.espace.id }];
    return [
      `query($id: ID, $noms: [String!], $type: String, $sid: Int) { ${e} m: metrics(names: $noms, space_type: $type, space_id: $sid) { name count history { key } } }`,
      { id: lien.espace.id, noms: [...MESURES], type: `Decidim::${lien.espace.type}`, sid: Number(lien.espace.id) },
    ];
  }, f);
  if (!d.e) throw new ErreurDecidim("introuvable");
  const mesures: ReleveDecidim["mesures"] = {};
  let calcule: string | null = null;
  for (const m of d.m ?? []) {
    if (!m || !(MESURES as readonly string[]).includes(m.name) || typeof m.count !== "number") continue;
    mesures[m.name as Mesure] = m.count;
    for (const h of m.history ?? []) if (typeof h?.key === "string" && /^\d{4}-\d{2}-\d{2}$/.test(h.key) && (!calcule || h.key > calcule)) calcule = h.key;
  }
  const parMetrics = Object.keys(mesures).length > 0;
  for (const s of d.e.stats ?? []) {
    const nom = String(typeof s?.key === "string" ? s.key : typeof s?.name === "string" ? s.name : "")
      .replace(/_count$/, "")
      .replace(/^participatory_space_/, "");
    const cle = (nom === "supports" ? "votes" : nom) as Mesure;
    if ((MESURES as readonly string[]).includes(cle) && typeof s.value === "number" && mesures[cle] === undefined) mesures[cle] = s.value;
  }
  const jour = (x: unknown) => (typeof x === "string" && /^\d{4}-\d{2}-\d{2}/.test(x) ? x.slice(0, 10) : null);
  return {
    lu_le: new Date().toISOString(),
    calcule_le: calcule,
    debut: jour(d.e.startDate),
    fin: jour(d.e.endDate),
    mesures,
    source: parMetrics ? "metrics" : Object.keys(mesures).length ? "stats" : "aucune",
  };
}

// ---------- Commune déduite du nom de la plateforme ----------

const sansAccents = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// Une seule commune dont le nom entier figure dans le nom de la plateforme (« Ville de Genève ») ; sinon aucune.
export function communeDepuisNom<C extends { num: number; nom: string }>(nom: string, index: C[]): C | null {
  const texte = ` ${sansAccents(nom).replace(/[^a-z0-9]+/g, " ")} `;
  const trouvees = index.filter((c) => {
    const n = sansAccents(c.nom.replace(/\s*\([A-Z]{2}\)$/, "")).replace(/[^a-z0-9]+/g, " ").trim();
    return n.length >= 4 && texte.includes(` ${n} `);
  });
  return trouvees.length === 1 ? trouvees[0] : null;
}

// Quartier statistique dont le nom correspond au périmètre Decidim (« Sous-Gare/Ouchy » et « Sous-Gare / Ouchy »).
export function quartierDepuisPerimetre<Q extends { id: string; nom: string }>(perimetre: string | null, quartiers: Q[]): Q | null {
  if (!perimetre) return null;
  const cle = (s: string) => sansAccents(s).replace(/[^a-z0-9]+/g, " ").trim();
  const p = cle(perimetre);
  const trouves = quartiers.filter((q) => cle(q.nom) === p);
  return trouves.length === 1 ? trouves[0] : null;
}

// ---------- Contrôle d'un lien relu depuis un fichier ou le stockage ----------

const chaine = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : null);
const jourOuNul = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

export function validerLienDecidim(v: unknown): LienDecidim | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, any>;
  const adresse = chaine(o.adresse, 600);
  if (!adresse) return undefined;
  let a: AdresseDecidim;
  try {
    a = analyserAdresse(adresse);
  } catch {
    return undefined;
  }
  const e = o.espace;
  if (!e || typeof e !== "object" || (e.type !== "ParticipatoryProcess" && e.type !== "Assembly")) return undefined;
  if (!/^\d{1,12}$/.test(String(e.id)) || !/^[A-Za-z0-9_-]{1,200}$/.test(String(e.slug))) return undefined;
  const lien: LienDecidim = { adresse: a.adresse, instance: a.instance, espace: { type: e.type, id: String(e.id), slug: String(e.slug), titre: chaine(e.titre, 500) ?? "" } };
  if (o.proposition && /^\d{1,12}$/.test(String(o.proposition.id))) lien.proposition = { id: String(o.proposition.id), titre: chaine(o.proposition.titre, 500) ?? "" };
  if (Array.isArray(o.langues)) {
    const l = o.langues.filter((x: unknown) => typeof x === "string" && /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(x)).slice(0, 30);
    if (l.length) lien.langues = l;
  }
  const r = o.releve;
  if (r && typeof r === "object" && typeof r.lu_le === "string" && r.lu_le.length <= 40) {
    const mesures: ReleveDecidim["mesures"] = {};
    for (const m of MESURES) {
      const x = r.mesures?.[m];
      if (typeof x === "number" && Number.isFinite(x) && x >= 0) mesures[m] = Math.round(x);
    }
    lien.releve = { lu_le: r.lu_le, calcule_le: jourOuNul(r.calcule_le), debut: jourOuNul(r.debut), fin: jourOuNul(r.fin), mesures };
    if (r.source === "metrics" || r.source === "stats" || r.source === "aucune") lien.releve.source = r.source;
  }
  return lien;
}

// ---------- Fichier d'import de propositions ----------

// Colonnes vérifiées dans decidim-proposals 0.27 à 0.30 (Import::ProposalCreator et ProposalsVerifier) :
// title/<langue par défaut de la plateforme> et body/<même langue> sont obligatoires ; le reste est facultatif.
// CSV : séparateur « ; » (Decidim.default_csv_col_sep), UTF-8 sans BOM (0.27 ne le retire pas).
// JSON : tableau d'objets, les clés imbriquées { "title": { "fr": … } } deviennent title/fr.
export interface FormulationExport {
  id: number;
  formulation: string;
}

export const TITRE_MAX = 150; // longueur par défaut d'un titre de proposition dans les formulaires de Decidim

export function titreProposition(formulation: string, max = TITRE_MAX): string {
  const t = formulation.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const debut = t.slice(0, max - 1);
  const espace = debut.lastIndexOf(" ");
  return (espace > max * 0.6 ? debut.slice(0, espace) : debut).replace(/[\s,;:]+$/, "") + "…";
}

export const langueValide = (l: string) => /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(l);

const champCsv = (s: string) => `"${s.replace(/"/g, '""')}"`;

export function fichierPropositions(formulations: FormulationExport[], langue: string, format: "csv" | "json"): string {
  if (!langueValide(langue)) throw new Error(`Langue invalide : ${langue}`);
  const lignes = formulations.map((f) => ({ titre: titreProposition(f.formulation), corps: f.formulation.replace(/\s+/g, " ").trim() }));
  if (format === "json") return JSON.stringify(lignes.map((l) => ({ title: { [langue]: l.titre }, body: { [langue]: l.corps } })), null, 2) + "\n";
  return [`title/${langue};body/${langue}`, ...lignes.map((l) => `${champCsv(l.titre)};${champCsv(l.corps)}`)].join("\n") + "\n";
}

// ---------- Section du rapport ----------

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const nf = (x: number) => x.toLocaleString("fr-CH");
const date = (j: string | null) => (j ? j.split("-").reverse().join(".") : null);

const LIBELLES: Record<Mesure, string> = {
  participants: "Participants : personnes distinctes ayant agi sur la plateforme avec leur compte",
  proposals: "Propositions déposées",
  accepted_proposals: "Propositions acceptées",
  votes: "Votes de soutien aux propositions",
  endorsements: "Appuis publics aux propositions",
  comments: "Commentaires",
  survey_answers: "Réponses au questionnaire (une par question)",
  debates: "Débats ouverts",
  meetings: "Rencontres organisées",
  followers: "Personnes qui suivent la démarche",
};
const NOMS_FORMATS: Record<string, string> = { avis_en_ligne: "Avis en ligne", atelier_presentiel: "Atelier sur place", parcours_distance: "Parcours à distance", atelier_si_invite_par_un_proche: "Atelier, si invité par un proche" };

export interface EstimationResume {
  formats: { format: string; participants: number; bas: number; haut: number }[];
}

// Mesuré et simulé côte à côte, sans rapport ni verdict : le décompte de Decidim ne voit que la plateforme.
// simuleLe : date de la simulation (ISO). Elle dit si l'estimation précède la démarche ou si elle a été faite après son ouverture.
export function sectionDecidim(lien: LienDecidim, est: EstimationResume | null, simuleLe: string | null = null, aujourdhui = new Date()): string {
  const r = lien.releve;
  if (!r) return "";
  const lignes = MESURES.filter((m) => r.mesures[m] !== undefined && (m === "participants" || r.mesures[m]! > 0))
    .map((m) => `<tr><td>${m === "participants" ? `<b>${esc(LIBELLES[m])}</b>` : esc(LIBELLES[m])}</td><td class="n">${m === "participants" ? `<b>${nf(r.mesures[m]!)}</b>` : nf(r.mesures[m]!)}</td></tr>`)
    .join("");
  const jourLu = r.lu_le.slice(0, 10);
  const enCours = !r.fin || r.fin >= aujourdhui.toISOString().slice(0, 10);
  const fin = r.fin ? (enCours ? `ouverte jusqu'au ${date(r.fin)}` : `close le ${date(r.fin)}`) : "sans date de fin";
  const periode = r.debut || r.fin ? `Démarche ${r.debut ? `ouverte le ${date(r.debut)}, ${fin.replace(/^ouverte /, "")}` : fin}.` : "";
  const avis = est?.formats.find((x) => x.format === "avis_en_ligne");
  const jourSimule = simuleLe && /^\d{4}-\d{2}-\d{2}/.test(simuleLe) ? simuleLe.slice(0, 10) : null;
  const avant = !!(jourSimule && r.debut && jourSimule < r.debut);
  const apres = !!(jourSimule && r.debut && jourSimule >= r.debut);
  const titreSimule = avant ? "Simulé par RegenVox avant la démarche" : jourSimule ? `Simulé par RegenVox le ${date(jourSimule)}` : "Simulé par RegenVox";
  const quand = avant ? "estimé avant la démarche" : jourSimule ? `estimé le ${date(jourSimule)}` : "estimé par la simulation";
  const simules = (est?.formats ?? [])
    .map((x) => `<tr><td>${x.format === "avis_en_ligne" ? `<b>${esc(NOMS_FORMATS[x.format] ?? x.format)}</b>` : esc(NOMS_FORMATS[x.format] ?? x.format)}</td><td class="n">${x.format === "avis_en_ligne" ? `<b>${nf(x.participants)}</b>` : nf(x.participants)}</td><td class="n">${nf(x.bas)} à ${nf(x.haut)}</td></tr>`)
    .join("");
  const titre = lien.proposition ? `${lien.espace.titre} (simulation importée depuis la proposition « ${lien.proposition.titre} »)` : lien.espace.titre;
  return `<div class="panel" style="margin-top:16px"><h3 style="margin-top:0">Comparer au réel : la démarche sur Decidim</h3>
<p class="small">Démarche liée : <a href="${esc(lien.adresse)}">${esc(titre)}</a> (${esc(new URL(lien.instance).hostname)}). ${esc(periode)}</p>
<div class="grid2"><div><div class="eyebrow">Mesuré par Decidim</div>
${lignes ? `<div class="tbl"><table style="min-width:0"><tbody>${lignes}</tbody></table></div>` : `<p>Cette plateforme ne publie aucun chiffre de participation pour cette démarche.</p>`}
<p class="small">${r.source === "stats" ? "Chiffres affichés par la plateforme sur la page de la démarche" : r.calcule_le ? `Chiffres calculés par la plateforme le ${date(r.calcule_le)}` : "Date du calcul inconnue"}, lus le ${date(jourLu)}.${enCours ? " La démarche n'est pas terminée : ces chiffres sont provisoires." : ""}${(r.mesures.survey_answers ?? 0) > 0 ? " Si le questionnaire acceptait des réponses sans compte, le nombre de participants les sous-estime : Decidim compte toutes les réponses anonymes comme une seule personne." : ""}</p></div>
<div><div class="eyebrow">${esc(titreSimule)}</div>
${simules ? `<div class="tbl"><table style="min-width:0"><thead><tr><th>Format</th><th>Estimation</th><th>Fourchette</th></tr></thead><tbody>${simules}</tbody></table></div>` : `<p>Pas d'estimation du nombre de participants dans cette simulation.</p>`}
<p class="small">${avis ? "Estimation directe pour votre formulation. Le format le plus proche d'une démarche menée sur Decidim est l'avis en ligne." : "Cette simulation n'a pas estimé l'avis en ligne, le format le plus proche d'une démarche menée sur Decidim : les formats estimés sont rappelés pour mémoire."}${apres ? " Cette simulation a été faite après l'ouverture de la démarche : sa description publique pouvait déjà parler de ce qui s'est passé, ce qui avantage l'estimation." : ""}</p></div></div>
<p class="small"><b>Ce qui est mesuré</b> : les personnes qui ont agi avec leur compte sur la plateforme Decidim dans cette démarche (déposé, soutenu ou appuyé une proposition, voté au budget, répondu au questionnaire, ouvert un débat ou commenté), chacune comptée une fois, ${r.source === "stats" ? "selon les statistiques affichées par la plateforme" : "selon le calcul quotidien de Decidim"}. Un vote, un atelier ou un questionnaire tenus hors de la plateforme n'y figurent pas, ni les personnes venues seulement lire.</p>
<p class="small"><b>Ce qui est simulé</b> : le nombre de participants que RegenVox attendait pour chaque format, ${quand}, avec sa fourchette (de la moitié au double). Les deux chiffres ne comptent donc pas exactement la même chose : lisez l'écart avec ces limites en tête.</p></div>`;
}
