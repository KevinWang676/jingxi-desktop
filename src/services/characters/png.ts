/**
 * PNG 文件的数据块读写，只为角色卡服务：通行的角色卡（SillyTavern 等）把 JSON 以 base64 藏在图片的 tEXt 数据块里。
 * 这里只拆开和拼回数据块、校验 CRC，不解码图像本身，所以不需要任何依赖。
 */

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

export type PngChunk = {
  /** 四个字母的类型：IHDR、IDAT、tEXt、IEND… */
  type: string
  data: Uint8Array
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index++) {
    let value = index
    for (let bit = 0; bit < 8; bit++) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
})()

/** PNG 使用的 CRC-32（与 zlib 相同）；可以分段传入，前一段的结果作为下一段的 seed */
export const crc32 = (bytes: Uint8Array, seed = 0): number => {
  let crc = ~seed >>> 0
  for (let index = 0; index < bytes.length; index++) {
    crc = CRC_TABLE[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8)
  }
  return ~crc >>> 0
}

const latin1 = (text: string): Uint8Array => {
  const bytes = new Uint8Array(text.length)
  for (let index = 0; index < text.length; index++) {
    bytes[index] = text.charCodeAt(index) & 0xff
  }
  return bytes
}

const fromLatin1 = (bytes: Uint8Array): string => {
  let text = ''
  // 分段拼接：一次展开几兆字节会超出参数个数的上限
  for (let index = 0; index < bytes.length; index += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  }
  return text
}

export const isPng = (bytes: Uint8Array): boolean =>
  bytes.length >= SIGNATURE.length && SIGNATURE.every((value, index) => bytes[index] === value)

/**
 * 拆出全部数据块，直到 IEND。不是 PNG、数据块不完整或 CRC 对不上时抛出：
 * 损坏的文件宁可拒绝，也不要读出一张残缺的卡。
 */
export const readPngChunks = (bytes: Uint8Array): PngChunk[] => {
  if (!isPng(bytes)) {
    throw new Error('Not a PNG file')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const chunks: PngChunk[] = []
  let offset = SIGNATURE.length
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset)
    const end = offset + 8 + length
    if (end + 4 > bytes.length) {
      throw new Error('Truncated PNG chunk')
    }
    const type = fromLatin1(bytes.subarray(offset + 4, offset + 8))
    if (crc32(bytes.subarray(offset + 4, end)) !== view.getUint32(end)) {
      throw new Error(`PNG chunk ${type} failed its CRC check`)
    }
    chunks.push({ type, data: bytes.subarray(offset + 8, end) })
    if (type === 'IEND') {
      return chunks
    }
    offset = end + 4
  }
  throw new Error('PNG has no IEND chunk')
}

/** 把数据块拼回一个 PNG 文件：写上文件头，每块重新计算长度与 CRC */
export const writePngChunks = (chunks: PngChunk[]): Uint8Array<ArrayBuffer> => {
  const size = chunks.reduce((sum, chunk) => sum + 12 + chunk.data.length, SIGNATURE.length)
  const bytes = new Uint8Array(size)
  const view = new DataView(bytes.buffer)
  bytes.set(SIGNATURE, 0)
  let offset = SIGNATURE.length
  for (const chunk of chunks) {
    view.setUint32(offset, chunk.data.length)
    bytes.set(latin1(chunk.type.padEnd(4).slice(0, 4)), offset + 4)
    bytes.set(chunk.data, offset + 8)
    const end = offset + 8 + chunk.data.length
    view.setUint32(end, crc32(bytes.subarray(offset + 4, end)))
    offset = end + 4
  }
  return bytes
}

/** tEXt 数据块的内容：关键字、一个零字节、正文（Latin-1） */
const readText = (chunk: PngChunk): { keyword: string; text: string } | null => {
  const split = chunk.data.indexOf(0)
  return chunk.type === 'tEXt' && split > 0
    ? {
        keyword: fromLatin1(chunk.data.subarray(0, split)),
        text: fromLatin1(chunk.data.subarray(split + 1)),
      }
    : null
}

/** 取出某个关键字的 tEXt 正文（关键字不分大小写）；没有时返回 null */
export const getPngText = (chunks: PngChunk[], keyword: string): string | null => {
  for (const chunk of chunks) {
    const entry = readText(chunk)
    if (entry && entry.keyword.toLowerCase() === keyword.toLowerCase()) {
      return entry.text
    }
  }
  return null
}

/**
 * 写入一个 tEXt 数据块（放在 IEND 之前），返回新的数据块列表。
 * remove 里的关键字原有的数据块先去掉：换卡时不留下旧的那一张。
 */
export const setPngText = (
  chunks: PngChunk[],
  keyword: string,
  text: string,
  remove: readonly string[] = [keyword]
): PngChunk[] => {
  const drop = new Set(remove.map((item) => item.toLowerCase()))
  const kept = chunks.filter((chunk) => {
    const entry = readText(chunk)
    return chunk.type !== 'IEND' && !(entry && drop.has(entry.keyword.toLowerCase()))
  })
  const data = new Uint8Array(keyword.length + 1 + text.length)
  data.set(latin1(keyword), 0)
  data.set(latin1(text), keyword.length + 1)
  return [...kept, { type: 'tEXt', data }, { type: 'IEND', data: new Uint8Array(0) }]
}

/** UTF-8 文本转 base64（角色卡 JSON 里常有中文，不能直接 btoa） */
export const encodeBase64 = (text: string): string => {
  const bytes = new TextEncoder().encode(text)
  return btoa(fromLatin1(bytes))
}

/** base64 还原成 UTF-8 文本；不是合法的 base64 或 UTF-8 时返回 null */
export const decodeBase64 = (encoded: string): string | null => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(latin1(atob(encoded.trim())))
  } catch {
    return null
  }
}
