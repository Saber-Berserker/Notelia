import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  const raw = Buffer.alloc(height * (1 + width * 4))
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0
    rgba.copy(raw, y * (1 + width * 4) + 1, y * width * 4, (y + 1) * width * 4)
  }
  const idat = zlib.deflateSync(raw, { level: 9 })
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))])
}

function packIco(pngBuffers, sizes) {
  const count = pngBuffers.length
  const header = Buffer.alloc(6 + count * 16)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(count, 4)
  let offset = header.length
  for (let i = 0; i < count; i++) {
    const s = sizes[i]
    const b = pngBuffers[i]
    const pos = 6 + i * 16
    header[pos] = s >= 256 ? 0 : s
    header[pos + 1] = s >= 256 ? 0 : s
    header[pos + 2] = 0
    header[pos + 3] = 0
    header.writeUInt16LE(1, pos + 4)
    header.writeUInt16LE(32, pos + 6)
    header.writeUInt32LE(b.length, pos + 8)
    header.writeUInt32LE(offset, pos + 12)
    offset += b.length
  }
  return Buffer.concat([header, ...pngBuffers])
}

function clamp(v, min = 0, max = 255) {
  return Math.max(min, Math.min(max, Math.round(v)))
}

function blendPixel(buf, size, x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= size || y >= size || a <= 0) return
  const idx = (y * size + x) * 4
  const alpha = a / 255
  const inv = 1 - alpha
  const dstA = buf[idx + 3] / 255
  const outA = alpha + dstA * inv
  if (outA <= 0) return
  buf[idx] = clamp((r * alpha + buf[idx] * dstA * inv) / outA)
  buf[idx + 1] = clamp((g * alpha + buf[idx + 1] * dstA * inv) / outA)
  buf[idx + 2] = clamp((b * alpha + buf[idx + 2] * dstA * inv) / outA)
  buf[idx + 3] = clamp(outA * 255)
}

function renderAppIcon(size) {
  const buf = Buffer.alloc(size * size * 4)
  const rad = size * 0.21
  const pad = size * 0.06
  // Rounded dark-slate sheet with subtle ink-blue gradient + crisp minimalist geometric "M" nib glyph
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const rx = Math.max(pad + rad - x, 0, x - (size - pad - rad))
      const ry = Math.max(pad + rad - y, 0, y - (size - pad - rad))
      const dist = Math.hypot(rx, ry) - rad
      if (dist <= 1.2) {
        const cov = Math.max(0, Math.min(1, 0.7 - dist))
        const t = y / size
        const r = clamp(28 + t * 14)
        const g = clamp(34 + t * 18)
        const b = clamp(46 + t * 24)
        blendPixel(buf, size, x, y, r, g, b, Math.round(cov * 255))
      }
    }
  }
  // Inner paper card subtle accent
  const cardPad = size * 0.14
  const cardRad = size * 0.13
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const rx = Math.max(cardPad + cardRad - x, 0, x - (size - cardPad - cardRad))
      const ry = Math.max(cardPad + cardRad - y, 0, y - (size - cardPad - cardRad))
      const dist = Math.hypot(rx, ry) - cardRad
      if (dist <= 1.0) {
        const cov = Math.max(0, Math.min(1, 0.6 - dist))
        const t = (y - cardPad) / (size - 2 * cardPad)
        const r = clamp(250 - t * 8)
        const g = clamp(251 - t * 7)
        const b = clamp(253 - t * 5)
        blendPixel(buf, size, x, y, r, g, b, Math.round(cov * 255))
      }
    }
  }
  // Draw bold geometric "N" monogram with crisp strokes (Notelia)
  const stroke = Math.max(2, size * 0.082)
  const left = size * 0.31
  const right = size * 0.69
  const top = size * 0.29
  const bottom = size * 0.71

  function distSeg(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1
    const dy = y2 - y1
    const l2 = dx * dx + dy * dy
    let t = l2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / l2
    t = Math.max(0, Math.min(1, t))
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))
  }

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d1 = distSeg(x, y, left, bottom, left, top)
      const d2 = distSeg(x, y, left, top, right, bottom)
      const d3 = distSeg(x, y, right, bottom, right, top)
      const d = Math.min(d1, d2, d3)
      if (d <= stroke * 0.58 + 1) {
        const cov = Math.max(0, Math.min(1, stroke * 0.55 - d + 0.5))
        blendPixel(buf, size, x, y, 30, 41, 59, Math.round(cov * 255))
      }
    }
  }
  // Crisp sky-indigo accent bar (live writing cursor bar)
  const barX1 = size * 0.36
  const barX2 = size * 0.64
  const barY = size * 0.78
  for (let y = Math.floor(barY - stroke * 0.3); y <= Math.ceil(barY + stroke * 0.3); y++) {
    for (let x = Math.floor(barX1); x <= Math.ceil(barX2); x++) {
      const t = (x - barX1) / Math.max(1, barX2 - barX1)
      blendPixel(buf, size, x, y, clamp(65 + t * 34), clamp(131 - t * 29), clamp(196 + t * 45), 255)
    }
  }
  return buf
}

function renderFileIcon(size) {
  const buf = Buffer.alloc(size * size * 4)
  const left = size * 0.15
  const right = size * 0.85
  const top = size * 0.08
  const bottom = size * 0.92
  const fold = size * 0.22

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (x >= left && x <= right && y >= top && y <= bottom) {
        const inCut = x > right - fold && y < top + fold && (x - (right - fold)) + (top + fold - y) > fold
        if (!inCut) {
          const isBorder = x <= left + Math.max(1, size * 0.03) || x >= right - Math.max(1, size * 0.03) ||
            y <= top + Math.max(1, size * 0.03) || y >= bottom - Math.max(1, size * 0.03)
          if (isBorder) {
            blendPixel(buf, size, x, y, 148, 163, 184, 255)
          } else if (x >= right - fold && y <= top + fold) {
            blendPixel(buf, size, x, y, 226, 232, 240, 255)
          } else {
            blendPixel(buf, size, x, y, 252, 253, 255, 255)
          }
        }
      }
    }
  }
  // Blue badge strip at bottom half representing Markdown
  const bTop = Math.floor(size * 0.52)
  const bBot = Math.floor(size * 0.80)
  const bLeft = Math.floor(size * 0.24)
  const bRight = Math.floor(size * 0.76)
  for (let y = bTop; y <= bBot; y++) {
    for (let x = bLeft; x <= bRight; x++) {
      blendPixel(buf, size, x, y, 37, 99, 235, 255)
    }
  }
  // White "M" inside badge
  const stroke = Math.max(1.5, size * 0.05)
  const ml = size * 0.34
  const mr = size * 0.66
  const mt = size * 0.58
  const mb = size * 0.74
  const mx = size * 0.50
  const my = size * 0.67
  function distSeg(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1
    const dy = y2 - y1
    const l2 = dx * dx + dy * dy
    let t = l2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / l2
    t = Math.max(0, Math.min(1, t))
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))
  }
  for (let y = bTop; y <= bBot; y++) {
    for (let x = bLeft; x <= bRight; x++) {
      const d = Math.min(
        distSeg(x, y, ml, mb, ml, mt),
        distSeg(x, y, ml, mt, mx, my),
        distSeg(x, y, mx, my, mr, mt),
        distSeg(x, y, mr, mt, mr, mb)
      )
      if (d <= stroke * 0.6 + 0.8) {
        blendPixel(buf, size, x, y, 255, 255, 255, 255)
      }
    }
  }
  return buf
}

const outDir = path.resolve(process.cwd(), 'build')
fs.mkdirSync(outDir, { recursive: true })
const sizes = [16, 24, 32, 48, 64, 128, 256]
const appPngs = sizes.map((s) => encodePng(s, s, renderAppIcon(s)))
const filePngs = sizes.map((s) => encodePng(s, s, renderFileIcon(s)))

fs.writeFileSync(path.join(outDir, 'icon.png'), appPngs[appPngs.length - 1])
fs.writeFileSync(path.join(outDir, 'icon.ico'), packIco(appPngs, sizes))
fs.writeFileSync(path.join(outDir, 'file.ico'), packIco(filePngs, sizes))
console.log('Generated build/icon.png, build/icon.ico, build/file.ico')
