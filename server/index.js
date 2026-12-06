import { createApp } from './app.js';
import { createStore } from './store.js';
const production=process.env.NODE_ENV==='production';
const store=createStore(process.env.AUTONOMIX_DB_PATH||'data/autonomix.sqlite');
const port=Number(process.env.PORT||(production?3000:3001));
const server=createApp({store,serveStatic:production}).listen(port,'0.0.0.0',()=>console.log(`Autonomix simulation API listening on ${port}`));
for(const signal of ['SIGINT','SIGTERM']) process.on(signal,()=>server.close(()=>{store.close();process.exit(0);}));
