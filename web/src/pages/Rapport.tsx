import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useLanguage } from '../i18n/LanguageContext'
import { enregistrerProjet, nomFichierPdf, telechargerProjet } from '../stockage'
import { declencherTelechargement, fabriquerPdf } from '../pdf'
import { useTitre } from '../titre'
import { useProjet } from '../useProjet'
import { moteur } from '../moteur'
import { prospectiveExploitable } from '../consultation/simulation'
import PanneauDecidim from '../components/PanneauDecidim'
import type { Projet } from '../moteur'

// Le rapport est affiché dans un cadre isolé : aucun script du rapport ne s'exécute
// (pas de allow-scripts). allow-same-origin permet seulement à la page de mesurer
// la hauteur du rapport et de lancer l'impression.
const SANDBOX = 'allow-same-origin allow-modals allow-popups allow-popups-to-escape-sandbox'

export default function Rapport() {
  const { id = '' } = useParams()
  const { t } = useLanguage()
  const { projet, setProjet, stockageEchec } = useProjet(id)
  // Lien avec Decidim modifié depuis la page : le rapport se remet en page, la simulation est enregistrée.
  const enregistrer = useCallback((p: Projet) => {
    setProjet(p)
    enregistrerProjet(p).catch(() => undefined)
  }, [setProjet])
  const cadre = useRef<HTMLIFrameElement>(null)
  const [hauteur, setHauteur] = useState<number | null>(null)
  // Rapport remis en page avec la version actuelle du moteur ; à défaut, celui enregistré à la fin du test.
  const html = useMemo(() => (projet ? (moteur.rendreRapport?.(projet) ?? projet.rapport_html) : undefined), [projet])

  // PDF préparé en arrière-plan dès l'ouverture du rapport : au clic, il est prêt et se
  // télécharge aussitôt. Un navigateur bloque un téléchargement lancé plus de quelques
  // secondes après le clic, ce qui arrivait quand on fabriquait le PDF à ce moment-là.
  const [parametres] = useSearchParams()
  const demandeDepuisListe = parametres.get('pdf') === '1'
  const fabrication = useRef<{ html: string; promesse: Promise<string> } | null>(null)
  const [pdfUrl, setPdfUrl] = useState<string | null>(null)
  const [pdfAttente, setPdfAttente] = useState(false)
  const [pdfErreur, setPdfErreur] = useState(false)
  const [pdfClique, setPdfClique] = useState(false)
  const pdfAutoFait = useRef(false)
  useEffect(() => () => { if (pdfUrl) URL.revokeObjectURL(pdfUrl) }, [pdfUrl])

  const preparerPdf = useCallback((source: string): Promise<string> => {
    if (fabrication.current?.html === source) return fabrication.current.promesse
    const promesse = fabriquerPdf(source).then((blob) => URL.createObjectURL(blob))
    fabrication.current = { html: source, promesse }
    return promesse
  }, [])

  useEffect(() => {
    if (!html) return
    let annule = false
    setPdfErreur(false)
    // Laisse d'abord la page et le rapport s'afficher, sauf si l'on vient pour le PDF.
    const minuteur = window.setTimeout(() => {
      preparerPdf(html).then(
        (url) => { if (!annule) setPdfUrl(url) },
        () => { if (!annule) setPdfErreur(true) },
      )
    }, demandeDepuisListe ? 0 : 1200)
    return () => { annule = true; window.clearTimeout(minuteur) }
  }, [html, preparerPdf, demandeDepuisListe])

  // Arrivée depuis « Vos prospectives simulées » : le PDF part dès qu'il est prêt.
  useEffect(() => {
    if (!demandeDepuisListe || !pdfUrl || !projet || pdfAutoFait.current) return
    pdfAutoFait.current = true
    setPdfClique(true)
    declencherTelechargement(pdfUrl, nomFichierPdf(projet))
  }, [demandeDepuisListe, pdfUrl, projet])

  useTitre(projet ? t('rapport.pour', { organisation: projet.parametres.organisation.nom }) : t('rapport.titre'))

  const mesurer = useCallback(() => {
    try {
      const doc = cadre.current?.contentDocument
      if (!doc?.documentElement) return
      const h = Math.max(doc.documentElement.scrollHeight, doc.body?.scrollHeight ?? 0)
      if (h > 0) setHauteur(h + 16)
    } catch {
      // Cadre inaccessible : on garde la hauteur par défaut.
    }
  }, [])

  // Ajuste la hauteur du cadre quand son contenu ou la fenêtre change de taille.
  useEffect(() => {
    const iframe = cadre.current
    if (!iframe) return
    let observateur: ResizeObserver | null = null
    const surChargement = () => {
      mesurer()
      try {
        const doc = iframe.contentDocument
        if (doc?.documentElement && typeof ResizeObserver !== 'undefined') {
          observateur?.disconnect()
          observateur = new ResizeObserver(() => mesurer())
          observateur.observe(doc.documentElement)
        }
      } catch {
        // Sans conséquence.
      }
    }
    iframe.addEventListener('load', surChargement)
    window.addEventListener('resize', mesurer)
    surChargement()
    return () => {
      iframe.removeEventListener('load', surChargement)
      window.removeEventListener('resize', mesurer)
      observateur?.disconnect()
    }
  }, [mesurer, html])

  async function telechargerLePdf() {
    if (!projet || !html || pdfAttente) return
    setPdfClique(true)
    // Déjà prêt : téléchargement immédiat, dans le geste de l'utilisateur.
    if (pdfUrl) {
      declencherTelechargement(pdfUrl, nomFichierPdf(projet))
      return
    }
    setPdfAttente(true)
    setPdfErreur(false)
    try {
      const url = await preparerPdf(html)
      setPdfUrl(url)
      declencherTelechargement(url, nomFichierPdf(projet))
    } catch {
      fabrication.current = null
      setPdfErreur(true)
    } finally {
      setPdfAttente(false)
    }
  }

  function imprimer() {
    try {
      const fenetre = cadre.current?.contentWindow
      if (!fenetre) throw new Error('cadre absent')
      fenetre.focus()
      fenetre.print()
    } catch {
      window.print()
    }
  }

  if (projet === undefined) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-16">
        <p role="status">{t('general.chargement')}</p>
      </div>
    )
  }

  if (projet === null) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-16">
        <h1 className="font-serif text-3xl font-bold text-dark">{t('suivi.introuvable.titre')}</h1>
        <p className="mt-4 text-dark-light leading-relaxed">{stockageEchec ? t('suivi.stockage.echec') : t('suivi.introuvable.texte')}</p>
        <Link to="/prospectives" className="btn btn-primaire mt-8">
          {t('action.mesTests')}
        </Link>
      </div>
    )
  }

  if (!projet.rapport_html) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-16">
        <h1 className="font-serif text-3xl font-bold text-dark">{t('rapport.titre')}</h1>
        <p className="mt-4 text-dark-light leading-relaxed">{t('rapport.pasPret')}</p>
        <Link to={`/simulation/${encodeURIComponent(projet.id)}`} className="btn btn-primaire mt-8">
          {t('rapport.retourSuivi')}
        </Link>
      </div>
    )
  }

  return (
    <div className="bg-mist/30">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-8 pb-6 pas-imprimer">
        <h1 className="font-serif text-2xl md:text-3xl font-bold text-dark">
          {t('rapport.pour', { organisation: projet.parametres.organisation.nom })}
        </h1>
        <div className="mt-5 flex flex-col sm:flex-row sm:flex-wrap gap-3">
          <button type="button" className="btn btn-primaire" onClick={() => void telechargerLePdf()}
            disabled={!html || pdfAttente} aria-busy={pdfAttente}>
            {pdfAttente ? t('rapport.pdf.encours') : t('rapport.pdf')}
          </button>
          <button type="button" className="btn btn-secondaire" onClick={imprimer}>
            {t('rapport.imprimer')}
          </button>
          <Link to="/nouveau" className="btn btn-secondaire">
            {t('action.nouveau')}
          </Link>
        </div>
        {pdfUrl && pdfClique && (
          <p className="mt-3 text-sm text-dark-light">
            {t('rapport.pdf.secours')}{' '}
            <a href={pdfUrl} download={nomFichierPdf(projet)} className="underline underline-offset-4 hover:text-ocean-dark">
              {t('rapport.pdf.secours.lien')}
            </a>
          </p>
        )}
        {pdfErreur && pdfClique && (
          <p role="alert" className="mt-3 text-sm text-alerte font-medium">{t('rapport.pdf.erreur')}</p>
        )}
        <p className="mt-3 text-sm text-dark-light">
          {t('rapport.sauvegarde')}{' '}
          <button type="button" className="underline underline-offset-4 hover:text-ocean-dark" onClick={() => telechargerProjet(projet)}>
            {t('rapport.sauvegarde.lien')}
          </button>
        </p>
        <PanneauDecidim projet={projet} enregistrer={enregistrer} />
        {prospectiveExploitable(projet) && (
          <section aria-labelledby="passer" className="mt-6 rounded-2xl border border-ocean/40 bg-white p-5 max-w-3xl">
            <h2 id="passer" className="font-serif text-xl font-bold text-dark">{t('cons.passer.titre')}</h2>
            <p className="mt-2 text-dark leading-relaxed">{t('cons.passer.texte')}</p>
            {/* Consultation réelle : option annoncée pour plus tard, pas encore proposée aux clients. */}
            <p className="mt-4 inline-block rounded-full border border-ocean/40 px-3 py-1 text-sm font-semibold text-ocean-dark">
              {t('cons.passer.bouton')}
            </p>
          </section>
        )}
      </div>
      <div className="bg-white border-y border-mist">
        <iframe
          ref={cadre}
          title={t('rapport.cadre')}
          srcDoc={html}
          sandbox={SANDBOX}
          className="block w-full border-0"
          style={{ height: hauteur ? `${hauteur}px` : '80vh', minHeight: '60vh' }}
        />
      </div>
    </div>
  )
}
