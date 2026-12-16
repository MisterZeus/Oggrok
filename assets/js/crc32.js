// Ogg CRC-32 (RFC 3533 §6, Xiph framing doc): polynomial 0x04C11DB7,
// initial value 0, no bit reflection, no final XOR.

const TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let r = i << 24;
  for (let k = 0; k < 8; k++) r = (r & 0x80000000) ? (r << 1) ^ 0x04c11db7 : r << 1;
  TABLE[i] = r >>> 0;
}

/** CRC over bytes[start, start+length). */
export function crc32(bytes, start = 0, length = bytes.length - start) {
  let crc = 0;
  const end = start + length;
  for (let p = start; p < end; p++) crc = ((crc << 8) ^ TABLE[((crc >>> 24) ^ bytes[p]) & 0xff]) >>> 0;
  return crc;
}

/** CRC of a whole Ogg page starting at `start`, with its CRC field (bytes 22..25) treated as zero. */
export function oggPageCrc(bytes, start, length) {
  let crc = crc32(bytes, start, 22);
  for (let i = 0; i < 4; i++) crc = ((crc << 8) ^ TABLE[(crc >>> 24) & 0xff]) >>> 0;
  const rest = start + 26;
  const end = start + length;
  for (let p = rest; p < end; p++) crc = ((crc << 8) ^ TABLE[((crc >>> 24) ^ bytes[p]) & 0xff]) >>> 0;
  return crc;
}
