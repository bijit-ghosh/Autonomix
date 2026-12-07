import { createApp } from './app.js';
import { createStore } from './store.js';
const production=process.env.NODE_ENV==='production';
const store=createStore(process.env.AUTONOMIX_DB_PATH||'data/autonomix.sqlite');
const port=Number(process.env.PORT||(production?3000:3001));
// Loopback by default: the sandbox has no authentication. Set HOST=0.0.0.0 only behind a trusted boundary.
const host=process.env.HOST||'127.0.0.1';
const server=createApp({store,serveStatic:production}).listen(port,host,()=>console.log(`Autonomix simulation API listening on ${host}:${port}`));
for(const signal of ['SIGINT','SIGTERM']) process.on(signal,()=>server.close(()=>{store.close();process.exit(0);}));
