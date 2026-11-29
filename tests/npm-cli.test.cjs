'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {compareVersions,parseVersion}=require('../bin/release');
const pkg=require('../package.json');
const root=path.resolve(__dirname,'..');
const receiptName='.script-studio-install.json';
const tarURL='https://github.com/lucasnotfound59/script-studio/releases/latest/download/script-studio-workbench.tgz';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

function put(root,key,bytes) {
  const file=path.join(root,key);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,bytes);
}

function json(root,key,value) {
  put(root,key,JSON.stringify(value)+'\n');
}

function run(executable,args,options={}) {
  const result=spawnSync(executable,args,{encoding:'utf8',timeout:30000,...options});
  if (result.error) throw result.error;
  return result;
}

function ok(result) {
  assert.equal(result.status,0,result.stderr || result.stdout);
  return result.stdout;
}

function fails(result,pattern) {
  assert.notEqual(result.status,0,result.stdout);
  assert.match(result.stderr,pattern);
}

function fixture(t) {
  const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'script-studio-cli-')));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const works=path.join(tmp,'作品 folder');
  const installed=path.join(works,'script-studio');
  fs.mkdirSync(works);

  function packSource(version=pkg.version,extra={}) {
    const source=path.join(tmp,'source-'+version);
    const bundle=path.join(source,'skill-bundle');
    fs.cpSync(path.join(root,'bin'),path.join(source,'bin'),{recursive:true});
    json(source,'package.json',{...pkg,version});
    json(bundle,'release.json',{name:pkg.name,version});
    put(bundle,'SKILL.md','Skill '+version);
    put(bundle,'scripts/create_project.py','# create');
    put(bundle,'scripts/update_project.py','# update');
    const files={'00_先读我.md':'guide','进度.md':'progress','设定/项目配置.md':'config',
      '_工具/脚本/studio.py':'# studio','_工具/提示词/阶段1_立项与设定.md':'prompt',
      '_工具/版本.md':'- 工具版本：'+version,...extra};
    const hashes={};
    for (const [key,bytes] of Object.entries(files)) {
      put(bundle,'assets/template/'+key,bytes);
      hashes[key]=digest(bytes);
    }
    json(bundle,'assets/manifest.json',hashes);
    const baseline=JSON.stringify({'old.md':digest('old')});
    put(bundle,'assets/baselines/1.1.0.json',baseline);
    json(bundle,'assets/baselines/index.json',{'1.1.0':digest(baseline)});
    const cli=(args,preload=[])=>run(process.execPath,[...preload,path.join(source,'bin/script-studio.js'),...args],{cwd:works});
    return {source,bundle,cli};
  }
  return {tmp,works,installed,packSource};
}

test('default install verifies bytes, records ownership and is idempotent with unknown files',t=>{
  const {tmp,works,installed,packSource}=fixture(t);
  const {cli}=packSource();
  put(works,'剧一/正文.md','my draft');
  ok(cli(['install']));
  const marker=path.join(installed,receiptName);
  const receipt=JSON.parse(fs.readFileSync(marker));
  assert.equal(receipt.name,pkg.name);
  assert.equal(receipt.version,pkg.version);
  assert.equal(receipt.files['SKILL.md'],digest('Skill '+pkg.version));
  for (const [key,hash] of Object.entries(receipt.files)) {
    assert.equal(digest(fs.readFileSync(path.join(installed,key))),hash,key);
  }
  put(installed,'assets/template/自选.md','local file');
  fs.utimesSync(marker,1234567,1234567);
  assert.match(ok(cli(['--dir',works,'install'])),/Already installed/);
  assert.equal(fs.statSync(marker).mtimeMs,1234567000);
  assert.deepEqual(fs.readdirSync(works).sort(),['script-studio','剧一']);
  assert.equal(fs.readFileSync(path.join(works,'剧一/正文.md'),'utf8'),'my draft');
  ok(cli(['--version']));
  fails(cli(['install','--dir',installed]),/outside/);
  fails(cli(['install','--dir',path.join(installed,'assets/template')]),/outside/);
  fails(cli(['install','--dir',path.join(tmp,'missing')]),/ENOENT/);
});

test('unmanaged folders, invalid receipts, symlinks and existing projects are refused',t=>{
  const {tmp,works,installed,packSource}=fixture(t);
  const {cli}=packSource();
  fails(cli(['update']),/install first/);
  fs.mkdirSync(installed);
  fails(cli(['install']),/Unmanaged/);
  put(installed,'SKILL.md','manual ZIP');
  json(installed,'release.json',{name:pkg.name,version:pkg.version});
  for (const command of ['install','update','check-update']) fails(cli([command]),/Unmanaged/);
  assert.equal(fs.readFileSync(path.join(installed,'SKILL.md'),'utf8'),'manual ZIP');
  fs.renameSync(installed,path.join(tmp,'outside'));
  fs.symlinkSync(path.join(tmp,'outside'),installed,'junction');
  fails(cli(['install']),/Unmanaged/);
  fs.unlinkSync(installed);
  ok(cli(['install']));
  const marker=path.join(installed,receiptName);
  const receipt=JSON.parse(fs.readFileSync(marker));
  receipt.files['../unsafe']=digest('');
  json(installed,receiptName,receipt);
  fails(cli(['update']),/Invalid file manifest/);
  put(works,'project/设定/项目配置.md','config');
  put(works,'project/_工具/脚本/studio.py','# studio');
  fails(cli(['install','--dir',path.join(works,'project')]),/outside/);
  assert.ok(!fs.existsSync(path.join(works,'project/script-studio')));
});

test('corrupt or incomplete embedded releases fail before touching works',t=>{
  const {works,packSource}=fixture(t);
  const cases=[
    ['assets/template/进度.md','tampered',/SHA-256/],
    ['assets/manifest.json','{"../outside":"x"}',/Invalid file manifest/],
    ['assets/template/extra','extra',/SHA-256/],
    ['assets/baselines/1.1.0.json','{}',/historical manifest SHA-256/i],
    ['assets/baselines/index.json','{}',/historical manifest SHA-256/i],
    ['scripts/create_project.py',null,/Missing/],
    ['release.json','{"name":"other","version":"1.2.0"}',/disagree/]
  ];
  for (const [i,[key,data,pattern]] of cases.entries()) {
    const {bundle,cli}=packSource('1.2.'+i);
    if (data===null) fs.unlinkSync(path.join(bundle,key));
    else put(bundle,key,data);
    fails(cli(['install']),pattern);
    assert.deepEqual(fs.readdirSync(works),[]);
  }
  const {cli,bundle}=packSource('1.3.0');
  fs.symlinkSync(path.join(bundle,'SKILL.md'),path.join(bundle,'assets/template/link.md'));
  fails(cli(['install']),/Unexpected bundle entry/);
  assert.deepEqual(fs.readdirSync(works),[]);
});

test('update backs up edits, removes obsolete owned files and carries unknown content forward',t=>{
  const {works,installed,packSource}=fixture(t);
  const old=packSource('1.1.0',{'retired.md':'old'});
  const current=packSource();
  ok(old.cli(['install']));
  put(installed,'SKILL.md','local official-file edit');
  put(installed,'assets/template/local dir/draft','custom');
  fs.symlinkSync('no-such-file',path.join(installed,'assets/template/local dir/dangling'));
  put(works,'剧一/正文.md','project');
  fs.symlinkSync('../../剧一/正文.md',path.join(installed,'scripts/draft-link'));
  const output=ok(current.cli(['update','--dir',works]));
  const backup=output.match(/^Backup: (.+)$/m)[1];
  assert.equal(path.dirname(path.dirname(backup)),works);
  assert.equal(fs.readFileSync(path.join(backup,'SKILL.md'),'utf8'),'local official-file edit');
  assert.ok(fs.existsSync(path.join(backup,'assets/template/retired.md')));
  assert.ok(!fs.existsSync(path.join(installed,'assets/template/retired.md')));
  assert.equal(fs.readFileSync(path.join(installed,'assets/template/local dir/draft'),'utf8'),'custom');
  assert.equal(fs.readlinkSync(path.join(installed,'assets/template/local dir/dangling')),'no-such-file');
  assert.equal(fs.readlinkSync(path.join(installed,'scripts/draft-link')),'../../剧一/正文.md');
  assert.equal(fs.readFileSync(path.join(works,'剧一/正文.md'),'utf8'),'project');
  assert.match(ok(current.cli(['update'])),/Already installed/);
  for (const cmd of ['install','update']) fails(old.cli([cmd]),/Refusing downgrade/);
  assert.equal(fs.readdirSync(works).filter(x=>x.startsWith('.script-studio-backup-')).length,1);
});

test('collisions and a failed final rename leave the previous installation intact',t=>{
  const {tmp,works,installed,packSource}=fixture(t);
  const old=packSource('1.1.0');
  const current=packSource(pkg.version,{'new.md':'incoming'});
  ok(old.cli(['install']));
  const marker=fs.readFileSync(path.join(installed,receiptName),'utf8');
  const conflicting=path.join(installed,'assets/template/new.md');
  put(installed,'assets/template/new.md','user content');
  fails(current.cli(['update']),/Unknown file conflicts/);
  assert.equal(fs.readFileSync(conflicting,'utf8'),'user content');
  fs.renameSync(conflicting,conflicting+'.mine');
  const stub=path.join(tmp,'rename.cjs');
  fs.writeFileSync(stub,`const fs=require('node:fs'); const rename=fs.renameSync;
fs.renameSync=(src,dst)=>{ if (require('node:path').basename(src)==='next') throw Error('simulated disk failure'); return rename(src,dst); };`);
  fails(current.cli(['update'],['--require',stub]),/Previous installation restored/);
  assert.equal(fs.readFileSync(path.join(installed,receiptName),'utf8'),marker);
  assert.equal(fs.readFileSync(conflicting+'.mine','utf8'),'user content');
  assert.deepEqual(fs.readdirSync(works),['script-studio']);
  ok(current.cli(['update']));
});

test('semantic precedence includes numeric prereleases, build metadata and large integers',()=>{
  const ordered=['1.0.0-alpha','1.0.0-alpha.1','1.0.0-alpha.beta','1.0.0-beta',
    '1.0.0-beta.2','1.0.0-beta.11','1.0.0-rc.1','1.0.0','1.0.10','1.10.0',
    '999999999999999999999.0.0','1000000000000000000000.0.0'];
  for (let i=1;i<ordered.length;i++) {
    assert.ok(compareVersions(ordered[i-1],ordered[i])<0);
    assert.ok(compareVersions(ordered[i],ordered[i-1])>0);
  }
  assert.equal(compareVersions('1.2.0+a','1.2.0+b'),0);
  for (const invalid of ['01.2.3','1.2','1.2.0-alpha.01','v1.2.0','1.2.0\n']) {
    assert.throws(()=>parseVersion(invalid),/Invalid/);
  }
});

test('check-update reads fixed endpoints with deadlines and suggests the selected source',t=>{
  const {tmp,works,installed,packSource}=fixture(t);
  const {cli}=packSource();
  ok(cli(['install']));
  const before=fs.readFileSync(path.join(installed,receiptName),'utf8');
  function check(npm,github) {
    const stub=path.join(tmp,'fetch.cjs');
    put(tmp,'fetch.cjs',`const assert=require('node:assert/strict');
const replies=${JSON.stringify([npm,github])};
const urls=['https://registry.npmjs.org/script-studio-workbench/latest','https://api.github.com/repos/lucasnotfound59/script-studio/releases/latest'];
global.fetch=async (url,options)=>{
  assert.equal(url,urls.shift()); assert.equal(options.redirect,'error'); assert.ok(options.signal instanceof AbortSignal);
  const value=replies.shift();
  if (value==='offline') throw new TypeError('simulated network error');
  if (typeof value==='number') return {ok:false,status:value};
  return {ok:true,json:async()=>value};
};`);
    return cli(['check-update','--dir',works],['--require',stub]);
  }
  assert.ok(ok(check({name:pkg.name,version:'1.10.0'})).includes(
    'npx --yes --registry=https://registry.npmjs.org script-studio-workbench@latest update'));
  for (const cause of [404,'offline']) {
    const output=ok(check(cause,{tag_name:'v1.3.0'}));
    assert.ok(output.includes('Latest on GitHub: 1.3.0'));
    assert.ok(output.includes('npx --yes --package='+tarURL+' script-studio update'));
  }
  for (const result of [check({name:pkg.name,version:'1.1.0'}),check(404,{tag_name:'v1.1.0'})]) {
    const output=ok(result);
    assert.match(output,/Installed version is newer/);
    assert.doesNotMatch(output,/npx/);
  }
  assert.match(ok(check({name:pkg.name,version:pkg.version})),/Up to date/);
  const offline=check('offline','offline');
  fails(offline,/Online version unknown\. Could not check npm.*or GitHub/);
  assert.ok(offline.stderr.includes('Installed '+pkg.version+'.'));
  fails(check(403,{tag_name:'v2.0.0'}),/HTTP 403/);
  fails(check(404,{tag_name:'arbitrary tag'}),/Invalid semantic version/);
  fails(check({name:'other',version:'9.0.0'}),/Unexpected package/);
  assert.equal(fs.readFileSync(path.join(installed,receiptName),'utf8'),before);
  assert.deepEqual(fs.readdirSync(works),['script-studio']);
});

test('npm pack and explicit npx tarball install run offline without lifecycle scripts',t=>{
  const {tmp,works,installed,packSource}=fixture(t);
  const {source}=packSource();
  put(source,'unrelated.txt','not part of the package');
  const env={...process.env,npm_config_cache:path.join(tmp,'cache'),npm_config_offline:'true',
    npm_config_ignore_scripts:'true',npm_config_audit:'false',npm_config_fund:'false'};
  const [packed]=JSON.parse(ok(run('npm',['pack','--json','--pack-destination',tmp],{cwd:source,env})));
  for (const entry of packed.files) {
    assert.ok(entry.path==='package.json' || entry.path.startsWith('bin/') || entry.path.startsWith('skill-bundle/'),entry.path);
  }
  const output=ok(run('npx',['--yes','--offline','--package='+path.join(tmp,packed.filename),'script-studio','install'],{cwd:works,env}));
  assert.ok(output.includes('Installed '+pkg.version+' at '));
  assert.ok(fs.existsSync(path.join(installed,'SKILL.md')));
});
