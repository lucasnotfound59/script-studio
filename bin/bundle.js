'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const pkg=require('../package.json');

const template='assets/template/';
const baselines='assets/baselines/';
const baselineIndex=baselines+'index.json';
const baselineVersion=/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const manifest='assets/manifest.json';
const fixedFiles=['SKILL.md','scripts/create_project.py','scripts/update_project.py',manifest,'release.json'];
const requiredTemplate=['00_先读我.md','进度.md','设定/项目配置.md','_工具/脚本/studio.py','_工具/提示词/阶段1_立项与设定.md'];
const receiptName='.script-studio-install.json';
const sha256=data=>createHash('sha256').update(data).digest('hex');

function portablePath(key) {
  return typeof key==='string' && key===key.normalize('NFC') && key.split('/').every(part=>
    part && !/[. ]$|[<>:"\\|?*\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(part)
    && !/^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³]) *(?:\.|$)/i.test(part)
  );
}

function managedFile(key) {
  return portablePath(key) && (fixedFiles.includes(key) || key.startsWith(template)
    || key===baselineIndex || (key.startsWith(baselines) && key.endsWith('.json')
      && baselineVersion.test(key.slice(baselines.length,-5))));
}

function managedDirectory(key) {
  return portablePath(key) && (['assets','scripts','assets/template','assets/baselines'].includes(key) || key.startsWith(template));
}

function hashMap(value,validKey) {
  if (!value || Array.isArray(value) || typeof value!=='object') throw new Error('Invalid file manifest');
  const entries=Object.entries(value);
  for (const [key,digest] of entries) {
    if (!validKey(key) || typeof digest!=='string' || !/^[a-f0-9]{64}$/.test(digest) || digest.length!==64) {
      throw new Error(`Invalid file manifest entry: ${key}`);
    }
  }
  return new Map(entries);
}

function readBundle(root) {
  if (!fs.lstatSync(root).isDirectory()) throw new Error('Expected skill-bundle directory');
  const files=new Map();
  const directories=new Set();
  function visit(directory,prefix) {
    const seen=new Set();
    for (const entry of fs.readdirSync(directory,{withFileTypes:true})) {
      const key=prefix+entry.name.normalize('NFC');
      const folded=key.toLowerCase();
      if (seen.has(folded)) throw new Error(`Colliding bundle paths: ${key}`);
      seen.add(folded);
      const nativePath=path.join(directory,entry.name);
      if (entry.isDirectory() && managedDirectory(key)) {
        directories.add(key);
        visit(nativePath,key+'/');
      } else if (entry.isFile() && managedFile(key)) {
        files.set(key,fs.readFileSync(nativePath));
      } else {
        throw new Error(`Unexpected bundle entry: ${key}`);
      }
    }
  }
  visit(root,'');
  for (const key of [...fixedFiles,...requiredTemplate.map(key=>template+key)]) {
    if (!files.get(key)?.length) throw new Error(`Missing or empty bundle file: ${key}`);
  }
  const release=JSON.parse(files.get('release.json'));
  if (release.name!==pkg.name || release.version!==pkg.version) throw new Error('Package and release.json disagree');
  const expected=hashMap(JSON.parse(files.get(manifest)),portablePath);
  if (directories.has('assets/baselines')) {
    if (!files.has(baselineIndex)) throw new Error('Missing historical manifest index');
    const index=hashMap(JSON.parse(files.get(baselineIndex)),key=>baselineVersion.test(key));
    for (const [key,bytes] of files) {
      if (!key.startsWith(baselines) || key===baselineIndex) continue;
      const version=key.slice(baselines.length,-5);
      if (index.get(version)!==sha256(bytes)) throw new Error(`Historical manifest SHA-256 mismatch: ${key}`);
      hashMap(JSON.parse(bytes),portablePath);
      index.delete(version);
    }
    if (index.size) throw new Error(`Missing historical manifest: ${index.keys().next().value}`);
  }
  const hashes=new Map();
  for (const [key,bytes] of files) {
    const digest=sha256(bytes);
    hashes.set(key,digest);
    if (key.startsWith(template)) {
      const rel=key.slice(template.length);
      if (expected.get(rel)!==digest) throw new Error(`Template SHA-256 mismatch: ${rel}`);
      expected.delete(rel);
    }
  }
  if (expected.size) throw new Error(`Missing template file: ${expected.keys().next().value}`);
  return {files,hashes,directories};
}

module.exports={fixedFiles,hashMap,managedDirectory,managedFile,readBundle,receiptName,sha256};
