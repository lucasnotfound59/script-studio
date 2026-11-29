#!/usr/bin/env node
'use strict';

const path=require('node:path');
const pkg=require('../package.json');
const {deploy,readReceipt,worksDirectory}=require('./install');
const {compareVersions,latestRelease}=require('./release');

const help=`script-studio <install|check-update|update> [--dir <works folder>]

install       Install the embedded skill in <works folder>/script-studio.
check-update  Compare the installed release with npm latest (GitHub fallback).
update        Apply the embedded release to a managed installation.

The works folder defaults to the current directory. Updates retain a sibling
backup of the previous installation and report its location. To restore it,
move the current script-studio aside and move the backup's script-studio back.
--version     Print the CLI version.`;

async function main(args) {
  if (!args.length || (args.length===1 && ['--help','-h'].includes(args[0]))) return help;
  if (args.length===1 && ['--version','-v'].includes(args[0])) return pkg.version;
  let dir;
  let command;
  for (let i=0;i<args.length;i++) {
    const arg=args[i];
    if (arg==='--dir') {
      if (dir!==undefined || !args[i+1] || args[i+1].startsWith('--')) throw new Error('Expected --dir <works folder>');
      dir=args[++i];
    } else if (!command && ['install','update','check-update'].includes(arg)) {
      command=arg;
    } else {
      throw new Error(`Unknown argument: ${arg}. See script-studio --help.`);
    }
  }
  if (!command) throw new Error('Expected install, check-update or update');
  const works=worksDirectory(dir ?? '.');
  if (command!=='check-update') return deploy(works,command);
  const installed=readReceipt(path.join(works,'script-studio'));
  if (!installed) throw new Error('No managed installation. Run install first.');
  let latest;
  try {
    latest=await latestRelease();
  } catch (err) {
    throw new Error(`Installed ${installed.version}. Online version unknown. ${err.message}`);
  }
  const order=compareVersions(installed.version,latest.version);
  const versions=`Installed ${installed.version}. Latest on ${latest.source}: ${latest.version}.`;
  if (order>0) return `${versions} Installed version is newer.`;
  if (order===0) return `${versions} Up to date.`;
  const commandSpec=latest.source==='GitHub'
    ? `--package=${latest.spec} script-studio`
    : `--registry=https://registry.npmjs.org ${latest.spec}`;
  return `${versions}\nRun from ${works}:\nnpx --yes ${commandSpec} update`;
}

main(process.argv.slice(2)).then(message=>console.log(message)).catch(err=>{
  console.error(`script-studio: ${err.message}`);
  process.exitCode=1;
});
