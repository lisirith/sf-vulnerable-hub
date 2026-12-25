'use strict';
// Puts the finished site (dist/) at the root of the GitHub repository, which Vercel serves.
const fs = require('node:fs'), path = require('node:path');
const SOURCE_DIR = '121121'; // Where the repository keeps this project's source.
const HOST_ONLY = new Set(['.nojekyll', '_headers', '.git', '.gitattributes']); // Not used by Vercel.
function copySite(dist, repo) {
  if (!fs.existsSync(path.join(repo, '.git'))) throw new Error('Not a Git repository: ' + repo);
  if (!fs.existsSync(path.join(dist, 'index.html'))) throw new Error('The site has not been built: ' + dist);
  // Everything else in the root is replaced. The Google file proves site ownership to Search Console.
  const keep = name => name.startsWith('.') || name === SOURCE_DIR || /^google[0-9a-f]+\.html$/.test(name);
  for (const name of fs.readdirSync(repo)) if (!keep(name)) fs.rmSync(path.join(repo, name), { recursive: true, force: true });
  for (const name of fs.readdirSync(dist)) if (!HOST_ONLY.has(name)) fs.cpSync(path.join(dist, name), path.join(repo, name), { recursive: true });
}
module.exports = { copySite, SOURCE_DIR };
