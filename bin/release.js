'use strict';

const pkg=require('../package.json');
const npmURL='https://registry.npmjs.org/script-studio-workbench/latest';
const githubURL='https://api.github.com/repos/lucasnotfound59/script-studio/releases/latest';
const githubTarball='https://github.com/lucasnotfound59/script-studio/releases/latest/download/script-studio-workbench.tgz';
const npmSpec='script-studio-workbench@latest';

function parseVersion(version) {
  const match=typeof version==='string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*))?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/.exec(version);
  if (!match || match[0]!==version) throw new Error('Invalid semantic version');
  const pre=match[4]?.split('.') ?? [];
  if (pre.some(id=>/^0\d+$/.test(id))) throw new Error('Invalid semantic version');
  return {core: match.slice(1,4), pre};
}

function compareIdentifier(a,b) {
  if (a===b) return 0;
  const numericA=/^\d+$/.test(a);
  const numericB=/^\d+$/.test(b);
  if (numericA!==numericB) return numericA ? -1 : 1;
  if (numericA && a.length!==b.length) return a.length-b.length;
  return a<b ? -1 : 1;
}

function compareVersions(left,right) {
  const a=parseVersion(left);
  const b=parseVersion(right);
  for (let i=0;i<3;i++) {
    const order=compareIdentifier(a.core[i],b.core[i]);
    if (order) return order;
  }
  if (!a.pre.length || !b.pre.length) return Number(!a.pre.length)-Number(!b.pre.length);
  for (let i=0;i<Math.min(a.pre.length,b.pre.length);i++) {
    const order=compareIdentifier(a.pre[i],b.pre[i]);
    if (order) return order;
  }
  return a.pre.length-b.pre.length;
}

async function metadata(url) {
  const response=await fetch(url,{
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
    headers: {'User-Agent': pkg.name, Accept: 'application/json'}
  });
  if (!response.ok) {
    await response.body?.cancel();
    const error=new Error(`HTTP ${response.status}`);
    error.status=response.status;
    throw error;
  }
  return response.json();
}

async function latestRelease() {
  let data;
  try {
    data=await metadata(npmURL);
  } catch (err) {
    // HTTP 404 includes the period before the first npm publish. Timeouts,
    // transport failures and temporarily unavailable servers can use GitHub too.
    if (err instanceof SyntaxError || (err.status && err.status!==404 && err.status<500)) throw err;
    try {
      const release=await metadata(githubURL);
      const version=release.tag_name?.replace(/^v/,'');
      parseVersion(version);
      return {version, source: 'GitHub', spec: githubTarball};
    } catch (fallback) {
      throw new Error(`Could not check npm (${err.message}) or GitHub (${fallback.message})`);
    }
  }
  if (data?.name!==pkg.name) throw new Error('Unexpected package in npm response');
  parseVersion(data.version);
  return {version: data.version, source: 'npm', spec: npmSpec};
}

module.exports={compareVersions,parseVersion,latestRelease};
