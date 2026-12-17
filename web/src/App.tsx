// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * App — the whole standalone page, routed: the broadcast Home (`HomeScreen`) at `#/`, the
 * match select page (`MatchSelectScreen`) at `#/matches`, and a match view
 * (`MatchViewScreen`) at `#/matches/<id>` that mounts the lifted 3D scene over real server
 * data. No router dependency is installed, so this is a minimal hand-rolled hash router.
 */
import { lazy, Suspense, useEffect, useState } from 'react'

import { HomeScreen } from './screens/HomeScreen'
import { MatchSelectScreen } from './screens/MatchSelectScreen'
import { MatchViewScreen } from './screens/MatchViewScreen'
import { OptimizeBanner } from './ui/OptimizeBanner'
import { SetupGate } from './screens/SetupGate'
import { publishAppState } from './lib/appState'

// The WebGPU measurement lab (`tools/theater.mjs lab`): lazy, so neither it nor `three/webgpu`
// is in the viewer's bundle or load. Linked from no UI.
const WebGpuLabScreen = lazy(() => import('./lab/WebGpuLabScreen'))

export type Route = { name: 'home' } | { name: 'list' } | { name: 'match'; matchId: string } | { name: 'lab'; query: string }

export function parseHash(hash: string): Route {
  // A query on the route (the sign-in link's `?signin=1`) is read by the page itself, not
  // matched here: without dropping it, `#/matches?signin=1` fell through to Home.
  const path = hash.replace(/^#/, '').split('?')[0] || '/'
  if (/^\/lab\/webgpu\/?$/.test(path)) return { name: 'lab', query: hash.split('?')[1] ?? '' }
  const match = /^\/matches\/([^/]+)\/?$/.exec(path)
  if (match) return { name: 'match', matchId: decodeURIComponent(match[1]) }
  if (/^\/matches\/?$/.test(path)) return { name: 'list' }
  return { name: 'home' }
}

function useHashRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash))
  useEffect(() => {
    const onHashChange = () => setRoute(parseHash(window.location.hash))
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])
  return route
}

function navigate(path: string): void {
  window.location.hash = path
}

export function App() {
  const route = useHashRoute()
  // The route for tools (`window.__it3dState`); a match route's stages come from PreGameScreen.
  const routeKey = route.name === 'match' ? `match:${route.matchId}` : route.name === 'lab' ? `lab:${route.query}` : route.name
  useEffect(() => {
    if (route.name === 'match') publishAppState({ route: 'match', matchId: route.matchId })
    else publishAppState({ route: route.name })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey])

  return (
    <SetupGate>
      <OptimizeBanner />
      {route.name === 'lab' ? (
        <Suspense fallback={null}><WebGpuLabScreen query={route.query} /></Suspense>
      ) : route.name === 'match' ? (
        <MatchViewScreen matchId={route.matchId} onBack={() => navigate('/matches')} />
      ) : route.name === 'list' ? (
        <MatchSelectScreen />
      ) : (
        <HomeScreen />
      )}
    </SetupGate>
  )
}
