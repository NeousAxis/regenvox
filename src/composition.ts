// Composition du panel comparée aux chiffres publics dont il est tiré, pour pouvoir le faire évaluer (par un service de
// statistique, par exemple : demande de la Ville de Lausanne, 01.12.2026). Tout vient du panel tiré (runs/<id>/panel.json)
// et de sa source (cases/<id>/panel.json) : aucun chiffre n'est ajouté.
import type { PanelSpec } from "./demographe.js";
import type { PersonaSkeleton } from "./schemas.js";
import { esc, pct } from "./report.js";

const nf = (x: number) => Math.round(x).toLocaleString("fr-CH");

export function sectionComposition(spec: PanelSpec, skels: PersonaSkeleton[], portraits: Map<string, string>, membres: "habitants" | "membres"): string {
  const total = skels.reduce((a, s) => a + s.poids, 0);
  if (!skels.length || !(total > 0)) return "";
  const un = membres === "habitants" ? "habitant" : "membre";
  const part = (pred: (s: PersonaSkeleton) => boolean) => skels.filter(pred).reduce((a, s) => a + s.poids, 0) / total;
  const nb = (pred: (s: PersonaSkeleton) => boolean) => skels.filter(pred).length;
  const ligne = (libelle: string, ref: number | null, pred: (s: PersonaSkeleton) => boolean) =>
    `<tr><td>${esc(libelle)}</td><td class="n">${ref == null ? "sans objet" : pct(ref, 1)}</td><td class="n">${pct(part(pred), 1)}</td><td class="n">${nb(pred)}</td></tr>`;
  const groupes = spec.groupes?.length ? spec.groupes : null;
  const tranches = spec.tranches_age ?? [];
  const sources: string[] = [];

  // Âge (ou groupes déclarés), sexe, nationalité.
  const lignesAge = groupes
    ? (() => {
        const tot = groupes.reduce((a, g) => a + g.effectif, 0);
        return groupes.map((g) => ligne(`${g.nom} (${g.age_min} à ${g.age_max} ans)`, g.effectif / tot, (s) => s.tranche_age === g.nom)).join("");
      })()
    : tranches.map((t) => ligne(/\+$/.test(t.tranche) ? `${t.min} ans et plus` : `${t.min} à ${t.max} ans`, t.part, (s) => s.age >= t.min && (/\+$/.test(t.tranche) || s.age <= t.max))).join("");
  const refFemmes = !groupes && tranches.length && tranches.every((t) => t.part_femmes != null) ? tranches.reduce((a, t) => a + t.part * (t.part_femmes ?? 0), 0) : spec.part_femmes.valeur;
  const refEtrangers = !groupes && tranches.length ? tranches.reduce((a, t) => a + t.part * (t.part_etrangers ?? spec.part_etrangers.valeur), 0) : spec.part_etrangers.valeur;
  sources.push(`âge : ${groupes ? "effectifs déclarés par l'organisation" : spec.source_age}`, `sexe : ${spec.part_femmes.source}`, `nationalité : ${groupes ? spec.part_etrangers.source : spec.source_age}`);
  const ag = spec.agriculteurs;
  const agri = !groupes && (ag.part_16_plus > 0 || skels.some((s) => /agricult/i.test(s.activite)));
  if (agri) sources.push(`agriculteurs : ${ag.source}`);
  const tableau = `<div class="tbl"><table><thead><tr><th>${groupes ? "Groupe" : "Catégorie"}</th><th>${groupes ? "Effectif déclaré" : "Chiffre public"}</th><th>Panel (pondéré)</th><th>${membres === "habitants" ? "Habitants" : "Membres"} simulés</th></tr></thead><tbody>
${lignesAge}
${ligne("Femmes", refFemmes, (s) => s.sexe === "femme")}
${ligne("Hommes", 1 - refFemmes, (s) => s.sexe === "homme")}
${ligne("Nationalité étrangère", refEtrangers, (s) => s.nationalite === "etrangere")}
${agri ? ligne("Agriculteurs et agricultrices", ag.part_16_plus, (s) => /agricult/i.test(s.activite)) : ""}
</tbody></table></div>`;

  // Sensibilité politique des électeurs qui en ont une (les agriculteurs l'infèrent eux-mêmes, faute de donnée locale).
  const electeurs = skels.filter((s) => s.electeur && s.parti_proche);
  const totElect = electeurs.reduce((a, s) => a + s.poids, 0);
  const partis = spec.partis ?? [];
  const tableauPartis =
    partis.length && electeurs.length
      ? `<h3>Sensibilité politique des électeurs simulés</h3><p class="small">Comparée à la force des partis (${esc(spec.source_partis)}).</p><div class="tbl"><table><thead><tr><th>Parti</th><th>Chiffre public</th><th>Électeurs simulés (pondéré)</th><th>Électeurs simulés</th></tr></thead><tbody>${partis
          .map((p) => {
            const lui = electeurs.filter((s) => s.parti_proche === p.parti);
            return `<tr><td>${esc(p.parti)}</td><td class="n">${pct(p.part, 1)}</td><td class="n">${pct(lui.reduce((a, s) => a + s.poids, 0) / totElect, 1)}</td><td class="n">${lui.length}</td></tr>`;
          })
          .join("")}</tbody></table></div>`
      : "";

  const sansVote = part((s) => !s.electeur);
  const liste = [...skels]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(
      (s) =>
        `<tr><td>${esc(s.id)}</td><td class="n">${s.age}</td><td>${s.sexe === "femme" ? "femme" : "homme"}</td><td>${s.nationalite === "suisse" ? "suisse" : "étrangère"}</td><td>${esc(s.activite)}</td><td>${esc(s.menage)}</td><td>${esc(s.lieu_de_vie)}</td><td>${s.parti_proche ? esc(s.parti_proche) : s.electeur ? "non renseignée" : "sans droit de vote"}</td><td class="n">${nf(s.poids)}</td><td>${esc(portraits.get(s.id) ?? "")}</td></tr>`,
    )
    .join("");

  return `<section class="panel"><h2>Composition du panel</h2>
<p class="small">Pour faire évaluer le panel, par exemple par un service de statistique : à côté de chaque chiffre public dont il est tiré, la part du panel une fois chaque ${un} simulé pondéré par le nombre de personnes qu'il représente, puis le nombre d'${membres} simulés. Avec ${skels.length} ${membres} simulés, chacun pèse en moyenne ${pct(1 / skels.length, 1)} : de petits écarts sont inévitables.${agri && nb((s) => /agricult/i.test(s.activite)) > Math.round(ag.part_16_plus * skels.length) ? " Les agriculteurs sont plus nombreux dans le panel que dans la population, pour que leur avis puisse être lu à part ; leur poids les ramène à leur part réelle." : ""}</p>
${tableau}
<p>Personnes sans droit de vote fédéral (nationalité étrangère ou moins de 18 ans) : ${pct(sansVote, 1)} de la population représentée.</p>
${tableauPartis}
<p class="small">Sources : ${esc(sources.join(" ; "))}.</p>
<details><summary>Voir les ${skels.length} ${membres} simulés, un par un</summary><div class="tbl"><table><thead><tr><th>Identifiant</th><th>Âge</th><th>Sexe</th><th>Nationalité</th><th>Activité</th><th>Ménage</th><th>Lieu de vie</th><th>Sensibilité politique</th><th>Personnes représentées</th><th style="min-width:320px">Portrait</th></tr></thead><tbody>${liste}</tbody></table></div></details>
</section>`;
}
