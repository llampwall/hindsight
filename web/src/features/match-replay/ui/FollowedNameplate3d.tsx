// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * FollowedNameplate3d — the followed player's Halo Infinite nameplate over the 3D view, bottom left
 * (`NAMEPLATE_LAYOUT`): the card image, the emblem in its left square, the gamertag in the card's
 * text color and the service tag under it. DOM images only (no WebGL material, nothing compiled),
 * shown once `loadNameplates` has decoded them, so the card appears whole or not at all. A player
 * without a card, no followed player, or the drawer's Nameplate switch off draws nothing.
 */
import { useEffect, useState } from 'react'
import { EMPTY_NAMEPLATES, loadNameplates, NAMEPLATE_LAYOUT, nameplateFor, nameplateImage, type Nameplate, type NameplateIndex } from '../model/nameplates'
import { useNameplateShown, useNameplateTop } from '../settings/useReplayOverlays'
import { HUD_FONT_FAMILY } from './hudFonts'

/** useNameplates — the match's nameplates once fetched and decoded (empty until then, and for good offline). */
export function useNameplates(matchId: string | null | undefined): NameplateIndex {
  const [state, setState] = useState<{ id: string; index: NameplateIndex } | null>(null)
  useEffect(() => {
    if (!matchId) return
    let live = true
    void loadNameplates(matchId).then((index) => { if (live) setState({ id: matchId, index }) })
    return () => { live = false }
  }, [matchId])
  return state && state.id === matchId ? state.index : EMPTY_NAMEPLATES
}

/** A length as a share of the HUD's height (the HUD root is a size container, `cqh`). */
const cqh = (share: number) => `${share * 100}cqh`

export function FollowedNameplate3d({ matchId, xuid, gamertag }: { matchId: string | null | undefined; xuid: string | null | undefined; gamertag?: string | null }) {
  const shown = useNameplateShown()
  const atTop = useNameplateTop()
  const index = useNameplates(matchId)
  const plate = shown ? nameplateFor(index, xuid, gamertag) : null
  const card = plate ? nameplateImage(plate.image) : null
  if (!plate || !card) return null
  return <NameplateCard plate={plate} card={card} emblemSrc={nameplateImage(plate.emblem)?.src ?? null} atTop={atTop} />
}

/**
 * NameplateCard — the card as `FollowedNameplate3d` lays it out, for a plate whose images are in
 * (`card` gives its aspect; null takes the layout's). The HUD paint warm-up renders it with a sample
 * plate (`hudPaintWarm`).
 */
export function NameplateCard({ plate, card, emblemSrc, atTop }: { plate: Nameplate; card: { naturalWidth: number; naturalHeight: number } | null; emblemSrc: string | null; atTop: boolean }) {
  const L = NAMEPLATE_LAYOUT
  const aspect = card && card.naturalWidth > 0 && card.naturalHeight > 0 ? card.naturalWidth / card.naturalHeight : L.aspect
  const h = L.height
  const emblem = emblemSrc ? { src: emblemSrc } : null
  const service = plate.serviceTag?.trim() ?? ''
  return <div data-hud-nameplate={plate.gamertag} style={{ position: 'absolute', left: `${L.left * 100}%`, ...(atTop ? { top: `${L.top * 100}%` } : { bottom: `${L.bottom * 100}%` }), height: cqh(h), width: cqh(h * aspect), lineHeight: 1, fontFamily: HUD_FONT_FAMILY, textShadow: 'none' }}>
    <div style={{ position: 'absolute', inset: 0, background: L.backing }} />
    <img src={plate.image} alt="" draggable={false} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />
    {emblem && <img src={emblem.src} alt="" draggable={false} style={{ position: 'absolute', left: cqh(h * L.emblemInset), top: cqh(h * L.emblemInset), width: cqh(h * (1 - 2 * L.emblemInset)), height: cqh(h * (1 - 2 * L.emblemInset)) }} />}
    <div style={{ position: 'absolute', left: cqh(h * L.textLeft), right: cqh(h * 0.1), top: 0, bottom: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: cqh(h * L.tagEm * 0.15), whiteSpace: 'nowrap', overflow: 'hidden', color: plate.textColor || '#ffffff' }}>
      <span style={{ fontSize: cqh(h * L.tagEm), fontWeight: 600 }}>{plate.gamertag}</span>
      {service && <span style={{ fontSize: cqh(h * L.serviceEm), fontWeight: 500, opacity: L.serviceAlpha }}>{service.toUpperCase()}</span>}
    </div>
  </div>
}
