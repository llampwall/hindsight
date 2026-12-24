// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * mapFileAddress3d.ts — the address of a match's map FILE (`serve_mapfile.go`): the same for every
 * match on the map, another one after a rebuild. The session cache files the decoded map under it,
 * and the map's textures come back from it (`texelRelease3d`) even when the match that loaded the
 * map is gone.
 */
import { api } from '@/lib/api/client'

/** mapFileAddress: the address for the match's `meshPath`; `meshPath` itself when the server does not say. */
export async function mapFileAddress(meshPath: string, signal: AbortSignal): Promise<string> {
  const match = meshPath.match(/^(.*)\/mesh\.glb(\?.*)?$/)
  if (!match) return meshPath
  try {
    const { path } = await api.get<{ path?: string }>(`${match[1]}/mesh/file${match[2] ?? ''}`, undefined, { signal })
    return path || meshPath
  } catch {
    return meshPath // the map is then this match's own, as its download will say if it is missing
  }
}
