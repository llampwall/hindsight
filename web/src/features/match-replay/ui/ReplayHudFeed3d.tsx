// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { WeaponIcon } from '@/components/ui/WeaponIcon'
import { teamTokenCssVar } from '@/features/match-view/teamSeriesColor'
import { displayPlayerName } from '@/lib/players/displayName'
import { REPLAY_TEXT, type ReplayLocale } from '../i18n/i18n'
import { KILL_FEED_ROW, KILL_FEED_TOP_SHARE, type readKillFeed } from '../model/hud3d_logic'
import type { PreparedCallouts } from '../model/mapCallouts'
import { locationNameOf, pingFeedText, type PingFeedRow } from '../model/replayPings'
import { FEED_EDGE_MARK, pingGlyphUrl, pingLineLook, pingPlateInk } from '../model/pingFeedLine'
import { MIRROR_STYLE, weaponFullIcon } from '../model/weaponFullIcon'
import { FEED_PLATE_GRAY_LINEAR, feedPlateAlpha, feedPlateShown } from '../model/feedBackground'
import { useReplay3dFeedBackground } from '../settings/useReplay3dFeedBackground'
import { GAME_TEXT, gameTextCss } from './hudFonts'
import { cuiInk } from './hudColors'
import { hudOpacityContext, quadBoostFilter } from '../model/hudOpacity'

/** The game's kill feed draws the FULL weapon (the silhouette, not the outline), pointing at
 *  the victim: the atlases point left, so a swapped atlas icon is mirrored. */
/** A line's plate (`model/feedBackground`): the game's gray, at the Event Feed Background Opacity,
 *  on the lines its Event Feed Background Mode picks. */
const FEED_PLATE_INK = cuiInk(FEED_PLATE_GRAY_LINEAR)


/**
 * The weapon icon is the screen's textured quad #6dac0aed under the root #deec81e9 bound to
 * `hudopacity` (CONFIRMED, `libtool cui 49050c80 -ink -hud-opacity=2`: running opacity 2), so above
 * HUD Opacity 100 the game draws it brighter (color x alpha, saturated): `quadBoostFilter`. The names
 * are glyph text, whose alpha clamps (0x141491cfc): the factor leaves them as they are.
 */
function FeedWeaponIcon({ url, tinted, label, color, boost }: { url: string; tinted?: boolean; label: string; color: string; boost?: string }) {
  const full = weaponFullIcon(url)
  return <WeaponIcon imageUrl={full.url} tinted={tinted} label={label} width={`${KILL_FEED_ROW.weaponIcon[0]}em`} height={`${KILL_FEED_ROW.weaponIcon[1]}em`} style={{ color, ...(full.mirrored ? MIRROR_STYLE : {}), ...(boost ? { filter: boost } : {}) }} />
}

/** The ping line's glyph: the game's `&killfeed_callout` icon (`model/pingFeedLine`), text-high, in
 *  the name's color. Nothing when the built set does not name it (never a stand-in). */
function PingGlyph({ color }: { color: string }) {
  const url = pingGlyphUrl()
  if (!url) return null
  const mask = `url("${url}") center / contain no-repeat`
  return <span aria-hidden data-it3d-ping-glyph style={{ display: 'inline-block', width: `${KILL_FEED_ROW.pingGlyph}em`, height: `${KILL_FEED_ROW.pingGlyph}em`, background: color, WebkitMask: mask, mask }} />
}

/** A row: its items centered, `itemGap` apart, inside its padding (`KILL_FEED_ROW`). */
const ROW_STYLE = { display: 'flex', alignItems: 'center', gap: `${KILL_FEED_ROW.itemGap}em`, padding: `${KILL_FEED_ROW.padY}em ${KILL_FEED_ROW.padX}em` } as const

type FeedRow = { kind: 'kill'; ms: number; row: ReturnType<typeof readKillFeed>[number] } | { kind: 'ping'; ms: number; row: PingFeedRow }

/**
 * The feed: kills and the viewpoint's team's pings in one list, as the game stacks them (Jordan's
 * capture slayer-onyx 00:40:29: "XBriBriXTia [glyph] Enemy at Top Mid" over a kill line), the
 * last four, oldest first.
 */
export function ReplayHudFeed3d({ fil, pings = [], callouts = null, locale, nameOfXuid, followedXuid = null }: { fil: ReturnType<typeof readKillFeed>; pings?: readonly PingFeedRow[]; callouts?: PreparedCallouts | null; locale: ReplayLocale; nameOfXuid?: (xuid: string) => string | null; followedXuid?: string | null }) {
  const rows: FeedRow[] = [
    ...fil.map((row) => ({ kind: 'kill' as const, ms: row.kill.replayMs, row })),
    ...pings.map((row) => ({ kind: 'ping' as const, ms: row.ping.ms, row })),
  ].sort((a, b) => a.ms - b.ms).slice(-4)
  const background = useReplay3dFeedBackground()
  // The HUD Opacity factor above the HUD group's CSS opacity (`hudOpacityContext`).
  const h = hudOpacityContext()
  const plateAlpha = feedPlateAlpha(background.opacity, h)
  const iconBoost = quadBoostFilter(h)
  return <div role="list" aria-label={REPLAY_TEXT[locale].killFeedTitle} style={{ position: 'absolute', left: `${KILL_FEED_ROW.left * 100}%`, top: `${KILL_FEED_TOP_SHARE * 100}%`, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: `${KILL_FEED_ROW.rowGap}em`, lineHeight: KILL_FEED_ROW.lineHeight, ...gameTextCss(GAME_TEXT.killFeed) }}>
    {rows.map((r, index) => {
      if (r.kind === 'ping') {
        const { ping, opacity } = r.row
        const text = pingFeedText(ping.enemies, locationNameOf(callouts, ping.location))
        // The followed player's own line: the blue plate, the white edge mark, the name in white.
        const look = pingLineLook(ping.xuid, followedXuid, teamTokenCssVar(true))
        return <div role="listitem" data-it3d-own-line={look.own ? '' : undefined} key={`ping-${ping.ms}-${ping.pinger}-${index}`} style={{ position: 'relative', ...ROW_STYLE, opacity }}>
          {feedPlateShown(background.mode, look.own) && <span aria-hidden style={{ position: 'absolute', inset: 0, zIndex: -1, background: pingPlateInk(look), opacity: plateAlpha }} />}
          {look.edge && <span aria-hidden data-it3d-edge-mark style={{ position: 'absolute', top: 0, bottom: 0, left: `${FEED_EDGE_MARK.left}em`, width: `${FEED_EDGE_MARK.width}em`, background: '#fff' }} />}
          <span style={{ color: look.nameColor }}>{displayPlayerName(ping.xuid ? nameOfXuid?.(ping.xuid) : null, ping.xuid ?? '')}</span>
          <PingGlyph color={look.nameColor} />
          <span>{text.enemy && <span style={{ color: teamTokenCssVar(false) }}>{text.enemy}</span>}{text.enemy && text.rest ? ' ' : ''}{text.rest && <span style={{ color: '#fff' }}>{text.rest}</span>}</span>
        </div>
      }
      const { kill: k, opacity, mine, killer, victim } = r.row
      return <div role="listitem" key={`${k.replayMs}-${k.xuid}-${k.victimXuid}-${index}`} style={{ position: 'relative', ...ROW_STYLE, opacity }}>
        {feedPlateShown(background.mode, mine) && <span aria-hidden style={{ position: 'absolute', inset: 0, zIndex: -1, background: FEED_PLATE_INK, opacity: plateAlpha }} />}
        <span style={{ color: teamTokenCssVar(killer) }}>{displayPlayerName(nameOfXuid?.(k.xuid), k.xuid)}</span>
        {k.weaponImageUrl && <FeedWeaponIcon url={k.weaponImageUrl} tinted={k.weaponTinted} label={k.weaponLabel || REPLAY_TEXT[locale].killFeedUnknownWeapon} color={teamTokenCssVar(killer)} boost={iconBoost} />}
        {k.victimGamertag && <span style={{ color: teamTokenCssVar(victim) }}>{displayPlayerName(k.victimGamertag, k.victimXuid)}</span>}
      </div>
    })}
  </div>
}
