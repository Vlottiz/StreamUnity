// Gives the finished exe its icon and name by overwriting the existing ones in place.
// Nothing in the file moves, so its layout cannot be damaged.
export function patchExe(d, ico, name, version) {
  const pe = d.readUInt32LE(0x3c), sections = d.readUInt16LE(pe + 6), opt = pe + 24, table = opt + d.readUInt16LE(pe + 20);
  if (d.readUInt16LE(opt) !== 0x20b) throw new Error('Not a 64-bit Windows program');
  d.writeUInt32LE(0, opt + 64); // checksum, only used by drivers
  d.writeUInt16LE(2, opt + 68); // a window program, so Windows never opens a console for it
  d.fill(0, opt + 112 + 8 * 4, opt + 112 + 8 * 5); // Node's signature no longer matches; drop the pointer to it
  const at = (rva) => {
    for (let i = 0; i < sections; i++) {
      const s = table + 40 * i, va = d.readUInt32LE(s + 12), size = d.readUInt32LE(s + 16);
      if (rva >= va && rva < va + size) return rva - va + d.readUInt32LE(s + 20);
    }
    throw new Error('Address outside the file');
  };
  const root = at(d.readUInt32LE(opt + 112 + 8 * 2)), found = [];
  (function walk(off, path) {
    const n = d.readUInt16LE(root + off + 12) + d.readUInt16LE(root + off + 14);
    for (let i = 0; i < n; i++) {
      const id = d.readUInt32LE(root + off + 16 + 8 * i), p = d.readUInt32LE(root + off + 20 + 8 * i);
      if (p >>> 31) walk(p & 0x7fffffff, [...path, id]);
      else found.push({ type: path[0], id: path[1], entry: root + p, pos: at(d.readUInt32LE(root + p)), size: d.readUInt32LE(root + p + 4) });
    }
  })(0, []);

  const images = new Map();
  for (let i = 0; i < ico.readUInt16LE(4); i++) { const e = 6 + 16 * i; images.set(ico[e] || 256, ico.subarray(ico.readUInt32LE(e + 12), ico.readUInt32LE(e + 12) + ico.readUInt32LE(e + 8))); }
  const group = found.find((r) => r.type === 14);
  for (let i = 0; i < d.readUInt16LE(group.pos + 4); i++) {
    const e = group.pos + 6 + 14 * i, img = images.get(d[e] || 256), slot = found.find((r) => r.type === 3 && r.id === d.readUInt16LE(e + 12));
    if (!img || img.length > slot.size) throw new Error('Icon does not fit');
    img.copy(d, slot.pos);
    d.writeUInt32LE(img.length, slot.entry + 4);
    d.writeUInt32LE(img.length, e + 8);
  }

  // The version details Windows shows. Written fresh, because Node's own fields are too short for our name.
  const info = found.find((r) => r.type === 16), old = d.subarray(info.pos, info.pos + info.size);
  const sig = old.indexOf(Buffer.from([0xbd, 0x04, 0xef, 0xfe])), fixed = Buffer.from(old.subarray(sig, sig + 52));
  const [a, b, c] = version.split('.').map(Number);
  for (const o of [8, 16]) { fixed.writeUInt32LE((a << 16) | b, o); fixed.writeUInt32LE(c << 16, o + 4); }
  const block = (key, type, value, kids = []) => {
    const parts = [Buffer.alloc(6), Buffer.from(key + '\0', 'utf16le')];
    const pad = () => { const n = parts.reduce((x, p) => x + p.length, 0) % 4; if (n) parts.push(Buffer.alloc(4 - n)); };
    pad(); parts.push(value);
    for (const k of kids) { pad(); parts.push(k); }
    const out = Buffer.concat(parts);
    out.writeUInt16LE(out.length, 0); out.writeUInt16LE(type ? value.length / 2 : value.length, 2); out.writeUInt16LE(type, 4);
    return out;
  };
  const text = (k, v) => block(k, 1, Buffer.from(v + '\0', 'utf16le')), none = Buffer.alloc(0);
  const fresh = block('VS_VERSION_INFO', 0, fixed, [
    block('StringFileInfo', 1, none, [block('040904b0', 1, none, Object.entries({
      FileDescription: name, FileVersion: version, InternalName: name, OriginalFilename: name + '.exe', ProductName: name, ProductVersion: version,
    }).map(([k, v]) => text(k, v)))]),
    block('VarFileInfo', 1, none, [block('Translation', 0, Buffer.from([0x09, 0x04, 0xb0, 0x04]))]),
  ]);
  const rva = d.readUInt32LE(info.entry), skip = -rva & 3; // Node's block starts at an uneven address; ours must not
  if (sig < 0 || skip + fresh.length > info.size) throw new Error('Version details do not fit');
  old.fill(0); fresh.copy(old, skip);
  d.writeUInt32LE(rva + skip, info.entry);
  d.writeUInt32LE(fresh.length, info.entry + 4);
}
