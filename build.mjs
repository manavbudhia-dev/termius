import * as esbuild from 'esbuild';
import fs from 'fs';
const watch = process.argv.includes('--watch');
fs.mkdirSync('app/dist', { recursive: true });
for (const f of ['index.html', 'styles.css']) fs.copyFileSync(`app/${f}`, `app/dist/${f}`);
if (fs.existsSync('app/icon.png')) fs.copyFileSync('app/icon.png', 'app/dist/icon.png');
const ctx = await esbuild.context({
  entryPoints: ['app/src/main.js'], bundle: true, outdir: 'app/dist', format: 'iife', target: ['chrome100', 'safari15'],
  minify: !watch, sourcemap: watch ? 'inline' : false, logLevel: 'info', loader: { '.woff2': 'file', '.sh': 'text' },
});
if (watch) await ctx.watch(); else { await ctx.rebuild(); await ctx.dispose(); }
