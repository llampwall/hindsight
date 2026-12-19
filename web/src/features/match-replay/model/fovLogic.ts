// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * fovLogic.ts — THE FIELD OF VIEW of the 3D replay, pure functions of the frame.
 *
 * The game setting `s` (65 to 120 degrees) is the HORIZONTAL angle of a 4:3 frame: that is the
 * camera's own field, independent of the window shape. The game then draws only a fraction of
 * that camera's vertical angle (`DRAWN_VFOV_FRACTION`, CONFIRMED from the exe), and the drawn
 * horizontal follows whatever the window's aspect is (three.js's own `PerspectiveCamera`
 * behavior: vertical is the camera's field, horizontal divides by aspect). The 3D camera carries
 * the drawn VERTICAL angle, computed here by `verticalFovOf`; the scope zoom multiplies from this
 * base (`scopeLogic`), and the first-person rig (`FirstPersonArms3d`) counter-scales to its
 * setting base (`viewmodelScale`) to keep the weapon size placed at the eye.
 */

/** The lower bound of the game field setting, in degrees (tag `glca` "horizontal fov bounds"). */
export const GAME_FOV_MIN = 65
/** The upper bound of the game field setting, in degrees (tag `glca` "horizontal fov bounds"). */
export const GAME_FOV_MAX = 120
/**
 * The default field setting used by this app, in degrees: 108, Jordan's own game setting, the
 * field every reference tour under map_reference was recorded at. The tag's own default
 * (`glca` "horizontal fov bounds") is 78; 108 is the owner's setting, not the game's default.
 */
export const GAME_FOV_DEFAULT = 108

/**
 * The fraction of the camera's vertical angle the game actually draws (CONFIRMED, exe constant
 * at .rdata 0x143cd8a74, applied at 0x1405daa3c).
 */
const DRAWN_VFOV_FRACTION = 0.785

/**
 * verticalFovOf gives the drawn VERTICAL angle in degrees for the game field setting `gameFovDeg`
 * (a 4:3 horizontal angle): the camera's own vertical half-field is atan(0.75 * tan(s/2)) (the
 * half-fields compare by tangent, 4:3 ratio), and the game draws `DRAWN_VFOV_FRACTION` of that
 * full vertical angle.
 */
export function verticalFovOf(gameFovDeg: number): number {
  const demi = (gameFovDeg * Math.PI) / 360
  const cameraVertical = 2 * Math.atan(Math.tan(demi) * 0.75)
  return (DRAWN_VFOV_FRACTION * cameraVertical * 180) / Math.PI
}

/**
 * viewmodelScale gives the scale factor of a rig set to a vertical field
 * `viewmodelFovDeg` to carry it under a vertical field `cameraFovDeg`: the projected size
 * of an object at fixed distance follows the half-field (tangent).
 */
export function viewmodelScale(cameraFovDeg: number, viewmodelFovDeg: number): number {
  return Math.tan((cameraFovDeg * Math.PI) / 360) / Math.tan((viewmodelFovDeg * Math.PI) / 360)
}
