import http from 'node:http';
import net from 'node:net';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';

const host='127.0.0.1';

// The peer port at each receiver identifies the exact forwarding socket.
// Even concurrent health checks cannot be mistaken for the user's route.
export async function pathFixture(t) {
  const sockets=new Set(),servers=[],peers=new Map(),health=[],unexpected=[];
  function track(socket) {
    sockets.add(socket);
    socket.on('error',()=>socket.destroy());
    socket.once('close',()=>sockets.delete(socket));
    return socket;
  }
  t.after(async()=>{
    for(const socket of sockets)socket.destroy();
    await Promise.all(servers.map(server=>new Promise(resolve=>server.close(resolve))));
  });
  async function listen(server) {
    server.on('connection',track);
    servers.push(server);
    server.listen(0,host);
    await once(server,'listening');
    return server.address().port;
  }
  const route=socket=>peers.get(socket.localPort+':'+socket.remotePort);
  const destination=await listen(http.createServer((req,res)=>{
    const path=route(req.socket);
    if(!path||!/^f[12]\/b1$/.test(path))unexpected.push('invalid route');
    if(req.url==='/health')health.push(path);
    res.writeHead(path?204:403,{'Connection':'close','x-test-route':path??'none'});
    res.end();
  }));
  async function proxy(key,nextPort) {
    const state={key,blocked:0,disabled:false,delay:0};
    const server=http.createServer((_,res)=>res.writeHead(405).end());
    server.on('connect',async(req,socket,head)=>{
      // Never accept a destination other than the next fixture hop.
      if(req.url!==host+':'+nextPort){
        unexpected.push(req.url);
        socket.destroy();
        return;
      }
      if(state.disabled){
        state.blocked++;
        socket.end('HTTP/1.1 503 Unavailable\r\nConnection: close\r\n\r\n');
        return;
      }
      const from=route(socket),path=from?from+'/'+key:key;
      if(state.delay)await sleep(state.delay);
      if(socket.destroyed)return;
      const remote=track(net.connect(nextPort,host,()=>{
        const id=nextPort+':'+remote.localPort;
        peers.set(id,path);
        remote.once('close',()=>peers.delete(id));
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if(head.length)remote.write(head);
        socket.pipe(remote).pipe(socket);
      }));
      remote.on('close',()=>socket.destroy());
      socket.on('close',()=>remote.destroy());
    });
    state.config={name:key,type:'http',server:host,port:await listen(server)};
    return state;
  }
  const back=await proxy('b1',destination);
  const fronts=[await proxy('f1',back.config.port),await proxy('f2',back.config.port)];
  const url='http://'+host+':'+destination;
  function request(core) {
    return new Promise((resolve,reject)=>{
      const req=http.get({
        host,port:core.port,path:url+'/traffic',agent:false,
        headers:{Host:host+':'+destination,'Proxy-Authorization':core.authorization},
        signal:AbortSignal.timeout(3000),
      },res=>{
        res.resume();
        resolve(res.statusCode===204?res.headers['x-test-route']:'HTTP '+res.statusCode);
      });
      req.on('error',reject);
    });
  }
  return {fronts,back,health,unexpected,url:url+'/health',request};
}
