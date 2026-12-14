// Pembaca Mapbox Vector Tile minimal: cukup untuk mengambil poligon & titik
// dari ubin OpenMapTiles tanpa dependensi. Koordinat tetap dalam satuan ubin.

class Reader {
  constructor(buf, pos = 0, end = buf.length) { this.b = buf; this.p = pos; this.end = end; }
  varint() {
    let r = 0, m = 1, x;
    do { x = this.b[this.p++]; r += (x & 127) * m; m *= 128; } while (x > 127);
    return r;
  }
  bytes() { const n = this.varint(), s = this.p; this.p += n; return [s, this.p]; }
  skip(wire) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.p += 8;
    else if (wire === 2) this.bytes();
    else if (wire === 5) this.p += 4;
    else throw new Error('Ubin rusak');
  }
  each(fn) { while (this.p < this.end) { const t = this.varint(); if (!fn(t >> 3, this)) this.skip(t & 7); } }
}

const utf8 = new TextDecoder();

function value(b, [s, e]) {
  let v = null;
  const dv = new DataView(b.buffer, b.byteOffset);
  new Reader(b, s, e).each((f, r) => {
    if (f === 1) { const [a, z] = r.bytes(); v = utf8.decode(b.subarray(a, z)); } else if (f === 2) { v = dv.getFloat32(r.p, true); r.p += 4; } else if (f === 3) { v = dv.getFloat64(r.p, true); r.p += 8; } else if (f === 4 || f === 5) v = r.varint();
    else if (f === 6) { const n = r.varint(); v = n % 2 ? -(n + 1) / 2 : n / 2; } else if (f === 7) v = !!r.varint();
    else return false;
    return true;
  });
  return v;
}

function geometry(b, [s, e], type) {
  const r = new Reader(b, s, e), parts = [];
  let x = 0, y = 0, cur = null;
  while (r.p < e) {
    const c = r.varint(), cmd = c & 7;
    for (let n = c >> 3; n > 0; n--) {
      if (cmd === 7) continue;
      const dx = r.varint(), dy = r.varint();
      x += (dx >>> 1) ^ -(dx & 1); y += (dy >>> 1) ^ -(dy & 1);
      if (cmd === 1 && (type !== 1 || !cur)) parts.push((cur = []));
      cur.push([x, y]);
    }
  }
  return parts;
}

/** @returns { [layer]: { extent, features: [{ type, props, geom }] } } hanya untuk lapisan yang diminta */
export function decodeTile(buf, wanted) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const out = {};
  new Reader(b).each((f, r) => {
    if (f !== 3) return false;
    const [s, e] = r.bytes();
    let name = '', extent = 4096;
    const keys = [], vals = [], feats = [];
    new Reader(b, s, e).each((g, q) => {
      if (g === 1) { const [a, z] = q.bytes(); name = utf8.decode(b.subarray(a, z)); } else if (g === 2) feats.push(q.bytes());
      else if (g === 3) { const [a, z] = q.bytes(); keys.push(utf8.decode(b.subarray(a, z))); } else if (g === 4) vals.push(q.bytes());
      else if (g === 5) extent = q.varint();
      else return false;
      return true;
    });
    if (!wanted.includes(name)) return true;
    const dec = vals.map((v) => value(b, v));
    out[name] = {
      extent,
      features: feats.map(([fs, fe]) => {
        let type = 0, g = null;
        const props = {};
        new Reader(b, fs, fe).each((k, q) => {
          if (k === 2) { const [a, z] = q.bytes(), t = new Reader(b, a, z); while (t.p < z) { const key = keys[t.varint()]; props[key] = dec[t.varint()]; } } else if (k === 3) type = q.varint();
          else if (k === 4) g = q.bytes();
          else return false;
          return true;
        });
        return { type, props, geom: g ? geometry(b, g, type) : [] };
      }),
    };
    return true;
  });
  return out;
}
