import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';

// Independent checks for this script's stored ZIP32 archives. Do not extract to disk.
export function readEntries(bytes) {
  const b = Buffer.from(bytes);
  const end = b.length - 22;
  assert.equal(b.readUInt32LE(end), 0x06054b50, 'end of ZIP directory');
  const count = b.readUInt16LE(end + 10);
  let pos = b.readUInt32LE(end + 16);
  assert.equal(pos + b.readUInt32LE(end + 12), end);
  const entries = new Map();
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  for (let i = 0; i < count; i++) {
    assert.equal(b.readUInt32LE(pos), 0x02014b50, 'central directory entry');
    assert.equal(b.readUInt16LE(pos + 10), 0, 'stored');
    const length = b.readUInt16LE(pos + 28);
    const name = utf8.decode(b.subarray(pos + 46, pos + 46 + length));
    assert.match(name, /^(manifest\.json|chat_session_index\.json|chat_sessions\/[\w-]+\.json)$/);
    assert(!entries.has(name), 'duplicate entry ' + name);
    const local = b.readUInt32LE(pos + 42);
    assert.equal(b.readUInt32LE(local), 0x04034b50, 'local header');
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    assert.equal(utf8.decode(b.subarray(local + 30, local + 30 + length)), name);
    const size = b.readUInt32LE(pos + 24);
    assert.equal(size, b.readUInt32LE(pos + 20));
    assert.equal(size, b.readUInt32LE(local + 22));
    const data = b.subarray(start, start + size);
    assert.equal(data.length, size);
    assert.equal(crc32(data), b.readUInt32LE(pos + 16), name);
    assert.equal(crc32(data), b.readUInt32LE(local + 14), name);
    entries.set(name, JSON.parse(utf8.decode(data)));
    pos += 46 + length + b.readUInt16LE(pos + 30) + b.readUInt16LE(pos + 32);
  }
  assert.equal(pos, end);
  assert.equal(entries.get('manifest.json').export_format_version, 3);
  const index = entries.get('chat_session_index.json');
  assert.ok(Array.isArray(index) && index.length > 0 && index.length <= 1000);
  assert.equal(new Set(index.map(row => row.id)).size, index.length);
  assert.equal(entries.size, index.length + 2);
  for (const row of index) {
    assert.ok(Date.parse(row.inserted_at) >= 0 && Date.parse(row.updated_at) >= 0);
    assert.equal(entries.get('chat_sessions/' + row.id + '.json')?.id, row.id);
  }
  return entries;
}
