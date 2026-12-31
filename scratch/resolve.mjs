import fs from 'fs';
for (const f of process.argv.slice(2)) {
  const t = fs.readFileSync(f, 'utf8').split('\n');
  const out = []; let i = 0, left = 0;
  while (i < t.length) {
    if (!t[i].startsWith('<<<<<<< ')) { out.push(t[i++]); continue; }
    let j = i + 1; const a = [], b = [];
    while (!t[j].startsWith('=======')) a.push(t[j++]);
    j++;
    while (!t[j].startsWith('>>>>>>> ')) b.push(t[j++]);
    const norm = (s) => s.replace(/\?v=\d+/g, '?v=N');
    if (a.length === b.length && a.every((l, k) => norm(l) === norm(b[k]))) {
      for (let k = 0; k < a.length; k++) {
        const nb = [...b[k].matchAll(/\?v=(\d+)/g)].map((m) => +m[1]); let n = 0;
        out.push(a[k].replace(/\?v=(\d+)/g, (m, v) => '?v=' + Math.max(+v, nb[n++])));
      }
    } else { out.push(...t.slice(i, j + 1)); left++; }
    i = j + 1;
  }
  fs.writeFileSync(f, out.join('\n'));
  console.log(f, left ? 'LEFT ' + left : 'ok');
}
