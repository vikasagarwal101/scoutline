// Test-only barrier: deliver SIGINT after the initial requirements rename,
// before createInvestigation can proceed to its revision directory.
const fs = require('node:fs');
const path = require('node:path');
const { syncBuiltinESMExports } = require('node:module');
const rename = fs.promises.rename;
fs.promises.rename = async function (source, target) {
  const value = await rename.call(this, source, target);
  if (String(target).endsWith('/requirements.json')) {
    fs.appendFileSync(process.env.REVIEW_TRACE, JSON.stringify({event:'initial-record-boundary',revisionExists:fs.existsSync(path.join(path.dirname(target),'revisions'))})+'\n');
    process.kill(process.pid, 'SIGINT');
    await new Promise(resolve => setImmediate(resolve));
  }
  return value;
};
syncBuiltinESMExports();
