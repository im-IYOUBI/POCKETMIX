import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import {randomBytes} from 'node:crypto'
import {Readable} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import {qr} from './qr.mjs'

const partSize=400*1024*1024
const idle=30*60000

export function addresses(all=os.networkInterfaces()) {
  return Object.entries(all).flatMap(([name,list])=>list.filter(a=>a.family==='IPv4' && !a.internal && !a.address.startsWith('169.254.'))
    .map(a=>({name,address:a.address})))
    .filter(a=>!/vEthernet|VirtualBox|VMware|WSL|Docker/i.test(a.name))
    .sort((a,b)=>/wi-?fi|wlan/i.test(b.name)-/wi-?fi|wlan/i.test(a.name))
}

// Stored zip without compression: the audio is already compressed.
export function zip(entries) {
  const list=entries.map(e=>({...e,raw:Buffer.from(e.name)}))
  const length=list.reduce((s,e)=>s+76+2*e.raw.length+e.size,22)
  const head=(e,central)=>{
    const b=Buffer.alloc(central?46:30)
    let at=b.writeUInt32LE(central?0x02014b50:0x04034b50)
    if(central)at=b.writeUInt16LE(20,at)
    for(const v of [20,0x800,0,0,0x21])at=b.writeUInt16LE(v,at)
    for(const v of [e.crc,e.size,e.size])at=b.writeUInt32LE(v,at)
    b.writeUInt16LE(e.raw.length,at)
    if(central)b.writeUInt32LE(e.offset,42)
    return Buffer.concat([b,e.raw])
  }
  async function* body(){
    let offset=0
    for(const e of list){
      const data=await e.read()
      if(data.length!==e.size) throw Error('File changed: '+e.name)
      e.crc=zlib.crc32(data);e.offset=offset
      const h=head(e)
      yield h
      yield data
      offset+=h.length+data.length
    }
    const directory=Buffer.concat(list.map(e=>head(e,true)))
    const end=Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50)
    end.writeUInt16LE(list.length,8);end.writeUInt16LE(list.length,10)
    end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16)
    yield directory
    yield end
  }
  return {length,body}
}

export function parts(songs,max=partSize) {
  const out=[]
  for(const s of songs){
    const last=out.at(-1)
    if(!last || last.size+s.size>max) out.push({size:s.size,songs:[s]})
    else {last.size+=s.size;last.songs.push(s)}
  }
  return out
}

const html=s=>String(s).replace(/[&<>"]/g,c=>'&#'+c.charCodeAt(0)+';')
const mb=n=>Math.max(1,Math.round(n/1048576))+' MB'

// Read only. Nothing is reachable without the random code in the link.
export async function startSharing({mix,sent,stopped},port=47322) {
  const code=randomBytes(8).toString('base64url')
  let timer, busy=0
  const songs=()=>{
    const {dir,tracks}=mix()
    return tracks.filter(t=>t.file && fs.existsSync(path.join(dir,t.file)))
      .map(t=>({track:t,size:fs.statSync(path.join(dir,t.file)).size}))
  }
  const touch=()=>{clearTimeout(timer);timer=setTimeout(()=>busy?touch():stop(),idle);timer.unref()}
  const server=http.createServer(async(req,res)=>{
    const url=new URL(req.url,'http://phone')
    if(req.method!=='GET' || (url.pathname!=='/'+code && !url.pathname.startsWith('/'+code+'/'))){res.writeHead(404);return res.end()}
    touch()
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    try {
      const {dir,folder,name}=mix()
      const range=url.pathname.match(/\/songs-(\d+)-(\d+)(-new)?\.zip$/)
      if(range){
        const chosen=songs().filter(({track:t})=>t.number>=range[1] && t.number<=range[2] && !(range[3] && t.phone))
        const list=fs.readFileSync(path.join(dir,'PocketMix.m3u8'))
        const z=zip([{name:folder+'/PocketMix.m3u8',size:list.length,read:()=>list},...chosen.map(({track:t,size})=>(
          {name:folder+'/'+t.file,size,read:()=>fs.promises.readFile(path.join(dir,t.file))}))])
        res.writeHead(200,{'Content-Type':'application/zip','Content-Length':z.length,
          'Content-Disposition':'attachment; filename="PocketMix '+range[1]+'-'+range[2]+'.zip"'})
        busy++
        try {await pipeline(Readable.from(z.body(),{objectMode:false}),res)} finally {busy--;touch()}
        return sent(chosen.map(s=>s.track))
      }
      if(url.pathname!=='/'+code){res.writeHead(404);return res.end()}
      const all=songs(), fresh=all.filter(s=>!s.track.phone)
      const links=(list,suffix)=>parts(list).map(p=>{
        const a=p.songs[0].track.number,b=p.songs.at(-1).track.number
        return '<a href="/'+code+'/songs-'+a+'-'+b+suffix+'.zip">Songs '+a+' to '+b+'<small>'+p.songs.length+' songs, '+mb(p.size)+'</small></a>'
      }).join('')
      res.setHeader('Content-Type','text/html; charset=utf-8')
      res.end('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>PocketMix</title><style>'+
        'body{background:#101013;color:#f6f6fa;font:16px system-ui,sans-serif;margin:0 auto;max-width:560px;padding:24px;line-height:1.5}header{font-weight:700;color:#bca4ff;border-bottom:1px solid #303038;margin-bottom:22px;padding-bottom:16px}h1{font-size:28px;letter-spacing:-1px;overflow-wrap:anywhere;margin:0}h2{font-size:18px;margin:28px 0 10px}'+
        'a{display:block;background:#bca4ff;color:#181322;font-weight:650;text-decoration:none;border-radius:12px;padding:14px 18px;margin:10px 0}small{display:block;font-weight:400}details a{background:#2a2a33;color:#f6f6fa}summary{padding:12px 0}p,li{color:#b5b5c0}</style>'+
        '<header>PocketMix</header><h1>'+html(name)+'</h1><p>'+all.length+' saved on your PC · '+fresh.length+' new</p>'+
        (fresh.length?'<h2>New songs</h2>'+links(fresh,'-new'):'<h2>Everything has been sent</h2>')+
        '<h2>After each download</h2><ol><li>Open the zip in your file manager.</li><li>Choose Extract to, then the Music folder. Use the same place every time.</li><li>Reload this page for what is left.</li></ol>'+
        (all.length?'<details><summary>Send everything again</summary>'+links(all,'')+'</details>':''))
    } catch(e) {
      if(!res.headersSent)res.writeHead(500)
      res.destroy()
    }
  })
  const listen=p=>new Promise((ok,no)=>{server.once('error',no);server.listen(p,'0.0.0.0',()=>{server.off('error',no);ok()})})
  await listen(port).catch(()=>listen(0))
  function stop(){clearTimeout(timer);server.close();server.closeAllConnections();stopped()}
  touch()
  const links=addresses().map(({name,address})=>{
    const url='http://'+address+':'+server.address().port+'/'+code
    return {name,url,qr:qr(url)}
  })
  if(!links.length){stop();throw Error('Connect this PC to Wi-Fi first.')}
  return {links,stop}
}
