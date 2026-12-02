import { useEffect, useRef } from 'react'
import { useLanguage } from '../i18n/LanguageContext'
import type { TranslationKey } from '../i18n/translations'
import { moteur } from '../moteur'
import type { Ciblage, Territoire } from '../moteur'
import { Aide, MessageErreur, decritPar } from './Champ'

// Panel ciblé (demande de Cyril du 01.12.2026) : tranche d'âge (mineurs dès 12 ans), nationalité, sexe, et communauté
// sans chiffre public dont l'organisation déclare la taille. Effectifs et structure : OFS (src/ciblage.ts).

export interface CiblageSaisi {
  actif: boolean
  ageMin: string // '' : 16 ans, comme le panel par défaut
  ageMax: string // '' : sans limite
  nationalite: '' | 'suisses' | 'etrangers'
  sexe: '' | 'femmes' | 'hommes'
  communaute: boolean
  communauteNom: string
  communauteTaille: string
  ofs?: { cle: string; n: number | null } // dernier comptage OFS, pour ce territoire et ces critères
}

export const CIBLAGE_VIDE: CiblageSaisi = { actif: false, ageMin: '', ageMax: '', nationalite: '', sexe: '', communaute: false, communauteNom: '', communauteTaille: '' }

// Bornes des tranches de data/communes_ch.json (mêmes valeurs que src/ciblage.ts).
const AGES_MIN = [12, 16, 18, 25, 35, 45, 55, 65, 75]
const AGES_MAX = [15, 17, 24, 34, 44, 54, 64, 74]

const entier = (s: string): number | null => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : null)

export function lireCiblage(v: unknown): CiblageSaisi {
  return v && typeof v === 'object' && !Array.isArray(v) ? { ...CIBLAGE_VIDE, ...(v as Partial<CiblageSaisi>) } : CIBLAGE_VIDE
}

export function versCiblage(s: CiblageSaisi): Ciblage | undefined {
  if (!s.actif) return undefined
  const c: Ciblage = {}
  if (s.ageMin) c.age_min = Number(s.ageMin)
  if (s.ageMax) c.age_max = Number(s.ageMax)
  if (s.nationalite) c.nationalite = s.nationalite
  if (s.sexe) c.sexe = s.sexe
  if (s.communaute) c.communaute = { nom: s.communauteNom.trim(), taille: entier(s.communauteTaille) ?? 0 }
  return Object.keys(c).length ? c : undefined
}

const cleComptage = (t: Territoire | undefined, s: CiblageSaisi) => JSON.stringify([t ?? null, s.ageMin, s.ageMax, s.nationalite, s.sexe])

export function validerCiblage(s: CiblageSaisi, t: Territoire | undefined): Record<string, TranslationKey> {
  const e: Record<string, TranslationKey> = {}
  if (!s.actif) return e
  if (s.ageMax && Number(s.ageMax) < Number(s.ageMin || 16)) e['cib-age-max'] = 'erreur.cib.ages'
  if (s.communaute && !s.communauteNom.trim()) e['cib-com-nom'] = 'erreur.cib.nom'
  const taille = entier(s.communauteTaille)
  if (s.communaute && (taille === null || taille < 1)) e['cib-com-taille'] = 'erreur.cib.taille'
  const n = s.ofs && s.ofs.cle === cleComptage(t, s) ? s.ofs.n : null
  const quartier = t?.niveau === 'quartier'
  if (n === 0) e['cib-effectif'] = quartier ? 'erreur.cib.vide.quartier' : 'erreur.cib.vide'
  else if (s.communaute && n !== null && taille !== null && taille > n) e['cib-com-taille'] = quartier ? 'erreur.cib.trop.quartier' : 'erreur.cib.trop'
  return e
}

export function decrireCiblage(s: CiblageSaisi, t: (cle: TranslationKey, p?: Record<string, string | number>) => string): string {
  if (!s.actif) return ''
  const morceaux: string[] = []
  if (s.ageMin || s.ageMax) morceaux.push(s.ageMax ? t('cib.resume.ages', { min: s.ageMin || 16, max: s.ageMax }) : t('cib.resume.agesplus', { min: s.ageMin || 16 }))
  if (s.sexe) morceaux.push(t(`cib.resume.${s.sexe}`))
  if (s.nationalite) morceaux.push(t(`cib.resume.${s.nationalite}`))
  if (s.communaute) morceaux.push(t('cib.resume.com', { nom: s.communauteNom.trim(), n: s.communauteTaille.trim() }))
  return morceaux.join(', ')
}

function Choix({ nom, valeur, coche, onChoisir, titre, id }: { nom: string; valeur: string; coche: boolean; onChoisir: () => void; titre: string; id?: string }) {
  return (
    <label className={`flex items-center gap-2 rounded-lg border-2 px-3 py-2 cursor-pointer transition-colors ${coche ? 'border-ocean-dark bg-mist/40' : 'border-mist hover:border-sky'}`}>
      <input id={id} type="radio" name={nom} value={valeur} checked={coche} onChange={onChoisir} className="w-4 h-4 accent-ocean-dark shrink-0" />
      <span className="text-sm font-medium text-dark">{titre}</span>
    </label>
  )
}

export default function CiblagePopulation({
  valeur,
  onChange,
  territoire,
  erreur,
}: {
  valeur: CiblageSaisi
  onChange: (m: Partial<CiblageSaisi>) => void
  territoire: Territoire | undefined
  erreur: (cle: string) => string | undefined
}) {
  const { t, lang } = useLanguage()
  const cle = cleComptage(territoire, valeur)
  const comptage = valeur.ofs?.cle === cle ? valeur.ofs : undefined

  // Comptage OFS des personnes qui correspondent aux critères (sans la communauté), dès que le territoire est connu.
  // Un comptage manqué (null, gardé dans le brouillon) est retenté une fois à l'ouverture du formulaire : sinon un
  // échec passager, ou un fichier de données périmé en cache, rendrait le comptage indisponible pour toujours.
  const tente = useRef<string | null>(null)
  useEffect(() => {
    if (!valeur.actif || !territoire || !moteur.effectifCible) return
    if (comptage && (comptage.n !== null || tente.current === cle)) return
    tente.current = cle
    let annule = false
    let fini = false
    const c = versCiblage({ ...valeur, communaute: false }) ?? {}
    moteur
      .effectifCible(territoire, c)
      .then((n) => !annule && onChange({ ofs: { cle, n } }))
      .catch(() => !annule && onChange({ ofs: { cle, n: null } }))
      .finally(() => {
        fini = true
      })
    return () => {
      annule = true
      // Comptage interrompu avant sa réponse : il pourra être retenté.
      if (!fini && tente.current === cle) tente.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cle, valeur.actif])

  const nf = (n: number) => n.toLocaleString(lang === 'fr' ? 'fr-CH' : 'en-GB')
  const texteComptage = !territoire
    ? t('cib.effectif.choisir')
    : !moteur.effectifCible || comptage?.n === null
      ? t('cib.effectif.indispo')
      : comptage
        ? t(territoire.niveau === 'quartier' ? 'cib.effectif.quartier' : 'cib.effectif', { n: nf(comptage.n!) })
        : t('cib.effectif.attente')

  return (
    <section aria-labelledby="cib-titre" className="rounded-xl border border-mist p-4 sm:p-5">
      <label className="flex items-start gap-3 cursor-pointer">
        <input
          id="cib-actif"
          type="checkbox"
          checked={valeur.actif}
          onChange={(e) => onChange({ actif: e.target.checked })}
          className="mt-1 w-5 h-5 accent-ocean-dark shrink-0"
          aria-describedby="cib-aide"
        />
        <span className="min-w-0">
          <span id="cib-titre" className="block font-semibold text-dark">
            {t('cib.titre')}
          </span>
          <span id="cib-aide" className="block text-sm text-dark-light leading-relaxed">
            {t('cib.aide')}
          </span>
        </span>
      </label>

      {valeur.actif && (
        <div className="mt-5 space-y-5">
          <fieldset aria-describedby={decritPar('cib-age-aide', erreur('cib-age-max') && 'cib-age-max-erreur')}>
            <legend className="font-semibold text-dark">{t('cib.age.label')}</legend>
            <Aide id="cib-age-aide">{t('cib.age.aide')}</Aide>
            <div className="mt-2 grid grid-cols-2 gap-3 max-w-sm">
              <div className="min-w-0">
                <label htmlFor="cib-age-min" className="block text-sm font-medium text-dark">
                  {t('cib.age.de')}
                </label>
                <select id="cib-age-min" className="champ mt-1.5" value={valeur.ageMin || '16'} onChange={(e) => onChange({ ageMin: e.target.value === '16' ? '' : e.target.value })}>
                  {AGES_MIN.map((a) => (
                    <option key={a} value={String(a)}>
                      {t('cib.age.ans', { n: a })}
                    </option>
                  ))}
                </select>
              </div>
              <div className="min-w-0">
                <label htmlFor="cib-age-max" className="block text-sm font-medium text-dark">
                  {t('cib.age.a')}
                </label>
                <select
                  id="cib-age-max"
                  className="champ mt-1.5"
                  value={valeur.ageMax}
                  onChange={(e) => onChange({ ageMax: e.target.value })}
                  aria-invalid={erreur('cib-age-max') ? true : undefined}
                >
                  <option value="">{t('cib.age.sanslimite')}</option>
                  {AGES_MAX.map((a) => (
                    <option key={a} value={String(a)}>
                      {t('cib.age.ans', { n: a })}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <MessageErreur id="cib-age-max-erreur">{erreur('cib-age-max')}</MessageErreur>
          </fieldset>

          <fieldset>
            <legend className="font-semibold text-dark mb-2">{t('cib.nat.label')}</legend>
            <div className="flex flex-wrap gap-2">
              {(['', 'suisses', 'etrangers'] as const).map((n) => (
                <Choix key={n || 'toutes'} nom="cib-nat" valeur={n} coche={valeur.nationalite === n} onChoisir={() => onChange({ nationalite: n })} titre={t(n ? `cib.nat.${n}` : 'cib.nat.toutes')} />
              ))}
            </div>
          </fieldset>

          <fieldset>
            <legend className="font-semibold text-dark mb-2">{t('cib.sexe.label')}</legend>
            <div className="flex flex-wrap gap-2">
              {(['', 'femmes', 'hommes'] as const).map((s) => (
                <Choix key={s || 'tous'} nom="cib-sexe" valeur={s} coche={valeur.sexe === s} onChoisir={() => onChange({ sexe: s })} titre={t(s ? `cib.sexe.${s}` : 'cib.sexe.tous')} />
              ))}
            </div>
          </fieldset>

          <p id="cib-effectif" tabIndex={-1} aria-live="polite" className="text-sm text-dark rounded-lg bg-mist/40 px-3 py-2">
            {texteComptage}
          </p>
          <MessageErreur id="cib-effectif-erreur">{erreur('cib-effectif')}</MessageErreur>

          <div>
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                id="cib-com"
                type="checkbox"
                checked={valeur.communaute}
                onChange={(e) => onChange({ communaute: e.target.checked })}
                className="mt-1 w-5 h-5 accent-ocean-dark shrink-0"
                aria-describedby="cib-com-aide"
              />
              <span className="min-w-0">
                <span className="block font-semibold text-dark">{t('cib.com.label')}</span>
                <span id="cib-com-aide" className="block text-sm text-dark-light leading-relaxed">
                  {t('cib.com.aide')}
                </span>
              </span>
            </label>
            {valeur.communaute && (
              <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                <div className="min-w-0">
                  <label htmlFor="cib-com-nom" className="block text-sm font-medium text-dark">
                    {t('cib.com.nom')}
                  </label>
                  <input
                    id="cib-com-nom"
                    type="text"
                    maxLength={80}
                    className="champ mt-1.5"
                    value={valeur.communauteNom}
                    onChange={(e) => onChange({ communauteNom: e.target.value })}
                    aria-invalid={erreur('cib-com-nom') ? true : undefined}
                    aria-describedby={decritPar(erreur('cib-com-nom') && 'cib-com-nom-erreur')}
                  />
                  <MessageErreur id="cib-com-nom-erreur">{erreur('cib-com-nom')}</MessageErreur>
                </div>
                <div className="min-w-0">
                  <label htmlFor="cib-com-taille" className="block text-sm font-medium text-dark">
                    {t('cib.com.taille')}
                  </label>
                  <input
                    id="cib-com-taille"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    step={1}
                    className="champ mt-1.5"
                    value={valeur.communauteTaille}
                    onChange={(e) => onChange({ communauteTaille: e.target.value })}
                    aria-invalid={erreur('cib-com-taille') ? true : undefined}
                    aria-describedby={decritPar(erreur('cib-com-taille') && 'cib-com-taille-erreur')}
                  />
                  <MessageErreur id="cib-com-taille-erreur">{erreur('cib-com-taille')}</MessageErreur>
                </div>
              </div>
            )}
          </div>

          <p className="text-sm text-dark-light leading-relaxed">{t('cib.fiabilite')}</p>
        </div>
      )}
    </section>
  )
}
