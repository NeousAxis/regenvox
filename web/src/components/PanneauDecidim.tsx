import { useEffect, useMemo, useRef, useState } from 'react'
import { useLanguage } from '../i18n/LanguageContext'
import type { Projet } from '../moteur'
import { moteur } from '../moteur'
import { declencherTelechargement } from '../pdf'
import { fichierPropositions, langueValide, lireDemarche, lireParticipation } from '../../../src/decidim'
import { messageErreurDecidim } from './ImportDecidim'
import { Aide, MessageErreur, decritPar } from './Champ'

// Sur la page du rapport : lier la simulation à sa démarche Decidim, y relire la participation réelle (qui s'affiche
// dans le rapport à côté de l'estimation), et télécharger les formulations comparées pour les importer dans Decidim.
// La lecture se fait depuis ce navigateur, sur l'API publique de la plateforme.

const RELECTURE_MS = 60 * 60 * 1000 // à l'ouverture, une lecture de plus d'une heure est refaite

export default function PanneauDecidim({ projet, enregistrer }: { projet: Projet; enregistrer: (p: Projet) => void }) {
  const { t, lang } = useLanguage()
  const lien = projet.decidim
  const [encours, setEncours] = useState(false)
  const [erreur, setErreur] = useState<string | null>(null)
  const [adresse, setAdresse] = useState('')
  const donnees = useMemo(() => moteur.extraire?.(projet) ?? null, [projet.id, projet.etat]) // eslint-disable-line react-hooks/exhaustive-deps
  const langues = useMemo(() => {
    const l = [...(lien?.langues ?? []), projet.parametres.langue, 'fr', 'de', 'it', 'en'].filter(langueValide)
    return [...new Set(l)]
  }, [lien?.langues, projet.parametres.langue]) // eslint-disable-line react-hooks/exhaustive-deps
  const [langue, setLangue] = useState(langues[0] ?? 'fr')
  useEffect(() => setLangue(langues[0] ?? 'fr'), [langues])
  const dejaLu = useRef(false)

  async function relire(p: Projet = projet) {
    if (!p.decidim || encours) return
    setEncours(true)
    setErreur(null)
    try {
      const releve = await lireParticipation(p.decidim)
      enregistrer({ ...p, decidim: { ...p.decidim, releve } })
    } catch (e) {
      setErreur(messageErreurDecidim(e, t))
    } finally {
      setEncours(false)
    }
  }

  // À l'ouverture du rapport d'une simulation liée, la participation réelle est relue si la dernière lecture est ancienne.
  useEffect(() => {
    if (dejaLu.current || !lien) return
    dejaLu.current = true
    const age = lien.releve ? Date.now() - Date.parse(lien.releve.lu_le) : Infinity
    if (!(age < RELECTURE_MS)) void relire()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lien])

  async function lier() {
    if (!adresse.trim() || encours) return
    setEncours(true)
    setErreur(null)
    try {
      const r = await lireDemarche(adresse, lang)
      setEncours(false)
      dejaLu.current = true
      const p = { ...projet, decidim: r.lien }
      enregistrer(p)
      await relire(p)
    } catch (e) {
      setErreur(messageErreurDecidim(e, t))
      setEncours(false)
    }
  }

  function telecharger(format: 'csv' | 'json') {
    if (!donnees?.formulations.length) return
    const contenu = fichierPropositions(donnees.formulations, langue, format)
    const blob = new Blob([contenu], { type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json' })
    const url = URL.createObjectURL(blob)
    declencherTelechargement(url, `${projet.id}_formulations_decidim.${format}`)
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }

  const lu = lien?.releve ? new Date(lien.releve.lu_le).toLocaleString(lang === 'fr' ? 'fr-CH' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' }) : null

  return (
    <section aria-labelledby="decidim-rapport" className="mt-6 rounded-2xl border border-mist bg-white p-5 max-w-3xl">
      <h2 id="decidim-rapport" className="font-serif text-xl font-bold text-dark">{t('decidim.rapport.titre')}</h2>
      {lien ? (
        <div className="mt-2 text-sm leading-relaxed space-y-3">
          <p className="text-dark">
            {t('decidim.rapport.lie')}{' '}
            <a className="lien" href={lien.adresse} target="_blank" rel="noopener noreferrer">
              {lien.proposition?.titre || lien.espace.titre}
              <span className="sr-only"> {t('general.nouvelOnglet')}</span>
            </a>{' '}
            <span className="text-dark-light">({new URL(lien.instance).hostname})</span>
          </p>
          <p role="status" className="text-dark-light">
            {encours ? t('decidim.rapport.encours') : lu ? `${t('decidim.rapport.lu', { date: lu })}${moteur.rendreRapport ? ` ${t('decidim.rapport.section')}` : ''}` : ''}
          </p>
          <div className="flex flex-col sm:flex-row gap-3">
            <button type="button" className="btn btn-secondaire" onClick={() => void relire()} disabled={encours} aria-busy={encours}>
              {lien.releve ? t('decidim.rapport.relire') : t('decidim.rapport.lire')}
            </button>
            <button type="button" className="lien self-start sm:self-center" onClick={() => { setErreur(null); enregistrer({ ...projet, decidim: undefined }) }}>
              {t('decidim.rapport.retirer')}
            </button>
          </div>
          <MessageErreur id="decidim-rapport-erreur">{erreur}</MessageErreur>
        </div>
      ) : (
        <form
          className="mt-1"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            void lier()
          }}
        >
          <Aide id="decidim-lier-aide">{t('decidim.rapport.lier.aide')}</Aide>
          <label htmlFor="decidim-lier" className="sr-only">{t('decidim.import.label')}</label>
          <div className="mt-3 flex flex-col sm:flex-row gap-3">
            <input
              id="decidim-lier"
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
              aria-describedby={decritPar('decidim-lier-aide', erreur && 'decidim-lier-erreur')}
            />
            <button type="submit" className="btn btn-secondaire shrink-0" disabled={encours || !adresse.trim()} aria-busy={encours}>
              {encours ? t('decidim.import.encours') : t('decidim.rapport.lier')}
            </button>
          </div>
          <MessageErreur id="decidim-lier-erreur">{erreur}</MessageErreur>
        </form>
      )}

      {!!donnees?.formulations.length && (
        <div className="mt-6 pt-5 border-t border-mist">
          <h3 className="font-semibold text-dark">{t('decidim.export.titre')}</h3>
          <p className="mt-1 text-sm text-dark-light leading-relaxed">{t('decidim.export.aide', { n: donnees.formulations.length })}</p>
          <div className="mt-3 max-w-xs">
            <label htmlFor="decidim-langue" className="block text-sm font-medium text-dark">{t('decidim.export.langue')}</label>
            <select id="decidim-langue" className="champ mt-1.5" value={langue} onChange={(e) => setLangue(e.target.value)} aria-describedby="decidim-langue-aide">
              {langues.map((l) => (
                <option key={l} value={l}>{l}</option>
              ))}
            </select>
            <p id="decidim-langue-aide" className="mt-1 text-xs text-dark-light">{t('decidim.export.langue.aide')}</p>
          </div>
          <div className="mt-3 flex flex-col sm:flex-row gap-3">
            <button type="button" className="btn btn-secondaire" onClick={() => telecharger('csv')}>{t('decidim.export.csv')}</button>
            <button type="button" className="btn btn-secondaire" onClick={() => telecharger('json')}>{t('decidim.export.json')}</button>
          </div>
          <p className="mt-2 text-xs text-dark-light">{t('decidim.export.sep')}</p>
        </div>
      )}
    </section>
  )
}
