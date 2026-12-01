// Découpe data/communes_ch.json en un fichier compressé par canton (avec ses communes) et un pour la Suisse :
// le navigateur ne télécharge que le canton concerné, et l'ensemble tient dans un petit hébergement.
// Les quartiers des villes qui en ont (data/quartiers_ch.json) vont dans le fichier de leur canton, et leur liste
// dans quartiers_index.json, à côté de communes_index.json, pour le formulaire.
// Usage : npx tsx scripts/decouper_donnees.ts <dossier de sortie, ex. web/public/donnees>
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { ROOT, readJson } from "../src/store.js";

const sortie = path.resolve(process.argv[2] ?? path.join(ROOT, "web", "public", "donnees"));
const src = readJson<any>(path.join(ROOT, "data", "communes_ch.json"));
const sources = src.sources ?? [];
fs.rmSync(sortie, { recursive: true, force: true });
fs.mkdirSync(sortie, { recursive: true });
const ecrit = (nom: string, x: unknown) => fs.writeFileSync(path.join(sortie, nom), zlib.gzipSync(JSON.stringify(x), { level: 9 }));
const entree = (e: any, cible: { nom: string; canton: string; ville?: string }) => ({ panel: e.panel, cible: { ...cible, pays: "CH", description: e.description }, contexte_factuel: e.contexte_factuel, sources: e.sources ?? sources });
const qPath = path.join(ROOT, "data", "quartiers_ch.json");
const quartiers = fs.existsSync(qPath) ? readJson<any>(qPath).villes : {};

const parCanton: Record<string, any> = {};
for (const c of Object.values<any>(src.cantons)) parCanton[c.canton] = { canton: entree(c, { nom: c.nom, canton: c.canton }), communes: {} };
for (const c of Object.values<any>(src.communes)) parCanton[c.canton].communes[c.num] = entree(c, { nom: c.nom, canton: c.canton });
const indexQuartiers: { num: number; nom: string; canton: string; decoupage: string; etat: string; quartiers: { id: string; nom: string }[] }[] = [];
for (const v of Object.values<any>(quartiers)) {
  if (!src.communes[v.num] || src.communes[v.num].canton !== v.canton) throw new Error(`Ville ${v.nom} (${v.num}) absente de communes_ch.json ou dans un autre canton.`);
  const qs = Object.values<any>(v.quartiers);
  (parCanton[v.canton].quartiers ??= {})[v.num] = Object.fromEntries(qs.map((q) => [q.id, entree(q, { nom: q.nom, canton: q.canton, ville: q.ville })]));
  indexQuartiers.push({ num: v.num, nom: v.nom, canton: v.canton, decoupage: v.decoupage, etat: v.etat, quartiers: qs.map((q) => ({ id: q.id, nom: q.nom })) });
}
for (const [sigle, x] of Object.entries(parCanton)) ecrit(`${sigle}.json.gz`, x);
ecrit("suisse.json.gz", entree(src.suisse, { nom: "Suisse", canton: "CH" }));
fs.copyFileSync(path.join(ROOT, "data", "communes_index.json"), path.join(sortie, "..", "communes_index.json"));
fs.writeFileSync(path.join(sortie, "..", "quartiers_index.json"), JSON.stringify(indexQuartiers));
const taille = fs.readdirSync(sortie).reduce((s, f) => s + fs.statSync(path.join(sortie, f)).size, 0);
const nbQuartiers = indexQuartiers.reduce((s, v) => s + v.quartiers.length, 0);
console.log(`${Object.keys(src.communes).length} communes et ${nbQuartiers} quartiers (${indexQuartiers.map((v) => v.nom).join(", ")}) dans ${Object.keys(parCanton).length} fichiers de canton, plus la Suisse : ${Math.round(taille / 1024)} Ko -> ${sortie}`);
