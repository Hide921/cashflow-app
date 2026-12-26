import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cssSourceHash } from './css-source.mjs';

// index.html で使っているクラスだけを集めて app.css を作り、読み込み先の版番号も合わせる。
const root=fileURLToPath(new URL('../',import.meta.url));
const cli=createRequire(import.meta.url).resolve('tailwindcss/lib/cli.js');
const work=await mkdtemp(path.join(tmpdir(),'cashflow-css-'));
try{
  const input=path.join(work,'in.css'),output=path.join(work,'out.css');
  await writeFile(input,'@tailwind base;@tailwind components;@tailwind utilities;');
  execFileSync(process.execPath,[cli,'-c',path.join(root,'tailwind.config.cjs'),'-i',input,'-o',output,'--minify'],{cwd:root,stdio:['ignore','ignore','inherit']});
  const css=await readFile(output,'utf8'),page=path.join(root,'index.html');
  const version=createHash('sha256').update(css).digest('hex').slice(0,10);
  const html=(await readFile(page,'utf8')).replace(/app\.css(\?v=[^"]*)?"/,`app.css?v=${version}"`);
  await writeFile(page,html);
  await writeFile(path.join(root,'app.css'),`/*! source ${cssSourceHash(html)} */\n${css}`);
  console.log(`app.css を作りました（${Math.round(css.length/1024)}KB・${version}）`);
}finally{await rm(work,{recursive:true,force:true});}
