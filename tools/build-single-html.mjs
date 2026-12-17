#!/usr/bin/env node
/**
 * tools/build-single-html.mjs — Gera a versão HTML única do RITMO.
 *
 * O RITMO nasceu como HTML único e essa característica é preservada:
 * desenvolvimento modular em src/ + assets/, distribuição num arquivo
 * só (dist/ritmo-single.html) com CSS e JS embutidos.
 *
 * Sem dependências: resolve o grafo de imports a partir de src/main.js,
 * ordena topologicamente e concatena em escopo único (os módulos já
 * usam nomes únicos; live bindings de `state` funcionam naturalmente).
 * O que continua externo, de propósito: CDN do Supabase (login/sync
 * exigem rede) e o import dinâmico do WebLLM (só baixa com autorização
 * do usuário, nunca embutido). Service worker/manifest não vão no
 * arquivo único — PWA é a versão hospedada.
 *
 * Uso: node tools/build-single-html.mjs [saida.html]
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'src/main.js');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'dist/ritmo-single.html');

const IMPORT_RE = /^\s*import\s+(?:([\s\S]*?)\s+from\s+)?['"]([^'"]+)['"];?\s*$/gm;
const DYNAMIC_IMPORT_RE = /\bimport\(\s*['"](\.[^'"]+)['"]\s*\)/g;

function parseModule(path) {
  const source = readFileSync(path, 'utf8');
  const imports = [];
  for (const match of source.matchAll(IMPORT_RE)) {
    const clause = (match[1] ?? '').trim();
    const spec = match[2];
    if (!spec.startsWith('.')) continue; // externo: fica como está
    const target = resolve(dirname(path), spec);
    const ns = clause.match(/^\*\s+as\s+([A-Za-z_$][\w$]*)$/);
    imports.push({ target, namespace: ns?.[1] ?? null, raw: match[0] });
  }
  // Imports dinâmicos locais (ex.: IA carregada em segundo plano no
  // main.js) também entram no arquivo único — sem isso o single
  // perderia a IA. Externos (WebLLM via CDN) ficam como estão.
  for (const match of source.matchAll(DYNAMIC_IMPORT_RE)) {
    imports.push({ target: resolve(dirname(path), match[1]), namespace: null, raw: match[0] });
  }
  const exportNames = [];
  for (const m of source.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)) {
    exportNames.push(m[1]);
  }
  for (const m of source.matchAll(/^export\s*\{([^}]+)\}/gm)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name) exportNames.push(name);
    }
  }
  return { path, source, imports, exportNames };
}

const modules = new Map();
const order = [];
const visiting = new Set();
function visit(path) {
  if (modules.has(path)) return;
  if (visiting.has(path)) throw new Error(`Ciclo de imports envolvendo ${relative(ROOT, path)}`);
  visiting.add(path);
  const mod = parseModule(path);
  modules.set(path, mod);
  for (const imp of mod.imports) visit(imp.target);
  visiting.delete(path);
  order.push(mod);
}
visit(ENTRY);

function transform(mod) {
  let code = mod.source;
  // Imports locais somem (escopo único); namespace vira objeto de exports.
  code = code.replace(IMPORT_RE, (raw, clause, spec) => {
    if (!spec.startsWith('.')) return raw;
    const target = resolve(dirname(mod.path), spec);
    const ns = (clause ?? '').trim().match(/^\*\s+as\s+([A-Za-z_$][\w$]*)$/);
    if (ns) {
      const names = modules.get(target)?.exportNames ?? [];
      return `const ${ns[1]} = { ${[...new Set(names)].join(', ')} };`;
    }
    return '';
  });
  // import('./local.js') -> Promise com os exports já no escopo único.
  code = code.replace(DYNAMIC_IMPORT_RE, (_raw, spec) => {
    const target = resolve(dirname(mod.path), spec);
    const names = modules.get(target)?.exportNames ?? [];
    return `Promise.resolve({ ${[...new Set(names)].join(', ')} })`;
  });
  // export { a, b as c } -> const c = b; (a já está no escopo)
  code = code.replace(/^export\s*\{([^}]+)\}\s*;?\s*$/gm, (_raw, inner) => inner
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [orig, alias] = part.split(/\s+as\s+/).map((s) => s.trim());
      return alias && alias !== orig ? `const ${alias} = ${orig};` : '';
    })
    .join('\n'));
  code = code.replace(/^export\s+(?=(?:async\s+)?(?:function|const|let|class)\s)/gm, '');
  code = code.replace(/^export\s+default\s+/gm, 'const __defaultExport = ');
  return `\n/* ===== ${relative(ROOT, mod.path)} ===== */\n${code}`;
}

// Nome duplicado conhecido: runBenchmark (benchmark/ + re-export no router).
// O re-export vira alias no transform; se os dois definirem, renomeia o do router.
const seen = new Set();
const parts = order.map((mod) => {
  let code = transform(mod);
  for (const name of mod.exportNames) {
    if (seen.has(name) && mod.path.endsWith('router/model_benchmark.js')) {
      code = code.replaceAll(name, `${name}Router`);
    }
    seen.add(name);
  }
  return code;
});

let html = readFileSync(join(ROOT, 'index.html'), 'utf8');
html = html.replace(/<link rel="stylesheet" href="([^"]+)">/g, (_raw, href) =>
  `<style>\n/* ${href} */\n${readFileSync(join(ROOT, href), 'utf8')}\n</style>`);
html = html.replace(/<link rel="manifest"[^>]*>\n?/, '');
html = html.replace(
  '<script type="module" src="src/main.js"></script>',
  `<script>\n"use strict";\n/* RITMO — build HTML único gerado por tools/build-single-html.mjs.\n   Não editar à mão: edite src/ e rode o build. */\n${parts.join('\n')}\n</script>`,
);
if (!html.includes('build HTML único')) throw new Error('Falha ao embutir o JS no HTML');

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, html);
console.log(`HTML único gerado: ${relative(ROOT, OUT)} (${(html.length / 1024).toFixed(0)} KB, ${order.length} módulos)`);
