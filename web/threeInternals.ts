// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * threeInternals.ts: three r170's WebGLRenderer keeps its parts in closure variables, and our draw path
 * (src/features/match-replay/scene3d/flatDraw3d.ts) needs a few of them. This build-time patch adds one
 * accessor object, `renderer.__it3dInternals`, declares in three's constructors every field that three or
 * we put on an object later (`FIELDS`), and has every object keep the list of its shown children (`SHOWN`) and of all that
 * draws under it (`DRAWS`). Listed in
 * third_party/README.md. A three upgrade that moves the anchor fails the build here, rather than turning
 * the path off unseen. The dev server pre-bundles three without it: three then draws everything.
 */
const FILE = /[\\/]three[\\/]build[\\/]three\.module\.js$/
const ANCHOR = '\t\tinitGLContext();\n\n\t\t// xr\n'
const PATCH = `\t\tinitGLContext();

\t\t// it3d (web/threeInternals.ts): what our own draw path reads.
\t\tthis.__it3dInternals = {
\t\t\tget renderState() { return currentRenderState; },
\t\t\tget textures() { return textures; },
\t\t\tget materials() { return materials; },
\t\t\tget attributes() { return attributes; },
\t\t\tget clipping() { return clipping; },
\t\t\tget clippingEnabled() { return _clippingEnabled; },
\t\t\tget envMaps() { return cubeuvmaps; },
\t\t\tget cubeMaps() { return cubemaps; },
\t\t\tforget() { _currentMaterialId = - 1; _currentCamera = null; },
\t\t\tunwind() { const left = renderStateStack.length; renderStateStack.length = 0; renderListStack.length = 0; currentRenderState = null; currentRenderList = null; return left; },
\t\t};

\t\t// xr
`

/**
 * An object's fields in the order they were added are its layout, and a line of code that has met more than four layouts
 * looks every field up in a table from then on. Marks and hooks put on some objects and not on others, in whatever order,
 * gave plain meshes alone 38 layouts: a fifth of the draw thread went into those lookups (docs/FRAME-RATE.md, section 17).
 * Declared here, all objects of a class have one. A new mark on three's objects goes into this list.
 */
const symbols = (...names: string[]) => names.map((n) => `this[ Symbol.for( '${n}' ) ] = undefined;`)
const itself = (...names: string[]) => names.map((n) => `this.${n} = this.${n};`)
const empty = (...names: string[]) => names.map((n) => `this.${n} = undefined;`)
const lines = (l: string[]) => l.map((s) => `\t\t${s}\n`).join('')
const FIELDS: [anchor: string, patch: string][] = [
  ['\t\tthis.animations = [];\n\n\t\tthis.userData = {};\n', lines([
    ...empty('_listeners', 'customDepthMaterial', 'customDistanceMaterial'), ...itself('onBeforeRender', 'onAfterRender', 'onBeforeShadow', 'onAfterShadow', 'raycast'),
    ...symbols('it3dWalkReached', 'it3dRigRefreshed', 'it3dBareBone', 'afterAoMoved', 'flatDraws'),
  ])],
  ['\t\tthis.bindMatrixInverse = new Matrix4();\n', lines(empty('skeleton'))],
  ['\t\tthis.drawRange = { start: 0, count: Infinity };\n\n\t\tthis.userData = {};\n', lines([...empty('_listeners', 'boundsTree', '_maxInstanceCount'), ...symbols('flatDrawGeometry')])],
  ['\t\tthis._alphaTest = 0;\n', lines([...empty('_listeners', 'defaultAttributeValues'), ...itself('onBeforeCompile', 'customProgramCacheKey'), ...symbols('flatDrawStill')])],
  ['\t\tthis.version = 0;\n\t\tthis.onUpdate = null;\n', lines([...empty('_listeners'), ...symbols('flatDrawTexture', 'flatDrawPinned')])],
]

/**
 * THE CHILDREN THAT SHOW. Every render, the shadow map and our own walks went past each hidden object to read that it is
 * hidden: about 5,000 of them beside 1,500 shown in a Live Fire fight, five or six times a picture. Each object now keeps the
 * list of its shown children, and the walks go over that. A child that joins or leaves drops the list. A child's `visible`
 * counts how many children differ from the list (`it3dOff`), so one hidden and shown again before anyone walks leaves it good:
 * that fight has 180 of those a picture (the shells over the armor, pools that hide everything and show what they use) and
 * less than one change that stays. `visible` is a getter and a setter over the field `it3dVisible`: code that runs per object
 * per picture reads the field. A list given to `children` whole is noticed by itself; code that edits one in place calls
 * `forgetShown` (src/features/match-replay/scene3d/shownChildren3d.ts, which our own walks go through).
 */
const SHOWN = `let _object3DId = 0;

// it3d (web/threeInternals.ts): the children that show, kept by each parent.
const it3dNone = [];
const it3dBare = Symbol.for( 'it3dBareBone' );
const it3dShows = ( o ) => o.it3dVisible !== false;
const it3dPoses = ( o ) => o.it3dVisible !== false || o[ it3dBare ] === true;
let it3dMode = 0;

const it3dLists = {
	shown: it3dShownOf,
	posed: it3dPosedOf,
	draws: it3dDrawsOf,
	forget: it3dForget,
	// 0: the kept lists. 1: the same, each compared with one made anew before it is used (\`faults\`). 2: no lists, every child is walked.
	// 3: the lists of shown children, walked where the list of what draws would do.
	get mode() { return it3dMode; },
	set mode( value ) { it3dMode = value; },
	// What the next render draws, in place of its scene's own list. Taken once.
	get given() { return it3dGiven; },
	set given( value ) { it3dGiven = value; },
	gathered: 0,
	built: 0,
	read: 0,
	checked: 0,
	faults: {},
};

function it3dShownOf( object ) {

	return it3dMode !== 1 && it3dMode !== 2 && object.it3dShown !== null && object.it3dOff === 0 && object.it3dFrom === object.children ? object.it3dShown : it3dListOf( object, false );

}

// The shown children and the hidden bones whose places still count (bareBones3d.ts).
function it3dPosedOf( object ) {

	return it3dMode !== 1 && it3dMode !== 2 && object.it3dShown !== null && object.it3dOff === 0 && object.it3dFrom === object.children ? object.it3dPosed : it3dListOf( object, true );

}

function it3dListOf( object, posed ) {

	const all = object.children;
	if ( it3dMode === 2 ) return all;

	let hidden = 0, bare = 0;

	for ( let i = 0, l = all.length; i < l; i ++ ) {

		if ( all[ i ].it3dVisible === false ) {

			hidden ++;
			if ( all[ i ][ it3dBare ] === true ) bare ++;

		}

	}

	// A new list each time: a walk still going over the old one keeps what it held.
	const shown = all.length === 0 ? it3dNone : hidden === 0 ? all : all.filter( it3dShows );
	const poses = bare === 0 ? shown : bare === hidden ? all : all.filter( it3dPoses );

	if ( it3dMode === 1 && object.it3dShown !== null && object.it3dOff === 0 && object.it3dFrom === all ) {

		it3dLists.checked ++;
		if ( ! it3dDiffer( object.it3dShown, shown ) && ! it3dDiffer( object.it3dPosed, poses ) ) return posed ? object.it3dPosed : object.it3dShown;
		const name = object.type + ' ' + ( object.name || ( object.parent !== null ? 'in ' + ( object.parent.name || object.parent.type ) : 'at the top' ) );
		it3dLists.faults[ name ] = ( it3dLists.faults[ name ] || 0 ) + 1;

	}

	it3dLists.built ++;
	it3dLists.read += all.length;
	for ( let i = 0, l = all.length; i < l; i ++ ) all[ i ].it3dListed = all[ i ].it3dVisible !== false;
	object.it3dOff = 0;
	object.it3dShown = shown;
	object.it3dPosed = poses;
	object.it3dFrom = all;
	// The list may be \`children\` itself, changed in place: what draws under it is looked for again all the same.
	object.it3dDrawn = null;
	return posed ? poses : shown;

}

function it3dDiffer( a, b ) {

	if ( a.length !== b.length ) return true;
	for ( let i = 0; i < a.length; i ++ ) if ( a[ i ] !== b[ i ] ) return true;
	return false;

}
`
/**
 * WHAT DRAWS. Half of the objects those lists still hold draw nothing: bones, groups, a map's empty nodes. Each object also
 * keeps the flat list of the meshes, lines, points, sprites and lights under it, itself first, in the order a walk meets
 * them, and a pass goes over that instead of a walk. Whatever changes the children that show marks the object and those above
 * it (`it3dStale`) up to the first already marked; at its next use a marked object asks its marked children again, and makes
 * its own list again only if one of theirs, or its shown children, changed.
 *  - A child's list is newer than this one when its count (`it3dMade`) is: one list may be asked for through two parents (a
 *    pass that draws a few objects of the scene lends them to a group of its own).
 *  - Such a lent child's changes mark its real parent, never the borrower: a borrower's list is looked through at every use.
 *  - A `Group` with a draw order, or an LOD, cannot be told in a flat list: `null` then, and the pass walks.
 */
const DRAWS = `
const it3dWalked = [];
let it3dGiven = null;
let it3dCount = 0;

const it3dIsDrawn = ( o ) => o.isMesh === true || o.isLight === true || o.isLine === true || o.isPoints === true || o.isSprite === true;
const it3dNeedsWalk = ( o ) => o.isLOD === true || ( o.isGroup === true && o.renderOrder !== 0 );

function it3dMark( object ) {

	while ( object !== null && object.it3dStale === false ) {

		object.it3dStale = true;
		object = object.parent;

	}

}

function it3dForget( object ) {

	object.it3dShown = null;
	it3dMark( object );

}

function it3dDrawsOf( object ) {

	if ( it3dMode > 1 ) return null;
	const kept = object.it3dStale === false && object.it3dDraws !== null && object.it3dFrom === object.children ? object.it3dDraws : it3dGather( object );
	const draws = it3dMode === 1 ? it3dCheckDraws( object, kept ) : kept;
	return draws === it3dWalked ? null : draws;

}

function it3dGather( object ) {

	const shown = it3dShownOf( object );
	let again = object.it3dDraws === null || object.it3dDrawn !== shown, lent = false;

	for ( let i = 0, l = shown.length; i < l; i ++ ) {

		const child = shown[ i ];
		if ( child.parent !== object ) lent = true;

		if ( child.children.length > 0 ) {

			if ( child.it3dStale === true || child.it3dDraws === null ) it3dGather( child );

		} else if ( child.it3dStale === true ) {

			// Without children it is asked for no list: its parent reads it itself.
			child.it3dStale = false;
			if ( child.it3dDraws !== null ) {

				child.it3dDraws = null;
				child.it3dMade = ++ it3dCount;

			}

		}

		if ( child.it3dMade > object.it3dMade ) again = true;

	}

	if ( again === true ) {

		const draws = [];
		let walked = it3dNeedsWalk( object );
		if ( it3dIsDrawn( object ) ) draws.push( object );

		for ( let i = 0, l = shown.length; i < l; i ++ ) {

			const child = shown[ i ];

			if ( child.children.length === 0 ) {

				if ( it3dIsDrawn( child ) ) draws.push( child );

			} else if ( child.it3dDraws === it3dWalked ) {

				walked = true;

			} else {

				const own = child.it3dDraws;
				for ( let k = 0, n = own.length; k < n; k ++ ) draws.push( own[ k ] );

			}

		}

		it3dLists.gathered ++;
		object.it3dDraws = walked ? it3dWalked : draws;
		object.it3dDrawn = shown;
		object.it3dMade = ++ it3dCount;

	}

	object.it3dStale = lent;
	if ( lent === true ) object.it3dShown = null;
	return object.it3dDraws;

}

// Mode 1: the kept list against a walk over every child.
function it3dCheckDraws( object, kept ) {

	const draws = [];
	let walked = false;

	const visit = ( o ) => {

		if ( it3dNeedsWalk( o ) && ( o === object || o.children.length > 0 ) ) walked = true;
		if ( it3dIsDrawn( o ) ) draws.push( o );
		for ( let i = 0, l = o.children.length; i < l; i ++ ) if ( o.children[ i ].it3dVisible !== false ) visit( o.children[ i ] );

	};

	visit( object );
	it3dLists.checked ++;
	if ( walked ? kept === it3dWalked : kept !== it3dWalked && ! it3dDiffer( kept, draws ) ) return kept;
	const name = 'draws of ' + object.type + ' ' + ( object.name || 'without a name' );
	it3dLists.faults[ name ] = ( it3dLists.faults[ name ] || 0 ) + 1;
	return walked ? it3dWalked : draws;

}
`
/** A walk over the children goes over those that show; `flat`: and not at all where the object stands alone. */
const WALK = (at: string, call: string, of: string, flat = false): [from: string, to: string] => {
  const loop = (list: string, does: string) => `${at}const children = ${list};\n\n${at}for ( let i = 0, l = children.length; i < l; i ++ ) {\n\n${at}\t${does}`
  return [loop(`${of}.children`, call), (flat ? `${at}if ( alone === true ) return;\n\n` : '') + loop(`it3dShownOf( ${of} )`, flat ? call.replace(' );', ', false );') : call)]
}
const LISTS: [from: string, to: string][] = [
  ['let _object3DId = 0;\n', SHOWN + DRAWS],
  ['\t\tthis.layers = new Layers();\n\t\tthis.visible = true;\n', '\t\tthis.layers = new Layers();\n\t\tthis.it3dVisible = true;\n\t\tthis.it3dListed = true;\n\t\tthis.it3dOff = 0;\n\t\tthis.it3dShown = null;\n\t\tthis.it3dPosed = null;\n\t\tthis.it3dFrom = null;\n\t\tthis.it3dStale = true;\n\t\tthis.it3dDraws = null;\n\t\tthis.it3dDrawn = null;\n\t\tthis.it3dMade = 0;\n'],
  ['\tonBeforeShadow( /* renderer, object, camera, shadowCamera, geometry, depthMaterial, group */ ) {}\n', `\tget visible() {

		return this.it3dVisible;

	}

	set visible( value ) {

		const was = this.it3dVisible;
		if ( was === value ) return;
		this.it3dVisible = value;
		const shows = value !== false;
		if ( this.parent === null || shows === ( was !== false ) ) return;
		// \`it3dListed\`: whether it showed when its parent's list was made.
		this.parent.it3dOff += shows === this.it3dListed ? - 1 : 1;
		it3dMark( this.parent );

	}

	onBeforeShadow( /* renderer, object, camera, shadowCamera, geometry, depthMaterial, group */ ) {}
`],
  ['\t\t\tobject.parent = this;\n\t\t\tthis.children.push( object );\n', '\t\t\tobject.parent = this;\n\t\t\tthis.children.push( object );\n\t\t\tit3dForget( this );\n'],
  ['\t\tobject.parent = this;\n\t\tthis.children.push( object );\n', '\t\tobject.parent = this;\n\t\tthis.children.push( object );\n\t\tit3dForget( this );\n'],
  ['\t\t\tthis.children.splice( index, 1 );\n', '\t\t\tthis.children.splice( index, 1 );\n\t\t\tit3dForget( this );\n'],
  // The two passes over what draws. `alone`: from a flat list, which holds the object's children too.
  ['\t\t\t\trenderObject( scene, camera, shadow.camera, light, this.type );\n', '\t\t\t\tit3dCastAll( scene, camera, shadow.camera, light, this.type );\n'],
  ['\tfunction renderObject( object, camera, shadowCamera, light, type ) {\n\n\t\tif ( object.visible === false ) return;\n', `\tfunction it3dCastAll( scene, camera, shadowCamera, light, type ) {

		const draws = scene.it3dVisible === false ? it3dNone : it3dDrawsOf( scene );
		if ( draws === null ) renderObject( scene, camera, shadowCamera, light, type, false );
		else for ( let i = 0, l = draws.length; i < l; i ++ ) renderObject( draws[ i ], camera, shadowCamera, light, type, true );

	}

	function renderObject( object, camera, shadowCamera, light, type, alone ) {

		if ( object.it3dVisible === false ) return;
`],
  ['\t\t\tprojectObject( scene, camera, 0, _this.sortObjects );\n', '\t\t\tit3dProjectAll( scene, camera, _this.sortObjects );\n'],
  ['\t\tfunction projectObject( object, camera, groupOrder, sortObjects ) {\n\n\t\t\tif ( object.visible === false ) return;\n', `\t\tfunction it3dProjectAll( scene, camera, sortObjects ) {

			const given = it3dGiven;
			it3dGiven = null;
			const draws = scene.it3dVisible === false ? it3dNone : given !== null ? given : it3dDrawsOf( scene );
			if ( draws === null ) projectObject( scene, camera, 0, sortObjects, false );
			else for ( let i = 0, l = draws.length; i < l; i ++ ) projectObject( draws[ i ], camera, 0, sortObjects, true );

		}

		function projectObject( object, camera, groupOrder, sortObjects, alone ) {

			if ( object.it3dVisible === false ) return;
`],
  WALK('\t\t', 'children[ i ].traverseVisible( callback );', 'this'),
  WALK('\t\t', 'renderObject( children[ i ], camera, shadowCamera, light, type );', 'object', true),
  WALK('\t\t\t', 'projectObject( children[ i ], camera, groupOrder, sortObjects );', 'object', true),
  ['Object3D.DEFAULT_UP = /*@__PURE__*/ new Vector3( 0, 1, 0 );\n', 'Object3D.DEFAULT_UP = /*@__PURE__*/ new Vector3( 0, 1, 0 );\nObject3D.it3dLists = it3dLists;\n'],
]

/** Three's own two stand-in meshes are made before anyone gives `Mesh` another `raycast` (mapModel.ts does): they ask the class, not the field above. */
const SWAPS: [from: string, to: string][] = [
  ['_mesh$1.raycast( raycaster', 'Mesh.prototype.raycast.call( _mesh$1, raycaster'],
  ['_mesh.raycast( raycaster', 'Mesh.prototype.raycast.call( _mesh, raycaster'],
  ['delete geometry._maxInstanceCount;', 'geometry._maxInstanceCount = undefined;'],
]

export function patchThree(code: string, fields = true): string {
  let out = code.replace(/\r\n/g, '\n')
  const swap = (from: string, to: string) => {
    const parts = out.split(from)
    if (parts.length !== 2) throw new Error(`threeInternals: ${JSON.stringify(from)} is not in three.module.js exactly once (three upgraded?)`)
    out = parts.join(to)
  }
  swap(ANCHOR, PATCH)
  if (fields) for (const [anchor, patch] of FIELDS) swap(anchor, anchor + patch)
  for (const [from, to] of SWAPS) swap(from, to)
  for (const [from, to] of LISTS) swap(from, to)
  return out
}

/** `fields` off: without the declared fields, for the drawing bench to time what they save. */
export function threeInternals(fields = true) {
  return {
    name: 'it3d-three-internals',
    enforce: 'pre' as const,
    transform(code: string, id: string) {
      return FILE.test(id.split('?')[0]) ? { code: patchThree(code, fields), map: null } : null
    },
  }
}
