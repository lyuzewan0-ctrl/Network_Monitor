import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {verifyKernel} from '../mihomo-kuma/kernel-policy.mjs';

for(const name of ['mihomo','concord']){
 if(!await verifyKernel(undefined,name))throw Error('Missing trusted build: '+name);
}
const dir=join(import.meta.dirname,'../diagnostics/research');
const env={...process.env,NM_SING_BOX:join(dir,'sing-box-1.12.14-windows-amd64/sing-box.exe'),NM_XRAY:join(dir,'xray.exe')};
execFileSync(process.execPath,['lab/prepare.mjs','windows','--offline'],{stdio:'inherit'});
execFileSync(process.execPath,['--test','--test-concurrency=2','mihomo-kuma/test/chain-*.test.mjs',
 'mihomo-kuma/test/path-kernels.test.mjs'],{env,stdio:'inherit'});
