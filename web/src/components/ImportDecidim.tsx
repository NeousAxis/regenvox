import { useEffect, useRef, useState } from 'react'
import { useLanguage } from '../i18n/LanguageContext'
import type { TranslationKey } from '../i18n/translations'
import { ErreurDecidim, communeDepuisNom, lireDemarche, quartierDepuisPerimetre } from '../../../src/decidim'
import type { DemarcheDecidim, LienDecidim } from '../../../src/decidim'
import type { Commune } from './RechercheCommune'
import { chargerQuartiers } from './ChoixQuartier'
import type { QuartierChoisi } from './ChoixQuartier'
import { Aide, MessageErreur, decritPar } from './Champ'

// Partir d'une démarche publiée sur Decidim : l'adresse collée (ou reçue par le lien profond /nouveau?decidim=…)
// est lue dans le navigateur, par l'API publique de la plateforme, puis l'enjeu, l'objectif et la formulation
// sont préremplis. La commune est déduite de la plateforme quand c'est possible.

export type OrigineCommune = 'instance' | 'nom' | null

let index: Promise<Commune[]> | null = null
const communes = () =>
  (index ??= fetch(`${import.meta.env.BASE_URL}communes_index.json`, { cache: 'no-cache' })
    .then((r) => (r.ok ? (r.json() as Promise<unknown>) : []))
    .then((d) => (Array.isArray(d) ? (d as Commune[]).filter((c) => typeof c?.num === 'number' && typeof c?.nom === 'string') : []))
    .catch(() => []))

export function messageErreurDecidim(e: unknown, t: (k: TranslationKey, v?: Record<string, string | number>) => string): string {
  if (e instanceof ErreurDecidim) {
    const detail = e.message.replace(/^http : /, '')
    return t(`decidim.erreur.${e.code}` as TranslationKey, { detail })
  }
  return t('decidim.erreur.reseau')
}

export default function ImportDecidim({
  lien,
  adresseInitiale,
  visible,
  onImport,
  onRetirer,
}: {
  lien: LienDecidim | null
  adresseInitiale?: string | null
  visible: boolean
  onImport: (r: DemarcheDecidim, commune: Commune | null, origine: OrigineCommune, quartier: QuartierChoisi | null) => void
  onRetirer: () => void
}) {
  const { t, lang } = useLanguage()
  const [adresse, setAdresse] = useState(adresseInitiale ?? '')
  const [encours, setEncours] = useState(false)
  const [erreur, setErreur] = useState<string | null>(null)
  const [resultat, setResultat] = useState<{ commune: Commune | null; origine: OrigineCommune; quartier: QuartierChoisi | null } | null>(null)
  const lance = useRef(false)

  async function importer(texte: string) {
    if (!texte.trim() || encours) return
    setEncours(true)
    setErreur(null)
    try {
      const r = await lireDemarche(texte, lang)
      const liste = await communes()
      let commune: Commune | null = null
      let origine: OrigineCommune = null
      if (r.commune_num !== null) {
        commune = liste.find((c) => c.num === r.commune_num) ?? null
        origine = commune ? 'instance' : null
      }
      if (!commune && r.organisation) {
        commune = communeDepuisNom(r.organisation, liste)
        origine = commune ? 'nom' : null
      }
      // Démarche limitée à un quartier sur Decidim : le panel vise ce quartier si sa ville publie des chiffres par quartier.
      let quartier: QuartierChoisi | null = null
      if (commune && r.perimetre) {
        const ville = (await chargerQuartiers().catch(() => [])).find((v) => v.num === commune!.num)
        quartier = ville ? quartierDepuisPerimetre(r.perimetre, ville.quartiers) : null
      }
      setResultat({ commune, origine, quartier })
      onImport(r, commune, origine, quartier)
    } catch (e) {
      setErreur(messageErreurDecidim(e, t))
    } finally {
      setEncours(false)
    }
  }

  // Lien profond : l'import part tout seul, une seule fois.
  useEffect(() => {
    if (!adresseInitiale || lance.current) return
    lance.current = true
    void importer(adresseInitiale)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adresseInitiale])

  if (!visible && !lien && !encours && !erreur) return null

  // Après la première étape, la démarche liée tient en une ligne.
  if (!visible && lien && !encours && !erreur)
    return (
      <p className="mt-6 text-sm text-dark-light">
        {t('decidim.import.ok', { titre: lien.proposition?.titre || lien.espace.titre })}{' '}
        <a className="lien" href={lien.adresse} target="_blank" rel="noopener noreferrer">
          {new URL(lien.instance).hostname}
          <span className="sr-only"> {t('general.nouvelOnglet')}</span>
        </a>
      </p>
    )

  return (
    <section aria-labelledby="decidim-titre" className="mt-8 rounded-2xl bg-white border border-mist shadow-sm p-5 sm:p-6">
      <h2 id="decidim-titre" className="font-semibold text-dark text-lg">
        {t('decidim.import.titre')}
      </h2>
      {lien ? (
        <div role="status" className="mt-3 space-y-2 text-sm leading-relaxed">
          <p className="text-dark">
            {t('decidim.import.ok', { titre: lien.proposition?.titre || lien.espace.titre })}{' '}
            <a className="lien" href={lien.adresse} target="_blank" rel="noopener noreferrer">
              {new URL(lien.instance).hostname}
              <span className="sr-only"> {t('general.nouvelOnglet')}</span>
            </a>
          </p>
          {resultat && (
            <p className="text-dark-light">
              {resultat.commune && resultat.quartier
                ? t('decidim.import.quartier', { quartier: resultat.quartier.nom, commune: `${resultat.commune.nom} (${resultat.commune.canton})` })
                : resultat.commune
                  ? t(resultat.origine === 'instance' ? 'decidim.import.commune' : 'decidim.import.communeNom', { commune: `${resultat.commune.nom} (${resultat.commune.canton})` })
                  : t('decidim.import.sansCommune')}
            </p>
          )}
          <p className="text-dark-light">{t('decidim.import.relire')}</p>
          <button type="button" className="lien" onClick={() => { setResultat(null); onRetirer() }}>
            {t('decidim.import.retirer')}
          </button>
        </div>
      ) : (
        <form
          className="mt-1"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            void importer(adresse)
          }}
        >
          <Aide id="decidim-aide">{t('decidim.import.aide')}</Aide>
          <label htmlFor="decidim-adresse" className="sr-only">
            {t('decidim.import.label')}
          </label>
          <div className="mt-3 flex flex-col sm:flex-row gap-3">
            <input
              id="decidim-adresse"
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              className="champ flex-1 min-w-0"
              value={adresse}
              placeholder={t('decidim.import.placeholder')}
              maxLength={600}
              onChange={(e) => setAdresse(e.target.value)}
              aria-invalid={erreur ? true : undefined}
              aria-describedby={decritPar('decidim-aide', erreur && 'decidim-erreur')}
            />
            <button type="submit" className="btn btn-secondaire shrink-0" disabled={encours || !adresse.trim()} aria-busy={encours}>
              {encours ? t('decidim.import.encours') : t('decidim.import.bouton')}
            </button>
          </div>
          <MessageErreur id="decidim-erreur">{erreur}</MessageErreur>
        </form>
      )}
    </section>
  )
}
