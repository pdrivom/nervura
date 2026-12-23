#!/usr/bin/env node
// Fails when Node.js has a security release newer than the one build-bundle.sh ships.
// The vulnerability scanner does not see that version: it is a download, not a package.
import { readFileSync } from 'node:fs';

const shipped = /^FROM node:((\d+)\.\d+\.\d+)$/m.exec(readFileSync(new URL('../runtime/Dockerfile', import.meta.url), 'utf8'));
if (!shipped) throw new Error('no Node.js version found in runtime/Dockerfile');
const version = `v${shipped[1]}`;
const major = shipped[2];

const response = await fetch('https://nodejs.org/dist/index.json');
if (!response.ok) throw new Error(`nodejs.org answered ${response.status}`);
const line = (await response.json()).filter((release) => release.version.startsWith(`v${major}.`)); // newest first
const at = line.findIndex((release) => release.version === version);
if (at < 0) throw new Error(`nodejs.org does not list ${version}`);
const missed = line.slice(0, at).filter((release) => release.security);
if (missed.length > 0) {
  console.error(`The bundle ships Node.js ${version}. Security releases since: ${missed.map((release) => release.version).join(', ')}`);
  process.exit(1);
}
console.log(`Node.js ${version}: no newer security release in its line`);
