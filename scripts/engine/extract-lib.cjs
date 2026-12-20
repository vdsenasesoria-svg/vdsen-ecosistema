'use strict';
// Text extraction of TOP-LEVEL declarations from the classic <script> of vdsen-cliente.html, by column-0 convention.
// Used to derive the server-side evaluator from the CLIENT's own source text so there is exactly one engine.
const fs = require('node:fs'), vm = require('node:vm');
function load(htmlPath) {
  const html = fs.readFileSync(htmlPath, 'utf8').replace(/\r\n/g, '\n');
  const lines = html.split('\n');
  const decls = new Map(); // name -> {kind, text, line}
  for (let i = 0; i < lines.length; i++) {
    let m = /^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(lines[i]);
    if (m) {
      let j = i; const l0 = lines[i].replace(/\s\/\/[^'"`]*$/, '');
      if (!(l0.indexOf('{') > -1 && /}\s*;?\s*$/.test(l0) && balanced(l0))) { while (j < lines.length && !/^}\s*$/.test(lines[j])) j++; }
      const text = lines.slice(i, j + 1).join('\n');
      if (!decls.has(m[1])) decls.set(m[1], { kind: 'function', text, line: i + 1 });
      i = j; continue;
    }
    m = /^(?:var|const|let)\s+([A-Za-z_$][\w$]*)\s*=/.exec(lines[i]);
    if (m) {
      let j = i; const l0 = lines[i];
      if (!/[;]\s*(\/\/.*)?$/.test(l0) || !balanced(l0)) { while (j < lines.length && !/^[}\]]\s*[;,]?\s*(\/\/.*)?$/.test(lines[j]) && !( /;\s*(\/\/.*)?$/.test(lines[j]) && j > i && balancedRange(lines, i, j))) j++; }
      const text = lines.slice(i, j + 1).join('\n');
      if (!decls.has(m[1])) decls.set(m[1], { kind: 'var', text, line: i + 1 });
      i = j;
    }
  }
  return decls;
}
function balanced(s) { let d = 0; for (const c of s) { if ('({['.includes(c)) d++; else if (')}]'.includes(c)) d--; } return d === 0; }
function balancedRange(lines, a, b) { return balanced(lines.slice(a, b + 1).join('\n')); }
function ids(text) { return new Set((text.match(/[A-Za-z_$][\w$]*/g) || [])); }
// transitive closure from roots over declared names
function closure(decls, roots) {
  const seen = new Set(), order = [], stack = [...roots];
  while (stack.length) {
    const n = stack.pop(); if (seen.has(n) || !decls.has(n)) continue; seen.add(n); order.push(n);
    for (const id of ids(decls.get(n).text)) if (id !== n && decls.has(id) && !seen.has(id)) stack.push(id);
  }
  return order;
}
module.exports = { load, closure, ids };
