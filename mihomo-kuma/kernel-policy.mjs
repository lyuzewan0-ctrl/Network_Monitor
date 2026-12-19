import {config,installation,kernelBuild} from '../network-monitor.config.cjs';
import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
export const VERIFIED_VERSIONS=Object.freeze(['v1.19.29','v1.19.31']);
// Installation default. An explicit probe override is read at round boundaries.
// Export validation chooses its own target, independent of this setting.
export const PROBE_KERNEL=config.probeNetwork.kernel;
export const verifiedCore=(v,kernel='mihomo')=>v?.meta===true&&(
  kernel==='concord'?v.version==='v0.1.0':kernel==='mihomo'&&VERIFIED_VERSIONS.includes(v.version));
// Legacy client discovery accepts several releases. A launched probe must
// report the API version paired with the exact trusted build on this host.
export function verifiedProbeCore(value,kernel){
 const build=kernelBuild(kernel);
 return Boolean(build && value?.meta===true && value.version===build.version);
}
export const KERNEL_BINARY=installation.probeMihomoExecutable;
export const KERNEL_SHA256=kernelBuild('mihomo')?.sha256;
export const CONCORD_BINARY=installation.probeConcordExecutable;
export const CONCORD_SHA256=kernelBuild('concord')?.sha256;
export function kernelBinary(kernel){
 if(kernel==='mihomo')return KERNEL_BINARY;
 if(kernel==='concord')return CONCORD_BINARY;
 throw Error('CONFIG_INVALID_PROBE_KERNEL');
}
export async function verifyKernel(binary,kernel='mihomo'){
 if(kernel!=='mihomo'&&kernel!=='concord')return false;
 const build=kernelBuild(kernel);
 if(!build)return false;
 if(binary===undefined)binary=kernelBinary(kernel);
 if(!binary)return false;
 const hash=createHash('sha256');
 for await(const chunk of createReadStream(binary))hash.update(chunk);
 return hash.digest('hex')===build.sha256;
}
