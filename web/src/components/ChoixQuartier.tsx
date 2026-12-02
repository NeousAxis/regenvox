import { useEffect, useState } from 'react'
import { useLanguage } from '../i18n/LanguageContext'
import { Aide } from './Champ'

// Choix facultatif d'un quartier, pour les villes dont la statistique publique donne des chiffres par quartier
// (liste dans quartiers_index.json, produite par scripts/decouper_donnees.ts à partir de data/quartiers_ch.json).

export interface QuartierChoisi {
  id: string
  nom: string
}

interface VilleQuartiers {
  num: number
  nom: string
  quartiers: QuartierChoisi[]
}

let chargement: Promise<VilleQuartiers[]> | null = null

export function chargerQuartiers(): Promise<VilleQuartiers[]> {
  if (!chargement) {
    chargement = fetch(`${import.meta.env.BASE_URL}quartiers_index.json`, { cache: 'no-cache' })
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status))
        return r.json() as Promise<unknown>
      })
      .then((donnees) => {
        if (!Array.isArray(donnees)) throw new Error('format')
        return donnees
          .filter((v): v is VilleQuartiers => typeof v === 'object' && v !== null && typeof v.num === 'number' && typeof v.nom === 'string' && Array.isArray(v.quartiers))
          .map((v) => ({
            num: v.num,
            nom: v.nom,
            quartiers: v.quartiers.filter((q): q is QuartierChoisi => typeof q?.id === 'string' && typeof q?.nom === 'string'),
          }))
      })
    chargement.catch(() => {
      chargement = null
    })
  }
  return chargement
}

export default function ChoixQuartier({
  communeNum,
  valeur,
  onChange,
}: {
  communeNum: number
  valeur: QuartierChoisi | null
  onChange: (q: QuartierChoisi | null) => void
}) {
  const { t, lang } = useLanguage()
  const [ville, setVille] = useState<VilleQuartiers | null>(null)

  useEffect(() => {
    let actif = true
    setVille(null)
    chargerQuartiers()
      .then((villes) => {
        if (actif) setVille(villes.find((v) => v.num === communeNum) ?? null)
      })
      .catch(() => {
        // Sans liste des quartiers, la simulation porte sur toute la commune, comme avant.
      })
    return () => {
      actif = false
    }
  }, [communeNum])

  if (!ville || ville.quartiers.length === 0) return null
  const tries = [...ville.quartiers].sort((a, b) => a.nom.localeCompare(b.nom, lang))
  return (
    <div>
      <label htmlFor="pop-quartier" className="block font-semibold text-dark">
        {t('pop.quartier.label')}
      </label>
      <Aide id="pop-quartier-aide">{t('pop.quartier.aide', { ville: ville.nom })}</Aide>
      <select
        id="pop-quartier"
        className="champ mt-2"
        value={valeur?.id ?? ''}
        aria-describedby="pop-quartier-aide"
        onChange={(e) => {
          const q = ville.quartiers.find((x) => x.id === e.target.value)
          onChange(q ? { id: q.id, nom: q.nom } : null)
        }}
      >
        <option value="">{t('pop.quartier.toute')}</option>
        {tries.map((q) => (
          <option key={q.id} value={q.id}>
            {q.nom}
          </option>
        ))}
      </select>
    </div>
  )
}
