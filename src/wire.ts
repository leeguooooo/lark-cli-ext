// Minimal protobuf wire-format helpers for the Lark web internal gateway.
// Hand-rolled (no protobufjs): we only need a handful of fields, and the exact
// byte layout here was verified against the live gateway (HTTP 200 + message read back).

const te = new TextEncoder();

export function varint(n: number | bigint): number[] {
  const out: number[] = [];
  let v = BigInt(n);
  while (v > 127n) { out.push(Number(v & 127n) | 128); v >>= 7n; }
  out.push(Number(v));
  return out;
}
const tag = (no: number, wt: number) => varint((no << 3) | wt);
/** length-delimited field (wire type 2) */
export const ld = (no: number, bytes: number[]) => [...tag(no, 2), ...varint(bytes.length), ...bytes];
/** varint field (wire type 0) */
export const vint = (no: number, n: number) => [...tag(no, 0), ...varint(n)];
/** utf-8 bytes of a string, as a plain number[] */
export const str = (s: string): number[] => [...te.encode(s)];

export function toBytes(arr: number[]): Uint8Array { return Uint8Array.from(arr); }

// ---- minimal decoder: pull string / numeric fields out of a flat message ----
export interface Field { no: number; wt: number; v: bigint; bytes?: Uint8Array; }
export function decodeFields(buf: Uint8Array): Field[] {
  const out: Field[] = [];
  let i = 0;
  while (i < buf.length) {
    let shift = 0n, key = 0n;
    while (true) { const b = buf[i++]; key |= BigInt(b & 127) << shift; if (!(b & 128)) break; shift += 7n; }
    const no = Number(key >> 3n), wt = Number(key & 7n);
    if (wt === 0) {
      let s = 0n, v = 0n;
      while (true) { const b = buf[i++]; v |= BigInt(b & 127) << s; if (!(b & 128)) break; s += 7n; }
      out.push({ no, wt, v });
    } else if (wt === 2) {
      let s = 0n, len = 0n;
      while (true) { const b = buf[i++]; len |= BigInt(b & 127) << s; if (!(b & 128)) break; s += 7n; }
      const n = Number(len); const bytes = buf.subarray(i, i + n); i += n;
      out.push({ no, wt, v: 0n, bytes });
    } else if (wt === 5) { i += 4; out.push({ no, wt, v: 0n }); }
    else if (wt === 1) { i += 8; out.push({ no, wt, v: 0n }); }
    else break;
  }
  return out;
}
