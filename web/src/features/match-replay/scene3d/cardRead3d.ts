// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * cardRead3d.ts — A SMALL PICTURE'S BYTES, READ SO THAT ONLY THIS THREAD WAITS FOR THE CARD.
 *
 * A 2D canvas asked for a picture's pixels makes the browser read them from the card at once. Its one graphics
 * thread does that, the thread that also carries out every call of the scene and puts the window on screen, and
 * it stands still until the card has finished all it was given: 3.4 to 3.8 ms a read, 85% of it waiting, 10 to
 * 15% of that thread's time (Live Fire, High, 2026-12-25; docs/FRAME-RATE.md section 18).
 *
 * Here the picture is copied on the card into a texture of a small WebGL context this thread owns, the card is
 * told to copy that into a buffer, and a fence goes in behind. The buffer is asked for only once the fence has
 * passed, when its bytes are there, so the graphics thread never waits; this one sleeps between looks.
 */

type Bytes = Uint8Array<ArrayBuffer>

/** The longest a fence is waited for (ms); past it this way is given up for good. */
const GIVE_UP_MS = 1000

export class CardRead {
  private readonly gl: WebGL2RenderingContext
  private readonly frame: WebGLFramebuffer
  private readonly pack: WebGLBuffer
  private texture: WebGLTexture | null = null
  private width = 0
  private height = 0

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl
    this.frame = gl.createFramebuffer()
    this.pack = gl.createBuffer()
  }

  /** open: a reader with a context of its own (on the browser's default card, as the scene's), or null where there is none. */
  static open(): CardRead | null {
    try {
      const gl = new OffscreenCanvas(1, 1).getContext('webgl2', { antialias: false, depth: false, stencil: false })
      return gl ? new CardRead(gl) : null
    } catch {
      return null
    }
  }

  /** bytes: the picture's RGBA rows, top row first; null when the card did not answer. One call at a time. */
  async bytes(picture: ImageBitmap): Promise<Bytes | null> {
    const { gl } = this
    const { width, height } = picture
    const first = width !== this.width || height !== this.height
    if (first) this.resize(width, height)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, picture)
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, 0)
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    if (!fence) return null
    gl.flush()
    const asked = performance.now()
    let state: number = gl.TIMEOUT_EXPIRED
    while (state === gl.TIMEOUT_EXPIRED && performance.now() - asked < GIVE_UP_MS) {
      await new Promise((resolve) => setTimeout(resolve, 1))
      state = gl.clientWaitSync(fence, 0, 0)
    }
    gl.deleteSync(fence)
    if (state !== gl.ALREADY_SIGNALED && state !== gl.CONDITION_SATISFIED) return null
    const out = new Uint8Array(width * height * 4)
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out)
    // Asking for an error is one more trip behind the scene's calls, so only the first picture of a size pays it.
    return first && gl.getError() !== gl.NO_ERROR ? null : out
  }

  /** resize: a texture and a buffer for `width` x `height`. All stay bound: nothing else uses this context. */
  private resize(width: number, height: number): void {
    const { gl } = this
    gl.deleteTexture(this.texture)
    this.texture = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, this.texture)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.frame)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texture, 0)
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pack)
    gl.bufferData(gl.PIXEL_PACK_BUFFER, width * height * 4, gl.STREAM_READ)
    this.width = width
    this.height = height
  }
}

/**
 * PictureRead: a picture's bytes through `CardRead`, or through a 2D canvas where there is no such context, for
 * good once it failed, and for one picture when the console asks (`answerByCanvas`, cullAnswer3d).
 */
export class PictureRead {
  private card: CardRead | null
  private sheet: OffscreenCanvasRenderingContext2D | null = null

  constructor(card: CardRead | null = CardRead.open()) {
    this.card = card
  }

  /** bytes: RGBA rows, top row first, or null when neither way works. */
  async bytes(picture: ImageBitmap, byCanvas = false): Promise<Bytes | Uint8ClampedArray | null> {
    if (this.card && !byCanvas) {
      const got = await this.card.bytes(picture).catch(() => null)
      if (got) return got
      this.card = null
    }
    return this.bySheet(picture)
  }

  private bySheet(picture: ImageBitmap): Uint8ClampedArray | null {
    const { width, height } = picture
    // A canvas kept in main memory: the one wait is the picture's own read.
    if (!this.sheet || this.sheet.canvas.width !== width || this.sheet.canvas.height !== height) {
      this.sheet = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })
    }
    if (!this.sheet) return null
    this.sheet.globalCompositeOperation = 'copy'
    this.sheet.drawImage(picture, 0, 0)
    return this.sheet.getImageData(0, 0, width, height).data
  }
}
