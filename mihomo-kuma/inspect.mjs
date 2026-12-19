import {StabilityStore} from './stability-store.mjs';
import {Rotation} from './rotation.mjs';
import {collectionHealth} from './collection-health.mjs';
import {connectivityReport} from './connectivity-api.mjs';
const store=new StabilityStore(undefined,{readOnly:true});
try {
 const rotation=new Rotation(store,{readOnly:true}).state();
 console.log(JSON.stringify({collection:collectionHealth(store),
  activeNodes:store.db.prepare('SELECT count(*) n FROM nodes WHERE active=1').get().n,
  rawRecords:store.db.prepare('SELECT count(*) n FROM records').get().n,
  rotation:{enabled:rotation.enabled,pending:!!rotation.pending,nextDue:rotation.nextDue},
  connectivity:await connectivityReport(new URL('http://localhost/api/connectivity'))},null,2));
}finally{store.close();}
