// Rapport en PDF, fabriqué dans le navigateur : rien ne part vers un serveur.
// Le rapport est mis en page dans un cadre caché à la largeur d'une page A4, photographié
// page par page (html2canvas), puis assemblé en PDF (jsPDF).
// Une page par appel de html2canvas : une seule image géante dépasserait la limite des
// canevas de Safari sur iPhone.

const LARGEUR_PX = 794 // A4 à 96 points par pouce
const MARGE_MM = 12
const LARGEUR_MM = 210 - 2 * MARGE_MM
const HAUTEUR_MM = 297 - 2 * MARGE_MM
const ECHELLE = 1.6
const QUALITE_JPEG = 0.82

// Blocs qu'une coupure de page ne doit jamais traverser (cartes, lignes de texte, tableaux).
const INSECABLES = '.angle,.seg,.panel,.verdict,.kpis,p,li,tr,h1,h2,h3,h4,figure,blockquote,svg,img,dl,cite'
// Bas de bloc : endroits où une page peut se terminer.
const BLOCS = 'p,li,tr,h1,h2,h3,h4,figure,table,section,article,blockquote,svg,img,hr,dl,div,ul,ol'

// html2canvas place chaque mot à la position mesurée dans le rapport, puis le dessine sur
// un canevas : ce canevas doit appartenir au document du rapport, sinon il prend les polices
// de l'application (Inter chargée par le site), aux mesures différentes, et les mots se collent.

function chargerCadre(html: string): Promise<HTMLIFrameElement> {
  return new Promise((resolve, reject) => {
    const cadre = document.createElement('iframe')
    // Aucun script du rapport ne s'exécute ; même origine pour pouvoir le mesurer.
    cadre.setAttribute('sandbox', 'allow-same-origin')
    cadre.setAttribute('aria-hidden', 'true')
    cadre.tabIndex = -1
    cadre.style.cssText = `position:fixed;left:-20000px;top:0;width:${LARGEUR_PX}px;height:1200px;border:0;`
    const delai = window.setTimeout(() => reject(new Error('rapport trop long à charger')), 20_000)
    // Le cadre vide (about:blank) déclenche aussi « load » : on attend celui du rapport lui-même.
    cadre.onload = () => {
      if (cadre.contentDocument?.URL !== 'about:srcdoc') return
      window.clearTimeout(delai)
      resolve(cadre)
    }
    cadre.srcdoc = html
    document.body.appendChild(cadre)
  })
}

interface Mesures {
  coupes: number[]
  insecables: Array<[number, number]>
}

const TITRES = 'h1,h2,h3,h4'
// Une coupure se place dans l'espace qui suit un bloc, au plus MARGE_COUPE px sous lui.
const MARGE_COUPE = 14

export function mesurer(doc: Document): Mesures {
  const haut = doc.documentElement.getBoundingClientRect().top
  const insecables: Array<[number, number]> = []
  doc.body.querySelectorAll(INSECABLES).forEach((el) => {
    const r = el.getBoundingClientRect()
    if (r.height > 0) insecables.push([Math.floor(r.top - haut), Math.ceil(r.bottom - haut)])
  })
  const debuts = insecables.map(([a]) => a).sort((a, b) => a - b)
  const titres = new Set<number>()
  doc.body.querySelectorAll(TITRES).forEach((el) => titres.add(Math.ceil(el.getBoundingClientRect().bottom - haut)))
  const ys = new Set<number>()
  doc.body.querySelectorAll(BLOCS).forEach((el) => {
    const r = el.getBoundingClientRect()
    if (r.height <= 0) return
    const bas = Math.ceil(r.bottom - haut)
    // Jamais de titre seul en bas de page.
    if (titres.has(bas)) return
    const suivant = debuts.find((a) => a > bas)
    // L'encre d'un bloc déborde d'environ 4 px sous sa boîte, celle du suivant commence environ
    // 3 px sous la sienne : la coupure va au milieu de cet espace réellement vide.
    ys.add(suivant === undefined ? bas + MARGE_COUPE : bas + Math.min(MARGE_COUPE, Math.max(1, Math.floor((suivant - bas + 7) / 2))))
  })
  return { coupes: [...ys].sort((a, b) => a - b), insecables }
}

/** Découpe [0, total] en pages d'au plus `page` px. Une coupure tombe sous un bloc et ne
 *  traverse aucun bloc insécable plus petit qu'une page ; à défaut, au bas de la page. */
export function decouper(total: number, page: number, m: Mesures): Array<[number, number]> {
  const traverse = (y: number) => m.insecables.some(([a, b]) => b - a < page && a < y && y < b)
  const pages: Array<[number, number]> = []
  let y = 0
  while (y < total - 1) {
    const limite = y + page
    if (limite >= total) {
      pages.push([y, total])
      break
    }
    // La coupure propre la plus basse de la page ; une page plus courte plutôt qu'une ligne coupée.
    let fin = 0
    for (const c of m.coupes) {
      if (c > limite) break
      if (c > y + 40 && !traverse(c)) fin = c
    }
    if (!fin) fin = limite
    pages.push([y, fin])
    y = fin
  }
  return pages
}

/** Lance le téléchargement d'un fichier déjà prêt (adresse blob). */
export function declencherTelechargement(url: string, nomFichier: string): void {
  const lien = document.createElement('a')
  lien.href = url
  lien.download = nomFichier
  lien.rel = 'noopener'
  document.body.appendChild(lien)
  lien.click()
  lien.remove()
}

/** Fabrique le PDF du rapport. Le téléchargement automatique peut être bloqué par le
 *  navigateur quand la fabrication dure plus que le délai accordé après un clic : l'appelant
 *  garde l'adresse renvoyée pour proposer un lien de secours. */
export async function fabriquerPdf(html: string): Promise<Blob> {
  const [{ jsPDF }, { default: html2canvas }] = await Promise.all([import('jspdf'), import('html2canvas')])
  const cadre = await chargerCadre(html)
  try {
    const doc = cadre.contentDocument
    if (!doc?.body) throw new Error('rapport illisible')
    await doc.fonts?.ready
    const total = Math.ceil(Math.max(doc.documentElement.scrollHeight, doc.body.scrollHeight))
    cadre.style.height = `${total}px`
    const fond = doc.defaultView?.getComputedStyle(doc.body).backgroundColor
    const couleurFond = !fond || fond === 'rgba(0, 0, 0, 0)' || fond === 'transparent' ? '#ffffff' : fond
    const pagePx = Math.floor((HAUTEUR_MM * LARGEUR_PX) / LARGEUR_MM)
    const pages = decouper(total, pagePx, mesurer(doc))

    const pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true })
    for (let i = 0; i < pages.length; i++) {
      const [debut, fin] = pages[i]
      const toile = doc.createElement('canvas')
      toile.width = Math.floor(LARGEUR_PX * ECHELLE)
      toile.height = Math.floor((fin - debut) * ECHELLE)
      const image = await html2canvas(doc.documentElement, {
        canvas: toile,
        scale: ECHELLE,
        backgroundColor: couleurFond,
        logging: false,
        useCORS: true,
        x: 0,
        y: debut,
        width: LARGEUR_PX,
        height: fin - debut,
        windowWidth: LARGEUR_PX,
        windowHeight: total,
        scrollX: 0,
        scrollY: 0,
      })
      // Rend la main au navigateur entre deux pages : la page reste fluide pendant la préparation.
      await new Promise((r) => window.setTimeout(r, 0))
      if (i > 0) pdf.addPage()
      pdf.addImage(image.toDataURL('image/jpeg', QUALITE_JPEG), 'JPEG', MARGE_MM, MARGE_MM, LARGEUR_MM,
        ((fin - debut) * LARGEUR_MM) / LARGEUR_PX, undefined, 'FAST')
    }
    return pdf.output('blob')
  } finally {
    cadre.remove()
  }
}
