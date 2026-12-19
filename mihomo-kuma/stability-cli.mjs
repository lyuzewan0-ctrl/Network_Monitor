import { StabilityStore } from './stability-store.mjs';
import { snapshot, csv } from './stability-analysis.mjs';
const args = Object.fromEntries(process.argv.slice(2).filter(x=>x.startsWith('--')).map(x=>{const [k,v]=x.slice(2).split('=');return [k,v??'1'];}));
const store = new StabilityStore(undefined,{readOnly:true});
try {
  const report = snapshot(store,{window:args.window??'6h',mode:args.mode??'weighted',region:args.region??'all',strict:args.strict==='1'});
  process.stdout.write(args.csv ? csv(report) : JSON.stringify(report,null,2)+'\n');
} catch { console.error('ANALYSIS_FAILED_CHECK_ARGUMENTS_AND_DATABASE'); process.exitCode=1; }
finally { store.close(); }
