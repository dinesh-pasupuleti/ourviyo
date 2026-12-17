// Generates the synthetic photos the suites use: a drawn image plus hand-written EXIF. Nothing here is a real photograph or place.
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { FIXTURES } from './lib.mjs';

function exif({ date, offset, rich }) {
  const entries = (list, start) => {
    // list: [tag, type, count, Buffer]; values over 4 bytes follow the directory
    const head = Buffer.alloc(2 + list.length * 12 + 4);
    head.writeUInt16LE(list.length, 0);
    const extra = [];
    let at = start + head.length;
    list.forEach(([tag, type, count, value], i) => {
      const p = 2 + i * 12;
      head.writeUInt16LE(tag, p);
      head.writeUInt16LE(type, p + 2);
      head.writeUInt32LE(count, p + 4);
      if (value.length <= 4) value.copy(head, p + 8);
      else {
        head.writeUInt32LE(at, p + 8);
        extra.push(value);
        at += value.length;
      }
    });
    return Buffer.concat([head, ...extra]);
  };
  const ascii = (tag, s) => [tag, 2, s.length + 1, Buffer.from(s + '\0', 'latin1')];
  const long = (tag, n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return [tag, 4, 1, b]; };
  const short = (tag, n) => { const b = Buffer.alloc(4); b.writeUInt16LE(n); return [tag, 3, 1, b]; };
  const degrees = (tag, d, m, s) => {
    const b = Buffer.alloc(24);
    [d, m, s].forEach((v, i) => { b.writeUInt32LE(v, i * 8); b.writeUInt32LE(1, i * 8 + 4); });
    return [tag, 5, 3, b];
  };
  const sub = [ascii(0x9003, date), ...(offset ? [ascii(0x9011, offset)] : [])];
  const gps = [ascii(1, 'N'), degrees(2, 10, 20, 30), ascii(3, 'E'), degrees(4, 40, 50, 6)];
  const root = (subAt, gpsAt) => (rich
    ? [ascii(0x010f, 'SECRETMAKE'), short(0x0112, 6), long(0x8769, subAt), long(0x8825, gpsAt)]
    : [long(0x8769, subAt)]);
  const subAt = 8 + entries(root(0, 0), 8).length;
  const subDir = entries(sub, subAt);
  const gpsAt = subAt + subDir.length;
  const header = Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0]);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), header, entries(root(subAt, gpsAt), 8), subDir, ...(rich ? [entries(gps, gpsAt)] : [])]);
  const marker = Buffer.alloc(4);
  marker.writeUInt16BE(0xffe1, 0);
  marker.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([marker, body]);
}

const browser = await chromium.launch();
const page = await browser.newPage();
const draw = async (w, h) => Buffer.from(await page.evaluate(([w, h]) => {
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const g = c.getContext('2d');
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#8fb8de');
  sky.addColorStop(1, '#3f6b4f');
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);
  return c.toDataURL('image/jpeg', 0.9).split(',')[1];
}, [w, h]), 'base64');
const withExif = (jpeg, options) => Buffer.concat([jpeg.subarray(0, 2), exif(options), jpeg.subarray(2)]);
mkdirSync(FIXTURES, { recursive: true });
const recent = new Date(Date.now() - 20 * 60e3).toISOString().slice(0, 19).replace('T', ' ').replace(/-/g, ':');
writeFileSync(`${FIXTURES}/gps.jpg`, withExif(await draw(4032, 3024), { date: recent, offset: '+00:00', rich: true }));
const small = await draw(1440, 1080);
writeFileSync(`${FIXTURES}/noexif.jpg`, small);
for (const [name, date, offset] of [
  ['nooffset', '2026:12:16 13:40:00', null],
  ['today', '2026:12:16 13:40:00', '+05:30'],
  ['yesterday', '2026:12:15 13:40:00', '+05:30'],
  ['yesterday-nooffset', '2026:12:15 13:40:00', null],
]) writeFileSync(`${FIXTURES}/${name}.jpg`, withExif(small, { date, offset }));
await browser.close();
