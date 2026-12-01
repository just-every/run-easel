import { requireThat } from './types'

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
 for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1
 return n >>> 0
})

export function crc32(bytes: Uint8Array): number {
 let crc = 0xffffffff
 for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8)
 return (crc ^ 0xffffffff) >>> 0
}

/** Reads the directory without extracting to disk. Each part has its own read limit. */
export function zipEntries(bytes: Uint8Array, label: string) {
 const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
 let end = -1
 for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
  if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === bytes.length) { end = i; break }
 }
 requireThat(end >= 0, `${label}: no ZIP directory found`)
 const count = view.getUint16(end + 10, true)
 const start = view.getUint32(end + 16, true)
 const directoryEnd = start + view.getUint32(end + 12, true)
 requireThat(view.getUint32(end + 4, true) === 0 && view.getUint16(end + 8, true) === count && directoryEnd <= end, `${label}: invalid ZIP directory`)
 const files = new Map<string, (limit: number) => Promise<Uint8Array>>()
 const decoder = new TextDecoder()
 let offset = start
 for (let i = 0; i < count; i++) {
  requireThat(offset + 46 <= directoryEnd && view.getUint32(offset, true) === 0x02014b50, `${label}: damaged ZIP directory`)
  const flags = view.getUint16(offset + 8, true), method = view.getUint16(offset + 10, true)
  const checksum = view.getUint32(offset + 16, true)
  const size = view.getUint32(offset + 20, true), expandedSize = view.getUint32(offset + 24, true)
  const nameLength = view.getUint16(offset + 28, true)
  const next = offset + 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true)
  requireThat(next <= directoryEnd, `${label}: damaged ZIP directory entry`)
  const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength))
  const local = view.getUint32(offset + 42, true)
  requireThat(local + 30 <= start && view.getUint32(local, true) === 0x04034b50, `${label}: damaged ZIP entry ${name}`)
  const dataStart = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
  requireThat(dataStart + size <= start && !files.has(name), `${label}: invalid or repeated ZIP entry ${name}`)
  requireThat(!(flags & 1) && (method === 0 || method === 8), `${label}: unsupported compression or encryption in ${name}`)
  const data = bytes.subarray(dataStart, dataStart + size)
  files.set(name, async limit => {
   const entryLabel = `${label}: ${name}`
   const contents = await readEntry(data, method, expandedSize, limit, entryLabel)
   requireThat(crc32(contents) === checksum, `${entryLabel}: ZIP checksum mismatch`)
   return contents
  })
  offset = next
 }
 return files
}

async function readEntry(data: Uint8Array, method: number, size: number, limit: number, label: string) {
 requireThat(size <= limit, `${label} is too large to read`)
 if (method === 0) {
  requireThat(data.length === size, `${label}: wrong ZIP entry size`)
  return data
 }
 const reader = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
 const result = new Uint8Array(size)
 let offset = 0
 try {
  while (true) {
   const { value, done } = await reader.read()
   if (done) break
   requireThat(offset + value.length <= size, `${label}: wrong ZIP entry size`)
   result.set(value, offset)
   offset += value.length
  }
 } catch {
  await reader.cancel().catch(() => {})
  requireThat(false, `${label}: damaged ZIP data`)
 }
 requireThat(offset === size, `${label}: wrong ZIP entry size`)
 return result
}
