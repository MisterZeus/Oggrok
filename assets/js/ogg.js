// Ogg layer (RFC 3533): pages, segment tables, packet reassembly, logical
// streams and chain links, page-level validation, and the node tree.
// Pure: takes a Uint8Array, returns plain data. No DOM.

import { ByteReader, hexN, fmtInt, startsWith } from './bytes.js'
import { oggPageCrc } from './crc32.js'
import { makeNode, addChild, addField, addGrouped, mergeRanges, placeIssues, countIssues, addCounts } from './node.js'
import { issue, NO_ISSUES, addIssue, FLAG_CONTINUED, FLAG_BOS, FLAG_EOS, isNegativeGranule, granuleHex } from './packet.js'
import { CODECS, SUPPORTED_CODECS } from './codecs.js'

const SPEC_PAGE = 'RFC 3533 §6'
const SPEC_MUX = 'RFC 3533 §4'
const CAPTURE = 'OggS'
const HEADER_LEN = 27
const FLAG_RESERVED = 0xf8

/** Index of the next "OggS" at or after `from`, or -1. */
export function findCapture(bytes, from) {
  for (let p = from; p + 4 <= bytes.length; p++) {
    if (bytes[p] === 0x4f && bytes[p + 1] === 0x67 && bytes[p + 2] === 0x67 && bytes[p + 3] === 0x53) return p
  }
  return -1
}

// Signatures come from the codec registry (codecs.js, D55). Streams that are recognised
// but not decoded are named here only.
const SIGNATURES = [
  ...Object.entries(CODECS).map(([name, c]) => [c.signature, name]),
  ['fishead\0', 'Skeleton'],
]
const HEADER_KINDS = Object.values(CODECS).flatMap(c => c.headerKinds ?? [])

/** Codec of a logical stream, from the start of its first (BOS) packet. */
export function detectCodec(bytes, pos, len) {
  for (const [sig, name] of SIGNATURES) if (len >= sig.length && startsWith(bytes, pos, sig)) return name
  return 'unknown'
}

/** Name of a recognised header packet, from its first bytes. */
function headerPacketKind(head) {
  for (const [sig, kind] of HEADER_KINDS) if (head.length >= sig.length && startsWith(head, 0, sig)) return kind
  return null
}

/** First n bytes of a packet, gathered across its ranges. */
export function packetHead(bytes, packet, n) {
  const out = new Uint8Array(Math.min(n, packet.length))
  let k = 0
  for (const [o, l] of packet.ranges) {
    for (let i = 0; i < l && k < out.length; i++) out[k++] = bytes[o + i]
    if (k >= out.length) break
  }
  return out
}

/** True if a complete page with a matching CRC starts at `pos`. */
function pageCrcOk(bytes, pos) {
  if (pos + HEADER_LEN > bytes.length) return false
  const segs = bytes[pos + 26]
  if (pos + HEADER_LEN + segs > bytes.length) return false
  let len = HEADER_LEN + segs
  for (let i = 0; i < segs; i++) len += bytes[pos + HEADER_LEN + i]
  if (pos + len > bytes.length) return false
  const stored = (bytes[pos + 22] | bytes[pos + 23] << 8 | bytes[pos + 24] << 16 | bytes[pos + 25] << 24) >>> 0
  return oggPageCrc(bytes, pos, len) === stored
}

/** Reads one page at `offset`. Returns null if the header itself is cut off by the end of the file. */
export function readPage(bytes, offset) {
  if (offset + HEADER_LEN > bytes.length) return null
  const r = new ByteReader(bytes, offset + 4)
  const version = r.u8()
  const flags = r.u8()
  const granule = BigInt.asIntN(64, r.u64le())
  const serial = r.u32le()
  const sequence = r.u32le()
  const crcStored = r.u32le()
  const segmentCount = r.u8()
  const headerLength = HEADER_LEN + segmentCount
  if (offset + headerLength > bytes.length) return null

  const lacing = bytes.subarray(offset + HEADER_LEN, offset + headerLength)
  let dataLength = 0
  for (let i = 0; i < lacing.length; i++) dataLength += lacing[i]
  const dataOffset = offset + headerLength
  const available = Math.min(dataLength, bytes.length - dataOffset)
  const truncated = available < dataLength
  const length = headerLength + available
  const crcComputed = truncated ? null : oggPageCrc(bytes, offset, length)

  const page = {
    index: -1, offset, length, headerLength, version, flags, granule, serial, sequence,
    crcStored, crcComputed, crcBad: false, segmentCount, lacing, dataOffset, dataLength, available, truncated, streamIndex: -1,
    packets: [], issues: [], stream: null, completesPacket: false, corrupt: false,
  }

  if (version !== 0) {
    page.issues.push(issue('error', `Stream structure version is ${version}; only version 0 is defined`, SPEC_PAGE, offset + 4, 1, 'version'))
  }
  if (flags & FLAG_RESERVED) {
    page.issues.push(issue('warning', `Reserved header type bits are set (0x${hexN(flags & FLAG_RESERVED, 2)})`, SPEC_PAGE, offset + 5, 1, 'flags'))
  }
  if (truncated) {
    // A damaged header can claim more bytes than the file has. If a valid page starts
    // later on, this is corruption rather than a genuinely truncated last page.
    const next = findCapture(bytes, offset + 4)
    if (next >= 0 && pageCrcOk(bytes, next)) {
      page.corrupt = true
      page.issues.push(issue('error', `Segment table promises ${fmtInt(dataLength)} data bytes, which runs past the end of the file`, SPEC_PAGE, offset + 26, 1 + segmentCount))
    } else {
      page.issues.push(issue('error', `Page truncated: the segment table promises ${fmtInt(dataLength)} data bytes, but the file ends after ${fmtInt(available)}`, SPEC_PAGE, offset, length))
    }
  } else if (crcComputed !== crcStored) {
    page.crcBad = true
    page.issues.push(issue('error', `CRC mismatch: stored 0x${hexN(crcStored)}, computed 0x${hexN(crcComputed)}`, SPEC_PAGE, offset + 22, 4, 'crc'))
    const next = offset + length
    page.corrupt = next !== bytes.length && !startsWith(bytes, next, CAPTURE)
  }
  return page
}

/**
 * Quick check, from the start of a file, of whether it is an Ogg file with a stream that
 * Oggrok decodes: Opus, Vorbis, FLAC, Theora or Speex (D16, D41).
 * Reads only the BOS pages, which RFC 3533 puts first, so a 64 KiB prefix is plenty.
 */
export function sniff(bytes) {
  if (!startsWith(bytes, 0, CAPTURE)) return { accepted: false, reason: 'Not an Ogg file (does not start with "OggS")', codecs: [] }
  const codecs = []
  let pos = 0
  while (pos < bytes.length && startsWith(bytes, pos, CAPTURE)) {
    const page = readPage(bytes, pos)
    if (!page || !(page.flags & FLAG_BOS)) break
    codecs.push(detectCodec(bytes, page.dataOffset, page.available))
    pos += page.length
  }
  if (codecs.some(c => SUPPORTED_CODECS.includes(c))) return { accepted: true, reason: '', codecs }
  const found = codecs.length ? codecs.join(', ') : 'no recognisable stream'
  return { accepted: false, reason: `Ogg, but no stream Oggrok decodes (found: ${found})`, codecs }
}

/** Parses a whole file. Never throws on bad data: problems become issues. */
export function parseOgg(bytes, name = 'file') {
  const steps = parseSteps(bytes, name)
  let step = steps.next()
  while (!step.done) step = steps.next()
  return step.value
}

// D58: for big files, main.js parses in slices so the page stays responsive and shows progress.
const YIELD_EVERY_PAGES = 256

// Where each stage sits in the overall progress (0 to 1), from timings on 87–106 MB files.
const STAGES = { scan: [0, 0.45], assemble: [0.45, 0.6], analyze: [0.6, 0.85], tree: [0.85, 1] }
const progressAt = (stage, fraction) => STAGES[stage][0] + (STAGES[stage][1] - STAGES[stage][0]) * Math.min(1, fraction)

/** Lets the browser run (paint, input) between slices. MessageChannel is not throttled in background tabs, as setTimeout is. */
function yieldToBrowser() {
  if (globalThis.scheduler?.yield) return globalThis.scheduler.yield()
  return new Promise(resolve => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = () => { port1.close(); resolve() }
    port2.postMessage(null)
  })
}

/**
 * parseOgg in slices: the work runs until `sliceMs` has passed, then calls `onProgress(fraction)` and gives the
 * browser a turn. Resolves to the same result as parseOgg, or to null if `isCancelled()` becomes true.
 */
export async function parseOggAsync(bytes, name = 'file', { onProgress = () => {}, isCancelled = () => false, sliceMs = 200 } = {}) {
  const steps = parseSteps(bytes, name)
  let sliceStart = performance.now()
  for (;;) {
    const step = steps.next()
    if (step.done) { onProgress(1); return step.value }
    if (performance.now() - sliceStart < sliceMs) continue
    onProgress(step.value)
    await yieldToBrowser()
    if (isCancelled()) { steps.return(); return null }
    sliceStart = performance.now()
  }
}

/** The parse as a generator: it yields its progress (0 to 1) every so often, and returns parseOgg's result. */
function* parseSteps(bytes, name) {
  const { pages, junk } = yield* scanPages(bytes)
  const streams = yield* assembleStreams(bytes, pages)
  for (let i = 0; i < streams.length; i++) {
    const checks = CODECS[streams[i].codec]?.analyze(bytes, streams[i])
    if (checks) for (const done of checks) yield progressAt('analyze', (i + done) / streams.length)
    yield progressAt('analyze', (i + 1) / streams.length)
  }
  const root = yield* buildTree(bytes, name, pages, junk, streams)

  const issues = [
    ...pages.flatMap(p => p.issues),
    ...junk.flatMap(j => j.issues),
    ...streams.flatMap(s => [...s.issues, ...s.packets.flatMap(p => p.issues)]),
  ].sort((a, b) => a.offset - b.offset)

  return { bytes, root, pages, junk, streams, issues }
}

// ---------------------------------------------------------------- page scan

function* scanPages(bytes) {
  const pages = []
  const junk = []
  let pos = 0
  while (pos < bytes.length) {
    if (!startsWith(bytes, pos, CAPTURE)) {
      const next = findCapture(bytes, pos + 1)
      const end = next < 0 ? bytes.length : next
      const where = next < 0 ? 'up to the end of the file' : 'before the next "OggS"'
      junk.push({
        kind: 'junk', offset: pos, length: end - pos,
        issues: [issue('error', `${fmtInt(end - pos)} bytes of non-Ogg data ${where}`, SPEC_PAGE, pos, end - pos)],
      })
      pos = end
      continue
    }
    const page = readPage(bytes, pos)
    if (!page) {
      const next = findCapture(bytes, pos + 4)
      if (next >= 0 && pageCrcOk(bytes, next)) {
        junk.push({
          kind: 'corrupt', offset: pos, length: next - pos,
          issues: [issue('error', `Corrupt page: its header runs past the end of the file, but a valid page follows; skipped ${fmtInt(next - pos)} bytes`, SPEC_PAGE, pos, next - pos)],
        })
        pos = next
        continue
      }
      const len = bytes.length - pos
      junk.push({
        kind: 'junk', offset: pos, length: len,
        issues: [issue('error', `Page header cut off by the end of the file (${fmtInt(len)} bytes left)`, SPEC_PAGE, pos, len)],
      })
      break
    }
    if (page.corrupt) {
      // Bad CRC and the lengths do not lead to another page: the header is not trustworthy, so resync.
      const next = findCapture(bytes, pos + 4)
      const end = next < 0 ? bytes.length : next
      junk.push({
        kind: 'corrupt', offset: pos, length: end - pos,
        issues: [
          ...page.issues,
          issue('error', `Corrupt page: bad CRC, and its segment table does not lead to the next page; skipped ${fmtInt(end - pos)} bytes`, SPEC_PAGE, pos, end - pos),
        ],
      })
      pos = end
      continue
    }
    page.index = pages.length
    pages.push(page)
    pos += page.length
    if (pages.length % YIELD_EVERY_PAGES === 0) yield progressAt('scan', pos / bytes.length)
  }
  return { pages, junk }
}

// ---------------------------------------------------------------- streams and packets

function newStream(serial, link, page, bytes) {
  return {
    serial, link,
    codec: page.flags & FLAG_BOS ? detectCodec(bytes, page.dataOffset, page.available) : 'unknown',
    pages: [], packets: [], pending: null, issues: [],
    lastSequence: null, lastGranule: null, eos: false,
  }
}

function* assembleStreams(bytes, pages) {
  const streams = []
  const active = new Map()   // serial → stream with BOS seen and no EOS yet
  const ended = new Map()    // serial → stream that has seen EOS
  let link = 0
  let sawDataInLink = false

  for (const page of pages) {
    if (page.index % YIELD_EVERY_PAGES === 0) yield progressAt('assemble', page.index / pages.length)
    const bos = page.flags & FLAG_BOS, eos = page.flags & FLAG_EOS, cont = page.flags & FLAG_CONTINUED
    let s = active.get(page.serial)

    if (bos) {
      if (s) {
        page.issues.push(issue('error', `BOS page for serial 0x${hexN(page.serial)}, which has already started`, SPEC_PAGE, page.offset + 5, 1, 'flags'))
      } else {
        s = newStream(page.serial, link, page, bytes)
        // Open streams of the current link. One left unfinished in an earlier link (by the
        // one-per-link rule below) does not hold the next link back.
        const open = [...active.values()].filter(x => x.link === link)
        const onePerLink = CODECS[s.codec]?.onePerLink
        const openSame = onePerLink ? open.find(x => x.codec === s.codec) : null
        if (open.length === 0 && streams.length > 0) { link++; sawDataInLink = false }
        else if (sawDataInLink && openSame) {
          // A link holds one stream of such a codec (an Ogg Opus link holds exactly one Opus
          // stream), so its BOS after data pages, while another has not ended, starts the
          // next chain link (D32).
          link++; sawDataInLink = false
          page.issues.push(issue('warning', `BOS page while stream 0x${hexN(openSame.serial)} has not ended (no EOS page): read as the start of chain link ${link + 1}, since an Ogg ${s.codec} link holds one ${s.codec} stream`, onePerLink, page.offset + 5, 1, 'flags'))
        } else if (sawDataInLink) {
          page.issues.push(issue('warning', 'BOS page after data pages: all BOS pages of multiplexed streams must come first', SPEC_MUX, page.offset + 5, 1, 'flags'))
        }
        s.link = link
        active.set(page.serial, s)
        streams.push(s)
      }
      if (cont) page.issues.push(issue('error', 'BOS page is marked as continuing a packet', SPEC_PAGE, page.offset + 5, 1, 'flags'))
    } else {
      sawDataInLink = true
      if (!s) {
        s = ended.get(page.serial)
        if (s) {
          page.issues.push(issue('error', `Page for serial 0x${hexN(page.serial)} after its EOS page`, SPEC_PAGE, page.offset + 14, 4, 'serial'))
        } else {
          s = newStream(page.serial, link, page, bytes)
          s.issues.push(issue('error', `Stream 0x${hexN(page.serial)} has no BOS page`, SPEC_PAGE, page.offset, page.length))
          active.set(page.serial, s)
          streams.push(s)
        }
      }
    }

    if (s.lastSequence !== null && page.sequence !== ((s.lastSequence + 1) >>> 0)) {
      const msg = page.sequence > s.lastSequence
        ? `Page sequence jumps from ${s.lastSequence} to ${page.sequence}: ${fmtInt(page.sequence - s.lastSequence - 1)} page(s) missing`
        : `Page sequence goes from ${s.lastSequence} back to ${page.sequence}`
      page.issues.push(issue('warning', msg, SPEC_PAGE, page.offset + 18, 4, 'sequence'))
    }
    s.lastSequence = page.sequence
    page.stream = s
    page.streamIndex = s.pages.length
    s.pages.push(page)

    assemblePackets(bytes, s, page)
    checkGranule(s, page)

    if (eos) {
      s.eos = true
      active.delete(page.serial)
      ended.set(page.serial, s)
    }
  }

  for (const s of streams) {
    if (s.pending) {
      const p = s.pending
      p.complete = false
      addIssue(p, issue('warning', 'Last packet of the stream is unfinished (its final page is missing)', SPEC_PAGE, p.ranges.length ? p.ranges[0][0] : s.pages.at(-1).offset, 1, 'packet'))
      finishPacket(bytes, s, p)
      s.pending = null
    }
    if (!s.eos) {
      const last = s.pages.at(-1)
      s.issues.push(issue('warning', `Stream 0x${hexN(s.serial)} has no EOS page (file truncated, or stream unfinished)`, SPEC_PAGE, last.offset, last.length))
    }
  }
  return streams
}

// A packet record. Its pieces are its `ranges`: one per page it touches (none if it is empty).
// Packets finish in order, so a pending packet's index is already known.
function newPacket(s, page) {
  return {
    stream: s, index: s.packets.length, ranges: [], length: 0,
    firstPage: page, lastPage: page, issues: NO_ISSUES, complete: true, kind: null,
  }
}

// A page lists every packet that has bytes on it or ends on it. A packet whose length is a
// multiple of 255 can end with a 0 lacing value on the next page: it has no bytes there, but
// it still ends there, and the header placement checks and packet times depend on that.
function addPiece(packet, page, offset, length) {
  packet.lastPage = page
  if (page.packets.at(-1) !== packet) page.packets.push(packet)
  if (length <= 0) return
  // An exact-size literal: push() on an empty array would reserve room for 17 elements.
  if (packet.ranges.length === 0) packet.ranges = [[offset, length]]
  else packet.ranges.push([offset, length])
  packet.length += length
}

const HEADER_PACKETS = 3   // header packets get a kind from HEADER_KINDS (Opus has 2, Vorbis 3)

function finishPacket(bytes, s, packet) {
  if (packet.index < HEADER_PACKETS) packet.kind = headerPacketKind(packetHead(bytes, packet, 8))
  const bad = []
  const pages = s.pages
  for (let i = packet.firstPage.streamIndex; i <= packet.lastPage.streamIndex; i++) {
    if (pages[i].crcBad) bad.push(pages[i].sequence)
  }
  if (bad.length) {
    addIssue(packet, issue('warning', `Contains data from page(s) with a bad CRC (${bad.join(', ')})`, SPEC_PAGE, packet.ranges[0]?.[0] ?? packet.firstPage.offset, 1, 'packet'))
  }
  s.packets.push(packet)
}

function assemblePackets(bytes, s, page) {
  const cont = page.flags & FLAG_CONTINUED
  const dataEnd = page.dataOffset + page.available

  if (cont && !s.pending && page.segmentCount > 0) {
    const p = newPacket(s, page)
    p.complete = false
    addIssue(p, issue('warning', 'Packet starts mid-way: the page is marked as continued, but no packet was in progress (its earlier part is missing)', SPEC_PAGE, page.offset + 5, 1, 'packet'))
    s.pending = p
  } else if (!cont && s.pending) {
    const p = s.pending
    p.complete = false
    addIssue(p, issue('warning', `Packet never finished: page ${page.sequence} is not marked as continuing it`, SPEC_PAGE, page.offset + 5, 1, 'packet'))
    finishPacket(bytes, s, p)
    s.pending = null
  }

  let pieceStart = page.dataOffset
  let p = page.dataOffset
  for (let i = 0; i < page.segmentCount; i++) {
    const v = page.lacing[i]
    if (!s.pending) s.pending = newPacket(s, page)
    p += v
    if (v < 255) {
      addPiece(s.pending, page, pieceStart, Math.min(p, dataEnd) - pieceStart)
      if (p > dataEnd) {
        s.pending.complete = false
        addIssue(s.pending, issue('error', 'Packet cut off by the end of the file', SPEC_PAGE, pieceStart, 1, 'packet'))
      }
      finishPacket(bytes, s, s.pending)
      s.pending = null
      page.completesPacket = true
      pieceStart = Math.min(p, dataEnd)
    }
  }
  if (s.pending && pieceStart < dataEnd) addPiece(s.pending, page, pieceStart, dataEnd - pieceStart)
  else if (s.pending) s.pending.lastPage = page
}

function checkGranule(s, page) {
  const g = page.granule
  const field = [page.offset + 6, 8]
  if (!page.completesPacket && g !== -1n) {
    page.issues.push(issue('warning', `No packet ends on this page, so its granule position should be -1, not ${g}`, SPEC_PAGE, ...field, 'granule'))
  } else if (page.completesPacket && g === -1n) {
    page.issues.push(issue('error', 'A packet ends on this page, but its granule position is -1', SPEC_PAGE, ...field, 'granule'))
  }
  if (g !== -1n && !isNegativeGranule(g)) {   // the codec layer reports negative granules (D32)
    if (s.lastGranule !== null && g < s.lastGranule) {
      page.issues.push(issue('warning', `Granule position goes backwards, from ${s.lastGranule} to ${g}`, SPEC_PAGE, ...field, 'granule'))
    }
    s.lastGranule = g
  }
}

// ---------------------------------------------------------------- tree

function flagNames(flags) {
  const n = []
  if (flags & FLAG_CONTINUED) n.push('continued')
  if (flags & FLAG_BOS) n.push('BOS')
  if (flags & FLAG_EOS) n.push('EOS')
  return n
}

function fieldIssues(page, field) { return page.issues.filter(x => x.field === field) }

function* buildTree(bytes, name, pages, junk, streams) {
  const multiplexed = new Set(pages.map(p => p.serial)).size > 1
  const chained = streams.some(s => s.link > 0)

  const root = makeNode('file', name, [[0, bytes.length]], { expanded: true })

  // Logical view: streams in BOS order; when the file is chained, grouped by chain link.
  const rangesOfStreams = ss => mergeRanges(ss.flatMap(s => s.pages.map(p => [p.offset, p.length])))
  const streamsNode = addChild(root, makeNode('streams', `Logical streams (${streams.length})`, rangesOfStreams(streams), { expanded: streams.length < 9 }))
  let parent = streamsNode
  let streamsCounts = { error: 0, warning: 0, info: 0 }
  let built = 0
  for (const s of streams) {
    if (chained && (parent === streamsNode || parent.link !== s.link)) {
      const inLink = streams.filter(x => x.link === s.link)
      const ln = makeNode('link', `Chain link ${s.link + 1} · ${inLink.map(x => x.codec).join(', ')}`, rangesOfStreams(inLink), {
        value: s.link, display: `chain link ${s.link + 1}: ${inLink.length} stream(s)`, link: s.link,
      })
      parent = addChild(streamsNode, ln)
    }
    const codec = CODECS[s.codec]
    const extra = codec ? codec.streamSummary(s) : ''
    const sn = makeNode('stream', `Stream 0x${hexN(s.serial)} · ${s.codec}${extra ? ` · ${extra}` : ''} · ${fmtInt(s.packets.length)} packets`,
      rangesOfStreams([s]), { value: s.serial, display: `serial ${s.serial} (0x${hexN(s.serial)})`, stream: s })
    sn.issues = s.issues
    sn.issueCounts = countIssues(s.issues)
    for (const p of s.packets) countIssues(p.issues, sn.issueCounts)
    addGrouped(sn, s.packets, {
      build: p => packetNode(bytes, s, p),
      groupLabel: slice => `Packets ${slice[0].index}–${slice.at(-1).index}`,
      rangesOf: p => p.ranges,
      issuesOf: p => p.issues,
    })
    addChild(parent, sn)
    if (parent !== streamsNode) parent.issueCounts = addCounts({ ...parent.issueCounts }, sn.issueCounts)
    streamsCounts = addCounts(streamsCounts, sn.issueCounts)
    yield progressAt('tree', ++built / streams.length)
  }
  streamsNode.issueCounts = streamsCounts

  // Physical view
  const items = [...pages, ...junk].sort((a, b) => a.offset - b.offset)
  const pagesNode = addChild(root, makeNode('pages', `Ogg pages (${fmtInt(pages.length)})`, [[0, bytes.length]], { expanded: true }))
  addGrouped(pagesNode, items, {
    build: it => (it.kind ? junkNode(it) : pageNode(bytes, it, multiplexed)),
    groupLabel: slice => {
      const ps = slice.filter(it => !it.kind)
      return ps.length ? `Pages ${ps[0].index}–${ps.at(-1).index}` : 'Non-Ogg data'
    },
    rangesOf: it => [[it.offset, it.length]],
    issuesOf: it => it.issues,
  })
  pagesNode.issueCounts = countIssues([])
  for (const it of items) countIssues(it.issues, pagesNode.issueCounts)
  root.issueCounts = addCounts(addCounts(countIssues([]), streamsNode.issueCounts), pagesNode.issueCounts)
  return root
}

function packetNode(bytes, s, p) {
  const pageSpan = p.firstPage === p.lastPage
    ? `page ${p.firstPage.sequence}`
    : `pages ${p.firstPage.sequence}–${p.lastPage.sequence}`
  const codec = CODECS[s.codec]
  const summary = codec ? codec.summary(bytes, s, p) : ''
  const kind = p.kind ? ` · ${p.kind}` : summary ? ` · ${summary}` : ''
  const incomplete = p.complete ? '' : ' · incomplete'
  const n = makeNode('packet', `Packet ${p.index}${kind} · ${fmtInt(p.length)} B${incomplete}`, mergeRanges(p.ranges), {
    value: p.length, display: `${fmtInt(p.length)} bytes in ${p.ranges.length} piece(s), ${pageSpan}`, packet: p,
  })
  n.issues = p.issues
  n.issueCounts = countIssues(p.issues)
  if (codec && p.length > 0) {
    // Codec fields are built on first expansion; the packet's issues then move to the fields they concern.
    n.lazy = () => {
      const kids = codec.children(bytes, s, p)
      const own = p.issues.filter(i => i.field === 'packet')
      n.issues = [...own, ...placeIssues(kids, p.issues.filter(i => i.field !== 'packet'))]
      return kids
    }
  }
  return n
}

function junkNode(j) {
  const label = j.kind === 'corrupt' ? `Corrupt page · ${fmtInt(j.length)} B` : `Non-Ogg data · ${fmtInt(j.length)} B`
  const n = makeNode('junk', label, [[j.offset, j.length]])
  n.issues = j.issues
  n.issueCounts = countIssues(j.issues)
  return n
}

function pageNode(bytes, page, multiplexed) {
  const flags = flagNames(page.flags)
  const flagText = flags.length ? ` [${flags.join(', ')}]` : ''
  const granule = page.granule === -1n ? 'granule -1' : `granule ${page.granule}`
  const serial = multiplexed ? ` · serial 0x${hexN(page.serial)}` : ''
  const n = makeNode('page', `Page ${page.sequence}${flagText} · ${granule}${serial}`, [[page.offset, page.length]], {
    value: page.index, display: `physical page ${page.index}, ${fmtInt(page.length)} bytes`, page,
  })
  n.issues = page.issues.filter(x => !x.field)
  n.issueCounts = countIssues(page.issues)
  n.lazy = () => pageChildren(bytes, page)
  return n
}

function pageChildren(bytes, page) {
  const o = page.offset
  const hdr = makeNode('pageHeader', `Page header · ${HEADER_LEN} B`, [[o, HEADER_LEN]])
  const withIssues = (node, field) => { node.issues = fieldIssues(page, field); node.issueCounts = countIssues(node.issues); return node }

  addField(hdr, 'Capture pattern', o, 4, CAPTURE, '"OggS"')
  withIssues(addField(hdr, 'Version', o + 4, 1, page.version, String(page.version)), 'version')
  const f = page.flags
  withIssues(addField(hdr, 'Header type', o + 5, 1, f, `0x${hexN(f, 2)}${flagNames(f).length ? ' · ' + flagNames(f).join(', ') : ' · fresh packet, not first or last page'}`, {
    bits: [
      { name: 'reserved', msb: 7, lsb: 3, value: f >> 3, meaning: f >> 3 ? 'should be 0' : 'unused' },
      { name: 'EOS', msb: 2, lsb: 2, value: (f >> 2) & 1, meaning: f & FLAG_EOS ? 'last page of the logical stream' : 'not the last page' },
      { name: 'BOS', msb: 1, lsb: 1, value: (f >> 1) & 1, meaning: f & FLAG_BOS ? 'first page of the logical stream' : 'not the first page' },
      { name: 'continued', msb: 0, lsb: 0, value: f & 1, meaning: f & FLAG_CONTINUED ? 'first packet continues from the previous page' : 'page starts with a fresh packet' },
    ],
  }), 'flags')
  withIssues(addField(hdr, 'Granule position', o + 6, 8, page.granule,
    page.granule === -1n ? '-1 (no packet ends on this page)'
      : isNegativeGranule(page.granule) ? `${page.granule} (stored as ${granuleHex(page.granule)}): negative, so invalid`
        : page.granule.toString()), 'granule')
  withIssues(addField(hdr, 'Bitstream serial number', o + 14, 4, page.serial, `${page.serial} (0x${hexN(page.serial)})`), 'serial')
  withIssues(addField(hdr, 'Page sequence number', o + 18, 4, page.sequence, String(page.sequence)), 'sequence')
  const crcText = page.crcComputed === null ? 'not checked (page truncated)'
    : page.crcComputed === page.crcStored ? 'valid' : `mismatch, computed 0x${hexN(page.crcComputed)}`
  withIssues(addField(hdr, 'CRC', o + 22, 4, page.crcStored, `0x${hexN(page.crcStored)} · ${crcText}`), 'crc')
  addField(hdr, 'Page segments', o + 26, 1, page.segmentCount, String(page.segmentCount))
  hdr.issueCounts = hdr.children.reduce((c, k) => addCounts(c, k.issueCounts), countIssues([]))

  const out = [hdr]
  if (page.segmentCount > 0) {
    const seg = makeNode('segmentTable', `Segment table · ${page.segmentCount} lacing value${page.segmentCount === 1 ? '' : 's'}`, [[o + HEADER_LEN, page.segmentCount]])
    seg.lazy = () => Array.from(page.lacing, (v, i) => makeNode('lacing', `Lacing value ${i}`, [[o + HEADER_LEN + i, 1]], {
      value: v, display: `${v}${v < 255 ? ' · a packet ends here' : ' · packet continues'}`,
    }))
    out.push(seg)
  }
  const dataEnd = page.dataOffset + page.available
  for (const pk of page.packets) {
    pk.ranges.forEach(([off, len], part) => {
      if (off < page.dataOffset || off >= dataEnd) return
      const parts = pk.ranges.length
      const partText = parts > 1 ? ` (part ${part + 1} of ${parts})` : ''
      const kind = pk.kind ? ` · ${pk.kind}` : ''
      out.push(makeNode('packetPiece', `Packet ${pk.index}${kind} · ${fmtInt(len)} B${partText}`, [[off, len]], {
        value: len, display: `${fmtInt(len)} bytes of packet ${pk.index} (${fmtInt(pk.length)} bytes total)`, packet: pk,
      }))
    })
  }
  return out
}
