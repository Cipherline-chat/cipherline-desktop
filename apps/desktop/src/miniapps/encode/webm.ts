/**
 * The smallest WebM writer that does the one job here: wrap Opus packets from WebCodecs' AudioEncoder in a WebM file
 * with one mono audio track (contract §8.2 step 3: "Opus in WebM").
 *
 * Writing it ourselves keeps a dependency out of both desktop builds; the format is a container, not crypto. Output
 * plays in <audio> and decodes with decodeAudioData in Chromium (Electron) and WebView2 (Next); the browser test
 * proves both. Also has a tiny reader used by tests and by `isOpusWebm` to check our own output.
 *
 * Layout: EBML header, Segment { Info, Tracks, Cluster* }. Clusters every 30 s so block timecodes stay in int16 ms.
 */

const ID = {
    EBML: [0x1a, 0x45, 0xdf, 0xa3], EBMLVersion: [0x42, 0x86], EBMLReadVersion: [0x42, 0xf7], EBMLMaxIDLength: [0x42, 0xf2],
    EBMLMaxSizeLength: [0x42, 0xf3], DocType: [0x42, 0x82], DocTypeVersion: [0x42, 0x87], DocTypeReadVersion: [0x42, 0x85],
    Segment: [0x18, 0x53, 0x80, 0x67], Info: [0x15, 0x49, 0xa9, 0x66], TimecodeScale: [0x2a, 0xd7, 0xb1], Duration: [0x44, 0x89],
    MuxingApp: [0x4d, 0x80], WritingApp: [0x57, 0x41], Tracks: [0x16, 0x54, 0xae, 0x6b], TrackEntry: [0xae], TrackNumber: [0xd7],
    TrackUID: [0x73, 0xc5], TrackType: [0x83], CodecID: [0x86], CodecPrivate: [0x63, 0xa2], CodecDelay: [0x56, 0xaa],
    SeekPreRoll: [0x56, 0xbb], Audio: [0xe1], SamplingFrequency: [0xb5], Channels: [0x9f], Cluster: [0x1f, 0x43, 0xb6, 0x75],
    Timecode: [0xe7], SimpleBlock: [0xa3],
} as const;

const enc = new TextEncoder();

function vintSize(n: number): Uint8Array {
    // Smallest EBML size field that holds n (all-ones values are reserved for "unknown").
    for (let len = 1; len <= 8; len++) {
        if (n < Math.pow(2, 7 * len) - 1) {
            const out = new Uint8Array(len);
            let v = n;
            for (let i = len - 1; i >= 0; i--) { out[i] = v & 0xff; v = Math.floor(v / 256); }
            out[0] |= 0x80 >> (len - 1);
            return out;
        }
    }
    throw new Error('webm: element too large');
}

function uint(n: number): Uint8Array {
    if (n === 0) return new Uint8Array([0]);
    const bytes: number[] = [];
    let v = n;
    while (v > 0) { bytes.unshift(v & 0xff); v = Math.floor(v / 256); }
    return new Uint8Array(bytes);
}

function float64(n: number): Uint8Array {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setFloat64(0, n);
    return b;
}

function concat(parts: Uint8Array[]): Uint8Array {
    let len = 0;
    for (const p of parts) len += p.length;
    const out = new Uint8Array(len);
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
}

function el(id: readonly number[], ...payload: Uint8Array[]): Uint8Array {
    const body = concat(payload);
    return concat([new Uint8Array(id), vintSize(body.length), body]);
}

/** OpusHead for mono 48 kHz, used when the encoder gives no description. */
export function opusHead(preSkip = 312, channels = 1): Uint8Array {
    const b = new Uint8Array(19);
    b.set(enc.encode('OpusHead'), 0);
    const v = new DataView(b.buffer);
    v.setUint8(8, 1); v.setUint8(9, channels); v.setUint16(10, preSkip, true); v.setUint32(12, 48000, true);
    v.setInt16(16, 0, true); v.setUint8(18, 0);
    return b;
}

export interface OpusPacket {
    /** Microseconds from the start (EncodedAudioChunk.timestamp). */
    timestampUs: number;
    data: Uint8Array;
}

export interface MuxOptions {
    /** OpusHead (the encoder's decoderConfig.description). */
    codecPrivate?: Uint8Array;
    /** Length of the audio in seconds, for the Duration field. */
    durationSeconds: number;
    channels?: number;
}

const CLUSTER_MS = 30_000;

/** Write Opus packets into a WebM file. */
export function muxOpusWebm(packets: readonly OpusPacket[], opts: MuxOptions): Uint8Array {
    const channels = opts.channels ?? 1;
    const head = opts.codecPrivate && opts.codecPrivate.length >= 19 ? opts.codecPrivate : opusHead(312, channels);
    const preSkip = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint16(10, true);

    const ebml = el(ID.EBML,
        el(ID.EBMLVersion, uint(1)), el(ID.EBMLReadVersion, uint(1)), el(ID.EBMLMaxIDLength, uint(4)),
        el(ID.EBMLMaxSizeLength, uint(8)), el(ID.DocType, enc.encode('webm')), el(ID.DocTypeVersion, uint(4)),
        el(ID.DocTypeReadVersion, uint(2)));

    const info = el(ID.Info,
        el(ID.TimecodeScale, uint(1_000_000)),
        el(ID.Duration, float64(Math.max(0, opts.durationSeconds) * 1000)),
        el(ID.MuxingApp, enc.encode('cipherline')), el(ID.WritingApp, enc.encode('cipherline')));

    const tracks = el(ID.Tracks, el(ID.TrackEntry,
        el(ID.TrackNumber, uint(1)), el(ID.TrackUID, uint(1)), el(ID.TrackType, uint(2)),
        el(ID.CodecID, enc.encode('A_OPUS')), el(ID.CodecPrivate, head),
        el(ID.CodecDelay, uint(Math.round(preSkip / 48000 * 1e9))), el(ID.SeekPreRoll, uint(80_000_000)),
        el(ID.Audio, el(ID.SamplingFrequency, float64(48000)), el(ID.Channels, uint(channels)))));

    const clusters: Uint8Array[] = [];
    let i = 0;
    while (i < packets.length) {
        const clusterStartMs = Math.floor(packets[i].timestampUs / 1000);
        const blocks: Uint8Array[] = [];
        while (i < packets.length) {
            const rel = Math.floor(packets[i].timestampUs / 1000) - clusterStartMs;
            if (rel >= CLUSTER_MS) break;
            const hdr = new Uint8Array(4);
            hdr[0] = 0x81; // track number 1 as a vint
            new DataView(hdr.buffer).setInt16(1, rel);
            hdr[3] = 0x80; // keyframe (every Opus packet is independently decodable)
            blocks.push(el(ID.SimpleBlock, hdr, packets[i].data));
            i++;
        }
        clusters.push(el(ID.Cluster, el(ID.Timecode, uint(clusterStartMs)), ...blocks));
    }

    return concat([ebml, el(ID.Segment, info, tracks, ...clusters)]);
}

// ---------------------------------------------------------------- reader (tests, self-check)

interface Node { id: number; start: number; size: number; dataStart: number }

function readVint(b: Uint8Array, at: number, keepMarker: boolean): { value: number; len: number } | null {
    const first = b[at];
    if (first === undefined || first === 0) return null;
    let len = 1;
    while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
    if (len > 8 || at + len > b.length) return null;
    let value = keepMarker ? first : first & (0xff >> len);
    for (let i = 1; i < len; i++) value = value * 256 + b[at + i];
    return { value, len };
}

function children(b: Uint8Array, from: number, to: number): Node[] {
    const out: Node[] = [];
    let at = from;
    while (at < to) {
        const id = readVint(b, at, true);
        if (!id) break;
        const size = readVint(b, at + id.len, false);
        if (!size) break;
        const dataStart = at + id.len + size.len;
        if (dataStart + size.value > to) break;
        out.push({ id: id.value, start: at, size: size.value, dataStart });
        at = dataStart + size.value;
    }
    return out;
}

const idNum = (id: readonly number[]) => id.reduce((a, x) => a * 256 + x, 0);

export interface ParsedWebm { docType: string; codecId: string; channels: number; sampleRate: number; blocks: number; blockBytes: number; codecPrivate: Uint8Array | null; otherTopLevel: number }

/** Read our own kind of file back. Null when it is not a WebM we can walk. */
export function parseWebm(b: Uint8Array): ParsedWebm | null {
    const top = children(b, 0, b.length);
    const head = top.find(n => n.id === idNum(ID.EBML));
    const seg = top.find(n => n.id === idNum(ID.Segment));
    if (!head || !seg) return null;
    const dt = children(b, head.dataStart, head.dataStart + head.size).find(n => n.id === idNum(ID.DocType));
    const docType = dt ? new TextDecoder().decode(b.subarray(dt.dataStart, dt.dataStart + dt.size)) : '';
    const segKids = children(b, seg.dataStart, seg.dataStart + seg.size);
    const tracksN = segKids.find(n => n.id === idNum(ID.Tracks));
    const entry = tracksN && children(b, tracksN.dataStart, tracksN.dataStart + tracksN.size).find(n => n.id === idNum(ID.TrackEntry));
    if (!entry) return null;
    const ek = children(b, entry.dataStart, entry.dataStart + entry.size);
    const codec = ek.find(n => n.id === idNum(ID.CodecID));
    const priv = ek.find(n => n.id === idNum(ID.CodecPrivate));
    const audio = ek.find(n => n.id === idNum(ID.Audio));
    const ak = audio ? children(b, audio.dataStart, audio.dataStart + audio.size) : [];
    const ch = ak.find(n => n.id === idNum(ID.Channels));
    const sf = ak.find(n => n.id === idNum(ID.SamplingFrequency));
    let blocks = 0, blockBytes = 0;
    for (const c of segKids.filter(n => n.id === idNum(ID.Cluster))) {
        for (const k of children(b, c.dataStart, c.dataStart + c.size)) if (k.id === idNum(ID.SimpleBlock)) { blocks++; blockBytes += k.size; }
    }
    const readU = (n?: Node) => { let v = 0; if (n) for (let i = 0; i < n.size; i++) v = v * 256 + b[n.dataStart + i]; return v; };
    const last = top[top.length - 1];
    return {
        docType,
        codecId: codec ? new TextDecoder().decode(b.subarray(codec.dataStart, codec.dataStart + codec.size)) : '',
        channels: readU(ch),
        sampleRate: sf && sf.size === 8 ? new DataView(b.buffer, b.byteOffset + sf.dataStart, 8).getFloat64(0) : sf && sf.size === 4 ? new DataView(b.buffer, b.byteOffset + sf.dataStart, 4).getFloat32(0) : 0,
        blocks, blockBytes,
        codecPrivate: priv ? b.slice(priv.dataStart, priv.dataStart + priv.size) : null,
        // Anything after the Segment (or a file that does not end where the Segment ends) is smuggled bytes.
        otherTopLevel: top.length - 2 + (last ? b.length - (last.dataStart + last.size) : 0),
    };
}
