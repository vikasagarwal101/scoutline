// Synthetic barrier and fault at the real retained-store owner gate.
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {syncBuiltinESMExports} = require('node:module');
const record = value => fs.appendFileSync(process.env.REVIEW_TRACE, JSON.stringify(value)+'\n');
const rename = fs.promises.rename;
let interrupted = false;
fs.promises.rename = async function(source, target) {
  const result = await rename.call(this, source, target);
  if (path.basename(String(target)) === 'requirements.json') {
    record({event:'boundary', revisionExists:fs.existsSync(path.join(path.dirname(target),'revisions')), ref:path.basename(path.dirname(target)), recordDir:path.dirname(target)});
    interrupted = true;
    process.kill(process.pid, 'SIGINT');
    await new Promise(resolve => setImmediate(resolve));
  }
  return result;
};
const probeGate = address => spawnSync(process.execPath, ['-e', "const n=require('node:net');const s=n.createServer();s.on('error',e=>{console.log(e.code)});s.listen({path:Buffer.from(process.env.GATE,'base64').toString()},()=>{console.log('BOUND');s.close()})"], {env:{GATE:Buffer.from(address).toString('base64')},encoding:'utf8',timeout:5000});
const close = net.Server.prototype.close;
net.Server.prototype.close = function(...args) {
  const address = this.address();
  if (interrupted && process.env.REVIEW_RELEASE_FAULT === '1' && typeof address === 'string' && address.startsWith('\0zai-rrs-owner-')) {
    const probe = probeGate(address);
    record({event:'release-fault',listening:this.listening,probe:probe.stdout.trim(),probeStatus:probe.status});
    this.unref();
    throw new Error('synthetic-release-secret-405');
  }
  if (interrupted && typeof address === 'string' && address.startsWith('\0zai-rrs-owner-')) {
    const callback = args[0];
    return close.call(this, (...values) => {
      const probe = probeGate(address);
      record({event:'release-completed',probe:probe.stdout.trim(),probeStatus:probe.status});
      callback?.(...values);
    });
  }
  return close.apply(this,args);
};
syncBuiltinESMExports();
