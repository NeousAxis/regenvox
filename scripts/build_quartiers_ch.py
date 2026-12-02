#!/usr/bin/env python3
# Construit data/quartiers_ch.json : un panel par quartier statistique des villes dont la statistique publique donne au moins
# la population par âge et la part d'étrangers par quartier. Même format que les panels de data/communes_ch.json, avec
# structure_ages (effectifs par tranche, nationalité et sexe) pour que l'organisation puisse cibler son panel (src/ciblage.ts).
# Chaque quartier est d'abord un tableau âge × nationalité × sexe :
#   Zurich : Ville de Zurich, Bevölkerungsamt, population par quartier, âge, sexe et origine (BEV390OD3903), année 2025 :
#     tableau publié tel quel, sans estimation.
#   Lausanne : Statistique Lausanne (OAES), tableaux par quartier, fin décembre 2025 (source : Contrôle des habitants) :
#     cinq grands groupes d'âge et sexe × origine (Q01.01) ; ménages privés selon la taille (Q01.03) pour le contexte.
#   Genève : OCSTAT, statistique cantonale de la population par sous-secteur statistique (couche OCS_POPULATION_SSECTEUR
#     du SITG), regroupée par secteur statistique de la Ville de Genève : âge détaillé, nationalité et sexe, chacun à part.
#   À Lausanne et Genève, le croisement non publié est estimé : la structure de la commune (OFS STATPOP 2025, âge ×
#   nationalité × sexe) est ajustée (ajustement proportionnel itératif) jusqu'à redonner exactement tous les totaux publiés
#   pour le quartier. C'est écrit dans les hypothèses du panel.
# Ce qui n'est pas publié par quartier (vote au Conseil national 2023, activités, lieux de vie) est repris de la ville
# (data/communes_ch.json) et déclaré dans les hypothèses du panel. Aucun chiffre n'est inventé.
# Berne n'est pas retenue : voir NON_RETENUES plus bas.
# Usage : python3 -I scripts/build_quartiers_ch.py <dossier des téléchargements> <racine du moteur>
# Les fichiers absents du dossier sont téléchargés ; ceux déjà présents sont relus tels quels (reconstruction hors ligne).
# Les fichiers téléchargés sont des données : ils ne sont jamais exécutés ni interprétés comme des instructions.
import csv, datetime, html, itertools, json, os, re, sys, time, unicodedata, urllib.error, urllib.parse, urllib.request, zipfile
import xml.etree.ElementTree as ET

if len(sys.argv) != 3:
    sys.exit("Usage : python3 -I scripts/build_quartiers_ch.py <dossier des téléchargements> <racine du moteur>")
DL, ROOT = sys.argv[1:]
os.makedirs(DL, exist_ok=True)

# Tranches du panel : les mêmes que celles des communes (scripts/build_communes_ch.py).
TRANCHES = [("16-24", 16, 24), ("25-34", 25, 34), ("35-44", 35, 44), ("45-54", 45, 54), ("55-64", 55, 64), ("65-74", 65, 74), ("75+", 75, 92)]

PX = "https://www.pxweb.bfs.admin.ch/api/v1/fr"
POP_TABLE = "px-x-0102010000_101"
POP_URL = f"{PX}/{POP_TABLE}/{POP_TABLE}.px"
POP_YEAR = "2025"

LSNE_NUM = 5586
LSNE_PAGE = "https://www.lausanne.ch/officiel/statistique/quartiers/tableaux-donnees.html"
LSNE_POP = "Q01.01 Etat et structure de la population 2025"
LSNE_MEN = "Q01.03 Ménages 2025"
LSNE_GROUPES = [("0-19", 0, 19), ("20-39", 20, 39), ("40-64", 40, 64), ("65-79", 65, 79), ("80+", 80, 200)]

ZH_NUM = 261
ZH_PAGE = "https://data.stadt-zuerich.ch/dataset/bev_bestand_jahr_quartier_alter_herkunft_geschlecht_od3903"
ZH_CSV = ZH_PAGE + "/download/BEV390OD3903.csv"
ZH_YEAR = "2025"

GE_NUM = 6621
GE_SERVICE = "https://vector.sitg.ge.ch/arcgis/rest/services/OCS_POPULATION_SSECTEUR/MapServer/0"
GE_QUERY = GE_SERVICE + f"/query?where=NO_COMMUNE%3D{GE_NUM}&outFields=*&returnGeometry=false&f=json"
GE_METHODE = "https://statistique.ge.ch/domaines/01/01_01/methodologie.asp"
# Noms des 16 secteurs statistiques de la Ville de Genève, accentués ; vérifiés contre les noms en capitales de la couche.
GE_SECTEURS = {
    "01": "Cité-Centre", "02": "Saint-Gervais / Chantepoulet", "03": "Délices / Grottes", "04": "Pâquis / Navigation",
    "11": "Champel / Roseraie", "12": "La Cluse / Philosophes", "13": "Jonction / Plainpalais", "14": "Bâtie / Acacias",
    "21": "Eaux-Vives / Lac", "22": "Florissant / Malagnou", "31": "Sécheron / Prieuré", "32": "ONU / Rigot",
    "33": "Grand-Pré / Vermont", "34": "Bouchet / Moillebeau", "35": "Charmilles / Châtelaine", "36": "Saint-Jean / Aire",
}

# Vérifié le 01.12.2026 : pas de tableau officiel lisible par machine donnant, par quartier, l'âge et la part d'étrangers.
NON_RETENUES = {
    "Berne": "Statistik Stadt Bern publie la population par Stadtteil selon l'origine et le sexe en tableaux PDF seulement (T 01.04.040) : pas de fichier lisible par machine.",
}


def fetch(name, url, body=None):
    """Renvoie le chemin local du fichier ; le télécharge s'il n'est pas déjà dans le dossier."""
    path = os.path.join(DL, name)
    if os.path.exists(path):
        return path
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"User-Agent": "Mozilla/5.0 (RegenVox, construction des panels)"}
    if data:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers)
    for attempt in range(6):
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                content = r.read()
            break
        except (urllib.error.URLError, TimeoutError) as e:
            if attempt == 5:
                raise
            print(f"  nouvel essai pour {name} ({e})", file=sys.stderr)
            time.sleep(10 * (attempt + 1))
    with open(path + ".part", "wb") as f:
        f.write(content)
    os.replace(path + ".part", path)
    time.sleep(0.5)
    print("  téléchargé", name, len(content), "octets", file=sys.stderr)
    return path


def jsonstat(path):
    with open(path, encoding="utf-8") as f:
        d = json.load(f)
    dims = [d["dimension"][i]["category"] for i in d["id"]]
    labs = [[c["label"][k] for k, _ in sorted(c["index"].items(), key=lambda x: x[1])] for c in dims]
    return list(zip(itertools.product(*labs), d["value"]))


NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main", "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships"}


def xlsx_sheet(path, sheet):
    """Cellules d'une feuille Excel, lues par leur référence (ligne -> colonne -> valeur), sans bibliothèque externe."""
    with zipfile.ZipFile(path) as z:
        shared = []
        if "xl/sharedStrings.xml" in z.namelist():
            for si in ET.fromstring(z.read("xl/sharedStrings.xml")).findall("m:si", NS):
                shared.append("".join(t.text or "" for t in si.iter(f"{{{NS['m']}}}t")))
        wb = ET.fromstring(z.read("xl/workbook.xml"))
        rid = next(s.get(f"{{{NS['r']}}}id") for s in wb.find("m:sheets", NS) if s.get("name") == sheet)
        rels = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
        target = next(r.get("Target") for r in rels if r.get("Id") == rid)
        target = target.lstrip("/") if target.startswith("/") else "xl/" + target
        cells = {}
        for c in ET.fromstring(z.read(target)).iter(f"{{{NS['m']}}}c"):
            col, row = re.match(r"([A-Z]+)(\d+)", c.get("r")).groups()
            t, v = c.get("t"), c.find("m:v", NS)
            if t == "s":
                val = shared[int(v.text)]
            elif t == "inlineStr":
                val = "".join(x.text or "" for x in c.iter(f"{{{NS['m']}}}t"))
            elif v is None:
                continue
            else:
                val = float(v.text)
            cells.setdefault(int(row), {})[col] = val
        return cells


def num(x):
    assert isinstance(x, float) and x == int(x) and x >= 0, x
    return int(x)


def milliers(n):
    return f"{n:,}".replace(",", " ")


def pct(x):
    return str(round(100 * x, 1)).replace(".", ",")


def r4(x):
    return round(x, 4)


def nom_espace(s):
    return re.sub(r"\s*/\s*", " / ", s.strip())


# Tranches des effectifs du panel ciblé : les mêmes que celles des communes (scripts/build_communes_ch.py, STRUCTURE).
STRUCTURE = [("12-15", 12, 15), ("16-17", 16, 17), ("18-24", 18, 24), ("25-34", 25, 34), ("35-44", 35, 44), ("45-54", 45, 54), ("55-64", 55, 64), ("65-74", 65, 74), ("75+", 75, 92)]
AGE_MAX = 100  # dernier âge du tableau : 100 ans et plus, comme dans STATPOP


def statpop_cube(numero):
    """Tableau âge × nationalité × sexe d'une commune (OFS STATPOP 2025, population résidante permanente)."""
    q = {"query": [
        {"code": "Jahr", "selection": {"filter": "item", "values": [POP_YEAR]}},
        {"code": "Kanton (-) / Bezirk (>>) / Gemeinde (......)", "selection": {"filter": "item", "values": [str(numero)]}},
        {"code": "Bevölkerungstyp", "selection": {"filter": "item", "values": ["1"]}},
        {"code": "Staatsangehörigkeit (Kategorie)", "selection": {"filter": "item", "values": ["1", "2"]}},
        {"code": "Geschlecht", "selection": {"filter": "item", "values": ["1", "2"]}},
        {"code": "Alter", "selection": {"filter": "item", "values": [str(a) for a in range(0, AGE_MAX + 1)]}},
    ], "response": {"format": "json-stat2"}}
    cube = {}  # (âge, "CH" | "ETR", "H" | "F") -> effectif
    for k, v in jsonstat(fetch(f"statpop_{POP_YEAR}_{numero}_ages_sexe.json", POP_URL, q)):
        cube[(int(k[5].split()[0]), {"Suisse": "CH", "Étranger": "ETR"}[k[3]], {"Homme": "H", "Femme": "F"}[k[4]])] = float(v or 0)
    assert len(cube) == (AGE_MAX + 1) * 4
    return cube


def somme(cube, a0=0, a1=AGE_MAX, nat=None, sexe=None):
    return sum(v for (a, n, x), v in cube.items() if a0 <= a <= min(a1, AGE_MAX) and (nat is None or n == nat) and (sexe is None or x == sexe))


def calage(graine, marges):
    """Ajustement proportionnel itératif : la structure de la commune (graine) est corrigée, marge après marge, jusqu'à
    redonner exactement chaque total publié pour le quartier. marges : [(cellule -> groupe, {groupe: total publié})]."""
    x = dict(graine)
    for _ in range(5000):
        ecart = 0.0
        for groupe, cibles in marges:
            sommes = {}
            for k, v in x.items():
                sommes[groupe(k)] = sommes.get(groupe(k), 0.0) + v
            assert set(sommes) == set(cibles), (sorted(sommes), sorted(cibles))
            for g, cible in cibles.items():
                assert cible == 0 or sommes[g] > 0, f"total publié sans équivalent dans la commune : {g}"
                ecart = max(ecart, abs(sommes[g] - cible))
            for k in x:
                g = groupe(k)
                x[k] = x[k] * cibles[g] / sommes[g] if sommes[g] > 0 else 0.0
        if ecart < 1e-7:
            return x
    raise AssertionError("ajustement non convergent")


def resume(cube):
    """Tranches du panel, population de 16 ans et plus et effectifs du panel ciblé, tirés du tableau âge × nationalité × sexe."""
    n16 = somme(cube, 16)
    tranches = []
    for t, a0, a1 in TRANCHES:
        b1 = AGE_MAX if t == "75+" else a1
        n = somme(cube, a0, b1)
        tranches.append({"tranche": t, "min": a0, "max": a1, "part": round(n / n16, 4), "part_etrangers": round(somme(cube, a0, b1, "ETR") / n, 3) if n else 0})
    structure = []
    for t, a0, a1 in STRUCTURE:
        b1 = AGE_MAX if t == "75+" else a1
        structure.append({"tranche": t, "min": a0, "max": a1,
                          "suisses": [round(somme(cube, a0, b1, "CH", "H")), round(somme(cube, a0, b1, "CH", "F"))],
                          "etrangers": [round(somme(cube, a0, b1, "ETR", "H")), round(somme(cube, a0, b1, "ETR", "F"))]})
    return n16, tranches, structure


ESTIMATION = ("le croisement de l'âge, de la nationalité et du sexe n'est pas publié par quartier : il est estimé en partant de la "
              "structure de la commune (OFS STATPOP 2025, âge, nationalité et sexe), ajustée jusqu'à redonner exactement les totaux publiés")


communes = json.load(open(os.path.join(ROOT, "data", "communes_ch.json"), encoding="utf-8"))


def ville(numero):
    c = communes["communes"][str(numero)]
    return c, c["panel"]


def entree(ville_c, ville_p, qid, nom, detail, tranches, n16, part_etr, src_etr, part_fem, src_fem, src_age, structure, contexte, sources, hyp):
    """Panel d'un quartier au format de data/communes_ch.json ; les champs non publiés par quartier viennent de la ville."""
    vnom = ville_c["nom"]
    return {
        "id": qid,
        "nom": nom,
        "ville": vnom,
        "ville_num": ville_c["num"],
        "canton": ville_c["canton"],
        "description": f"Quartier statistique {nom} de la ville de {vnom} ({detail}). {ville_c['description']}",
        "panel": {
            "quartier": True,
            "univers": f"résidents du quartier {nom} ({vnom}) âgés de 16 ans et plus",
            "population_16_plus": {"valeur": round(n16), "source": src_age},
            "tranches_age": tranches,
            "source_age": src_age,
            "part_etrangers": {"valeur": r4(part_etr), "source": src_etr},
            "part_femmes": {"valeur": r4(part_fem), "source": src_fem},
            # Aucun chiffre agricole par quartier : part de la ville entière, comme le reste de ce qui n'est pas publié.
            "agriculteurs": {**ville_p["agriculteurs"], "source": ville_p["agriculteurs"]["source"] + f" ; part de la ville de {vnom} entière, aucun chiffre agricole publié par quartier"},
            "activites_actifs": ville_p["activites_actifs"],
            "source_activites": ville_p["source_activites"] + f" ; reprise de la ville de {vnom}, aucune donnée par quartier",
            "partis": ville_p["partis"],
            "source_partis": ville_p["source_partis"] + f" ; résultats de la ville entière, aucun résultat publié par quartier",
            "lieux_de_vie": ville_p["lieux_de_vie"],
            "structure_ages": structure,
            "hypotheses": hyp + [
                f"Sensibilité politique : résultats du Conseil national 2023 de la ville de {vnom} entière (OFS), appliqués au quartier faute de résultat publié par quartier.",
                f"Agriculteurs, activités professionnelles et lieux de vie : mêmes parts que pour la ville de {vnom}, aucune donnée n'étant publiée par quartier.",
            ] + ville_p["hypotheses"],
        },
        "contexte_factuel": contexte + [l for l in ville_c["contexte_factuel"] if l.startswith("Élections au Conseil national")],
        "sources": sources + communes["sources"],
    }


villes = {}

# ---------------------------------------------------------------------------------------------------------------------
# Lausanne
lsne_c, lsne_p = ville(LSNE_NUM)
page = open(fetch("lausanne_tableaux_donnees.html", LSNE_PAGE), encoding="utf-8", errors="replace").read()


def lien_lausanne(titre):
    liens = [html.unescape(h) for h in re.findall(r'href="([^"]+\.xlsx)"', page)]
    trouves = [h for h in liens if urllib.parse.unquote(h.rsplit("/", 1)[-1]).startswith(titre)]
    assert len(trouves) == 1, f"lien « {titre} » introuvable ou ambigu sur {LSNE_PAGE}"
    return urllib.parse.urljoin(LSNE_PAGE, urllib.parse.quote(trouves[0], safe="/:%"))


pop_x = fetch("lausanne_Q01.01_2025.xlsx", lien_lausanne(LSNE_POP))
men_x = fetch("lausanne_Q01.03_2025.xlsx", lien_lausanne(LSNE_MEN))
sexe = xlsx_sheet(pop_x, "QT01.01.01")
ages = xlsx_sheet(pop_x, "QT01.01.02")
menages = xlsx_sheet(men_x, "2025")
assert "2025" in sexe[1]["A"] and "sexe et l'origine" in sexe[1]["A"] and "fin décembre" in sexe[2]["A"]
# Colonnes B à D : total (Suisses, étrangers) ; E à G : hommes ; H à J : femmes (titres fusionnés en D, G et J).
assert [sexe[4].get(c) for c in "DGJ"] == ["Total", "Hommes", "Femmes"] and [sexe[5].get(c) for c in "BCDEFGHIJ"] == ["Total", "Suisse", "Etrangers", "Total", "Suisses", "Etrangers", "Total", "Suisses", "Etrangers"]
assert "2025" in ages[1]["A"] and [ages[4].get(c) for c in "BCDEFG"] == ["Total", "0 à 19 ans", "20 à 39 ans", "40 à 64 ans", "65 à 79 ans", "80 ans et +"]
assert "2025" in menages[1]["A"] and [menages[4].get(c) for c in "BC"] == ["Total", 1.0]


def lignes(cells):
    """Code (quartier ou secteur) -> (nom, ligne), d'après les libellés « 12 - Sallaz/Vennes/Séchaud »."""
    out = {}
    for r, row in cells.items():
        m = re.match(r"^(\d+) - (.+)$", str(row.get("A", "")).strip())
        if m:
            out[int(m.group(1))] = (m.group(2), row)
    return out


ls, la, lm = lignes(sexe), lignes(ages), lignes(menages)
ville_ligne = next(row for row in sexe.values() if row.get("A") == "Ensemble de la ville")
TOTAL_LSNE = num(ville_ligne["B"])
codes_q = sorted(c for c in ls if c < 100)
assert codes_q == list(range(1, 18)) + [90, 99], codes_q
assert sum(num(ls[c][1]["B"]) for c in codes_q) == TOTAL_LSNE, "les quartiers ne redonnent pas le total de la ville"
secteurs = {}
for c, (n, _) in ls.items():
    if c >= 100:
        secteurs.setdefault(c // 100, []).append(nom_espace(n))

graine_lsne = statpop_cube(LSNE_NUM)
STATPOP_LSNE = round(sum(graine_lsne.values()))
GROUPE_LSNE = {a: g for g, a0, a1 in LSNE_GROUPES for a in range(a0, min(a1, AGE_MAX) + 1)}

qs_lsne = {}
for c in codes_q:
    if c == 99:
        continue  # adresses inconnues : pas un quartier
    nom = nom_espace(ls[c][0])
    s, a, m = ls[c][1], la[c][1], lm[c][1]
    assert nom_espace(la[c][0]) == nom == nom_espace(lm[c][0])
    total, suisses, etrangers = num(s["B"]), num(s["C"]), num(s["D"])
    hommes, femmes = num(s["E"]), num(s["H"])
    croise = {("CH", "H"): num(s["F"]), ("ETR", "H"): num(s["G"]), ("CH", "F"): num(s["I"]), ("ETR", "F"): num(s["J"])}
    assert suisses + etrangers == total and hommes + femmes == total and croise[("CH", "H")] + croise[("ETR", "H")] == hommes and croise[("CH", "F")] + croise[("ETR", "F")] == femmes
    grands = dict(zip([g for g, _, _ in LSNE_GROUPES], [num(a[col]) for col in "CDEFG"]))
    assert num(a["B"]) == total and sum(grands.values()) == total, nom
    cube = calage(graine_lsne, [(lambda k: GROUPE_LSNE[k[0]], grands), (lambda k: (k[1], k[2]), croise)])
    assert abs(somme(cube) - total) < 1e-4 and abs(somme(cube, nat="ETR") - etrangers) < 1e-4
    n16, tranches, structure = resume(cube)
    nb_men, men1, taille = num(m["B"]), num(m["C"]), m["I"]
    src_q = "Ville de Lausanne, Contrôle des habitants, fin décembre 2025, publié par Statistique Lausanne"
    src_age = f"estimation : grands groupes d'âge, sexe et nationalité du quartier ({src_q}), croisés avec la structure de la commune (OFS STATPOP 2025)"
    contexte = [
        f"Quartier {nom} ({lsne_c['nom']}) : {milliers(total)} habitants à fin décembre 2025, dont {pct(etrangers / total)} % de nationalité étrangère et {pct(femmes / total)} % de femmes (Ville de Lausanne, Contrôle des habitants).",
        f"Âges dans le quartier : {pct(grands['0-19'] / total)} % de moins de 20 ans, {pct(grands['20-39'] / total)} % de 20 à 39 ans, {pct(grands['40-64'] / total)} % de 40 à 64 ans, {pct(grands['65-79'] / total)} % de 65 à 79 ans, {pct(grands['80+'] / total)} % de 80 ans et plus (même source).",
        f"Ménages privés du quartier : {milliers(nb_men)}, dont {pct(men1 / nb_men)} % d'une seule personne ; {str(round(taille, 2)).replace('.', ',')} personnes par ménage en moyenne (même source).",
        f"Ville de {lsne_c['nom']} : {milliers(TOTAL_LSNE)} habitants à fin décembre 2025 selon le Contrôle des habitants ; le quartier en compte {pct(total / TOTAL_LSNE)} %.",
    ]
    sources = [
        {"label": "Ville de Lausanne, Statistique Lausanne (OAES) : tableaux par quartier, Q01.01 État et structure de la population, fin décembre 2025 (source : Contrôle des habitants)", "url": LSNE_PAGE},
        {"label": "Ville de Lausanne, Statistique Lausanne (OAES) : tableaux par quartier, Q01.03 Ménages privés selon la taille, fin décembre 2025", "url": LSNE_PAGE},
    ]
    hyp = [
        f"Population du quartier : population totale enregistrée par le Contrôle des habitants de Lausanne ({milliers(TOTAL_LSNE)} habitants pour la ville à fin décembre 2025), qui n'est pas la population résidante permanente de l'OFS ({milliers(STATPOP_LSNE)}) : les chiffres du quartier viennent de la première, la structure fine des âges de la seconde.",
        f"Tranches d'âge, part d'étrangers par tranche, population de 16 ans et plus et effectifs du panel ciblé : estimations. La Ville publie par quartier cinq grands groupes d'âge (moins de 20 ans, 20 à 39, 40 à 64, 65 à 79, 80 ans et plus) et le nombre d'hommes et de femmes suisses et étrangers ; {ESTIMATION}.",
        f"Part de femmes : part publiée pour le quartier, tous âges confondus ({pct(femmes / total)} %), la Ville ne la publiant pas pour les adultes seuls.",
    ]
    detail = f"secteurs : {', '.join(secteurs.get(c, []))}"
    struct = {"source": src_age, "citation": "statistique de la Ville de Lausanne à fin 2025, croisements estimés", "tranches": structure}
    qs_lsne[str(c)] = entree(lsne_c, lsne_p, str(c), nom, detail, tranches, n16, etrangers / total, src_q + ", tous âges", femmes / total, src_q + ", tous âges", src_age, struct, contexte, sources, hyp)

villes[str(LSNE_NUM)] = {
    "num": LSNE_NUM, "nom": lsne_c["nom"], "canton": lsne_c["canton"],
    "decoupage": "17 quartiers statistiques et les zones foraines (Ville de Lausanne)",
    "etat": "fin décembre 2025",
    "quartiers": qs_lsne,
}

# ---------------------------------------------------------------------------------------------------------------------
# Zurich
zh_c, zh_p = ville(ZH_NUM)
zh = {}  # quartier -> {"nom", "kreis", "n": {(âge, sexe, origine): effectif}}
with open(fetch("zurich_BEV390OD3903.csv", ZH_CSV), encoding="utf-8-sig", newline="") as f:
    for r in csv.DictReader(f):
        if r["StichtagDatJahr"] != ZH_YEAR:
            continue
        x = zh.setdefault(r["QuarCd"], {"nom": r["QuarLang"], "kreis": r["KreisLang"], "n": {}})
        assert x["nom"] == r["QuarLang"] and r["SexCd"] in ("1", "2") and r["HerkunftCd"] in ("1", "2")
        k = (int(r["AlterVCd"]), r["SexCd"], r["HerkunftCd"])
        x["n"][k] = x["n"].get(k, 0) + int(r["AnzBestWir"])
assert len(zh) == 34, len(zh)
TOTAL_ZH = sum(sum(x["n"].values()) for x in zh.values())
qs_zh = {}
for code, x in sorted(zh.items()):
    n = x["n"]

    def cnt(a0, a1, sexe=None, origine=None):
        return sum(v for (a, s, o), v in n.items() if a0 <= a <= a1 and (sexe is None or s == sexe) and (origine is None or o == origine))

    cube = {}
    for (age, sx, o), v in n.items():
        k = (min(age, AGE_MAX), "CH" if o == "1" else "ETR", "H" if sx == "1" else "F")
        cube[k] = cube.get(k, 0) + v
    total, etrangers = cnt(0, 200), cnt(0, 200, origine="2")
    adultes, femmes18 = cnt(18, 200), cnt(18, 200, sexe="2")
    n16, tranches, structure = resume(cube)
    assert n16 == cnt(16, 200)
    nom = x["nom"]
    src = f"Ville de Zurich, Bevölkerungsamt : population résidante économique par quartier, âge, sexe et origine, année {ZH_YEAR} (BEV390OD3903)"
    contexte = [
        f"Quartier {nom} ({x['kreis']}, {zh_c['nom']}) : {milliers(total)} habitants en {ZH_YEAR}, dont {pct(etrangers / total)} % de nationalité étrangère (Ville de Zurich, Bevölkerungsamt).",
        f"Âges dans le quartier : {pct(cnt(0, 19) / total)} % de moins de 20 ans, {pct(cnt(20, 39) / total)} % de 20 à 39 ans, {pct(cnt(40, 64) / total)} % de 40 à 64 ans, {pct(cnt(65, 79) / total)} % de 65 à 79 ans, {pct(cnt(80, 200) / total)} % de 80 ans et plus (même source).",
        f"Ville de {zh_c['nom']} : {milliers(TOTAL_ZH)} habitants en {ZH_YEAR} selon la même source ; le quartier en compte {pct(total / TOTAL_ZH)} %.",
    ]
    sources = [{"label": src, "url": ZH_PAGE}]
    hyp = [
        f"Population du quartier : population résidante économique de la Ville de Zurich ({milliers(TOTAL_ZH)} habitants en {ZH_YEAR}), qui n'est pas exactement la population résidante permanente de l'OFS.",
    ]
    struct = {"source": src, "citation": f"statistique de la Ville de Zurich, {ZH_YEAR}", "tranches": structure}
    qs_zh[code] = entree(zh_c, zh_p, code, nom, x["kreis"], tranches, n16, etrangers / total, src + ", tous âges", femmes18 / adultes, src + " (18 ans et plus)", src, struct, contexte, sources, hyp)

villes[str(ZH_NUM)] = {
    "num": ZH_NUM, "nom": zh_c["nom"], "canton": zh_c["canton"],
    "decoupage": "34 quartiers statistiques (Ville de Zurich)",
    "etat": f"année {ZH_YEAR}",
    "quartiers": qs_zh,
}

# ---------------------------------------------------------------------------------------------------------------------
# Genève
ge_c, ge_p = ville(GE_NUM)
with open(fetch(f"geneve_ocs_population_ssecteur_{GE_NUM}.json", GE_QUERY), encoding="utf-8") as f:
    couche = json.load(f)
assert not couche.get("exceededTransferLimit"), "réponse tronquée"
ss = [x["attributes"] for x in couche["features"]]
dates = {x["DATE_REF"] for x in ss}
assert len(dates) == 1, dates
GE_DATE = dates.pop()  # « MM-AAAA »
MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"]
GE_ETAT = f"état de {MOIS[int(GE_DATE[:2]) - 1]} {GE_DATE[3:]}"
AGES_GE = {f"AGE_{a:02d}": (a, a) for a in range(20)} | {f"AGE_{a}_{a + 4}": (a, a + 4) for a in range(20, 100, 5)} | {"AGE_100_PLUS": (100, 200)}


def sans_accent(t):
    return re.sub(r"[\s/-]+", " ", "".join(ch for ch in unicodedata.normalize("NFD", t) if unicodedata.category(ch) != "Mn").upper())


par_secteur = {}
for x in ss:
    assert set(AGES_GE) <= set(x), "colonnes d'âge inattendues"
    assert x["POP"] == x["POP_CH"] + x["POP_ETR"] == x["POP_HOMMES"] + x["POP_FEMMES"] == sum(x[k] for k in AGES_GE), x["SSECTEUR_7"]
    assert GE_SECTEURS[x["SECTEUR"]] and sans_accent(GE_SECTEURS[x["SECTEUR"]]) == sans_accent(x["NOM_SECTEUR"]), x["NOM_SECTEUR"]
    par_secteur.setdefault(x["SECTEUR"], []).append(x)
assert sorted(par_secteur) == sorted(GE_SECTEURS), sorted(par_secteur)
TOTAL_GE = sum(x["POP"] for x in ss)
graine_ge = statpop_cube(GE_NUM)
COLONNE_GE = {a: k for k, (b0, b1) in AGES_GE.items() for a in range(b0, min(b1, AGE_MAX) + 1)}
assert sorted(COLONNE_GE) == list(range(AGE_MAX + 1))
qs_ge = {}
for code, lst in sorted(par_secteur.items()):
    nom = GE_SECTEURS[code]
    tot = lambda champ: sum(x[champ] for x in lst)
    total, etrangers, femmes = tot("POP"), tot("POP_ETR"), tot("POP_FEMMES")

    def age(a0, a1):
        # Les colonnes publiées (âge simple jusqu'à 19 ans, puis par 5 ans) tombent exactement sur les bornes des tranches.
        cols = [k for k, (b0, b1) in AGES_GE.items() if a0 <= b0 and b1 <= a1]
        assert sum(AGES_GE[k][1] - AGES_GE[k][0] + 1 for k in cols if k != "AGE_100_PLUS") == min(a1, 99) - a0 + 1 or a1 == 200
        return sum(tot(k) for k in cols)

    cube = calage(graine_ge, [(lambda k: COLONNE_GE[k[0]], {col: tot(col) for col in AGES_GE}),
                              (lambda k: k[1], {"CH": tot("POP_CH"), "ETR": etrangers}),
                              (lambda k: k[2], {"H": tot("POP_HOMMES"), "F": femmes})])
    assert abs(somme(cube) - total) < 1e-4
    n16, tranches, structure = resume(cube)
    src = f"OCSTAT, statistique cantonale de la population par sous-secteur statistique, {GE_ETAT} (OCS_POPULATION_SSECTEUR, SITG)"
    contexte = [
        f"Secteur {nom} ({ge_c['nom']}) : {milliers(total)} habitants ({GE_ETAT}), dont {pct(etrangers / total)} % de nationalité étrangère et {pct(femmes / total)} % de femmes (OCSTAT).",
        f"Âges dans le secteur : {pct(age(0, 19) / total)} % de moins de 20 ans, {pct(age(20, 39) / total)} % de 20 à 39 ans, {pct(age(40, 64) / total)} % de 40 à 64 ans, {pct(age(65, 79) / total)} % de 65 à 79 ans, {pct(age(80, 200) / total)} % de 80 ans et plus (même source).",
        f"Ville de {ge_c['nom']} : {milliers(TOTAL_GE)} habitants selon la même source ; le secteur en compte {pct(total / TOTAL_GE)} %.",
    ]
    sources = [
        {"label": f"OCSTAT (Office cantonal de la statistique, Genève) : statistique cantonale de la population par sous-secteur statistique, {GE_ETAT}, couche OCS_POPULATION_SSECTEUR du SITG", "url": GE_SERVICE},
        {"label": "OCSTAT : méthodologie de la statistique cantonale de la population", "url": GE_METHODE},
    ]
    hyp = [
        f"Population du secteur : statistique cantonale de la population (OCSTAT, d'après le registre de l'Office cantonal de la population et des migrations), {milliers(TOTAL_GE)} habitants pour la ville, qui n'est pas exactement la population résidante permanente de l'OFS ({milliers(round(sum(graine_ge.values())))} à fin 2025).",
        f"Part d'étrangers par tranche d'âge et effectifs du panel ciblé : estimations. L'OCSTAT publie par sous-secteur l'âge, la nationalité et le sexe, chacun à part ; {ESTIMATION} (âges, nationalité et sexe du secteur). Les tranches d'âge du panel sont exactes.",
        f"Part de femmes : part publiée pour le secteur, tous âges confondus ({pct(femmes / total)} %).",
    ]
    detail = f"sous-secteurs : {', '.join(x['NOM_SSECTEUR'] for x in sorted(lst, key=lambda x: x['SSECTEUR_7']))}"
    struct = {"source": src + " ; croisements estimés avec OFS STATPOP 2025", "citation": f"statistique de l'OCSTAT, {GE_ETAT}, croisements estimés", "tranches": structure}
    e = entree(ge_c, ge_p, code, nom, detail, tranches, n16, etrangers / total, src + ", tous âges", femmes / total, src + ", tous âges", src, struct, contexte, sources, hyp)
    e["description"] = e["description"].replace(f"Quartier statistique {nom} de la ville", f"Secteur statistique {nom} de la ville")
    e["panel"]["univers"] = f"résidents du secteur {nom} ({ge_c['nom']}) âgés de 16 ans et plus"
    qs_ge[code] = e

villes[str(GE_NUM)] = {
    "num": GE_NUM, "nom": ge_c["nom"], "canton": ge_c["canton"],
    "decoupage": "16 secteurs statistiques (OCSTAT)",
    "etat": GE_ETAT,
    "quartiers": qs_ge,
}

out = {"genere_le": datetime.date.today().isoformat(), "villes": villes, "non_retenues": NON_RETENUES}
chemin = os.path.join(ROOT, "data", "quartiers_ch.json")
with open(chemin + ".part", "w", encoding="utf-8") as f:
    json.dump(out, f, ensure_ascii=False, indent=1)
    f.write("\n")
os.replace(chemin + ".part", chemin)
for v in villes.values():
    print(f"{v['nom']} : {len(v['quartiers'])} quartiers", file=sys.stderr)
print(f"-> {chemin} ({os.path.getsize(chemin) // 1024} Ko)", file=sys.stderr)
