import express from 'express';
import { resolve } from 'node:path';
import { createStore } from './store.js';
export function createApp({store=createStore(),serveStatic=false}={}) {
  const app=express(); app.disable('x-powered-by'); app.use(express.json({limit:'16kb'}));
  // This single-operator sandbox has no identity provider. Reject cross-origin writes.
  app.use('/api', (req, res, next) => {
    const origin = req.get('origin');
    if (req.method !== 'GET' && origin) {
      let allowed = false;
      try {
        const url = new URL(origin);
        allowed = ['http:', 'https:'].includes(url.protocol) && url.host === req.get('host');
      } catch { /* Opaque and malformed origins are not trusted. */ }
      if (!allowed) return res.status(403).json({ error: 'Cross-origin writes are not allowed.' });
    }
    next();
  });
  app.get('/api/health',(_req,res)=>res.json({status:'ok',mode:'simulation'}));
  app.get('/api/state',(_req,res)=>res.json(store.get()));
  const action=(name,withId=false)=>(req,res)=>res.json(store.dispatch(name,{...req.body,...(withId?{id:req.params.id}:{})}));
  app.post('/api/agents',action('create'));
  app.post('/api/agents/:id/pause',action('pause',true)); app.post('/api/agents/:id/resume',action('resume',true));
  app.post('/api/simulate',action('simulate'));
  app.post('/api/proposals/:id/approve',action('approve',true)); app.post('/api/proposals/:id/reject',action('reject',true));
  app.post('/api/settings',action('settings'));
  app.use('/api',(_req,res)=>res.status(404).json({error:'API route not found.'}));
  if(serveStatic) { app.use(express.static(resolve('dist'))); app.get('/{*path}',(_req,res)=>res.sendFile(resolve('dist/index.html'))); }
  app.use((error,_req,res,_next)=>res.status(error.status||500).json({error:error.status?error.message:'An unexpected server error occurred.'}));
  return app;
}
