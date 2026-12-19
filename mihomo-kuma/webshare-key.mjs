import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {ROOT} from './local.mjs';
import {libraryVault} from './subscription-manager.mjs';
import {webshareRecords,webshareVault} from './webshare-api.mjs';
import {webshareListURL} from '../shared/download.mjs';

// Key rotation is local only. No secrets in argv, web forms or process logs.
async function main(){
 if(!process.stdin.isTTY||process.argv.length!==2)throw Error('INTERACTIVE_ONLY');
 const library=await libraryVault(ROOT).read();
 const backs=Object.values(library.sources??{}).filter(s=>s.kind==='back');
 if(backs.length!==1)throw Error('SINGLE_BACK_REQUIRED');
 const [source]=backs;
 const vault=webshareVault(ROOT),saved=await vault.read();
 if(saved.sourceId&&saved.sourceId!==source.id)throw Error('SOURCE_MISMATCH');
 process.stdout.write('Webshare API key（隐藏输入）> ');
 const hidden=createInterface({input:process.stdin,terminal:true,historySize:0,
  output:new Writable({write(_chunk,_encoding,done){done();}})});
 let key;
 try{key=(await hidden.question('')).trim();}
 finally{hidden.close();console.log();}
 const rows=await webshareRecords(key);
 console.log('默认套餐可用节点数',rows.length);
 const confirm=createInterface({input:process.stdin,output:process.stdout});
 try{
  if(await confirm.question('输入 YES 加密保存并替换本机 Webshare 密钥 > ')!=='YES')return;
 }finally{confirm.close();}
 await vault.write({sourceId:source.id,key});
 console.log('密钥已保存。请在订阅管理中使用以下后置链接并立即更新。');
 console.log(webshareListURL);
}
main().catch(e=>{
 const allowed=/^(?:SUBSCRIPTION_WEBSHARE_[A-Z_]+|DOWNLOAD_[A-Z_]+|INTERACTIVE_ONLY|SINGLE_BACK_REQUIRED|SOURCE_MISMATCH|SUBSCRIPTION_NO_DIRECT_NODES)$/;
 console.error(allowed.test(e.message)?e.message:'WEBSHARE_KEY_SETUP_FAILED');
 process.exitCode=1;
});
