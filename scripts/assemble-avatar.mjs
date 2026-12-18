import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
const dir = 'public/avatar-chunks';
const out = 'public/avatar-sari.glb';
if (existsSync(dir)) {
  const parts = readdirSync(dir).filter(f => f.startsWith('part-')).sort();
  const b64 = parts.map(f => readFileSync(`${dir}/${f}`, 'utf8')).join('');
  writeFileSync(out, Buffer.from(b64, 'base64'));
  console.log(`avatar-sari.glb dirakit dari ${parts.length} potongan`);
}
