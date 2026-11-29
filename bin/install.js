'use strict';

const fs=require('node:fs');
const path=require('node:path');
const pkg=require('../package.json');
const {hashMap,managedDirectory,managedFile,readBundle,receiptName,sha256}=require('./bundle');
const {compareVersions,parseVersion}=require('./release');

const stat=file=>fs.lstatSync(file,{throwIfNoEntry:false});

function readReceipt(target) {
  const info=stat(target);
  if (!info) return null;
  const marker=path.join(target,receiptName);
  if (!info.isDirectory() || !stat(marker)?.isFile()) throw new Error(`Unmanaged installation: ${target}`);
  const receipt=JSON.parse(fs.readFileSync(marker,'utf8'));
  if (receipt?.format!==1 || receipt.name!==pkg.name) throw new Error(`Invalid install receipt: ${marker}`);
  parseVersion(receipt.version);
  const files=hashMap(receipt.files,managedFile);
  const directories=new Set(receipt.directories);
  if (!Array.isArray(receipt.directories) || directories.size!==receipt.directories.length
      || !['SKILL.md','release.json','assets/manifest.json','scripts/create_project.py'].every(key=>files.has(key))
      || ![...directories].every(managedDirectory)) throw new Error(`Invalid managed paths in ${marker}`);
  for (const key of [...files.keys(),...directories]) {
    const parent=path.posix.dirname(key);
    if ((parent!=='.' && !directories.has(parent)) || (files.has(key) && directories.has(key))) {
      throw new Error(`Invalid receipt path: ${key}`);
    }
  }
  const release=path.join(target,'release.json');
  if (stat(release)) {
    if (!stat(release).isFile()) throw new Error(`Invalid installed release: ${release}`);
    const metadata=JSON.parse(fs.readFileSync(release,'utf8'));
    if (metadata?.name!==receipt.name || metadata.version!==receipt.version) {
      throw new Error('Installed release.json and install receipt disagree');
    }
  }
  return {version:receipt.version,files,directories};
}

function inspectInstalled(root,previous,bundle) {
  let matchingFiles=0;
  let matchingDirs=0;
  const unknown=[];
  function visit(directory,prefix) {
    for (const entry of fs.readdirSync(directory,{withFileTypes:true})) {
      const relative=prefix+entry.name;
      const key=relative.normalize('NFC');
      if (key===receiptName) continue;
      const source=path.join(directory,entry.name);
      if (previous.files.has(key)) {
        if (!entry.isFile()) throw new Error(`Expected a managed regular file: ${source}`);
        const hash=bundle.hashes.get(key);
        if (hash && hash===previous.files.get(key) && hash===sha256(fs.readFileSync(source))) matchingFiles++;
      } else if (previous.directories.has(key) || bundle.directories.has(key)) {
        if (!entry.isDirectory()) throw new Error(`Directory conflict: ${source}`);
        if (bundle.directories.has(key)) matchingDirs++;
        visit(source,relative+'/');
      } else {
        if (bundle.files.has(key)) throw new Error(`Unknown file conflicts with release: ${source}`);
        unknown.push(relative);
      }
    }
  }
  visit(root,'');
  const unchanged=previous.version===pkg.version && matchingFiles===bundle.files.size
    && previous.files.size===matchingFiles && matchingDirs===bundle.directories.size
    && previous.directories.size===matchingDirs && [...previous.directories].every(key=>bundle.directories.has(key));
  return {unchanged,unknown};
}

function writeStage(stage,bundle) {
  fs.mkdirSync(stage);
  for (const key of bundle.directories) fs.mkdirSync(path.join(stage,key),{recursive:true});
  for (const [key,bytes] of bundle.files) {
    const dest=path.join(stage,key);
    fs.writeFileSync(dest,bytes,{flag:'wx'});
    if (sha256(fs.readFileSync(dest))!==bundle.hashes.get(key)) throw new Error(`Copy failed verification: ${key}`);
  }
  const receipt={format:1,name:pkg.name,version:pkg.version,
    files:Object.fromEntries(bundle.hashes),directories:[...bundle.directories].sort()};
  fs.writeFileSync(path.join(stage,receiptName),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
}

function copyUnknown(source,dest) {
  const info=fs.lstatSync(source);
  if (info.isSymbolicLink()) {
    fs.symlinkSync(fs.readlinkSync(source),dest);
    return;
  }
  if (info.isDirectory()) {
    fs.mkdirSync(dest);
    for (const name of fs.readdirSync(source)) copyUnknown(path.join(source,name),path.join(dest,name));
  } else if (info.isFile()) {
    fs.copyFileSync(source,dest,fs.constants.COPYFILE_EXCL);
  } else {
    throw new Error(`Cannot copy this filesystem entry: ${source}`);
  }
  fs.utimesSync(dest,info.atime,info.mtime);
  fs.chmodSync(dest,info.mode & 0o777);
}

function preserveUnknown(backup,stage,entries) {
  for (const key of entries) {
    const dest=path.join(stage,key);
    if (stat(dest)) throw new Error(`Unknown path conflicts with release: ${key}`);
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    copyUnknown(path.join(backup,key),dest);
  }
}

function publish(stage,target) {
  // POSIX rename can silently replace an empty directory. Reserve this name
  // exclusively first. Windows rename already refuses an existing directory.
  if (process.platform==='win32') {
    fs.renameSync(stage,target);
    return;
  }
  fs.mkdirSync(target);
  try {
    fs.renameSync(stage,target);
  } catch (err) {
    fs.rmdirSync(target); // Only removes our empty reservation.
    throw err;
  }
}

function deploy(works,command) {
  const target=path.join(works,'script-studio');
  const bundle=readBundle(path.join(__dirname,'..','skill-bundle'));
  const lock=path.join(works,'.script-studio-install.lock');
  try {
    fs.mkdirSync(lock);
  } catch (err) {
    if (err.code==='EEXIST') throw new Error(`Installation locked: ${lock}. If an installer was interrupted, check its sibling backup before clearing the lock.`);
    throw err;
  }
  try {
    const previous=readReceipt(target);
    if (!previous && command==='update') throw new Error('No managed installation. Run install first.');
    if (previous && compareVersions(previous.version,pkg.version)>0) {
      throw new Error(`Refusing downgrade from ${previous.version} to ${pkg.version}`);
    }
    if (previous && inspectInstalled(target,previous,bundle).unchanged) {
      return `Already installed ${pkg.version} at ${target}`;
    }
    const stage=path.join(lock,'next');
    writeStage(stage,bundle);
    if (!previous) {
      publish(stage,target);
      return `Installed ${pkg.version} at ${target}`;
    }
    const backupDir=fs.mkdtempSync(path.join(works,'.script-studio-backup-'));
    const backup=path.join(backupDir,'script-studio');
    try {
      fs.renameSync(target,backup);
    } catch (err) {
      fs.rmdirSync(backupDir);
      throw err;
    }
    try {
      // Once moved, the old tree is the snapshot used for both preservation
      // and rollback. No project sibling is part of this operation.
      const {unknown}=inspectInstalled(backup,previous,bundle);
      preserveUnknown(backup,stage,unknown);
      publish(stage,target);
    } catch (err) {
      try {
        publish(backup,target);
      } catch (restoreError) {
        throw new Error(`${err.message}. Previous installation remains at ${backup}. Restore failed: ${restoreError.message}`);
      }
      fs.rmdirSync(backupDir);
      throw new Error(`${err.message}. Previous installation restored.`);
    }
    return `Installed ${pkg.version} at ${target}\nBackup: ${backup}`;
  } finally {
    fs.rmSync(lock,{recursive:true,force:true});
  }
}

function worksDirectory(input) {
  const works=fs.realpathSync(path.resolve(input));
  if (!fs.statSync(works).isDirectory()) throw new Error(`Expected a works folder: ${works}`);
  // A works folder holds projects. A project itself, or a directory inside an
  // existing installation, is never a deployment destination.
  for (let dir=works;;dir=path.dirname(dir)) {
    if (stat(path.join(dir,receiptName)) || (fs.existsSync(path.join(dir,'设定','项目配置.md'))
        && fs.existsSync(path.join(dir,'_工具','脚本','studio.py')))) {
      throw new Error(`Choose a works folder outside the existing installation or project: ${dir}`);
    }
    if (path.dirname(dir)===dir) break;
  }
  return works;
}

module.exports={deploy,readReceipt,worksDirectory};
