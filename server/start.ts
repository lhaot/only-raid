import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { attachRooms } from './rooms.ts';

const port=Number(process.env.PORT ?? 4173);
const server=createServer(async (request,response)=>{
  const path=request.url?.split('?')[0] ?? '/';
  const file=path==='/'?'/index.html':path;
  if(file!=='/index.html' && !/^\/assets\/[\w.-]+\.(css|js)$/.test(file)) return response.writeHead(404).end();
  try {
    const body=await readFile(new URL(`../dist${file}`,import.meta.url));
    const mime=file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html';
    response.writeHead(200,{'Content-Type':mime+'; charset=utf-8'}).end(body);
  } catch {response.writeHead(404).end();}
});
attachRooms(server);
server.listen(port,process.env.HOST ?? '0.0.0.0',()=>{
  console.log(`ONLY RAID · http://localhost:${port}`);
  if(!process.env.HOST) for(const info of Object.values(networkInterfaces()).flat()) {
    if(info?.family==='IPv4' && !info.internal) console.log(`局域网 · http://${info.address}:${port}`);
  }
});
